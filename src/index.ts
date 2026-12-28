#!/usr/bin/env node
import { isAbsolute } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { agentArgs, receipt, failure } from "./agent.js";
import { parseArgs } from "node:util";
import { binding, defaults, setup, workspaceSetup } from "./config.js";
import { auth } from "./auth.js";
import { Client, check, numberId } from "./client.js";
import { doctor, workspaces } from "./doctor.js";
import { aggregate, dashboard, duplicates } from "./search.js";
import { guarded } from "./guard.js";
import { myWork } from "./my.js";
import { bugs } from "./bugs.js";
import { manageSkills } from "./skills.js";
import { sameFile } from "./path-identity.js";
const help = `zt --version
zt skills install|uninstall [dev|qa]
zt --cwd PATH <command>  使用指定目录绑定
zt --agent --cwd ABSOLUTE_PATH --profile NAME <command>  JSON 输出，写入需 --expect-account、--request-id，已有单需 --expect-version
zt init [--profile dev|qa --url URL --account ACCOUNT --product N --project N --execution N --module N]
zt bind [--profile NAME --product N --project N --execution N --module N]
zt doctor [--url URL]   未登录也能匿名诊断目标站点
zt my [task|story|requirement|epic|bug|testcase|testtask] --profile dev  我的地盘，跨项目待处理
zt config | unbind | dashboard [--all-workspaces]
zt workspace list|current|doctor
zt workspace discover [--url URL] | workspace bind --project NAME_OR_ID [--product NAME_OR_ID]
zt bug summary ID | pending [--resolution fixed --build ID --resolved-by USER]
zt bug duplicates --title TEXT [--product N --module N --story N]
筛选 --reactivated --overdue --unconfirmed --unassigned --updated-since 7d --sort pri|severity|updated|id --limit N
跨目录 zt bug mine --all-workspaces
写入 --request-id KEY，已有单 --expect-version REV --expect-status STATUS --expect-assigned-to USER，确认独立新单 --allow-duplicate
zt login [--url URL --account ACCOUNT --allow-http yes] [--mode password|token|cookie|browser] [--profile dev|qa]
zt whoami | logout
zt product list | project list | execution list --project N | module list --product N | build list --project N | user list
zt story list --product N [--status active] | story get ID
zt bug mine|list [--product N --status active|resolved|closed --assigned-to me --keyword TEXT --severity N --pri N --type TYPE --story N --project N --module N --execution N]
zt bug get|context|history|comments|files|time-log ID
zt bug create --product N --project N --execution N --module N --title TEXT --steps TEXT --severity N [--pri N --story N --type codeerror --opened-build trunk]
zt bug edit ID --title TEXT [--steps TEXT --severity N --pri N]
zt bug comment ID --comment TEXT [--file PATH]
zt bug edit-comment ID --comment-id N [--comment "上文 {{image}} 下文"] [--file IMAGE] [--append | --replace-images | --remove-image FILE_ID] [--dry-run]  仅本人最后一条可编辑备注
zt bug upload ID --file PATH --comment TEXT | bug download ID --file FILE_ID
zt bug log-time ID --minutes N --work TEXT
zt bug assign|confirm|activate ID [--assigned-to USER --comment TEXT]
zt bug resolve ID --assigned-to QA --resolved-build BUILD --comment TEXT
zt bug verify ID --result pass|fail --comment TEXT [--assigned-to DEV]
zt bug close ID --comment TEXT | bug delete ID --confirm ID`;
async function main(args: string[], agent: boolean) {
  if (!agent && args.length === 1 && args[0] === "--version") {
    const pkg = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    console.log(pkg.version);
    return;
  }
  if (!agent && args[0] === "skills" && !args.includes("--help")) {
    const [, operation, ...roles] = args;
    check(
      operation === "install" || operation === "uninstall",
      "INVALID_ARGUMENT：zt skills install|uninstall [dev|qa]",
    );
    await manageSkills(operation, roles);
    return;
  }
  if (!args.length || args.includes("--help")) {
    if (agent) return { help };
    console.log(help);
    return;
  }
  const flags = [
    "agent",
    "append",
    "replace-images",
    "dry-run",
    "all-workspaces",
    "reactivated",
    "overdue",
    "unconfirmed",
    "unassigned",
    "allow-duplicate",
  ];
  const names =
    "agent append replace-images dry-run comment-id remove-image expect-account all-workspaces reactivated overdue unconfirmed unassigned allow-duplicate updated-since sort limit request-id expect-version expect-status expect-assigned-to resolved-by build cwd allow-http url account profile mode product project execution module status assigned-to keyword severity pri type story branch opened-build title steps keywords os browser deadline comment file minutes work result resolution resolved-build duplicate confirm".split(
      " ",
    );
  const {
    values,
    positionals: [cmd, op, arg, ...more],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      names.map((k) => [
        k,
        {
          type: flags.includes(k) ? ("boolean" as const) : ("string" as const),
        },
      ]),
    ),
  });
  if (agent) {
    const seen = new Set<string>();
    for (const flag of args.filter((a) => a.startsWith("--"))) {
      const key = flag.split("=")[0];
      check(!seen.has(key), "INVALID_ARGUMENT：参数重复 " + key);
      seen.add(key);
    }
  }
  const o = values as Record<string, string>;
  for (const k of flags) if (o[k]) o[k] = "yes";
  delete o.agent;
  const cwd = o.cwd;
  if (agent)
    check(
      cwd && isAbsolute(cwd) && o.profile,
      "INVALID_ARGUMENT：Agent 需要 --cwd 和 --profile",
    );
  if (cwd !== undefined) {
    check(cwd.trim(), "请指定项目目录");
    process.chdir(cwd);
    delete o.cwd;
  }
  check(!more.length && cmd, "命令参数错误");
  const count =
    cmd === "my"
      ? op
        ? 2
        : 1
      : (cmd === "bug" &&
            !["create", "list", "mine", "pending", "duplicates"].includes(
              op,
            )) ||
          (cmd === "story" && op === "get")
        ? 3
        : [
              "doctor",
              "dashboard",
              "init",
              "bind",
              "config",
              "unbind",
              "login",
              "logout",
              "whoami",
            ].includes(cmd)
          ? 1
          : 2;
  check(
    [cmd, op, arg].filter(Boolean).length === count,
    "命令参数数量不匹配，请查看 --help",
  );
  check(
    (cmd === "workspace" && op === "discover") ||
      cmd === "doctor" ||
      (cmd === "workspace" && op === "doctor") ||
      ["login", "init"].includes(cmd) ||
      !["url", "mode", "account"].some((k) => k in o),
    "登录配置只能在 login 指定",
  );
  const fields =
    "title project execution module story pri severity type steps keywords os browser deadline opened-build";
  const filters =
    "product project execution module story status assigned-to keyword severity pri type reactivated overdue unconfirmed unassigned updated-since sort limit resolution resolved-by build";
  const allowed: Record<string, string> = {
    doctor: "url",
    login: "url mode account allow-http",
    init: "url mode account allow-http product project execution module",
    bind: "product project execution module",
    list:
      cmd === "bug"
        ? filters
        : cmd === "story"
          ? "product project keyword status"
          : cmd === "module"
            ? "product"
            : ["execution", "build"].includes(cmd)
              ? "project"
              : "",
    workspace:
      op === "doctor"
        ? "url"
        : op === "discover"
          ? "url allow-http"
          : op === "bind"
            ? "product project"
            : "",
    dashboard: "all-workspaces",
    pending: filters.replace(" status ", " "),
    duplicates: "product project title module story steps opened-build",
    mine: filters + " all-workspaces",
    create: fields + " product branch allow-duplicate",
    edit: fields,
    upload: "file comment",
    download: "file",
    comment: "file comment",
    "edit-comment":
      "comment-id remove-image comment file append replace-images dry-run",
    "log-time": "minutes work",
    assign: "assigned-to comment",
    confirm: "assigned-to comment",
    activate: "assigned-to opened-build comment",
    resolve: "assigned-to comment resolved-build resolution duplicate",
    verify: "result assigned-to comment opened-build",
    close: "comment",
    delete: "confirm",
  };
  const key = cmd === "bug" || op === "list" ? op : cmd;
  const write =
    cmd === "bug" &&
    [
      "create",
      "edit",
      "assign",
      "resolve",
      "confirm",
      "close",
      "activate",
      "upload",
      "comment",
      "edit-comment",
      "log-time",
      "verify",
      "delete",
    ].includes(op);
  const valid = new Set([
    ...(write
      ? [
          "request-id",
          "expect-account",
          ...(op === "create"
            ? []
            : ["expect-version", "expect-status", "expect-assigned-to"]),
        ]
      : []),
    "profile",
    ...(Object.hasOwn(allowed, key) ? allowed[key].split(" ") : []),
  ]);
  for (const opt of Object.keys(o))
    check(valid.has(opt) && o[opt]?.trim(), "选项不适用或为空 --" + opt);
  if (agent && write && !o["dry-run"]) {
    check(
      o["request-id"] && o["expect-account"],
      "INVALID_ARGUMENT：写入需要 --request-id 和 --expect-account",
    );
    check(
      op === "create" || o["expect-version"],
      "INVALID_ARGUMENT：修改需要 --expect-version，请先读取 summary",
    );
  }
  if (agent)
    check(
      !["init", "bind", "unbind", "login", "logout"].includes(cmd),
      "INVALID_ARGUMENT：请用常规 CLI 管理登录或目录绑定",
    );
  if (cmd === "doctor" || (cmd === "workspace" && op === "doctor"))
    return doctor(o);
  if (cmd === "workspace" && op === "list") return workspaces();
  const b = await binding();
  if (cmd === "workspace") {
    if (op === "discover" || op === "bind") return workspaceSetup(op, o, b);
    check(op === "current", "未知工作区命令");
    return b || { bound: false };
  }
  if (["init", "bind", "config", "unbind"].includes(cmd))
    return setup(cmd, o, b);
  if (cwd && (["bug", "story"].includes(cmd) || (agent && cmd === "dashboard")))
    check(b, "指定目录尚未绑定，请先 zt bind");
  if (b && !o.profile && !process.env.ZT_PROFILE) o.profile = b.profile;
  const c = await auth(cmd, o);
  if (!(c instanceof Client)) return c;
  if (cmd === "my") return myWork(c, op);
  if (cmd === "whoami") return c.me();
  if (o["all-workspaces"]) {
    check(!b || b.base === c.base, "绑定站点不同");
    return cmd === "dashboard" ? dashboard(c, o) : aggregate(c, o);
  }
  if (b) {
    check(
      c.base === b.base,
      "当前账号与项目绑定的站点不同，请先核对 zt config",
    );
    if (cmd === "bug") {
      check(
        (!o.product || o.product === b.product) &&
          (!o.project || o.project === b.project),
        "产品或项目与目录绑定不一致，请使用正确的 --cwd",
      );
      c.scope = b;
    }
    defaults(b, cmd, op, o);
  }
  if (cmd === "dashboard") {
    if (b) c.scope = b;
    return dashboard(c, b ? { product: b.product, project: b.project } : {});
  }
  if (cmd === "bug") {
    if (op === "duplicates") return duplicates(c, o);
    if (op === "pending")
      return bugs(c, "mine", arg, { ...o, status: "resolved" });
    if (op === "edit-comment" && o["dry-run"]) return bugs(c, op, arg, o);
    if (write) {
      const result = await guarded(c, op, arg, o, () => bugs(c, op, arg, o));
      return agent ? receipt(op, arg, o["request-id"], result) : result;
    }
    return bugs(c, op, arg, o);
  }
  if (cmd === "story" && op === "get") return c.api("stories/" + numberId(arg));
  check(op === "list", "请运行 zt --help");
  if (cmd === "module") return c.modules(numberId(o.product));
  if (cmd === "story") {
    const path = o.product
      ? "products/" + numberId(o.product)
      : "projects/" + numberId(o.project);
    const rows = await c.pages(path + "/stories", "stories");
    return rows.filter(
      (b) =>
        (!o.status || o.status === b.status) &&
        (!o.keyword || b.title.includes(o.keyword)),
    );
  }
  if (cmd === "execution" || cmd === "build")
    return c.pages(
      "projects/" + numberId(o.project) + "/" + cmd + "s",
      cmd + "s",
    );
  check(["product", "project", "user"].includes(cmd), "未知命令");
  const rows = await c.pages(cmd + "s", cmd + "s");
  return rows.map(({ id, name, account, realname, status }) => ({
    id,
    name,
    account,
    realname,
    status,
  }));
}
async function execute(args: string[], role?: string) {
  const agent = !!role || args.includes("--agent");
  try {
    const result = await main(role ? agentArgs(role, args) : args, agent);
    if (result !== undefined) {
      if (agent && result?.ok === false)
        console.log(
          JSON.stringify({
            ok: false,
            code: "DIAGNOSTIC_FAILED",
            data: result,
          }),
        );
      else
        console.log(
          JSON.stringify(agent ? { ok: true, data: result } : result),
        );
    }
  } catch (e) {
    const detail = failure(e);
    if (agent) console.log(JSON.stringify({ ok: false, ...detail }));
    else console.error(JSON.stringify(detail));
    process.exitCode = 1;
  }
}
export async function runSkill(role: "dev" | "qa", args: string[]) {
  await execute(args, role);
}
if (
  process.argv[1] &&
  sameFile(process.argv[1], fileURLToPath(import.meta.url))
)
  await execute(process.argv.slice(2));
