import { ipcMain, shell } from "electron";

import { normalizeOpenExternalUrl } from "../../../shared/validation/openExternalValidation";

export function registerOsBridge(): void {
  ipcMain.on("bridge:os:openExternal", (event, url) => {
    try {
      const normalized = normalizeOpenExternalUrl(url);
      if (!normalized) {
        event.returnValue = false;
        return;
      }
      shell.openExternal(normalized).catch(() => {});
      event.returnValue = true;
    } catch {
      event.returnValue = false;
    }
  });
}

