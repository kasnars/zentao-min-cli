import { Client, Row, check, numberId } from "./client.js";
import {
  comment,
  context,
  download,
  files,
  history,
  timeLog,
} from "./files.js";
type Options = Record<string, string>;
const account = (field: any) => field?.account ?? field;
export async function list(c: Client, o: Options, mine: boolean) {
  check(!mine || !o["assigned-to"], "mine 使用当前账号");
  const who =
    mine || o["assigned-to"] === "me"
      ? (await c.me()).account
      : o["assigned-to"];
  const status = o.status || (mine ? "active" : "all");
  check(["active", "resolved", "closed", "all"].includes(status), "无效状态");
  const products = o.product
    ? [{ id: numberId(o.product) }]
    : await c.pages("products", "products");
  const result = [];
  for (const product of products) {
    const rows = await c.pages(
      "products/" + numberId(product.id) + "/bugs",
      "bugs",
      { status: "all" },
    );
    for (let b of rows) {
      if (
        (status !== "all" && b.status !== status) ||
        (who && account(b.assignedTo) !== who)
      )
        continue;
      if (o.keyword && !b.title.toLowerCase().includes(o.keyword.toLowerCase()))
        continue;
      const keys = [
        "severity",
        "pri",
        "type",
        "story",
        "project",
        "execution",
        "module",
      ].filter((k) => o[k]);
      if (keys.some((k) => b[k] === undefined)) b = await c.get(numberId(b.id));
      if (keys.some((k) => String(b[k]) !== o[k])) continue;
      const {
        id,
        title,
        severity,
        pri,
        type,
        project,
        story,
        execution,
        module,
      } = b;
      result.push({
        id,
        title,
        status: b.status,
        product: product.id,
        severity,
        pri,
        type,
        project,
        story,
        execution,
        module,
        assignedTo: account(b.assignedTo),
      });
    }
  }
  return result;
}
function fields(o: Options) {
  const data: Row = {};
  for (const key of [
    "title",
    "steps",
    "type",
    "keywords",
    "os",
    "browser",
    "deadline",
  ])
    if (o[key]) data[key] = o[key];
  for (const key of [
    "project",
    "execution",
    "module",
    "story",
    "severity",
    "pri",
    "branch",
  ])
    if (o[key])
      data[key] =
        ["module", "branch", "story", "pri"].includes(key) && o[key] === "0"
          ? 0
          : numberId(o[key]);
  if (o["opened-build"]) data.openedBuild = o["opened-build"].split(",");
  return data;
}
export async function bugs(c: Client, op: string, arg: string, o: Options) {
  if (op === "mine" || op === "list") return list(c, o, op === "mine");
  if (op === "create") {
    const product = numberId(o.product);
    const data = fields(o);
    check(
      data.title &&
        data.project &&
        data.execution &&
        data.module !== undefined &&
        data.severity &&
        data.steps,
      "请指定标题、项目、执行、模块、严重程度和步骤",
    );
    const created = await c.api("products/" + product + "/bugs", "POST", {
      product,
      openedBuild: ["trunk"],
      type: "codeerror",
      pri: 3,
      ...data,
    });
    const bug = await c.get(numberId(created.id));
    check(
      bug.title === data.title && (!data.story || +bug.story === data.story),
      "新建 Bug #" + bug.id + " 回读不一致",
    );
    return bug;
  }
  const id = numberId(arg);
  const bug = await c.get(id);
  const path = "bugs/" + id;
  switch (op) {
    case "get":
      return bug;
    case "context":
      return context(c, bug);
    case "history":
      return history(bug);
    case "comments":
      return history(bug).filter((a) => a.comment?.trim());
    case "files":
      return files(bug);
    case "download":
      return download(c, bug, numberId(o.file));
    case "upload":
      check(o.file, "缺少 --file");
    case "comment":
      return comment(c, bug, o.comment, o.file);
    case "time-log":
      return timeLog(bug);
    case "log-time":
      check(o.work?.trim(), "缺少 --work");
      return comment(
        c,
        bug,
        "[zentao-cli:minutes=" + numberId(o.minutes) + "] " + o.work.trim(),
      );
    case "edit": {
      const data = fields(o);
      check(Object.keys(data).length, "缺少修改字段");
      await c.api(path, "PUT", data);
      const updated = await c.get(id);
      for (const [key, value] of Object.entries(data))
        check(
          String(
            key === "openedBuild" && Array.isArray(updated[key])
              ? updated[key].map((b: Row) => b.id)
              : updated[key],
          ) === String(value),
          "回读字段不匹配 " + key + "，请检查 #" + id,
        );
      return updated;
    }
    case "delete":
      check(o.confirm === String(id), "删除需要 --confirm 再次指定对应 ID");
      await c.api(path, "DELETE");
      return { id, deleteRequested: true };
  }
  const assignedTo = o["assigned-to"];
  const body: Row = { comment: o.comment, assignedTo };
  let action = op;
  if (op === "verify") {
    check(
      bug.status === "resolved" &&
        ["pass", "fail"].includes(o.result) &&
        o.comment?.trim(),
      "需要已解决的 Bug、复测结论及备注",
    );
    if (o.result === "fail") check(assignedTo, "请指定退回账号");
    else check(!assignedTo, "关闭时不能指派");
    action = o.result === "pass" ? "close" : "activate";
  }
  const expected: Record<string, string> = {
    assign: bug.status,
    confirm: "active",
    resolve: "resolved",
    activate: "active",
    close: "closed",
  };
  check(Object.hasOwn(expected, action), "未知 Bug 命令");
  if (action === "assign") check(assignedTo, "缺少 --assigned-to");
  if (action === "confirm" || action === "resolve")
    check(bug.status === "active", "需要激活状态");
  if (action === "resolve") {
    check(assignedTo && o["resolved-build"], "请指定接收账号和解决版本");
    body.resolution = o.resolution || "fixed";
    body.resolvedBuild = o["resolved-build"];
    if (o.duplicate) body.duplicateBug = numberId(o.duplicate);
  }
  if (action === "close") check(bug.status === "resolved", "仅关闭已解决项");
  if (action === "activate") {
    check(bug.status !== "active", "已经激活");
    body.openedBuild = (o["opened-build"] || "trunk").split(",");
  }
  await c.api(
    path + "/" + (action === "activate" ? "active" : action),
    "POST",
    body,
  );
  const updated = await c.get(id);
  check(
    updated.status === expected[action] &&
      (!assignedTo || account(updated.assignedTo) === assignedTo) &&
      (action !== "confirm" || +updated.confirmed === 1),
    "状态或指派回读不一致，请核对历史",
  );
  return updated;
}
