#!/usr/bin/env node
// ask | asks | answer: the asks queue's command line (the store is attention's).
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
//       --unanswered                  put to the user in text by this session, which talks to them, and not
//                                     answered: filed at once, with no skeptic (RISA-6079)
//   ask … --waits --card [--no-wait] [--replaces <id>]  file a question as its topic's card (needs --topic; not with
//                                     --report, --decided or --defaults): the record gets `card: true`;
//                                     --no-wait (a no-card-wait row) adds `unwaited: true`;
//                                     refused while the topic's card waits or was answered
//                                     with a go, unless its row is flagged `replan`;
//                                     --replaces <id>: a redraft, filed in the place of the
//                                     waiting card <id>, which is dismissed (RISA-5113), or of one
//                                     answered in the user's own words, which keeps its answer
//   ask --decided --skeptic <id> --topic <t> --question <text> --option <a>… --chose <a|n>
//                                     file what a skeptic decided: settled, never pushed, listed
//                                     under "decided for you"
//   ask --topic <t> --report <text> [--unless-same | --once <key>]          file a report;
//                                     --unless-same files nothing when this machine's newest report
//                                     on the topic and session not expired by age (open, or dismissed
//                                     by the user) has the same text: it prints that one's id;
//                                     --once: a report the project has under KEY already, a dismissed
//                                     one too, is printed in its place, whoever filed it (RISA-5453)
//   ask --wait <id> [--timeout <s>]   print the answer once there is one (exit 0); 75 at the timeout.
//                                     It applies a due default (then says so on a second line).
//                                     Exit 76: the go-between hasn't relayed it within
//                                     RISA_ASK_RELAY_MIN (10) minutes (attention's relayOverdue) and
//                                     the asker's record isn't headless: it marks the ask
//                                     `push: "asker"` and `pushedAt` (under the lock), prints
//                                     "Now send a PushNotification: …" and "Then run --wait <id>
//                                     again."; the next --wait waits on. A headless asker's never
//                                     exits 76 (the dispatcher pushes for it)
//   asks [--json]                     the open asks, ranked (ask-list.ts rankAsks): questions by
//                                     urgency (its --blocks, raised to now when its asker is a
//                                     live PRD session, runs ask --wait on it, or a registry row is
//                                     after its topic), then by how many reasons raised it, then
//                                     oldest first, each with its urgency and reasons (a
//                                     defaulting one with its countdown); then reports; then the
//                                     ones decided for you until dismissed. The facts come from
//                                     the asks folder (facts-paths.ts): the sessions folder,
//                                     the process table and the main checkout's backlog registry,
//                                     each optional. --json lists oldest first, each ask with
//                                     its urgency and reasons
//   asks --short                      one line: open questions, oldest first, and counts
//   asks --tidy [--json]              the tidy (attention/tidy.ts tidyAsks), as the dispatcher's tick runs
//                                     it: reports filed over RISA_ASK_REPORT_DAYS (2) days ago,
//                                     or on a done topic (a registry row flagged done, or an
//                                     archived one; never `upstream`), expire (dismissed,
//                                     `expired: true`), and so does an orchestrator's landing
//                                     report once its wave is in the trunk (tidy.ts
//                                     isLandedReport: the commit it names is an ancestor of the
//                                     trunk; naming none, over a day old on a done or idle
//                                     topic; marked `landed: true`), and answered or
//                                     dismissed asks over RISA_ASK_ARCHIVE_DAYS (1) day old move to
//                                     the archive (read-only, still found by id), and each question
//                                     whose relay is RISA_ASK_RELAY_MIN (10) minutes overdue is
//                                     marked as needing the user (tidy.ts markOverdue). Prints one
//                                     line (--json: { expired, archived, marked } as id lists); exit 0
//   asks --full                       the review (RISA-1703): the listed asks, ranked, each
//                                     report's text in full, leaving out the reports the state
//                                     has moved past (attention/tidy.ts movedPastWhy: the tidy's isExpired,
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
//                                     answer (ask-text.ts formatArchived; RISA-2333): --cards only
//                                     cards, --topic only that topic's; --json in full
//   asks --done <id>                  dismiss one (a read report, a question no longer needed)
//   asks --done a1,a2,…               dismiss each (under its lock), one line per id: a missing or
//                                     already-dismissed one says so and the rest go on
//   asks --done --shown               dismiss the batch --full last showed, as a list
//   asks --go-between                 `live` while the main backlog session's record (`backlog`,
//                                     kind backlog) is live and, its heartbeat known, its
//                                     `asks --watch` runs, else `none`: whether to file or ask
//                                     in the tab
//   asks --relay [--reports] [--json] the go-between's list (attention's relayPlan): the awaiting
//                                     questions not yet relayed, ranked, each in full with its
//                                     urgency, reasons, verdict and push yes or no (yes: judged
//                                     `now`, or unjudged past its time and blocking now, a
//                                     go-between took it, nobody pushed it, and the go-between's
//                                     user typed nothing in RISA_ASK_IDLE_MIN (10) minutes; with
//                                     its push line); then one line counting the reports (and the
//                                     stale ones). --reports: the reports as a digest instead.
//                                     --json: { questions, reports } in full, each question's
//                                     `push` a boolean and `pushLine` the line to send (null when
//                                     not pushed)
//   asks --relayed <id> [--pushed]    mark a question relayed (and pushed), under its lock
//   asks --now <ids> | --later <ids>  the main backlog session's verdict on open questions, cards too (attention's
//                                     setVerdict): the user is shown and pushed one judged `now`, and finds one
//                                     judged `later` in the full list. The newest counts. One nobody judged is shown
//                                     10 minutes after its filing, 2 when it blocks now, at once when no backlog
//                                     session was live to take it (`showAt`). Any other session is refused
//   asks --to-user <id>               the tender (or the coordinator) hands a question held for it
//                                     to the user: drops its `for` under the lock (attention's
//                                     handToUser), so the next relay or fallback takes it at once
//   asks --to-coordinator <id>        the tender hands a question held for it to a live
//                                     coordinator (attention's handToCoordinator: `for: "coordinator"`
//                                     and `handedAt`), held for it RISA_COORDINATOR_MIN (15)
//                                     minutes (attention's heldFor), and puts one message in the
//                                     project's own mailbox opening "The tender: ": the id, its
//                                     session and question, `answer <id> "<option>" --settled`, `asks
//                                     --to-user <id>` and when it reaches the user by itself.
//                                     One line either way. No coordinator live: exit 1, nothing
//                                     changed, naming `asks --to-user <id>`
//   asks --watch                      wait (polling every RISA_ASK_POLL seconds; on the hub,
//                                     woken by the asks channel, attention/listen.ts) and exit 0
//                                     printing the ids of awaiting, unrelayed questions filed since
//                                     it started (one held for the tender or the coordinator counts
//                                     once it no longer is), or whose relay turned overdue; never
//                                     on a timer. One filed since the last watch exited 0 (in the
//                                     gap before this one started) is printed at once (RISA-1787)
//   In a backlog chat of the main project (agent-roles-2, shared-asks.ts), `--show`, `--relayed`, `--done` and
//                                     `answer` take `<project>/<id>` too, an ask of a project that shares the
//                                     chat (its `backlog.shared`); the main one's --relay, --short and --watch bring
//                                     those projects' asks as well, each under that name (in --json: its
//                                     `project`, and `unread` for a project that couldn't be read)
//   answer <id> <option number or text…> [--said "<the user's words>" | --order <p-id>]   (refused on a
//                                     defaulted ask); from a session, a question that is the user's (marked, a
//                                     card, one that waits) needs what they said or a standing order of theirs in
//                                     the ledger that holds here (answer-word.ts), and the ask keeps it; one
//                                     answered on an order is listed as decided for you, and no order approves a
//                                     card. The user's own terminal needs neither, nor the session that accepts
//                                     cards in away mode, nor the tender's close-out of an idle lane
//   answer <id> <option number or text…> --settled
//                                     a triager settles it (`settled: true`, listed as decided for
//                                     you), refused on a question marked as needing the user, save
//                                     the dispatcher's stuck and context ones, which the coordinator
//                                     settles (and the backlog session while a coordinator is live).
//                                     In away mode a card takes the answer of the session named to
//                                     accept cards alone (away-answer.ts)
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
// and only this line), save the watchdog's usage notice (attention's, notice: true). A question from a headless session (RISA-438: the record of
// RISA_SESSION_NAME, else of --session, is marked headless) has no tool to push with:
// it is filed with `push: "dispatcher"` and prints "Headless session: the dispatcher
// pushes this question; nothing to send." in place of that line (the dispatcher's tick
// sends it through its helper, attention's toPush); a report or a decided one is as
// for any session. While a go-between is live (coordinator-live.ts whoIsLive, over the
// sessions folder of factsPaths) and, when its heartbeat is known, keeps its `asks --watch`
// running in the background (goBetweenAttending: one without its watch counts as none,
// RISA-2218), a tab session's question is filed `push: "go-between"`
// and prints "The backlog session relays it to the user: send no PushNotification unless a wait on it prints one." in
// place of the push line or the headless one; a headless or ended asker's question the
// go-between doesn't relay in RISA_ASK_RELAY_MIN minutes, or whose go-between has gone,
// the dispatcher's tick pushes (attention's fallbackPushes). While a coordinator is live, a
// question filed with --session dispatch-stuck or dispatch-context (RISA-5231; never one about the
// coordinator itself) gets `for: "coordinator"`, is filed `push: "go-between"`, prints "The coordinator
// takes it: send no PushNotification.", shows no notification and goes to its mailbox: held for it
// RISA_COORDINATOR_MIN (15) minutes from its filing, then the user's as any other, at once when it dies.
// With none, while a tender is live (coordinator-live.ts
// tenderLiveIn) a question filed with --session dispatch-stuck (the dispatcher's stall
// session) gets `for: "tender"`, is filed `push: "go-between"` whether or not a go-between
// is live, and prints "The tender takes it: send no PushNotification." in place of the push
// line: it is held for the tender RISA_TENDER_MIN (30) minutes (attention's heldFor),
// neither relayed nor pushed, unless the tender hands it over (asks --to-user) or dies first.
// The tender may hand it on to a live coordinator (asks --to-coordinator): held for it
// RISA_COORDINATOR_MIN (15) minutes from the hand-over, then the user's as above.
// Either kind, save one filed for the coordinator, also shows a desktop notification
// (the host layer, host.ts, when osascript or notify-send is on the PATH), and runs `$RISA_ASK_NOTIFY <id> <kind>
// <topic> <text>` when that is set (a command line, run by sh), each bounded by
// RISA_ASK_NOTIFY_TIMEOUT seconds (default 10); either one failing is only
// a warning. `--wait` polls every RISA_ASK_POLL seconds (default 2); with the folder on the
// hub it wakes on the asks channel instead, checking at least every SAFETY_SEC (60) seconds
// (attention/listen.ts, which holds both loops).
//
// RISA_CLOCK_FILE (tests, and the dispatcher's own under test): a file
// holding epoch seconds that `ask` files at, `answer` and `asks --done` stamp, and `asks`
// lists (and tidies) from, so a countdown or an age reads from a fixed now; `--wait` keeps
// the real clock.
import {
  AskError,
  answerAsk,
  askNamed,
  getAsk,
  hubOut,
  noOrderOn,
  queueEntries,
  resolveReply,
  waitAsk,
} from "../attention/door.ts";
import type { Ask, AsksAt, Word } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import { kindOfName } from "../roles/door.ts";
import { COORDINATOR, callerIdentity, factsPaths } from "../sessions/door.ts";
import type { ProjectSession } from "../sessions/door.ts";
import { WordRefusal, checkOrder, noOrderThere, wordIn } from "./answer-word.ts";
import { dirOf, fail, nowOf } from "./ask-args.ts";
import { askerHeadless, pushLabel, whoIsLiveIn, windowsOf } from "./ask-facts.ts";
import { asks } from "./asks-front.ts";
import { AwayRefusal, awayMarks } from "./away-answer.ts";
import { answerAt, keepsWordIn } from "./shared-asks.ts";

