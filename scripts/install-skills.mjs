import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, realpath, symlink, access, lstat } from "node:fs/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = resolve(
  process.env.CODEX_HOME || join(homedir(), ".codex"),
  "skills",
);
const roles = process.argv.slice(2);
if (!roles.length) roles.push("dev", "qa");
if (!roles.every((role) => ["dev", "qa"].includes(role)))
  throw Error("可选角色为 dev 或 qa");
await access(join(root, "dist", "index.js"));
const plan = [];
for (const role of new Set(roles)) {
  const name = "zentao-min-" + role;
  const target = join(dir, name);
  const source = await realpath(join(root, "skills", name));
  const existing = await lstat(target).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (existing) {
    if ((await realpath(target).catch(() => null)) !== source)
      throw Error("已有其他安装，未覆盖 " + target);
    console.log("已安装 " + target);
  } else plan.push({ source, target });
}
await mkdir(dir, { recursive: true });
for (const { source, target } of plan) {
  await symlink(
    source,
    target,
    process.platform === "win32" ? "junction" : "dir",
  );
  console.log("已安装 " + target);
}
