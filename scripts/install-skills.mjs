// Backward-compatible source-install command; uses the same lifecycle as zt.
import { manageSkills } from "../dist/skills.js";
const args = process.argv.slice(2);
const uninstall = args[0] === "--uninstall";
await manageSkills(
  uninstall ? "uninstall" : "install",
  uninstall ? args.slice(1) : args,
);