/** `ask --wait`: attention/listen.ts waitAsk with this command's own helpers. */
async function wait(dir: string, id: string, timeout: string | undefined) {
  // Handled, a signal waits for the event loop, so it never falls between the mark that this
  // wait pushes the question and the push line it prints (the one wait stops it so, RISA-4702).
  process.once("SIGTERM", () => process.stdout.write("", () => process.exit(143)));
  const { askWaitCommand } = await import("./card-facts.ts");
  process.exitCode = await waitAsk(dir, id, {
    timeout,
    fail,
    print: console.log,
    headless: askerHeadless,
    label: pushLabel,
    waitLine: askWaitCommand,
    windows: windowsOf(),
  });
}

/** The caller's role from its session name: "coordinator", "backlog", else null (unknown). */
const callerRole = (name: string | undefined) =>
  name === COORDINATOR ? "coordinator" : name && kindOfName(name) === "backlog" ? "backlog" : null;

/** Who answers, by callerIdentity: null in the user's own terminal. Not told, nothing is answered. */
function answering(main: string): string | null {
  try {
    return callerIdentity(main, process.env);
  } catch (e) {
    return fail(`${e instanceof Error ? e.message : String(e)}; nothing was answered`);
  }
}

/** Whether ANSWER ends an idle lane. The dispatcher's door loads for this alone, never as an ask starts. */
const endsIdleLane = async (answer: string) =>
  answer === (await import("../dispatch/door.ts")).STUCK_IDLE_OPTIONS[0];

