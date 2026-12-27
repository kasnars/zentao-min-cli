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
        /^node .* bug (assign|edit|edit-comment|comment|create|confirm|resolve|log-time|verify|upload) /.test(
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

import { list, dashboard } from "../dist/search.js";
test("discover shadow products once and use canonical product bug states", async () => {
  const rows = [1, 2, 3].map((id) => ({
    id,
    product: "9",
    project: "8",
    assignedTo: "me",
    status: id === 1 ? "active" : "confirmed",
  }));
  const data = {
    products: [{ id: 1, name: "regular" }],
    projects: [
      { id: 8, name: "standalone", hasProduct: "0" },
      { id: 7, name: "regular", hasProduct: 1 },
      { id: 6, hasProduct: 0 },
    ],
    "projects/6/bugs": [],
    "projects/8/bugs": [...rows, { product: 1 }],
    "products/1/bugs": [],
    "products/1/projects": [{ id: 7 }],
    "products/9/projects": [{ id: 8 }],
    "products/9/bugs": [
      ...rows.map((b) => ({
        ...b,
        status: "active",
        assignedTo: { account: "me" },
      })),
      { id: 4, status: "active", assignedTo: "other" },
    ],
  };
  let reads = 0;
  const c = {
    me: async () => ({ account: "me" }),
    pages: async (path) => {
      assert.ok(data[path], path);
      return data[path];
    },
    api: async (path) => {
      assert.equal(path, "products/9");
      reads++;
      return { id: 9, name: "shadow", shadow: "1" };
    },
  };
  assert.deepEqual(
    (await list(c, {}, true)).map((b) => b.id).sort(),
    [1, 2, 3],
  );
  assert.equal(reads, 1);
  assert.equal((await dashboard(c, {})).active, 3);
  const result = await catalog(c);
  assert.equal(choosePair(result.pairs, "8").product.id, 9);
  assert.deepEqual(
    result.unlinkedProjects.map((p) => p.id),
    [6],
  );
  assert.equal((await list(c, { product: "9" }, true)).length, 3);
  assert.equal(reads, 3);
});

import { myWork } from "../dist/my.js";
function myFixture(load) {
  return {
    scope: { product: "1", project: "2" },
    me: async () => ({ account: "tester" }),
    request: async (path, method, body, context) => {
      assert.equal(method, "GET");
      assert.equal(body, undefined);
      assert.equal(context, "my");
      const [, mode, type, page] = path.match(
        /^\/my-work-(\w+)-(\w+)-0-id_desc-0-100-(\d+)\.json$/,
      );
      assert.equal(type, mode === "testcase" ? "assigntome" : "assignedTo");
      const data = { mode, type, ...load(mode, +page) };
      return Response.json({ status: "success", data: JSON.stringify(data) });
    },
  };
}
test("my work spans projects and keeps same IDs across sections", async () => {
  const keys = {
    task: "tasks",
    story: "stories",
    requirement: "stories",
    epic: "stories",
    bug: "bugs",
    testcase: "cases",
    testtask: "tasks",
  };
  const c = myFixture((mode, page) => ({
    pager: {
      pageID: page,
      recTotal: mode === "bug" ? 3 : 1,
      pageTotal: mode === "bug" ? 2 : 1,
    },
    [keys[mode]]:
      mode === "bug"
        ? page === 1
          ? [
              { id: 3, project: 4, steps: "private" },
              { id: 2, project: 5 },
            ]
          : [{ id: 2 }, { id: 1 }]
        : { 1: { id: 1, name: mode } },
  }));
  const result = await myWork(c);
  assert.equal(result.total, 9);
  assert.equal(result.counts.bug, 3);
  assert.equal(result.items[0].title, "task");
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.deepEqual(
    (await myWork(c, "bug")).items.map((b) => b.id),
    [3, 2, 1],
  );
});
test("my work distinguishes empty, malformed and incomplete results", async () => {
  const empty = myFixture(() => ({
    bugs: [],
    pager: { pageID: 1, recTotal: 0, pageTotal: 0 },
  }));
  assert.equal((await myWork(empty, "bug")).total, 0);
  await assert.rejects(myWork(empty, "unknown"), /未知/);
  await assert.rejects(myWork(empty, "task"), /无效/);
  await assert.rejects(
    myWork(
      myFixture((_, page) => ({
        bugs: [{ id: 1 }],
        pager: { pageID: page, recTotal: 2, pageTotal: 2 },
      })),
      "bug",
    ),
    /分页不完整/,
  );
  await assert.rejects(
    myWork(
      { ...empty, request: async () => new Response("<html>login</html>") },
      "bug",
    ),
    /非预期/,
  );
});

test("image download handles HTML homepage on query routes and validates fallback bytes", async () => {
  const { readFile, unlink, rmdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  const bug = {
    id: 7,
    actions: {},
    steps:
      '<img src="/zentao/zentao/index.php?m=file&amp;f=read&amp;t=png&amp;fileID=17">',
  };
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const paths = [];
  const homepage = () =>
    new Response("<html>home</html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  for (const fallback of [false, true]) {
    paths.length = 0;
    const result = await download(
      {
        request: async (path, method, body, id) => {
          assert.equal(id, 7);
          assert.equal(method, "GET");
          paths.push(path);
          return fallback && paths.length === 1
            ? homepage()
            : new Response(png);
        },
      },
      bug,
      17,
    );
    try {
      assert.deepEqual(await readFile(result.path), png);
      assert.deepEqual(paths, [
        "/index.php?m=file&f=read&fileID=17",
        ...(fallback ? ["/file-read-17.png"] : []),
      ]);
    } finally {
      await unlink(result.path);
      await rmdir(dirname(result.path));
    }
  }
  await assert.rejects(
    download({ request: async () => homepage() }, bug, 17),
    /不可读取/,
  );
  await assert.rejects(
    download(
      {
        request: async (p) =>
          p.startsWith("/index") ? homepage() : new Response("invalid"),
      },
      bug,
      17,
    ),
    /未获得有效附件/,
  );
});

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
for (const pathInfo of [true, false]) {
  test(
    "CLI comment validates string IDs and posts once: " +
      (pathInfo ? "PATH_INFO" : "query"),
    async (t) => {
      const dir = await temporary(t);
      const bug = { id: "17", status: "active", actions: [] };
      const posts = [];
      const server = createServer(async (req, res) => {
        let result;
        if (req.url === "/api.php/v1/user")
          result = { profile: { account: "alice", id: 1 } };
        else if (req.url === "/api.php/v1/bugs/17") result = bug;
        else if (req.url === "/bug-view-17.json" && req.method === "GET") {
          if (!pathInfo) {
            res.writeHead(404);
            res.end();
            return;
          }
          result = { status: "success", data: JSON.stringify({ bug }) };
        } else if (req.method === "POST") {
          let body = "";
          req.setEncoding("utf8");
          for await (const chunk of req) body += chunk;
          posts.push(req.url);
          if (body.includes('name="actioncomment"') && body.includes("回归"))
            bug.actions.push({
              id: "2",
              actor: "alice",
              action: "commented",
              comment: "回归",
            });
          result = { status: "success" };
        } else {
          res.writeHead(404);
          res.end();
          return;
        }
        res.end(JSON.stringify(result));
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(() => server.close());
      await writeFile(
        join(dir, "dev.json"),
        JSON.stringify({
          base: "http://127.0.0.1:" + server.address().port,
          token: "testsecret",
        }),
      );
      const args = [
        "dist/index.js",
        "--profile",
        "dev",
        "bug",
        "comment",
        "17",
        "--comment",
        "回归",
        "--expect-account",
        "alice",
        "--expect-version",
        revision(bug),
        "--request-id",
        "comment-test",
      ];
      for (let i = 0; i < 2; i++) {
        const result = await promisify(execFile)(process.execPath, args, {
          env: { ...process.env, ZT_HOME: dir, ZT_PROXY: "direct" },
          timeout: 10000,
        });
        assert.equal(JSON.parse(result.stdout).id, "2");
      }
      assert.deepEqual(posts, [
        pathInfo
          ? "/action-comment-bug-17.json"
          : "/index.php?m=action&f=comment&objectType=bug&objectID=17",
      ]);
    },
  );
}

test("edit-comment only writes latest owned editable comment and preserves images", async (t) => {
  const dir = await temporary(t);
  const pic = join(dir, "sample.png");
  await writeFile(
    pic,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const old = '<p>old</p><img src="/zentao/file-read-7.png" />';
  const action = {
    id: "9",
    objectID: "17",
    objectType: "bug",
    actor: "张三",
    action: "commented",
    comment: old,
  };
  const bug = {
    id: "17",
    status: "active",
    actions: [action, { ...action, id: "8" }],
  };
  let allowed = true,
    duplicate = false,
    conflict = false;
  const writes = [];
  const server = createServer(async (req, res) => {
    const path = req.url.slice("/zentao".length);
    const reply = (data) => res.end(JSON.stringify(data));
    if (req.method === "POST") writes.push(path);
    if (path === "/api.php/v1/user")
      return reply({
        profile: { account: "alice", id: "1", realname: "张三" },
      });
    if (path === "/api.php/v1/users?page=1&limit=100")
      return reply({
        users: [
          { account: "alice", realname: "张三" },
          ...(duplicate ? [{ account: "bob", realname: "张三" }] : []),
        ],
        total: duplicate ? 2 : 1,
      });
    if (path === "/api.php/v1/bugs/17") return reply(bug);
    if (path === "/bug-view-17.html") {
      const panel = {
        objectID: 17,
        objectType: "bug",
        actions: [{ ...action, commentEditable: allowed }],
        title: "历史",
      };
      return res.end(
        '<div zui-create-historyPanel="' +
          JSON.stringify(panel).replaceAll('"', "&quot;") +
          '"></div>',
      );
    }
    if (path === "/action-editComment-9.html" && req.method === "GET")
      return res.end(
        '<form action="/zentao/action-editComment-9.html"><zen-editor name="lastComment" upload-url="/zentao/file-ajaxUpload-abc.html"><article slot="content">' +
          action.comment +
          '</article></zen-editor><input name="uid" value="abc"></form>',
      );
    if (req.method === "POST") {
      const form = await new Response(req, {
        headers: { "content-type": req.headers["content-type"] },
      }).formData();
      if (
        path === "/file-ajaxUpload-abc.html" &&
        form.get("imgFile")?.type === "image/png"
      ) {
        if (conflict) action.comment = "other edit";
        return reply({ error: 0, url: "/zentao/file-read-12.png" });
      }
      if (path === "/action-editComment-9.html" && form.get("uid") === "abc") {
        action.comment = form.get("lastComment");
        return reply({ result: "success" });
      }
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  await writeFile(
    join(dir, "dev.json"),
    JSON.stringify({
      base: "http://127.0.0.1:" + server.address().port + "/zentao",
      token: "testsecret",
    }),
  );
  const run = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [
            "dist/index.js",
            "--profile",
            "dev",
            "bug",
            "edit-comment",
            "17",
            "--comment-id",
            ...args,
          ],
          {
            env: { ...process.env, ZT_HOME: dir, ZT_PROXY: "direct" },
            timeout: 10000,
          },
        )
      ).stdout,
    );
  const mixed = ["9", "--comment", "<前>{{image}}后", "--file", pic];
  await assert.rejects(run("8", "--file", pic), /最后一条/);
  action.actor = "bob";
  await assert.rejects(run(...mixed), /他人/);
  action.actor = "张三";
  duplicate = true;
  await assert.rejects(run(...mixed), /不唯一/);
  duplicate = false;
  allowed = false;
  await assert.rejects(run(...mixed), /未允许/);
  allowed = true;
  await assert.rejects(run("9", "--comment", "{{image}}"), /--file/);
  assert.ok((await run(...mixed, "--dry-run")).dryRun);
  assert.deepEqual(writes, []);
  const opts = [
    "--expect-account",
    "alice",
    "--expect-version",
    revision(bug),
    "--request-id",
    "edit9",
  ];
  assert.equal((await run(...mixed, ...opts)).id, 9);
  assert.match(
    action.comment,
    /&lt;前&gt;.*file-read-12.png.*后.*file-read-7.png/,
  );
  assert.ok((await run(...mixed, ...opts)).replayed);
  assert.equal(writes.length, 2);
  await assert.rejects(run(...mixed, "--replace-images", "--append"), /不能与/);
  await run(...mixed, "--replace-images");
  assert.match(action.comment, /file-read-12.png/);
  assert.doesNotMatch(action.comment, /file-read-7.png/);
  await assert.rejects(run("9", "--remove-image", "7"), /没有该图片/);
  await run("9", "--remove-image", "12");
  assert.equal(action.comment, "<p>&lt;前&gt;</p><p>后</p>");
  const saved = action.comment;
  await run("9", "--file", pic);
  assert.ok(action.comment.startsWith(saved));
  await run("9", "--append", "--comment", "追加");
  assert.ok(action.comment.endsWith("<p>追加</p>"));
  const before = writes.length;
  conflict = true;
  await assert.rejects(run(...mixed), /BUG_STATE_CHANGED/);
  assert.equal(writes.length, before + 1);
  assert.equal(action.comment, "other edit");
});
