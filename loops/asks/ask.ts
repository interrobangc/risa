#!/usr/bin/env node
// ask | asks | answer: the asks queue's command line (the store is asks.ts).
//
//   ask --topic <t> --question <text> [--option <a>]… [--recommend <a|n> --defaults|--waits]
//       [--blocks now|soon|no]        file a question: --blocks says how blocking it is (blocked
//                                     now, the default; blocked soon; not blocking; a report has
//                                     none). One with a recommendation says whether it
//                                     takes it after RISA_ASK_DEFAULT_MIN (30) minutes unanswered
//                                     (--defaults) or waits for the user however long (--waits)
//                                     It needs one of these, though the dispatcher's own sessions
//                                     (--session dispatch…) are exempt:
//       --evidence <file>             run a fresh skeptic on it now (ask-skeptic.ts, 10 minutes at
//                                     most: run it in the background): its `ask` files the question,
//                                     its `decide` files it as decided. No readable answer: exit 1,
//                                     nothing recorded or filed. It wants other wording: exit 3,
//                                     nothing filed, the change and the record's id printed
//       --reworded <id>               the question corrected after that exit 3, with no second skeptic
//       --skeptic <id>                a verdict already recorded: an `ask` on this question, or a
//                                     land `no` or plan `send-back` (each used once)
//   ask … --waits --card [--no-wait]  file a question as its topic's card (needs --topic; not with
//                                     --report, --decided or --defaults): the record gets `card: true`;
//                                     --no-wait (a no-card-wait row) adds `unwaited: true`;
//                                     refused while the topic's card waits or was answered
//                                     with a go, unless its row is flagged `replan`
//   ask --decided --skeptic <id> --topic <t> --question <text> --option <a>… --chose <a|n>
//                                     file what a skeptic decided: settled, never pushed, listed
//                                     under "decided for you"
//   ask --topic <t> --report <text> [--unless-same]                         file a report;
//                                     --unless-same files nothing when this machine's newest report
//                                     on the topic and session not expired by age (open, or dismissed
//                                     by the user) has the same text: it prints that one's id
//   ask --wait <id> [--timeout <s>]   print the answer once there is one (exit 0); 75 at the timeout.
//                                     It applies a due default (then says so on a second line).
//                                     Exit 76: the go-between hasn't relayed it within
//                                     RISA_ASK_RELAY_MIN (10) minutes (asks.ts relayOverdue) and
//                                     the asker's record isn't headless: it marks the ask
//                                     `push: "asker"` and `pushedAt` (under the lock), prints
//                                     "Now send a PushNotification: …" and "Then run --wait <id>
//                                     again."; the next --wait waits on. A headless asker's never
//                                     exits 76 (the dispatcher pushes for it)
//   asks [--json]                     the open asks, ranked (asks.ts rankAsks): questions by
//                                     urgency (its --blocks, raised to now when its asker is a
//                                     live PRD session, runs ask --wait on it, or a registry row is
//                                     after its topic), then by how many reasons raised it, then
//                                     oldest first, each with its urgency and reasons (a
//                                     defaulting one with its countdown); then reports; then the
//                                     ones decided for you until dismissed. The facts come from
//                                     the asks folder (asks.ts factsPaths): the sessions folder,
//                                     the process table and the main checkout's backlog registry,
//                                     each optional. --json lists oldest first, each ask with
//                                     its urgency and reasons
//   asks --short                      one line: open questions, oldest first, and counts
//   asks --tidy [--json]              the tidy (asks.ts tidyAsks), as the dispatcher's tick runs
//                                     it: reports filed over RISA_ASK_REPORT_DAYS (2) days ago,
//                                     or on a done topic (a registry row flagged done, or an
//                                     archived one; never `upstream`), expire (dismissed,
//                                     `expired: true`), and so does an orchestrator's landing
//                                     report once its wave is in the trunk (asks.ts
//                                     isLandedReport: the commit it names is an ancestor of the
//                                     trunk; naming none, over a day old on a done or idle
//                                     topic; marked `landed: true`), and answered or
//                                     dismissed asks over RISA_ASK_ARCHIVE_DAYS (1) day old move to
//                                     the archive (read-only, still found by id), and each question
//                                     whose relay is RISA_ASK_RELAY_MIN (10) minutes overdue is
//                                     marked as needing the user (asks.ts markOverdue). Prints one
//                                     line (--json: { expired, archived, marked } as id lists); exit 0
//   asks --full                       the review (RISA-1703): the listed asks, ranked, each
//                                     report's text in full, leaving out the reports the state
//                                     has moved past (asks.ts movedPastWhy: the tidy's isExpired,
//                                     isLandedReport and supersededLanding, nothing written) and
//                                     saying how many; grouped under NEEDS YOU (open questions,
//                                     each option and the recommendation), TO TRY BY HAND (a
//                                     to-test file or hand checks), RISKS (a risk, a skipped
//                                     review or a forced landing) and ROUTINE (one line each).
//                                     Records the ids it showed for --done --shown
//   asks --show <id>                  one ask in full, archived too, with its answer (or, moved
//                                     past, the one line saying so)
//   asks --archived [--cards] [--topic <t>] [--json]
//                                     the archived asks, oldest first, one line each with its
//                                     answer (asks.ts formatArchived; RISA-2333): --cards only
//                                     cards, --topic only that topic's; --json in full
//   asks --done <id>                  dismiss one (a read report, a question no longer needed)
//   asks --done a1,a2,…               dismiss each (under its lock), one line per id: a missing or
//                                     already-dismissed one says so and the rest go on
//   asks --done --shown               dismiss the batch --full last showed, as a list
//   asks --go-between                 `live` while the main backlog session's record (`backlog`,
//                                     kind backlog) is live and, its heartbeat known, its
//                                     `asks --watch` runs, else `none`: whether to file or ask
//                                     in the tab
//   asks --relay [--reports] [--json] the go-between's list (asks.ts relayPlan): the awaiting
//                                     questions not yet relayed, ranked, each in full with its
//                                     urgency, reasons and push yes or no (yes: blocks now, a
//                                     go-between took it, nobody pushed it, and the go-between's
//                                     user typed nothing in RISA_ASK_IDLE_MIN (10) minutes; with
//                                     its push line); then one line counting the reports (and the
//                                     stale ones). --reports: the reports as a digest instead.
//                                     --json: { questions, reports } in full, each question's
//                                     `push` a boolean and `pushLine` the line to send (null when
//                                     not pushed)
//   asks --relayed <id> [--pushed]    mark a question relayed (and pushed), under its lock
//   asks --to-user <id>               the tender (or the coordinator) hands a question held for it
//                                     to the user: drops its `for` under the lock (asks.ts
//                                     handToUser), so the next relay or fallback takes it at once
//   asks --to-coordinator <id>        the tender hands a question held for it to a live
//                                     coordinator (asks.ts handToCoordinator: `for: "coordinator"`
//                                     and `handedAt`), held for it RISA_COORDINATOR_MIN (15)
//                                     minutes (asks.ts heldFor), and puts one message in the
//                                     project's own mailbox opening "The tender: ": the id, its
//                                     session and question, `answer <id> "<option>" --settled`, `asks
//                                     --to-user <id>` and when it reaches the user by itself.
//                                     One line either way. No coordinator live: exit 1, nothing
//                                     changed, naming `asks --to-user <id>`
//   asks --watch                      wait (polling every RISA_ASK_POLL seconds; on the hub,
//                                     woken by the asks channel, asks/asks-listen.ts) and exit 0
//                                     printing the ids of awaiting, unrelayed questions filed since
//                                     it started (one held for the tender or the coordinator counts
//                                     once it no longer is), or whose relay turned overdue; never
//                                     on a timer. One filed since the last watch exited 0 (in the
//                                     gap before this one started) is printed at once (RISA-1787)
//   answer <id> <option number or text…> [--settled]   (refused on a defaulted ask); --settled:
//                                     a triager settles it (`settled: true`, listed as decided for
//                                     you), refused on a question marked as needing the user
//
// The directory is RISA_ASKS_DIR (prd.sh sets the main checkout's
// .loops/.asks). `ask` takes --session <name> (default RISA_SESSION, else
// what prd.sh passes as --here-session) and the topic defaults to --here-topic.
//
// Filing one prints its id. On a folder on the hub with the hub down (fleet-state-3-2,
// asks-queue.ts) the ask is queued on this machine instead, but never a question from one
// of the dispatcher's own sessions (DISPATCHER_SESSIONS): it prints its q<n> id, a line that
// it is queued, and for a question the wait line; nothing is pushed or notified. `ask --wait
// q<n>` files it once the hub is back and waits on. `ask`, `asks` and `answer` end a down or
// old hub they can't queue in one line (exit 1); `asks` adds how many asks are queued here.
// A question then prints "Now send a PushNotification:
// …" for the asking session to push to the keeper's phone, led by its label
// (`Captain Sisko · `, the full rank, session-names.ts; none under the none flavor, without a
// session or for the dispatcher's asks; the ask keeps the bare text); a report prints no
// such line and is never pushed (the keeper wants pushes for questions only,
// and only this line), save the watchdog's usage notice (asks.ts, notice: true). A question from a headless session (RISA-438: the record of
// RISA_SESSION_NAME, else of --session, is marked headless) has no tool to push with:
// it is filed with `push: "dispatcher"` and prints "Headless session: the dispatcher
// pushes this question; nothing to send." in place of that line (the dispatcher's tick
// sends it through its helper, asks.ts toPush); a report or a decided one is as
// for any session. While a go-between is live (asks.ts goBetweenLive, over the
// sessions folder of factsPaths) and, when its heartbeat is known, keeps its `asks --watch`
// running in the background (goBetweenAttending: one without its watch counts as none,
// RISA-2218), a tab session's question is filed `push: "go-between"`
// and prints "The backlog session relays it to the user: send no PushNotification." in
// place of the push line or the headless one; a headless or ended asker's question the
// go-between doesn't relay in RISA_ASK_RELAY_MIN minutes, or whose go-between has gone,
// the dispatcher's tick pushes (asks.ts fallbackPushes). While a tender is live (asks.ts
// tenderLive) a question filed with --session dispatch-stuck (the dispatcher's stall
// session) gets `for: "tender"`, is filed `push: "go-between"` whether or not a go-between
// is live, and prints "The tender takes it: send no PushNotification." in place of the push
// line: it is held for the tender RISA_TENDER_MIN (30) minutes (asks.ts heldForTender),
// neither relayed nor pushed, unless the tender hands it over (asks --to-user) or dies first.
// The tender may hand it on to a live coordinator (asks --to-coordinator): held for it
// RISA_COORDINATOR_MIN (15) minutes from the hand-over, then the user's as above.
// Either kind also shows a desktop notification
// (the host layer, host.ts, when osascript or notify-send is on the PATH), and runs `$RISA_ASK_NOTIFY <id> <kind>
// <topic> <text>` when that is set (a command line, run by sh), each bounded by
// RISA_ASK_NOTIFY_TIMEOUT seconds (default 10); either one failing is only
// a warning. `--wait` polls every RISA_ASK_POLL seconds (default 2); with the folder on the
// hub it wakes on the asks channel instead, checking at least every SAFETY_SEC (60) seconds
// (asks/asks-listen.ts, which holds both loops).
//
// RISA_CLOCK_FILE (tests, and the dispatcher's own under test): a file
// holding epoch seconds that `ask` files at, `answer` and `asks --done` stamp, and `asks`
// lists (and tidies) from, so a countdown or an age reads from a fixed now; `--wait` keeps
// the real clock.
import { readFileSync } from "node:fs";
import { isHeadless } from "../sessions/headless.ts";
import {
  ARCHIVE_DAYS,
  AskError,
  COORDINATOR_MIN,
  DEFAULT_WAIT_MIN,
  DISPATCHER_SESSIONS,
  IDLE_MIN,
  NEVER_DEFAULT,
  RELAY_LINE,
  RELAY_MIN,
  REPORT_DAYS,
  TENDER_ASKER,
  TENDER_LINE,
  TENDER_MIN,
  age,
  answeredLine,
  answerAsk,
  clearShown,
  clock,
  createAsk,
  dismissAsk,
  dismissAsks,
  factsPaths,
  formatAsk,
  formatArchived,
  formatAsks,
  formatAsksShort,
  formatRelay,
  formatReview,
  getAsk,
  goBetweenLive,
  handToCoordinator,
  handToUser,
  lastShown,
  listAsks,
  awaitsAnswer,
  markRelayed,
  movedPastWhy,
  pushText,
  rankAsks,
  recordShown,
  relayFrom,
  relayPlan,
  shorten,
  standingReportIn,
  tenderLive,
  tidyAsks,
  tidyFacts,
  validateAsk,
} from "./asks.ts";
import type { AskFacts, SessionFact } from "./asks.ts";
import type { MoveResult } from "./asks-import.ts";
import { entries as queueEntries, hubOut } from "./asks-queue.ts";
import { prdRows, secondCard } from "./card-gate.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { waitAsk, watchAsks } from "./asks-listen.ts";
import { callerSession } from "../sessions/caller-session.ts";
import { COORDINATOR, coordinatorLiveIn } from "../sessions/coordinator-live.ts";
import { notify, runBounded } from "../config/host.ts";
import { machineFlavor } from "../sessions/captain.ts";
import { sessionLabel } from "../sessions/session-names.ts";
import { processTable } from "../shared/processes.ts";
import { defaultDir, readRecord, readRecords, recordLive, passProbe } from "../sessions/sessions.ts";
import { lastPrompt, readHeartbeats } from "../sessions/heartbeat.ts";
import { headOf } from "../shared/is-main.mjs";
import { SkepticError, getRecord, questionHash, recordVerdict, useRecord } from "./skeptics.ts";
import type { Wanted } from "./skeptics.ts";
import { waitCommand } from "../sessions/wait-words.ts";

