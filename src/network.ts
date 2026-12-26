import { systemSettings } from "./system-proxy.js";
import { BlockList, isIP } from "node:net";
import * as tls from "node:tls";
import { Agent, ProxyAgent, type Dispatcher } from "undici";

type Env = NodeJS.ProcessEnv;
export const hostOf = (url: URL) =>
  url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
export const portOf = (url: URL) =>
  Number(url.port || (url.protocol === "https:" ? 443 : 80));
export function networkScope(host: string) {
  if (
    host === "localhost" ||
    host === "::1" ||
    (isIP(host) === 4 && host.startsWith("127."))
  )
    return "loopback";
  if (isIP(host) === 4)
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host)
      ? "private"
      : "other";
  if (isIP(host) === 6)
    return /^(f[cd]|fe[89ab])/i.test(host) ? "private" : "other";
  return "hostname";
}
function bypass(url: URL, raw: string) {
  const host = hostOf(url);
  return raw
    .toLowerCase()
    .split(/[,;\s]+/)
    .some((rule) => {
      if (!rule) return false;
      if (rule === "*") return true;
      if (rule === "<local>") return !host.includes(".") && !isIP(host);
      if (rule.endsWith(".*") && isIP(host) === 4)
        return host.startsWith(rule.slice(0, -1));
      if (rule.includes("/")) {
        const [ip, mask] = rule.split("/");
        if (!isIP(ip) || isIP(host) !== isIP(ip) || !/^\d+$/.test(mask))
          return false;
        const type = isIP(ip) === 4 ? "ipv4" : "ipv6";
        if (+mask > (type === "ipv4" ? 32 : 128)) return false;
        const list = new BlockList();
        list.addSubnet(ip, +mask, type);
        return list.check(host, type);
      }
      const match = rule.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
      if (match && Number(match[2]) !== portOf(url)) return false;
      const domain = (match?.[1] ?? rule).replace(/^\*?\.|^\[|\]$|\.$/g, "");
      return host === domain || (!isIP(host) && host.endsWith("." + domain));
    });
}
export function timeoutMs(env: Env = process.env) {
  const n = Number(env.ZT_TIMEOUT_MS ?? 30000);
  if (!Number.isInteger(n) || n < 1000 || n > 300000)
    throw Error("TIMEOUT_CONFIG：ZT_TIMEOUT_MS 应为 1000 到 300000 的整数");
  return n;
}
export function route(
  url: URL,
  env: Env = process.env,
): { source: string; proxy?: URL } {
  if (networkScope(hostOf(url)) === "loopback") return { source: "loopback" };
  const override = env.ZT_PROXY?.trim();
  if (override === "direct") return { source: "ZT_PROXY_DIRECT" };
  if (!override && bypass(url, env.no_proxy ?? env.NO_PROXY ?? ""))
    return { source: "NO_PROXY" };
  const http = env.http_proxy || env.HTTP_PROXY;
  const https = env.https_proxy || env.HTTPS_PROXY;
  const encrypted = url.protocol === "https:";
  let raw =
    override || (encrypted && https) || http || env.all_proxy || env.ALL_PROXY;
  let source = override
    ? "ZT_PROXY"
    : encrypted && https
      ? "HTTPS_PROXY"
      : http
        ? "HTTP_PROXY"
        : "ALL_PROXY";
  if (!raw && env === process.env) {
    const system = systemSettings();
    if (bypass(url, system.exclude ?? ""))
      return { source: "system-exception" };
    raw = encrypted ? system.https : system.http;
    source = "system";
    if (!raw && system.pac)
      throw Error(
        "PROXY_PAC：系统使用自动代理，请向管理员确认目标站点的静态 HTTP 代理或直连策略，再配置 ZT_PROXY",
      );
    if (!raw && system.unsupported)
      throw Error(
        "PROXY_CONFIG：仅检测到 SOCKS 系统代理，请配置可用的 HTTP 或 HTTPS 代理",
      );
  }
  if (!raw) return { source: "direct" };
  try {
    const proxy = new URL(raw);
    if (
      !["http:", "https:"].includes(proxy.protocol) ||
      proxy.pathname !== "/" ||
      proxy.search ||
      proxy.hash ||
      !!proxy.username !== !!proxy.password
    )
      throw Error();
    decodeURIComponent(proxy.username);
    decodeURIComponent(proxy.password);
    return { source, proxy };
  } catch {
    throw Error(
      "PROXY_CONFIG：请配置有效的 HTTP 或 HTTPS 代理地址，或按公司策略使用 NO_PROXY",
    );
  }
}
export function browserRoute(base: string, env: Env = process.env) {
  const { proxy, source } = route(new URL(base), env);
  if (proxy)
    return {
      proxy: {
        server: proxy.origin,
        ...(proxy.username
          ? {
              username: decodeURIComponent(proxy.username),
              password: decodeURIComponent(proxy.password),
            }
          : {}),
      },
    };
  return source === "direct" ? {} : { args: ["--no-proxy-server"] };
}
let roots: string[] | undefined;
function trust() {
  if (typeof tls.getCACertificates !== "function") return {};
  roots ??= [
    ...new Set([
      ...tls.getCACertificates("default"),
      ...tls.getCACertificates("system"),
    ]),
  ];
  return { ca: roots };
}
const pool = new Map<string, Dispatcher>();
function dispatcher(target: URL, proxy: URL | undefined, timeout: number) {
  const tlsNeeded =
    target.protocol === "https:" || proxy?.protocol === "https:";
  const key = JSON.stringify([proxy?.href, timeout, tlsNeeded]);
  let client = pool.get(key);
  if (!client) {
    const connect = {
      timeout,
      rejectUnauthorized: true,
      ...(tlsNeeded ? trust() : {}),
    };
    client = proxy
      ? new ProxyAgent({
          uri: proxy.href,
          proxyTunnel: false,
          proxyTls: connect,
          requestTls: connect,
        })
      : new Agent({ connect });
    pool.set(key, client);
  }
  return client;
}
export async function siteFetch(
  input: string,
  options: RequestInit,
  env: Env = process.env,
) {
  const url = new URL(input);
  const { proxy } = route(url, env);
  const timeout = timeoutMs(env);
  const init = {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(timeout),
    dispatcher: dispatcher(url, proxy, timeout),
  };
  return fetch(input, init);
}

