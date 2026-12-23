import { BrowserView, BrowserWindow, ipcMain } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import { srcDir, state } from "./state";
import { isExistingDirectory, resolveWithinDir } from "./pathSafety";
import { getProjectDirForEvent } from "./ipcBridge/projectContext";
import {
  normalizeSandboxRequestProps,
  normalizeSandboxResult,
} from "../../shared/validation/sandboxValidation";
import { normalizeSandboxPerfStats } from "../../shared/validation/perfValidation";

type WebContentsWithId = { id?: unknown; once?: unknown };
type SenderEvent = { sender?: WebContentsWithId };
type Jsonish = string | number | boolean | null | undefined | Jsonish[] | { [k: string]: Jsonish };

const SANDBOX_ASSET_TEXT_MAX_BYTES = 2 * 1024 * 1024;

const readFileUtf8WithLimit = async (
  filePath: string,
  maxBytes: number
): Promise<string | null> => {
  try {
    const stat = await fs.promises.stat(filePath);
    const limit = Math.max(0, Number(maxBytes) || 0);
    if (limit && stat.size > limit) return null;
    return await fs.promises.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
};

const registerSandboxToken = (
  event: SenderEvent,
  token: unknown,
  projectDir: string
): { ok: boolean; reason?: string } => {
  const safeToken = String(token || "").trim();
  if (!safeToken) return { ok: false, reason: "INVALID_TOKEN" };
  const ownerWebContentsId =
    typeof event?.sender?.id === "number" ? (event.sender.id as number) : null;
  if (ownerWebContentsId == null) return { ok: false, reason: "INVALID_SENDER" };

  state.sandboxTokenToProjectDir.set(safeToken, {
    projectDir,
    ownerWebContentsId,
    createdAt: Date.now(),
  });

  if (!state.sandboxOwnerWebContentsIdToTokens.has(ownerWebContentsId)) {
    state.sandboxOwnerWebContentsIdToTokens.set(ownerWebContentsId, new Set());
  }
  state.sandboxOwnerWebContentsIdToTokens.get(ownerWebContentsId)?.add(safeToken);

  if (!state.sandboxOwnerCleanupHooked.has(ownerWebContentsId)) {
    state.sandboxOwnerCleanupHooked.add(ownerWebContentsId);
    try {
      const once = event.sender?.once;
      if (typeof once === "function") {
        once.call(event.sender, "destroyed", () => {
          const tokens = state.sandboxOwnerWebContentsIdToTokens.get(ownerWebContentsId);
          if (tokens && tokens.size) {
            for (const t of tokens) {
              try {
                state.sandboxTokenToProjectDir.delete(t);
              } catch {}
            }
          }
          try {
            state.sandboxOwnerWebContentsIdToTokens.delete(ownerWebContentsId);
          } catch {}
          try {
            state.sandboxOwnerCleanupHooked.delete(ownerWebContentsId);
          } catch {}
        });
      }
    } catch {}
  }

  return { ok: true };
};

const unregisterSandboxToken = (token: unknown): boolean => {
  const safeToken = String(token || "").trim();
  if (!safeToken) return false;
  const entry = state.sandboxTokenToProjectDir.get(safeToken) || null;
  const ownerWebContentsId =
    entry && typeof entry.ownerWebContentsId === "number" ? entry.ownerWebContentsId : null;
  try {
    state.sandboxTokenToProjectDir.delete(safeToken);
  } catch {}
  if (typeof ownerWebContentsId === "number") {
    const tokens = state.sandboxOwnerWebContentsIdToTokens.get(ownerWebContentsId);
    if (tokens) {
      try {
        tokens.delete(safeToken);
      } catch {}
      if (tokens.size === 0) {
        try {
          state.sandboxOwnerWebContentsIdToTokens.delete(ownerWebContentsId);
        } catch {}
      }
    }
  }
  return true;
};

type Sandbox = {
  view: BrowserView;
  token: string;
  loaded: Promise<boolean>;
  stage: BrowserWindow | null;
};

let active: Sandbox | null = null;
let standby: Sandbox | null = null;

const projectorWindow = () => state.projector1Window as Electron.BrowserWindow | null;

const updateSandboxViewBounds = (): void => {
  const win = projectorWindow();
  if (!win || win.isDestroyed()) return;
  const [width, height] = win.getContentSize();
  active?.view.setBounds({ x: 0, y: 0, width, height });
  if (standby?.stage && !standby.stage.isDestroyed()) {
    standby.stage.setContentSize(width, height);
    standby.view.setBounds({ x: 0, y: 0, width, height });
  }
};

function detachStage(slot: Sandbox) {
  const stage = slot.stage;
  slot.stage = null;
  if (!stage || stage.isDestroyed()) return;
  stage.removeBrowserView(slot.view);
  stage.destroy();
}

function dispose(slot: Sandbox | null) {
  if (!slot) return;
  if (slot === active) active = null;
  if (slot === standby) standby = null;
  detachStage(slot);
  unregisterSandboxToken(slot.token);
  for (const [id, pending] of state.pendingSandboxRequests) {
    if (pending.token !== slot.token) continue;
    clearTimeout(pending.timeout);
    state.pendingSandboxRequests.delete(id);
    pending.resolve({ ok: false, error: "SANDBOX_DESTROYED" });
  }
  const win = projectorWindow();
  if (win && !win.isDestroyed() && win.getBrowserViews().includes(slot.view)) {
    win.removeBrowserView(slot.view);
  }
  const wc = slot.view.webContents;
  if (!wc.isDestroyed()) wc.close();
}

export function discardStandby() {
  dispose(standby);
}

const destroySandboxView = (): void => {
  discardStandby();
  dispose(active);
};

function createSandbox(event: Electron.IpcMainInvokeEvent, projectDir: string, hidden: boolean) {
  const win = projectorWindow();
  if (!win || win.isDestroyed()) throw new Error("SANDBOX_VIEW_UNAVAILABLE");
  const view = new BrowserView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(srcDir, "..", "dist", "runtime", "sandboxPreload.js"),
      backgroundThrottling: false,
      webgl: true,
      additionalArguments: ["--nwWrldRequireProject=1", `--nwWrldProjectDir=${projectDir}`],
    },
  });
  const token = `nw_${Math.random().toString(16).slice(2)}_${Date.now()}`;
  const wc = view.webContents;
  const slot: Sandbox = { view, token, stage: null, loaded: Promise.resolve(false) };
  if (hidden) standby = slot;
  else active = slot;
  const lost = () => {
    if (slot !== active && slot !== standby) return;
    if (slot === standby && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("sandbox:standby-lost", token);
    }
    dispose(slot);
  };
  try {
    if (!registerSandboxToken(event, token, projectDir).ok)
      throw new Error("TOKEN_REGISTER_FAILED");
    wc.once("render-process-gone", lost);
    wc.once("unresponsive", lost);
    wc.once("destroyed", lost);
    if (hidden) {
      wc.setAudioMuted(true);
      // Detached and fully clipped views give module constructors a zero viewport.
      slot.stage = new BrowserWindow({
        show: false,
        frame: false,
        focusable: false,
        skipTaskbar: true,
        paintWhenInitiallyHidden: true,
      });
      slot.stage.setBrowserView(view);
    } else {
      win.setBrowserView(view);
    }
    updateSandboxViewBounds();
    const url = `nw-sandbox://app/moduleSandbox.html#token=${encodeURIComponent(token)}`;
    slot.loaded = wc.loadURL(hidden ? url + "&standby=1" : url).then(
      () => true,
      () => false
    );
    return slot;
  } catch (error) {
    dispose(slot);
    throw error;
  }
}

