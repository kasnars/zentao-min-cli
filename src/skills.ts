import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  mkdir,
  realpath,
  symlink,
  access,
  lstat,
  unlink,
} from "node:fs/promises";

export async function manageSkills(
  operation: "install" | "uninstall",
  requested: string[],
) {
  const roles = requested.length ? requested : ["dev", "qa"];
  if (!roles.every((role) => ["dev", "qa"].includes(role)))
    throw Error("INVALID_ARGUMENT：可选角色为 dev 或 qa");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const dir = resolve(
    process.env.CODEX_HOME || join(homedir(), ".codex"),
    "skills",
  );
  await access(join(root, "dist", "index.js"));
  const plan: { source: string; target: string; exists: boolean }[] = [];
  // Validate every selected role before making changes. Never remove a real directory
  // (or a link to a different checkout) that may contain the user's own files.
  for (const role of new Set(roles)) {
    const name = "zentao-min-" + role;
    const target = join(dir, name);
    const source = await realpath(join(root, "skills", name));
    const existing = await lstat(target).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (
      existing &&
      (!existing.isSymbolicLink() ||
        (await realpath(target).catch(() => null)) !== source)
    )
      throw Error("SKILL_CONFLICT：已有其他安装，未覆盖 " + target);
    plan.push({ source, target, exists: !!existing });
  }
  if (operation === "install") await mkdir(dir, { recursive: true });
  for (const { source, target, exists } of plan) {
    if (operation === "install" && !exists)
      await symlink(
        source,
        target,
        process.platform === "win32" ? "junction" : "dir",
      );
    if (operation === "uninstall" && exists) await unlink(target);
    console.log((operation === "install" ? "已安装 " : "已卸载 ") + target);
  }
}
