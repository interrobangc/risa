#!/usr/bin/env node
// dispatch: the dispatcher. Started once in a terminal tab of its own
// and left there; every tick it gathers the facts, asks the pick
// (dispatch-pick.mjs) for one action and does it, then logs the action and
// why it passed every other topic over.
//
//   dispatch [--every <seconds>]   tick every SECONDS (default 60) until stopped
//   dispatch --once                one tick, then exit
//   dispatch --dry-run             one tick's pick, printed: writes and opens nothing
//   dispatch --pause [<why>]       the running dispatcher (and any later one) does nothing
//   dispatch --pause --until <id> [<why>]   the same, lifted by the first tick that finds ID in a
//                                           shipped release (the hub's `releases` records): it
//                                           logs `pause lifted: <id> is in v<x>` and files a
//                                           report; a down hub keeps the pause (dispatch-hold.mjs)
//   dispatch --resume              undo --pause
//   dispatch --stop                end the running dispatcher (TERM; waits
//                                           RISA_DISPATCH_STOP_SECS, 10, for it to go)
//   dispatch --restart [--every <s>] stop it as --stop does, then start one through the tool's
//                                           command (its current release) in a background tab, keeping
//                                           its --every and keep-alive state; none running: starts one;
//                                           no terminal tab (iTerm2, else tmux): refuses
//                                           before stopping anything
//   dispatch --cap <n>|default     the PRD cap (lanes), read every tick: running PRDs finish
//   dispatch --allow <topic>|none  between the drain line and the stop, TOPIC still starts, plans,
//                                           reopens and resumes (read every tick; drain.mjs drainHolds)
//   dispatch --wave-min <n>|default  the wave minimum (wave-min.mjs, RISA-1658), read every tick: a
//                                           non-urgent fixes topic starts, or cuts its next wave, only
//                                           with N waiting
//   dispatch --wave-go <topic> --by user|coordinator --why <text>   one wave of TOPIC below the
//                                           wave minimum, logged with who and why; --wave-go <topic>
//                                           none takes it back
//
// The actions:
//   - start: `new.sh prd <topic>`, then a managed, run-through orchestrator
//     (session.sh prd-<t> --auto --managed, prompt.sh orchestrator <t> --auto)
//     in a background terminal tab (iTerm2, else tmux; the opener's
//     --command … --background);
//   - plan: `new.sh plan <topic>`, then a managed, run-through planner
//     (session.sh plan-<t> --auto --managed, --model opus or fable for a `design` row, prompt.sh plan <t>
//     --auto) the same way; no item ids: the prompt reads the topic's items;
//   - a start or plan of a kind the machine config's `headless` lists (machine.mjs
//     headlessKinds; RISA-438): the same line with --headless after --managed, run by the
//     tick itself (bash -c, from the main checkout; no tab): a Claude Code background
//     session (headless.mjs). One that exits non-zero opens the tab line as above, its
//     line saying `headless launch failed (<why>); opened in a tab`;
//   - reopen: the opener (`open-session.sh <worktree> --background`), counted
//     once its tab opens;
//   - keep-alive (keep-alive.mjs), beside the pick and outside the PRD slots:
//     a fresh managed backlog session, and the inbox session (once its folder
//     is trusted), and the tender (`open-session.sh tender`; RISA_TENDER=off keeps it
//     closed: keep-alive.mjs keptKinds), through the opener when none is live, or its
//     own question after three quick deaths (an end after `risa bye` is none). RISA_KEEP_SESSIONS=off;
//   - session requests (session-requests.mjs), after the keep-alive and before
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
// An opener that fails (the tab never opened) is no death: a reopen isn't
// counted, a kept session's quick deaths stay as they were, and a start's or
// plan's worktree made on that tick is removed (rm.sh); one line is logged and
// a later tick tries again. So is one whose new.sh failed after making it.
//
// After the keep-alive, the release cycle (release-cycle.mjs, RISA-1559): a live managed tender
// or coordinator whose recorded release is below the target's (cycleTarget: the linked release
// for an unpinned repo, else launchBin's), and whose role's prompt renders differently there, is
// ended and reopened in the background, its keep-alive entry given the start grace (a
// coordinator under a landing is left, its line saying why). Not while paused, draining, away or
// with the work switch off, and none is ended where no terminal backend can reopen it.
//
// Each tick also follows up on managed orchestrators, backlog and inbox sessions that
// stay over the context limit (dispatch-context.mjs): a nudge, a defaulting
// question, the rotation. RISA_CONTEXT_NUDGE_MIN (15); RISA_CONTEXT_WATCH=off stops it.
//
// Each tick also catches a stuck managed, run-through orchestrator (dispatch-stuck.mjs):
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
// Every TIDY_EVERY_MS (six hours), on a tick that does nothing else (and isn't
// paused), it runs `tidy --yes`. With no terminal tab to open (iTerm2, else
// tmux) it refuses to run (it couldn't open sessions); --dry-run works anywhere.
//
// Each tick first takes the drain decision (drain.mjs) from the usage readings
// (usage.mjs, .loops/.usage/), at the lines read from the machine config each tick (its
// `usage`, so an edit counts at the next tick; RISA-1402): draining (98% of the 5-hour
// window or 99% of the weekly by default; RISA_USAGE_DRAIN overrides both) holds starts,
// plans, reopens and the keep-alive (--resume doesn't override it; --allow <topic> lets that
// one topic start, plan, reopen and resume, .loops/.drain-allow); limited
// (99.5% of either window by default, RISA_USAGE_STOP overriding both; overage; or a
// session stopped on a limit) also ends
// each managed prd or plan session not running a landing (marked stalled; KILL a tick
// later if it ignored TERM), files one report naming the live hand-opened, backlog and
// inbox ones (never ended), and opens no
// claude at all (a headless record, RISA-438, is ended by `headless.mjs stop <name>`, never
// a signal to its pid, here, at the account swap's end and at the end before a resume; a
// tab record is signalled as before): no helper, session request, context or stuck follow-up. An
// unknown reading never drains; with a session live past RISA_USAGE_STALE_MIN,
// it files one report per incident. RISA_USAGE_WATCH=off turns it off.
// With the machine config's `accounts`, the drain judges the current account (account.mjs,
// the one new sessions open on), never the dispatcher's own environment's. After an account
// swap (its state file, drain.mjs swapActions), a managed orchestrator or planner still on
// the old account holds the pick as draining; past RISA_SWAP_GRACE_MIN (15) it is ended
// (a landing first finishes), marked stalled `swap`, and the resume reopens it at once on
// the current account; backlog, inbox and hand-opened ones get one report per swap.
//
// Then, after the drain's actions, the job tick (job-tick.mjs, RISA-1202): `node job.mjs tick
// --drain <the drain's state>` in the main checkout (--dry-run on a dry tick), paused or not:
// a waiting job whose runner is gone and a lost `--rearm` one are re-armed (an agent job not
// while draining or limited), another lost one reported once. Each line it prints is logged
// as `jobs: <line>`; a failure is one line, and the tick carries on.
//
// Then, before the pick, the resume after a limit (resume.mjs): each managed orchestrator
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
// After the pick, the finish of a landed topic (finish.mjs, finishStep): a non-standing
// topic landed in the trunk (landedTopics or landedWithCode) with a worktree, a slot or a
// row not done left. A merged topic with a slice or an item left is running, not finished
// (RISA-1248), and rule 8's landed facts leave out one with an item left, so it's reopened.
// The first in row order whose decision acts (ends its idle recorded
// sessions, runs rm, files one report) or reports (once per topic, reasons and tip:
// .dispatch.json `finish.reported`). Never while paused or draining; --dry-run prints
// `finish: would …`.
//
// Then the land-idle backstop (land-idle.mjs, landIdleStep): a managed live prd-<topic>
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
// pins at launch time (launchBin, pin.mjs's pinTarget), so a pin moved by this tick's
// pickup, or a release whose code hashes the same as the last, still launches the
// pinned session.sh (RISA-1125). Its start writes the hash, its folder and whether it follows the link into
// .dispatch.json (`code`), and `status` says whether the running one's code is
// current or stale against the same target. Its start (and each re-exec's) logs
// pin.mjs's warning when the project pins another risa than the release it runs
// from (RISA-1050), never per tick.
//
// Each tick, not while limited, it pushes a headless session's question (RISA-438: the
// session has no PushNotification tool, so `ask` filed it with `push: "dispatcher"`): the
// oldest unpushed open one goes through the helper (helperLine) with the line `ask` would
// have printed, and is marked `pushedAt` once the helper started; a helper that didn't
// start is retried next tick (pushStep). Beside the due defaults, the go-between's
// fallback (asks-relay; asks.mjs fallbackPushes): a `push: "go-between"` question nobody
// relayed or pushed, whose relay is RISA_ASK_RELAY_MIN (10) minutes overdue or whose
// go-between (the main backlog session) has gone, and whose asker is headless, ended or
// the dispatcher, is handed back (handToDispatcher: `push: "dispatcher"`) for pushStep to
// send. After the due defaults, the tidy (asks.mjs tidyAsks; a dry run skips it): a report
// filed RISA_ASK_REPORT_DAYS (3) ago expires, as does one whose topic is done (doneTopicsFor:
// the tick's rows flagged done and the archive's rows; never `upstream`), and an ask answered or dismissed
// RISA_ASK_ARCHIVE_DAYS (1) ago moves to the archive, which getAsk still reads, so the
// answer to one of its own asks is acted on. The dispatcher's own asks (the context, stuck, keep-alive and reopen questions)
// start their helper only when `risa ask` printed its push line: while a go-between is
// live it prints the relay line, and none starts; a stall question addressed to a live
// tender (asks.mjs TENDER_LINE) starts none either, and logs it as held for the tender.
//
// The message watcher (message-pickup.mjs watch): for a project with `inbox`, each tick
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
// current code.
//
// Files, in the main checkout's .loops: .dispatch.lock (the running
// instance's pid; a lock whose pid is gone is taken over), .dispatch.json (the
// state: paused and why, reopen counts, the open reopen asks, the last tidy and pickup,
// keepAlive: each kept kind's quick deaths, last open, open ask and stop; inboxReported:
// the untrusted inbox's report filed; stopped: the last end's pid, time and why;
// home: for a project with `inbox`, this run's claims, the homes file's last fetch
// and the reports filed, home.mjs),
// .dispatch.log (each acting tick, and each idle one whose lines changed, and one
// line for every way it ends: a signal, an uncaught error, a lost lock, a re-exec;
// a gone pid with no stop mark crashed or was SIGKILLed, RISA-1037).
//
// Env: RISA_MAX_PRDS (4; a stored --cap, .loops/.prd-cap, wins over it), RISA_MAX_PLANNERS (1), RISA_FIXES_MIN (3;
// a stored --wave-min, .loops/.wave-min, wins over it):
// the pick's caps; RISA_LOAD_* (load-gate.mjs); RISA_SESSIONS_DIR,
// RISA_ASKS_DIR; RISA_ITERM_APP (the host layer's, host.mjs: where iTerm2 is);
// RISA_CLAUDE_BIN (the helper's claude; its config folder: host.mjs); RISA_CLOCK_FILE (tests: epoch
// seconds standing in for the clock).
//
// Home machines (home.mjs, loaded only for a project with `inbox`; the config file is
// stat'd between ticks and read again when it changed, so a move to an inbox store
// gates from the next tick, RISA-1083): each
// tick asks it whose home the project is. Another machine's (or unknown yet) makes the
// tick start, plan, reopen, resume, keep alive and open requested sessions for nothing,
// with a line each tick and one report; the inbox kind stays closed unless this repo
// keeps it and the `inbox` home is this machine's. A project without `inbox` is untouched.
//
// The digest (fleet-digest.mjs, loaded with home.mjs): while this machine holds the
// project's home, each tick after the pick writes the project's digest to the inbox store
// when one is due (`fleet:` lines after the home lines; `fleet` in .dispatch.json keeps
// the last write's hashes and time).
//
// The answers (fleet-asks.mjs, loaded with it): while this machine holds the home, each
// tick before the pick applies the answers given on other machines (`fleet answer`)
// to this project's asks and marks them in the store (`fleet:` lines with the home lines);
// the pick then sees the answered asks.
//
// The ranks (fleet-overlay.mjs, loaded with it): while this machine holds the home, the
// project's ranks in the store's last fetched copy apply to the pick's facts (order,
// holds, a lower lane cap); a dry run prints each effect as a `fleet:` line, an unreadable
// ranks file is one line and nothing applied, RISA_FLEET_RANKS=off applies nothing.
//
// The machine record (fleet-machine.mjs, loaded with it): the inbox keeper's dispatcher
// (home.mjs inboxKeeper) writes this machine's record to its inbox store when one is due,
// each tick after the digest, home held or not (`fleet:` lines; `machine` in .dispatch.json).
//
// The lane's account (account.mjs laneAccountStep, RISA-1194): each tick, this repo's live
// managed lanes whose record names an account at the swap line or stalled move to the best
// other (headroomAccount over the others), written to the record as `account` and
// `accountAt`; the context hook tells the session to hand off, and its rotation opens on the
// new one. A record's own account keeps it out of the machine's swap (autoSwapOf, swapOf).
// RISA_FLEET_PLACEMENT=off or RISA_CLAUDE_CONFIG_DIR: none.
//
// The claims and the offer (fleet-claims.mjs, RISA-1194): at home, the store's claims (last
// fetched copy) apply to the pick's facts after the budget (applyClaims: another machine's
// running claim is a running row, its landed claim a done one); the pick's start claims
// first (homeStep: a refused claim skips it, naming the holder), and one the machine can't
// run (the load gate busy, or machine.json's `lanes` full) is the digest's `offer` while its
// plan is on origin's trunk (`offer` in .dispatch.json keeps its `at`). Each tick, home or
// not, laneStep renews this machine's live lanes' claims and lands or drops a gone lane's.
// Away from the home (the homes file names another machine), this machine's running claims
// are its lanes here: the rotations pass them (RotationGates `lanes`), and the pick over them
// alone (fleet-queue.mjs awayFacts) takes its reopen, or its ask after the last reopen, past
// the home gate, as does the resume of a lane's session; anything else stays held (the
// tick's `laneCare` says it took one). RISA_FLEET_PLACEMENT=off: none of it.
//
// The placement (fleet-queue.mjs placeTick, fleet-placement-2): away from the home, not
// paused, draining or limited, and on a tick that took no claimed lane's reopen, ask or
// resume, the first offer in the store's queue this machine can run (runnableHere), when it
// is this project's, is claimed (claimIn, on the start's account), the main checkout checked
// clean on the trunk, the trunk fast-forwarded to origin's, its readiness read (no fetch), and
// it becomes this tick's start past the home gate (the worktree, the record, the session); a
// failure after the claim, the start case's included, drops it (dropIn). A dry run prints
// `fleet: would place …` and writes no claim. RISA_FLEET_PLACEMENT=off: none.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import {
  ARCHIVE_DAYS,
  RELAY_MIN,
  REPORT_DAYS,
  fallbackPushes,
  getAsk,
  handToDispatcher,
  listAsks,
  settleDue,
  tidyAsks,
} from "./asks.mjs";
import { onHub as asksOnHub } from "./asks-store.mjs";
import { check as outageCheck } from "./hub-outage.mjs";
import {
  DISPATCH_SESSION,
  KEEP_SESSION,
  formatPick,
  pick,
  planRestartsKept,
  standingRun,
} from "./dispatch-pick.mjs";
import { allowableTopic, drainSettings, readAllowance, stalledSessions } from "./drain.mjs";
import { headlessKinds, laneCapOf, loadMachineConfig } from "./machine.mjs";
import { belowWave } from "./rotate.mjs";
import { URGENT_TOPIC, loneUrgent } from "./urgent-hotfix.mjs";
import { GO_BY, MAX_WAVE_MIN, goText, spendGo, storeWaveMin, waveMinOf, writeGo } from "./wave-min.mjs";
import {
  clearKeepStops,
  keepAliveDecision,
  TENDER_KIND,
  COORDINATOR_KIND,
  keptKinds,
  hubConfigured,
  workOffWhy,
} from "./keep-alive.mjs";
import { untilId } from "./dispatch-hold.mjs";
import { listReleases } from "./releases.mjs";
import { answerStep, tagHere, tagStep } from "./tag-proposal.mjs";
import { moveStep } from "./machine-move.mjs";
import { createNotice } from "./notices.mjs";
import { canOpenTabs, claudeName, tabsHost } from "./host.mjs";
import { inboxDirOf, inboxUntrusted } from "./open-session.mjs";
import { pinWarningAt } from "./pin.mjs";
import { plannerModel } from "./planner-model.mjs";
import { heldText } from "../backlog/registry.mjs";
import { isLive, processOf, readRecord, writeRecord } from "./sessions.mjs";
import { cycledEntry, cycleSessions, cycleTarget } from "./release-cycle.mjs";
import { readReadings } from "./usage.mjs";
import { branchKinds, inboxStore, loadConfig, toolCmd } from "./config.mjs";
import {
  CODE_AT_START,
  HELPER_SESSION,
  HERE,
  OWN_ROOT,
  REOPEN_RESET_MS,
  SETUP_TIMEOUT_MS,
  answerAction,
  followsLink,
  helperClaude,
  helperLine,
  launchBin,
  linkedRoot,
  mainCheckout,
  sessionLine,
  sh,
  staleness,
  tidyDue,
} from "./dispatch/base.ts";
import {
  MAX_CAP,
  countRestart,
  everyOf,
  firstLine,
  lockHolder,
  newMail,
  pathsOf,
  prdCapOf,
  projectName,
  readState,
  releaseLock,
  runLoop,
  stopHolder,
  takeLock,
  undeliveredIds,
  updateState,
} from "./dispatch/state.ts";
import {
  backlog,
  endHook,
  fleetModule,
  homeModule,
  loadHome,
  nowOf,
  refreshHome,
  run,
  setOnEnd,
} from "./dispatch/run.ts";

