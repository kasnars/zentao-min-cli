import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { home } from "./auth.js";
import { Client, Row, check, numberId } from "./client.js";
import { projectLink } from "./client.js";
import { duplicates, normalize } from "./search.js";
type Opt = Record<string, string>;
const digest = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
export function revision(b: Row) {
  return digest([
    b.id,
    b.lastEditedDate,
    b.status,
    b.assignedTo?.account ?? b.assignedTo,
    b.title,
    b.steps,
    b.resolution,
    b.resolvedBuild,
    b.product,
    b.project,
    b.execution,
    b.module,
    b.story,
    b.pri,
    b.severity,
    b.openedBuild,
    b.deadline,
    b.type,
    b.confirmed,
    b.keywords,
    b.os,
    b.browser,
    Object.values<Row>(b.actions || {}).map((a) => [a.id, a.comment]),
  ]);
}
export function expectations(b: Row, o: Opt) {
  check(
    (!o["expect-version"] || o["expect-version"] === revision(b)) &&
      (!o["expect-status"] || o["expect-status"] === b.status) &&
      (!o["expect-assigned-to"] ||
        o["expect-assigned-to"] ===
          (b.assignedTo?.account ?? b.assignedTo ?? "unassigned")),
    "BUG_STATE_CHANGED：状态、指派人或版本已变化，请重新读取",
  );
}
export async function once(
  dir: string,
  key: string,
  payload: unknown,
  run: () => Promise<any>,
  sent = () => true,
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, digest(key) + ".json"),
    hash = digest(payload);
  try {
    await writeFile(file, JSON.stringify({ hash, state: "pending" }), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const prior = await readFile(file, "utf8")
      .then((s) => JSON.parse(s))
      .catch(() => null);
    check(prior, "REQUEST_UNCERTAIN：请求登记中或记录无法读取，请先核对历史");
    check(prior.hash === hash, "REQUEST_CONFLICT：请求编号已使用或正在登记");
    check(
      prior.state === "done",
      "REQUEST_UNCERTAIN：请求处理中或结果未知，先查历史，禁止重复提交",
    );
    return { ...prior.receipt, replayed: true };
  }
  const result = await run().catch(async (e) => {
    if (!sent()) await rm(file, { force: true });
    throw e;
  });
  const receipt = {
    id: result.id,
    status: result.status,
    deleteRequested: result.deleteRequested,
  };
  const temp = file + "." + randomUUID();
  await writeFile(temp, JSON.stringify({ hash, state: "done", receipt }), {
    mode: 0o600,
  });
  await rename(temp, file);
  return result;
}
async function links(c: Client, o: Opt, b?: Row) {
  const product = String(b?.product ?? o.product),
    project = String(o.project ?? b?.project);
  await projectLink(c, product, project);
  if (o.execution)
    check(
      (
        await c.pages(
          "projects/" + numberId(project) + "/executions",
          "executions",
        )
      ).some((r) => +r.id === numberId(o.execution)),
      "执行不属于项目",
    );
  if (o.module && o.module !== "0")
    check(
      (await c.modules(+product)).some((r) => +r.id === numberId(o.module)),
      "模块不属于产品",
    );
  if (o.story && o.story !== "0")
    check(
      (await c.pages("projects/" + project + "/stories", "stories")).some(
        (r) => +r.id === numberId(o.story) && +r.product === +product,
      ),
      "需求不属于产品或项目",
    );
  const builds = [o["opened-build"], o["resolved-build"]]
    .filter(Boolean)
    .flatMap((s) => s.split(","))
    .filter((s) => s !== "trunk");
  if (builds.length) {
    const rows = await c.pages("projects/" + project + "/builds", "builds");
    check(
      builds.every((id) =>
        rows.some((r) => +r.id === numberId(id) && +r.product === +product),
      ),
      "构建不属于产品或项目",
    );
  }
}
export async function guarded(
  c: Client,
  op: string,
  arg: string,
  o: Opt,
  run: () => Promise<any>,
) {
  let sent = false;
  const perform = async () => {
    const b = op === "create" ? undefined : await c.get(numberId(arg));
    if (b) expectations(b, o);
    if (b && o.project)
      check(+b.project === +o.project, "不支持跨项目移动 Bug");
    if (!b || ["edit", "resolve", "activate", "verify"].includes(op))
      await links(c, o, b);
    c.beforeWrite = async () => {
      if (b) expectations(await c.get(b.id), { "expect-version": revision(b) });
      sent = true;
    };
    if (!b) check(o.title, "缺少标题");
    const scope = b
      ? ["bug", c.base, b.id]
      : ["create", c.base, numberId(o.product), normalize(o.title)];
    const dir = join(home, "write-locks");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lock = join(dir, digest(scope));
    await mkdir(lock, { mode: 0o700 }).catch((e) => {
      if (e.code === "EEXIST")
        throw Error(
          "WRITE_BUSY：同一 Bug 或标题正在写入，请先核对历史，持续冲突时运行 zt doctor",
        );
      throw e;
    });
    try {
      await writeFile(join(lock, "pid"), String(process.pid), { mode: 0o600 });
      if (b) return await run();
      const report = await duplicates(c, o);
      if (report.matches.some((r) => r.strongMatch) && !o["allow-duplicate"])
        throw Object.assign(
          Error(
            "DUPLICATE_REVIEW：已有同标题或高度相似记录，请核对步骤、版本和状态",
          ),
          { matches: report.matches },
        );
      return await run();
    } finally {
      c.beforeWrite = undefined;
      await rm(lock, { recursive: true, force: true });
    }
  };
  const markUnknown = (e: Error) => {
    if (sent) Object.assign(e, { writeUnknown: true });
    throw e;
  };
  if (o["expect-account"] || o["request-id"]) {
    const me = await c.me();
    check(
      !o["expect-account"] || me.account === o["expect-account"],
      "ACCOUNT_CHANGED：当前登录账号不符合预期，请重新核对身份",
    );
    if (!o["request-id"]) return perform().catch(markUnknown);
    const key = JSON.stringify([c.base, me.account, o["request-id"]]);
    if (o.file) {
      const info = await stat(o.file);
      check(info.isFile() && info.size <= 32 * 1024 * 1024, "附件无效或过大");
    }
    const payload = [
      op,
      arg,
      c.scope?.product,
      c.scope?.project,
      Object.entries(o)
        .filter(([k]) => k !== "profile")
        .sort(),
      o.file
        ? createHash("sha256")
            .update(await readFile(o.file))
            .digest("hex")
        : null,
    ];
    return once(
      join(home, "requests"),
      key,
      payload,
      perform,
      () => sent,
    ).catch(markUnknown);
  }
  return perform().catch(markUnknown);
}
