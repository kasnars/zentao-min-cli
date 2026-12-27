import { projectLink, visibleProducts } from "./client.js";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { readFile, mkdir, writeFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { auth, home } from "./auth.js";
import { address, check, Client, numberId, Row } from "./client.js";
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
    const rows =
      key === "product"
        ? await visibleProducts(c as Client)
        : await (c as Client).pages(path, key + "s");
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
  await projectLink(c, product, project);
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
  await save(data);
  return { ...data, account: me.account };
}
async function save(data: Binding) {
  const root = data.root;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = file(root) + "." + randomUUID();
  await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  await rename(temp, file(root));
}
export function defaults(b: Binding, cmd: string, op: string, o: Opt) {
  if (
    cmd === "bug" &&
    ["list", "mine", "create", "pending", "duplicates"].includes(op)
  ) {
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

function repositoryRoot() {
  const cwd = process.cwd();
  for (let path = cwd; ; path = dirname(path)) {
    if (existsSync(join(path, ".git"))) return path;
    if (dirname(path) === path) return cwd;
  }
}
type Named = { id: number; name: string; status?: string };
type Pair = { product: Named; project: Named };
function named(row: Row): Named {
  return { id: numberId(row.id), name: row.name, status: row.status };
}
export async function catalog(c: Client) {
  const rawProjects = await c.pages("projects", "projects");
  const products = (await visibleProducts(c, rawProjects)).map(named);
  const projects = rawProjects.map(named);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const pairs: Pair[] = [];
  for (const product of products) {
    const linked = await c.pages(
      "products/" + product.id + "/projects",
      "projects",
    );
    for (const row of linked) {
      const project = byId.get(+row.id);
      if (project) pairs.push({ product, project });
    }
  }
  return {
    pairs,
    unlinkedProjects: projects.filter(
      (p) => !pairs.some((r) => r.project.id === p.id),
    ),
    unlinkedProducts: products.filter(
      (p) => !pairs.some((r) => r.product.id === p.id),
    ),
  };
}
export function choosePair(pairs: Pair[], project: string, product?: string) {
  const match = (r: Named, v: string) =>
    String(r.id) === v.trim() || r.name.trim() === v.trim();
  const candidates = pairs.filter(
    (r) => match(r.project, project) && (!product || match(r.product, product)),
  );
  check(
    candidates.length,
    "PROJECT_NOT_FOUND：未找到匹配的可见产品和项目，请重新查看 workspace discover",
  );
  if (candidates.length !== 1)
    throw Object.assign(
      Error("PROJECT_AMBIGUOUS：存在多个匹配项，请指定产品和项目编号"),
      { matches: candidates },
    );
  return candidates[0];
}
export async function workspaceSetup(op: string, o: Opt, current?: Binding) {
  const root = repositoryRoot();
  const profile =
    o.profile || process.env.ZT_PROFILE || current?.profile || "dev";
  const options = { ...o, profile };
  if (op === "bind")
    check(o.project, "INVALID_ARGUMENT：需要 --project 项目名称或编号");
  if (o.url && current)
    check(address(o.url, true) === current.base, "站点与当前绑定不一致");
  const client = await auth(op === "discover" ? "discover" : "whoami", options);
  check(client instanceof Client, "无法读取会话");
  if (o.url)
    check(
      client.base === address(o.url, true),
      "站点与已有登录配置不一致，请指定其他 profile",
    );
  if (current) check(client.base === current.base, "账号与当前绑定站点不同");
  const { account } = await client.me();
  const choices = await catalog(client);
  const info = {
    root: current?.root ?? root,
    base: client.base,
    profile,
    account,
  };
  if (op === "discover")
    return { ...info, current: current ?? null, ...choices };
  const selected = choosePair(choices.pairs, o.project, o.product);
  const product = String(selected.product.id),
    project = String(selected.project.id);
  check(
    !current || current.root === root || !existsSync(join(root, ".git")),
    "当前子目录有独立绑定，请在仓库根目录操作并核对子目录配置",
  );
  const same = current?.product === product && current.project === project;
  const data: Binding = {
    root: current?.root ?? root,
    base: client.base,
    profile,
    product,
    project,
  };
  if (!same) await save(data);
  return { ...(same ? current : data), account, selected, changed: !same };
}
