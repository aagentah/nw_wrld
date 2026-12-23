import { loadJsonFileSync } from "../shared/json/jsonFileBase";
import { loadSettingsSync } from "../shared/json/configUtils";
import { getActiveSetTracks, migrateToSets } from "../shared/utils/setUtils";
import { getProjectDir } from "../shared/utils/projectDir";
import logger from "./helpers/logger";

import { getBridge, getMessaging } from "./internal/bridge";
import { queueDebugLog } from "./internal/debugLog";
import { initDashboardIpc } from "./internal/ipcFromDashboard";
import { initInputListener } from "./internal/inputListener";
import { introspectModule } from "./internal/introspection";
import {
  applyConfigSettings,
  setBg,
  toggleAspectRatioStyle,
} from "./internal/uiStyle";
import { initWorkspaceModulesChangedListener } from "./internal/workspaceEvents";
import { loadWorkspaceModuleSource } from "./internal/workspaceModules";
import {
  previewModule,
  clearPreview,
  clearPreviewForModule,
  triggerPreviewMethod,
} from "./internal/preview/previewController";
import {
  handleChannelMessage,
  buildChannelHandlerMap,
} from "./internal/track/channelDispatch";
import { executeMethods } from "./internal/track/methodExecutor";
import {
  clearPreparation,
  prepareTrack,
  reconcilePreparation,
  reportPreparation,
  deactivateActiveTrack,
  handleTrackSelection,
} from "./internal/track/trackLifecycle.js";

