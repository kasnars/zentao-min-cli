// Use the CLI bundled with this skill, without depending on PATH or shell state.
try {
  const { runSkill } = await import("../../dist/index.js");
  await runSkill("dev", process.argv.slice(2));
} catch {
  console.log(
    JSON.stringify({
      ok: false,
      code: "CLI_UNAVAILABLE",
      hint: "请检查 Skill 链接并在 CLI 仓库执行 npm run build",
    }),
  );
  process.exitCode = 1;
}
