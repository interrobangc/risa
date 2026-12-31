// session-end.ts: what end-session.sh reads before it ends a session, in one Node start
// (RISA-4651): the record, the caller's ancestor claude, whether it ends itself, whether it is
// headless, and the self-end mark were five to eight starts, one after another. commands/end-front.ts
// runs it, handing in the waiting ids of a topic's row and whether the topic is at rest.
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
//   end_marked    the id of this end's mark on the session ending itself: an end that fails takes that mark back
//                 (sessions.ts not-ended). Printed after the others, once the mark stands
// --turn-over: that end, come: NAME is marked as ended by itself when its record is still that process's; else
// end_found is empty.
// A session that ends itself is marked here (selfEnded, selfEndItems: end-session.sh's header);
// --twins ends others, so it marks nothing. A mark that fails is one warning, never a failure.
// A topic's managed session gets one mark more (RISA-5225): the look says once, on stderr, whether its topic
// is at rest, and if so the record carries what it waits for (idle-end.ts, `self`), which frees the lane.
// Both are one write, after the look, which may take two minutes: a caller cut off meanwhile leaves no mark of an
// end that never came (RISA-5630).
//
// These are only the first reads. What guards a signal or a stop is read again by the script
// right before it: sessions.ts target (the pid is the session's claude), sessions.ts live.
import { randomUUID } from "node:crypto";
import { toolCmd } from "../config/config.ts";
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { endWaits } from "./chat-close.ts";
import { processIdOf } from "./chat-run.ts";
import { callerRecord } from "./record-target.ts";
import { defaultDir, isHeadless, markEnd, readRecord } from "./record.ts";
import { liveRecord } from "./liveness.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { idleBack } from "./idle-end.ts";
import type { IdleEnd } from "./idle-end.ts";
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
  /** The id of its mark as ending itself (record.ts markEnd). */
  marked?: string;
};
/** Marks the session as ending itself: the mark's id, or null when nothing was marked. */
type Mark = () => string | null;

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

/** The session that ends itself: its topic, its record's name, and when it started. */
export type EndingSession = { topic: string; session: string; started?: string };
/** A topic at rest, with what it waits for by name (none: nothing is in hand); or why it isn't. */
export type EndRest = Pick<IdleEnd, "questions" | "waits" | "after" | "slices"> | { why: string };

/** What an end is handed of the other areas. */
export type EndGiven = {
  /** The ids waiting on TOPIC's row in MAIN now, or null when they can't be read. */
  waitingIds: (main: string, topic: string) => string[] | null;
  /** What is said of the session NAME, which comes back however it ends (an open lead); else null. */
  comesBack: (name: string) => string | null;
  /** Whether the topic of ENDING is at rest in MAIN; null: never judged here (a standing topic). */
  rest: (main: string, ending: EndingSession) => EndRest | null;
};

