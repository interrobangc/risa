// session-end.ts: what end-session.sh reads before it ends a session, in one Node start
// (RISA-4651): the record, the caller's ancestor claude, whether it ends itself, whether it is
// headless, and the self-end mark were five to eight starts, one after another. commands/end-front.ts
// runs it, handing in the waiting ids of a topic's row.
//
//   named <main> <name> [--twins | --after-turn | --turn-over <launch>]
//   own <main> [<worktree's session>] [--after-turn]
//
// Prints shell assignments for the script's eval:
//   end_found     1 when `named`'s record is there; `own`: how the calling session was found,
//                 `record` (the worktree's session is live), `ancestor` (the caller's claude), else empty
//   end_name      the session with a record: NAME, the worktree's, or the caller's own; else empty
//   end_pid       the ancestor claude's pid, for an `ancestor` with no record
//   end_headless  1 when end_name's record is a headless session's
//   end_later     --after-turn: 1 when the caller's turn holds a phone message: nothing is marked, and
//                 end_launch is the launch whose end that is
//   end_refused   --after-turn: why not, for a session that isn't the caller's own
// --turn-over: that end, come: NAME is marked as ended by itself when its record is still that launch's; else
// end_found is empty.
// A session that ends itself is marked here (selfEnded, selfEndItems: end-session.sh's header);
// --twins ends others, so it marks nothing. A mark that fails is one warning, never a failure.
//
// These are only the first reads. What guards a signal or a stop is read again by the script
// right before it: sessions.ts target (the pid is the session's claude), sessions.ts live.
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { endWaits, launchOf } from "./chat-run.ts";
import { callerRecord } from "./record-target.ts";
import { defaultDir, isHeadless, readRecord, writeRecord } from "./record.ts";
import { liveRecord } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { topicOfName } from "../roles/door.ts";

type Facts = {
  found: string;
  name: string;
  pid: number | null;
  headless: boolean;
  /** The launch whose end is put off. */
  later?: string;
  refused?: string;
};

/** FN's answer with its stderr lines dropped, or null when it throws: a read whose failure reads as none. */
function quiet<T>(fn: () => T): T | null {
  const say = console.error;
  console.error = () => {};
  try {
    return fn();
  } catch {
    // fallback: the script's old read of it sent its failure to /dev/null and went on with none
    return null;
  } finally {
    console.error = say;
  }
}

/** The ids waiting on TOPIC's row in MAIN now, or null when they can't be read. */
export type WaitingIds = (main: string, topic: string) => string[] | null;

/** Marks NAME's record as ended by itself (RISA-3188), its topic's waiting ids with it; never fails the end. */
function markSelf(main: string, dir: string, name: string, waitingIds: WaitingIds): void {
  const selfEnded = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const topic = topicOfName(name, "prd");
  // Its topic's waiting ids now, as a JSON array (RISA-3324); an unreadable backlog costs the ids alone.
  const ids = topic ? quiet(() => waitingIds(main, topic)) : null;
  // None read: the field goes, so an earlier end's ids never pass for this one's.
  if (
    !quiet(() => writeRecord(dir, name, { selfEnded, selfEndItems: ids ? JSON.stringify(ids) : undefined }))
  )
    console.error(`warning: couldn't mark ${name}'s record as ended by itself`);
}

/** The record of a session named to `end`, marked when it is the caller's own. */
function named(main: string, name: string, twins: boolean, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  if (!record) return { found: "", name, pid: null, headless: false };
  if (!twins) {
    const own = quiet(() => oursAbove(process.pid, processTable()));
    if (own && own === record.pid) markSelf(main, dir, name, waitingIds);
  }
  return { found: "1", name, pid: null, headless: isHeadless(record) };
}

