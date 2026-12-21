import { expect, test } from "@playwright/test";
import type { ElectronApplication } from "playwright";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DEFAULT_USER_DATA } from "../../../src/shared/config/defaultConfig";
import { createTestWorkspace } from "../fixtures/testWorkspace";
import { launchNwWrld } from "../fixtures/launchElectron";

async function withTracks(
  run: (app: ElectronApplication, file: string) => Promise<void>,
  preloadNextTrack = true,
  trackCount = 3
) {
  const { dir, cleanup } = await createTestWorkspace();
  const json = path.join(dir, "nw_wrld_data", "json");
  const file = path.join(json, "userData.json");
  await fs.mkdir(json, { recursive: true });
  await fs.mkdir(path.join(dir, "modules"));
  await fs.mkdir(path.join(dir, "assets"));
  await fs.writeFile(path.join(dir, "assets", "cue.txt"), "ready");
  await fs.writeFile(
    path.join(dir, "modules", "Probe.js"),
    `/*
@nwWrld name: Probe
@nwWrld imports: readText
*/
export default class Probe {
  constructor(el) {
    this.el = el;
    const render = () => {
      el.dataset.frames = String(Number(el.dataset.frames || 0) + 1);
      requestAnimationFrame(render);
    };
    requestAnimationFrame(render);
  }
  async load() { this.el.textContent = await readText("cue.txt"); }
  tick() { this.el.textContent = "triggered"; }
}`
  );
  const names = Array.from(
    { length: trackCount },
    (_, i) => ["Alpha", "Beta", "Gamma"][i] ?? `Probe ${i + 1}`
  );
  const tracks = names.map((name, i) => ({
    id: i + 1,
    name,
    trackSlot: i + 1,
    modules: [{ id: name, type: "Probe" }],
    modulesData: {
      [name]: { constructor: [{ name: "load" }], methods: { 1: [{ name: "tick" }] } },
    },
    channelMappings: { 1: 1 },
  }));
  const config = {
    ...DEFAULT_USER_DATA.config,
    preloadNextTrack,
    activeTrackId: 1,
    sequencerMode: false,
    input: { ...DEFAULT_USER_DATA.config.input, deviceId: "e2e-midi-1" },
  };
  await fs.writeFile(
    file,
    JSON.stringify({ config, sets: [{ id: "set_1", name: "First", tracks }] })
  );
  await fs.writeFile(
    path.join(json, "appState.json"),
    JSON.stringify({ activeSetId: "set_1", activeTrackId: 1 })
  );
  const app = await launchNwWrld({ projectDir: dir, env: { NW_WRLD_TEST_MIDI_MOCK: "1" } });
  try {
    await expect
      .poll(() => app.windows().some((p) => p.url().includes("dashboard.html")))
      .toBe(true);
    await expect
      .poll(async () => (await views(app))[0])
      .toMatchObject({ active: true, name: "Alpha", text: "ready" });
    await run(app, file);
  } finally {
    await app.close();
    await cleanup();
  }
}

const views = (app: ElectronApplication) =>
  app.evaluate(async ({ BrowserWindow, webContents }) => {
    const projector = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes("projector.html")
    );
    const visible = projector?.getBrowserViews().find((v) => v.getBounds().x === 0)?.webContents.id;
    const rows = await Promise.all(
      webContents
        .getAllWebContents()
        .filter((wc) => wc.getURL().includes("moduleSandbox.html"))
        .map(async (wc) => {
          const el = await wc
            .executeJavaScript(
              `(() => {
        const cell = document.querySelector("[data-instance-id]");
        return { name: cell?.dataset.instanceId, text: cell?.textContent, width: cell?.clientWidth };
      })()`
            )
            .catch(() => ({}));
          return { ...el, id: wc.id, active: wc.id === visible, muted: wc.isAudioMuted() };
        })
    );
    return rows.sort((a, b) => Number(b.active) - Number(a.active));
  });