/** What `ask` prints under a queued ask's id (asks-queue.ts). */
const QUEUED_LINE =
  "Queued on this machine: the hub isn't answering. It is filed when the hub is back; the user can't see it until then.";

const fail: (msg: string, code?: number) => never = ((msg: string, code = 1) => {
  console.error(`${toolCmd.prd}: ${msg}`);
  process.exit(code);
}) as (msg: string, code?: number) => never;

/** Now, ms: RISA_CLOCK_FILE's epoch seconds when set (as dispatch.mjs reads it), else the real clock. */
const nowOf = () => {
  const file = process.env.RISA_CLOCK_FILE;
  if (file) {
    const s = Number(readFileSync(file, "utf8").trim());
    if (Number.isFinite(s)) return s * 1000;
  }
  return Date.now();
};

const dirOf = () =>
  process.env.RISA_ASKS_DIR || fail(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd})`);

/** The parsed options: a valued one its text, a flag `true`; --option every value. */
type Options = { option: string[]; [name: string]: any };

// Each option takes one value; --option repeats.
function parse(argv: string[], valued: string[], flags: string[] = []) {
  const opts: Options = { option: [] };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      // One that is a flag too (`asks --done`, then `--shown`) takes no value when none follows.
      if (flags.includes(name) && (argv[i + 1] == null || argv[i + 1].startsWith("--"))) {
        opts[name] = true;
        continue;
      }
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      if (name === "option") opts.option.push(v);
      else opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

async function tell(ask: { id: string; kind: string; topic: string; text: string }) {
  const name = loadConfig().config.name;
  const project = name.replace(/^./, (c: string) => c.toUpperCase());
  // One limit for both (RISA-1171): a test scales it, so a loaded run's stub isn't cut off.
  const limit = Number(process.env.RISA_ASK_NOTIFY_TIMEOUT) || 10;
  const shown = await notify(`${project} ${ask.kind}: ${ask.topic}`, shorten(ask.text, 200), limit);
  if (shown && shown !== "ok") console.error(`warning: the desktop notification ${shown} (ignored)`);
  const hook = process.env.RISA_ASK_NOTIFY;
  if (hook) {
    const r = await runBounded(
      "sh",
      ["-c", `${hook} "$@"`, "sh", ask.id, ask.kind, ask.topic, ask.text],
      limit,
    );
    if (r !== "ok") console.error(`warning: RISA_ASK_NOTIFY ${r} (ignored)`);
  }
}

/** A session's kind from its name, as session.sh reads it. */
const KIND_OF_NAME: [RegExp, string][] = [
  [/^prd-/, "prd"],
  [/^plan-/, "plan"],
  [/^hotfix-/, "hotfix"],
  [/^backlog(-|$)/, "backlog"],
  [/^inbox$/, "inbox"],
  [/^recover$/, "recovery"],
];

/**
 * The asking session's label for the push (`Captain Sisko · `): from its record
 * name (RISA_SESSION_NAME) and record, under the machine's flavor; "" under none,
 * without a session, or for the dispatcher's own asks.
 */
function pushLabel(session: string | null) {
  const name = process.env.RISA_SESSION_NAME;
  if (!name || DISPATCHER_SESSIONS.includes(session ?? "") || DISPATCHER_SESSIONS.includes(name)) return "";
  let record: { kind?: string; remote?: string; by?: string; role?: string } | null = null;
  try {
    record = readRecord(defaultDir(), name);
  } catch {
    // No records folder to read: the label from the name alone.
  }
  const kind = record?.kind || KIND_OF_NAME.find(([re]) => re.test(name))?.[1];
  if (!kind) return "";
  const lab = sessionLabel(
    { name, kind, remote: record?.remote ?? null, by: record?.by ?? null, role: record?.role ?? null },
    machineFlavor(),
  );
  return lab ? `${lab} · ` : "";
}

/** Whether the asking session is headless: the record of NAME (RISA_SESSION_NAME, else SESSION) in DIR's sessions folder. */
function askerHeadless(dir: string, session: string | null) {
  const name = process.env.RISA_SESSION_NAME || session;
  if (!name) return false;
  try {
    const record = readRecord(factsPaths(dir).sessionsDir, name);
    return isHeadless(record);
  } catch {
    return false; // no records folder, or not a session name
  }
}

/** A minutes knob from the environment (fractions allowed), else FALLBACK. */
const minutesOf = (key: string, fallback: number) => {
  const v = process.env[key];
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
};
/** The refusal for TOPIC's card still in this machine's queue (neither filed nor refused), else null. */
function queuedCard(dir: string, topic: string) {
  const held = queueEntries(dir).find(
    (x) => !x.hubId && x.refused == null && x.doc?.card === true && x.doc?.topic === topic,
  );
  return held
    ? `${topic}'s card is already queued here as ${held.id}: it is filed when the hub is back; nothing was filed`
    : null;
}

