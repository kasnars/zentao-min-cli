import { execFileSync } from "node:child_process";
import { join } from "node:path";
type Settings = {
  http?: string;
  https?: string;
  exclude?: string;
  pac?: boolean;
  unsupported?: boolean;
};
function endpoint(value?: string) {
  if (!value) return;
  return value.includes("://") ? value : "http://" + value;
}
export function macSettings(raw: string): Settings {
  const field = (name: string) =>
    raw.match(new RegExp("^\\s*" + name + "\\s*:\\s*(.+)$", "m"))?.[1].trim();
  const server = (p: string) =>
    field(p + "Enable") === "1"
      ? endpoint(field(p + "Proxy") + ":" + field(p + "Port"))
      : undefined;
  const exceptions =
    raw.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/)?.[1] ?? "";
  return {
    http: server("HTTP"),
    https: server("HTTPS"),
    exclude: [...exceptions.matchAll(/^\s*\d+\s*:\s*(.+)$/gm)]
      .map((m) => m[1])
      .concat(field("ExcludeSimpleHostnames") === "1" ? ["<local>"] : [])
      .join(","),
    pac:
      field("ProxyAutoConfigEnable") === "1" ||
      field("ProxyAutoDiscoveryEnable") === "1",
    unsupported: field("SOCKSEnable") === "1",
  };
}
export function windowsSettings(raw: string): Settings {
  const field = (name: string) =>
    raw
      .match(new RegExp("^\\s*" + name + "\\s+REG_\\w+\\s+(.+)$", "im"))?.[1]
      .trim();
  const server = Number(field("ProxyEnable")) === 1 ? field("ProxyServer") : "";
  const value = (name: string) =>
    endpoint(
      server?.includes("=")
        ? server
            .split(";")
            .map((s) => s.trim())
            .find((s) => s.toLowerCase().startsWith(name + "="))
            ?.split("=")[1]
        : server,
    );
  return {
    http: value("http"),
    https: value("https"),
    exclude: field("ProxyOverride"),
    pac: !!field("AutoConfigURL"),
    unsupported: /socks=/i.test(server ?? ""),
  };
}
// Query only the current user's settings. Never execute a PAC script.
function read(command: string, args: string[]) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1200,
      windowsHide: true,
    });
  } catch {
    return "";
  }
}
function desktop(): Settings {
  if (process.platform === "darwin")
    return macSettings(read("/usr/sbin/scutil", ["--proxy"]));
  if (process.platform === "win32" && process.env.SystemRoot) {
    const reg = join(process.env.SystemRoot, "System32", "reg.exe");
    return windowsSettings(
      read(reg, [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ]),
    );
  }
  if (process.platform === "linux" && process.env.DBUS_SESSION_BUS_ADDRESS) {
    const g = (key: string, section = "") =>
      read("/usr/bin/gsettings", [
        "get",
        "org.gnome.system.proxy" + section,
        key,
      ])
        .trim()
        .replace(/^'|'$/g, "");
    const mode = g("mode");
    if (mode === "auto") return { pac: true };
    if (mode === "manual") {
      const server = (s: string) => {
        const host = g("host", s);
        return host ? endpoint(host + ":" + g("port", s)) : undefined;
      };
      return {
        http: server(".http"),
        https: server(".https"),
        exclude: [...g("ignore-hosts").matchAll(/'([^']+)'/g)]
          .map((x) => x[1])
          .join(","),
        unsupported: !!g("host", ".socks"),
      };
    }
  }
  return {};
}
let cache: Settings | undefined;
export function systemSettings() {
  return (cache ??= desktop());
}
