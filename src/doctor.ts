import { connectivity } from "./connectivity.js";
import { availableBrowsers } from "./platform.js";
import { projectLink, visibleProducts } from "./client.js";
import {
  realpath,
  access,
  stat,
  readFile,
  mkdtemp,
  writeFile,
  rm,
  readdir,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { Client, check, Row, numberId, address } from "./client.js";
import { auth, home } from "./auth.js";
import { binding } from "./config.js";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
export async function workspaces() {
  const path = join(home, "workspaces");
  const entries = await readdir(path).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const rows: Row[] = [];
  for (const name of entries.filter((s) => s.endsWith(".json"))) {
    const { root, profile, base, product, project, execution, module } =
      JSON.parse(await readFile(join(path, name), "utf8"));
    rows.push({
      root,
      profile,
      base,
      product,
      project,
      execution,
      module,
      exists: await stat(root).then(
        (s) => s.isDirectory(),
        () => false,
      ),
    });
  }
  return rows;
}
export async function doctor(o: Record<string, string>) {
  const checks: Row[] = [
    {
      name: "platform",
      status: "info",
      value: {
        os: process.platform,
        arch: process.arch,
        node: process.version,
      },
    },
  ];
  function report() {
    const errors = checks.filter((r) => r.status === "error");
    const ok = errors.length === 0;
    if (!ok) process.exitCode = 1;
    const main = errors.find((r) => r.code) ?? errors[0];
    return {
      ok,
      warnings: checks.filter((r) => r.status === "warn").length,
      diagnosis: main && { code: main.code ?? main.name, fix: main.fix },
      checks,
    };
  }
  if (o.url) {
    await connectivity(address(o.url, true), checks);
    return report();
  }
  async function probe(
    name: string,
    run: () => Promise<any>,
    fix: string,
    optional = false,
  ) {
    try {
      const value = await run();
      checks.push({ name, status: "ok", value });
      return value;
    } catch (e) {
      checks.push({
        name,
        status: optional ? "warn" : "error",
        reason:
          e instanceof SyntaxError
            ? "配置文件格式无效"
            : e instanceof Error && !("code" in e)
              ? e.message
              : "不可用",
        fix,
      });
    }
  }
  await probe(
    "node",
    async () => {
      check(+process.versions.node.split(".")[0] >= 22, "需要 Node.js 22+");
      return process.version;
    },
    "升级 Node.js",
  );
  await probe(
    "cli",
    async () => {
      const pkg = JSON.parse(
        await readFile(join(root, "package.json"), "utf8"),
      );
      const entry = await realpath(join(root, "dist", "index.js"));
      for (const dir of (process.env.PATH || "").split(delimiter)) {
        if (!dir) continue;
        const file = join(dir, process.platform === "win32" ? "zt.cmd" : "zt");
        if (
          await access(file, constants.X_OK).then(
            () => true,
            () => false,
          )
        ) {
          check(
            (await realpath(file)) === entry ||
              (process.platform === "win32" &&
                (
                  await Promise.all(
                    [
                      join(
                        dir,
                        "node_modules",
                        ...pkg.name.split("/"),
                        "dist",
                        "index.js",
                      ),
                      join(
                        dir,
                        "..",
                        ...pkg.name.split("/"),
                        "dist",
                        "index.js",
                      ),
                    ].map((p) => realpath(p).catch(() => "")),
                  )
                ).includes(entry)),
            "PATH 中的 zt 指向其他安装目录 " + file,
          );
          return { version: pkg.version, entry, path: file };
        }
      }
      throw Error("PATH 中未找到 zt，当前使用 " + entry);
    },
    "核对全局 npm 安装（或 npm link）和 PATH",
    true,
  );
  await probe(
    "build",
    async () => {
      const src = join(root, "src");
      const names = await readdir(src).catch(() => []);
      const outdated: string[] = [];
      for (const name of names.filter((n) => n.endsWith(".ts"))) {
        const js = join(root, "dist", name.replace(/ts$/, "js"));
        if ((await stat(js)).mtimeMs < (await stat(join(src, name))).mtimeMs)
          outdated.push(name);
      }
      check(!outdated.length, "编译产物落后于源码 " + outdated.join(","));
      return names.length ? "已编译" : "已加载发行包";
    },
    "在 CLI 仓库运行 npm run build",
  );
  await probe(
    "attachments",
    async () => {
      const d = await mkdtemp(join(tmpdir(), "zt-check-"));
      try {
        await writeFile(join(d, "test"), "ok");
        return tmpdir();
      } finally {
        await rm(d, { recursive: true, force: true });
      }
    },
    "检查临时目录写权限",
  );
  if (
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  )
    checks.push({
      name: "display",
      status: "warn",
      code: "NO_DESKTOP",
      fix: "未检测到桌面，浏览器登录需图形会话；已有会话可继续查询",
    });
  await probe(
    "browser",
    async () => {
      const { chromium } = await import("playwright-core");
      const [file] = await availableBrowsers(chromium.executablePath());
      if (file) return file;
      throw Error("未找到浏览器可执行文件");
    },
    "安装 Chrome 或 Edge，或设置 ZT_BROWSER_PATH",
    true,
  );
  for (const role of ["dev", "qa"])
    await probe(
      "skill-" + role,
      async () => {
        const rel = join("skills", "zentao-min-" + role, "SKILL.md");
        const bundled = await readFile(join(root, rel), "utf8");
        for (const dir of [
          process.env.CODEX_HOME || join(homedir(), ".codex"),
          join(homedir(), ".agents"),
        ]) {
          const p = join(dir, rel);
          const installed = await readFile(p, "utf8").catch(() => null);
          if (installed !== null) {
            check(installed === bundled, "已安装版本与当前包不同");
            const entry = join(dirname(p), "zt.mjs");
            const target = await realpath(entry).catch(() => null);
            check(target, "缺少 Agent 入口 zt.mjs");
            check(
              target ===
                (await realpath(join(dirname(join(root, rel)), "zt.mjs"))),
              "Agent 入口指向其他安装目录，请检查 Skill 链接",
            );
            return p;
          }
        }
        throw Error("未找到已安装的 Skill");
      },
      "检查 Skill 目录或重新链接当前版本",
      true,
    );
  await probe(
    "writes",
    async () => {
      const names = async (dir: string) =>
        readdir(join(home, dir)).catch((e) => {
          if (e.code === "ENOENT") return [];
          throw e;
        });
      const locks = [];
      for (const name of await names("write-locks")) {
        const path = join(home, "write-locks", name);
        const owner = await readFile(join(path, "pid"), "utf8").catch(() => "");
        locks.push({ path, pid: Number(owner) || null });
      }
      let pending = 0;
      for (const file of (await names("requests")).filter((n) =>
        n.endsWith(".json"),
      )) {
        const receipt = await readFile(join(home, "requests", file), "utf8")
          .then((s) => JSON.parse(s))
          .catch(() => null);
        if (receipt?.state !== "done") pending++;
      }
      check(
        !locks.length && !pending,
        "待核对请求 " + pending + "，写入锁 " + JSON.stringify(locks),
      );
      return { pending, locks };
    },
    "核对禅道历史及进程。确认进程已退出后才可处理残留锁，不要盲目重发请求",
    true,
  );
  const b = await probe(
    "workspace",
    async () => {
      const b = await binding();
      check(b, "未绑定目录");
      const { root, base, profile, product, project, execution, module } = b;
      return { root, base, profile, product, project, execution, module };
    },
    "使用 --cwd 指定业务目录或执行 zt bind",
  );
  const profile = o.profile || process.env.ZT_PROFILE || b?.profile;
  let clientForChecks: Client | undefined;
  await probe(
    "profile",
    async () => {
      const client = await auth("doctor", profile ? { profile } : {});
      check(client instanceof Client, "配置无效");
      check(!b || b.base === client.base, "账号与绑定站点不一致");
      clientForChecks = client;
      return { profile: profile || "default", base: client.base };
    },
    "执行 zt login 或核对 --profile",
  );
  if (clientForChecks) {
    const api: Client = clientForChecks;
    const connected = await connectivity(api.base, checks);
    const me =
      connected &&
      (await probe(
        "session",
        async () => {
          const current = await api.me();
          if (profile || !process.env.ZENTAO_TOKEN) {
            const saved = JSON.parse(
              await readFile(
                join(home, (profile || "default") + ".json"),
                "utf8",
              ),
            );
            check(
              !saved.account || saved.account === current.account,
              "当前会话账号与登录配置不符",
            );
          }
          return current;
        },
        "会话失效或权限不足，请核对账号并重新登录",
      ));
    if (!connected)
      checks.push({ name: "session", status: "skipped", reason: "连接失败" });
    if (me && b) {
      await probe(
        "product",
        async () => {
          const p = (await visibleProducts(api)).find(
            (p) => +p.id === +b.product,
          );
          check(p, "产品不可见");
          return p.name;
        },
        "核对产品或权限",
      );
      await probe(
        "project",
        async () => {
          await projectLink(api, b.product, b.project);
          return b.project;
        },
        "重新绑定与产品关联的项目",
      );
      if (b.execution)
        await probe(
          "execution",
          async () => {
            const x = (
              await api.pages(
                "projects/" + numberId(b.project) + "/executions",
                "executions",
              )
            ).find((x) => +x.id === +b.execution);
            check(x, "执行不属于项目");
            return x.name;
          },
          "重新选择执行",
        );
      if (b.module)
        await probe(
          "module",
          async () => {
            const x = (await api.modules(+b.product)).find(
              (x) => +x.id === +b.module,
            );
            check(x, "模块不属于产品");
            return x.name;
          },
          "重新选择模块",
        );
      await probe(
        "builds",
        async () => {
          const rows = (
            await api.pages(
              "projects/" + numberId(b.project) + "/builds",
              "builds",
            )
          ).filter((x) => +x.product === +b.product);
          check(rows.length, "未发现匹配版本");
          return rows.map((x) => ({ id: x.id, name: x.name }));
        },
        "核对可复测构建",
        true,
      );
    }
  } else if (b?.base) await connectivity(address(b.base, true), checks);
  return report();
}