export {
  HELPER_SESSION,
  HOLD_SESSION,
  HOME_SESSION,
  PICKUP_EVERY_S,
  PICKUP_TIMEOUT_MS,
  REOPEN_RESET_MS,
  RUN_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  TIDY_EVERY_MS,
  UNBLOCK_EVERY_MS,
  answerAction,
  codeHash,
  codeTarget,
  followsLink,
  helperLine,
  helperPrompt,
  launchBin,
  linkedRoot,
  mainCheckout,
  pickupDue,
  pickupEvery,
  sessionLine,
  sh,
  staleCode,
  staleness,
  tidyDue,
  unblockDue,
} from "./dispatch/base.ts";
export {
  MAX_CAP,
  TAKEOVER_STALE_MS,
  everyOf,
  firstLine,
  lockHolder,
  newMail,
  pathsOf,
  prdCapOf,
  readState,
  runLoop,
  storedCap,
  takeLock,
  undeliveredIds,
  updateState,
} from "./dispatch/state.ts";
import {
  designStep,
  doneTopicsFor,
  endSuperseded,
  gather,
  noPushWhy,
  noRowLines,
  pushLineOf,
  worktreesOf,
} from "./dispatch/facts.ts";
import {
  contextStep,
  inboxReportStep,
  processLines,
  pushStep,
  requestStep,
  settleKeepAnswers,
  stuckStep,
} from "./dispatch/steps.ts";

export { RUN_OUTPUT_CAP, configStamp, loadHome, refreshHome, run } from "./dispatch/run.ts";
export {
  designStep,
  doneTopicsFor,
  gather,
  noRowLines,
  parseWorktrees,
  supersededOf,
  urgentItemsOf,
  withItemsLanded,
  worktreesOf,
} from "./dispatch/facts.ts";
export { processLines } from "./dispatch/steps.ts";
import { holdStep } from "./dispatch/drain.ts";
import { finishStep, hubPinMarks, landIdleStep, pinRefusalStep, pinStep } from "./dispatch/resume.ts";
import { realWatcher, stopWatcher } from "./dispatch/watcher.ts";

export { DRAIN_SESSION, accountsNow } from "./dispatch/drain.ts";
export {
  WATCH_INBOX,
  WATCH_LOCK,
  realWatcher,
  recordWatchedInbox,
  stopWatcher,
  watchedInbox,
  watcherAction,
} from "./dispatch/watcher.ts";

import {
  accountNameOf,
  fleetStep,
  machineTick,
  placeStep,
  publishedPlan,
  startAccountOf,
  unblockStep,
} from "./dispatch/lanes.ts";
import {
  HUB_DOWN_LINE,
  HUB_OLD_LINE,
  backlogOnHubOf,
  backlogOutageLine,
  claimsOf,
  drainJobsStep,
  homeStepOf,
  hubOut,
  knob,
  laneSteps,
  limitsOf,
  moveNoticeStep,
  outageStep,
  outageTick,
  pickupStep,
  queueStep,
  resumeActStep,
  resumeOf,
  watcherStep,
} from "./dispatch/tick-steps.ts";