/** A days knob from the environment (fractions allowed), else FALLBACK; anything but a number at least 0 is refused. */
const daysOf = (key: string, fallback: number) => {
  const v = process.env[key];
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fail(`${key} must be a number of days at least 0, not "${v}"`);
};
/** RISA_ASK_DEFAULT_MIN: the minutes a defaulting question waits. */
const waitMinutes = () => minutesOf("RISA_ASK_DEFAULT_MIN", DEFAULT_WAIT_MIN);
/** RISA_TENDER_MIN: the minutes a stall question is held for a live tender. */
const tenderMinutes = () => minutesOf("RISA_TENDER_MIN", TENDER_MIN);
/** RISA_COORDINATOR_MIN: the minutes a question the tender handed on is held for a live coordinator. */
const coordinatorMinutes = () => minutesOf("RISA_COORDINATOR_MIN", COORDINATOR_MIN);

async function ask(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    [
      "topic",
      "question",
      "report",
      "option",
      "recommend",
      "session",
      "wait",
      "timeout",
      "here-topic",
      "here-session",
      "skeptic",
      "evidence",
      "reworded",
      "chose",
      "blocks",
    ],
    ["defaults", "waits", "decided", "card", "no-wait", "unless-same"],
  );
  if (rest.length) fail(`ask: unexpected ${rest.join(" ")} (quote the text)`);
  const dir = dirOf();
  if (opts.wait != null) return wait(dir, opts.wait, opts.timeout);
  if ((opts.question == null) === (opts.report == null))
    fail("ask needs one of --question <text> or --report <text>");
  const kind: "question" | "report" = opts.question != null ? "question" : "report";
  const waitMin = waitMinutes();
  if (opts["no-wait"] && !opts.card) fail("--no-wait goes with --card: only a card is filed unwaited");
  if (opts.card) {
    if (opts.topic == null) fail("a card names its topic: add --topic <topic>");
    if (kind === "report") fail("a card is a question: drop --report");
    if (opts.decided) fail("a card is the user's to answer: drop --decided");
    if (opts.defaults) fail("a card never defaults: drop --defaults");
    if (!opts.waits) fail("a card waits for the user: add --waits");
  }
  if (kind === "report" && (opts.defaults || opts.waits))
    fail("a report neither defaults nor waits: drop --defaults/--waits");
  if (opts.defaults && opts.waits) fail("a question takes --defaults or --waits, not both");
  if (kind === "question" && opts.recommend != null && !opts.defaults && !opts.waits)
    fail(
      `a question with a recommendation must say what silence means: --defaults (it takes the recommendation after ${waitMin} min with no answer) or --waits (it waits for the user however long it takes). Never --defaults for ${NEVER_DEFAULT}: those take --waits. Nothing was filed`,
    );
  if (kind === "report" && (opts.skeptic ?? opts.evidence ?? opts.reworded ?? opts.decided) != null)
    fail("a report needs no skeptic: drop --evidence/--reworded/--skeptic/--decided");
  const past = ["evidence", "reworded", "skeptic"].filter((o) => opts[o] != null);
  if (past.length > 1) fail(`a question takes one of --${past.join(", --")}`);
  if (opts.decided && (opts.evidence ?? opts.reworded) != null)
    fail("--decided files a verdict you recorded (--skeptic <id>): with --evidence the skeptic decides");
  if (opts.decided && (opts.skeptic == null || opts.chose == null))
    fail("ask --decided needs --skeptic <id> and --chose <option>");
  if (!opts.decided && opts.chose != null) fail("--chose goes with --decided");
  if (kind === "report" && opts.blocks != null) fail("a report blocks nothing: drop --blocks");
  if (opts["unless-same"] && kind !== "report") fail("--unless-same goes with --report");
  if (opts.blocks != null && !["now", "soon", "no"].includes(opts.blocks))
    fail(`--blocks takes now, soon or no, not ${opts.blocks}`);
  const input = {
    kind,
    topic: opts.topic || opts["here-topic"] || fail("ask needs --topic <topic> outside a worktree"),
    text: opts.question ?? opts.report,
    options: opts.option,
    recommended: opts.recommend ?? null,
    defaults: Boolean(opts.defaults) && !opts.decided,
    waitMin,
    chose: opts.chose ?? null,
    blocks: opts.blocks ?? null,
    card: Boolean(opts.card),
    unwaited: Boolean(opts["no-wait"]),
  };
  // Everything that can refuse the question comes first: using the record spends it.
  let { chose, recommended } = validateAsk(input as Parameters<typeof validateAsk>[0]);
  if (input.card) refuseCard(dir, input.topic, opts.skeptic);
  const session = opts.session || process.env.RISA_SESSION || opts["here-session"] || null;
  if (opts.evidence != null) {
    // Loaded here alone: only this way of filing runs a skeptic.
    const { askSkeptic } = await import("./ask-skeptic.ts");
    const got = await askSkeptic({
      question: input.text,
      options: input.options,
      recommended,
      askerClass: classOf(opts),
      topic: input.topic,
      file: opts.evidence,
      skepticDir: skepticDirOf(),
      session,
    });
    if (got.wording) {
      console.log(
        `Nothing was filed: the skeptic (${got.id}) wants the question reworded first.\n\n${got.wording}\n\nCorrect it and file it again with --reworded ${got.id} in place of --evidence: no second skeptic reads it.`,
      );
      process.exitCode = 3;
      return;
    }
    if (got.note) console.log(got.note);
    opts.skeptic = got.id;
    if (got.verdict === "decide") {
      opts.decided = true;
      chose = input.chose = got.option;
      input.recommended = null;
      input.defaults = false;
    }
    // The skeptic took its time: another session may have filed the card meanwhile.
    if (input.card) refuseCard(dir, input.topic, got.id);
  } else if (opts.reworded != null) opts.skeptic = rewordVerdict(opts, input, session);
  const skeptic = kind === "question" ? spendVerdict(opts, input, chose) : null;
  if (opts["unless-same"]) {
    // The same text as this machine's newest standing report (open or dismissed by the user):
    // nothing filed (RISA-2112). A hub out of reach files (queues) as any ask does.
    let same = null;
    try {
      same = standingReportIn(dir, { topic: input.topic, session, text: input.text });
    } catch (e) {
      if (!hubOut(e)) throw e;
    }
    if (same) {
      console.log(same.id);
      console.log("Unchanged: the same report is standing; nothing was filed.");
      return;
    }
  }
  const headless = kind === "question" && !opts.decided && askerHeadless(dir, session);
  // A live go-between takes every question first, a headless asker's too (the dispatcher
  // pushes it once the relay is overdue: asks.ts fallbackPushes); with none, a headless
  // asker's goes to the dispatcher.
  // A live tender takes the dispatcher's stall questions first (asks.ts heldForTender),
  // filed for the go-between, live or not, for when it hands one over or its window ends.
  const open = kind === "question" && !opts.decided;
  // Only the go-between's and the tender's records decide the push: a pass over every record
  // asked the daemon of each dead headless one (2-6 minutes under load, RISA-3422).
  const sessions = open
    ? gatherSessions(dir, ["backlog", ...(session === TENDER_ASKER ? ["tender"] : [])])
    : [];
  const tender = open && session === TENDER_ASKER && tenderLive({ sessions });
  const relayed = open && (tender || goBetweenAttending(dir, sessions));
  const record = createAsk(dir, {
    ...input,
    session,
    // Who waits on it (sessions/wait-any.ts): the dispatcher's own sessions' is the dispatcher's.
    asker:
      kind === "question" && !DISPATCHER_SESSIONS.includes(session ?? "")
        ? callerSession(factsPaths(dir).main, process.env)
        : null,
    skeptic,
    push: relayed ? "go-between" : headless ? "dispatcher" : null,
    ...(tender ? { for: "tender" } : {}),
    // A down hub queues it here (asks-queue.ts), but never a dispatcher's question: it is
    // asked again on a later tick, and the dispatcher reads only a<n> ids.
    queue: !(kind === "question" && DISPATCHER_SESSIONS.includes(session ?? "")),
    now: nowOf(),
  });
  console.log(record.id);
  if (record.queued) {
    console.log(QUEUED_LINE);
    if (opts.decided)
      console.log(`Decided by the skeptic: "${record.answer}" (${skeptic!.why}). Carry on with it.`);
    else if (kind === "question")
      console.log(`Then wait in the background: ${waitCommand(`ask --wait ${record.id}`)}`);
    return;
  }
  if (opts.decided) {
    console.log(
      `Decided by the skeptic: "${record.answer}" (${skeptic!.why}). Carry on with it; the user can veto it under "decided for you". Nothing to push or wait for.`,
    );
    return;
  }
  if (kind === "question") {
    if (record.push === "dispatcher")
      console.log("Headless session: the dispatcher pushes this question; nothing to send.");
    else if (record.for === "tender") console.log(TENDER_LINE);
    else if (record.push === "go-between") console.log(RELAY_LINE);
    else console.log(`Now send a PushNotification: ${pushText(record, pushLabel(session))}`);
    console.log(`Then wait in the background: ${waitCommand(`ask --wait ${record.id}`)}`);
  } else console.log("Filed. No PushNotification for a report: only questions are pushed.");
  await tell(record);
}

