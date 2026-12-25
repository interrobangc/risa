// loops/dispatch/main.ts (moved from loops/dispatch.mjs): the front, each command in its order; --help prints lines 2 to 33.
// dispatch: the dispatcher. Started once in a terminal tab of its own
// and left there; every tick it gathers the facts, asks the pick
// (scheduling/pick.ts) for one action and does it, then logs the action and
// why it passed every other topic over.
//
//   dispatch [--every <seconds>]   tick every SECONDS (default 60) until stopped
//   dispatch --once [--json]       one tick, then exit; --json prints its result as fields
//   dispatch --dry-run [--json]    one tick's pick, printed: writes and opens nothing
//   dispatch --pause [<why>]       the running dispatcher (and any later one) does nothing
//   dispatch --pause --until <id> [<why>]   the same, lifted by the first tick that finds ID in a
//                                           shipped release (the hub's `releases` records): it
//                                           logs `pause lifted: <id> is in v<x>` and files a
//                                           report; a down hub keeps the pause (scheduling/pause.ts)
//   dispatch --resume              undo --pause
//                                           (--pause and --resume take --project <name>: another
//                                           project, by its digest on the hub; scheduling/pause-command.ts)
//   dispatch --stop                end the running dispatcher (TERM; waits
//                                           RISA_DISPATCH_STOP_SECS, 10, for it to go)
//   dispatch --restart [--every <s>] stop it as --stop does (waiting 180 s, a tick's length), then start one through the tool's
//                                           command (its current release) as a detached process (no
//                                           terminal; its output in .loops/.dispatch.log), keeping
//                                           its --every and keep-alive state; none running: starts one.
//                                           With the dispatcher service installed (autostart install),
//                                           it, and a plain start, reload the service instead
//   dispatch --cap <n>|default     the PRD cap (lanes), read every tick: running PRDs finish
//   dispatch --allow <topic>|none  between the drain line and the stop, TOPIC still starts, plans,
//                                           reopens and resumes (read every tick; scheduling's drainHolds)
//   dispatch --wave-min <n>|default  the wave minimum (wave-min.ts, RISA-1658), read every tick: a
//                                           non-urgent fixes topic starts, or cuts its next wave, only
//                                           with N waiting
//   dispatch --wave-go <topic> --by user|coordinator --why <text>   one wave of TOPIC below the
//                                           wave minimum, logged with who and why; --wave-go <topic>
//                                           none takes it back
//
// The actions:
//   - start: `commands/new.sh prd <topic>`, then a managed, run-through orchestrator
//     (session.sh prd-<t> --auto --managed, prompt.sh orchestrator <t> --auto)
//     as a background session;
//   - plan: `commands/new.sh plan <topic>`, then a managed, run-through planner
//     (session.sh plan-<t> --auto --managed, --model opus or fable for a `design-fable` row, prompt.sh plan <t>
//     --auto) the same way; no item ids: the prompt reads the topic's items;
//   - a start or plan of a kind the machine config's `headless` lists (machine.ts
//     headlessKinds; RISA-438): the same line with --headless after --managed, run by the
//     tick itself (bash -c, from the main checkout; no tab): a Claude Code background
//     session (headless.ts). One that exits non-zero opens the tab line as above, its
//     line saying `headless launch failed (<why>); opened in a tab`;
//   - reopen: the opener (`open-session.sh <worktree>`), counted
//     once it launches;
//   - keep-alive (keep-alive.ts), beside the pick and outside the PRD slots:
//     a fresh managed backlog session, and the inbox session (once its folder
//     is trusted), and the tender (`open-session.sh tender`; RISA_TENDER=off keeps it
//     closed: keep-alive.ts keptKinds), through the opener when none is live, or its
//     own question after three quick deaths (an end after `risa bye` is none). RISA_KEEP_SESSIONS=off;
//   - session requests (sessions/request-decision.ts), after the keep-alive and before
//     starts: the oldest pending one opens backlog-<name>, or is refused, with a
//     notice either way. RISA_MAX_BACKLOG_SESSIONS (4);
//   - ask: a reopen question filed with `ask` (session "dispatch"),
//     then a one-shot helper session (haiku, Remote Control, in a background
//     tab) whose prompt is "send this PushNotification, then end"; a
//     helper that can't start is ignored (the ask's own desktop notification and
//     RISA_ASK_NOTIFY still fire). Its answer is acted on in a later tick:
//     "reopen again" resets the count, "hold the topic" flags the row `hold`.
// The session record (managed, auto) is written before a new session's tab
// opens, so a tab that opens but never starts is reopened like a dead session.
// An opener that fails (the tab never opened) counts as a death (RISA-4117): a reopen's
// toward MAX_REOPENS, a kept session's as a quick death, so one that keeps failing ends in
// its ask. A start's or plan's failed launch or commands/new.sh counts the same (RISA-4035,
// RISA-4460), and its worktree made on that tick is removed (commands/rm.sh); one line is
// logged and a later tick tries again, up to the ask. A failed launch whose session came up all
// the same is adopted, its worktree never removed, and a removal cut off part way is finished by
// a later tick, counting as no planner meanwhile (RISA-4610, launch-left.ts).
//
// After the keep-alive, the release cycle (release-cycle.ts, RISA-1559): a live managed tender
// or coordinator whose recorded release is below the target's (cycle-facts.ts cycleTarget: the linked release
// for an unpinned repo, else launchBin's), and whose role's prompt renders differently there, is
// ended and reopened in the background, its keep-alive entry given the start grace (a
// coordinator under a landing is left, its line saying why). Not while paused, draining, away or
// with the work switch off, and none is ended where no terminal backend can reopen it.
//
// Each tick also follows up on managed orchestrators, backlog and inbox sessions that
// stay over the context limit (dispatch-context.ts): a nudge, a defaulting
// question, the rotation. RISA_CONTEXT_NUDGE_MIN (15); RISA_CONTEXT_WATCH=off stops it.
//
// Each tick also catches a stuck managed, run-through orchestrator (dispatch-stuck.ts):
// one question per stall that never defaults ("rotate it now", the mid-wave
// rotation, or "leave it"; an idle standing topic's offers "close it out", a plain
// rotate whose standing close removes it, RISA-1124). RISA_STUCK_MIN (30), RISA_STUCK_NOTIFIED_MIN (10: a
// notification, or a reopen, with no turn after it); RISA_STUCK_WATCH=off stops it.
//
// Every RISA_PICKUP_EVERY seconds (300; `off` never), on a tick that isn't
// paused, it runs the pickup (`dev-sync`), so lines pushed to
// origin/dev reach the main checkout; a failed or refused one logs one line and
// the tick carries on.
//
// Every TIDY_EVERY_MS (one hour), on a tick that does nothing else (and isn't
// paused), it starts `tidy --yes` beside the ticks (step-tidy.ts). It needs no terminal: every session it opens is a
// background one.
//
// Each tick first takes the drain decision (scheduling/drain-rules.ts) from the usage readings
// (usage's readings, .loops/.usage/), at the lines read from the machine config each tick (its
// `usage`, so an edit counts at the next tick; RISA-1402): draining (98% of the 5-hour
// window or 99% of the weekly by default; RISA_USAGE_DRAIN overrides both) holds starts,
// plans, reopens and the keep-alive (--resume doesn't override it; --allow <topic> lets that
// one topic start, plan, reopen and resume, .loops/.drain-allow); limited
// (99.5% of either window by default, RISA_USAGE_STOP overriding both; overage; or a
// session stopped on a limit) also ends
// each managed prd or plan session not running a landing (marked stalled; KILL a tick
// later if it ignored TERM), files one report naming the live hand-opened, backlog and
// inbox ones (never ended), and opens no
// claude at all (a headless record, RISA-438, is ended by `headless.ts stop <name>`, never
// a signal to its pid, here, at the account swap's end and at the end before a resume; a
// tab record is signalled as before): no helper, session request, context or stuck follow-up. An
// unknown reading never drains; with a session live past RISA_USAGE_STALE_MIN,
// it files one report per incident. RISA_USAGE_WATCH=off turns it off.
// With the machine config's `accounts`, the drain judges the current account (the account state,
// the one new sessions open on), never the dispatcher's own environment's. After an account
// swap (its state file, scheduling's swapActions), a managed orchestrator or planner still on
// the old account holds the pick as draining; past RISA_SWAP_GRACE_MIN (15) it is ended
// (a landing first finishes), marked stalled `swap`, and the resume reopens it at once on
// the current account; backlog, inbox and hand-opened ones get one report per swap.
//
// Then, after the drain's actions, the job tick (jobs/tick.ts, RISA-1202): `node job.ts tick`
// in the main checkout (--dry-run on a dry tick), paused or not:
// a waiting job whose runner is gone and a lost `--rearm` one are re-armed,
// another lost one reported once. Each line it prints is logged
// as `jobs: <line>`; a failure is one line, and the tick carries on.
//
// Right after it, the lander tick (fix-lander): `node commands/lander-front.ts tick --drain <state>` of this
// release, never on a paused tick nor in the outage tick, with 90 seconds of its own; each line
// logged as `lander: <line>`, a failure or a timeout one line. With no lander marker and no
// session record marked `running` it prints nothing. A lander topic's orchestrator marked
// `open` (its wave done) is reopened once, uncounted (scheduling/pick.ts rule 2), its record set
// `lander=opened` as it is taken.
//
// Then, before the pick, the resume after a limit (resume-decision.ts): each managed orchestrator
// or planner marked stalled whose reset has passed is claimed (its mark cleared), so the
// pick never counts it as a death; a live one is ended (TERM, KILL a tick later), and a
// dead one reopened through the opener with --continue and the carry-on prompt
// (open-session.sh --carry-on), one per tick, taking the tick's action, never counted
// toward the reopen limit. Never while paused, draining or limited, during a prd
// command or with a landing marker; a hand-opened session's mark is only reported.
// It runs after the home step and the claims read: away from the home with placement on,
// it takes only this machine's claimed lanes' marks, claims and sessions (prd-<topic> and
// plan-<topic>), leaving every other mark and claim as it was for their home (RISA-1220).
//
// After the pick, the finish of a landed topic (finish.ts, step-finish.ts): a non-standing
// topic landed in the trunk (landedTopics or landedWithCode) with a worktree, a slot or a
// row not done left. A merged topic with a slice or an item left is running, not finished
// (RISA-1248), and rule 8's landed facts leave out one with an item left, so it's reopened.
// The first in row order whose decision acts (ends its idle recorded
// sessions, runs rm, files one report) or reports (once per topic, reasons and tip:
// .dispatch.json `finish.reported`). Never while paused or draining; --dry-run prints
// `finish: would …`.
//
// Then the dead lanes (dead-lane.ts, deadLaneStep; RISA-4392): a prd/ worktree whose orchestrator
// is gone, with no reopen, resume or ask to come (the pick's `down` reasons), holds its lane and
// its fleet claim. One still so after DEAD_LANE_MIN (30) minutes is told once to the
// coordinator's mailbox, with the line that clears it. State: .dispatch.json `deadLanes`.
//
// Then the land-idle backstop (land-idle.ts, step-land-idle.ts): a managed live prd-<topic>
// session of a standing topic, or one flagged replan, that landed after it started, has no
// rotate event since, and sat idle RISA_LAND_IDLE_MIN (10) minutes with nothing runnable
// gets one report (session `land-idle`); idle for twice that, the dispatcher runs
// `rotate.sh <topic>` from the main checkout and reports its first line; a failed rotate is
// reported once. State: .dispatch.json `landIdle`, one entry per topic keyed by the landing.
// While the project's home is another machine's the reports still go, but nothing rotates:
// `land-idle: <session> isn't rotated here: <why>`, once per reason, as the context and
// stuck watchers say it. Never while paused or draining; --dry-run prints `land-idle: would …`.
//
// Between ticks (never mid-tick) it compares the hash of its code (codeHash: the
// non-test .mjs files of loops/ and backlog/, hashed at its start) with its target's
// (staleness): a dispatcher run from a checkout targets that checkout, which a landing
// or the pickup changes; one run from a release install (~/.risa/releases/<tag>, or
// the folder the `risa` link resolved to at its start) targets the folder `risa` now
// points to (`risa --root`: bin/risa's own resolution), so a new install moves it
// (RISA-981). Changed, it logs one line and re-execs (process.execve: the same pid,
// tab and lock) on the target's dispatch.mjs, so it never runs old code past one tick
// (B-809). Its launches don't wait for that: each start, plan, reopen, resume,
// keep-alive, requested session and rotate runs the scripts of the release the project
// pins at launch time (launchBin, fleet/pin.ts's pinTarget), so a pin moved by this tick's
// pickup, or a release whose code hashes the same as the last, still launches the
// pinned session.sh (RISA-1125). Its start writes the hash, its folder and whether it follows the link into
// .dispatch.json (`code`), and `status` says whether the running one's code is
// current or stale against the same target. Its start (and each re-exec's) logs
// fleet/pin.ts's warning when the project pins another risa than the release it runs
// from (RISA-1050), never per tick.
//
// Each tick, not while limited, it pushes a headless session's question (RISA-438: the
// session has no PushNotification tool, so `ask` filed it with `push: "dispatcher"`): the
// oldest unpushed open one goes through the helper (session-line.ts launchHelper) with the line `ask` would
// have printed, and is marked `pushedAt` once the helper started; a helper that didn't
// start is retried next tick (pushStep). A helper that has ended is removed from Claude Code's
// list by a later tick (push-helpers.ts). Beside the due defaults, the go-between's
// fallback (asks-relay; attention's fallbackPushes): a `push: "go-between"` question nobody
// relayed or pushed, whose relay is RISA_ASK_RELAY_MIN (10) minutes overdue or whose
// go-between (the main backlog session) has gone, and whose asker is headless, ended or
// the dispatcher, is handed back (handToDispatcher: `push: "dispatcher"`) for pushStep to
// send. After the due defaults, the tidy (attention's tidyAsks; a dry run skips it): a report
// filed RISA_ASK_REPORT_DAYS (2) ago expires, as does one whose topic is done (doneTopicsFor:
// the tick's rows flagged done and the archive's rows; never `upstream`), and an ask answered or dismissed
// RISA_ASK_ARCHIVE_DAYS (1) ago moves to the archive, which getAsk still reads, so the
// answer to one of its own asks is acted on. The dispatcher's own asks (the context, stuck, keep-alive and reopen questions)
// start their helper only when `risa ask` printed its push line: while a go-between is
// live it prints the relay line, and none starts; a stuck or context question
// addressed to a live coordinator (COORDINATOR_LINE), or a stall one to a live tender (TENDER_LINE),
// starts none either, and logs it as held for that one.
//
// The message watcher (messaging's watch): for a project with `inbox`, each tick
// of the long-running loop, after the home step and paused or not, starts one detached
// when none is live (.loops/.messages-watch.lock's pid; watcherAction): in home mode
// when this machine holds the home, and in away mode (`--away`: only messages for this
// machine's own live sessions; console-direct) when the home is away or unknown. A home
// that couldn't be read stops a live one. Its start records the inbox store it watches
// and its mode (.loops/.messages-watch.json): a live one whose store or mode changed
// since is restarted, and one whose project lost its `inbox` is stopped (RISA-1107),
// since the watcher reads its config once. --once,
// --dry-run (it prints what it would do) and RISA_MESSAGES_WATCH=off start none. The
// loop's start (and each re-exec's) stops a live one, so the next tick starts it on the
// current code. A holder of that lock that isn't the watcher (a reader's own pickup pass)
// is never signalled (watchHolder, RISA-3506): the start waits for it, or for the next tick.
//
// Files, in the main checkout's .loops: .dispatch.lock (the running
// instance's pid; a lock whose pid is gone is taken over), .dispatch.json (the
// state: paused and why, reopen counts, the open reopen asks, the last tidy and pickup,
// keepAlive: each kept kind's quick deaths, last open, open ask and stop; inboxReported:
// the untrusted inbox's report filed; stopped: the last end's pid, time and why;
// home: for a project with `inbox`, this run's claims, the homes file's last fetch
// and the reports filed, home.ts),
// .dispatch.log (each acting tick, and each idle one whose lines changed, and one
// line for every way it ends: a signal, an uncaught error, a lost lock, a re-exec;
// a gone pid with no stop mark crashed or was SIGKILLed, RISA-1037).
//
// Env: RISA_MAX_PRDS (4; a stored --cap, .loops/.prd-cap, wins over it), RISA_MAX_PLANNERS (1), RISA_FIXES_MIN (3;
// a stored --wave-min, .loops/.wave-min, wins over it):
// the pick's caps; RISA_LOAD_* (queueing/load-gate.ts); RISA_SESSIONS_DIR,
// RISA_ASKS_DIR;
// RISA_CLAUDE_BIN (the helper's claude; its config folder: host.ts); RISA_CLOCK_FILE (tests: epoch
// seconds standing in for the clock).
//
// Home machines (home.ts, loaded only for a project with `inbox`; the config file is
// stat'd between ticks and read again when it changed, so a move to an inbox store
// gates from the next tick, RISA-1083): each
// tick asks it whose home the project is. Another machine's (or unknown yet) makes the
// tick start, plan, reopen, resume, keep alive and open requested sessions for nothing,
// with a line each tick and one report; the inbox kind stays closed unless this repo
// keeps it and the `inbox` home is this machine's. A project without `inbox` is untouched.
//
// The digest (fleet-digest.ts, loaded with home.ts): while this machine holds the
// project's home, each tick after the pick writes the project's digest to the inbox store
// when one is due (`fleet:` lines after the home lines; `fleet` in .dispatch.json keeps
// the last write's hashes and time).
//
// The answers (attention's answersStep): while this machine holds the home, each
// tick before the pick applies the answers given on other machines (`fleet answer`)
// to this project's asks and marks them in the store (`fleet:` lines with the home lines);
// the pick then sees the answered asks.
//
// The ranks (scheduling/rank-overlay.ts, loaded with it): while this machine holds the home, the
// project's ranks in the store's last fetched copy apply to the pick's facts (order,
// holds, a lower lane cap); a dry run prints each effect as a `fleet:` line, an unreadable
// ranks file is one line and nothing applied, RISA_FLEET_RANKS=off applies nothing.
//
// The machine record (fleet-machine.ts, loaded with it): the inbox keeper's dispatcher
// (home.ts inboxKeeper) writes this machine's record to its inbox store when one is due,
// each tick after the digest, home held or not (`fleet:` lines; `machine` in .dispatch.json).
//
// The lane's account (laneAccountStep, RISA-1194): each tick, this repo's live
// managed lanes whose record names an account at the swap line or stalled move to the best
// other (headroomAccount over the others), written to the record as `account` and
// `accountAt`; the context hook tells the session to hand off, and its rotation opens on the
// new one. A record's own account keeps it out of the machine's swap (autoSwapOf, swapOf).
// RISA_FLEET_PLACEMENT=off or RISA_CLAUDE_CONFIG_DIR: none.
//
// The logins (login-check.ts, RISA-4269): each tick reads whether each Claude account, and Codex
// when a role runs on it, is logged in (cached five minutes). A logged-out one takes no start and
// its lanes move as above; with no other, starts, plans, reopens and the keep-alive wait. One
// pushed question a machine asks for the login and closes itself. RISA_LOGIN_CHECK=off: none.
//
// The claims and the offer (scheduling's, RISA-1194): at home, the store's claims (last
// fetched copy) apply to the pick's facts after the budget (applyClaims: another machine's
// running claim is a running row, its landed claim a done one); the pick's start claims
// first (homeStep: a refused claim skips it, naming the holder), and one the machine can't
// run (the load gate busy, or machine.json's `lanes` full) is the digest's `offer` while its
// plan is on origin's trunk (`offer` in .dispatch.json keeps its `at`). Each tick, home or
// not, laneStep renews this machine's live lanes' claims and lands or drops a gone lane's.
// Away from the home (the homes file names another machine), this machine's running claims
// are its lanes here: the rotations pass them (RotationGates `lanes`), and the pick over them
// alone (scheduling's awayFacts) takes its reopen, or its ask after the last reopen, past
// the home gate, as does the resume of a lane's session; anything else stays held (the
// tick's `laneCare` says it took one). RISA_FLEET_PLACEMENT=off: none of it.
//
// The placement (scheduling's placeTick, fleet-placement-2): away from the home, not
// paused, draining or limited, and on a tick that took no claimed lane's reopen, ask or
// resume, the first offer in the store's queue this machine can run (runnableHere), when it
// is this project's, is claimed (claimIn, on the start's account), the main checkout checked
// clean on the trunk, the trunk fast-forwarded to origin's, its readiness read (no fetch), and
// it becomes this tick's start past the home gate (the worktree, the record, the session); a
// failure after the claim, the start case's included, drops it (dropIn). A dry run prints
// `fleet: would place …` and writes no claim. RISA_FLEET_PLACEMENT=off: none.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { MACHINE_DIR } from "../config/machine.ts";
import { handOver } from "../sessions/door.ts";
import { firstLine } from "../shared/first-line.ts";
import { parse } from "./args.ts";
import type { Asked } from "./args.ts";
import { nowOf } from "./cadence.ts";
import { mainCheckout } from "./code-stamp.ts";
import { serviceInstalled } from "./dispatcher-service.ts";
import { liveMainRefusal } from "./live-main.ts";
import { logEntry } from "./log.ts";
import { endHook } from "./loop.ts";
import { pauseCommand } from "./pause-here.ts";
import { loadHome } from "./project-load.ts";
import { restartLoose, restartThroughService } from "./restart.ts";
import { runDispatcher } from "./run-loop.ts";
import { setAllowance, setCap, setWaveGo, setWaveMin } from "./settings.ts";
import type { Log } from "./settings.ts";
import type { Handed } from "./handed.ts";
import { lockHolder, pathsOf, stopHolder } from "./state.ts";
import { tick } from "./tick.ts";

