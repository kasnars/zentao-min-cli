import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as httpsServer } from "node:https";
import { connect } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { browserPaths } from "../dist/platform.js";
import {
  route,
  browserRoute,
  issue,
  timeoutMs,
  networkScope,
} from "../dist/network.js";
import { connectivity } from "../dist/connectivity.js";

async function listen(t, server) {
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "127.0.0.1:" + server.address().port;
}
test("browser discovery uses native Windows, macOS and Linux paths", () => {
  const win = browserPaths(
    "win32",
    { PROGRAMFILES: "C:\\Program Files", LOCALAPPDATA: "D:\\apps" },
    "",
  );
  assert(
    win.includes("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"),
  );
  assert(win.includes("D:\\apps\\Microsoft\\Edge\\Application\\msedge.exe"));
  assert(
    browserPaths("linux", { PATH: "/usr/bin:/bin" }, "").includes(
      "/usr/bin/chromium",
    ),
  );
  assert(
    browserPaths("darwin", {}, "").some((f) =>
      f.endsWith("MacOS/Google Chrome"),
    ),
  );
});
test("route priority, domain boundaries, ports, CIDR and IPv6", () => {
  const env = {
    HTTP_PROXY: "http://p.test:8888",
    HTTPS_PROXY: "https://q.test",
    NO_PROXY: ".corp.test,10.0.0.0/8,internal:8443,[fd00::1],192.168.1.0/24",
  };
  for (const url of [
    "https://pm.corp.test",
    "https://corp.test",
    "https://10.2.3.4",
    "https://internal:8443",
    "http://[fd00::1]",
    "http://192.168.1.8",
  ])
    assert.equal(route(new URL(url), env).source, "NO_PROXY");
  assert.equal(
    route(new URL("https://notcorp.test"), env).source,
    "HTTPS_PROXY",
  );
  assert.equal(route(new URL("http://internal"), env).source, "HTTP_PROXY");
  assert.equal(route(new URL("http://[::1]"), env).source, "loopback");
  assert.equal(
    route(new URL("https://pm.test"), { ...env, ZT_PROXY: "direct" }).proxy,
    undefined,
  );
  assert.equal(
    browserRoute("https://pm.corp.test", env).args[0],
    "--no-proxy-server",
  );
  assert.equal(
    browserRoute("https://pm.test", env).proxy.server,
    "https://q.test",
  );
  assert.throws(
    () =>
      route(new URL("http://pm.test"), {
        ZT_PROXY: "socks://private:secret@p.test",
      }),
    (e) => !e.message.includes("secret") && e.message.includes("PROXY_CONFIG"),
  );
  assert.throws(() => timeoutMs({ ZT_TIMEOUT_MS: "-1" }));
  assert.equal(networkScope("172.31.0.1"), "private");
  assert.equal(networkScope("172.32.0.1"), "other");
});
test("anonymous diagnostics distinguish API, gateway, redirect and HTML without sending session", async (t) => {
  let requests = 0;
  const address = await listen(
    t,
    createServer((req, res) => {
      requests++;
      assert(!req.headers.token && !req.headers.cookie);
      const mode = req.url.split("/")[1];
      if (mode === "redirect") res.writeHead(302, { location: "/other" });
      else if (mode === "web")
        res.writeHead(200, { "content-type": "text/html" });
      else res.writeHead(+mode, { "content-type": "application/json" });
      res.end("{}");
    }),
  );
  for (const [path, code] of [
    ["401", null],
    ["200", null],
    ["redirect", "API_REDIRECT"],
    ["web", "API_HTML"],
    ["404", "API_NOT_FOUND"],
    ["502", "GATEWAY_OR_SERVER"],
  ]) {
    const checks = [];
    assert.equal(
      await connectivity("http://" + address + "/" + path, checks, {}),
      !code,
    );
    if (code) assert.equal(checks.at(-1).code, code);
  }
  assert.equal(requests, 6);
});
test("proxy performs remote DNS and authentication, diagnostic output contains no credentials", async (t) => {
  const address = await listen(
    t,
    createServer((req, res) => {
      assert.equal(req.url, "http://private.invalid/pm/api.php/v1/user");
      assert.equal(
        req.headers["proxy-authorization"],
        "Basic " + Buffer.from("demo:private-value").toString("base64"),
      );
      res.writeHead(401, { "content-type": "application/json" });
      res.end("{}");
    }),
  );
  const checks = [];
  const ok = await connectivity("http://private.invalid/pm", checks, {
    HTTP_PROXY: "http://demo:private-value@" + address,
  });
  assert(ok, JSON.stringify(checks));
  assert(!JSON.stringify(checks).includes("private-value"));
  assert.equal(checks.find((x) => x.name === "vpn").value.targetDns, "proxy");
});
test("rejected proxy and timeout give actionable codes", async (t) => {
  const address = await listen(
    t,
    createServer((req, res) => {
      res.writeHead(407);
      res.end();
    }),
  );
  const checks = [];
  assert(
    !(await connectivity("http://internal.invalid", checks, {
      ZT_PROXY: "http://" + address,
      ZT_TIMEOUT_MS: "2000",
    })),
  );
  assert.equal(checks.at(-1).code, "PROXY_AUTH");
  const slow = await listen(
    t,
    createServer(() => {}),
  );
  const slowChecks = [];
  assert(
    !(await connectivity("http://" + slow, slowChecks, {
      ZT_TIMEOUT_MS: "1000",
    })),
  );
  assert.equal(slowChecks.at(-1).code, "TIMEOUT");
});
test("classify network and TLS errors without disclosing low-level messages", () => {
  for (const [code, want] of Object.entries({
    ENOTFOUND: "DNS_FAILED",
    ECONNREFUSED: "PORT_REFUSED",
    ENETUNREACH: "ROUTE_UNREACHABLE",
    CERT_HAS_EXPIRED: "TLS_DATE",
    ERR_TLS_CERT_ALTNAME_INVALID: "TLS_HOSTNAME",
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: "TLS_TRUST",
  })) {
    const result = issue({ cause: { code, message: "private-value" } });
    assert.equal(result.code, want);
    assert(!result.fix.includes("private-value"));
  }
});
test("TLS trust, corporate CA and HTTPS tunnel to a local fixture", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zt-tls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = process.env.ZT_TEST_TLS_DIR;
  const key = join(fixture || dir, "test.key"),
    cert = join(fixture || dir, "test.crt");
  if (!fixture) {
    try {
      execFileSync("openssl", ["version"], { stdio: "ignore" });
    } catch {
      return t.skip("OpenSSL not installed");
    }
    execFileSync(
      "openssl",
      [
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-x509",
        "-days",
        "1",
        "-subj",
        "/CN=pm.invalid",
        "-addext",
        "subjectAltName=DNS:pm.invalid,IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "pipe" },
    );
  }
  const target = await listen(
    t,
    httpsServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (req, res) => {
        res.writeHead(401, { "content-type": "application/json" });
        res.end("{}");
      },
    ),
  );
  const checks = [];
  assert(!(await connectivity("https://" + target, checks, {})));
  assert.equal(checks.at(-1).code, "TLS_TRUST");
  const proxy = createServer();
  proxy.on("connect", (req, client, head) => {
    assert.equal(req.url, "pm.invalid:443");
    const upstream = connect(+target.split(":")[1], "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  const gateway = await listen(t, proxy);
  for (const [base, proxyURL] of [
    ["https://" + target, "direct"],
    ["https://pm.invalid", "http://" + gateway],
  ]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["dist/index.js", "doctor", "--url", base],
      {
        env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, ZT_PROXY: proxyURL },
      },
    );
    assert(JSON.parse(stdout).ok);
  }
});

