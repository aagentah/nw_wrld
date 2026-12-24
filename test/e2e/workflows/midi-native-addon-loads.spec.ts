import { expect, test } from "@playwright/test";

import { createTestWorkspace } from "../fixtures/testWorkspace";
import { launchNwWrld } from "../fixtures/launchElectron";
import { getDashboardAndProjectorWindows, waitForProjectReady } from "../fixtures/windowHelpers";

test("listing MIDI devices loads the native MIDI addon in the main process", async () => {
  const { dir, cleanup } = await createTestWorkspace();
  const app = await launchNwWrld({ projectDir: dir });

  try {
    await app.firstWindow();
    const { dashboard } = await getDashboardAndProjectorWindows(app);
    await waitForProjectReady(dashboard);

    const devices = await dashboard.evaluate(() =>
      globalThis.nwWrldBridge?.messaging?.getMidiDevices?.()
    );
    // A failed addon load also resolves to an empty list, so the loaded binary is the proof.
    const loadedAddons = await app.evaluate(() => {
      const report = process.report.getReport() as unknown as { sharedObjects: string[] };
      return report.sharedObjects.filter((file) => /[\\/]jazz-midi[\\/].*\.node$/.test(file));
    });

    expect(Array.isArray(devices)).toBe(true);
    expect(loadedAddons).toHaveLength(1);
  } finally {
    try {
      await app.close();
    } catch {}
    await cleanup();
  }
});
