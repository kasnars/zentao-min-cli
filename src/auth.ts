import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { browserLogin } from "./browser.js";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { address, session, Client, check } from "./client.js";

async function secret(prompt: string) {
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding("utf8");
    let value = "";
    for await (const text of process.stdin) value += text;
    return value.trimEnd();
  }
  process.stderr.write(prompt);
  const rl = createInterface({
    input: process.stdin,
    terminal: true,
    output: new Writable({
      write(_data, _enc, cb) {
        cb();
      },
    }),
  });
  try {
    return await rl.question("");
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}
export const home = process.env.ZT_HOME || join(homedir(), ".zentao-min-cli");
export async function auth(command: string, o: Record<string, string>) {
  const profile = o.profile || process.env.ZT_PROFILE || "default";
  check(/^[a-zA-Z0-9_-]+$/.test(profile), "配置名无效");
  const dir = home;
  const file = join(dir, profile + ".json");
  let saved;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("无法加载账号配置");
  }
  if (command === "discover" && !saved?.token && o.url) {
    check(
      !saved?.base || saved.base === address(o.url, true),
      "当前配置属于另一站点，请选择其他 profile",
    );
    await auth("login", { ...o, mode: "browser" });
    return auth("whoami", o);
  }
  if (command === "logout") {
    if (saved) {
      const temp = file + "." + randomUUID();
      await writeFile(temp, JSON.stringify({ ...saved, token: undefined }), {
        mode: 0o600,
        flag: "wx",
      });
      await rename(temp, file);
    }
    return { profile, removed: true };
  }
  if (command === "login") {
    const raw = o.url || saved?.base || process.env.ZENTAO_URL;
    check(raw, "请先执行 zt init 或指定 --url");
    const http =
      o["allow-http"] === "yes" || (saved?.base === raw && saved.http === true);
    const base = address(raw, http);
    const expected =
      o.account || (saved?.base === base ? saved.account : undefined);
    if (base.startsWith("http://") && http)
      console.error("注意：HTTP 不加密会话，请仅在可信内网使用。");
    const mode = o.mode || "browser";
    check(
      ["password", "browser", "cookie", "token"].includes(mode),
      "登录模式错误",
    );
    let token: string;
    if (mode === "browser") token = await browserLogin(base);
    else {
      if (mode === "password") check(expected, "请用 --account 指定账号");
      const input = await secret(
        mode === "password"
          ? "密码（隐藏输入） "
          : mode === "token"
            ? "Token（隐藏输入） "
            : "zentaosid（隐藏输入） ",
      );
      check(input, "未输入凭据");
      token = session(
        mode === "password"
          ? (
              await new Client(base).api("tokens", "POST", {
                account: expected,
                password: input,
              })
            ).token || ""
          : input,
      );
    }
    const me = await new Client(base, token).me();
    check(!expected || me.account === expected, "当前会话与指定账号不符");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    await writeFile(
      temp,
      JSON.stringify({ base, token, account: me.account, http }),
      { mode: 0o600, flag: "wx" },
    );
    await rename(temp, file);
    return { profile, base, ...me };
  }
  if (process.env.ZENTAO_TOKEN && !o.profile && !process.env.ZT_PROFILE) {
    check(process.env.ZENTAO_URL, "环境令牌需要配套 ZENTAO_URL");
    return new Client(
      address(process.env.ZENTAO_URL),
      session(process.env.ZENTAO_TOKEN),
    );
  }
  check(saved?.token, "请先执行 zt login --profile " + profile);
  return new Client(
    address(saved.base, saved.http === true),
    session(saved.token),
    command === "doctor" ? undefined : () => renewProfile(file, saved),
  );
}

// A burst of AI tool calls sharing a profile should open a single window.
async function renewProfile(
  file: string,
  saved: { base: string; token: string; account: string },
) {
  const lock = file + ".renew";
  const current = async () => {
    const latest = JSON.parse(await readFile(file, "utf8"));
    check(
      latest.base === saved.base &&
        latest.account === saved.account &&
        latest.token,
      "账号配置已变化或已退出，停止续登",
    );
    return session(latest.token);
  };
  const deadline = Date.now() + 360000;
  while (true) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const owner = await readFile(join(lock, "pid"), "utf8").catch(() => "");
      if (owner && Number(owner) > 0) {
        try {
          process.kill(Number(owner), 0);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ESRCH") {
            const stale = lock + "." + randomUUID();
            if (
              await rename(lock, stale).then(
                () => true,
                () => false,
              )
            )
              await rm(stale, { recursive: true, force: true });
            continue;
          }
        }
      }
      check(Date.now() < deadline, "等待其他登录操作超时");
      await sleep(500);
    }
  }
  try {
    await writeFile(join(lock, "pid"), String(process.pid));
    const latest = await current();
    if (latest !== saved.token) return latest;
    console.error(
      "禅道会话过期，请重新登录 " + saved.account + "，本次请求会自动继续。",
    );
    const token = await browserLogin(saved.base);
    const user = await new Client(saved.base, token).me();
    check(user.account === saved.account, "重新登录账号不匹配，已停止执行");
    check((await current()) === saved.token, "登录期间账号配置发生变化");
    const temp = file + "." + randomUUID();
    await writeFile(temp, JSON.stringify({ ...saved, token }), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temp, file);
    return token;
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