/** Refuse TOPIC's card when it can't be filed: its verdict (SKEPTICID) is a plan's, or it has one already. */
function refuseCard(dir: string, topic: string, skepticId: string | undefined) {
  // A plan record's `your call` is a plain --waits question, never a second card: read
  // without spending, before the second-card gate (RISA-2334).
  const skDir = process.env.RISA_SKEPTIC_DIR;
  if (
    skepticId != null &&
    skDir &&
    (getRecord(skDir, skepticId) as { kind?: string } | null)?.kind === "plan"
  )
    fail(
      `${skepticId} is a plan record: its \`your call\` finding is a plain question, not a card: \`${toolCmd.prd} ask --waits --topic ${topic} --skeptic ${skepticId} …\` (drop --card); nothing was filed`,
    );
  // One card per topic: a reopened planner plans to its answered card (card-gate.ts).
  const rows = () => {
    try {
      return prdRows(process.cwd());
    } catch (e) {
      return fail(`${e instanceof Error ? e.message : e}; nothing was filed`);
    }
  };
  // This machine's queue may hold the topic's card, the hub out of reach or back but not
  // yet flushed (RISA-2265, RISA-2267): createAsk would file a second.
  let why = queuedCard(dir, topic);
  if (!why) {
    try {
      why = secondCard(dir, topic, { rows });
    } catch (e) {
      // A hub out of reach: createAsk queues the card here (asks-store.ts). Only HubDown
      // queues: a too-old hub (HubOld) would fail createAsk after the skeptic record is
      // spent, so it fails here, the record unspent (RISA-2268).
      if ((e as any)?.name !== "HubDown") {
        if (hubOut(e)) fail(`${(e as Error).message}; nothing was filed`);
        throw e;
      }
    }
  }
  if (why) fail(why);
}