export {
  branchMerged,
  laneAccountsTick,
  laneTick,
  listedOf,
  placeStep,
  publishedPlan,
  startAccountOf,
  unblockStep,
} from "./dispatch/lanes.ts";
export {
  BACKLOG_HUB_DOWN_LINE,
  HUB_DOWN_LINE,
  HUB_OLD_LINE,
  backlogOutageLine,
  moveNoticeStep,
} from "./dispatch/tick-steps.ts";

/** @typedef {import("./dispatch/state.ts").DispatchState} DispatchState */
/** @typedef {import("./dispatch/run.ts").FleetDigest} FleetDigest */
/** @typedef {import("./dispatch/drain.ts").AccountsNow} AccountsNow */
/** @typedef {import("./dispatch/watcher.ts").Watcher} Watcher */

// ---- one tick --------------------------------------------------------------------

/**
 * One tick: the answers to its asks, the pick, the action, tidy. Returns the
 * lines it printed, the pick and `mail`: the undelivered message ids it saw in its own
 * mailbox (null: unreadable), which the loop's sleep wakes past. With dryRun it only
 * picks and prints.
 */
export function tick(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  {
    dryRun = false,
    env = process.env,
    say = (/** @type {string} */ l) => console.log(l),
    every = 60,
    home = homeModule,
    fleet = fleetModule,
    watcher = /** @type {Watcher | null} */ (null),
    releases = /** @type {(opts: { env: NodeJS.ProcessEnv }) => import("./releases.mjs").Release[]} */ (
      listReleases
    ),
    pinMarks = hubPinMarks,
    hub = /** @type {((op: string, args?: any) => any) | null} */ (null),
    outage = /** @type {typeof outageCheck | null} */ (outageCheck),
    backlogHub = backlogOnHubOf,
    toolRoot = OWN_ROOT,
  } = {},
) {
  const lines = [];
  const out = (/** @type {string} */ l) => lines.push(l);
  /** The pin-bump marks pinRefusalStep read; null: no hub, or it couldn't be read. */
  let pinRecords = /** @type {import("./pin-bump.mjs").PinMark[] | null} */ (null);
  // Listed first, so every return hands them back (the wake, runLoop's `woken`).
  const mail = undeliveredIds(p.main, env);
  /** The tick ended early: its lines said, nothing acted. */
  const ended = () => {
    for (const l of lines) say(l);
    return { lines, action: "none", acted: false, mail, laneCare: false };
  };
  /** A hub lost mid-tick (HubDown, HubOld) ends the tick with one line; any other error is thrown. */
  const hubLost = (/** @type {unknown} */ e) => {
    if (!hubOut(e)) throw e;
    out(`asks: the hub went down mid-tick (${/** @type {Error} */ (e).message}); this tick ends here`);
    return ended();
  };
  // The hub outage check (hub-outage.mjs, RISA-1460), first, in every checkout: a notice
  // only, its result read for nothing but these lines. A dry run probes nothing.
  if (!dryRun && outage) outageStep(outage, { env, out });
  // The asks queue (RISA-1826): a marked checkout's queued asks filed before the gather, so
  // this tick's pick sees them. A down hub is no line; the gather below says it.
  if (asksOnHub(p.asks)) queueStep(p, { dryRun, env, hub, out });
  let g;
  try {
    g = gather(p, env);
  } catch (e) {
    // A marked checkout's asks, or a moved project's backlog (fleet-backlog), live on the
    // hub alone: with it down or old (the backlog command's exit 69) the outage tick tends
    // running work, said once per outage (`hubDown`, cleared by the next tick that gathers
    // in full).
    const asksHub = hubOut(e) && asksOnHub(p.asks);
    const moved = hubOut(e) && backlogHub(env);
    if (asksHub || moved) {
      const err = /** @type {any} */ (e);
      if (dryRun || !readState(p.state).hubDown)
        out(
          err.backlog === true
            ? backlogOutageLine(err.message)
            : err.name === "HubOld"
              ? HUB_OLD_LINE
              : HUB_DOWN_LINE,
        );
      if (!dryRun) updateState(p.state, (s) => void (s.hubDown = true));
      const read = { asks: !asksHub, backlog: !moved };
      return outageTick(p, { dryRun, env, home, fleet, watcher, lines, out, ended, say, mail, read });
    }
    out(`nothing: couldn't gather the facts (${e instanceof Error ? e.message : String(e)})`);
    return ended();
  }
  const { facts, records } = g;
  const now = facts.now;
  if (!dryRun && g.state.hubDown) updateState(p.state, (s) => void delete s.hubDown);

  if (!dryRun) {
    // The heartbeat (`status`'s last tick): every tick writes it, paused,
    // limited or not; the stuck watch keeps its own `stuck.lastTickAt`.
    updateState(p.state, (s) => void (s.lastTickAt = now));
    // The standing memory brought up to this tick's facts (RISA-1569): parked, kept or forgotten.
    if (JSON.stringify(g.standing) !== JSON.stringify(g.state.standing ?? {}))
      updateState(p.state, (s) => void (s.standing = g.standing));
    // The pause that lifts when its item ships (--pause --until), before the pick.
    if (facts.paused && g.state.paused?.until) holdStep(p, g, { env, out, list: releases });
    // The pin bump's refusals, before the work switch and home gate (pinRefusalStep); its
    // filing waits for the home gate below. A machine with no hub (none configured, nothing
    // injected) has no releases to read.
    if (releases !== listReleases || hubConfigured(env))
      pinRecords = pinRefusalStep(p, { env, out, marks: pinMarks });
    // Due defaults first, so a question whose session died still settles and
    // its reopened session finds the answer (a dry run writes nothing).
    let settled = [];
    try {
      settled = settleDue(p.asks, { now });
    } catch (e) {
      out(`couldn't apply the due defaults (${e instanceof Error ? e.message : String(e)})`);
    }
    for (const a of settled) out(`ask ${a.id} (${a.topic}) defaulted to "${a.answer}": no answer came`);
    if (settled.length)
      try {
        facts.asks = listAsks(p.asks);
      } catch (e) {
        return hubLost(e);
      }
    // The tidy (asks-relay-2): old reports and those on a done topic expire, unlisted asks
    // move to the archive.
    try {
      const { expired, archived } = tidyAsks(p.asks, {
        now,
        doneTopics: doneTopicsFor(p.main, facts.rows, env),
        reportDays: knob(env.RISA_ASK_REPORT_DAYS, REPORT_DAYS),
        archiveDays: knob(env.RISA_ASK_ARCHIVE_DAYS, ARCHIVE_DAYS),
      });
      if (expired.length || archived.length) {
        out(`asks: ${expired.length} reports expired, ${archived.length} archived`);
        facts.asks = listAsks(p.asks);
      }
    } catch (e) {
      out(`couldn't tidy the asks (${e instanceof Error ? e.message : String(e)})`);
    }
    // The go-between's fallback (asks-relay): a question it didn't relay in time, or whose
    // go-between has gone, from an asker that can't push it, goes back to the dispatcher;
    // the push step sends it.
    try {
      const relayMin = Number(env.RISA_ASK_RELAY_MIN);
      const due = fallbackPushes(
        listAsks(p.asks),
        {
          sessions: records.map((r) => ({
            name: r.name,
            kind: r.record.kind,
            topic: r.record.topic,
            live: r.live,
            headless: r.record.headless === true || r.record.headless === "true",
          })),
        },
        now,
        { relayMin: env.RISA_ASK_RELAY_MIN && relayMin >= 0 ? relayMin : RELAY_MIN },
      );
      for (const a of due)
        if (handToDispatcher(p.asks, a.id, { lockWaitMs: 500 }).handed)
          out(`push: ${a.id} (${a.topic}) handed to the dispatcher: the backlog session didn't relay it`);
    } catch (e) {
      out(`push: couldn't hand over the unrelayed questions (${e instanceof Error ? e.message : String(e)})`);
    }
    // The answers to the dispatcher's own asks, from earlier ticks.
    const asked = g.state.asked ?? {};
    for (const [session, { id, topic }] of Object.entries(asked)) {
      let a;
      try {
        a = getAsk(p.asks, id);
      } catch (e) {
        return hubLost(e);
      }
      if (a && !a.answeredAt && !a.doneAt) continue;
      const what = a?.answeredAt ? answerAction(a.answer) : null;
      if (what === "hold") {
        const row = facts.rows.find((r) => r.topic === topic);
        const flags = [...new Set([...(row?.flags ?? []), "hold"])];
        const r = backlog(p.main, ["prd", "set", topic, "flags+=hold"]);
        out(
          r.ok
            ? `ask ${id} answered "${a.answer}": ${topic} flagged hold`
            : `ask ${id} answered "${a.answer}", but flagging ${topic} hold failed (retried next tick): ${r.err || r.out}`,
        );
        if (!r.ok) {
          // Kept for the next tick's retry: the answer and the count stay, and
          // this tick's pick sees the ask as still open, so the topic is skipped.
          facts.asks = [
            ...facts.asks.filter((x) => x.id !== id),
            { ...a, answeredAt: null, doneAt: null, defaulted: false },
          ];
          continue;
        }
        if (row) row.flags = flags;
      } else if (what === "reset") out(`ask ${id} answered "${a.answer}": ${session} may be reopened again`);
      else
        out(
          a
            ? `ask ${id} ${a.answeredAt ? `answered "${a.answer}" (unclear)` : "dismissed"}: asking again`
            : `ask ${id} is gone: asking again`,
        );
      // A planner's count is its topic's (rules 2 and 6): the answer resets that too.
      const planTopic = session.startsWith("plan-") ? session.slice(5) : null;
      updateState(p.state, (s) => {
        delete s.asked?.[session];
        if (what) delete s.reopens?.[session];
        if (what && planTopic) delete s.planRestarts?.[planTopic];
      });
      if (what) delete facts.reopens[session];
      if (what && planTopic && facts.planRestarts) delete facts.planRestarts[planTopic];
    }
    // A planner's restart count resets once its row's draft clears (a finished plan).
    const restarts = facts.planRestarts ?? {};
    const restartsKept = planRestartsKept(restarts, facts.rows);
    const restartsGone = Object.keys(restarts).filter((t) => !(t in restartsKept));
    if (restartsGone.length) {
      updateState(p.state, (s) => {
        for (const t of restartsGone) delete s.planRestarts?.[t];
      });
      for (const t of restartsGone) delete restarts[t];
    }
    // A reopened session live long enough has recovered; a count without a worktree is stale.
    // A detached plan checkout's session is read from its folder's name (plan-<topic>).
    const wtSessions = new Set(
      facts.worktrees.map((w) => (w.detached ? w.name : w.branch.replace(/^(prd|plan)\/(.*)$/, "$1-$2"))),
    );
    const stale = Object.keys(facts.reopens).filter((name) => {
      const r = records.find((x) => x.name === name);
      if (!wtSessions.has(name)) return true;
      return r?.live && now - Date.parse(r.record.started ?? "") >= REOPEN_RESET_MS;
    });
    if (stale.length) {
      updateState(p.state, (s) => {
        for (const n of stale) delete s.reopens?.[n];
      });
      for (const n of stale) delete facts.reopens[n];
    }
    try {
      settleKeepAnswers(p, out);
    } catch (e) {
      return hubLost(e);
    }
    if (g.state.lastTidy === undefined) updateState(p.state, (s) => void (s.lastTidy ??= now));
  }

  // The usage limits: the drain decision and the account swap (limitsOf).
  const { acct, auto, drain, swap, swapError, limited } = limitsOf(p, g, env, out);
  // The home (home.mjs, a project with `inbox` only): another machine's stops this one.
  const { homeLines, homeBlocked, homeInbox, holds, homeMe, keepsInbox, away, homeRead } = homeStepOf(p, g, {
    home,
    now,
    dryRun,
    env,
  });
  // The pin bump (RISA-1608), once the home gate is known: only where work may start, so its
  // backlog session can open; a pause lifted this tick (the hold step) bumps the same tick.
  if (!dryRun && pinRecords && !homeBlocked)
    pinStep(p, g, { env, out, list: releases, marks: pinMarks, records: pinRecords });
  // The machine move (self-healing-3): the link follows the hub's newest release, whatever the
  // work switch and the home gate say (the link is the machine's).
  if (!dryRun) moveStep(p, { env, out, list: releases, now });
  // The tag proposal (self-healing-3): Risa's own repo, at its home, with the work switch on;
  // its answer first (a yes files the ship's session request), then a new proposal.
  if (!dryRun && !homeBlocked && !workOffWhy(g.facts.work) && tagHere(env)) {
    answerStep(p, g, { env, out });
    tagStep(p, { ...g, state: readState(p.state) }, { env, out });
  }
  // The move's notices (fleet-state-3): a checkout still in files, a moved one's strays.
  moveNoticeStep(p, { dryRun, env, now, away, hub, out });
  // The message watcher (message-pickup.mjs), after the home step and paused or not.
  watcherStep(p, { home, holds, homeRead, watcher, dryRun, env, homeLines });
  // The answers given on other machines (fleet-asks.mjs), only while this machine holds
  // the home: applied before the pick, so this tick's pick sees them.
  if (fleet?.answersStep && home && holds === true)
    try {
      const target = fleet.targetOf(loadConfig({ env }).config, env);
      if (target) {
        const r = fleet.answersStep({
          store: target.store,
          project: target.project,
          asksDir: p.asks,
          now,
          dryRun,
        });
        homeLines.push(...r.lines);
        if (r.applied) facts.asks = listAsks(p.asks);
      }
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The ranks (fleet-overlay.mjs), only while this machine holds the home: the pick reads
  // the overlay's facts; the digest step still gets the table's own rows (and this pick).
  let pickFacts = facts;
  /** The ranks the overlay read: the budget's shares (null: none, or unreadable). */
  let ranksRead = /** @type {import("./fleet-records.mjs").Ranks | null} */ (null);
  if (fleet?.applyRanks && fleet.ranksNow && home && holds === true) {
    try {
      const target = fleet.targetOf(loadConfig({ env }).config, env);
      const ranks = target ? fleet.ranksNow({ store: target.store, env }) : null;
      if (target && ranks) {
        ranksRead = ranks;
        const r = fleet.applyRanks(facts, ranks, target.project);
        pickFacts = r.facts;
        if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
      }
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no rank applied`);
    }
    // The account budget (fleet-budget.mjs, RISA-1170), on the overlay's facts: a lower lane
    // cap from the budget and the account's other projects' digests and shares (the store's
    // last fetched copy). An unreadable budgets file is one line and nothing applied.
    if (fleet.applyBudget && fleet.budgetsNow && fleet.digestsNow)
      try {
        const target = fleet.targetOf(loadConfig({ env }).config, env);
        const budgets = target ? fleet.budgetsNow({ store: target.store, env }) : null;
        if (target && budgets) {
          const r = fleet.applyBudget(pickFacts, {
            project: target.project,
            account: accountNameOf(acct.account, env),
            budgets,
            digests: fleet.digestsNow({ store: target.store }),
            ranks: ranksRead,
            now,
          });
          pickFacts = r.facts;
          if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
        }
      } catch (e) {
        homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no budget applied`);
      }
  }
  // The claims (fleet-claims.mjs, RISA-1194): the store's last fetched copy (claimsOf).
  const { placing, claimsTarget, claimsRead, lanes } = claimsOf({
    fleet,
    home,
    holds,
    away,
    homeMe,
    env,
    homeLines,
  });
  if (claimsTarget && claimsRead && fleet?.applyClaims && holds === true) {
    const r = fleet.applyClaims(pickFacts, claimsRead, { project: claimsTarget.project, machine: homeMe });
    pickFacts = r.facts;
    if (dryRun) homeLines.push(...r.notes.map((n) => `fleet: ${n}`));
  }
  // The resume after a limit: its claims before the pick, so the pick never counts them; after
  // the home step and the claims read, so away from the home it takes this machine's lanes only.
  // Its lines follow the pick's head.
  const { resume, resumeLines } = resumeOf(
    p,
    g,
    { drain, swap, limited },
    { dryRun, env, placing, away, claimsTarget, claimsRead, lanes },
  );
  // A dead session stalled on a limit still ahead (its own account's) waits for the resume;
  // with the usage watch off (RISA_USAGE_WATCH=off) none does: the pick reopens it.
  /** @type {Set<string>} */
  let stalls = new Set();
  try {
    if (p.usage && !drainSettings(env).off) stalls = stalledSessions(readReadings(p.usage), facts.now);
  } catch {
    /* no readings: none stalled */
  }
  for (const s of facts.sessions) if (!s.live && stalls.has(s.name)) s.stalled = true;
  /** @type {import("./dispatch-pick.mjs").Pick} */
  let choice = pick(pickFacts);
  // A design topic waiting only on its review: its backlog session hears, once per plan.
  try {
    for (const l of designStep(p, choice, pickFacts, { dryRun, env, now: facts.now })) out(l);
  } catch (e) {
    out(`design: ${e instanceof Error ? e.message : String(e)}`);
  }
  // A resume takes the tick's action: the pick's waits a tick.
  const resumeOpen = resume?.decision.acts.find((a) => a.type === "open");
  if (resumeOpen?.type === "open")
    choice = {
      action: "resume",
      session: resumeOpen.session,
      worktree: resumeOpen.worktree,
      why: resumeOpen.why,
      reasons: [
        ...(choice.topic && choice.action !== "none"
          ? [{ topic: choice.topic, why: `waits a tick: the resume of ${resumeOpen.session} goes first` }]
          : []),
        ...choice.reasons,
      ],
    };
  // Away from the home with claimed lanes (fleet-placement-2): the pick over those lanes alone
  // (awayFacts); its reopen or reopen ask of a claimed topic passes the home gate, as does the
  // resume of a claimed lane's session. laneCare: the tick takes one (placement waits on it).
  let laneCare = false;
  const laneSession = (/** @type {string | undefined} */ s) =>
    lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  if (homeBlocked && lanes.length) {
    if (choice.action === "resume" && laneSession(choice.session)) laneCare = true;
    else if (fleet?.awayFacts) {
      const lane = pick(fleet.awayFacts(pickFacts, { lanes }));
      if ((lane.action === "reopen" || lane.action === "ask") && lane.topic && lanes.includes(lane.topic)) {
        laneCare = true;
        const held = choice.action !== "none" && choice.topic && choice.topic !== lane.topic;
        choice = {
          ...lane,
          reasons: [
            ...lane.reasons,
            ...(held ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
          ],
        };
      }
    }
  }
  // Another machine's home: the pick's start, plan, reopen, ask or resume waits.
  if (homeBlocked && !laneCare && choice.action !== "none")
    choice = {
      action: "none",
      why: homeBlocked,
      reasons: [
        ...(choice.topic ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
        ...choice.reasons,
      ],
    };
  // The home's start (fleet-claims.mjs homeStep): it claims first, a refused claim skips it
  // naming the holder; one this machine can't run (the gate, the machine's lane cap) is the
  // digest's offer while its plan is on origin's trunk.
  /** The start's account (startAccountOf), picked once for the claim and the record. */
  let opensOn = /** @type {ReturnType<typeof startAccountOf> | undefined} */ (undefined);
  const accountOfStart = (/** @type {string} */ topic) => {
    if (opensOn !== undefined) return opensOn;
    try {
      opensOn = startAccountOf(p, { fleet, env, now, acct });
    } catch (e) {
      opensOn = null;
      out(`  prd-${topic}: no account picked (${e instanceof Error ? e.message : String(e)})`);
    }
    return opensOn;
  };
  /** @type {ReturnType<NonNullable<FleetDigest["homeStep"]>> | null} */
  let started = null;
  const claimer = claimsTarget;
  if (placing && fleet?.homeStep && fleet.claimIn && claimer && holds === true && !homeBlocked) {
    const { claimIn } = fleet;
    // The gate holds the pick's start: the start it would have chosen is the one offered.
    // A lone urgent item's hotfix is held by the gate and the lane cap as a start is (RISA-1743).
    const candidate =
      choice.action === "start" || choice.action === "hotfix"
        ? choice
        : choice.action === "none" && pickFacts.busy
          ? pick({ ...pickFacts, busy: false })
          : null;
    try {
      const m = loadMachineConfig({ env });
      const at = new Date(now).toISOString();
      started = fleet.homeStep({
        project: claimer.project,
        machine: homeMe,
        choice: candidate,
        offered: g.state.offer ?? null,
        gate: g.gate,
        laneRoom: fleet.runningLanes ? { cap: laneCapOf(m), running: fleet.runningLanes(m, { now }) } : null,
        published: (topic) => publishedPlan(p.main, topic, env),
        claim: (topic) => {
          const account = accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env);
          if (dryRun)
            return {
              holder: {
                project: claimer.project,
                topic,
                machine: homeMe,
                account,
                at,
                renewedAt: at,
                state: /** @type {const} */ ("running"),
              },
            };
          return claimIn(claimer.store, { project: claimer.project, topic, machine: homeMe, account, at });
        },
        now,
      });
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no claim or offer`);
    }
    if (started) {
      homeLines.push(
        ...started.lines.map((l) => (dryRun ? l.replace(/^fleet: claimed/, "fleet: would claim") : l)),
      );
      const topic = candidate?.topic;
      if (topic && !started.start && started.why) {
        const why = started.why;
        choice = {
          action: "none",
          why: choice.action === "start" || choice.action === "hotfix" ? `${topic}: ${why}` : choice.why,
          reasons: [{ topic, why }, ...choice.reasons.filter((r) => r.topic !== topic)],
        };
      }
      const offer = started.offer;
      if (!dryRun && JSON.stringify(offer) !== JSON.stringify(g.state.offer ?? null))
        updateState(p.state, (s) => {
          if (offer) s.offer = offer;
          else delete s.offer;
        });
    }
  }
  // The placement (fleet-queue.mjs placeTick): away from the home, no brake on and no claimed
  // lane cared for, the queue's first offer this machine can run, when it is this project's.
  /** The topic placed here this tick: its claim this machine's, its start this tick's. */
  let placed = /** @type {string | null} */ (null);
  const placer = claimsTarget;
  if (
    placing &&
    away &&
    !laneCare &&
    placer &&
    claimsRead &&
    fleet?.placeTick &&
    fleet.queueNow &&
    fleet.hereOf &&
    fleet.claimIn &&
    fleet.dropIn &&
    fleet.readinessOf &&
    !facts.paused &&
    (facts.drain?.state ?? "normal") === "normal"
  )
    try {
      placed = placeStep(p, {
        fleet: /** @type {Required<FleetDigest>} */ (fleet),
        target: placer,
        machine: homeMe,
        gate: g.gate,
        env,
        now,
        dryRun,
        account: (topic) => accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env),
        start: (topic, why) => {
          choice = {
            action: "start",
            topic,
            why,
            reasons: choice.reasons.filter((r) => r.topic !== topic),
          };
        },
        out: (l) => homeLines.push(l),
      });
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; nothing placed`);
    }
  // A dry run names a hold's date and reason beside it (the list rows carry them; a bare hold prints as it was).
  if (dryRun) {
    const since = new Map(
      pickFacts.rows
        .filter((/** @type {{ held?: unknown }} */ r) => r.held)
        .map((/** @type {{ topic: string, held?: { date: string, why: string } }} */ r) => [
          r.topic,
          heldText(r),
        ]),
    );
    choice = {
      ...choice,
      reasons: choice.reasons.map((r) =>
        r.topic && since.has(r.topic) && r.why.startsWith("on hold")
          ? { ...r, why: `on hold since ${since.get(r.topic)}${r.why.slice("on hold".length)}` }
          : r,
      ),
    };
  }
  const head = formatPick(choice);
  // A dry run names each triaged item whose topic has no row: nothing picks it up (RISA-1291).
  if (dryRun) {
    const listed = backlog(p.main, ["list", "--json"]);
    if (listed.ok)
      try {
        head.push(...noRowLines(JSON.parse(listed.out), facts.rows));
      } catch {
        /* an unreadable list names none */
      }
  }
  if (g.gate.busy)
    head.splice(
      1,
      0,
      `  (the 5-minute load ${Math.round((g.gate.load ?? 0) * 10) / 10} is over ${g.gate.threshold})`,
    );
  lines.push(...head, ...resumeLines, ...homeLines);

  // The digest (fleet-digest.mjs): after the pick, only while this machine holds the home.
  if (fleet && home && holds === true)
    try {
      lines.push(
        ...fleetStep(p, g, {
          fleet,
          env,
          now,
          dryRun,
          machine: homeMe,
          choice,
          account: acct.account,
          offer: started?.offer ?? null,
          toolRoot,
        }),
      );
    } catch (e) {
      out(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The machine record (fleet-machine.mjs): the inbox keeper's dispatcher only, home held or not.
  if (fleet?.machineStep && home && keepsInbox)
    try {
      lines.push(...machineTick(p, g, { fleet, env, now, dryRun, machine: homeMe }));
    } catch (e) {
      out(`fleet: ${e instanceof Error ? e.message : String(e)}`);
    }
  // The unblock pass (RISA-1268): only where the digest is written, the home held here, or
  // anywhere for a project with no inbox, so one machine a project flips and tells.
  try {
    if ((home && holds === true) || (holds === null && !inboxStore(loadConfig({ env }).config)))
      lines.push(...unblockStep(p, g, { dryRun, env, now }));
  } catch (e) {
    out(`unblock: failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The lanes' accounts and claims (laneSteps), home or not.
  laneSteps(p, {
    fleet,
    env,
    now,
    acct,
    dryRun,
    out,
    placing,
    claimsTarget,
    claimsRead,
    homeMe,
    holds,
    rows: facts.rows,
    worktrees: facts.worktrees,
    claimed: placed ?? (started?.start ? (choice.topic ?? null) : null),
    account: (topic) => accountOfStart(topic)?.account.name ?? accountNameOf(acct.account, env),
  });

  // The pickup: beside the pick, never in its way.
  pickupStep(p, g, { dryRun, out, env });

  // The drain's actions and the job tick: beside the pick; a failure is one line each.
  let watched = drainJobsStep(p, g, { drain, swap, swapError, auto, acct }, { dryRun, env, out });

  // The home's gates hold the automatic rotations too: no fresh session on a machine that lost it (RISA-1084).
  // Away from the home, placement on: this machine's claimed lanes here are rotated as at home.
  /** @type {import("./dispatch-context.mjs").RotationGates} */
  const gates = { project: homeBlocked, inbox: homeInbox };
  if (placing && away && claimsTarget && claimsRead) gates.lanes = lanes;
  // The context follow-up: apart from the pick, and never in the way of its action.
  // Not while limited: a rotation or its question's helper opens a claude.
  try {
    if (!limited && contextStep(p, g, { dryRun, env, out, gates })) watched = true;
  } catch (e) {
    out(`context: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The stuck orchestrator: apart from the pick, like the context follow-up.
  try {
    if (!limited && stuckStep(p, g, { dryRun, env, out, every, gates })) watched = true;
  } catch (e) {
    out(`stuck: ${e instanceof Error ? e.message : String(e)}`);
  }

  // A headless session's question, pushed for it (RISA-438). Not while limited: the helper is a claude.
  try {
    if (!limited && pushStep(p, g, { dryRun, env, out })) watched = true;
  } catch (e) {
    out(`push: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The finish of a landed topic: after the pick, one topic a tick.
  try {
    if (finishStep(p, g, drain, { dryRun, env, out })) watched = true;
  } catch (e) {
    out(`finish: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The land-idle backstop: an orchestrator idle after a landing with no rotation since.
  try {
    if (landIdleStep(p, g, drain, { dryRun, env, out, gates })) watched = true;
  } catch (e) {
    out(`land-idle: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The keep-alive, beside the pick: it takes no slot, so the pick's action still happens.
  // The inbox session waits until its folder is trusted (Claude Code's own files, only read).
  /** @type {Record<string, string>} */
  const unready = {};
  // The inbox kind reads the inbox home alone, the backlog kind the project's (RISA-1079).
  // The tender tends this project's lanes, so it waits with the backlog kind (queue-tender),
  // and the coordinator reads this project's mailbox, so it waits too (agent-roles).
  if (homeBlocked) unready.backlog = unready[TENDER_KIND] = unready[COORDINATOR_KIND] = homeBlocked;
  if (homeInbox) unready.inbox = homeInbox;
  if (env.RISA_KEEP_SESSIONS !== "off" && !unready.inbox) {
    const why = inboxUntrusted(inboxDirOf(records.find((r) => r.name === "inbox")?.record, env));
    if (why) unready.inbox = why;
    try {
      if (inboxReportStep(p, why, { dryRun, env, out })) watched = true;
    } catch (e) {
      out(`keep-alive inbox: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const keepDecisions = keepAliveDecision({
    kinds: keptKinds(env, { hub: hubConfigured(env) }),
    unready,
    sessions: facts.sessions,
    processes: processLines(env),
    keep: readState(p.state).keepAlive ?? {},
    // Draining or limited holds it like a pause: a kept session is a reopen.
    paused: facts.paused || drain.state !== "normal",
    off: env.RISA_KEEP_SESSIONS === "off",
    now,
    claude: claudeName(env),
    work: facts.work,
    project: projectName(env),
  });
  for (const d of keepDecisions)
    if (dryRun || d.action !== "none")
      out(
        `keep-alive ${d.kind}: ${d.action === "none" ? d.why : `${dryRun && (d.kind === TENDER_KIND || d.kind === COORDINATOR_KIND) && d.action === "open" ? "would open" : d.action} (${d.why})`}`,
      );

  // Session requests: after the keep-alive (a kept session it opens counts), before starts.
  const requested = (/** @type {boolean} */ dry) => {
    // Limited: a request waits until the reset (opening it would spend extra usage).
    if (limited) return false;
    // Another machine's home: a requested session (backlog-kind, the only kind) waits with the rest.
    if (homeBlocked) {
      if (dry) out(`session request: waits (${homeBlocked})`);
      return false;
    }
    try {
      const starting = keepDecisions.filter((d) => d.action === "open").map((d) => d.kind);
      return requestStep(p, g, { dryRun: dry, env, out, starting });
    } catch (e) {
      out(`session request: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };

  if (dryRun) {
    requested(true);
    out("(dry run: nothing written, nothing opened)");
    for (const l of lines) say(l);
    return { lines, action: choice.action, acted: false, mail, laneCare };
  }

  // The pinned release's scripts, read now (RISA-1125): a pin this tick's pickup moved counts.
  const bin = launchBin({ main: p.main, env });
  const openTab = (/** @type {string} */ line, /** @type {string} */ title) =>
    run("bash", [join(bin, "open-session.sh"), "--command", line, "--title", title, "--background"], {
      cwd: p.main,
    });
  const result = (/** @type {{ ok: boolean, code: number | null, out: string, err: string }} */ r) =>
    r.ok
      ? r.out.split("\n").pop() || "ok"
      : `failed (exit ${r.code ?? "timeout"}): ${(r.err || r.out).split("\n").pop()}`;
  /** An opener that exited non-zero: the tab never opened (no death, no count; a later tick retries). */
  const neverOpened = (/** @type {{ ok: boolean, code: number | null, out: string, err: string }} */ r) =>
    `its tab never opened, not counted as a death (${result(r)}); a later tick retries`;

  let keptActed = false;
  for (const d of keepDecisions) {
    if (d.reset)
      updateState(p.state, (s) => {
        delete s.keepAlive?.[d.kind];
      });
    if (d.action === "open") {
      // A session that came up since the facts were read keeps its record.
      const current = readRecord(p.sessions, d.kind);
      if (current && isLive(current, processOf(current.pid ?? 0))) {
        out(`  ${d.kind}: came up meanwhile, nothing opened`);
        continue;
      }
      keptActed = true;
      const before = readState(p.state).keepAlive?.[d.kind];
      writeRecord(p.sessions, d.kind, {
        kind: d.kind,
        managed: true,
        pid: undefined,
        started: undefined,
        ended: undefined,
        exit: undefined,
        rotating: undefined,
      });
      updateState(p.state, (s) => {
        s.keepAlive = {
          ...s.keepAlive,
          [d.kind]: { deaths: d.deaths ?? 0, openedAt: now },
        };
      });
      const r = run("bash", [join(bin, "open-session.sh"), d.kind, "--background"], { cwd: p.main });
      // A tab that never opened is no quick death: the entry goes back as it was.
      if (!r.ok)
        updateState(p.state, (s) => {
          s.keepAlive = { ...s.keepAlive };
          if (before) s.keepAlive[d.kind] = before;
          else delete s.keepAlive[d.kind];
        });
      out(`  ${d.kind}: ${r.ok ? result(r) : neverOpened(r)}`);
    } else if (d.action === "ask") {
      keptActed = true;
      // It waits, like the reopen question: an open burns usage, so it never defaults.
      const args = [
        "ask",
        "--topic",
        d.kind,
        "--question",
        d.text ?? "",
        "--session",
        KEEP_SESSION,
        "--waits",
      ];
      for (const o of d.options ?? []) args.push("--option", o);
      const r = run("node", [join(bin, "ask.mjs"), ...args], {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      });
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`  filing the keep-alive ask failed: ${result(r)}`);
        continue;
      }
      updateState(p.state, (s) => {
        s.keepAlive = {
          ...s.keepAlive,
          [d.kind]: { ...s.keepAlive?.[d.kind], deaths: d.deaths, asked: { id } },
        };
      });
      out(`  filed ask ${id}`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = openTab(
        helperLine({ main: p.main, ...helperClaude(p.main, env), line: push }),
        HELPER_SESSION,
      );
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${result(helper)}`);
    }
  }

  // A managed tender or coordinator on an older release whose prompt changed is ended and
  // reopened on the release this project launches on (RISA-1559; release-cycle.mjs).
  // Not while the work switch is off (facts.work), as the keep-alive opens nothing then.
  if (
    facts.work?.on !== false &&
    !facts.paused &&
    drain.state === "normal" &&
    !homeBlocked &&
    env.RISA_KEEP_SESSIONS !== "off"
  )
    try {
      const kinds = keptKinds(env, { hub: hubConfigured(env) });
      const cycled = cycleSessions({
        main: p.main,
        // An unpinned repo's: the release the link runs, not this dispatcher's own folder.
        root: cycleTarget({ main: p.main, fallback: dirname(bin), env }),
        work: facts.work,
        // The keep-alive's start grace for a reopened kind; put back when its reopen fails.
        opening: (kind) => {
          const before = readState(p.state).keepAlive?.[kind];
          updateState(p.state, (s) => {
            s.keepAlive = cycledEntry(s.keepAlive, kind, now);
          });
          return () =>
            updateState(p.state, (s) => {
              s.keepAlive = { ...s.keepAlive };
              if (before) s.keepAlive[kind] = before;
              else delete s.keepAlive[kind];
            });
        },
        sessions: p.sessions,
        landingDir: p.landing,
        env,
        kinds,
        out,
        run,
      });
      if (cycled.some((a) => a.action === "cycle")) keptActed = true;
    } catch (e) {
      out(`release-cycle: ${e instanceof Error ? e.message : String(e)}`);
    }

  if (requested(false)) keptActed = true;

  // The resume's acts: ending a live stalled session, or this tick's one resume.
  if (resumeActStep(p, g, resume, { homeBlocked, laneCare, choice, now, out, env })) keptActed = true;

  switch (choice.action) {
    case "start":
    case "plan": {
      const topic = /** @type {string} */ (choice.topic);
      const kind = choice.action === "start" ? "prd" : "plan";
      const name = kind === "prd" ? topic : `plan-${topic}`;
      const session = `${kind}-${topic}`;
      const dir = join(p.loops, name);
      const fresh = !existsSync(dir);
      // An earlier session of the topic still live (its worktree gone) is ended first (RISA-1249).
      if (!endSuperseded(p, env, session, out)) break;
      // Undoes this tick's worktree (rm.sh takes its record too), leaving the
      // registry row alone (--no-registry: a fresh prd/ branch counts as merged,
      // so rm.sh could mark the topic done or clear a standing row's hot files).
      // A placed start that never ran gives its claim back (placeStep's claim).
      const unplace = () => {
        if (placed !== topic || !claimsTarget || !fleet?.dropIn) return "";
        try {
          fleet.dropIn(claimsTarget.store, { project: claimsTarget.project, topic, by: homeMe });
          return `; its claim on ${claimsTarget.project}/${topic} dropped`;
        } catch (e) {
          return `; dropping its claim failed (${e instanceof Error ? e.message : String(e)})`;
        }
      };
      const undo = (/** @type {boolean} */ force) => {
        const gone = run("bash", [join(bin, "rm.sh"), name, "--no-registry", ...(force ? ["--force"] : [])], {
          cwd: p.main,
        });
        return gone.ok ? `; ${name} removed` : `; removing ${name} ${result(gone)}`;
      };
      if (fresh) {
        const made = run("bash", [join(bin, "new.sh"), kind, topic], {
          cwd: p.main,
          timeout: SETUP_TIMEOUT_MS,
        });
        // A new.sh that failed after making the worktree: it goes (forced: it
        // holds nothing but this tick's half setup), so no worktree without a
        // managed record holds a slot as one opened by hand; a later tick retries.
        const partial = !made.ok && existsSync(dir) ? undo(true) : "";
        out(`  new.sh ${kind} ${topic}: ${result(made)}${partial}${made.ok ? "" : unplace()}`);
        if (!made.ok) break;
      }
      // The account it opens on (headroomAccount): every launch of the session, rotations
      // included, takes the record's (host.mjs claudeChoiceFor). None: today's choice.
      if (choice.action === "start") accountOfStart(topic);
      // A standing start is remembered (RISA-1569): closed again with nothing runnable, it is parked.
      // A start below the wave minimum is its go's one wave (RISA-1658): spent, and logged with who and why.
      // So is the urgent start a go turned from a lone item's hotfix into a wave (RISA-1659).
      const lone =
        choice.action === "start" && topic === URGENT_TOPIC && !!loneUrgent({ ...facts, waveGo: {} });
      const go =
        choice.action === "start" && (belowWave(facts, topic) || lone) ? facts.waveGo?.[topic] : undefined;
      if (go && spendGo(p.waveGo, topic))
        out(
          lone
            ? `  ${topic}: one urgent item, a wave and not a hotfix on ${goText(go)}; the go is spent`
            : `  ${topic}: below the wave minimum on ${goText(go)}; the go is spent`,
        );
      if (choice.action === "start") {
        const run = standingRun(facts, topic);
        updateState(p.state, (s) => {
          s.standing ??= {};
          if (run) s.standing[topic] = run;
          else delete s.standing[topic];
        });
      }
      if (opensOn) out(`  ${session}: on account ${opensOn.account.name} (${opensOn.why})`);
      // An earlier headless run's fields go (session.sh's tab path keeps a record's fields, and
      // a headless launch writes its own), so a tab session, the fallback's too, has none.
      writeRecord(p.sessions, session, {
        kind,
        topic,
        managed: true,
        auto: true,
        headless: undefined,
        sessionId: undefined,
        bgId: undefined,
        configDir: undefined,
        settingsFile: undefined,
        account: opensOn?.account.name,
        accountAt: opensOn ? new Date(now).toISOString() : undefined,
      });
      const model = plannerModel(facts.rows.find((r) => r.topic === topic));
      // A plan of a draft row restarts its stopped planner: counted once it opened (rule 6),
      // against the count rule 2's reopens share.
      const restarted = () => {
        if (choice.action === "plan" && facts.rows.find((r) => r.topic === topic)?.state === "draft")
          updateState(p.state, (s) => countRestart(s, topic));
      };
      const line = { kind, topic, dir, wrapper: join(bin, "session.sh"), model };
      // A kind the machine lists under `headless` (RISA-438): run here, no tab; a failure opens one.
      let failed = "";
      /** @type {string[]} */
      let kinds = [];
      try {
        kinds = headlessKinds(loadMachineConfig({ env }));
      } catch {
        /* a machine config that doesn't load: a tab, as without one */
      }
      if (kinds.includes(kind)) {
        const bg = run("bash", ["-c", sessionLine({ ...line, headless: true })], { cwd: p.main });
        if (bg.ok) {
          restarted();
          out(`  ${session}: started headless (${result(bg)})`);
          break;
        }
        failed = `headless launch failed (${(bg.err || bg.out).split("\n").pop() || `exit ${bg.code ?? "timeout"}`}); `;
      }
      const opened = openTab(sessionLine(line), session);
      if (opened.ok) {
        restarted();
        out(`  ${session}: ${failed ? `${failed}opened in a tab` : result(opened)}`);
      } else {
        // The tab never opened: not a death. The worktree made for it goes, so it
        // holds no slot and a later tick starts again.
        out(`  ${session}: ${failed}${neverOpened(opened)}${fresh ? undo(false) : ""}${unplace()}`);
        // A start that never ran closed nothing: no parking on it, and its go stays.
        if (choice.action === "start") updateState(p.state, (s) => void delete s.standing?.[topic]);
        if (go) writeGo(p.waveGo, topic, go);
      }
      break;
    }
    case "hotfix": {
      // A lone urgent item (RISA-1659): `hotfix <name> --item <id> --by agent --open`, with no
      // terminal, makes the worktree, opens its session through open-session.sh --background (a
      // start's open path) and claims the item. A failed one logs and changes nothing: the item
      // stays waiting for a later tick.
      const name = /** @type {string} */ (choice.name);
      const item = /** @type {string} */ (choice.item);
      const r = run(
        "bash",
        [join(bin, "prd.sh"), "hotfix", name, "--item", item, "--by", "agent", "--open"],
        { cwd: p.main, timeout: SETUP_TIMEOUT_MS },
      );
      out(
        `  hotfix-${name} for ${item}: ${result(r)}${r.ok ? "" : `; ${item} is left waiting, a later tick retries`}`,
      );
      break;
    }
    case "reopen": {
      const session = /** @type {string} */ (choice.session);
      // A live claude the dead record no longer names is ended first (RISA-1249).
      if (!endSuperseded(p, env, session, out)) break;
      const r = run(
        "bash",
        [join(bin, "open-session.sh"), /** @type {string} */ (choice.worktree), "--background"],
        {
          cwd: p.main,
        },
      );
      // Counted only once its tab opened: one that never did is retried uncounted. A planner's
      // reopen counts against its topic's restarts (shared with rule 6's plan of a draft).
      if (r.ok)
        updateState(p.state, (s) => {
          if (session.startsWith("plan-")) countRestart(s, session.slice(5));
          else s.reopens = { ...s.reopens, [session]: (s.reopens?.[session] ?? 0) + 1 };
        });
      out(`  ${session}: ${r.ok ? result(r) : neverOpened(r)}`);
      break;
    }
    case "ask": {
      const session = /** @type {string} */ (choice.session);
      const topic = /** @type {string} */ (choice.topic);
      // Its own question waits: a reopen burns usage (money), so it never defaults.
      const args = [
        "ask",
        "--topic",
        topic,
        "--question",
        choice.text ?? "",
        "--session",
        DISPATCH_SESSION,
        "--waits",
      ];
      for (const o of choice.options ?? []) args.push("--option", o);
      const r = run("node", [join(bin, "ask.mjs"), ...args], {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      });
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`  filing the ask failed: ${result(r)}`);
        break;
      }
      updateState(p.state, (s) => {
        s.asked = { ...s.asked, [session]: { id, topic } };
      });
      const push = pushLineOf(r.out);
      out(`  filed ask ${id}`);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        break;
      }
      const helper = openTab(
        helperLine({ main: p.main, ...helperClaude(p.main, env), line: push }),
        HELPER_SESSION,
      );
      out(
        helper.ok
          ? `  ${HELPER_SESSION}: ${result(helper)}`
          : `  ${HELPER_SESSION} didn't start (ignored): ${result(helper)}`,
      );
      break;
    }
    default:
      if (!keptActed && tidyDue(readState(p.state), now, { action: choice.action, paused: facts.paused })) {
        const r = run("node", [join(bin, "tidy-cli.mjs"), "--yes"], { cwd: p.main });
        updateState(p.state, (s) => void (s.lastTidy = now));
        out(`tidy --yes: ${result(r)}`);
        for (const l of lines) say(l);
        return { lines, action: "tidy", acted: true, mail, laneCare };
      }
  }
  for (const l of lines) say(l);
  return {
    lines,
    action: choice.action,
    acted: choice.action !== "none" || watched || keptActed,
    mail,
    laneCare,
  };
}

// ---- the command line ------------------------------------------------------------

const stamp = (/** @type {number} */ ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

export function parse(
  /** @type {string[]} */ argv,
  ids = /** @type {ReturnType<typeof import("./config.mjs").backlogIds> | null} */ (null),
) {
  const o = {
    every: 60,
    once: false,
    dryRun: false,
    pause: /** @type {string | null} */ (null),
    until: /** @type {string | null} */ (null),
    resume: false,
    stop: false,
    restart: false,
    everySet: false,
    restarted: /** @type {string | null} */ (null),
    cap: /** @type {string | null} */ (null),
    allow: /** @type {string | null} */ (null),
    waveMin: /** @type {string | null} */ (null),
    waveGo: /** @type {string | null} */ (null),
    by: /** @type {string | null} */ (null),
    why: /** @type {string | null} */ (null),
    reexec: /** @type {string | null} */ (null),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--every") {
      o.every = Number(argv[++i]);
      if (!(o.every > 0)) throw new Error("--every takes a number of seconds");
      o.everySet = true;
    } else if (a === "--once") o.once = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--pause") o.pause = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "";
    else if (a === "--until") {
      const id = untilId(argv[i + 1], ids ?? undefined);
      if (!id) throw new Error("--until takes an item id (RISA-n)");
      o.until = id;
      i++;
      // `--pause --until RISA-n <why>`: the why may follow the id.
      if (argv[i + 1] && !argv[i + 1].startsWith("--") && o.pause === "") o.pause = argv[++i];
    } else if (a === "--resume") o.resume = true;
    else if (a === "--stop") o.stop = true;
    else if (a === "--restart") o.restart = true;
    else if (a === "--restarted") o.restarted = argv[++i] ?? "";
    // (internal: the stopped one's pid, passed by --restart: its keep-alive stops are kept)
    else if (a === "--cap") {
      const v = argv[++i] ?? "";
      if (v !== "default" && !(/^[0-9]+$/.test(v) && Number(v) >= 1 && Number(v) <= MAX_CAP))
        throw new Error(`--cap takes a number from 1 to ${MAX_CAP}, or default`);
      o.cap = v;
    } else if (a === "--allow") {
      const v = argv[++i] ?? "";
      if (v !== "none" && !allowableTopic(v)) throw new Error("--allow takes a topic, or none");
      o.allow = v;
    } else if (a === "--wave-min") {
      const v = argv[++i] ?? "";
      if (v !== "default" && !(/^[1-9][0-9]?$/.test(v) && Number(v) <= MAX_WAVE_MIN))
        throw new Error(`--wave-min takes a number from 1 to ${MAX_WAVE_MIN}, or default`);
      o.waveMin = v;
    } else if (a === "--wave-go") {
      const v = argv[++i] ?? "";
      if (!allowableTopic(v)) throw new Error("--wave-go takes a topic");
      o.waveGo = v;
      if (argv[i + 1] === "none") o.why = argv[++i];
    } else if (a === "--by") {
      const v = argv[++i] ?? "";
      if (!GO_BY.includes(v)) throw new Error(`--by takes ${GO_BY.join(" or ")}`);
      o.by = v;
    } else if (a === "--why") {
      o.why = (argv[++i] ?? "").trim();
      if (!o.why) throw new Error("--why takes a reason");
    } else if (a === "--reexec") o.reexec = argv[++i] ?? "";
    // (internal: the old code's hash, passed by the re-exec)
    else if (a === "-h" || a === "--help") o.help = true;
    else
      throw new Error(
        `dispatch: unknown argument ${a} (--every <s>, --once, --dry-run, --pause [<why>] [--until <id>], --resume, --stop, --restart, --cap <n>|default, --allow <topic>|none, --wave-min <n>|default, --wave-go <topic> --by user|coordinator --why <text>)`,
      );
  }
  if (o.until !== null && o.pause === null) throw new Error("--until goes with --pause");
  if ((o.by !== null || o.why !== null) && o.waveGo === null)
    throw new Error("--by and --why go with --wave-go");
  if (o.waveGo !== null && o.why !== "none" && (o.by === null || o.why === null))
    throw new Error("--wave-go takes --by user|coordinator and --why <text> (or none, to take it back)");
  return o;
}

/**
 * The log entry a start (or a re-exec, or a restart) writes: HEAD, then PIN (pin.mjs's
 * warning that the project pins another risa than the release running) when there is one.
 * @param {string} head @param {string | null} pin
 */
export const startLines = (head, pin) => (pin ? [head, pin] : [head]);

async function main() {
  let o;
  try {
    o = parse(process.argv.slice(2));
  } catch (e) {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
  if (o.help) {
    const text = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
    console.log(
      text
        .slice(1, 19)
        .map((l) => l.replace(/^\/\/ ?/, ""))
        .join("\n"),
    );
    return;
  }
  const p = pathsOf(mainCheckout());
  const log = (/** @type {string[]} */ lines, /** @type {number} */ now) => {
    mkdirSync(p.loops, { recursive: true });
    appendFileSync(
      p.log,
      lines.map((l, i) => (i ? (l.startsWith("  ") ? l : `  ${l}`) : `${stamp(now)} ${l}`)).join("\n") + "\n",
    );
  };

  if (o.cap !== null) {
    const now = nowOf();
    const before = prdCapOf(p.cap);
    mkdirSync(p.loops, { recursive: true });
    if (o.cap === "default") {
      if (existsSync(p.cap)) unlinkSync(p.cap);
    } else {
      const tmp = `${p.cap}.${process.pid}`;
      writeFileSync(tmp, `${o.cap}\n`);
      renameSync(tmp, p.cap);
    }
    const after = prdCapOf(p.cap);
    const line = `PRD cap ${after.cap} (${after.from}; was ${before.cap})`;
    log([line], now);
    try {
      createNotice(p.notices, { text: `${line}: running PRDs finish; new starts wait under it`, now });
    } catch {
      /* the cap is stored; a notice that can't post changes nothing */
    }
    const holder = lockHolder(p.lock);
    const running = worktreesOf(p.main).filter((w) => branchKinds().is(w.branch, "prd")).length;
    console.log(
      `${line}. ${running} PRD worktrees now: ${
        running >= after.cap
          ? `none start until fewer than ${after.cap} remain (running ones finish)`
          : `${after.cap - running} more may start`
      }; ${holder ? `the dispatcher (pid ${holder}) reads it on its next tick` : "no dispatcher is running"}.`,
    );
    return;
  }
  if (o.waveMin !== null) {
    const now = nowOf();
    const before = waveMinOf(p.waveMin);
    mkdirSync(p.loops, { recursive: true });
    storeWaveMin(p.waveMin, o.waveMin);
    const after = waveMinOf(p.waveMin);
    const line = `wave minimum ${after.min} (${after.from}; was ${before.min})`;
    log([line], now);
    const holder = lockHolder(p.lock);
    console.log(
      `${line}: a non-urgent fixes topic starts, or cuts its next wave, with ${after.min} waiting; ${holder ? `the dispatcher (pid ${holder}) reads it on its next tick` : "no dispatcher is running"}.`,
    );
    return;
  }
  if (o.waveGo !== null) {
    const now = nowOf();
    const topic = o.waveGo;
    let line;
    if (o.why === "none")
      line = `${topic}: ${spendGo(p.waveGo, topic) ? "its wave go is taken back" : "had no wave go"}`;
    else {
      const go = { by: /** @type {string} */ (o.by), why: /** @type {string} */ (o.why), at: stamp(now) };
      writeGo(p.waveGo, topic, go);
      line =
        topic === URGENT_TOPIC
          ? `${topic}: one wave for a lone urgent item, not a hotfix, on ${goText(go)}`
          : `${topic}: one wave below the wave minimum (${waveMinOf(p.waveMin).min}) on ${goText(go)}`;
    }
    log([line], now);
    console.log(`${line}.`);
    return;
  }
  if (o.allow !== null) {
    const now = nowOf();
    const before = readAllowance(p.allow);
    mkdirSync(p.loops, { recursive: true });
    if (o.allow === "none") {
      if (existsSync(p.allow)) unlinkSync(p.allow);
    } else {
      const tmp = `${p.allow}.${process.pid}`;
      writeFileSync(tmp, `${o.allow}\n`);
      renameSync(tmp, p.allow);
    }
    const after = readAllowance(p.allow);
    const line = after
      ? `drain allowance: ${after} starts, plans, reopens and resumes past the drain line, until the stop (was ${before ?? "none"})`
      : `drain allowance: none (was ${before ?? "none"})`;
    log([line], now);
    const holder = lockHolder(p.lock);
    console.log(
      `${line}; ${holder ? `the dispatcher (pid ${holder}) reads it on its next tick` : "no dispatcher is running"}.`,
    );
    return;
  }
  if (o.pause !== null || o.resume) {
    if (o.pause !== null && o.resume) throw new Error("--pause or --resume, not both");
    const now = nowOf();
    updateState(p.state, (s) => {
      s.paused =
        o.pause !== null
          ? {
              at: stamp(now),
              why: o.pause || (o.until ? `until ${o.until} ships` : "paused by hand"),
              ...(o.until ? { until: o.until } : {}),
            }
          : null;
    });
    const line =
      o.pause !== null
        ? `paused${o.until ? ` until ${o.until} ships` : ""}${o.pause ? `: ${o.pause}` : ""}`
        : "resumed";
    log([line], now);
    const holder = lockHolder(p.lock);
    console.log(
      `Dispatcher ${line}${holder ? ` (pid ${holder} reads it on its next tick)` : " (none is running)"}.`,
    );
    return;
  }
  if (o.stop) {
    const holder = lockHolder(p.lock);
    if (!holder) {
      console.log("No dispatcher is running.");
      return;
    }
    console.log(
      (await stopHolder(p, holder, "--stop"))
        ? `Stopped the dispatcher (pid ${holder}).`
        : `Sent TERM to the dispatcher (pid ${holder}); it hasn't exited yet.`,
    );
    return;
  }
  if (o.restart) {
    const was = lockHolder(p.lock);
    // No tab to open (neither iTerm2 nor tmux): refuse before stopping anything. A detached one
    // would end at the start's own check below, so either way none would run.
    if (!canOpenTabs()) {
      console.error(
        `${toolCmd.prd}: --restart needs a terminal tab (iTerm2, else tmux) for the new dispatcher, as dispatch does to open sessions, and none can open here (${tabsHost().where}); ${was ? `the running one (pid ${was}) was left running` : "none was started"}`,
      );
      process.exit(1);
    }
    const every = o.everySet ? o.every : (was && everyOf(was, readState(p.state))) || 60;
    if (was && !(await stopHolder(p, was, "--restart"))) {
      console.error(
        `${toolCmd.prd}: sent TERM to the dispatcher (pid ${was}); it hasn't exited, so none was started`,
      );
      process.exit(1);
    }
    // Through the tool's command, so the new one runs the release it points to now.
    const line = `cd ${sh(p.main)} && ${toolCmd.prd} dispatch --every ${every}${was ? ` --restarted ${was}` : ""}`;
    const r = run(
      "bash",
      [join(HERE, "open-session.sh"), "--command", line, "--title", "dispatch", "--background"],
      {
        cwd: p.main,
      },
    );
    if (!r.ok) {
      console.error(
        `${toolCmd.prd}: couldn't open the dispatcher's tab: ${(r.err || r.out).split("\n").pop()}`,
      );
      process.exit(1);
    }
    const limit = Number(process.env.RISA_DISPATCH_START_SECS || 60) * 1000;
    const deadline = Date.now() + limit;
    /** @type {{ pid: number, hash: string | null } | null} */
    let now = null;
    while (!now && Date.now() < deadline) {
      const pid = lockHolder(p.lock);
      const code = readState(p.state).code;
      if (pid && pid !== was && code?.pid === pid) now = { pid, hash: code.hash };
      else await new Promise((res) => setTimeout(res, 100));
    }
    if (!now) {
      console.error(
        `${toolCmd.prd}: the new dispatcher didn't take its lock within ${limit / 1000}s (its tab opened)`,
      );
      process.exit(1);
    }
    log([`restart: pid ${was ?? "none"} -> ${now.pid}, code ${now.hash ?? "unknown"}`], nowOf());
    console.log(
      `Restarted the dispatcher: pid ${was ?? "none"} -> ${now.pid}, code ${now.hash ?? "unknown"} (every ${every}s${was ? ", keep-alive kept" : ""}).`,
    );
    return;
  }
  await loadHome();
  if (o.dryRun) {
    tick(p, { dryRun: true });
    return;
  }

  if (!canOpenTabs()) {
    console.error(
      `${toolCmd.prd}: dispatch needs a terminal tab (iTerm2, else tmux) to open sessions, and none can open here (${tabsHost().where}); --dry-run shows what it would do`,
    );
    process.exit(1);
  }
  const lock = takeLock(p.lock);
  if (!lock.ok) {
    console.error(`${toolCmd.prd}: a dispatcher is already running (pid ${lock.pid}); --stop ends it`);
    process.exit(1);
  }
  // Every way out logs why and marks the state stopped (RISA-1037), once: a gone pid
  // with no mark is then a crash or a SIGKILL.
  let ended = false;
  const markEnd = (
    /** @type {string} */ why,
    /** @type {{ line?: string | null, release?: boolean }} */ {
      line = `stopped (${why})`,
      release = true,
    } = {},
  ) => {
    if (ended) return;
    ended = true;
    const now = nowOf();
    try {
      if (line) log([line], now);
    } catch {
      /* no log: the mark still says why */
    }
    try {
      updateState(p.state, (s) => {
        s.stopped = { pid: process.pid, stoppedAt: stamp(now), why };
        s.stopRequest = null;
      });
    } catch {
      /* an unwritable state: the log line says why */
    }
    if (release) releaseLock(p.lock);
  };
  setOnEnd(markEnd);
  const stop = (/** @type {string} */ sig) => {
    if (ended) return;
    const req = readState(p.state).stopRequest;
    const by = req?.pid === process.pid ? req.by : "";
    markEnd(by ? `${sig} by ${by}` : sig, { line: `stopped (${sig})${by ? ` by ${by}` : ""}` });
    process.exit(0);
  };
  const crash = (/** @type {string} */ what, /** @type {unknown} */ e) => {
    console.error(e instanceof Error ? (e.stack ?? firstLine(e)) : e);
    markEnd(`${what}: ${firstLine(e)}`);
    process.exit(1);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGHUP", () => stop("SIGHUP"));
  process.on("uncaughtException", (e) => crash("uncaught exception", e));
  process.on("unhandledRejection", (e) => crash("unhandled rejection", e));
  process.on("exit", (code) => {
    if (!o.once) markEnd(`exit ${code}`);
    releaseLock(p.lock);
  });

  const reexeced = o.reexec;
  // Whether it follows the `risa` link (a release install) or its own checkout.
  const follows = !o.once && followsLink(OWN_ROOT, linkedRoot());
  if (!o.once) {
    // A start begins again after "stop keeping it alive" (a re-exec or a --restart is no start).
    updateState(p.state, (s) => {
      if (s.keepAlive && !reexeced && o.restarted === null) s.keepAlive = clearKeepStops(s.keepAlive);
      s.stopped = null;
      s.stopRequest = null;
      s.code = {
        hash: CODE_AT_START,
        pid: process.pid,
        at: stamp(nowOf()),
        root: OWN_ROOT,
        follows,
        every: o.every,
      };
    });
    const what = reexeced
      ? `re-exec'd on new code ${CODE_AT_START} (was ${reexeced}; `
      : o.restarted !== null
        ? `restarted (was pid ${o.restarted}; `
        : "started (";
    const pin = pinWarningAt(OWN_ROOT);
    log(startLines(`${what}pid ${process.pid}, every ${o.every}s)`, pin), nowOf());
    // A live watcher runs the old code: stopped, the next tick starts it on this one.
    const stopped = stopWatcher(p);
    if (stopped)
      log([`messages: stopped the watcher (pid ${stopped}): the next tick starts it on this code`], nowOf());
    if (pin) console.log(pin);
    console.log(
      `Dispatcher ${reexeced ? `re-exec'd on new code ${CODE_AT_START}` : "running"} (pid ${process.pid}, every ${o.every}s). --pause, --resume, --stop from any shell.`,
    );
  }
  let last = "";
  /** @type {ReturnType<typeof staleness> | null} */
  let check = null;
  // The undelivered message ids the last tick saw: one it didn't wakes the sleep, so a message is seen at once.
  /** @type {string[]} */
  let seen = [];
  const end = await runLoop({
    every: o.every,
    once: o.once,
    woken: () => newMail(seen, undeliveredIds(p.main) ?? []),
    started: CODE_AT_START,
    current: () => (check = staleness({ started: CODE_AT_START, own: OWN_ROOT, follows })).hash,
    step: async () => {
      // Another took the lock (or it was removed): this one ends rather than tick beside it.
      let held = null;
      try {
        held = readFileSync(p.lock, "utf8").trim();
      } catch {
        /* removed */
      }
      if (held !== String(process.pid)) {
        markEnd(`lost its lock (${held ? `it names pid ${held}` : "the lock file is gone"})`, {
          release: false,
        });
        process.exit(1);
      }
      // The home gate as the config is now (a stat; read again only when it changed).
      const home = await refreshHome();
      const now = nowOf();
      const quiet = [];
      const t = tick(p, {
        say: (l) => quiet.push(l),
        every: o.every,
        home,
        watcher: o.once ? null : realWatcher,
      });
      seen = t.mail ?? [];
      const text = t.lines.join("\n");
      if (o.once || t.acted || text !== last) {
        log(t.lines, now);
        console.log(`${stamp(now)} ${quiet.join("\n")}`);
      }
      last = text;
    },
  });
  if (end.stale) {
    log(
      [
        `re-exec: the tool's code changed (${end.from} -> ${end.to}); restarting between ticks on ${check?.script}`,
      ],
      nowOf(),
    );
    const script = check?.script ?? join(HERE, "dispatch.mjs");
    console.log(
      `${stamp(nowOf())} re-exec: new code ${end.to} in ${dirname(dirname(script))} (was ${end.from})`,
    );
    const own = process.argv.slice(2).filter((a, i, all) => a !== "--reexec" && all[i - 1] !== "--reexec");
    const args = [...process.execArgv, script, ...own, "--reexec", end.from ?? "-"];
    const env = process.env;
    // The re-exec's line is above; the new code's start clears the mark.
    markEnd(`re-exec onto new code ${end.to}`, { line: null, release: false });
    // The same pid keeps the lock (takeLock takes its own pid's back) and the tab.
    if (typeof process.execve === "function")
      process.execve(process.execPath, [process.execPath, ...args], env);
    releaseLock(p.lock);
    const r = spawnSync(process.execPath, args, { stdio: "inherit", env });
    process.exit(r.status ?? 1);
  }
  releaseLock(p.lock);
}

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    endHook()?.(`error: ${firstLine(e)}`);
    process.exit(1);
  });
}
