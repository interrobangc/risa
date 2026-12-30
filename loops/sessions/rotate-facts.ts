// What a rotation reads of its sessions: rotate-into.sh's facts before it ends one (rotateInto, which
// commands/rotate-front.ts prints with the reads of other areas, in one node start, RISA-3719), and, by
// this program, rotate.sh's and the waits. Light on imports on purpose.
//
// CLI:
//   node rotate-facts.ts ended-wait <name> <secs>
//       waits up to SECS for NAME's record to say ended (its wrapper's end); exit 0 either way.
//   node rotate-facts.ts after-end <name> <old pid> <secs>
//       once the old pid is gone: ended-wait's wait when SECS > 0, then the old pid's mail waits and
//       `asks --watch` stopped by that exact pid (messaging's stopOwned, RISA-4347), in this
//       one process (RISA-3719's budget, RISA-4573); exit 0 either way.
//   node rotate-facts.ts chat-close <name> [<process>]
//       closes NAME's session to phone chat and waits while its turn holds a message, to the limit
//       (chat-close.ts closeRun); a line when it waited or gave up; exit 0 whatever happened, but
//       3 when NAME's record is, or has become, another process's than PROCESS (chat-run.ts processIdOf), which is
//       never closed.
//   node rotate-facts.ts chat-reopen <name> [<process>]
//       NAME's session, closed so, goes on after all: it takes phone chat again (chat-close.ts reopenRun); never fails
//   node rotate-facts.ts rotation <topic> <name> <project> [<n>...]
//       sessions/rotate.sh's reads for one rotation of a topic (RISA-3710: each was its own start, ~2 s a
//       rotation), its plan's rows on stdin (JSON, commands/rotate-front.ts plan's): rotationFacts'
//       tab-separated `key\tvalue` lines, then shownFact's. Nothing loaded at the top loads the namer
//       (session-names.ts; context-size.ts, which rotate.ts imports, does), so a namer that fails as it
//       loads costs only the name (RISA-1131).
//   node rotate-facts.ts ending <name> <pid> [unrecorded]
//       before a close: NAME's record as JSON when it is a background session's, nothing when another's; exit 1,
//       saying why, when it is no longer that of the session at PID (endingOf, RISA-5723). unrecorded: PID was
//       found with no live record of NAME, so there must still be none.
//   node rotate-facts.ts handoff-wait <name> <pid> <secs>
//       rotate --self's wait for its hand-off (waitHandoff): exit 0 started, 1 refused (its reason
//       printed), 2 not seen in SECS. Here, not in rotate.ts, whose imports load the namer: a namer
//       that fails as it loads never fails a hand-off (RISA-1131).
import { readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import {
  defaultDir,
  isHeadless,
  readRecord,
  readRecordStrict,
  recordedAccount,
  sameProcess,
} from "./record.ts";
import { processIdOf } from "./chat-run.ts";
import { liveState, recordLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import type { Machine } from "../config/machine.ts";
import { Refusal, adapterFor, launchChoice, programOf } from "../providers/door.ts";
import { startChoice } from "./start-choice.ts";
import type { RowAsk, RowFacts, StartChoice } from "./start-choice.ts";
import { countsAs, describe, nameOf, readName } from "../roles/door.ts";

/** The most a brief may be: it travels as one argument, and a failed start would come after the old session ended. */
export const BRIEF_MAX_BYTES = 64 * 1024;

/** Why this brief file can't lead a prompt, or null when it can. */
export function briefProblem(file: string) {
  let text;
  try {
    text = readFileSync(file);
  } catch {
    return `can't read the brief ${file}`;
  }
  if (text.length > BRIEF_MAX_BYTES) return `the brief ${file} is over ${BRIEF_MAX_BYTES / 1024} KB`;
  if (!text.toString("utf8").trim()) return `the brief ${file} is empty`;
  return null;
}

/** Where start_words has the Remote Control name: the script knows it only once the old session ended. */
const REMOTE = "@remote@";

/** The record fields rotate-into.sh reads. */
export const FACT_FIELDS = [
  "auto",
  "kind",
  "role",
  "interactive",
  "managed",
  "headless",
  "pid",
  "ended",
  "dir",
  "model",
  "modelBy",
  "remote",
  "cli",
] as const;

/** A record field as the script's old field() printed it: absent is empty, anything else String(). */
const fieldText = (r: Record<string, unknown> | null, k: string) =>
  r === null || r[k] === undefined ? "" : String(r[k]);

/**
 * Whether the script asks for the live pid: a kind that must be live at OLD (anything but an
 * orchestrator, when the record is that kind), or a headless record whose pid isn't OLD (the
 * daemon may have moved it). The live read can ask the daemon, so it is skipped otherwise.
 */
export function needsLive(record: Record<string, unknown> | null, old: string, kind: string) {
  if (!record) return false;
  if (kind !== "prd" && fieldText(record, "kind") === kind) return true;
  return (
    kind !== "backlog" &&
    kind !== "inbox" &&
    fieldText(record, "headless") === "true" &&
    fieldText(record, "pid") !== old
  );
}

/** Where rotate-into.sh leaves why it refused NAME's hand-off, for `rotate --self` to read. */
export const refusalFile = (dir: string, name: string) => join(dir, `${name}.refused`);

/**
 * Whether the hand-off of the session at PID has started, been refused, or not shown yet.
 * @param facts
 *   `refusal`: refusalFile's text, when there is one
 */
export function handoffOutcome({
  record,
  pid,
  refusal = null,
}: {
  record: SessionRecord | null;
  pid: number;
  refusal?: string | null;
}): { state: "started" | "refused" | "waiting"; why?: string } {
  if (record?.rotating === true) return { state: "started", why: "marked rotating" };
  if (record?.pid && record.pid !== pid) return { state: "started", why: `replaced by pid ${record.pid}` };
  const m = /^(\d+)\t(.*)$/s.exec(refusal ?? "");
  if (m && Number(m[1]) === pid) return { state: "refused", why: m[2].trim() };
  return { state: "waiting" };
}

/** Polls the record and the refusal file every STEP ms for up to SECS: handoffOutcome's last answer. */
export async function waitHandoff(dir: string, name: string, pid: number, secs: number, step = 200) {
  const file = refusalFile(dir, name);
  const end = Date.now() + secs * 1000;
  for (;;) {
    let refusal = null;
    try {
      refusal = readFileSync(file, "utf8");
    } catch {
      // fallback: no refusal file is the usual case: none was left
    }
    const out = handoffOutcome({ record: readRecord(dir, name), pid, refusal });
    if (out.state === "refused") rmSync(file, { force: true });
    if (out.state !== "waiting" || Date.now() >= end) return out;
    await new Promise((r) => setTimeout(r, step));
  }
}

/** A value single-quoted for a shell's eval. */
const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Shell assignments for an eval, one a line. */
const assignments = (vars: [string, string][]) => vars.map(([k, v]) => `${k}=${quoted(v)}`).join("\n");

/** What other areas know of a session's topic, handed in by rotate-into.sh's front (commands/rotate-front.ts). */
export type IntoGiven = {
  /** Whether the plan of TOPIC, in its worktree under LOOPS, says run-through in its _Status_. */
  runsThrough: (loops: string, topic: string) => Promise<boolean>;
  /** What a planner's or an orchestrator's topic's row says of its model. */
  rowFacts: (ask: RowAsk) => Promise<RowFacts>;
  /** The machine config, asked for only when an entry of it can count. */
  machine: () => Machine | null;
};

/**
 * What rotate-into.sh evals for its ARGS (name, old pid, options) in MAIN, whose .loops folder is LOOPS, and
 * the records' folder it was read from. Shell assignments, one a line: kind, topic and slice_n (what the
 * session's name says); hands_off (how that kind hands off, roles/door.ts; empty: it doesn't, or no kind has
 * such a name, and nothing else is read); rec_found (1 when NAME has a record) and rec_<field> (FACT_FIELDS,
 * a field absent: empty); rec_process (the process it is of, chat-run.ts processIdOf); agent_cli and agent_label (the program the fresh session runs on,
 * when not the default one: its id and its name); model_by (who chose its model, for its record); start_why (why no program
 * runs the model it would go on with); live_pid (the live session's pid: read only when the
 * script asks for it, needsLive, else empty); plan_auto (1 when an orchestrator's plan's _Status_ says
 * run-through); brief_why (why --brief can't lead a prompt); start_words (an array: its program's words for
 * the model an orchestrator, a planner or a backlog session goes on with, none for that CLI's own default,
 * and for its Remote Control name, `@remote@` in the name's place, none for a program that takes none).
 */
export async function rotateInto(
  main: string,
  loops: string,
  args: readonly string[],
  given: IntoGiven,
): Promise<{ sessions: string; text: string }> {
  const [name = "", old = "", ...opts] = args;
  const dir = defaultDir();
  const { kind = "", topic, n } = readName(name) ?? {};
  const handsOff = kind ? describe(kind, { when: "rotate" }).handsOff : null;
  const named: [string, string][] = [
    ["kind", kind],
    ["topic", topic ?? ""],
    ["slice_n", String(n ?? "")],
    ["hands_off", handsOff ?? ""],
  ];
  if (!handsOff) return { sessions: dir, text: assignments(named) };
  let brief: string | undefined;
  let asked: string | undefined;
  // Every option but --no-brief takes a value.
  for (let i = 0; i < opts.length; i += opts[i] === "--no-brief" ? 1 : 2) {
    if (opts[i] === "--brief") brief = opts[i + 1];
    if (opts[i] === "--model") asked = opts[i + 1];
  }
  const record = readRecord(dir, name) as Record<string, unknown> | null;
  const out: [string, string][] = [...named, ["rec_found", record ? "1" : ""]];
  out.push(["rec_process", record ? processIdOf(record as SessionRecord) : ""]);
  for (const k of FACT_FIELDS) out.push([`rec_${k}`, fieldText(record, k)]);
  let choice: StartChoice = { cli: DEFAULT_PROGRAM };
  let why = "";
  try {
    choice = await nextOn(record, { kind, topic, main, handsOff, asked }, given);
    // On another program, or a model named now: whether a session may start there must be known before this one ends.
    // The inbox's own start and a slice's launcher choose for themselves.
    const chosen = handsOff !== "line" && handsOff !== "branch";
    if (chosen && (asked || choice.cli !== programOf(record))) why = cantStart(choice.cli, kind, name, main);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    why = e.message;
  }
  const program = choice.cli === DEFAULT_PROGRAM ? null : adapterFor(choice);
  out.push(["agent_cli", program?.id ?? ""], ["agent_label", program?.label ?? ""]);
  out.push(["model_by", choice.by ?? ""], ["start_why", why]);
  let live = "";
  if (needsLive(record, old, kind)) {
    const s = liveState(record);
    if (s.state === "live") live = String(s.pid);
  }
  out.push(["live_pid", live]);
  const auto = handsOff === "status" && topic ? await given.runsThrough(loops, topic) : false;
  out.push(["plan_auto", auto ? "1" : ""]);
  out.push(["brief_why", (brief && briefProblem(brief)) || ""]);
  const words = adapterFor(choice).startWords({ model: choice.model, remote: REMOTE });
  return {
    sessions: dir,
    text: `${assignments(out)}\nstart_words=(${words.map(quoted).join(" ")})`,
  };
}

/**
 * Why NAME's next session, of KIND, can't start on the program CLI in MAIN, or "": the program isn't there or is too
 * old, a fleet lock bars this machine, or the account the launch opens it on (launch-facts.ts accountOf) is logged out.
 */
function cantStart(cli: string, kind: string, name: string, main: string): string {
  const { account, can, version } = adapterFor(cli);
  const { problem } = version(process.env);
  if (problem) return problem;
  if (!can.accounts) return account.refusal(null) ?? "";
  try {
    const choice = launchChoice({ main, pin: countsAs(kind).login, account: recordedAccount(main, name) });
    return account.refusal(choice?.dir ?? null) ?? "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * What the fresh session goes on with (start-choice.ts), by the model ASKED for now, the old one's RECORD and its topic's row. The inbox
 * follows its setting's model at each start (the inbox arm), and a slice's launcher picks its own model.
 */
async function nextOn(
  record: Record<string, unknown> | null,
  s: { kind: string; topic: string | null | undefined; main: string; handsOff: string; asked?: string },
  given: IntoGiven,
): Promise<StartChoice> {
  if (s.handsOff === "line") return { cli: DEFAULT_PROGRAM };
  if (s.handsOff === "branch") return { cli: programOf(record) };
  const its = record as SessionRecord | null;
  // A model asked for wins over any row's: none is read.
  const row =
    s.topic && !s.asked && its?.modelBy !== "asked"
      ? await given.rowFacts({ kind: s.kind, topic: s.topic, main: s.main, record: its })
      : { record: its };
  return startChoice({ kind: s.kind, when: "rotate", asked: s.asked, ...row, machine: given.machine });
}

/** A row of a plan's _Status_ table, as planning reads it. */
export type PlanRow = { n: number | string; state: string };

/** The slices whose _Status_ row reads `held`: handed off and merged later on purpose (RISA-1711). */
export const heldSlices = (rows: PlanRow[]) =>
  rows.filter((r) => /^held\b/i.test(r.state)).map((r) => String(r.n));

/** The plan's rows on stdin (commands/rotate-front.ts plan's `rows`); none when they don't read. */
export function rowsOnStdin(): PlanRow[] {
  try {
    const rows: unknown = JSON.parse(readFileSync(0, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch {
    // fallback: a plan that can't be read holds nothing
    return [];
  }
}

/**
 * What rotate.sh reads of the sessions for one rotation of TOPIC, gathered in one node start (RISA-3710:
 * each was its own start, ~0.1-0.25 s apiece). Tab-separated `key\tvalue` lines, each read best effort:
 *   - `held`: the plan's held slices (heldSlices of ROWS); `headless`: of the slice numbers given, those
 *     whose slice-<topic>-<n> record is live and headless (slice-front.ts live's rule);
 *   - `pid`: NAME's live pid (sessions.ts live), empty when none;
 * shownFact gives the last line, `shown`.
 */
export function rotationFacts({
  topic,
  name,
  slices,
  rows,
}: {
  topic: string;
  name: string;
  slices: string[];
  rows: PlanRow[];
}) {
  const guard = <T>(f: () => T, fallback: T) => {
    try {
      return f();
    } catch {
      // fallback: a fact that can't be read reads as rotate.sh's old call's failure did
      return fallback;
    }
  };
  const sessions = guard(() => defaultDir(), "");
  const headless = slices.filter((n) =>
    guard(() => {
      const r = readRecord(sessions, nameOf("slice", topic, n));
      return !!r && isHeadless(r) && recordLive(r);
    }, false),
  );
  const record = guard(() => readRecord(sessions, name), null);
  const live = guard(() => (record ? liveState(record) : null), null);
  return [
    `held\t${heldSlices(rows).join(" ")}`,
    `headless\t${headless.join(" ")}`,
    `pid\t${live?.state === "live" ? live.pid : ""}`,
  ].join("\n");
}

/**
 * The record of NAME's background session at PID, which a close is to end once its rm has dropped that record; null
 * for a session that is none. Throws when the record can't be read or is no longer the session's at PID, once the
 * LOOK at it, about a second on a hosted one, is over too. UNRECORDED: the session at PID had no live record of NAME,
 * so any now is another's.
 */
export function endingOf(
  sessions: string,
  name: string,
  pid: number,
  { unrecorded = false, look = liveState }: { unrecorded?: boolean; look?: typeof liveState } = {},
): SessionRecord | null {
  const record = readRecordStrict(sessions, name);
  const now = record && look(record);
  if (now?.state === "unknown") throw new Error(`whether ${name} runs can't be told: ${now.cause}`);
  const steady = sameProcess(readRecordStrict(sessions, name), record);
  if (unrecorded && steady && now?.state !== "live") return null;
  if (now?.state !== "live" || now.pid !== pid || !steady)
    throw new Error(`${name}'s record is no longer that of the session at pid ${pid}`);
  return record && isHeadless(record) ? record : null;
}

/**
 * rotationFacts' last line, `shown`: the display name NAME (a prd session, as its own Remote
 * Control name) wears in PROJECT (session-names.ts display), empty without a project or on a
 * failure. Loaded only here and last: a namer that fails as it loads (even
 * exiting) costs the name alone, never the facts already written (RISA-1131).
 */
async function shownFact(name: string, project: string) {
  let shown = "";
  if (project)
    try {
      const { startNamed } = await import("./session-names.ts");
      shown = String(startNamed({ name, kind: "prd", remote: name, project, role: "" }).display);
    } catch {
      // fallback: no name; the lines keep their old wording
    }
  return `shown\t${shown.includes("\n") ? "" : shown.replace(/\t/g, " ")}`;
}

/** chat-close: waits until NAME's session, about to be ended, may be; false when it isn't ONLY's, a process (any, with none). */
async function chatClose(name: string, only: string): Promise<boolean> {
  try {
    const { closeRun } = await import("./chat-close.ts");
    const dir = defaultDir();
    const same = () => {
      const record = only ? readRecord(dir, name) : null;
      return !record || processIdOf(record) === only;
    };
    const ask = () => closeRun(dir, name, Date.now(), only);
    const from = Date.now();
    let answer = ask();
    if (answer === "wait") console.log(`${name} holds a phone message: waiting for its turn to end.`);
    while (answer === "wait") {
      await new Promise((r) => setTimeout(r, 200));
      answer = ask();
    }
    if (!same()) return false;
    const secs = Math.round((Date.now() - from) / 1000);
    if (answer === "late")
      console.log(
        `${name}'s turn still holds a phone message after ${secs}s: it may not have been answered.`,
      );
    else if (secs) console.log(`${name}'s turn ended after ${secs}s.`);
  } catch (e) {
    console.error(`${name}'s end doesn't wait for its turn: ${e instanceof Error ? e.message : e}`);
  }
  return true;
}

/** The program's command. A function, not a top-level await: the door loads this module with require(). */
async function program() {
  const [cmd, name, ...rest] = process.argv.slice(2);
  if (cmd === "handoff-wait" && name) {
    const out = await waitHandoff(defaultDir(), name, Number(rest[0]), Number(rest[1]) || 0);
    if (out.why) console.log(out.why);
    process.exit(out.state === "started" ? 0 : out.state === "refused" ? 1 : 2);
  } else if (cmd === "chat-reopen" && name) {
    try {
      const { reopenRun } = await import("./chat-close.ts");
      reopenRun(defaultDir(), name, rest[0]);
    } catch (e) {
      // fallback: its mail waits until the mark runs out by itself, minutes from now
      console.error(`${name} takes no phone chat for some minutes: ${e instanceof Error ? e.message : e}`);
    }
  } else if (cmd === "chat-close" && name) {
    process.exitCode = (await chatClose(name, rest[0] ?? "")) ? 0 : 3;
  } else if (cmd === "ending" && name) {
    try {
      const record = endingOf(defaultDir(), name, Number(rest[0]), { unrecorded: rest[1] === "unrecorded" });
      if (record) console.log(JSON.stringify(record));
    } catch (e) {
      console.error(`rotate: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    }
  } else if (cmd === "rotation") {
    const [rname = "", project = "", ...slices] = rest;
    // Written as each is known, synchronously: the namer's load may end the process.
    writeSync(1, `${rotationFacts({ topic: name ?? "", name: rname, slices, rows: rowsOnStdin() })}\n`);
    writeSync(1, `${await shownFact(rname, project)}\n`);
  } else if ((cmd === "ended-wait" || cmd === "after-end") && name) {
    const [old, secs] = cmd === "after-end" ? [Number(rest[0]), rest[1]] : [0, rest[0]];
    const dir = defaultDir();
    const end = Date.now() + Number(secs ?? 10) * 1000;
    while (!fieldText(readRecord(dir, name) as Record<string, unknown> | null, "ended") && Date.now() < end)
      await new Promise((r) => setTimeout(r, 200));
    if (Number.isInteger(old) && old > 0) {
      let why = "";
      try {
        // Loaded only here, so a module that fails as it loads costs the stop, never the facts.
        const { stopOwned } = await import("../messaging/door.ts");
        const code = stopOwned(old);
        if (code !== 0) why = `exit ${code}`;
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      }
      if (why) console.error(`rotate-into: stopping pid ${old}'s waits failed (${why})`);
    }
  } else {
    console.error(
      "usage: rotate-facts.ts ended-wait <name> <secs> | after-end <name> <old pid> <secs> | chat-close <name> [<process>] | chat-reopen <name> [<process>] | ending <name> <pid> [unrecorded] | handoff-wait <name> <pid> <secs> | rotation <topic> <name> <project> [<n>...]",
    );
    process.exit(2);
  }
}

if (isMain(import.meta.url)) void program();