test("manual prepare replaces the hidden next view and reuses its loaded assets on select", async () => {
  await withTracks(async (app) => {
    const page = app.windows().find((w) => w.url().includes("dashboard.html"))!;
    await page.getByText("TRACKS", { exact: true }).click();
    await expect(page.getByLabel("Beta prepared")).toBeVisible();
    const [first, next] = await views(app);
    expect(first).toMatchObject({ active: true, name: "Alpha", text: "ready" });
    expect(next).toMatchObject({
      active: false,
      name: "Beta",
      muted: true,
      text: "ready",
      width: first.width,
    });
    expect(first.width).toBeGreaterThan(0);
    const prepare = page.getByRole("button", { name: "Prepare Gamma" });
    const row = page.locator('label[for="track-3"]').locator("..");
    const initialHeight = await row.evaluate((el) => el.offsetHeight);
    const buttonSize = await prepare.boundingBox();
    const loading = await prepare.evaluate((button: HTMLButtonElement) => {
      // Capture the transient state even when the module loads between Playwright calls.
      return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          if (button.isConnected && button.getAttribute("aria-busy") !== "true") return;
          observer.disconnect();
          resolve({
            disabled: button.disabled,
            spinner: !!button.querySelector("svg"),
            width: button.offsetWidth,
            height: button.offsetHeight,
            rowHeight: button.parentElement?.parentElement?.offsetHeight,
          });
        });
        observer.observe(button.parentElement!, { attributes: true, childList: true, subtree: true });
        button.click();
      });
    });
    expect(loading).toEqual({
      disabled: true,
      spinner: true,
      width: buttonSize!.width,
      height: buttonSize!.height,
      rowHeight: initialHeight,
    });
    await expect(page.getByLabel("Gamma prepared")).toBeVisible();
    expect(await row.evaluate((el) => el.offsetHeight)).toBe(initialHeight);
    const before = await views(app);
    expect(before).toHaveLength(2);
    expect(before[0]).toEqual(first);
    await page.locator('label[for="track-3"]').click();
    await expect.poll(() => views(app)).toEqual([{ ...before[1], active: true, muted: false }]);
  });
});

test("MIDI Prepare Track and Select work independently with sequential preloading disabled", async () => {
  await withTracks(async (app, file) => {
    const page = app.windows().find((w) => w.url().includes("dashboard.html"))!;
    await page.getByText("SETTINGS", { exact: true }).click();
    const heading = page.getByRole("heading", { name: "Preload next track" });
    const preload = page.getByRole("checkbox", { name: "Preload next track" });
    await expect(preload).toBeChecked();
    await heading.click();
    await expect(preload).toBeChecked();
    await preload.click();
    await expect(preload).not.toBeChecked();
    await page.getByText("CONFIGURE MAPPINGS", { exact: true }).click();
    await page.getByLabel("Prepare Track MIDI channel").selectOption("3");
    await page.getByText("BACK", { exact: true }).click();
    await page.getByText("CLOSE", { exact: true }).click();
    await expect
      .poll(async () => JSON.parse(await fs.readFile(file, "utf8")).config)
      .toMatchObject({ preloadNextTrack: false, input: { trackPrepareChannel: 3 } });
    await expect.poll(() => views(app)).toHaveLength(1);
    await page.getByText("TRACKS", { exact: true }).click();
    const note = (channel: number, key: number) =>
      page.evaluate(
        ([channel, note]) =>
          globalThis.nwWrldBridge?.testing?.midi?.noteOn?.({
            deviceId: "e2e-midi-1",
            channel,
            note,
            velocity: 1,
          }),
        [channel, key]
      );
    expect(await note(3, 62)).toEqual({ ok: true });
    await expect(page.getByLabel("Gamma prepared")).toBeVisible();
    const [first, next] = await views(app);
    expect(first.name).toBe("Alpha");
    await note(2, 62);
    await note(1, 60);
    await expect
      .poll(() => views(app))
      .toEqual([{ ...next, active: true, muted: false, text: "triggered" }]);
  });
});

