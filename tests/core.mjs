import test from "node:test";
import assert from "node:assert/strict";
import { Client, address, session } from "../dist/client.js";
import { bugs } from "../dist/bugs.js";
import { files, download, timeLog, imageType } from "../dist/files.js";
test("only allow trusted URL forms and isolated session values", () => {
  assert.equal(
    address("https://example.org/zentao/"),
    "https://example.org/zentao",
  );
  assert.throws(() => address("http://example.org"));
  assert.throws(() => address("https://a:b@example.org"));
  assert.equal(session("lang=zh; zentaosid=abc; other=y"), "abc");
  assert.throws(() => session("wrong=value"));
});
test("all pages, deduplication and exact state and owner filters", async () => {
  const c = new Client("https://example.org");
  c.me = async () => ({ account: "alice" });
  const row = {
    title: "Login",
    status: "active",
    assignedTo: { account: "alice" },
  };
  c.api = async (path) => {
    assert.match(path, /status=all/);
    return {
      total: 3,
      bugs: path.includes("page=1")
        ? [
            { ...row, id: 1, status: "closed" },
            { ...row, id: 2, assignedTo: "bob" },
          ]
        : [
            { ...row, id: 2 },
            { ...row, id: 3 },
          ],
    };
  };
  // Preserve the most recent representation of an overlapping row.
  const rows = await bugs(c, "mine", undefined, {
    product: "1",
    keyword: "login",
  });
  assert.deepEqual(
    rows.map((b) => b.id),
    [2, 3],
  );
});
test("verification requires evidence and a resolved bug", async () => {
  const c = { get: async () => ({ status: "active" }) };
  await assert.rejects(
    bugs(c, "verify", "3", { result: "pass", comment: "ok" }),
  );
  c.get = async () => ({ status: "resolved" });
  await assert.rejects(
    bugs(c, "verify", "3", { result: "fail", comment: "failed" }),
  );
  await assert.rejects(bugs(c, "delete", "3", { confirm: "4" }));
});
test("only download files linked to the authorized bug", async () => {
  const bug = {
    steps: '<img src="/file-read-17.png">',
    actions: { 1: { files: { 2: { id: 2, extension: "txt" } } } },
  };
  assert.deepEqual(
    files(bug).map((f) => f.id),
    [17, 2],
  );
  await assert.rejects(download({}, bug, 44), /不属于/);
  assert.equal(imageType(Buffer.from("<html>")), undefined);
});
test("sum compatible effort comments only", () => {
  const comment = "[zentao-cli:minutes=15] review";
  assert.equal(
    timeLog({
      actions: [
        { action: "commented", comment },
        { action: "opened", comment },
      ],
    }).totalMinutes,
    15,
  );
});

import { defaults } from "../dist/config.js";
test("internal DNS, ports, subdirectories and explicit http consent", () => {
  assert.equal(
    address("https://zentao.corp/team/"),
    "https://zentao.corp/team",
  );
  assert.equal(
    address("http://zentao:8088/pms", true),
    "http://zentao:8088/pms",
  );
  assert.throws(() => address("http://zentao"));
  assert.throws(() => address("https://example.test/?token=abc"));
});
test("directory defaults apply to create and lists but never edit", () => {
  const binding = {
    product: "10",
    project: "20",
    execution: "30",
    module: "40",
  };
  const create = {};
  defaults(binding, "bug", "create", create);
  assert.deepEqual(create, binding);
  const list = {};
  defaults(binding, "bug", "mine", list);
  assert.deepEqual(list, { product: "10", project: "20" });
  const override = { product: "99" };
  defaults(binding, "bug", "create", override);
  assert.deepEqual(override, { product: "99" });
  const edit = {};
  defaults(binding, "bug", "edit", edit);
  assert.deepEqual(edit, {});
});