/** The script this answers. */
const CALLER = process.ppid;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Whether this command runs in the session RECORD names NAME, by what its launch put in its environment: a program
 * whose process no walk up the tree can tell (Codex's driver) is known by nothing else. The hooks' rule (sessionPidFor).
 */
const launchedAs = (name: string, record: SessionRecord | null): boolean =>
  process.env.RISA_SESSION_NAME === name &&
  sessionPidFor(process.env, record, { session_id: process.env.RISA_SESSION_ID ?? "" }) !== null;

/** Whether RECORD is one its topic's rest may be written on: the dispatcher's own, and not ending some other way. */
const mayRest = (record: SessionRecord | null): record is SessionRecord =>
  record?.managed === true && !record.bye && !record.removing && !record.rotating && !record.lander;

/**
 * Marks NAME's RECORD as ended by itself (RISA-3188), its topic's waiting ids with it; and, for the calling session's
 * own (CALLER gives no reason why it isn't), that its topic is at rest (RISA-5225), which the dispatcher then takes as an idle end. Never fails the
 * end: what goes wrong is said, and leaves no mark of a rest. The mark's id, null for one that couldn't be written;
 * "taken" when NAME is another process's by then, or the script this answers is gone: the record is left as it is.
 */
function markSelf(
  main: string,
  name: string,
  ending: SessionRecord,
  given: EndGiven,
  caller: () => string | null,
): { id: string | null } | "taken" {
  const dir = defaultDir();
  // Before the first read, so what comes while it looks counts as new; to the second, as a go is written.
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const topic = topicOfName(name, "prd");
  // Its topic's waiting ids now, as a JSON array (RISA-3324); an unreadable backlog costs the ids alone.
  const ids = topic ? quiet(() => given.waitingIds(main, topic)) : null;
  const idleEnd = topic ? restOf(main, topic, name, { at, ids }, given, caller) : undefined;
  // Cut off during the look, nothing is left to end the session.
  if (process.ppid !== CALLER) return "taken";
  // An id of its own: two ends may mark in one second.
  const id = randomUUID();
  let rests: boolean;
  try {
    const marked = markEnd(dir, name, { id, at, pid: ending.pid, ids, rest: idleEnd });
    if (!marked) return "taken";
    ({ rests } = marked);
  } catch (e) {
    console.error(`warning: couldn't mark ${name}'s record as ended by itself (${messageOf(e)})`);
    return { id: null };
  }
  if (idleEnd && rests)
    console.error(
      `${topic} is at rest, its lane free: a fresh session goes on with it once ${idleBack(idleEnd)}.`,
    );
  return { id };
}

/** markSelf's second mark: what TOPIC, at rest, waits for, looked at once; undefined, said, when it isn't at rest. */
function restOf(
  main: string,
  topic: string,
  name: string,
  { at, ids }: { at: string; ids: string[] | null },
  given: EndGiven,
  caller: () => string | null,
): IdleEnd | undefined {
  const dir = defaultDir();
  const not = (why: string): undefined =>
    void console.error(`${topic} isn't at rest: ${why}. A fresh session is opened for it.`);
  /** The record as it is now; null, said, where it can't be read. */
  const recordNow = () => {
    try {
      const now = readRecord(dir, name);
      if (!now) not("its session's record can't be read");
      return now;
    } catch (e) {
      not(`its session's record can't be read (${messageOf(e)})`);
      return null;
    }
  };
  const record = recordNow();
  if (!mayRest(record)) return undefined;
  try {
    const other = caller();
    if (other) return not(`the end isn't its own session's (${other})`);
  } catch (e) {
    return not(`whose end this is can't be read (${messageOf(e)})`);
  }
  if (!ids) return not("its row in the backlog can't be read");
  let rest: EndRest | null;
  try {
    rest = given.rest(main, { topic, session: name, started: record.started });
  } catch (e) {
    return not(`it can't be judged (${messageOf(e)})`);
  }
  if (!rest) {
    // Not judged here: the dispatcher parks one it has no reason to reopen, its lane free (RISA-5658, RISA-6014).
    console.error(
      `${topic} is a standing topic: a fresh session is opened once it has work it can start, and until then its lane is free, while its worktree stays and keeps its hot files. A plain \`${toolCmd.prd} rotate ${topic}\` in place of this end closes it, \`${toolCmd.prd} rm ${topic}\` after it.`,
    );
    return undefined;
  }
  if ("why" in rest) return not(rest.why);
  // As it is now: a removal or a rotation may have begun during the look.
  return mayRest(recordNow()) ? { at, items: ids, self: true, ...rest } : undefined;
}

/** markSelf's id, for a mark made after the answer: a session taken meanwhile has none. */
const markOf = (marked: ReturnType<typeof markSelf>) => (marked === "taken" ? null : marked.id);

/** The record of a session named to `end`; MARK when it is the caller's own. */
function named(main: string, name: string, twins: boolean, given: EndGiven): Facts & { mark?: Mark } {
  const record = quiet(() => readRecord(defaultDir(), name));
  if (!record) return { found: "", name, pid: null, headless: false };
  const facts = { found: "1", name, pid: null, headless: isHeadless(record) };
  if (twins) return facts;
  // A background session's claude too: this is only a mark, no signal.
  const own = () => {
    try {
      return oursAbove(process.pid, processTable(), { background: true });
    } catch (e) {
      console.error(
        `warning: ${name}'s end isn't marked as its own: whose it is can't be read (${messageOf(e)})`,
      );
      return null;
    }
  };
  return launchedAs(name, record) || (record.pid && own() === record.pid)
    ? { ...facts, mark: () => markOf(markSelf(main, name, record, given, () => null)) }
    : facts;
}

/** The calling shell's own session: SESSION's (its worktree's) when live, else its ancestor claude's; to be marked. */
function own(main: string, session: string, given: EndGiven): Facts & { mark?: Mark } {
  const dir = defaultDir();
  const record = session ? readRecord(dir, session) : null;
  const here = record && liveRecord(dir, session);
  if (here) {
    // Its worktree's, whoever's shell this is: at rest only by its own word.
    const other = () => {
      if (launchedAs(session, here)) return null;
      const caller = callerRecord(dir);
      if ("refuse" in caller) return caller.refuse;
      return caller.name === session ? null : `it is ${caller.name}'s`;
    };
    // By the pid the record has: the one it is live under may be another, where the daemon moved it.
    const mark = () => markOf(markSelf(main, session, record, given, other));
    return { found: "record", name: session, pid: null, headless: isHeadless(here), mark };
  }
  let pid: number | null = null;
  try {
    pid = oursAbove(process.pid, processTable());
  } catch (e) {
    console.error(messageOf(e));
  }
  // The ancestor may be a headless session whose record names its pid, or the daemon's
  // versioned claude, which the walk above never gives (it would be signalled).
  const caller = quiet(() => callerRecord(dir));
  const hit = caller && "name" in caller ? caller : null;
  return {
    found: pid ? "ancestor" : "",
    name: hit?.name ?? "",
    pid,
    headless: !!hit && isHeadless(hit.record),
    ...(hit ? { mark: () => markOf(markSelf(main, hit.name, hit.record, given, () => null)) } : {}),
  };
}

/**
 * --after-turn for the caller's own session, which NAME, where given, must be: the refusal of any other, or of a
 * shell under no recorded session (never the worktree's in its place); or the end put off while its turn holds a phone
 * message; or that very session, marked, to end now.
 */
function afterTurn(main: string, name: string, given: EndGiven): Facts {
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
  const marked = markSelf(main, mine.name, mine.record, given, () => null);
  if (marked === "taken") return { ...none, refused: `${mine.name} is another process's now` };
  return { ...facts, marked: marked.id ?? "" };
}

/** --turn-over: NAME, whose turn is over, marked as ended by itself while its record is still that of WHOSE, a process. */
function turnOver(main: string, name: string, whose: string, given: EndGiven): Facts {
  const dir = defaultDir();
  const record = quiet(() => readRecord(dir, name));
  const none = { found: "", name, pid: null, headless: false };
  if (!record || processIdOf(record) !== whose) return none;
  const marked = markSelf(main, name, record, given, () => null);
  if (marked === "taken") return none;
  return { ...none, found: "1", headless: isHeadless(record), marked: marked.id ?? "" };
}

/** What ARGV asks for, or null: a bad call. */
function factsFor([cmd, main, ...rest]: string[], given: EndGiven): (Facts & { mark?: Mark }) | null {
  if (!main || (cmd !== "own" && cmd !== "named")) return null;
  const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : "";
  const [flag = "", value, ...more] = name ? rest.slice(1) : rest;
  if (more.length || (cmd === "named" && !name)) return null;
  const now = () => (cmd === "named" ? named(main, name, false, given) : own(main, name, given));
  if (cmd === "named" && flag === "--turn-over" && value) return turnOver(main, name, value, given);
  if (value !== undefined) return null;
  if (flag === "--after-turn") return afterTurn(main, cmd === "named" ? name : "", given);
  if (cmd === "named" && flag === "--twins") return named(main, name, true, given);
  return flag ? null : now();
}

/** The header's program on ARGV: prints the assignments; exits 2 on a bad call. */
export function endCommand(argv: string[], given: EndGiven) {
  const f = factsFor(argv, given);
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
  // An open lead comes back; its twins ended or its put-off end come, that was said or isn't so.
  const back = argv.some((a) => a === "--twins" || a === "--turn-over") ? null : given.comesBack(f.name);
  if (back) console.error(back);
  // After the answer: whatever becomes of the look, the script has what it ends.
  console.log(`end_marked=${quoted(f.marked ?? f.mark?.() ?? "")}`);
}