const isProjectorEvent = (event: SenderEvent): boolean => {
  try {
    const senderId = event?.sender?.id;
    const projector = state.projector1Window as {
      isDestroyed?: unknown;
      webContents?: unknown;
    } | null;
    if (!projector || typeof projector.isDestroyed !== "function") return false;
    if ((projector as { isDestroyed: () => boolean }).isDestroyed()) return false;
    const wc = projector.webContents as { isDestroyed?: unknown; id?: unknown } | null;
    if (!wc || typeof wc.isDestroyed !== "function") return false;
    if ((wc as { isDestroyed: () => boolean }).isDestroyed()) return false;
    return typeof senderId === "number" && senderId === wc.id;
  } catch {
    return false;
  }
};

const sandboxRequestAllowedTypes = new Set([
  "initTrack",
  "invokeOnInstance",
  "introspectModule",
  "destroyTrack",
  "setMatrixForInstance",
]);

function sandboxFor(token: string): Sandbox | null {
  if (active?.token === token) return active;
  if (standby?.token === token) return standby;
  return null;
}

function sendToSandbox(payload: { token: string; [key: string]: unknown }): boolean {
  const wc = sandboxFor(payload.token)?.view.webContents;
  if (!wc || wc.isDestroyed()) return false;
  try {
    wc.send("sandbox:fromMain", payload);
    return true;
  } catch {
    return false;
  }
}

