// Explicit local integration test. Uses two already authenticated local profiles.
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const [product, project, execution, moduleId, story] = process.argv.slice(2);
assert(
  [product, project, execution, moduleId, story].every((v) => /^\d+$/.test(v)),
  "provide product project execution module story",
);
const home = process.env.ZT_HOME || join(homedir(), ".zentao-min-cli");
const bases = ["dev", "qa"].map(
  (role) => JSON.parse(readFileSync(join(home, role + ".json"), "utf8")).base,
);
assert(
  bases[0] === bases[1] &&
    ["127.0.0.1", "[::1]", "localhost"].includes(new URL(bases[0]).hostname),
);
function call(role, ...args) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      ["dist/index.js", "--profile", role, ...args],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  );
}
const dev = (...args) => call("dev", "bug", ...args);
const qa = (...args) => call("qa", "bug", ...args);
const developer = call("dev", "whoami").account;
const tester = call("qa", "whoami").account;
assert.notEqual(developer, tester);
const title = "zt-test-" + randomUUID();
const id = String(
  qa(
    "create",
    "--title",
    title,
    "--product",
    product,
    "--project",
    project,
    "--execution",
    execution,
    "--module",
    moduleId,
    "--story",
    story,
    "--steps",
    "Test fixture",
    "--severity",
    "2",
    "--type",
    "codeerror",
    "--pri",
    "2",
  ).id,
);
console.log("Test bug", id);
const dir = mkdtempSync(join(tmpdir(), "zt-test-"));
try {
  qa("edit", id, "--title", title + "-edited");
  qa("assign", id, "--assigned-to", developer);
  const path = join(dir, "test.png");
  writeFileSync(
    path,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  qa("upload", id, "--file", path, "--comment", "sample image");
  const ctx = dev("context", id);
  assert.deepEqual(readFileSync(ctx.attachments[0].path), readFileSync(path));
  assert.equal(String(ctx.story.id), story);
  assert(
    dev("mine", "--product", product, "--keyword", title).some(
      (b) => String(b.id) === id,
    ),
  );
  dev("confirm", id, "--comment", "fixture");
  dev("log-time", id, "--minutes", "1", "--work", "simulated");
  assert.equal(qa("time-log", id).totalMinutes, 1);
  for (const verdict of ["fail", "pass"]) {
    dev(
      "resolve",
      id,
      "--assigned-to",
      tester,
      "--resolved-build",
      "trunk",
      "--comment",
      "simulate fix",
    );
    assert(
      qa("mine", "--product", product, "--status", "resolved").some(
        (b) => String(b.id) === id,
      ),
    );
    const extra = verdict === "fail" ? ["--assigned-to", developer] : [];
    assert.equal(
      qa(
        "verify",
        id,
        "--result",
        verdict,
        "--comment",
        "simulation " + verdict,
        ...extra,
      ).status,
      extra.length ? "active" : "closed",
    );
  }
  console.log("PASS", id);
} finally {
  rmSync(dir, { recursive: true, force: true });
  qa("delete", id, "--confirm", id);
}