export function issue(err: unknown, proxy = false) {
  const e = err as {
    code?: string;
    message?: string;
    name?: string;
    cause?: any;
  };
  const cause = e?.cause ?? e;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  const message = String(cause?.message || "");
  const result = (code: string, fix: string) => ({ code, fix });
  if (/^(PROXY_CONFIG|PROXY_PAC|TIMEOUT_CONFIG)：/.test(message))
    return result(message.split("：")[0], message.split("：")[1]);
  if (/407|proxy authentication/i.test(message))
    return result("PROXY_AUTH", "检查代理认证或请管理员确认代理凭据");
  if (/proxy response/i.test(message))
    return result(
      "PROXY_TUNNEL",
      "代理拒绝连接目标，请核对代理放行范围和目标端口",
    );
  if (["ENOTFOUND", "EAI_AGAIN", "ENODATA"].includes(code))
    return proxy
      ? result("PROXY_DNS", "检查代理主机名和网络")
      : result("DNS_FAILED", "核对站点域名、VPN 连接和公司 DNS");
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID")
    return result("TLS_HOSTNAME", "使用证书包含的站点或代理域名");
  if (["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID"].includes(code))
    return result("TLS_DATE", "核对本机时间和服务端证书有效期");
  if (/CERT|SELF_SIGNED|ISSUER|VERIFY_LEAF/.test(code))
    return result(
      "TLS_TRUST",
      "检查站点及代理证书链，安装公司 CA 或设置 NODE_EXTRA_CA_CERTS 后重启进程",
    );
  if (/SSL|TLS|EPROTO/.test(code))
    return result("TLS_PROTOCOL", "检查协议、TLS 支持及服务端口是否匹配");
  if (["EACCES", "EPERM"].includes(code))
    return result("NETWORK_PERMISSION", "检查 Agent 网络权限和系统访问策略");
  if (code === "ECONNREFUSED")
    return proxy
      ? result("PROXY_REFUSED", "检查代理是否运行及监听端口")
      : result("PORT_REFUSED", "目标拒绝连接，检查服务状态、端口及防火墙");
  if (["ENETUNREACH", "EHOSTUNREACH", "EHOSTDOWN"].includes(code))
    return result("ROUTE_UNREACHABLE", "检查当前网络、VPN 分流路由和访问策略");
  if (/TIMEOUT|ETIMEDOUT/.test(code) || e?.name === "TimeoutError")
    return result(
      proxy ? "PROXY_TIMEOUT" : "TIMEOUT",
      "检查 VPN、路由和防火墙；确认网络较慢后可适当增加 ZT_TIMEOUT_MS",
    );
  if (["ECONNRESET", "UND_ERR_SOCKET"].includes(code))
    return result("CONNECTION_RESET", "检查代理、网关及 TLS 配置");
  return result("NETWORK_FAILED", "核对地址、端口、VPN、代理与网络权限");
}
