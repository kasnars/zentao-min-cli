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
    c.get = async () => ({ id: 1, title: "test" });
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
