// What rotation decides from a plan, and its program. Whether a hand-over closes the topic is
// close-choice.ts's. Pure, but for the program;
// rotate-into.sh and commands/rm.sh hand it the facts.
//
//   - contextHold({ planText, slices, record, hard }): the slices a mid-wave
//     rotation for context would cut off at work (a worktree whose _Status_ row
//     isn't handed off or finished; no row or no table: at work), or [] once the
//     session's size record is past the hard limit. Each one cut off comes back
//     as a --continue agent that reloads its base and reruns its check (B-877:
//     a 166k mid-wave rotation ended five slices waiting on their hand-off checks).
//     A slice in `slices` may be `{ slice, headless: true }`: one whose
//     slice-<topic>-<n> record is live and headless runs as its own session, so
//     the rotation never cuts it off and it is never held (RISA-912).
//   - heldSlices(planText): the slices whose _Status_ row reads `held`: handed off
//     and merged later on purpose (a plan may hold one for another slice's choice).
//     rotate.sh lets a plain rotate past such a worktree's unmerged commits and
//     names it as held; any other State with unmerged commits still refuses
//     (RISA-1711).
//   - handoffOutcome({ record, pid, refusal }): whether `rotate --self`'s
//     hand-off started (RISA-1082: a started rotate-into.sh may still
//     refuse). Started: the record is marked rotating (rotate-into.sh's first
//     step) or replaced (another pid: a fresh session already took it).
//     Refused: rotate-into.sh left its refusal (refusalFile: "<pid>\t<reason>",
//     for this pid). Else still waiting.
//
// CLI:
//   node rotate.ts  run-through <plan file>   exit 0 when _Status_ records the
//                                             run-through landing mode
//   node rotate.ts  brief-check <file>        exit 0 when the file can lead a new
//                                             prompt; else prints why (exit 1)
//   node rotate.ts  held <plan file>          prints the held slices' numbers, one
//                                             per line (none: nothing)
//   node rotate.ts  context-hold <plan file> <session name> <pid> <n>...
//                                             prints the slices at work and exits
//                                             1 when a context rotation waits
//   node rotate.ts  standing-close <topic> <main checkout>
//                                             stdin: the registry's `list --json`;
//                                             exit 0 and prints why when the
//                                             hand-over closes the topic; exit 1
//                                             to rotate; exit 2 when the facts
//                                             can't be read (rotate as now)
//   node rotate.ts  replan-close <topic>      stdin: the registry's `list --json`;
//                                             exit 0 when the hand-over closes
//                                             the topic for a replan; exit 3 not;
//                                             any other code: the check failed
//   node rotate.ts  closes <topic> <main> <trunk> <prd branch>
//                                             stdin: the registry's `list --json`;
//                                             replan-close, its waits, then
//                                             standing-close in one start: exit 4
//                                             to replan now; else standing-close's
//                                             codes, its why on a `why` line, and a
//                                             replan that waits on a `waits` line
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { contextDirOf, limitsFor, sizeRecord } from "./context-size.ts";
import { briefProblem } from "./rotate-facts.ts";
import { claimedItems, handOverGo, replanClose, standingClose } from "./close-choice.ts";
import { defaultDir } from "./record.ts";
import { runsThrough, statusRows } from "../planning/door.ts";
import { goText, spendGo } from "../dispatch/wave-min.ts";
import type { SessionRecord } from "./record.ts";

/** A State whose agent is done with it: handed off, or finished. */
const DONE_WITH = /^(handed off|held|merged|landed|done|dropped|moved|split out|cut|skipped)\b/i;

/**
 * The slices a mid-wave rotation for context would cut off at work, or [] past the hard limit.
 * @param input
 *   `slices`: the topic's slice worktrees' numbers, or `{ slice, headless }` (a headless one is never held);
 *   `record`: the session's size record (context-size.ts), when live
 */
export function contextHold({
  planText,
  slices,
  record = null,
  hard = limitsFor("prd").hard ?? 225_000,
}: {
  planText: string;
  slices: (string | { slice: string; headless?: boolean })[];
  record?: { size?: number; hardOverAt?: string } | null;
  hard?: number;
}): string[] {
  if (record && (record.hardOverAt || (typeof record.size === "number" && record.size > hard))) return [];
  const states = new Map((statusRows(planText) ?? []).map((r) => [String(r.n), r.state]));
  return slices
    .filter((s) => typeof s === "string" || !s.headless)
    .map((s) => (typeof s === "string" ? s : s.slice))
    .filter((n) => !DONE_WITH.test(states.get(n) ?? ""));
}

/** The slices whose _Status_ row reads `held` (RISA-1711). */
export const heldSlices = (planText: string) =>
  (statusRows(planText) ?? []).filter((r) => /^held\b/i.test(r.state)).map((r) => String(r.n));

/**
 * standing-close's CLI on the registry's ROWS: exit code 0 (close, WHY says why), 1 (rotate) or 2
 * (the facts can't be read, WHY says what), a go spent as handOverGo says.
 */
