import { lookup } from "node:dns/promises";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import * as tls from "node:tls";
import {
  hostOf,
  portOf,
  networkScope,
  route,
  timeoutMs,
  siteFetch,
  issue,
} from "./network.js";
import type { Row } from "./client.js";

async function resolveHost(host: string, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(Error(), { code: "ETIMEDOUT" })),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function tcp(host: string, port: number, ms: number) {
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port, autoSelectFamily: true });
    const timer = setTimeout(
      () => socket.destroy(Object.assign(Error(), { code: "ETIMEDOUT" })),
      ms,
    );
    socket.once("error", reject);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });
    socket.once("close", () => clearTimeout(timer));
  });
}
export async function connectivity(
  base: string,
  checks: Row[],
  env = process.env,
) {
  const target = new URL(base);
  let stage = "proxy",
    viaProxy = false;
  const fail = (code: string, fix: string) => {
    checks.push({ name: stage, status: "error", code, fix });
    if (stage !== "connection")
      checks.push({
        name: "connection",
        status: "error",
        code,
        reason: "前置检查失败",
        fix,
      });
    return false;
  };
  try {
    const { proxy, source } = route(target, env);
    viaProxy = !!proxy;
    const ms = timeoutMs(env),
      hop = proxy ?? target;
    checks.push({
      name: "proxy",
      status: "ok",
      value: {
        mode: proxy ? "proxy" : "direct",
        source,
        protocol: proxy?.protocol,
        authenticated: !!proxy?.username,
        timeoutMs: ms,
      },
    });
    let tunnel: boolean | null = null;
    try {
      tunnel = Object.keys(networkInterfaces()).some((k) =>
        /^(utun|tun|tap|ppp|wg\d)|vpn|wireguard|tailscale/i.test(k),
      );
    } catch {
      /* Some sandboxes hide interface names. */
    }
    checks.push({
      name: "vpn",
      status: "info",
      value: {
        tunnelHint: tunnel,
        target: networkScope(hostOf(target)),
        firstHop: proxy ? "proxy" : "site",
        targetDns: proxy ? "proxy" : "system",
      },
    });
    stage = "dns";
    const answers = await resolveHost(hostOf(hop), ms);
    checks.push({
      name: stage,
      status: "ok",
      value: {
        families: [...new Set(answers.map((a) => a.family))],
        scopes: [...new Set(answers.map((a) => networkScope(a.address)))],
      },
    });
    stage = "tcp";
    await tcp(hostOf(hop), portOf(hop), ms);
    checks.push({ name: stage, status: "ok", value: { port: portOf(hop) } });
    stage = "connection";
    const secure = target.protocol === "https:" || proxy?.protocol === "https:";
    const r = await siteFetch(
      base + "/api.php/v1/user",
      { redirect: "manual" },
      env,
    );
    const type = r.headers.get("content-type") ?? "";
    await r.body?.cancel();
    if (secure)
      checks.push({
        name: "tls",
        status: "ok",
        value: {
          systemCA: typeof tls.getCACertificates === "function",
          extraCA: !!process.env.NODE_EXTRA_CA_CERTS,
        },
      });
    if (r.status === 407) return fail("PROXY_AUTH", "检查代理认证");
    if (r.status >= 300 && r.status < 400)
      return fail(
        "API_REDIRECT",
        "检查最终站点根地址、HTTPS 跳转和统一登录网关，API 不自动跟随跳转",
      );
    if (r.status === 404)
      return fail(
        "API_NOT_FOUND",
        "检查禅道根路径和子目录，不要填写 index.php 或 api.php",
      );
    if (r.status >= 500)
      return fail("GATEWAY_OR_SERVER", "检查网关、反向代理和禅道服务状态");
    if (type.includes("text/html") && r.status !== 401 && r.status !== 403)
      return fail(
        "API_HTML",
        "收到网页而非 API 数据，请核对根路径及统一认证网关",
      );
    if (r.status === 200 && !type.includes("json"))
      return fail(
        "API_FORMAT",
        "接口未返回 JSON，请核对禅道 API 地址和登录网关",
      );
    if (![200, 401, 403].includes(r.status))
      return fail("API_HTTP", "检查 API 权限及网关响应 HTTP " + r.status);
    checks.push({
      name: stage,
      status: "ok",
      value: { http: r.status, reachable: true, authenticated: false },
    });
    return true;
  } catch (e) {
    const { code, fix } = issue(e, viaProxy);
    if (code.startsWith("TLS_")) stage = "tls";
    return fail(code, fix);
  }
}