const skepticDirOf = () =>
  process.env.RISA_SKEPTIC_DIR || fail(`RISA_SKEPTIC_DIR isn't set (run this through ${toolCmd.prd})`);

/** What silence means to a question. One with no recommendation can't default, so it counts as --waits. */
const classOf = (opts: Options) => (opts.defaults ? "defaults" : "waits");

/**
 * `--reworded <id>`: spend the verdict that asked for other wording, and record it again for the
 * question as it now reads, in the class it was judged in; returns the new record's id.
 */
function rewordVerdict(
  opts: Options,
  input: { topic: string; text: string; options: string[] },
  session: string | null,
): string {
  const dir = skepticDirOf();
  const first = useRecord(dir, opts.reworded, {
    use: "reword",
    topic: input.topic,
    askerClass: classOf(opts),
  });
  return recordVerdict(dir, {
    kind: "ask",
    verdict: "ask",
    why: first.why,
    topic: input.topic,
    session,
    question: input.text,
    offers: input.options,
    askerClass: first.askerClass,
  }).id;
}

/**
 * Spend the --skeptic record this question needs; returns what the ask keeps of
 * it, or null for a dispatcher's question. Only an explicit --session exempts,
 * so an inherited RISA_SESSION can't.
 */
function spendVerdict(
  opts: Options,
  input: { topic: string; text: string; options: string[] },
  chose: string | null,
) {
  if (opts.skeptic == null) {
    if (DISPATCHER_SESSIONS.includes(opts.session)) return null;
    fail(
      `a question goes to a skeptic first: add --evidence <file> (your recommendation's evidence, in a file outside the worktree). This command then runs the skeptic and files the question or its decision; it can take 10 minutes, so run it in the background. Nothing was filed. With a verdict already recorded, pass --skeptic <id>`,
    );
  }
  const dir = skepticDirOf();
  const hash = questionHash(input.text, input.options);
  const wanted: Wanted = opts.decided
    ? {
        use: "decided",
        topic: input.topic,
        questionHash: hash,
        chose,
        askerClass: opts.waits ? "waits" : "defaults",
      }
    : {
        use: "ask",
        topic: input.topic,
        questionHash: hash,
        askerClass: classOf(opts),
        question: input.text,
      };
  const { id, kind, verdict, why, trigger } = useRecord(dir, opts.skeptic, wanted) as {
    id: string;
    kind?: string;
    verdict: string;
    why: string;
    trigger?: string;
  };
  // A hard record (Fable's call) keeps its kind and trigger, so the listing names it.
  return kind === "hard" ? { id, kind, trigger, verdict, why } : { id, verdict, why };
}

