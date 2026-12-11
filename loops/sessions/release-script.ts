// A session script or a command in another release's loops folder, which may hold
// it under sessions/ (commands/) or flat; and the loops folder a session script sits in, either way.
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** NAME's path in LOOPSDIR: sessions/NAME when that release has it, else the flat one. */
export function releaseScript(loopsDir: string, name: string): string {
  const nested = join(loopsDir, "sessions", name);
  return existsSync(nested) ? nested : join(loopsDir, name);
}

/** NAME's path in LOOPSDIR: commands/NAME when that release has it, else the flat one. */
export function releaseCommand(loopsDir: string, name: string): string {
  const nested = join(loopsDir, "commands", name);
  return existsSync(nested) ? nested : join(loopsDir, name);
}

/** releaseAsk: ask's path in LOOPSDIR: asks/ask.ts when that release has it, else the flat ask.mjs. */
export function releaseAsk(loopsDir: string): string {
  const nested = join(loopsDir, "asks", "ask.ts");
  return existsSync(nested) ? nested : join(loopsDir, "ask.mjs");
}

/** The loops folder SCRIPT (a session script's path) sits in: sessions/'s parent, else its own folder. Pure. */
export function scriptLoops(script: string): string {
  const dir = dirname(script);
  return basename(dir) === "sessions" ? dirname(dir) : dir;
}
