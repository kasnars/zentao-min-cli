import { execFileSync, execSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  lstatSync,
  readdirSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.env.npm_execpath;
assert(npm, "Run npm run test:package");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const temp = mkdtempSync(join(tmpdir(), "zt-package-"));
const prefix = join(temp, "global prefix");
const home = join(temp, "config home");
const ztHome = join(temp, "persistent login");
const bin = process.platform === "win32" ? prefix : join(prefix, "bin");
const env = {
  ...process.env,
  PATH: bin + delimiter + process.env.PATH,
  CODEX_HOME: home,
  ZT_HOME: ztHome,
  npm_config_cache: process.env.npm_config_cache || join(temp, "npm-cache"),
};
const nodeModules =
  process.platform === "win32"
    ? join(prefix, "node_modules")
    : join(prefix, "lib", "node_modules");
const installed = join(nodeModules, ...pkg.name.split("/"));
const skill = (role) => join(home, "skills", "zentao-min-" + role);
// Independently prove the link resolves to the exact installed file,
// even when Windows expands an 8.3 path alias through a junction.
const assertSameFile = (actual, expected) => {
  const a = statSync(actual, { bigint: true });
  const b = statSync(expected, { bigint: true });
  assert.equal(a.dev, b.dev);
  assert.notEqual(a.ino, 0n);
  assert.equal(a.ino, b.ino);
};

const npmRun = (args, cwd = root) =>
  execFileSync(process.execPath, [npm, ...args], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
const run = (cmd) =>
  execSync(cmd, {
    cwd: temp,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
try {
  const pack = JSON.parse(
    npmRun(["pack", "--json", "--pack-destination", temp]),
  )[0];
  const paths = pack.files.map((f) => f.path);
  assert(
    paths.includes("dist/index.js") &&
      paths.includes("dist/skills.js") &&
      paths.includes("skills/zentao-min-dev/zt.mjs"),
  );
  assert(
    !paths.some((p) =>
      /^(?:src|tests|\.git|\.env|node_modules|dist\/.*\.map)/.test(p),
    ),
  );
  const tarball = join(temp, pack.filename);
  npmRun([
    "install",
    "--global",
    "--prefix",
    prefix,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    tarball,
  ]);
  assert.equal(run("zt --version"), pkg.version);
  assert.match(run("zt --help"), /skills install/);
  run("zt skills install");
  for (const role of ["dev", "qa"]) {
    assertSameFile(
      skill(role),
      join(installed, "skills", "zentao-min-" + role),
    );
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [join(skill(role), "zt.mjs"), temp, "--help"],
        { env, encoding: "utf8" },
      ),
    );
    assert.equal(result.ok, true);
    assert.match(result.data.help, /zt --version/);
  }
  run("zt skills install"); // idempotent
  // No ZenTao account is configured on this isolated installation. The
  // diagnostic may fail overall, but the package/CLI/Skill probes must pass.
  let diagnosis;
  try {
    diagnosis = JSON.parse(run("zt doctor"));
  } catch (e) {
    diagnosis = JSON.parse(String(e.stdout));
  }
  for (const name of ["cli", "build", "skill-dev", "skill-qa"]) {
    const probe = diagnosis.checks.find((c) => c.name === name);
    assert.equal(probe?.status, "ok", JSON.stringify(probe));
  }
  mkdirSync(ztHome, { recursive: true });
  const loginFile = join(ztHome, "dev.json");
  const fixture = JSON.stringify({
    base: "http://127.0.0.1:1",
    token: "test-only",
    account: "synthetic",
  });
  writeFileSync(loginFile, fixture);
  // A local-only second version from the actual packed installation. No registry publication.
  const updated = join(temp, "next");
  mkdirSync(updated);
  for (const f of readdirSync(installed)) {
    if (f !== "node_modules")
      cpSync(join(installed, f), join(updated, f), { recursive: true });
  }
  const nextPkg = JSON.parse(
    readFileSync(join(updated, "package.json"), "utf8"),
  );
  nextPkg.version = pkg.version + "-upgrade-test";
  writeFileSync(join(updated, "package.json"), JSON.stringify(nextPkg));
  const nextPack = JSON.parse(
    npmRun(
      ["pack", "--ignore-scripts", "--json", "--pack-destination", temp],
      updated,
    ),
  )[0];
  npmRun([
    "install",
    "--global",
    "--prefix",
    prefix,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    join(temp, nextPack.filename),
  ]);
  assert.equal(run("zt --version"), nextPkg.version);
  assert.equal(readFileSync(loginFile, "utf8"), fixture);
  for (const role of ["dev", "qa"]) {
    assertSameFile(
      skill(role),
      join(installed, "skills", "zentao-min-" + role),
    );
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [join(skill(role), "zt.mjs"), temp, "--help"],
        { env, encoding: "utf8" },
      ),
    );
    assert.equal(result.ok, true);
  }
  // Reinstall after upgrading, then uninstall through the same package path.
  run("zt skills install");
  run("zt skills uninstall dev");
  assert.throws(() => lstatSync(skill("dev")));
  mkdirSync(skill("dev"), { recursive: true });
  const marker = join(skill("dev"), "user-file.txt");
  writeFileSync(marker, "keep");
  assert.throws(() => run("zt skills install"));
  assert.throws(() => run("zt skills uninstall"));
  assert.equal(readFileSync(marker, "utf8"), "keep");
  assert(lstatSync(skill("qa")).isSymbolicLink());
  run("zt skills uninstall qa");
  assert.throws(() => lstatSync(skill("qa")));
  const other = join(temp, "unrelated skill directory");
  mkdirSync(other);
  writeFileSync(join(other, "marker.txt"), "keep");
  symlinkSync(
    other,
    skill("qa"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => run("zt skills install qa"));
  assert.throws(() => run("zt skills uninstall qa"));
  assertSameFile(skill("qa"), other);
  assert.equal(readFileSync(join(other, "marker.txt"), "utf8"), "keep");
  unlinkSync(skill("qa"));

  npmRun(["uninstall", "--global", "--prefix", prefix, pkg.name]);
  assert.equal(readFileSync(loginFile, "utf8"), fixture);
  console.log(
    "Packed global CLI, Skill lifecycle, upgrade, conflict preservation, and local configuration checks passed.",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
