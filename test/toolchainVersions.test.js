const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");
const readText = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8");
const pkg = JSON.parse(readText("package.json"));

const major = (version) => Number(/\d+/.exec(String(version))[0]);
const versionParts = (range) =>
  /(\d+)\.(\d+)\.(\d+)/
    .exec(String(range))
    .slice(1)
    .map(Number);
const isAtLeast = (a, b) => {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
};

const workflowNodeVersions = (file) =>
  [...readText(".github", "workflows", file).matchAll(/^\s*node-version:\s*(\S+)\s*$/gm)].map(
    (m) => m[1]
  );

test("every Node version the repo declares is the major in .nvmrc", () => {
  const nvmrcMajor = major(readText(".nvmrc"));
  const ci = workflowNodeVersions("ci.yml");
  const release = workflowNodeVersions("release.yml");

  assert.equal(ci.length, 1);
  assert.equal(release.length, 3);
  assert.deepEqual(
    {
      ci: ci.map(major),
      release: release.map(major),
      types: major(pkg.devDependencies["@types/node"]),
    },
    {
      ci: [nvmrcMajor],
      release: [nvmrcMajor, nvmrcMajor, nvmrcMajor],
      types: nvmrcMajor,
    }
  );
  assert.equal(new Set(release).size, 1, "release jobs must build on one exact Node version");
});

test("engines.node is no lower than the floor the installed Electron sets", () => {
  const electronPkg = JSON.parse(readText("node_modules", "electron", "package.json"));

  assert.equal(
    isAtLeast(versionParts(pkg.engines.node), versionParts(electronPkg.engines.node)),
    true,
    `engines.node ${pkg.engines.node} is below electron's ${electronPkg.engines.node}`
  );
  assert.ok(major(readText(".nvmrc")) >= major(pkg.engines.node));
});