test("401 renews once and repeats only the rejected request", async (t) => {
  const requests = [];
  const c = new Client("https://example.org", "expired", async () => "fresh");
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push([url, options.method, options.headers.Token]);
    if (requests.length === 2) return new Response(null, { status: 401 });
    return Response.json({ id: 1, status: "active" });
  });
  await c.api("products/1/bugs", "POST", { title: "once" });
  await c.get(1);
  assert.deepEqual(
    requests.map((r) => r.slice(1)),
    [
      ["POST", "expired"],
      ["GET", "expired"],
      ["GET", "fresh"],
    ],
  );
});
test("no login loop or replay on a permission denial", async (t) => {
  let count = 0;
  let status = 403;
  const c = new Client("https://example.org", "expired", async () => {
    count++;
    return "new";
  });
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status }),
  );
  await assert.rejects(c.api("bugs/1", "PUT", {}), /403/);
  assert.equal(count, 0);
  status = 401;
  await assert.rejects(c.api("bugs/1", "PUT", {}), /401/);
  assert.equal(count, 1);
  assert.equal(fetch.mock.calls.length, 3);
});
test("bound client rejects foreign bug IDs before a comment", async () => {
  const c = new Client("https://example.org");
  c.scope = { product: "123", project: "10" };
  c.api = async () => ({ id: 4, status: "active", product: 456, project: 11 });
  await assert.rejects(bugs(c, "comment", "4", { comment: "wrong" }), /不属于/);
});

function commentClient(
  actions,
  users = [{ account: "alice", realname: "陈宇" }],
) {
  const c = new Client("https://example.org");
  c.me = async () => ({ account: "alice", realname: "陈宇" });
  c.pages = async () => users;
  c.request = async () => new Response("");
  let reads = 0;
  c.get = async () => ({ id: 1, actions: reads++ ? actions : [{ id: "1" }] });
  return c;
}
const note = { id: 2, actor: "陈宇", action: "commented", comment: "回归" };
test("comment accepts account, structured actor and unique display name", async () => {
  for (const actor of ["alice", { account: "alice" }, "陈宇"]) {
    const c = commentClient([{ ...note, actor }]);
    assert.equal((await bugs(c, "comment", "1", { comment: "回归" })).id, 2);
  }
});
test("reject stale IDs, other actors, concurrent duplicates and ambiguous names", async () => {
  for (const c of [
    commentClient([{ ...note, id: 1 }]),
    commentClient([{ ...note, actor: "bob" }]),
    commentClient([note, { ...note, id: 3 }]),
    commentClient(
      [note],
      [
        { account: "alice", realname: "陈宇" },
        { account: "bob", realname: "陈宇" },
      ],
    ),
    commentClient([note], []),
  ]) {
    await assert.rejects(
      bugs(c, "comment", "1", { comment: "回归" }),
      /备注未确认/,
    );
  }
});
test("time log accepts localized actor and attachment needs matching evidence", async () => {
  const entry = await bugs(
    commentClient([{ ...note, comment: "[zentao-cli:minutes=5] 回归" }]),
    "log-time",
    "1",
    { minutes: "5", work: "回归" },
  );
  assert.equal(timeLog({ actions: [entry] }).totalMinutes, 5);
  for (const files of [
    {},
    { 1: { title: "package.json", addedBy: "bob" } },
    { 1: { title: "other.json" } },
  ])
    await assert.rejects(
      bugs(commentClient([{ ...note, files }]), "upload", "1", {
        comment: "回归",
        file: "package.json",
      }),
      /附件未确认/,
    );
});
test("create sends required type by default and respects explicit type", async () => {
  for (const type of [undefined, "interface"]) {
    const c = new Client("https://example.org");
    c.api = async (path, method, data) => {
      assert.equal(data.type, type ?? "codeerror");
      assert.equal(data.pri, type ? 2 : 3);
      return { id: 1 };
    };
    c.get = async () => ({
      id: 1,
      title: "test",
      product: 2,
      project: 1,
      execution: 3,
      module: 0,
      severity: 2,
      type: type ?? "codeerror",
      pri: type ? 2 : 3,
      openedBuild: [{ id: "trunk" }],
    });
    await bugs(c, "create", "", {
      title: "test",
      steps: "steps",
      project: "1",
      product: "2",
      execution: "3",
      module: "0",
      severity: "2",
      type,
      pri: type ? "2" : undefined,
    });
  }
});

