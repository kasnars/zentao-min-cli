import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { readFile, mkdir, writeFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { auth, home } from "./auth.js";
import { check, Client, numberId } from "./client.js";
type Opt = Record<string, string>;
type Binding = {
  root: string;
  base: string;
  profile: string;
  product: string;
  project: string;
  execution?: string;
  module?: string;
};
const dir = join(home, "workspaces");
function file(root: string) {
  return join(dir, createHash("sha256").update(root).digest("hex") + ".json");
}
export async function binding() {
  let root = process.cwd();
  while (true) {
    try {
      const data: Binding = JSON.parse(await readFile(file(root), "utf8"));
      check(data.root === root, "目录配置不符");
      return data;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (dirname(root) === root || existsSync(join(root, ".git"))) return;
    root = dirname(root);
  }
}
async function ask(label: string, initial = "") {
  if (!process.stdin.isTTY) return initial;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (
      (
        await rl.question(label + (initial ? " [" + initial + "]" : "") + " > ")
      ).trim() || initial
    );
  } finally {
    rl.close();
  }
}
export async function setup(cmd: string, o: Opt, current?: Binding) {
  if (cmd === "config") return current || { bound: false };
  const root = process.cwd();
  if (cmd === "unbind") {
    check(current?.root === root, "请在绑定目录执行 unbind");
    await rm(file(root));
    return { root, removed: true };
  }
  const profile =
    o.profile ||
    process.env.ZT_PROFILE ||
    (await ask("账号配置名", current?.profile || "dev"));
  o.profile = profile;
  if (cmd === "init") {
    o.url ||= await ask(
      "禅道根地址（含 http:// 或 https://）",
      current?.base || process.env.ZENTAO_URL,
    );
    o.account ||= await ask("禅道账号（浏览器登录可留空）");
    if (
      o.url.startsWith("http://") &&
      !o["allow-http"] &&
      process.stdin.isTTY
    ) {
      const host = new URL(o.url).hostname;
      if (!["localhost", "127.0.0.1", "[::1]"].includes(host))
        o["allow-http"] = await ask(
          "HTTP 明文传输，确认仅用于可信内网请输入 yes",
        );
    }
    await auth("login", o);
  }
  const c = await auth("whoami", o);
  check(c instanceof Client, "无法读取会话");
  const me = await c.me();
  async function select(
    key: string,
    label: string,
    path: string,
    optional = false,
  ) {
    const rows = await (c as Client).pages(path, key + "s");
    if (!o[key] && process.stdin.isTTY)
      console.error(rows.map((r) => r.id + " " + r.name).join("\n"));
    const value =
      o[key] || (await ask(label + " ID" + (optional ? "（可留空）" : "")));
    if (!value && optional) return;
    const id = numberId(value);
    check(
      rows.some((r) => Number(r.id) === id),
      label + "不可见或不存在",
    );
    return String(id);
  }
  const product = (await select("product", "产品", "products"))!;
  const project = (await select("project", "项目", "projects"))!;
  const execution =
    o.execution || process.stdin.isTTY
      ? await select(
          "execution",
          "执行",
          "projects/" + project + "/executions",
          true,
        )
      : undefined;
  let module = o.module;
  if (module || process.stdin.isTTY) {
    const modules = await c.modules(Number(product));
    if (!module)
      console.error(modules.map((r) => r.id + " " + r.name).join("\n"));
    module ||= await ask("模块 ID（可留空）");
    if (module)
      check(
        modules.some((r) => String(r.id) === module),
        "模块不属于所选产品",
      );
  }
  const data: Binding = {
    root,
    base: c.base,
    profile,
    product,
    project,
    execution,
    module: module || undefined,
  };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = file(root) + "." + randomUUID();
  await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  await rename(temp, file(root));
  return { ...data, account: me.account };
}
export function defaults(b: Binding, cmd: string, op: string, o: Opt) {
  if (cmd === "bug" && ["list", "mine", "create"].includes(op)) {
    if (o.product && o.product !== b.product) return;
    o.product ||= b.product;
    if (o.project && o.project !== b.project) return;
    o.project ||= b.project;
    if (op === "create") {
      if (b.execution) o.execution ||= b.execution;
      if (b.module) o.module ||= b.module;
    }
  }
  if (op === "list") {
    if (cmd === "module" || (cmd === "story" && !o.project))
      o.product ||= b.product;
    if (cmd === "execution" || cmd === "build") o.project ||= b.project;
  }
}
