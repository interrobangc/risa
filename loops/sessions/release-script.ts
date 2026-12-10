// A session script in another release's loops folder, which may hold it under
// sessions/ or flat.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** NAME's path in LOOPSDIR: sessions/NAME when that release has it, else the flat one. */
export function releaseScript(loopsDir: string, name: string): string {
  const nested = join(loopsDir, "sessions", name);
  return existsSync(nested) ? nested : join(loopsDir, name);
}