async function standingCloseRun(
  rows: unknown,
  topic: string,
  main: string,
): Promise<{ code: number; why?: string }> {
  try {
    // A rotation of any other topic stays as cheap as before: no dispatcher facts.
    const row = (rows as { topic: string; flags?: string[] }[]).find((r) => r.topic === topic);
    if (!row?.flags?.includes("standing")) return { code: 1 };
    // The dispatcher's own facts. dispatch.mjs imports this module, so it loads once this one has
    // (a top-level await here would wait on itself).
    const claimed = claimedItems(main, topic);
    if (claimed.length) return { code: 1 };
    const { gather, pathsOf } = await import("../dispatch.mjs");
    const p = pathsOf(main);
    const { facts } = gather(p);
    const { readState } = await import("../dispatch/state.ts");
    const why = standingClose(facts, topic, { claimed, paused: readState(p.state).paused });
    // A rotation below the wave minimum, or on the urgent topic's one item, is its go's
    // one wave: spent, and logged with who and why.
    const spend = handOverGo(facts, topic, why);
    if (spend && spendGo(p.waveGo, topic))
      appendFileSync(
        p.log,
        `${new Date().toISOString().replace(/\.\d+Z$/, "Z")} ${topic}: ${spend.what} on ${goText(spend.go)}; the go is spent\n`,
      );
    return why ? { code: 0, why } : { code: 1 };
  } catch (e) {
    return { code: 2, why: String((e as Error)?.message ?? e).split("\n")[0] };
  }
}

/** Why TOPIC's replan close waits (rotate.sh's checks: the main checkout on TRUNK, BRANCH merging cleanly), or "". */
function replanWaits(main: string, trunk: string, branch: string) {
  const g = (...a: string[]) =>
    spawnSync("git", ["-C", main, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const head = g("symbolic-ref", "--quiet", "--short", "HEAD");
  const on = head.status === 0 ? head.stdout.trim() : "";
  if (on !== trunk) return `the main checkout is on ${on || "a detached HEAD"}, not ${trunk}`;
  if (g("merge-tree", "--write-tree", trunk, branch).status !== 0)
    return `${branch} doesn't merge cleanly into ${trunk}`;
  return "";
}

if (isMain(import.meta.url)) {
  const [cmd, arg, ...more] = process.argv.slice(2);
  const read = (f: string) => {
    try {
      return readFileSync(f, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`rotate: ${f} didn't read: ${e instanceof Error ? e.message : String(e)}`);
      return "";
    }
  };
  switch (cmd) {
    case "run-through":
      process.exit(runsThrough(read(arg ?? "")) ? 0 : 1);
      break;
    case "held":
      for (const n of heldSlices(read(arg ?? ""))) console.log(n);
      break;
    case "brief-check": {
      const why = briefProblem(arg ?? "");
      if (why) {
        console.log(why);
        process.exit(1);
      }
      break;
    }
    case "context-hold": {
      const [name, pid, ...slices] = more;
      let record = null;
      try {
        record = sizeRecord(contextDirOf(defaultDir()), name ?? "", Number(pid));
      } catch {
        // fallback: no record, so its size is unknown
      }
      const held = contextHold({ planText: read(arg ?? ""), slices, record });
      if (held.length) {
        console.log(held.join(" "));
        process.exit(1);
      }
      break;
    }
    case "standing-close": {
      let rows;
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.log(`the registry didn't read: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        process.exit(2);
      }
      standingCloseRun(rows, arg ?? "", more[0] ?? "").then(({ code, why }) => {
        if (why) console.log(why);
        process.exit(code);
      });
      break;
    }
    case "closes": {
      const [main = "", trunk = "", branch = ""] = more;
      let rows;
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.log(`why\tthe registry didn't read: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        process.exit(2);
      }
      if (Array.isArray(rows) && replanClose(rows, arg ?? "")) {
        const waits = replanWaits(main, trunk, branch);
        if (!waits) process.exit(4);
        console.log(`waits\t${waits}`);
      }
      standingCloseRun(rows, arg ?? "", main).then(({ code, why }) => {
        if (why) console.log(`why\t${why.replace(/[\t\n]/g, " ")}`);
        process.exit(code);
      });
      break;
    }
    case "replan-close": {
      let rows = [];
      try {
        rows = JSON.parse(readFileSync(0, "utf8"));
      } catch (e) {
        console.error(
          `rotate: the registry didn't read, so no close: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      // 3, not 1, for "not": a crash exits 1, and new.sh refuses on it (RISA-3565).
      process.exit(Array.isArray(rows) && replanClose(rows, arg ?? "") ? 0 : 3);
      break;
    }
    default:
      console.error(
        "usage: rotate.ts run-through <plan> | held <plan> | brief-check <file> | context-hold <plan> <name> <pid> <n>... | standing-close <topic> <main> | replan-close <topic> | closes <topic> <main> <trunk> <branch>",
      );
      process.exit(2);
  }
}