/**
 * `answer <id> <option…> [--said "<words>" | --order <p-id>]`, or `--settled`: from a session, the user's question
 * takes the user's word (answerAsk, `word`). --settled is a triager's settle (attention's answerAsk,
 * `settled`), refused on a question marked as needing the user, save the dispatcher's stuck and context
 * ones from the coordinator, or from the backlog session while a coordinator is live.
 */
async function answer(argv: string[]) {
  const { word, rest } = wordIn(argv);
  const settled = rest.includes("--settled");
  const [named, ...words] = rest.filter((w) => w !== "--settled");
  if (!named || !words.length)
    fail(
      `usage: ${toolCmd.prd} answer <id> <option number or text> [--said "<the user's words>" | --order <p-id> | --settled]`,
    );
  if (word && settled) fail("--settled is a triager's own: it goes with neither --said nor --order");
  const dir = dirOf();
  const { at, id } = answerAt(named, settled, { dir });
  const { main } = factsPaths(dir);
  const session = settled ? null : answering(main);
  const by = callerRole(process.env.RISA_SESSION_NAME);
  const coordinated = settled && (by === "coordinator" || (by === "backlog" && whoIsLiveIn(dir).coordinator));
  const reply = words.join(" ");
  const ask = getAsk(at, id);
  const picked = ask ? resolveReply(ask.options, reply.trim()) : reply;
  const project = typeof at === "string" ? null : at.project;
  if (word && "order" in word) {
    const orderless = noOrderOn(askNamed(at, id), ask?.card === true, picked);
    if (orderless) fail(orderless);
    // Written on its own ask, where an older release would read it as the user's own answer.
    if (project && !keepsWordIn(project)) fail(noOrderThere(askNamed(at, id)));
  }
  await checkOrder(word, { project });
  // The marks of a session's answer in away mode, in another project's queue too; a card not its to answer is refused here.
  const marks = ask
    ? awayMarks({
        main,
        env: process.env,
        card: ask.card === true,
        answer: picked,
        said: word !== null && "said" in word,
      })
    : {};
  // A settle is never filed as an acceptance: answerAsk refuses it on a card, as with away mode off (RISA-5823).
  if (
    ask &&
    marks.acceptedBy &&
    !settled &&
    (await acceptQueued(main, at, ask, reply, marks.acceptedBy, word))
  )
    return;
  const a = answerAsk(at, id, reply, {
    now: nowOf(),
    ...marks,
    session,
    word,
    closeOut: session !== null && kindOfName(session) === "tender" && (await endsIdleLane(picked)),
    ...(settled ? { settled, by, coordinated } : {}),
  });
  const how = settled ? "settled" : marks.acceptedBy ? "accepted" : "answered";
  console.log(`${askNamed(at, a.id)} ${how}: ${a.answer}`);
}