// Envelope keys differ by protocol on purpose: lifecycle channels (registerToken/ensure/
// destroy) use `reason`; the sandbox message protocol (sandbox:request) uses `error`,
// which TrackSandboxHost.isStaleTokenResult matches on. Unifying them breaks stale-token recovery.
export function registerSandboxIpc(): void {
  ipcMain.on("bridge:sandbox:registerToken", (event, token) => {
    const projectDir = getProjectDirForEvent(event);
    if (!projectDir || !isExistingDirectory(projectDir)) {
      event.returnValue = {
        ok: false,
        reason: "PROJECT_DIR_MISSING",
      };
      return;
    }
    event.returnValue = registerSandboxToken(
      event,
      token,
      projectDir
    );
  });

  ipcMain.on("bridge:sandbox:unregisterToken", (event, token) => {
    event.returnValue = unregisterSandboxToken(token);
  });

  ipcMain.handle("sandbox:ensure", async (event, hidden: unknown) => {
    if (!isProjectorEvent(event)) return { ok: false, reason: "FORBIDDEN" };
    const projectDir = getProjectDirForEvent(event);
    if (!projectDir || !isExistingDirectory(projectDir)) {
      return { ok: false, reason: "PROJECT_DIR_MISSING" };
    }

    let slot = hidden === true ? standby : active;
    const entry = slot && state.sandboxTokenToProjectDir.get(slot.token);
    if (
      !slot ||
      slot.view.webContents.isDestroyed() ||
      entry?.projectDir !== projectDir ||
      entry.ownerWebContentsId !== event.sender.id ||
      hidden === true
    ) {
      dispose(slot);
      try {
        slot = createSandbox(event, projectDir, hidden === true);
      } catch {
        return { ok: false, reason: "SANDBOX_VIEW_UNAVAILABLE" };
      }
    }
    const loaded = await slot.loaded;
    if (slot !== (hidden === true ? standby : active)) {
      return { ok: false, reason: "SANDBOX_DESTROYED" };
    }
    if (!loaded) {
      dispose(slot);
      return { ok: false, reason: "SANDBOX_LOAD_FAILED" };
    }
    return { ok: true, token: slot.token };
  });

  // Select and a method trigger can arrive back-to-back. Finish the swap before
  // the projector handles another message or that first cue goes to the old view.
  ipcMain.on("sandbox:promote", (event, token: unknown) => {
    let promoted = false;
    try {
      const win = projectorWindow();
      const next = standby;
      if (!isProjectorEvent(event) || !win || !next || next.token !== token) return;
      const entry = state.sandboxTokenToProjectDir.get(next.token);
      if (
        !entry ||
        entry.ownerWebContentsId !== event.sender.id ||
        entry.projectDir !== getProjectDirForEvent(event) ||
        next.view.webContents.isDestroyed()
      )
        return;
      const previous = active;
      if (!next.stage || next.stage.isDestroyed()) return;
      detachStage(next);
      win.setBrowserView(next.view);
      next.view.webContents.setAudioMuted(false);
      next.view.webContents.send("sandbox:fromMain", {
        __nwWrldSandbox: true,
        type: "activateStandby",
        token,
      });
      active = next;
      standby = null;
      promoted = true;
      dispose(previous);
    } catch (error) {
      console.error("[Sandbox] Standby handoff failed", error);
    } finally {
      event.returnValue = promoted;
    }
  });

  ipcMain.handle("sandbox:destroy", (event, token: unknown, hidden: unknown) => {
    if (!isProjectorEvent(event)) return { ok: false, reason: "FORBIDDEN" };
    const slot = hidden === true ? standby : active;
    if (slot && (token == null || slot.token === token)) dispose(slot);
    return { ok: true };
  });

  ipcMain.handle("sandbox:request", async (event, payload) => {
    if (!isProjectorEvent(event))
      return { ok: false, error: "FORBIDDEN" };
    const ownerId =
      typeof (event)?.sender?.id === "number"
        ? ((event).sender?.id as number)
        : null;
    const token = String((payload as { token?: unknown })?.token || "").trim();
    const type = String((payload as { type?: unknown })?.type || "").trim();
    const props = ((payload as { props?: unknown })?.props ?? {}) as Jsonish;
    if (!token) return { ok: false, error: "INVALID_TOKEN" };
    if (!type || !sandboxRequestAllowedTypes.has(type)) {
      return { ok: false, error: "INVALID_TYPE" };
    }
    const entry = state.sandboxTokenToProjectDir.get(token) || null;
    if (!entry || entry.ownerWebContentsId !== ownerId) {
      return { ok: false, error: "TOKEN_NOT_OWNED" };
    }

    let safeProps: object = {};
    try {
      const normalized = normalizeSandboxRequestProps(type, props);
      if (normalized.ok !== true) {
        return { ok: false, error: normalized.error || "INVALID_PROPS" };
      }
      safeProps = (normalized.props || {}) as object;
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "INVALID_PROPS",
      };
    }

    const requestId = `${Date.now()}:${Math.random().toString(16).slice(2)}`;
    const sent = sendToSandbox({
      __nwWrldSandbox: true,
      token,
      type,
      requestId,
      props: safeProps,
    });
    if (!sent) return { ok: false, error: "SANDBOX_UNAVAILABLE" };

    return await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        if (!state.pendingSandboxRequests.has(requestId)) return;
        state.pendingSandboxRequests.delete(requestId);
        resolve({ ok: false, error: "TIMEOUT" });
      }, 8000);
      state.pendingSandboxRequests.set(requestId, { resolve, timeout, token });
    });
  });

  ipcMain.on("sandbox:toMain", async (event, payload) => {
    const senderId =
      typeof (event)?.sender?.id === "number"
        ? ((event).sender?.id as number)
        : null;
    if (!senderId) return;
    const data = payload as unknown;
    if (!data || typeof data !== "object") return;

    const token = String((data as { token?: unknown })?.token || "").trim();

    const source = sandboxFor(token);
    if (!source || source.view.webContents.id !== senderId) return;

    if ((data as { __nwWrldSandboxPerf?: unknown }).__nwWrldSandboxPerf) {
      if (source !== active) return;
      const stats = normalizeSandboxPerfStats((data as { stats?: unknown })?.stats);
      if (!stats) return;
      const dashboard = state.dashboardWindow as {
        isDestroyed?: unknown;
        webContents?: { isDestroyed?: unknown; send?: unknown };
      } | null;
      if (
        dashboard &&
        typeof dashboard.isDestroyed === "function" &&
        !dashboard.isDestroyed() &&
        dashboard.webContents &&
        typeof dashboard.webContents.isDestroyed === "function" &&
        !dashboard.webContents.isDestroyed() &&
        typeof dashboard.webContents.send === "function"
      ) {
        dashboard.webContents.send("from-projector", {
          type: "perf:stats",
          props: stats,
        });
      }
      return;
    }

    const requestId = String((data as { requestId?: unknown })?.requestId || "").trim();
    if (!token || !requestId) return;

    if ((data as { __nwWrldSandboxResult?: unknown }).__nwWrldSandboxResult) {
      const pending = state.pendingSandboxRequests.get(requestId);
      if (!pending) return;
      if (pending.token !== token) return;
      state.pendingSandboxRequests.delete(requestId);
      try {
        clearTimeout(pending.timeout);
      } catch {}
      try {
        pending.resolve(
          normalizeSandboxResult(
            String((data as { type?: unknown })?.type || ""),
            ((data as { result?: unknown })?.result ?? null) as Jsonish
          )
        );
      } catch {}
      return;
    }

    if (
      (data as { __nwWrldSandbox?: unknown }).__nwWrldSandbox &&
      (data as { type?: unknown }).type === "sdk:readAssetText"
    ) {
      const entry = state.sandboxTokenToProjectDir.get(token) || null;
      const projectDir = entry?.projectDir || null;
      const relPath = String((data as { props?: { relPath?: unknown } })?.props?.relPath || "");
      let result: { ok: boolean; text: string | null } = { ok: false, text: null };
      if (projectDir && isExistingDirectory(projectDir)) {
        const assetsDir = path.join(projectDir, "assets");
        const fullPath = resolveWithinDir(assetsDir, relPath);
        if (fullPath) {
          const text = await readFileUtf8WithLimit(fullPath, SANDBOX_ASSET_TEXT_MAX_BYTES);
          if (typeof text === "string") {
            result = { ok: true, text };
          }
        }
      }
      sendToSandbox({
        __nwWrldSandboxResult: true,
        token,
        requestId,
        result,
      });
    }

    if (
      (data as { __nwWrldSandbox?: unknown }).__nwWrldSandbox &&
      (data as { type?: unknown }).type === "sdk:listAssets"
    ) {
      const entry = state.sandboxTokenToProjectDir.get(token) || null;
      const projectDir = entry?.projectDir || null;
      const relDir = String((data as { props?: { relDir?: unknown } })?.props?.relDir || "");
      let result: { ok: boolean; entries: string[] } = { ok: false, entries: [] };
      if (projectDir && isExistingDirectory(projectDir)) {
        const assetsDir = path.join(projectDir, "assets");
        const fullPath = resolveWithinDir(assetsDir, relDir);
        if (fullPath) {
          try {
            const stat = await fs.promises.stat(fullPath);
            if (stat && stat.isDirectory()) {
              const dirents = await fs.promises.readdir(fullPath, {
                withFileTypes: true,
              });
              const entries = dirents
                .filter((d) => d && d.isFile && d.isFile())
                .map((d) => String(d.name || ""))
                .filter(Boolean);
              result = { ok: true, entries };
            }
          } catch {}
        }
      }
      sendToSandbox({
        __nwWrldSandboxResult: true,
        token,
        requestId,
        result,
      });
    }
  });
}

export {
  updateSandboxViewBounds,
  destroySandboxView,
  unregisterSandboxToken,
  registerSandboxToken,
};
