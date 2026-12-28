import { realpathSync, statSync } from "node:fs";

// On Windows the same path may be returned as an 8.3 alias or a full
// filename (including when reached through a junction). Compare actual
// filesystem objects, not their spelling; do not treat missing paths as equal.
export function sameFile(a: string, b: string): boolean {
  try {
    if (realpathSync.native(a) === realpathSync.native(b)) return true;
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.ino !== 0n && y.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}