/**
 * Files the acceptance of card ASK, kept at AT, where the user's own answers to its project wait, and says so; false:
 * nowhere, in a project with no inbox store.
 */
async function acceptQueued(
  main: string,
  at: AsksAt,
  ask: Ask,
  reply: string,
  by: ProjectSession,
  word: Word | null,
): Promise<boolean> {
  const { fileAcceptance } = await import("./fleet-verbs.ts");
  const { FleetError } = await import("./fleet-view.ts");
  const name = askNamed(at, ask.id);
  try {
    const project = typeof at === "string" ? null : at.project;
    const n = fileAcceptance({ main, env: process.env }, ask, reply, {
      acceptedBy: by,
      word,
      other: project,
    });
    if (n === null) return false;
    const words = resolveReply(ask.options, reply.trim());
    console.log(`${name} accepted: ${words} (entry ${n}: the dispatcher applies it within about a tick)`);
    return true;
  } catch (e) {
    if (e instanceof FleetError) fail(`${name}: ${e.message}`);
    throw e;
  }
}

/** `ask`: filing loads the review's, landing's and planning's rules, which a list or an answer never asks (RISA-5323). */
async function ask(argv: string[]) {
  const { SkepticError } = await import("../review/door.ts");
  const { fileAsk } = await import("./ask-filing.ts");
  try {
    await fileAsk(argv, wait);
  } catch (e) {
    if (e instanceof SkepticError) fail(e.message);
    throw e;
  }
}

const [cmd, ...argv] = process.argv.slice(2);
try {
  if (cmd === "ask") await ask(argv);
  else if (cmd === "asks") await asks(argv);
  else if (cmd === "answer") await answer(argv);
  else fail(`ask.mjs: unknown command ${cmd ?? ""} (ask, asks, answer)`);
} catch (e) {
  if (e instanceof AskError || e instanceof AwayRefusal || e instanceof WordRefusal) fail(e.message);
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
