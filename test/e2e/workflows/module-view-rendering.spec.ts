import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "playwright";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { DEFAULT_USER_DATA } from "../../../src/shared/config/defaultConfig";
import { createTestWorkspace } from "../fixtures/testWorkspace";
import { launchNwWrld } from "../fixtures/launchElectron";

const BACKGROUND = { id: "signal", label: "Signal", value: "#1e90ff" };

const MODULE_SOURCE = `/*
@nwWrld name: HalfBlock
@nwWrld imports: ModuleBase
*/
export default class HalfBlock {
  constructor(el) {
    const block = document.createElement("div");
    block.dataset.halfBlock = "painted";
    block.style.cssText = "position:absolute;left:0;top:0;width:50%;height:100%;background:${BACKGROUND.value};";
    el.appendChild(block);
  }
}`;

async function withModuleView(run: (app: ElectronApplication, view: Page) => Promise<void>) {
  const { dir, cleanup } = await createTestWorkspace();
  const json = path.join(dir, "nw_wrld_data", "json");
  await fs.mkdir(json, { recursive: true });
  await fs.mkdir(path.join(dir, "modules"));
  await fs.writeFile(path.join(dir, "modules", "HalfBlock.js"), MODULE_SOURCE);
  await fs.writeFile(
    path.join(json, "config.json"),
    JSON.stringify({
      aspectRatios: [{ id: "default", label: "Default", width: "100vw", height: "100vh" }],
      backgroundColors: [{ id: "grey", label: "Grey", value: "#151715" }, BACKGROUND],
      autoRefresh: false,
    })
  );
  await fs.writeFile(
    path.join(json, "userData.json"),
    JSON.stringify({
      config: { ...DEFAULT_USER_DATA.config, bgColor: BACKGROUND.id, activeTrackId: 1 },
      sets: [
        {
          id: "set_1",
          name: "First",
          tracks: [
            {
              id: 1,
              name: "Alpha",
              trackSlot: 1,
              modules: [{ id: "Alpha", type: "HalfBlock" }],
              modulesData: { Alpha: { constructor: [], methods: {} } },
              channelMappings: {},
            },
          ],
        },
      ],
    })
  );
  await fs.writeFile(
    path.join(json, "appState.json"),
    JSON.stringify({ activeSetId: "set_1", activeTrackId: 1 })
  );

  const app = await launchNwWrld({ projectDir: dir });
  try {
    const paintedView = async () => {
      for (const page of app.windows()) {
        if (!page.url().startsWith("nw-sandbox://")) continue;
        const painted = await page
          .evaluate(() => document.querySelector("[data-half-block]") !== null)
          .catch(() => false);
        if (painted) return page;
      }
      return null;
    };
    await expect.poll(async () => (await paintedView()) !== null, { timeout: 30_000 }).toBe(true);
    await run(app, (await paintedView())!);
  } finally {
    try {
      await app.close();
    } catch {}
    await cleanup();
  }
}

test("the module view can create a WebGL2 context", async () => {
  await withModuleView(async (_app, view) => {
    const context = await view.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const state = gl ? { created: true, lost: gl.isContextLost() } : { created: false };
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      return state;
    });

    expect(context).toEqual({ created: true, lost: false });
  });
});

test("the projector background colour shows through the module view where the module paints nothing", async () => {
  await withModuleView(async (app) => {
    const composite = () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const projector = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes("projector.html")
        );
        const view = (projector?.contentView.children as Electron.WebContentsView[] | undefined)
          ?.map((child) => child.webContents)
          .find((wc) => wc?.getURL().includes("moduleSandbox.html"));
        if (!projector || !view) return null;
        // A window capture leaves out the views attached to it, so each layer is captured on
        // its own and blended the way the window stacks them: module view over projector page.
        const [under, over] = await Promise.all([projector.capturePage(), view.capturePage()]);
        const pixelAt = (image: Electron.NativeImage, fx: number, fy: number) => {
          const { width, height } = image.getSize();
          const offset = (Math.floor(height * fy) * width + Math.floor(width * fx)) * 4;
          return Array.from(image.toBitmap().subarray(offset, offset + 4));
        };
        const blendAt = (fx: number, fy: number) => {
          const top = pixelAt(over, fx, fy);
          const bottom = pixelAt(under, fx, fy);
          if (top.length < 4 || bottom.length < 4) return null;
          return {
            colour: [0, 1, 2].map((c) => Math.round(top[c] + (bottom[c] * (255 - top[3])) / 255)),
            viewAlpha: top[3],
          };
        };
        return { painted: blendAt(0.25, 0.5), unpainted: blendAt(0.75, 0.5) };
      });

    // Captures come back in the display's colour space, so the expected colour is the block
    // the module paints in the same hex, read from the same capture, and not the hex itself.
    await expect(async () => {
      const pixels = await composite();
      expect(pixels?.painted?.viewAlpha).toBe(255);
      expect(pixels?.unpainted).toEqual({ colour: pixels?.painted?.colour, viewAlpha: 0 });
    }).toPass({ timeout: 15_000 });
  });
});