/** `ask --wait`: asks/asks-listen.ts waitAsk with this command's own helpers. */
async function wait(dir: string, id: string, timeout: string | undefined) {
  // Handled, a signal waits for the event loop, so it never falls between the mark that this
  // wait pushes the question and the push line it prints (the one wait stops it so, RISA-4702).
  process.once("SIGTERM", () => process.stdout.write("", () => process.exit(143)));
  process.exitCode = await waitAsk(dir, id, {
    timeout,
    fail,
    print: console.log,
    headless: askerHeadless,
    label: pushLabel,
    relayMin: minutesOf("RISA_ASK_RELAY_MIN", RELAY_MIN),
    tenderMin: tenderMinutes(),
    coordinatorMin: coordinatorMinutes(),
  });
}

/**
 * The session records of DIR's sessions folder (factsPaths), each with its liveness, only
 * those named in NAMES when given; none when the folder can't be read.
 */
function gatherSessions(dir: string, names?: string[]): SessionFact[] {
  const now = Date.now();
  try {
    const records: { name: string; record: any }[] = readRecords(factsPaths(dir).sessionsDir).filter(
      ({ name }: { name: string }) => !names || names.includes(name),
    );
    // One ps for every record's pid (RISA-2985).
    const probe = passProbe(records, now);
    return records.map(({ name, record }) => ({
      name,
      kind: record.kind,
      topic: record.topic,
      live: recordLive(record, { now, probe }),
      headless: isHeadless(record),
      pid: record.pid,
    }));
  } catch {
    return []; // an unreadable sessions folder: no sessions
  }
}

/**
 * Whether a go-between attends: live by its record (asks.ts goBetweenLive) and, when its
 * session's own heartbeat (its record's pid, no subagent's) is known, keeping a background
 * command that runs `asks --watch` (RISA-2218), or the one wait, which runs it (`wait any`). No heartbeat under its pid (a fresh
 * session, an earlier pid's, a fixture): live by its record alone.
 */
function goBetweenAttending(dir: string, sessions: SessionFact[]): boolean {
  if (!goBetweenLive({ sessions })) return false;
  const gb = sessions.find((s) => s.name === "backlog" && s.kind === "backlog" && s.live);
  const pid = Number(gb?.pid);
  const beats = readHeartbeats(
    factsPaths(dir).heartbeatDir,
    (name: string, p: number) => name === "backlog" && Number(p) === pid,
  ).filter((r: any) => !r.agent);
  if (!beats.length) return true;
  return beats.some((r: any) =>
    Object.values(r.background ?? {}).some(
      (b: any) => typeof b?.command === "string" && /\basks --watch\b|\bwait any\b/.test(b.command),
    ),
  );
}

/**
 * The facts rankAsks reads, gathered from the asks folder (factsPaths): the session
 * records with their liveness, the process table and the main checkout's registry rows.
 * Each is optional: a missing folder, backlog file or ps gives none. The registry module
 * loads lazily, so filing an ask needs no backlog/ beside loops/ (a fixture copying loops/ only).
 */
async function gatherFacts(dir: string): Promise<AskFacts> {
  const { main } = factsPaths(dir);
  const sessions = gatherSessions(dir);
  let table = new Map();
  if (sessions.some((s) => s.live))
    try {
      table = processTable();
    } catch {
      // No ps: no waits seen.
    }
  let rows: { topic: string; after?: string[] }[] = [];
  try {
    rows = await openRows(main);
  } catch {
    // No backlog file there (or no backlog/ beside loops/): no rows.
  }
  return { sessions, rows, table };
}

/**
 * MAIN's open registry rows (not done), each its topic and `after` less the archived
 * topics (`openRowsOf`; the archive read with the backlog, one hub call: backlogTexts), read through the
 * backlog's home (the inbox store's copy with `inbox.planning`, else the main checkout's
 * file); none for a missing backlog or an old-format one. Both modules load lazily (see
 * gatherFacts). MAIN is the project's main checkout.
 */
async function openRows(main: string): Promise<{ topic: string; after?: string[] }[]> {
  const { parseRegistry } = await import("../../backlog/registry.ts");
  const { archivedRowsOf, openRowsOf } = await import("../../backlog/registry-checks.ts");
  const { backlogTextsOrNoArchive } = await import("../../backlog/backlog-home.ts");
  const { config } = loadConfig();
  // Both texts in one read: on the hub one call, not two (RISA-2985: the console's relay poll
  // spent three hub-ops processes a run). An unreadable archive: no topic read as archived (a
  // row may then rank as blocked), said on stderr.
  const { backlog: text, archive: a } = backlogTextsOrNoArchive(config, main);
  const reg = text === null ? null : parseRegistry(text);
  if (reg?.format !== "new") return [];
  let archived: string[] = [];
  try {
    archived = a === null ? [] : archivedRowsOf(a).map((r) => r.topic);
  } catch {
    // An unparseable archive: no topic read as archived (a row may then rank as blocked).
  }
  return openRowsOf(reg.rows, archived);
}

