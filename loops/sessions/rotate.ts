// Whether a rotation for context waits for the slices at work, and rotate.sh's program for it and for a
// brief's check. Whether a hand-over closes the topic is the dispatcher's rule (commands/close-verdict.ts).
//
//   - contextHold({ rows, slices, record, hard }): the slices a mid-wave
//     rotation for context would cut off at work (a worktree whose _Status_ row
//     isn't handed off or finished; no row or no table: at work), or [] once the
//     session's size record is past the hard limit. Each one cut off comes back
//     as a --continue agent that reloads its base and reruns its check (B-877:
//     a 166k mid-wave rotation ended five slices waiting on their hand-off checks).
//     A slice in `slices` may be `{ slice, headless: true }`: one whose
//     slice-<topic>-<n> record is live and headless runs as its own session, so
//     the rotation never cuts it off and it is never held (RISA-912).
//
// CLI:
//   node rotate.ts  brief-check <file>        exit 0 when the file can lead a new
//                                             prompt; else prints why (exit 1)
//   node rotate.ts  context-hold <session name> <pid> <n>...
//                                             stdin: the plan's rows, JSON; prints
//                                             the slices at work and exits 1 when
//                                             a context rotation waits
import { isMain } from "../shared/is-main.mjs";
import { contextDirOf, limitsFor, sizeRecord } from "./context-size.ts";
import { defaultDir } from "./record.ts";
import { briefProblem, rowsOnStdin } from "./rotate-facts.ts";
import type { PlanRow } from "./rotate-facts.ts";

/** A State whose agent is done with it: handed off, or finished. */
const DONE_WITH = /^(handed off|held|merged|landed|done|dropped|moved|split out|cut|skipped)\b/i;

/**
 * The slices a mid-wave rotation for context would cut off at work, or [] past the hard limit.
 * @param input
 *   `rows`: the plan's _Status_ rows, [] with no table;
 *   `slices`: the topic's slice worktrees' numbers, or `{ slice, headless }` (a headless one is never held);
 *   `record`: the session's size record (context-size.ts), when live
 */
export function contextHold({
  rows,
  slices,
  record = null,
  hard = limitsFor("prd").hard ?? 225_000,
}: {
  rows: PlanRow[];
  slices: (string | { slice: string; headless?: boolean })[];
  record?: { size?: number; hardOverAt?: string } | null;
  hard?: number;
}): string[] {
  if (record && (record.hardOverAt || (typeof record.size === "number" && record.size > hard))) return [];
  const states = new Map(rows.map((r) => [String(r.n), r.state]));
  return slices
    .filter((s) => typeof s === "string" || !s.headless)
    .map((s) => (typeof s === "string" ? s : s.slice))
    .filter((n) => !DONE_WITH.test(states.get(n) ?? ""));
}

if (isMain(import.meta.url)) {
  const [cmd, arg = "", pid, ...slices] = process.argv.slice(2);
  if (cmd === "brief-check") {
    const why = briefProblem(arg);
    if (why) {
      console.log(why);
      process.exit(1);
    }
  } else if (cmd === "context-hold") {
    let record = null;
    try {
      record = sizeRecord(contextDirOf(defaultDir()), arg, Number(pid));
    } catch {
      // fallback: no record, so its size is unknown
    }
    const held = contextHold({ rows: rowsOnStdin(), slices, record });
    if (held.length) {
      console.log(held.join(" "));
      process.exit(1);
    }
  } else {
    console.error("usage: rotate.ts brief-check <file> | context-hold <name> <pid> <n>...");
    process.exit(2);
  }
}