const Projector = {
  activeTrack: null,
  standby: null,
  activeModules: {},
  activeChannelHandlers: {},
  lastRequestedTrackName: null,
  moduleClassCache: new Map(),
  workspaceModuleSourceCache: new Map(),
  methodOptionNoRepeatCache: new Map(),
  runtimeMatrixOverrides: new Map(),
  assetsBaseUrl: null,
  trackSandboxHost: null,
  trackModuleSources: null,
  restoreTrackNameAfterPreview: null,
  workspacePath: null,
  userData: [],
  isDeactivating: false,
  isLoadingTrack: false,
  pendingTrackName: null,
  pendingReloadData: null,
  pendingWorkspaceReload: false,
  previewModuleName: null,
  previewToken: 0,
  deferredClearPreviewToken: null,
  isPreviewLoading: false,
  debugOverlayActive: false,
  debugLogQueue: [],
  debugLogTimeout: null,
  moduleIntrospectionCache: new Map(),
  renderStatusEl: null,

  getAssetsBaseUrlForSandboxToken(token: unknown) {
    const safe = String(token || "").trim();
    if (!safe) return null;
    return `nw-assets://app/${encodeURIComponent(safe)}/`;
  },

  async loadWorkspaceModuleSource(moduleType: unknown) {
    return await loadWorkspaceModuleSource.call(this, moduleType);
  },

  async loadModuleClass(moduleType: unknown) {
    return await this.loadWorkspaceModuleSource(moduleType);
  },

  logToMain(message: unknown) {
    const appBridge = (globalThis as typeof globalThis & { nwWrldAppBridge?: unknown })
      .nwWrldAppBridge as { logToMain?: (message: unknown) => unknown } | undefined;
    if (!appBridge || typeof appBridge.logToMain !== "function") return;
    appBridge.logToMain(message);
  },

  ensureRenderStatusElement() {
    if (this.renderStatusEl && this.renderStatusEl.isConnected) {
      return this.renderStatusEl;
    }
    const host = document.body || document.documentElement;
    if (!host) return null;
    const existing = document.getElementById("projector-render-status");
    if (existing) {
      this.renderStatusEl = existing;
      return existing;
    }
    const el = document.createElement("div");
    el.id = "projector-render-status";
    el.style.cssText = [
      "position:fixed",
      "inset:0",
      "display:none",
      "align-items:center",
      "justify-content:center",
      "z-index:2147483647",
      "background:rgba(0,0,0,0.65)",
      "color:#f5f5f5",
      "font-family:monospace",
      "font-size:12px",
      "letter-spacing:0.06em",
      "text-transform:uppercase",
      "pointer-events:none",
    ].join(";");
    const text = document.createElement("div");
    text.id = "projector-render-status-text";
    text.style.cssText = [
      "padding:10px 14px",
      "border:1px solid rgba(255,255,255,0.25)",
      "background:rgba(0,0,0,0.45)",
    ].join(";");
    el.appendChild(text);
    host.appendChild(el);
    this.renderStatusEl = el;
    return el;
  },

  setRenderStatus(status: unknown, message: unknown = "") {
    const statusId = String(status || "").trim();
    const el = this.ensureRenderStatusElement();
    if (!el) return;
    const textEl = el.querySelector("#projector-render-status-text");
    if (statusId === "ready" || !statusId) {
      el.style.display = "none";
      if (textEl) textEl.textContent = "";
      return;
    }
    const defaultMessage =
      statusId === "loading"
        ? "Loading track..."
        : statusId === "empty"
          ? "No enabled modules"
          : statusId === "error"
            ? "Track failed to load"
            : "Working...";
    if (textEl) {
      textEl.textContent = String(message || "").trim() || defaultMessage;
    }
    el.style.display = "flex";
  },

  queueDebugLog,
  initDashboardIpc,
  initWorkspaceModulesChangedListener,
  initInputListener,
  introspectModule,
  applyConfigSettings,
  toggleAspectRatioStyle,
  setBg,
  clearPreparation,
  prepareTrack,
  reconcilePreparation,
  reportPreparation,
  deactivateActiveTrack,
  handleTrackSelection,
  handleChannelMessage,
  buildChannelHandlerMap,
  executeMethods,
  previewModule,
  clearPreview,
  clearPreviewForModule,
  triggerPreviewMethod,

  init() {
    this.loadUserData();
    this.settings = loadSettingsSync();
    this.applyConfigSettings();

    {
      const messaging = getMessaging();
      messaging?.sendToDashboard?.("projector-ready", {});
    }

    getBridge()?.sandbox?.onStandbyLost?.((token) => {
      if (this.standby?.host.token === token) this.clearPreparation();
    });
    this.reportPreparation();
    this.initWorkspaceModulesChangedListener();
    this.initDashboardIpc();
    this.initInputListener();
  },

  loadUserData(activeSetIdOverride: unknown = null) {
    const parsedData = loadJsonFileSync(
      "userData.json",
      { config: {}, sets: [] },
      "Could not load userData.json, initializing with empty data."
    );
    const migratedData = migrateToSets(parsedData);

    let activeSetId: unknown = null;
    if (activeSetIdOverride) {
      activeSetId = activeSetIdOverride;
    } else {
      const appState = loadJsonFileSync(
        "appState.json",
        { activeSetId: null, workspacePath: null },
        "Could not load appState.json, initializing with defaults."
      );
      activeSetId = (appState as { activeSetId?: unknown } | null)?.activeSetId || null;
      const projectDir = getProjectDir();
      this.workspacePath =
        projectDir ||
        (appState as { workspacePath?: unknown } | null)?.workspacePath ||
        null;
    }

    this.userData = getActiveSetTracks(migratedData, activeSetId);
    const config =
      migratedData && typeof migratedData === "object" && "config" in migratedData
        ? (migratedData as { config?: unknown }).config
        : null;
    this.config = config && typeof config === "object" ? config : {};
    this.inputType =
      this.config &&
      typeof this.config === "object" &&
      "input" in this.config &&
      (this.config as { input?: unknown }).input &&
      typeof (this.config as { input?: unknown }).input === "object" &&
      "type" in ((this.config as { input?: unknown }).input as object)
        ? String(
            (
              (this.config as { input?: unknown }).input as { type?: unknown }
            ).type || ""
          ) || "midi"
        : "midi";
    logger.log(
      `✅ [Projector] Loaded ${this.userData.length} tracks from set: ${activeSetId || "default"}`
    );
  },

  refreshPage() {
    window.location.reload();
  },
};

export default Projector;