type Paths = ReturnType<typeof pathsOf>;

/** A path's real form, or the path itself when it can't be resolved. */
const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The project's main checkout this dispatcher runs for, or why it has none (RISA-2533):
 * RISA_MAIN unset and the current directory in no repo, or a checkout under the releases
 * folder (~/.risa/releases: an installed release is a Risa checkout of its own, which
 * mainCheckout() falls back to). Never a guess.
 */
export function projectMain(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) {
  const fix =
    "run it inside the project's main checkout; a project that moved (risa workspace) leaves its old folder behind, which is no repo";
  if (!env.RISA_MAIN) {
    const inRepo = spawnSync("git", ["-C", cwd, "rev-parse", "--git-dir"], { stdio: "ignore" }).status === 0;
    if (!inRepo) return { main: null, why: `no project here: ${cwd} is in no git repo; ${fix}` };
  }
  const checkout = mainCheckout();
  const releases = realOr(join(env.HOME || homedir(), MACHINE_DIR, "releases"));
  if ((realOr(checkout) + sep).startsWith(releases + sep))
    return { main: null, why: `no project here: ${checkout} is an installed release, not a project; ${fix}` };
  return { main: checkout, why: null };
}

/** What O asks, or this process ended: the command line refused. */
function asked(argv: string[]): Asked {
  try {
    return parse(argv);
  } catch (e) {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : e}`);
    return process.exit(2);
  }
}

/** --help: this file's own head, lines 2 to 33. */
function printHelp() {
  const text = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
  console.log(
    text
      .slice(1, 33)
      .map((l: string) => l.replace(/^\/\/ ?/, ""))
      .join("\n"),
  );
}

/** A setting O changes, changed; whether it was one. */
function changed(p: Paths, o: Asked, log: Log): boolean {
  if (o.cap !== null) setCap(p, o.cap, log);
  else if (o.waveMin !== null) setWaveMin(p, o.waveMin, log);
  // parse lets no go through without the two.
  else if (o.waveGo !== null) setWaveGo(p, o.waveGo, { by: o.by as string, why: o.why as string }, log);
  else if (o.allow !== null) setAllowance(p, o.allow, log);
  else return false;
  return true;
}

/** --pause and --resume. */
function pause(p: Paths, o: Asked) {
  if (o.pause !== null && o.resume) throw new Error("--pause or --resume, not both");
  const { code, lines } = pauseCommand({ ...o, main: p.main, now: nowOf() });
  (code ? console.error : console.log)(lines.join("\n"));
  process.exitCode = code;
}

/** --stop. */
async function stop(p: Paths) {
  const holder = lockHolder(p.lock);
  if (!holder) return console.log("No dispatcher is running.");
  console.log(
    (await stopHolder(p, holder, "--stop"))
      ? `Stopped the dispatcher (pid ${holder}).`
      : `Sent TERM to the dispatcher (pid ${holder}); it hasn't exited yet.`,
  );
}

