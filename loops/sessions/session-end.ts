// session-end.ts: what end-session.sh reads before it ends a session, in one Node start
// (RISA-4651): the record, the caller's ancestor claude, whether it ends itself, whether it is
// headless, and the self-end mark were five to eight starts, one after another. commands/end-front.ts
// runs it, handing in the waiting ids of a topic's row.
//
//   named <main> <name> [--twins | --after-turn | --turn-over <process>]
//   own <main> [<worktree's session>] [--after-turn]
//
// Prints shell assignments for the script's eval:
//   end_found     1 when `named`'s record is there; `own`: how the calling session was found,
//                 `record` (the worktree's session is live), `ancestor` (the caller's claude), else empty
//   end_name      the session with a record: NAME, the worktree's, or the caller's own; else empty
//   end_pid       the ancestor claude's pid, for an `ancestor` with no record
//   end_headless  1 when end_name's record is a headless session's
//   end_later     --after-turn: 1 when the caller's turn holds a phone message: nothing is marked yet
//   end_process   --after-turn: the process whose end that is, now or later (chat-run.ts processIdOf)
//   end_refused   --after-turn: why not, for a session that isn't surely the caller's own
// --turn-over: that end, come: NAME is marked as ended by itself when its record is still that process's; else
// end_found is empty.
// A session that ends itself is marked here (selfEnded, selfEndItems: end-session.sh's header);
// --twins ends others, so it marks nothing. A mark that fails is one warning, never a failure.
//
// These are only the first reads. What guards a signal or a stop is read again by the script
// right before it: sessions.ts target (the pid is the session's claude), sessions.ts live.
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { endWaits, processIdOf } from "./chat-run.ts";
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
  /** --after-turn: the process whose end it is, and whether that is put off. */
  process?: string;
  later?: boolean;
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

/**
 * Marks NAME's RECORD as ended by itself (RISA-3188), its topic's waiting ids with it; never fails the end. False
 * when NAME is another process's by then, which is left as it is.
 */
function markSelf(
  main: string,
  dir: string,
  name: string,
  record: SessionRecord,
  waitingIds: WaitingIds,
): boolean {
  const selfEnded = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const topic = topicOfName(name, "prd");
  // Its topic's waiting ids now, as a JSON array (RISA-3324); an unreadable backlog costs the ids alone.
  const ids = topic ? quiet(() => waitingIds(main, topic)) : null;
  // None read: the field goes, so an earlier end's ids never pass for this one's.
  const fields = { selfEnded, selfEndItems: ids ? JSON.stringify(ids) : undefined };
  const wrote = quiet(() => ({ record: writeRecord(dir, name, fields, { ifPid: record.pid }) }));
  if (!wrote) console.error(`warning: couldn't mark ${name}'s record as ended by itself`);
  return !wrote || wrote.record !== null;
}

/** The record of a session named to `end`, marked when it is the caller's own. */
function named(main: string, name: string, twins: boolean, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  if (!record) return { found: "", name, pid: null, headless: false };
  if (!twins) {
    const own = quiet(() => oursAbove(process.pid, processTable()));
    if (own && own === record.pid) markSelf(main, dir, name, record, waitingIds);
  }
  return { found: "1", name, pid: null, headless: isHeadless(record) };
}

/** The calling shell's own session: SESSION's (its worktree's) when live, else its ancestor claude's; marked. */
function own(main: string, session: string, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const record = session ? readRecord(dir, session) : null;
  const here = record && liveRecord(dir, session);
  if (here) {
    // By the pid the record has: the one it is live under may be another, where the daemon moved it.
    markSelf(main, dir, session, record, waitingIds);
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
  if (hit) markSelf(main, dir, hit.name, hit.record, waitingIds);
  return {
    found: pid ? "ancestor" : "",
    name: hit?.name ?? "",
    pid,
    headless: !!hit && isHeadless(hit.record),
  };
}

/**
 * --after-turn for the caller's own session, which NAME, where given, must be: the refusal of any other, or of a
 * shell under no recorded session (never the worktree's in its place); or the end put off while its turn holds a phone
 * message; or that very session, marked, to end now.
 */
function afterTurn(main: string, name: string, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const caller = quiet(() => callerRecord(dir));
  const mine = caller && "name" in caller ? caller : null;
  const none = { found: "", name, pid: null, headless: false };
  if (name && name !== mine?.name) return { ...none, refused: `${name} isn't this shell's own session` };
  if (!mine) return { ...none, refused: "this shell has no session of its own with a record" };
  const facts = {
    found: "record",
    name: mine.name,
    pid: null,
    headless: isHeadless(mine.record),
    process: processIdOf(mine.record),
  };
  if (endWaits(dir, mine.name, facts.process)) return { ...facts, later: true };
  if (!markSelf(main, dir, mine.name, mine.record, waitingIds))
    return { ...none, refused: `${mine.name} is another process's now` };
  return facts;
}

/** --turn-over: NAME, whose turn is over, marked as ended by itself while its record is still that of WHOSE, a process. */
function turnOver(main: string, name: string, whose: string, waitingIds: WaitingIds): Facts {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  const same = record && processIdOf(record) === whose && markSelf(main, dir, name, record, waitingIds);
  return { found: same ? "1" : "", name, pid: null, headless: !!same && isHeadless(record) };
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
  if (flag === "--after-turn") return afterTurn(main, cmd === "named" ? name : "", waitingIds);
  if (cmd === "named" && flag === "--twins") return named(main, name, true, waitingIds);
  return flag ? null : now();
}

/** The header's program on ARGV: prints the assignments; exits 2 on a bad call. */
export function endCommand(argv: string[], { waitingIds }: { waitingIds: WaitingIds }) {
  const f = factsFor(argv, waitingIds);
  if (!f) {
    console.error(
      "usage: end-front.ts named <main> <name> [--twins | --after-turn | --turn-over <process>] | own <main> [<session>] [--after-turn]",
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
      `end_process=${quoted(f.process ?? "")}`,
      `end_refused=${quoted(f.refused ?? "")}`,
    ].join("\n"),
  );
}
