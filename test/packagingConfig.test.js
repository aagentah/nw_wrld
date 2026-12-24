const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");

const readText = (p) => fs.readFileSync(p, "utf8");

const assertFileExists = (p) => {
  assert.equal(fs.existsSync(p), true, `Expected file to exist: ${p}`);
};

test("packaging config references build resources that exist", () => {
  const pkgPath = path.join(repoRoot, "package.json");
  const pkg = JSON.parse(readText(pkgPath));
  const build = pkg && pkg.build ? pkg.build : null;
  assert.equal(typeof build, "object");

  const buildResourcesDir =
    build && build.directories && typeof build.directories.buildResources === "string"
      ? build.directories.buildResources
      : "build";

  const mac = build && build.mac ? build.mac : null;
  assert.equal(typeof mac, "object");
  assert.equal(typeof mac.entitlements, "string");
  assert.equal(typeof mac.entitlementsInherit, "string");
  assert.equal(typeof mac.icon, "string");
  assert.match(String(mac.x64ArchFiles), /jazz-midi/);

  const win = build && build.win ? build.win : null;
  assert.equal(typeof win, "object");
  assert.equal(typeof win.icon, "string");

  assertFileExists(path.join(repoRoot, buildResourcesDir, "logo.icns"));
  assertFileExists(path.join(repoRoot, buildResourcesDir, "logo.png"));
  assertFileExists(path.join(repoRoot, buildResourcesDir, "logo.ico"));

  assertFileExists(path.join(repoRoot, mac.entitlements));
  assertFileExists(path.join(repoRoot, mac.entitlementsInherit));

  assertFileExists(path.join(repoRoot, win.icon));
});

test("macOS entitlements files look like valid plists (text sanity check)", () => {
  const pkg = JSON.parse(readText(path.join(repoRoot, "package.json")));
  const mac = pkg.build.mac;
  const entitlements = readText(path.join(repoRoot, mac.entitlements));
  const inherit = readText(path.join(repoRoot, mac.entitlementsInherit));

  for (const [name, content] of [
    ["entitlements", entitlements],
    ["entitlementsInherit", inherit],
  ]) {
    const trimmed = String(content || "").trim();
    assert.equal(trimmed.startsWith("<?xml"), true, `${name} should start with XML header`);
    assert.equal(trimmed.includes("<plist"), true, `${name} should include <plist> root`);
    assert.equal(trimmed.includes("</plist>"), true, `${name} should close </plist> root`);
  }
});

test("gitignore does not accidentally drop required build resources", () => {
  const gitignore = readText(path.join(repoRoot, ".gitignore"));
  assert.equal(gitignore.includes("build/*"), true);
  assert.equal(gitignore.includes("!build/entitlements.mac.plist"), true);
  assert.equal(gitignore.includes("!build/entitlements.mac.inherit.plist"), true);
  assert.equal(gitignore.includes("!build/logo.icns"), true);
  assert.equal(gitignore.includes("!build/logo.png"), true);
  assert.equal(gitignore.includes("!build/logo.ico"), true);
});


const workflowsDir = path.join(repoRoot, ".github", "workflows");

const workflowLines = (file) => readText(path.join(workflowsDir, file)).split("\n");

test("workflows pin every action to a commit and keep checkouts free of stored credentials", () => {
  const files = fs.readdirSync(workflowsDir).filter((f) => f.endsWith(".yml"));
  assert.equal(files.length > 0, true);
  for (const file of files) {
    const lines = workflowLines(file);
    lines.forEach((line, i) => {
      const uses = line.match(/^\s*-?\s*uses:\s*(\S+)/);
      if (!uses) return;
      assert.match(
        uses[1],
        /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/,
        `${file}:${i + 1} should pin ${uses[1]} to a full commit SHA`
      );
      if (!uses[1].startsWith("actions/checkout@")) return;
      const rest = lines.slice(i + 1);
      const end = rest.findIndex((l) => /^\s*- /.test(l) || /^\S/.test(l));
      const step = end === -1 ? rest : rest.slice(0, end);
      assert.equal(
        step.some((l) => /^\s*persist-credentials:\s*false\s*$/.test(l)),
        true,
        `${file}:${i + 1} checkout should set persist-credentials: false`
      );
    });
  }
});

test("release workflow grants repository write access to the publish job only", () => {
  const lines = workflowLines("release.yml");
  const top = lines.indexOf("permissions:");
  assert.notEqual(top, -1);
  assert.equal(lines[top + 1], "  contents: read");

  const writes = lines
    .map((l, i) => (/^\s*contents:\s*write\s*$/.test(l) ? i : -1))
    .filter((i) => i !== -1);
  assert.equal(writes.length, 1);

  const publishJob = lines.indexOf("  github_release:");
  assert.notEqual(publishJob, -1);
  assert.equal(writes[0] > publishJob, true);
  const between = lines.slice(publishJob + 1, writes[0]);
  assert.equal(
    between.some((l) => /^ {2}[A-Za-z_][\w-]*:\s*$/.test(l)),
    false
  );
});

test("ci workflow runs with a read-only token", () => {
  const lines = workflowLines("ci.yml");
  const top = lines.indexOf("permissions:");
  assert.notEqual(top, -1);
  assert.equal(lines[top + 1], "  contents: read");
});
