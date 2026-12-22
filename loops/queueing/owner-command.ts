// The commands a kind's owner names in its declaration (RISA-4798): queueing runs them and passes on
// their words and exit, and never knows what they read.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { Kind, OwnerCommand } from "./kinds.ts";
import type { Lease } from "./leases.ts";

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

/**
 * Where the kind's results end now, by its owner's MARK command. A failed one is never read as 0:
 * an older run's result would pass for this one's (RISA-2000).
 */
export function markNow(kinds: string, mark: OwnerCommand): number {
  const { out, code } = askOwner(kinds, mark, []);
  if (code !== 0 || !/^\d+$/.test(out))
    throw new Error(`${mark.join(" ")} gave no mark (exit ${code}): "${out}"`);
  return Number(out);
}

/** What the owner of KINDS' KIND says the usual seconds of each of LEASES are, by its label; null for one it doesn't know, and for all when its command broke, which SAY is told: a wait goes on without its estimate. */
export function usualSecs(
  kinds: string,
  kind: Kind,
  leases: Lease[],
  say: (line: string) => void,
): (number | null)[] {
  if (!kind.usual) return leases.map(() => null);
  // "--": a label is the taker's own words, and never an option.
  let lines: string[] = [];
  try {
    const { out, code } = askOwner(kinds, kind.usual, ["--", ...leases.map((l) => l.label)]);
    if (code === 0) lines = out.split("\n");
  } catch (e) {
    say(`lease: the usual times aren't known: ${(e as Error).message}`);
  }
  return leases.map((_, i) => (/^\d+$/.test(lines[i] ?? "") ? Number(lines[i]) : null));
}
