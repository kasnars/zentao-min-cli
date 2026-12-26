// Explicitly run against two authenticated profiles and a bound local test directory.
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import assert from "node:assert/strict";
const [directory, build, story, moduleId] = process.argv.slice(2);
assert(
  directory && [build, story, moduleId].every((x) => /^[1-9]\d*$/.test(x)),
  "provide workspace build story module",
);
const workspace = resolve(directory);
const home = process.env.ZT_HOME || join(homedir(), ".zentao-min-cli");
const skillRoot = process.env.ZT_TEST_SKILLS || "skills";
function call(role, args, error) {
  const proc = spawnSync(
    process.execPath,
    [join(skillRoot, "zentao-min-" + role, "zt.mjs"), workspace, ...args],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 420000 },
  );
  assert(!proc.error, proc.error?.message);
  const out = JSON.parse(proc.stdout);
  assert.equal(proc.status, error ? 1 : 0, JSON.stringify(out).slice(0, 380));
  assert.equal(out.ok, !error);
  if (error) {
    assert.equal(out.code, error);
    return out;
  }
  return out.data;
}
const cfg = call("qa", ["config"]);
assert(
  ["localhost", "127.0.0.1", "[::1]"].includes(new URL(cfg.base).hostname),
);
const accounts = {};
for (const role of ["dev", "qa"]) {
  const saved = JSON.parse(readFileSync(join(home, role + ".json"), "utf8"));
  assert.equal(saved.base, cfg.base);
  const doctor = call(role, ["doctor"]);
  assert(doctor.ok);
  accounts[role] = doctor.checks.find(
    (x) => x.name === "session",
  ).value.account;
  assert.equal(accounts[role], saved.account);
}
assert.notEqual(accounts.qa, accounts.dev);
const uid = randomUUID();
const title = "zt-agent-" + uid;
const create = [
  "bug",
  "create",
  "--title",
  title,
  "--module",
  moduleId,
  "--opened-build",
  build,
  "--story",
  story,
  "--steps",
  "联调 " + uid,
  "--severity",
  "2",
  "--expect-account",
  accounts.qa,
  "--request-id",
  uid,
];
assert.equal(
  call("qa", ["bug", "duplicates", "--title", title]).assessment,
  "no_match",
);
const first = call("qa", create);
const id = String(first.bugId);
assert(/^\d+$/.test(id) && first.revision && !first.replayed);
console.log("Agent fixture", id);
const summary = (role) => call(role, ["bug", "summary", id]);
const dir = mkdtempSync(join(tmpdir(), "zt-agent-"));
function write(role, op, ...args) {
  const current = summary(role);
  const data = call(role, [
    "bug",
    op,
    id,
    ...args,
    "--expect-account",
    accounts[role],
    "--request-id",
    randomUUID(),
    "--expect-version",
    current.revision,
    "--expect-status",
    current.status,
  ]);
  assert.equal(String(data.bugId), id);
  return data;
}
try {
  assert.equal(call("qa", create).replayed, true);
  call("qa", [...create.slice(0, -1), randomUUID()], "DUPLICATE_REVIEW");
  const safe = [
    "bug",
    "comment",
    id,
    "--comment",
    "模拟联调测试",
    "--request-id",
    randomUUID(),
    "--expect-version",
    first.revision,
    "--expect-account",
  ];
  call("qa", [...safe, accounts.dev], "ACCOUNT_CHANGED");
  const note = call("qa", [...safe, accounts.qa]);
  assert(note.actionId);
  const replay = call("qa", [...safe, accounts.qa]);
  assert(replay.replayed && replay.actionId === note.actionId);
  call(
    "qa",
    [
      ...safe.slice(0, 5),
      "--request-id",
      randomUUID(),
      "--expect-version",
      first.revision,
      "--expect-account",
      accounts.qa,
    ],
    "BUG_STATE_CHANGED",
  );
  assert.equal(
    call("dev", ["bug", "comments", id]).filter(
      (a) => a.comment === "模拟联调测试",
    ).length,
    1,
  );
  write("qa", "edit", "--title", title + "-编辑");
  const file = join(dir, "联调 证据.txt");
  writeFileSync(file, "模拟附件");
  write("qa", "upload", "--file", file, "--comment", "交接附件");
  const proof = summary("dev").attachments[0];
  const download = call("dev", [
    "bug",
    "download",
    id,
    "--file",
    String(proof.id),
  ]);
  assert.deepEqual(readFileSync(download.path), readFileSync(file));
  write("qa", "assign", "--assigned-to", accounts.dev, "--comment", "交接开发");
  assert(
    call("dev", ["bug", "mine", "--keyword", title]).some(
      (b) => String(b.id) === id,
    ),
  );
  write("dev", "confirm", "--comment", "模拟确认");
  write("dev", "log-time", "--minutes", "1", "--work", "模拟工时");
  assert.equal(summary("qa").totalMinutes, 1);
  for (const verdict of ["fail", "pass"]) {
    write(
      "dev",
      "resolve",
      "--assigned-to",
      accounts.qa,
      "--resolved-build",
      build,
      "--resolution",
      "fixed",
      "--comment",
      "模拟修复",
    );
    assert(
      call("qa", [
        "bug",
        "pending",
        "--build",
        build,
        "--resolved-by",
        accounts.dev,
        "--keyword",
        title,
      ]).some((b) => String(b.id) === id),
    );
    const s = summary("qa");
    assert.equal(s.resolvedBy, accounts.dev);
    assert.equal(String(s.resolvedBuild.id), build);
    assert.equal(s.assignedTo, accounts.qa);
    write(
      "qa",
      "verify",
      "--result",
      verdict,
      "--comment",
      "模拟复测 " + verdict,
      ...(verdict === "fail" ? ["--assigned-to", s.resolvedBy] : []),
    );
    const updated = summary("dev");
    assert.equal(updated.status, verdict === "fail" ? "active" : "closed");
    if (verdict === "fail") assert.equal(updated.assignedTo, accounts.dev);
  }
  assert(
    call("qa", ["bug", "duplicates", "--title", title + "-编辑"]).matches.some(
      (x) => String(x.id) === id && x.candidate === "possible_recurrence",
    ),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
  const current = summary("qa");
  assert(current.title.startsWith(title));
  assert(write("qa", "delete", "--confirm", id).absentFromList);
}
console.log("Agent PASS", id);