import { once, revision, expectations } from "../dist/guard.js";
import { duplicates, sorted, extraMatch } from "../dist/search.js";
import { projectLink } from "../dist/client.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "zt-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test("doctor reports missing binding, bad browser and failed connectivity without renewal", async (t) => {
  const dir = await temporary(t);
  await writeFile(
    join(dir, "default.json"),
    JSON.stringify({ base: "http://127.0.0.1:1", token: "testsecret" }),
  );
  const r = spawnSync(
    process.execPath,
    ["dist/index.js", "--cwd", dir, "doctor"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ZT_HOME: dir,
        ZT_PROFILE: "default",
        ZT_BROWSER_PATH: join(dir, "missing"),
      },
    },
  );
  assert.equal(r.status, 1);
  assert(!r.stdout.includes("testsecret"));
  const checks = Object.fromEntries(
    JSON.parse(r.stdout).checks.map((c) => [c.name, c.status]),
  );
  assert.equal(checks.workspace, "error");
  assert.equal(checks.browser, "warn");
  assert.equal(checks.connection, "error");
  assert.equal(checks.session, "skipped");
});
test("one concurrent writer, cached receipt and payload conflict", async (t) => {
  const dir = await temporary(t);
  let writes = 0;
  const run = async () => {
    writes++;
    return { id: 5, status: "active", steps: "private" };
  };
  const results = await Promise.allSettled([
    once(dir, "r", "a", run),
    once(dir, "r", "a", run),
  ]);
  assert(results.some((r) => r.status === "fulfilled"));
  assert.deepEqual(await once(dir, "r", "a", run), {
    id: 5,
    status: "active",
    replayed: true,
  });
  await assert.rejects(once(dir, "r", "b", run), /REQUEST_CONFLICT/);
  assert.equal(writes, 1);
});
test("uncertain writes are never retried, failures before sending release the key", async (t) => {
  const dir = await temporary(t);
  const fail = async () => {
    throw Error("timeout");
  };
  await assert.rejects(once(dir, "sent", {}, fail), /timeout/);
  await assert.rejects(once(dir, "sent", {}, fail), /REQUEST_UNCERTAIN/);
  await assert.rejects(
    once(dir, "pre", {}, fail, () => false),
    /timeout/,
  );
  assert.equal((await once(dir, "pre", {}, async () => ({ id: 2 }))).id, 2);
});
test("optimistic checks include same-second comments and ownership", () => {
  const b = {
    id: 1,
    status: "active",
    assignedTo: { account: "alice" },
    actions: [{ id: 1 }],
  };
  const o = {
    "expect-version": revision(b),
    "expect-assigned-to": "alice",
    "expect-status": "active",
  };
  expectations(b, o);
  for (const delta of [
    { actions: [{ id: 1 }, { id: 2 }] },
    { assignedTo: "bob" },
    { status: "resolved" },
    { deadline: "2027-04-01" },
  ])
    assert.throws(
      () => expectations({ ...b, ...delta }, o),
      /BUG_STATE_CHANGED/,
    );
});
test("project must be associated with the product", async () => {
  const c = { pages: async () => [{ id: 3 }] };
  await projectLink(c, "2", "3");
  await assert.rejects(projectLink(c, "2", "5"), /未关联/);
});
test("duplicate triage distinguishes open, returned, pending, closed and unseen titles", async () => {
  const rows = ["active", "active", "resolved", "closed"].map((status, i) => ({
    id: i + 1,
    status,
    activatedCount: i === 1 ? 1 : 0,
    title: "【支付】下单失败",
    module: 3,
    story: 9,
    steps: "<p>提交</p>",
    openedBuild: [{ id: "7" }],
  }));
  const c = { pages: async () => rows, get: async (id) => rows[id - 1] };
  const query = {
    title: "支付 下单失败",
    product: "2",
    module: "3",
    story: "9",
    steps: "提交",
    "opened-build": "8",
  };
  const x = await duplicates(c, query);
  assert.deepEqual(
    new Set(x.matches.map((b) => b.candidate)),
    new Set([
      "possible_duplicate",
      "already_reactivated",
      "pending_verification",
      "possible_recurrence",
    ]),
  );
  assert(
    x.matches.every(
      (b) =>
        b.exact && b.sameSteps && b.sameModule && b.sameStory && !b.sameBuild,
    ),
  );
  assert.equal(
    (await duplicates(c, { ...query, title: "无关记录" })).assessment,
    "no_match",
  );
  assert.equal(
    (await duplicates(c, { ...query, title: "支付下单失败报错" })).matches[0]
      .exact,
    false,
  );
});
test("filters and priority ordering apply before global limit", () => {
  const b = {
    assignedTo: null,
    confirmed: 0,
    activatedCount: 1,
    status: "active",
    deadline: "2001-01-01",
    lastEditedDate: new Date().toISOString(),
  };
  const o = {
    unassigned: "yes",
    unconfirmed: "yes",
    reactivated: "yes",
    overdue: "yes",
    "updated-since": "7d",
  };
  assert(extraMatch(b, o));
  assert(!extraMatch({ ...b, status: "closed" }, o));
  assert(!extraMatch({ ...b, assignedTo: { account: "a" } }, o));
  assert.deepEqual(
    sorted([{ pri: 3 }, { pri: 1 }], { limit: "1", sort: "pri" }),
    [{ pri: 1 }],
  );
});
test("doctor detects an older Skill, outstanding receipt and lock without printing private data", async (t) => {
  const dir = await temporary(t);
  const { mkdir } = await import("node:fs/promises");
  for (const path of ["requests", "write-locks/test", "skills/zentao-min-dev"])
    await mkdir(join(dir, path), { recursive: true });
  await writeFile(join(dir, "skills/zentao-min-dev/SKILL.md"), "outdated");
  await writeFile(
    join(dir, "requests/test.json"),
    JSON.stringify({ state: "pending", hash: "private-digest" }),
  );
  await writeFile(join(dir, "write-locks/test/pid"), "123");
  const r = spawnSync(
    process.execPath,
    ["dist/index.js", "--cwd", dir, "workspace", "doctor"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ZT_HOME: dir,
        CODEX_HOME: dir,
        ZT_PROFILE: "missing",
      },
    },
  );
  assert.equal(r.status, 1);
  assert(!r.stdout.includes("private-digest"));
  const checks = Object.fromEntries(
    JSON.parse(r.stdout).checks.map((c) => [c.name, c]),
  );
  assert.equal(checks["skill-dev"].status, "warn");
  assert.equal(checks.writes.status, "warn");
  assert.match(checks.writes.reason, /待核对请求 1/);
});
test("different titles with the same detailed repro are candidates, not forced matches", async () => {
  const steps = "在结算页连续点击支付按钮后看到两次扣款";
  const c = {
    pages: async () => [{ id: 5, status: "closed", title: "交易异常", steps }],
    get: async () => ({ steps }),
  };
  const x = await duplicates(c, { title: "账单重复", product: "2", steps });
  assert.equal(x.matches[0].reason, "same_steps");
  assert.equal(x.matches[0].strongMatch, false);
});

