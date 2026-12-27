import { editComment } from "./edit-comment.js";
import { revision } from "./guard.js";
import { list, summary } from "./search.js";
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
function sameField(b: Row, key: string, value: any) {
  const actual = b[key];
  if (key === "openedBuild" && Array.isArray(actual))
    return (
      actual
        .map((v) => String(v.id ?? v))
        .sort()
        .join() === [...value].sort().join()
    );
  return String(actual?.id ?? actual) === String(value);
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
    for (const key of [
      "product",
      "project",
      "module",
      "execution",
      "story",
      "severity",
      "pri",
      "type",
      "openedBuild",
    ]) {
      const expected = (
        {
          product,
          pri: 3,
          type: "codeerror",
          openedBuild: ["trunk"],
          ...data,
        } as Row
      )[key];
      if (expected !== undefined)
        check(
          sameField(bug, key, expected),
          "新建 Bug #" + bug.id + " 回读不一致 " + key,
        );
    }
    return { ...bug, revision: revision(bug) };
  }
  const id = numberId(arg);
  const bug = await c.get(id);
  bug.revision = revision(bug);
  const path = "bugs/" + id;
  switch (op) {
    case "summary":
      return { ...(await summary(c, bug)), attachments: files(bug) };
    case "get":
      return bug;
    case "context":
      return context(c, bug);
    case "history":
      return history(bug);
    case "edit-comment":
      return editComment(c, bug, o);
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
      return { ...updated, revision: revision(updated) };
    }
    case "delete":
      check(o.confirm === String(id), "删除需要 --confirm 再次指定对应 ID");
      await c.api(path, "DELETE");
      const remaining = await c.pages(
        "products/" + numberId(bug.product) + "/bugs",
        "bugs",
        { status: "all" },
      );
      check(
        !remaining.some((x) => +x.id === id),
        "删除后列表仍有该 Bug，请核对",
      );
      return { id, deleteRequested: true, absentFromList: true };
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
    if (body.resolution === "duplicate" || o.duplicate) {
      check(
        body.resolution === "duplicate" && o.duplicate,
        "重复方案需同时指定 --resolution duplicate --duplicate ID",
      );
      const original = await c.get(numberId(o.duplicate));
      check(
        +original.id !== id && +original.product === +bug.product,
        "重复目标必须为同产品其他 Bug",
      );
      body.duplicateBug = numberId(o.duplicate);
    }
  }
  if (action === "close") check(bug.status === "resolved", "仅关闭已解决项");
  if (action === "activate") {
    check(bug.status !== "active", "已经激活");
    const build =
      o["opened-build"] ||
      bug.resolvedBuild?.id ||
      (Array.isArray(bug.openedBuild)
        ? bug.openedBuild.map((v: Row) => v.id).join(",")
        : "");
    check(build, "需要指定激活版本 --opened-build");
    body.openedBuild = String(build).split(",");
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
  if (action === "resolve")
    check(
      updated.resolution === body.resolution &&
        sameField(updated, "resolvedBuild", body.resolvedBuild) &&
        (!body.duplicateBug || +updated.duplicateBug === body.duplicateBug),
      "解决方案或版本回读不符，请核对历史",
    );
  if (action === "activate")
    check(
      sameField(updated, "openedBuild", body.openedBuild),
      "激活版本回读不符，请核对历史",
    );
  const oldIds = new Set(history(bug).map((a) => String(a.id)));
  const actionName: Record<string, string> = {
    close: "closed",
    activate: "activated",
    resolve: "resolved",
    assign: "assigned",
    confirm: "bugconfirmed",
  };
  const recorded = history(updated).filter(
    (a) => !oldIds.has(String(a.id)) && a.action === actionName[action],
  );
  check(recorded.length === 1, "流转记录未确认，请核对历史");
  if (action === "resolve" || action === "close") {
    const actor = account(
      updated[action === "resolve" ? "resolvedBy" : "closedBy"],
    );
    check(
      actor === (await c.me()).account,
      "解决人或关闭人回读不符，请核对历史",
    );
  }
  if (o.comment) {
    check(
      recorded.some((a) => a.comment?.trim() === o.comment.trim()),
      "流转已执行，备注未确认，请核对历史",
    );
  }
  return { ...updated, revision: revision(updated) };
}
