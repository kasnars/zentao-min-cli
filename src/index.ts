#!/usr/bin/env node
import { parseArgs } from "node:util";
import { binding, defaults, setup } from "./config.js";
import { auth } from "./auth.js";
import { Client, check, numberId } from "./client.js";
import { bugs } from "./bugs.js";
const help = `zt --cwd PATH <command>  使用指定目录绑定
zt init [--profile dev|qa --url URL --account ACCOUNT --product N --project N --execution N --module N]
zt bind [--profile NAME --product N --project N --execution N --module N]
zt config | unbind
zt login [--url URL --account ACCOUNT --allow-http yes] [--mode password|token|cookie|browser] [--profile dev|qa]
zt whoami | logout
zt product list | project list | execution list --project N | module list --product N | build list --project N | user list
zt story list --product N [--status active] | story get ID
zt bug mine|list [--product N --status active|resolved|closed --assigned-to me --keyword TEXT --severity N --pri N --type TYPE --story N --project N --module N --execution N]
zt bug get|context|history|comments|files|time-log ID
zt bug create --product N --project N --execution N --module N --title TEXT --steps TEXT --severity N [--pri N --story N --type codeerror --opened-build trunk]
zt bug edit ID --title TEXT [--steps TEXT --severity N --pri N]
zt bug comment ID --comment TEXT [--file PATH]
zt bug upload ID --file PATH --comment TEXT | bug download ID --file FILE_ID
zt bug log-time ID --minutes N --work TEXT
zt bug assign|confirm|activate ID [--assigned-to USER --comment TEXT]
zt bug resolve ID --assigned-to QA --resolved-build BUILD --comment TEXT
zt bug verify ID --result pass|fail --comment TEXT [--assigned-to DEV]
zt bug close ID --comment TEXT | bug delete ID --confirm ID`;
async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes("--help")) {
    console.log(help);
    return;
  }
  const names =
    "cwd allow-http url account profile mode product project execution module status assigned-to keyword severity pri type story branch opened-build title steps keywords os browser deadline comment file minutes work result resolution resolved-build duplicate confirm".split(
      " ",
    );
  const {
    values,
    positionals: [cmd, op, arg, ...more],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      names.map((k) => [k, { type: "string" as const }]),
    ),
  });
  const o = values as Record<string, string>;
  const cwd = o.cwd;
  if (cwd !== undefined) {
    check(cwd.trim(), "请指定项目目录");
    process.chdir(cwd);
    delete o.cwd;
  }
  check(!more.length && cmd, "命令参数错误");
  const count =
    (cmd === "bug" && !["create", "list", "mine"].includes(op)) ||
    (cmd === "story" && op === "get")
      ? 3
      : [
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
    ["login", "init"].includes(cmd) ||
      !["url", "mode", "account"].some((k) => k in o),
    "登录配置只能在 login 指定",
  );
  const fields =
    "title project execution module story pri severity type steps keywords os browser deadline opened-build";
  const filters =
    "product project execution module story status assigned-to keyword severity pri type";
  const allowed: Record<string, string> = {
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
    mine: filters,
    create: fields + " product branch",
    edit: fields,
    upload: "file comment",
    download: "file",
    comment: "file comment",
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
  const valid = new Set([
    "profile",
    ...(Object.hasOwn(allowed, key) ? allowed[key].split(" ") : []),
  ]);
  for (const opt of Object.keys(o))
    check(valid.has(opt) && o[opt]?.trim(), "选项不适用或为空 --" + opt);
  const b = await binding();
  if (["init", "bind", "config", "unbind"].includes(cmd))
    return setup(cmd, o, b);
  if (cwd && ["bug", "story"].includes(cmd))
    check(b, "指定目录尚未绑定，请先 zt bind");
  if (b && !o.profile && !process.env.ZT_PROFILE) o.profile = b.profile;
  const c = await auth(cmd, o);
  if (!(c instanceof Client)) return c;
  if (cmd === "whoami") return c.me();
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
  if (cmd === "bug") return bugs(c, op, arg, o);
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
main()
  .then((out) => {
    if (out !== undefined) console.log(JSON.stringify(out));
  })
  .catch((e) => {
    console.error(
      JSON.stringify({
        error: e instanceof TypeError ? "网络错误或参数无效" : e.message,
        hint: "写操作异常时先回读，避免重复提交",
      }),
    );
    process.exitCode = 1;
  });
