import { Client, Row, check, numberId, visibleProducts } from "./client.js";
const account = (field: any) => field?.account ?? field;
import { workspaces } from "./doctor.js";
import { timeLog } from "./files.js";
type Opt = Record<string, string>;
export function normalize(s: string) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s]/gu, "");
}
function similarity(a: string, b: string) {
  if (a === b) return 1;
  if (Math.min(a.length, b.length) < 3) return 0;
  const pairs = (s: string) =>
    new Set(Array.from(s.slice(1), (_, i) => s.slice(i, i + 2)));
  const x = pairs(a),
    y = pairs(b);
  return (2 * [...x].filter((k) => y.has(k)).length) / (x.size + y.size);
}
export async function duplicates(c: Client, o: Opt) {
  check(o.title && normalize(o.title) && o.product, "查重需要有效标题和产品");
  const text = (s: string) =>
    s
      .replace(/<[^>]+>/g, "")
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ");

  const evidence = new Map<number, string>();
  const rows = await list(
    c,
    { product: o.product, project: o.project },
    false,
    evidence,
  );
  const steps = o.steps ? text(o.steps) : "";
  const a = normalize(o.title);

  const matches = [];
  for (const b of rows) {
    const t = normalize(b.title);
    const score = similarity(a, t);
    const contains =
      Math.min(a.length, t.length) >= 4 && (a.includes(t) || t.includes(a));
    const stepsMatch =
      steps.length >= 12 && steps === text(evidence.get(+b.id) || "");
    if (score < 0.5 && !contains && !stepsMatch) continue;
    const sameModule = o.module === undefined ? null : +o.module === +b.module;
    const sameStory = !o.story ? null : +o.story === +b.story;
    const exact = a === t;
    const candidate =
      b.status === "closed"
        ? "possible_recurrence"
        : b.status === "resolved"
          ? "pending_verification"
          : +b.activatedCount > 0
            ? "already_reactivated"
            : "possible_duplicate";
    const detail = await c.get(numberId(b.id));
    const sameSteps =
      o.steps && text(o.steps)
        ? text(o.steps) === text(detail.steps || "")
        : null;
    const openedBuild = detail.openedBuild;
    const sameBuild =
      o["opened-build"] && Array.isArray(openedBuild)
        ? openedBuild.some((v: Row) => String(v.id) === o["opened-build"])
        : null;
    matches.push({
      ...b,
      score,
      exact,
      sameModule,
      sameStory,
      sameSteps,
      sameBuild,
      strongMatch:
        exact ||
        (sameSteps === true &&
          sameModule === true &&
          steps.length >= 12 &&
          score >= 0.5),
      reason: exact
        ? "same_title"
        : stepsMatch
          ? "same_steps"
          : "similar_title",
      openedBuild,
      resolvedBuild: detail.resolvedBuild,
      openedDate: detail.openedDate,
      closedDate: detail.closedDate,
      candidate,
    });
  }
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.sameModule) - Number(a.sameModule) ||
      +b.id - +a.id,
  );
  return { assessment: matches.length ? "review" : "no_match", matches };
}
export function overdue(b: Row) {
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  return (
    b.status === "active" &&
    !!b.deadline &&
    b.deadline >= "1000-01-01" &&
    b.deadline.slice(0, 10) < date
  );
}
export function extraMatch(b: Row, o: Opt) {
  if (o.unassigned && (b.status === "closed" || account(b.assignedTo)))
    return false;
  if (o.overdue && !overdue(b)) return false;
  if (o.reactivated && !(+b.activatedCount > 0)) return false;
  if (o.unconfirmed && +b.confirmed !== 0) return false;
  if (o.resolution && o.resolution !== b.resolution) return false;
  if (
    o["resolved-by"] &&
    o["resolved-by"] !== (b.resolvedBy?.account ?? b.resolvedBy)
  )
    return false;
  if (o["updated-since"]) {
    const since = o["updated-since"];
    const cutoff = /^[0-9]+d$/.test(since)
      ? Date.now() - parseInt(since) * 86400000
      : Date.parse(since);
    if (!(Date.parse(b.lastEditedDate || b.openedDate) >= cutoff)) return false;
  }
  return true;
}
export function sorted<T extends Row>(rows: T[], o: Opt) {
  if (o.sort) {
    check(
      ["pri", "severity", "updated", "id"].includes(o.sort),
      "排序支持 pri severity updated id",
    );
    rows.sort((a, b) =>
      o.sort === "updated"
        ? Date.parse(b.updated || 0) - Date.parse(a.updated || 0)
        : o.sort === "id"
          ? +b.id - +a.id
          : (+a[o.sort] || 99) - (+b[o.sort] || 99) || +b.id - +a.id,
    );
  }
  return o.limit ? rows.slice(0, numberId(o.limit)) : rows;
}
export async function aggregate(c: Client, o: Opt) {
  await c.me();
  check(!o.product && !o.project, "跨目录汇总不可指定单个项目");
  const scopes = new Map<string, Row>();
  for (const w of await workspaces())
    if (w.base === c.base && w.exists)
      scopes.set(w.product + "/" + w.project, w);
  check(scopes.size, "当前站点没有有效的绑定目录");
  const all: Row[] = [];
  for (const w of scopes.values()) {
    const api = new Client(c.base, c.token);
    api.scope = { product: w.product, project: w.project };
    all.push(
      ...(await list(
        api,
        { ...o, product: w.product, project: w.project, limit: "" },
        true,
      )),
    );
  }
  return sorted(all, o);
}
export async function dashboard(c: Client, o: Opt) {
  const me = await c.me();
  const rows = o["all-workspaces"]
    ? await aggregate(c, { status: "all" })
    : await list(c, { ...o, status: "all" }, true);
  const active = rows.filter((b) => b.status === "active");
  return {
    account: me.account,
    scope: c.scope,
    active: active.length,
    pending: rows.filter((b) => b.status === "resolved").length,
    unconfirmed: active.filter((b) => +b.confirmed === 0).length,
    reactivated: active.filter((b) => +b.activatedCount > 0).length,
    overdue: active.filter(overdue).length,
    highPriority: active.filter((b) => +b.pri > 0 && +b.pri <= 2).length,
    items: sorted(
      rows.filter((b) => b.status !== "closed"),
      { sort: "pri" },
    ),
  };
}
export async function summary(c: Client, b: Row) {
  const actions = Object.values<Row>(b.actions || {}).sort(
    (a, b) => +b.id - +a.id,
  );
  const story: Row | undefined = +b.story
    ? await c
        .api("stories/" + numberId(b.story))
        .catch(() => ({ error: "需求无法读取" }))
    : undefined;
  const {
    id,
    title,
    status,
    pri,
    severity,
    steps,
    assignedTo,
    resolution,
    resolvedBuild,
    deadline,
    revision,
  } = b;
  return {
    id,
    title,
    status,
    pri,
    severity,
    steps,
    product: b.product,
    project: b.project,
    execution: b.execution,
    module: b.module,
    confirmed: b.confirmed,
    activatedCount: b.activatedCount,
    openedBuild: b.openedBuild,
    openedBy: account(b.openedBy),
    resolvedBy: account(b.resolvedBy),
    assignedTo: account(assignedTo),
    resolution,
    resolvedBuild,
    deadline,
    revision,
    story: story && {
      id: story.id,
      title: story.title,
      verify: story.verify,
      error: story.error,
    },
    lastReturn: actions.find((a) => a.action === "activated")?.comment,
    latestComment: actions.find((a) => a.comment)?.comment,
    totalMinutes: timeLog(b).totalMinutes,
  };
}
export async function list(
  c: Client,
  o: Opt,
  mine: boolean,
  evidence?: Map<number, string>,
) {
  check(!mine || !o["assigned-to"], "mine 使用当前账号");
  check(
    !o.unassigned || (!mine && !o["assigned-to"]),
    "未指派筛选不能与个人待办或指派人同时使用",
  );
  if (o["updated-since"])
    check(
      /^\d+d$/.test(o["updated-since"]) ||
        Number.isFinite(Date.parse(o["updated-since"])),
      "时间格式应为 7d 或 ISO 日期",
    );
  const who =
    mine || o["assigned-to"] === "me"
      ? (await c.me()).account
      : o["assigned-to"];
  const status = o.status || (mine ? "active" : "all");
  check(["active", "resolved", "closed", "all"].includes(status), "无效状态");
  const products = o.product
    ? [{ id: numberId(o.product) }]
    : await visibleProducts(c);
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
      if (!extraMatch(b, o)) continue;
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
      if (o.build) {
        const detail = await c.get(numberId(b.id));
        if (
          String(detail.resolvedBuild?.id ?? detail.resolvedBuild) !==
            o.build &&
          detail.resolvedBuild?.title !== o.build
        )
          continue;
      }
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
      if (evidence && b.steps) evidence.set(+b.id, b.steps);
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
        confirmed: b.confirmed,
        activatedCount: b.activatedCount,
        deadline: b.deadline,
        resolution: b.resolution,
        resolvedBy: account(b.resolvedBy),
        resolvedBuild: b.resolvedBuild,
        updated: b.lastEditedDate || b.openedDate,
      });
    }
  }
  return sorted(result, o);
}