/** A backlog session's restart is the live coordinator's: asked for, and nothing stopped (RISA-4701). Its exit, or null: not handed over. */
const restartHandedOver = (p: Paths, o: Asked, { send }: Handed) =>
  handOver({
    main: p.main,
    env: process.env,
    request: {
      what: "the dispatcher's restart",
      text: `Restart the dispatcher. Run: ${toolCmd.prd} dispatch --restart${o.everySet ? ` --every ${o.every}` : ""}`,
    },
    send,
  });

async function main(handed: Handed) {
  const o = asked(process.argv.slice(2));
  if (o.help) return printHelp();
  const project = projectMain();
  if (project.main === null) {
    console.error(`${toolCmd.prd}: ${project.why}`);
    process.exit(1);
  }
  const p = pathsOf(project.main);
  const log: Log = (lines, now) => logEntry(p, lines, now);
  if (changed(p, o, log)) return;
  if (o.pause !== null || o.resume) return pause(p, o);
  // A stop, a restart or a start acts on the live fleet: never from a test (RISA-4205).
  // A dry run's skip only when it acts on nothing: --dry-run beside --stop or --restart still does.
  const live = o.dryRun && !o.stop && !o.restart ? null : liveMainRefusal("dispatch", project.main);
  if (live) {
    console.error(live);
    process.exit(1);
  }
  if (o.stop) return stop(p);
  if (o.restart) {
    const exit = restartHandedOver(p, o, handed);
    if (exit !== null) {
      process.exitCode = exit;
      return;
    }
  }
  // With the service installed, a restart and a plain start go through it: never a loose copy beside it.
  const plainStart = !o.service && !o.once && !o.dryRun && o.reexec === null;
  if ((o.restart || plainStart) && serviceInstalled()) return restartThroughService(p, o, log);
  if (o.restart) return restartLoose(p, o, log);
  await loadHome();
  if (!o.dryRun) return runDispatcher(p, o, log, handed);
  const t = tick(p, { dryRun: true, handed, ...(o.json ? { say: () => {} } : {}) });
  if (o.json) console.log(JSON.stringify(t.summary ?? null));
}

/** What the door runs as a command: the main function, given HANDED, its error ending the run through the end hook. */
export function runMain(handed: Handed) {
  main(handed).catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    endHook()?.(`error: ${firstLine(e)}`);
    process.exit(1);
  });
}
