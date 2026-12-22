// The commands a kind's owner names in its declaration (RISA-4798): queueing runs them and passes on
// their words and exit, and never knows what they read.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { OwnerCommand } from "./kinds.ts";

const LIMIT_MS = 60_000;

/** Runs COMMAND, declared in the file KINDS, with ARGS added: what it printed and its exit. Throws when it couldn't run. */
export function askOwner(
  kinds: string,
  [module, ...own]: OwnerCommand,
  args: string[],
): { out: string; code: number } {
  const file = join(dirname(kinds), module);
  const r = spawnSync(process.execPath, [file, ...own, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: LIMIT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status === null)
    throw new Error(`${file} ${own.join(" ")} didn't run: ${r.error?.message ?? `ended by ${r.signal}`}`);
  return { out: r.stdout.trimEnd(), code: r.status };
}
