const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const windowsSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "main", "mainProcess", "windows.ts"),
  "utf8"
);

test("the projector window opts out of rounded corners and shadow on Linux only", () => {
  const start = windowsSource.indexOf("const createProjectorWindow");
  const projectorOptions = windowsSource.slice(
    start,
    windowsSource.indexOf("hardenWindowNavigation(projectorWindow)", start)
  );

  assert.match(
    projectorOptions,
    /process\.platform === "linux"\s*\?\s*\{\s*roundedCorners: false,\s*hasShadow: false\s*\}\s*:\s*\{\}/
  );
});
