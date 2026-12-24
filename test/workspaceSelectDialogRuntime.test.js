const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const runtimeDir = path.join(__dirname, "..", "dist", "runtime", "main", "mainProcess");
const workspaceModulePath = path.join(runtimeDir, "workspace.js");
const { state } = require(path.join(runtimeDir, "state.js"));

const DOCUMENTS_DIR = path.join(os.tmpdir(), "nw_wrld-documents-stub");

const openProjectPicker = async (currentProjectDir) => {
  const electronPath = require.resolve("electron");
  const previousElectron = require.cache[electronPath];
  const previousProjectDir = state.currentProjectDir;
  const handlers = new Map();
  const dialogOptions = [];

  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: {
      app: { getPath: (name) => (name === "documents" ? DOCUMENTS_DIR : "") },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      dialog: {
        showOpenDialog: async (options) => {
          dialogOptions.push(options);
          return { canceled: true, filePaths: [] };
        },
      },
    },
  };

  try {
    delete require.cache[workspaceModulePath];
    const { registerWorkspaceSelectionIpc } = require(workspaceModulePath);
    registerWorkspaceSelectionIpc({ createWindow: () => {} });
    state.currentProjectDir = currentProjectDir;
    const result = await handlers.get("workspace:select")();
    assert.deepEqual(result, { cancelled: true });
    assert.equal(dialogOptions.length, 1);
    return dialogOptions[0];
  } finally {
    state.currentProjectDir = previousProjectDir;
    delete require.cache[workspaceModulePath];
    if (previousElectron) require.cache[electronPath] = previousElectron;
    else delete require.cache[electronPath];
  }
};

test("the project picker starts beside the current project", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "nw_wrld-picker-"));
  try {
    const projectDir = path.join(parent, "my-project");
    fs.mkdirSync(projectDir);

    const options = await openProjectPicker(projectDir);

    assert.equal(options.defaultPath, parent);
    assert.deepEqual(options.properties, ["openDirectory", "createDirectory"]);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the project picker starts in Documents when no project is open", async () => {
  const options = await openProjectPicker(null);

  assert.equal(options.defaultPath, DOCUMENTS_DIR);
});

test("the project picker starts in Documents when the project's parent folder is gone", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "nw_wrld-picker-"));
  const projectDir = path.join(parent, "my-project");
  fs.rmSync(parent, { recursive: true, force: true });

  const options = await openProjectPicker(projectDir);

  assert.equal(options.defaultPath, DOCUMENTS_DIR);
});