async function asks(argv: string[]) {
  const { opts, rest } = parse(
    argv,
    ["done", "relayed", "to-user", "to-coordinator", "show", "topic"],
    [
      "json",
      "short",
      "relay",
      "reports",
      "pushed",
      "go-between",
      "watch",
      "tidy",
      "full",
      "done",
      "shown",
      "move",
      "archived",
      "cards",
    ],
  );
  if (rest.length) fail(`asks: unexpected ${rest.join(" ")}`);
  const dir = dirOf();
  if ((opts.cards || opts.topic != null) && !opts.archived) fail("--cards and --topic go with --archived");
  if (opts.archived) {
    const shown = listAsks(dir, { all: true }).filter(
      (a) => a.archived && (!opts.cards || a.card) && (opts.topic == null || a.topic === opts.topic),
    );
    console.log(opts.json ? JSON.stringify(shown, null, 2) : formatArchived(shown, nowOf()));
    return;
  }
  if (opts.move) {
    const others = Object.keys(opts).filter((k) => k !== "move" && k !== "option");
    if (others.length || opts.option.length) fail("--move takes no other option");
    return move(dir);
  }
  if (opts.pushed && opts.relayed == null) fail("--pushed goes with --relayed <id>");
  if (opts.reports && !opts.relay) fail("--reports goes with --relay");
  if (opts.shown && opts.done !== true) fail("--shown goes with --done");
  if (opts.done === true && !opts.shown) fail("--done needs an id, a list a1,a2,… or --shown");
  if (opts.done === true) {
    const ids = lastShown(dir);
    if (!ids) fail("asks --done --shown: no batch shown (asks --full records one)");
    const { lines } = dismissAsks(dir, ids, { now: nowOf() });
    clearShown(dir);
    console.log(lines.length ? lines.join("\n") : "The batch shown was empty: nothing to dismiss.");
    return;
  }
  if (opts.done != null && opts.done.includes(",")) {
    const ids = opts.done
      .split(",")
      .map((x: string) => x.trim())
      .filter(Boolean);
    console.log(dismissAsks(dir, ids, { now: nowOf() }).lines.join("\n"));
    return;
  }
  if (opts.done != null) {
    const a = dismissAsk(dir, opts.done, { now: nowOf() });
    console.log(`${a.id} dismissed`);
    return;
  }
  if (opts.full || opts.show != null) return review(dir, opts.show);
  if (opts.relayed != null) {
    const a = markRelayed(dir, opts.relayed, { pushed: Boolean(opts.pushed) });
    console.log(`${a.id} relayed${a.pushedAt && opts.pushed ? " and pushed" : ""}`);
    return;
  }
  if (opts["to-user"] != null) {
    const { handed, ask: a } = handToUser(dir, opts["to-user"]);
    console.log(
      handed
        ? `${a.id} handed to the user: the next relay or fallback takes it`
        : `${a.id} not handed: ${awaitsAnswer(a) ? "it isn't held for the tender or the coordinator" : "it awaits no answer"}`,
    );
    return;
  }
  if (opts["to-coordinator"] != null) return toCoordinator(dir, opts["to-coordinator"]);
  if (opts["go-between"]) {
    console.log(goBetweenAttending(dir, gatherSessions(dir, ["backlog"])) ? "live" : "none");
    return;
  }
  if (opts.watch) return watch(dir);
  if (opts.tidy) {
    const { expired, archived, marked } = tidyAsks(dir, {
      now: nowOf(),
      ...(await tidyFacts(factsPaths(dir).main)),
      reportDays: daysOf("RISA_ASK_REPORT_DAYS", REPORT_DAYS),
      archiveDays: daysOf("RISA_ASK_ARCHIVE_DAYS", ARCHIVE_DAYS),
      relayMin: minutesOf("RISA_ASK_RELAY_MIN", RELAY_MIN),
    });
    const ids = (l: any[]) => l.map((a) => a.id);
    if (opts.json)
      console.log(JSON.stringify({ expired: ids(expired), archived: ids(archived), marked }, null, 2));
    else if (!expired.length && !archived.length && !marked.length) console.log("Nothing to tidy.");
    else
      console.log(
        `Tidied: ${expired.length} reports expired (${ids(expired).join(", ")}), ${archived.length} asks archived (${ids(archived).join(", ")}), ${marked.length} questions marked as needing you (${marked.join(", ")}).`,
      );
    return;
  }
  if (opts.relay) {
    const now = nowOf();
    const facts = await gatherFacts(dir);
    const gb = facts.sessions?.find((s) => s.name === "backlog" && s.kind === "backlog" && s.live);
    const promptAt = gb
      ? lastPrompt(factsPaths(dir).heartbeatDir, [{ name: gb.name, pid: Number(gb.pid) }])
      : null;
    const plan = relayPlan(listAsks(dir), { ...facts, promptAt }, now, {
      idleMin: minutesOf("RISA_ASK_IDLE_MIN", IDLE_MIN),
      tenderMin: tenderMinutes(),
      coordinatorMin: coordinatorMinutes(),
      label: (a) => askerLabel(dir, a.session),
    });
    console.log(
      opts.json ? JSON.stringify(plan, null, 2) : formatRelay(plan, now, { reports: Boolean(opts.reports) }),
    );
    return;
  }
  const open = listAsks(dir);
  const now = nowOf();
  if (opts.short) {
    console.log(formatAsksShort(open, now));
    return;
  }
  const ranked = rankAsks(open, await gatherFacts(dir));
  // --json keeps the store's order (oldest first), each ask carrying its urgency and reasons.
  if (opts.json) {
    const of = new Map(ranked.map((a) => [a.id, a]));
    console.log(
      JSON.stringify(
        open.map((a) => of.get(a.id)),
        null,
        2,
      ),
    );
  } else console.log(formatAsks(ranked, now));
}

/**
 * `asks --full` and `asks --show <id>` (RISA-1703): leave out the reports the state has moved
 * past (asks.ts movedPastWhy, the tidy's own judgment over its facts, writing nothing) and
 * say how many; --full shows the rest grouped (formatReview) and records their ids for
 * `asks --done --shown`, --show prints the one ask in full.
 */
async function review(dir: string, id: string | undefined) {
  const now = nowOf();
  const all = listAsks(dir, { all: true });
  const past = {
    now,
    days: daysOf("RISA_ASK_REPORT_DAYS", REPORT_DAYS),
    ...(await tidyFacts(factsPaths(dir).main)),
  };
  if (id != null) {
    const a = getAsk(dir, id);
    if (!a) fail(`no ask ${id}`);
    const why = movedPastWhy(a, all, past);
    console.log(
      why
        ? `${a.id} left out (1 left out): the state has moved past it (${why}).`
        : `${formatAsk(a, now)}${answeredLine(a, now)}${a.doneAt && !a.answeredAt ? `\n    (dismissed ${age(a.doneAt, now)} ago)` : ""}${a.archived ? "\n    (archived)" : ""}`,
    );
    return;
  }
  const open = listAsks(dir);
  const kept = open.filter((a) => !movedPastWhy(a, all, past));
  const ranked = rankAsks(kept, await gatherFacts(dir));
  recordShown(
    dir,
    ranked.map((a) => a.id),
    { now },
  );
  console.log(formatReview(ranked, now, { left: open.length - kept.length }));
}

/**
 * `asks --watch`: asks/asks-listen.ts watchAsks with this command's own helpers (exit 0 once it
 * prints).
 */
async function watch(dir: string) {
  process.exitCode = await watchAsks(dir, {
    print: console.log,
    sessions: gatherSessions,
    relayMin: minutesOf("RISA_ASK_RELAY_MIN", RELAY_MIN),
    tenderMin: tenderMinutes(),
    coordinatorMin: coordinatorMinutes(),
  });
}

/**
 * `asks --to-coordinator <id>`: with a coordinator live (coordinatorLiveIn on the sessions
 * folder), hands the question on (asks.ts handToCoordinator) and, when handed, puts one
 * message opening "The tender: " in the project's own mailbox, from the project and machine
 * names `message`'s send uses. One line either way; with none live, exit 1 naming
 * `asks --to-user`, nothing changed.
 */
