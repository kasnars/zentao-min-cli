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
const transfer = process.env.ZT_TEST_TRANSFER === "1";
const roles = transfer ? ["dev", "qa", "dev02", "qa02"] : ["dev", "qa"];
const bases = roles.map(
  (role) => JSON.parse(readFileSync(join(home, role + ".json"), "utf8")).base,
);
assert(
  bases.every((base) => base === bases[0]) &&
    ["127.0.0.1", "[::1]", "localhost"].includes(new URL(bases[0]).hostname),
);
function call(role, ...args) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      ["dist/index.js", "--profile", role, ...args],
      {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      },
    ),
  );
}
const dev = (...args) => call("dev", "bug", ...args);
const qa = (...args) => call("qa", "bug", ...args);
const developer = call("dev", "whoami").account;
const tester = call("qa", "whoami").account;
const secondDev = transfer && call("dev02", "whoami").account;
const secondQA = transfer && call("qa02", "whoami").account;
assert.equal(
  new Set([developer, tester, ...(transfer ? [secondDev, secondQA] : [])]).size,
  roles.length,
);
function handover(role, nextRole, id, account, status) {
  call(
    role,
    "bug",
    "assign",
    id,
    "--assigned-to",
    account,
    "--comment",
    "模拟转派",
  );
  const list = call(
    nextRole,
    "bug",
    "mine",
    "--status",
    status,
    "--product",
    product,
    "--keyword",
    title,
  );
  assert(list.some((b) => String(b.id) === id));
  assert(
    !call(
      role,
      "bug",
      "mine",
      "--status",
      status,
      "--product",
      product,
      "--keyword",
      title,
    ).some((b) => String(b.id) === id),
  );
}
const title = "zt-test-" + randomUUID();
const createArgs = [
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
  "--request-id",
  title,
];
const id = String(qa(...createArgs).id);
console.log("Test bug", id);
const dir = mkdtempSync(join(tmpdir(), "zt-test-"));
try {
  const original = qa("get", id);
  assert.equal(original.type, "codeerror");
  assert.equal(qa(...createArgs).replayed, true);
  const candidates = qa("duplicates", "--product", product, "--title", title);
  assert(candidates.matches.some((x) => String(x.id) === id && x.exact));
  assert.throws(() => qa(...createArgs.slice(0, -2)), /DUPLICATE_REVIEW/);
  qa("edit", id, "--title", title + "-edited");
  assert.throws(
    () =>
      qa(
        "assign",
        id,
        "--assigned-to",
        developer,
        "--expect-version",
        original.revision,
      ),
    /BUG_STATE_CHANGED/,
  );
  qa(
    "assign",
    id,
    "--assigned-to",
    developer,
    "--expect-version",
    qa("summary", id).revision,
  );
  if (transfer) {
    handover("dev", "dev02", id, secondDev, "active");
    handover("dev02", "dev", id, developer, "active");
  }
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
  const note = [
    "comment",
    id,
    "--comment",
    "回归备注",
    "--request-id",
    title + "-note",
  ];
  dev(...note);
  assert.equal(dev(...note).replayed, true);
  assert.equal(
    qa("comments", id).filter((a) => a.comment === "回归备注").length,
    1,
  );
  const proof = join(dir, "proof.txt");
  writeFileSync(proof, "联调证据");
  qa("comment", id, "--comment", "附加文本", "--file", proof);
  const file = dev("files", id).find((f) => f.title === "proof.txt");
  const saved = dev("download", id, "--file", String(file.id));
  assert.deepEqual(readFileSync(saved.path), readFileSync(proof));
  dev("comment", id, "--comment", "第一行\n第二行 < 3 & 4 > 2");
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
    if (transfer) {
      handover("qa", "qa02", id, secondQA, "resolved");
      handover("qa02", "qa", id, tester, "resolved");
    }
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
  assert.equal(
    qa("activate", id, "--assigned-to", developer, "--comment", "模拟重新激活")
      .status,
    "active",
  );
  dev(
    "resolve",
    id,
    "--resolution",
    "bydesign",
    "--assigned-to",
    tester,
    "--resolved-build",
    "trunk",
    "--comment",
    "模拟设计如此",
  );
  assert.equal(qa("close", id, "--comment", "模拟关闭").status, "closed");
} finally {
  rmSync(dir, { recursive: true, force: true });
  qa("delete", id, "--confirm", id);
  assert(
    !qa("list", "--product", product, "--keyword", title).some(
      (b) => String(b.id) === id,
    ),
  );
}
console.log("PASS", id);