test("a waiting module stops drawing frames until it becomes active", async () => {
  await withTracks(async (app) => {
    const page = app.windows().find((w) => w.url().includes("dashboard.html"))!;
    await page.getByText("TRACKS", { exact: true }).click();
    await expect(page.getByLabel("Beta prepared")).toBeVisible();
    const frames = (name: string) =>
      app.evaluate(async ({ webContents }, target) => {
        const counts = await Promise.all(
          webContents
            .getAllWebContents()
            .filter((wc) => wc.getURL().includes("moduleSandbox.html"))
            .map((wc) =>
              wc.executeJavaScript(
                `Number(document.querySelector('[data-instance-id="${target}"]')?.dataset.frames || 0)`
              )
            )
        );
        return Math.max(0, ...counts);
      }, name);
    await expect.poll(() => frames("Beta")).toBeGreaterThan(0);
    const waiting = await frames("Beta");
    const live = await frames("Alpha");
    await expect.poll(() => frames("Alpha")).toBeGreaterThan(live + 3);
    expect(await frames("Beta")).toBe(waiting);
    await page.locator('label[for="track-2"]').click();
    await expect.poll(() => frames("Beta")).toBeGreaterThan(waiting);
  });
});

test("refreshing the projector retires a manual standby even with automation off", async () => {
  await withTracks(async (app) => {
    const page = app.windows().find((w) => w.url().includes("dashboard.html"))!;
    await page.getByText("TRACKS", { exact: true }).click();
    await page.getByRole("button", { name: "Prepare Gamma" }).click();
    await expect(page.getByLabel("Gamma prepared")).toBeVisible();
    const [live] = await views(app);
    await app
      .windows()
      .find((w) => w.url().includes("projector.html"))!
      .reload();
    await expect.poll(() => views(app)).toEqual([live]);
    await expect(page.getByRole("button", { name: "Prepare Gamma" })).toBeVisible();
  }, false);
});

test("large sets support creating, duplicating, preparing, editing and mapping tracks", async () => {
  await withTracks(async (app, file) => {
    const page = app.windows().find((w) => w.url().includes("dashboard.html"))!;
    const stored = async () => JSON.parse(await fs.readFile(file, "utf8"));
    const tracks = page.getByText("TRACKS", { exact: true });
    await tracks.click();
    await page.getByTestId("duplicate-track").last().click();
    await expect(page.getByTestId("duplicate-track")).toHaveCount(56);
    await expect.poll(async () => (await stored()).sets[0].tracks[55]?.trackSlot).toBe(56);
    await page.getByRole("button", { name: "Prepare Probe 55", exact: true }).click();
    await expect(page.getByLabel("Probe 55 prepared", { exact: true })).toBeVisible();
    await page.getByText("Create Track", { exact: true }).click();
    await page.getByPlaceholder("My Performance Track").fill("Next cue");
    await expect(page.getByLabel("Track Number", { exact: true })).toHaveValue("57");
    await page.getByText("Create Track", { exact: true }).click();
    await expect.poll(async () => (await stored()).sets[0].tracks[56]?.trackSlot).toBe(57);
    await tracks.click();
    await page.getByTestId("edit-track").last().click();
    const number = page.getByLabel("Track Number", { exact: true });
    await expect(number).toHaveValue("57");
    await number.selectOption("58");
    await expect.poll(async () => (await stored()).sets[0].tracks[56]?.trackSlot).toBe(58);
    await page.getByText("Close", { exact: true }).click();
    await page.getByText("CLOSE", { exact: true }).click();
    await page.getByText("SETTINGS", { exact: true }).click();
    await page.getByText("CONFIGURE MAPPINGS", { exact: true }).click();
    const pitch = page.getByLabel("Track 58", { exact: true });
    await expect(pitch).toHaveValue("");
    await page.getByLabel("Track 1", { exact: true }).selectOption("");
    await pitch.selectOption("0");
    await page.getByText("MIDI (Exact Note)", { exact: true }).click();
    const note = page.getByLabel("Track 58", { exact: true });
    await expect(note).toHaveValue("");
    await note.selectOption("0");
    await page.getByText("OSC", { exact: true }).click();
    const address = page.getByLabel("Track 58", { exact: true });
    await expect(address).toHaveValue("/track/58");
    await address.fill("/track/next");
    await expect.poll(async () => (await stored()).config.trackMappings).toMatchObject({
      midi: { pitchClass: { 1: "", 58: 0 }, exactNote: { 58: 0 } },
      osc: { 58: "/track/next" },
    });
  }, false, 55);
});
