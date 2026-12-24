const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");

const withElectronStub = (stub, run) => {
  const electronPath = require.resolve("electron");
  const previous = require.cache[electronPath];
  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: stub,
  };
  try {
    return run();
  } finally {
    if (previous) require.cache[electronPath] = previous;
    else delete require.cache[electronPath];
  }
};

const listSourceFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(ts|js)$/.test(entry.name) ? [full] : [];
  });

test("the OS bridge registers the open-external channel and nothing else", () => {
  const channels = [];
  withElectronStub(
    {
      ipcMain: { on: (channel) => channels.push(channel) },
      shell: { openExternal: async () => {} },
    },
    () => {
      const modulePath = path.join(
        repoRoot,
        "dist",
        "runtime",
        "main",
        "mainProcess",
        "ipcBridge",
        "registerOsBridge.js"
      );
      delete require.cache[modulePath];
      require(modulePath).registerOsBridge();
    }
  );

  assert.deepEqual(channels, ["bridge:os:openExternal"]);
});

test("no main-process or preload source refers to the clipboard", () => {
  const files = [
    ...listSourceFiles(path.join(repoRoot, "src", "main")),
    path.join(repoRoot, "src", "preload.ts"),
    path.join(repoRoot, "src", "sandboxPreload.ts"),
  ];
  const offenders = files
    .filter((file) => /clipboard/i.test(fs.readFileSync(file, "utf8")))
    .map((file) => path.relative(repoRoot, file));

  assert.deepEqual(offenders, []);
});