import { macSettings, windowsSettings } from "../dist/system-proxy.js";
test("desktop proxy parsing handles Windows per-protocol settings and macOS exceptions", () => {
  const win = windowsSettings(
    " ProxyEnable    REG_DWORD    0x1\r\n ProxyServer    REG_SZ    http=proxy.test:3128;https=proxy.test:3129\r\n ProxyOverride    REG_SZ    *.corp;<local>\r\n",
  );
  assert.equal(win.http, "http://proxy.test:3128");
  assert.equal(win.https, "http://proxy.test:3129");
  assert.equal(win.exclude, "*.corp;<local>");
  const mac = macSettings(
    "ExceptionsList : <array> {\n  0 : *.corp.test\n  1 : 10.0.0.0/8\n}\nHTTPEnable : 1\nHTTPProxy : proxy.test\nHTTPPort : 8888\nProxyAutoConfigEnable : 1",
  );
  assert.equal(mac.http, "http://proxy.test:8888");
  assert.equal(mac.exclude, "*.corp.test,10.0.0.0/8");
  assert(mac.pac);
});
test("network-only Agent diagnosis works before binding, does not read account or leak proxy secrets", async (t) => {
  const addr = await listen(
    t,
    createServer((req, res) => {
      assert(!req.headers.token && !req.headers.cookie);
      res.writeHead(401);
      res.end();
    }),
  );
  const args = [
    "skills/zentao-min-dev/zt.mjs",
    process.cwd(),
    "doctor",
    "--url",
    "http://" + addr,
  ];
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    env: {
      ...process.env,
      ZT_PROXY: "http://test:never-print@proxy.invalid",
      ZENTAO_TOKEN: "never-print",
    },
  });
  assert(!stdout.includes("never-print"));
  const x = JSON.parse(stdout);
  assert(x.ok && x.data.ok);
  assert(
    !x.data.checks.some((c) => c.name === "workspace" || c.name === "session"),
  );
});

test("Skill installation links both roles, preserves another install and works with spaces", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zt 测试 "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = {
    env: { ...process.env, CODEX_HOME: dir, ZT_HOME: dir },
    encoding: "utf8",
    stdio: "pipe",
  };
  const install = () =>
    execFileSync(process.execPath, ["scripts/install-skills.mjs"], options);
  install();
  install();
  for (const role of ["qa", "dev"]) {
    const data = execFileSync(
      process.execPath,
      [join(dir, "skills", "zentao-min-" + role, "zt.mjs"), dir, "config"],
      options,
    );
    assert.equal(JSON.parse(data).data.bound, false);
  }
  const { mkdirSync } = await import("node:fs");
  options.env.CODEX_HOME = join(dir, "other");
  mkdirSync(join(options.env.CODEX_HOME, "skills", "zentao-min-dev"), {
    recursive: true,
  });
  assert.throws(install);
});
