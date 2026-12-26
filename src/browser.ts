import { availableBrowsers } from "./platform.js";
import { browserRoute, timeoutMs } from "./network.js";
import { Client, check, session } from "./client.js";
import { setTimeout as sleep } from "node:timers/promises";
export async function browserLogin(base: string) {
  const { chromium } = await import("playwright-core");
  const network = browserRoute(base);
  const timeout = timeoutMs();
  let browser;
  for (const executablePath of await availableBrowsers(
    chromium.executablePath(),
  )) {
    try {
      browser = await chromium.launch({
        ...network,
        headless: false,

        executablePath,
        chromiumSandbox: true,
      });
      break;
    } catch {
      /* try next installed browser */
    }
  }
  check(browser, "无法启动 Chrome 或 Edge，请安装浏览器或设置 ZT_BROWSER_PATH");
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const target = base + "/index.php";
    console.error(
      "请在新开的独立浏览器窗口完成禅道登录。验证成功后窗口自动关闭。",
    );
    try {
      await page.goto(target + "?m=user&f=login", {
        waitUntil: "commit",
        timeout,
      });
    } catch {
      throw Error("无法打开禅道，请检查内网连接、证书和站点地址");
    }
    const deadline = Date.now() + 300000;
    while (Date.now() < deadline) {
      await sleep(1000);
      check(
        browser.isConnected() && context.pages().length,
        "已取消浏览器登录",
      );
      if (!context.pages().some((p) => p.url().startsWith(base + "/")))
        continue;
      // Only inspect the dedicated login context and cookies matching the site.
      const sid = (await context.cookies(target)).find(
        (c) => c.name === "zentaosid",
      )?.value;
      if (!sid) continue;
      const token = session(sid);
      try {
        await new Client(base, token).me();
        return token;
      } catch (e) {
        if (e instanceof Error && /^[A-Z_]+：/.test(e.message)) throw e;
        /* guest session or SSO still in progress */
      }
    }
    throw Error(
      "登录超时，未能通过禅道 API 验证会话。请检查内网或改用 --mode password",
    );
  } finally {
    await browser.close();
  }
}
