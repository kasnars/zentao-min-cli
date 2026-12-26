import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { win32, posix } from "node:path";
import { homedir } from "node:os";
export function browserPaths(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  playwright: string,
) {
  if (env.ZT_BROWSER_PATH) return [env.ZT_BROWSER_PATH];
  const paths = platform === "win32" ? win32 : posix;
  const extras =
    platform === "win32"
      ? [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].flatMap(
          (p) =>
            p
              ? [
                  "Google/Chrome/Application/chrome.exe",
                  "Microsoft/Edge/Application/msedge.exe",
                ].map((s) => paths.join(p, s))
              : [],
        )
      : platform === "darwin"
        ? ["/Applications", paths.join(homedir(), "Applications")].flatMap(
            (p) => [
              paths.join(p, "Google Chrome.app/Contents/MacOS/Google Chrome"),
              paths.join(p, "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
            ],
          )
        : ["/opt/google/chrome/chrome", "/opt/microsoft/msedge/msedge"];
  const names =
    platform === "win32"
      ? ["chrome.exe", "msedge.exe"]
      : [
          "google-chrome",
          "google-chrome-stable",
          "microsoft-edge",
          "microsoft-edge-stable",
          "chromium",
          "chromium-browser",
        ];
  return [
    ...extras,
    playwright,
    ...(env.PATH || "")
      .split(paths.delimiter)
      .filter((p) => paths.isAbsolute(p))
      .flatMap((p) => names.map((n) => paths.join(p, n))),
  ];
}
export async function availableBrowsers(playwright: string) {
  const matches = [];
  for (const file of browserPaths(process.platform, process.env, playwright)) {
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) matches.push(file);
    } catch {
      /* unavailable */
    }
  }
  return matches;
}