/** The calling shell's own session: SESSION's (its worktree's) when live, else its ancestor claude's; marked. */
function own(main: string, session: string, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const here = session ? liveRecord(dir, session) : null;
  if (here) {
    markSelf(main, dir, session, waitingIds);
    return { found: "record", name: session, pid: null, headless: isHeadless(here) };
  }
  let pid: number | null = null;
  try {
    pid = oursAbove(process.pid, processTable());
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
  }
  // The ancestor may be a headless session whose record names its pid, or the daemon's
  // versioned claude, which the walk above never gives (it would be signalled).
  const caller = quiet(() => callerRecord(dir));
  const hit: { name: string; record: SessionRecord } | null = caller && "name" in caller ? caller : null;
  if (hit) markSelf(main, dir, hit.name, waitingIds);
  return {
    found: pid ? "ancestor" : "",
    name: hit?.name ?? "",
    pid,
    headless: !!hit && isHeadless(hit.record),
  };
}

/**
 * --after-turn for NAME, or for the caller's own session (SESSION: its worktree's): the refusal of another's, or
 * the end put off while its turn holds a phone message, or that very session, marked, to end now. Null when it is
 * none with a record.
 */
function afterTurn(main: string, name: string, session: string, waitingIds: WaitingIds): Facts | null {
  const dir = defaultDir();
  const caller = quiet(() => callerRecord(dir));
  const mine = caller && "name" in caller ? caller.name : session && liveRecord(dir, session) ? session : "";
  if (name && name !== mine)
    return { found: "", name, pid: null, headless: false, refused: `${name} isn't this shell's own session` };
  const record = mine ? readRecord(dir, mine) : null;
  if (!record) return null;
  const facts = { found: "record", name: mine, pid: null, headless: isHeadless(record) };
  if (endWaits(dir, mine)) return { ...facts, later: launchOf(record) };
  markSelf(main, dir, mine, waitingIds);
  return facts;
}

/** --turn-over: NAME, whose turn is over, marked as ended by itself when its record is still LAUNCH's. */
function turnOver(main: string, name: string, launch: string, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  if (!record || launchOf(record) !== launch) return { found: "", name, pid: null, headless: false };
  markSelf(main, dir, name, waitingIds);
  return { found: "1", name, pid: null, headless: isHeadless(record) };
}

/** What ARGV asks for, or null: a bad call. */
function factsFor([cmd, main, ...rest]: string[], waitingIds: WaitingIds): Facts | null {
  if (!main || (cmd !== "own" && cmd !== "named")) return null;
  const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : "";
  const [flag = "", value, ...more] = name ? rest.slice(1) : rest;
  if (more.length || (cmd === "named" && !name)) return null;
  const now = () => (cmd === "named" ? named(main, name, false, waitingIds) : own(main, name, waitingIds));
  if (cmd === "named" && flag === "--turn-over" && value) return turnOver(main, name, value, waitingIds);
  if (value !== undefined) return null;
  if (flag === "--after-turn")
    return afterTurn(main, cmd === "named" ? name : "", cmd === "own" ? name : "", waitingIds) ?? now();
  if (cmd === "named" && flag === "--twins") return named(main, name, true, waitingIds);
  return flag ? null : now();
}

/** The header's program on ARGV: prints the assignments; exits 2 on a bad call. */
export function endCommand(argv: string[], { waitingIds }: { waitingIds: WaitingIds }) {
  const f = factsFor(argv, waitingIds);
  if (!f) {
    console.error(
      "usage: end-front.ts named <main> <name> [--twins | --after-turn | --turn-over <launch>] | own <main> [<session>] [--after-turn]",
    );
    return process.exit(2);
  }
  const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  console.log(
    [
      `end_found=${quoted(f.found)}`,
      `end_name=${quoted(f.name)}`,
      `end_pid=${f.pid ?? ""}`,
      `end_headless=${f.headless ? "1" : ""}`,
      `end_later=${f.later ? "1" : ""}`,
      `end_launch=${quoted(f.later ?? "")}`,
      `end_refused=${quoted(f.refused ?? "")}`,
    ].join("\n"),
  );
}