async function toCoordinator(dir: string, id: string) {
  const { sessionsDir, main } = factsPaths(dir);
  if (!coordinatorLiveIn(sessionsDir))
    fail(
      `${id} not handed: no coordinator is live. Pass it to the user: ${toolCmd.prd} asks --to-user ${id}`,
    );
  const now = nowOf();
  const { handed, ask: a } = handToCoordinator(dir, id, { now });
  if (!handed) {
    const why = !awaitsAnswer(a)
      ? "it awaits no answer"
      : a.for === "coordinator"
        ? "it is the coordinator's already"
        : "it isn't held for the tender";
    console.log(`${a.id} not handed: ${why}`);
    return;
  }
  const until = new Date(relayFrom(a, tenderMinutes(), coordinatorMinutes())).toISOString();
  // Loaded here alone: peers.ts and home.ts read the inbox store's module (backlog/), which
  // filing an ask never needs (a fixture copying loops/ alone, or a list of it, has none).
  const { storeNameOf } = await import("../fleet/peers.ts");
  const { machineName } = await import("../fleet/home.ts");
  const { MAX_TEXT, ownMailbox } = await import("./messages.ts");
  const { deliverLocal } = await import("./message.ts");
  const project = storeNameOf(loadConfig().config);
  deliverLocal(
    ownMailbox(main),
    {
      from: { project, machine: machineName(), session: "tender" },
      to: project,
      text: handOverText(a, until, MAX_TEXT),
      now,
    },
    { env: process.env },
  );
  console.log(`${a.id} handed to the coordinator: it reaches the user by itself at ${clock(until)}`);
}

/**
 * The hand-over message: opens "The tender: ", names the ask, its session and question,
 * its options, both ways out and when it reaches the user by itself (UNTIL); the question
 * is cut so the whole fits MAX (messages.ts MAX_TEXT).
 */
function handOverText(a: any, until: string, max: number) {
  const text = (question: string) =>
    `The tender: I hand you ${a.id} (${a.topic}${a.session ? `, from ${a.session}` : ""}): ${question}` +
    (a.options.length
      ? ` Options: ${a.options.map((o: string, i: number) => `${i + 1}. ${o}`).join("; ")}.`
      : "") +
    ` Answer it with ${toolCmd.prd} answer ${a.id} "<option>" --settled, or pass it to the user with ${toolCmd.prd} asks --to-user ${a.id}.` +
    ` Left alone, it reaches the user by itself at ${clock(until)}.`;
  const room = max - text("").length;
  const full = text(shorten(a.text, Math.max(40, room)));
  // Options too long to leave the question room: the tail is cut, the opening kept.
  return full.length <= max ? full : headOf(full, max - 1) + "…";
}

/** An asker's push label (as pushLabel, but for a session named by the ask): "" without one. */
function askerLabel(dir: string, session: string | null) {
  if (!session || DISPATCHER_SESSIONS.includes(session)) return "";
  let record = null;
  try {
    record = readRecord(factsPaths(dir).sessionsDir, session);
  } catch {
    // not a session name, or no records folder
  }
  const kind = record?.kind || KIND_OF_NAME.find(([re]) => re.test(session))?.[1];
  if (!kind) return "";
  const lab = sessionLabel(
    {
      name: session,
      kind,
      remote: record?.remote ?? null,
      by: record?.by ?? null,
      role: record?.role ?? null,
    },
    machineFlavor(),
  );
  return lab ? `${lab} · ` : "";
}

/**
 * `asks --move` (fleet-state-3): the folder's asks to the hub, or a moved folder's strays
 * (asks/asks-import.ts moveAsks); one line, then one per thing to restart. Refused: exit 1.
 */
async function move(dir: string) {
  const { moveAsks } = await import("./asks-import.ts");
  const r = moveAsks(dir, { env: process.env }) as Extract<MoveResult, { moved: boolean }> & {
    refused?: string;
  };
  if ("refused" in r) {
    console.log(`asks: not moved: ${r.refused}`);
    process.exit(1);
  }
  const ids = r.renumbered.map((x) => `${x.from} now ${x.to}`);
  const tail = ids.length ? ` (${ids.join(", ")})` : "";
  if (r.moved) console.log(`asks: moved to the hub (${[`${r.imported} open`, ...ids].join(", ")})`);
  else if (r.strays) console.log(`asks: moved ${r.strays} stray file(s) to the hub${tail}`);
  else console.log("asks: already on the hub");
  for (const x of r.restart) console.log(x.line);
}

/** The caller's role from its session name: "coordinator", "backlog", else null (unknown). */
const callerRole = (name: string | undefined) =>
  name === COORDINATOR ? "coordinator" : name && /^backlog(-|$)/.test(name) ? "backlog" : null;

/**
 * `answer <id> <option…> [--settled]`: --settled is a triager's settle (asks.ts answerAsk's
 * `settled`), refused on a question marked as needing the user.
 */
function answer(argv: string[]) {
  const settled = argv.includes("--settled");
  const [id, ...words] = argv.filter((w) => w !== "--settled");
  if (!id || !words.length) fail(`usage: ${toolCmd.prd} answer <id> <option number or text> [--settled]`);
  const a = answerAsk(dirOf(), id, words.join(" "), {
    now: nowOf(),
    ...(settled ? { settled, by: callerRole(process.env.RISA_SESSION_NAME) } : {}),
  });
  console.log(`${a.id} ${settled ? "settled" : "answered"}: ${a.answer}`);
}

const [cmd, ...argv] = process.argv.slice(2);
try {
  if (cmd === "ask") await ask(argv);
  else if (cmd === "asks") await asks(argv);
  else if (cmd === "answer") answer(argv);
  else fail(`ask.mjs: unknown command ${cmd ?? ""} (ask, asks, answer)`);
} catch (e) {
  if (e instanceof AskError || e instanceof SkepticError) fail(e.message);
  // A hub out of reach or too old ends in one line, not a trace (`asks` adds the asks queued here).
  if (hubOut(e)) fail(`${(e as Error).message}${cmd === "asks" ? queuedHere() : ""}`);
  throw e;
}

/** `asks`' tail to a hub-out line: how many asks wait in this folder's queue. */
function queuedHere() {
  const dir = process.env.RISA_ASKS_DIR;
  const n = dir ? queueEntries(dir).filter((x) => !x.hubId && x.refused == null).length : 0;
  return ` (${n} ${n === 1 ? "ask" : "asks"} queued here, filed when it is back)`;
}