import { agentArgs, receipt, failure } from "../dist/agent.js";
import { readFile, mkdir as makeDir } from "node:fs/promises";
function skill(role, dir, args) {
  const result = spawnSync(
    process.execPath,
    ["skills/zentao-min-" + role + "/zt.mjs", dir, ...args],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ZT_HOME: dir,
        CODEX_HOME: dir,
        ZT_PROFILE: "unexpected",
      },
    },
  );
  assert.equal(result.stdout.trim().split("\n").length, 1);
  const out = JSON.parse(result.stdout);
  assert.equal(result.status, out.ok ? 0 : 1);
  return out;
}
test("skill entry selects role explicitly and keeps arguments as separate strings", () => {
  assert.deepEqual(
    agentArgs("qa", ["/repo with spaces", "bug", "list", "--keyword", "a & b"]),
    [
      "--agent",
      "--cwd",
      "/repo with spaces",
      "--profile",
      "qa",
      "bug",
      "list",
      "--keyword",
      "a & b",
    ],
  );
  assert(
    !agentArgs("dev", ["/repo", "whoami", "--profile=dev02"]).includes("dev"),
  );
  assert.throws(() => agentArgs("qa", ["repo", "whoami"]), /INVALID_DIRECTORY/);
});
test("skill process refuses ambiguous scope, incomplete write guards and config changes", async (t) => {
  const dir = await temporary(t);
  assert.equal(skill("qa", dir, ["config"]).data.bound, false);
  assert.equal(skill("dev", dir, ["bug", "mine"]).code, "UNBOUND");
  for (const args of [
    ["bug", "create", "--title", "a"],
    [
      "bug",
      "assign",
      "1",
      "--assigned-to",
      "b",
      "--request-id",
      "abc",
      "--expect-account",
      "a",
    ],
    ["bug", "list", "--profile", "a", "--profile", "b"],
    ["bug", "mine", "--cwd", dir],
    ["logout"],
    ["unbind"],
  ]) {
    const out = skill("qa", dir, args);
    assert.equal(out.code, "INVALID_ARGUMENT");
    assert.equal(out.writeState, "not_sent");
  }
});
test("agent doctor emits structured diagnosis for a copied Skill without its launcher", async (t) => {
  const dir = await temporary(t);
  const rel = "skills/zentao-min-qa";
  await makeDir(join(dir, rel), { recursive: true });
  await writeFile(
    join(dir, rel, "SKILL.md"),
    await readFile(join(rel, "SKILL.md")),
  );
  const out = skill("qa", dir, ["doctor"]);
  assert.equal(out.code, "DIAGNOSTIC_FAILED");
  assert.match(
    out.data.checks.find((x) => x.name === "skill-qa").reason,
    /缺少 Agent 入口/,
  );
  assert.match(
    out.data.checks.find((x) => x.name === "profile").reason,
    /profile qa/,
  );
});
test("receipt separates action ID from Bug ID and marks uncertain outcomes", () => {
  const written = receipt("comment", "11", "abc", {
    id: 256,
    comment: "private",
  });
  assert.equal(written.actionId, 256);
  assert.equal(written.bugId, 11);
  assert(!JSON.stringify(written).includes("private"));
  assert.equal(
    receipt("create", "", "r", { id: 11, replayed: true }).bugId,
    11,
  );
  assert.equal(
    failure(Object.assign(Error("timeout"), { writeUnknown: true })).writeState,
    "unknown",
  );
  assert.equal(
    failure(Error("REQUEST_UNCERTAIN：unknown")).writeState,
    "unknown",
  );
});
test("every Skill write example uses account, request ID and existing revision guards", async () => {
  for (const role of ["dev", "qa"]) {
    const md = await readFile(
      "skills/zentao-min-" + role + "/SKILL.md",
      "utf8",
    );
    const examples = md
      .split("\n")
      .filter((line) =>
        /^node .* bug (assign|edit|comment|create|confirm|resolve|log-time|verify|upload) /.test(
          line,
        ),
      );
    assert(examples.length >= 6);
    for (const line of examples) {
      assert(
        line.includes('--expect-account "$me"') &&
          line.includes('--request-id "$rid"'),
      );
      if (!line.includes(" bug create "))
        assert(line.includes('--expect-version "$rev"'));
    }
  }
});

import { catalog, choosePair } from "../dist/config.js";
test("workspace discovery joins visible pairs and reports unlinked entries", async () => {
  const data = {
    products: [
      { id: 1, name: "甲" },
      { id: 2, name: "乙" },
    ],
    projects: [
      { id: 3, name: "项目A" },
      { id: 4, name: "项目C" },
    ],
    "products/1/projects": [{ id: 4 }, { id: 88 }],
    "products/2/projects": [],
  };
  const result = await catalog({ pages: async (p) => data[p] });
  assert.equal(result.pairs.length, 1);
  assert.equal(choosePair(result.pairs, "项目C").product.id, 1);
  assert.equal(result.unlinkedProducts[0].id, 2);
  assert.equal(result.unlinkedProjects[0].id, 3);
  assert.throws(() => choosePair(result.pairs, "项目"), /PROJECT_NOT_FOUND/);
});
test("same-name and multi-product projects require a unique choice", () => {
  const pairs = [
    [1, 3],
    [2, 3],
    [2, 4],
  ].map(([p, j]) => ({
    product: { id: p, name: "产品" + p },
    project: { id: j, name: "同名" },
  }));
  assert.throws(() => choosePair(pairs, "同名"), /PROJECT_AMBIGUOUS/);
  assert.throws(() => choosePair(pairs, "3"), /PROJECT_AMBIGUOUS/);
  assert.equal(choosePair(pairs, "3", "产品2").product.id, 2);
  assert.equal(choosePair(pairs, "4", "2").project.id, 4);
});
test("agent can request discovery without a binding or an existing session", async (t) => {
  const home = await temporary(t);
  assert.equal(
    skill("dev", home, ["workspace", "discover"]).code,
    "LOGIN_REQUIRED",
  );
  assert.equal(
    skill("qa", home, ["workspace", "bind"]).code,
    "INVALID_ARGUMENT",
  );
  assert.equal(skill("qa", home, ["config"]).data.bound, false);
});
