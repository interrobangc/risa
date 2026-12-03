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
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import {
  ARCHIVE_DAYS,
  RELAY_MIN,
  REPORT_DAYS,
  TENDER_LINE,
  createAsk,
  dismissAsk,
  doneTopicsOf,
  fallbackPushes,
  getAsk,
  handToDispatcher,
  listAsks,
  markPushed,
  pushText,
  settleDue,
  span,
  tidyAsks,
  toPush,
} from "./asks.mjs";
import { moveNote } from "./asks-import.mjs";
import { asksProjectOf, drainQueue, onHub as asksOnHub } from "./asks-store.mjs";
import { entries as queueEntries } from "./asks-queue.mjs";
import { check as outageCheck } from "./hub-outage.mjs";
import { defaultHub, thisMachine } from "./live-backend.mjs";
import { CAPTAIN_SESSION, machineFlavor, nextCaptain } from "./captain.mjs";
import { sessionLabel } from "./session-names.mjs";
import { contextDirOf, limitsFor, sizeRecord, updateRecord } from "./context.mjs";
import { CONTEXT_OPTIONS, CONTEXT_SESSION, commandUnder, contextDecision } from "./dispatch-context.mjs";
import {
  DISPATCH_SESSION,
  KEEP_SESSION,
  REOPEN_OPTIONS,
  designFindings,
  designNotes,
  formatPick,
  pick,
  planRestartsKept,
  standingMemory,
  standingRun,
} from "./dispatch-pick.mjs";
import { listRecords, planHash } from "./skeptics.mjs";
import {
  STUCK_SESSION,
  busyUnder,
  liveJobs,
  reopenedAtOf,
  stuckClock,
  stuckDecision,
  stuckSettings,
  transcriptNotifiedAt,
} from "./dispatch-stuck.mjs";
import {
  LIMITED_ERROR,
  SWAP_ERROR,
  allowableTopic,
  drainDecision,
  drainSettings,
  landingUnder,
  limitActions,
  sessionAccount,
  readAllowance,
  planOf,
  sessionDrains,
  stalledSessions,
  swapActions,
  swapGraceMs,
} from "./drain.mjs";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.mjs";
import { jobsDir as jobsDirOf, readRecords as readJobRecords, runnerAlive } from "./job.mjs";
import {
  MACHINE_DIR,
  accountsOf,
  headlessKinds,
  laneCapOf,
  loadMachineConfig,
  tagsOf,
  workSwitch,
} from "./machine.mjs";
import { listRecords as listLandings } from "./land-journal.mjs";
import {
  applyFinish,
  failedKey,
  finishDecision,
  finishPick,
  gatherFinish,
  idleOf,
  landedWithCode,
} from "./finish.mjs";
import {
  blockedOf,
  doneFlags,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  workItemsLeft,
} from "./landed.mjs";
import { LAND_IDLE_SESSION, gatherLandIdle, landIdleDecide, standingIdleWhy } from "./land-idle.mjs";
import { belowWave, briefProblem } from "./rotate.mjs";
import { URGENT_TOPIC, loneUrgent } from "./urgent-hotfix.mjs";
import {
  GO_BY,
  MAX_WAVE_MIN,
  goText,
  readGoes,
  spendGo,
  storeWaveMin,
  waveMinOf,
  writeGo,
} from "./wave-min.mjs";
import {
  START_GRACE_MS,
  clearKeepStops,
  keepAliveDecision,
  TENDER_KIND,
  COORDINATOR_KIND,
  keepAnswerAction,
  keptKinds,
  hubConfigured,
  workOffWhy,
} from "./keep-alive.mjs";
import { readLoadGate } from "./load-gate.mjs";
import { holdLifts, untilId } from "./dispatch-hold.mjs";
import { listReleases } from "./releases.mjs";
import { answerStep, tagHere, tagStep } from "./tag-proposal.mjs";
import { moveStep } from "./machine-move.mjs";
import { listHubRecords, putHubRecord } from "./hub-kinds.mjs";
import {
  PIN_BUMP_KIND,
  newestSafe,
  pinBumpBrief,
  pinBumpDue,
  pinMarkKey,
  pinRequestName,
  refusalsToRecord,
} from "./pin-bump.mjs";
import { OVERFLOW, PGID_LINE, TIMED_OUT, groupAlive, killGroupNow } from "./run-group.mjs";
import { createNotice } from "./notices.mjs";
import { createMessage, listMessages, ownMailbox } from "./messages.mjs";
import {
  CONFIG_DIR_VAR,
  accountKey,
  canOpenTabs,
  claudeAccount,
  claudeBin,
  claudeChoiceFor,
  claudeEnvPrefix,
  claudeName,
  roleOfKind,
  tabsHost,
} from "./host.mjs";
import { inboxDirOf, inboxUntrusted } from "./open-session.mjs";
import { pinTarget, pinWarningAt, runningRelease } from "./pin.mjs";
import { plannerModel } from "./planner-model.mjs";
import { archivedRowsOf, heldText } from "../backlog/registry.mjs";
import { archiveText, onHub as backlogOnHub } from "../backlog/backlog-home.mjs";
import {
  DEFAULT_MAX_BACKLOG_SESSIONS,
  createRequest,
  readRequests,
  requestDecision,
  requestLine,
  requestNotice,
  settleRequest,
} from "./session-requests.mjs";
import {
  cwdOf,
  isLive,
  isSessionName,
  pendingPid,
  processOf,
  processTable,
  readRecord,
  readRecords,
  runs,
  wrappedAs,
  writeRecord,
} from "./sessions.mjs";
import { resumeDecision, resumingOf, sessionOfBranch } from "./resume.mjs";
import { cycledEntry, cycleSessions, cycleTarget } from "./release-cycle.mjs";
import { clearStalled, markStalled, mergeReadings, readReadings, readUsage, staleMsOf } from "./usage.mjs";
import { backlogIds, branchKinds, configPath, inboxStore, loadConfig, toolCmd } from "./config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** How often an idle tick runs `tidy --yes`. */
export const TIDY_EVERY_MS = 6 * 3600_000;
/** How often the pickup (`dev-sync`) runs by default, in seconds (RISA_PICKUP_EVERY). */
export const PICKUP_EVERY_S = 300;
/** The longest a pickup may take before the tick gives up on it (a hung fetch). */
export const PICKUP_TIMEOUT_MS = 120_000;
/**
 * The longest any other command a tick runs may take (RISA-1094): past it the command is
 * killed and the call reads as failed, so a hung one ends the tick rather than hold it, and a
 * stop with it, for good. RISA_DISPATCH_RUN_SECS overrides it (the tests' short limit).
 */
export const RUN_TIMEOUT_MS = 120_000;
/** The worktree command's own limit: it installs, and may start and migrate a stack. */
export const SETUP_TIMEOUT_MS = 30 * 60_000;
/** A reopened session live this long has recovered: its reopen count is dropped. */
export const REOPEN_RESET_MS = 30 * 60_000;
/** The one-shot helper that pushes the dispatcher's own asks. */
export const HELPER_SESSION = "dispatch-push";
/** The marker of the home's reports (home.mjs). */
export const HOME_SESSION = "dispatch-home";
/** The marker of the report a lifted `--pause --until` files. */
export const HOLD_SESSION = "dispatch-hold";

// ---- the pure parts ----------------------------------------------------------------

/** What a reopen ask's answer means: "reset" (reopen again), "hold", or null (unclear). */
export function answerAction(/** @type {string | null | undefined} */ answer) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (a === REOPEN_OPTIONS[0] || /^(1|reopen|again|yes)\b/.test(a)) return "reset";
  if (a === REOPEN_OPTIONS[1] || /^(2|hold)\b/.test(a)) return "hold";
  return null;
}

/** The unblock pass's period (RISA-1268): landings and drops are minutes apart. */
export const UNBLOCK_EVERY_MS = 10 * 60_000;

/** Whether this tick runs the unblock pass: none yet, or the last UNBLOCK_EVERY_MS ago or more. */
export const unblockDue = (/** @type {{ lastUnblock?: number }} */ state, /** @type {number} */ now) =>
  typeof state.lastUnblock !== "number" || now - state.lastUnblock >= UNBLOCK_EVERY_MS;

/** The pickup's period in ms from RISA_PICKUP_EVERY (seconds), or null when it is off. */
export function pickupEvery(/** @type {string | undefined} */ value) {
  if (value === "off") return null;
  const n = Number(value);
  return (value && Number.isFinite(n) && n > 0 ? n : PICKUP_EVERY_S) * 1000;
}

/** Whether this tick runs the pickup: not paused, not off, a period since the last (or none yet). */
export function pickupDue(
  /** @type {{ lastPickup?: number }} */ state,
  /** @type {number} */ now,
  /** @type {{ paused: boolean, everyMs: number | null }} */ { paused, everyMs },
) {
  if (paused || everyMs === null) return false;
  return typeof state.lastPickup !== "number" || now - state.lastPickup >= everyMs;
}

/** Whether this tick runs tidy: nothing else happened, not paused, six hours since the last. */
export function tidyDue(
  /** @type {{ lastTidy?: number }} */ state,
  /** @type {number} */ now,
  /** @type {{ action: string, paused: boolean }} */ tick,
) {
  if (tick.action !== "none" || tick.paused) return false;
  return typeof state.lastTidy === "number" && now - state.lastTidy >= TIDY_EVERY_MS;
}

/** A word safe in a shell line as is, else single-quoted. */
export const sh = (/** @type {string} */ s) =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The command a new managed, run-through session's tab runs; HEADLESS: the tick runs it (--headless). */
export function sessionLine(
  /** @type {{ kind: "prd" | "plan", topic: string, dir: string, wrapper: string, model?: string,
   *   headless?: boolean }} */ s,
) {
  const name = `${s.kind}-${s.topic}`;
  const head = `cd ${sh(s.dir)} && ${sh(s.wrapper)} ${name} --auto --managed${s.headless ? " --headless" : ""} -- `;
  // The prompt script beside the wrapper: the tool's own, which the project doesn't have.
  const prompt = sh(join(dirname(s.wrapper), "prompt.sh"));
  return s.kind === "plan"
    ? `${head}--model ${sh(s.model ?? "opus")} --remote-control ${name} "$(${prompt} plan ${sh(s.topic)} --auto)"`
    : `${head}--model opus --remote-control ${name} "$(${prompt} orchestrator ${sh(s.topic)} --auto)"`;
}

/** The helper's whole prompt: push LINE, then end. */
export const helperPrompt = (/** @type {string} */ line) =>
  `You are a one-shot helper for the dispatcher. Do exactly two things and nothing else: ` +
  `call the PushNotification tool once with this text: ${JSON.stringify(line)}. ` +
  `Then run \`${toolCmd.prd} end\` in Bash (it ends this session and closes its tab).`;

/**
 * The helper's claude: claudeBin, after the Claude config folder it gets for MAIN's
 * repo (host.mjs; its role is `helper`). The sessions the dispatcher starts get theirs
 * from session.sh.
 */
const helperClaude = (/** @type {string} */ main, /** @type {NodeJS.ProcessEnv} */ env) => ({
  claude: claudeBin(env),
  prefix: claudeEnvPrefix(claudeChoiceFor({ main, role: "helper", env })),
});

/** The helper's tab command; PREFIX (host.mjs claudeEnvPrefix) sets its claude's config folder. */
export const helperLine = (
  /** @type {{ main: string, claude: string, line: string, prefix?: string }} */ h,
) =>
  `cd ${sh(h.main)} && ${h.prefix ?? ""}${sh(h.claude)} --model haiku --remote-control ${HELPER_SESSION} ${sh(helperPrompt(h.line))}`;

// ---- files -----------------------------------------------------------------------

/** The main checkout: the first worktree of the repo this file is in. */
export function mainCheckout(/** @type {string | undefined} */ from) {
  // The repo lib.sh found for this command (RISA_MAIN), else the one this file is in.
  if (!from && process.env.RISA_MAIN) return process.env.RISA_MAIN;
  return execFileSync("git", ["-C", from ?? HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");
}

/** The code files whose hash says which dispatcher runs: non-test, non-fixture .mjs files. */
const CODE_DIRS = ["loops", "backlog"];

/**
 * The hash of the dispatcher's code under ROOT (a checkout): every non-test .mjs
 * file in CODE_DIRS, by name and content; null when it can't be read.
 */
export function codeHash(/** @type {string} */ root) {
  try {
    const h = createHash("sha256");
    for (const d of CODE_DIRS) {
      const names = readdirSync(join(root, d))
        .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && !f.endsWith("-fixture.mjs"))
        .sort();
      for (const f of names)
        h.update(`${d}/${f}\0`)
          .update(readFileSync(join(root, d, f)))
          .update("\0");
    }
    return h.digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}

/** This dispatcher's own tool folder: a checkout or a release install. */
const OWN_ROOT = join(HERE, "..");

/**
 * The loops folder a launch (a start, plan, reopen, resume, keep-alive, requested
 * session or rotate) runs its scripts from, read at launch time (RISA-1125): the release
 * the project at MAIN pins now (pin.mjs pinTarget, bin/risa's reading of the pin) when
 * this dispatcher runs from another release and the pinned one is installed, else its
 * own (OWN's). The staleness check re-execs only between ticks, and only when the code
 * hash moved, so a pin moved by this tick's pickup or landing, or a release whose .mjs
 * files hash the same as the last, would otherwise launch the old release's session.sh.
 * @param {{ main: string, env?: NodeJS.ProcessEnv, own?: string }} o
 */
export function launchBin({ main, env = process.env, own = OWN_ROOT }) {
  const t = pinTarget({ toolRoot: own, env, cwd: main });
  return t.kind === "run" ? join(t.root, "loops") : join(own, "loops");
}

/** The hash this dispatcher's code had when it started (read now, before any landing). */
const CODE_AT_START = codeHash(OWN_ROOT);

/** A path with its symlinks resolved, when it exists. @param {string} p */
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The tool folder the `risa` on PATH runs from now, asked of bin/risa itself
 * (`risa --root` prints the folder its own link resolution found), so a moved
 * install link is seen; null when no `risa` answers with one.
 */
export function linkedRoot(env = process.env) {
  try {
    const out = execFileSync("risa", ["--root"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
    return out && !out.includes("\n") && isAbsolute(out) ? out : null;
  } catch {
    return null;
  }
}

/**
 * Whether a dispatcher whose code is in OWN follows the `risa` link: it runs from
 * a release install (a folder of HOME/.risa/releases) or from the folder the link
 * (LINKED: linkedRoot's) resolves to now. A checkout elsewhere follows its own code.
 * @param {string} own @param {string | null} linked @param {string} [home]
 */
export function followsLink(own, linked, home = homedir()) {
  const o = real(own);
  return (linked !== null && real(linked) === o) || dirname(o) === real(join(home, MACHINE_DIR, "releases"));
}

/** The folder a dispatcher compares and re-execs into: the link's when it follows one that answers, else its own. */
export const codeTarget = (
  /** @type {string} */ own,
  /** @type {boolean | undefined} */ follows,
  /** @type {string | null} */ linked,
) => (follows && linked ? linked : own);

/**
 * The staleness check between ticks: the target folder (codeTarget, the link read
 * now when FOLLOWS), its code's hash, whether that differs from STARTED, and the
 * dispatch.mjs a re-exec runs.
 * @param {{ started: string | null, own: string, follows: boolean, env?: NodeJS.ProcessEnv }} o
 */
export function staleness({ started, own, follows, env = process.env }) {
  const root = codeTarget(own, follows, follows ? linkedRoot(env) : null);
  const hash = codeHash(root);
  return { root, hash, stale: staleCode(started, hash), script: join(root, "loops", "dispatch.mjs") };
}

/** Stale: both hashes known and different (an unreadable one is never stale). */
export const staleCode = (
  /** @type {string | null | undefined} */ started,
  /** @type {string | null} */ now,
) => Boolean(started && now && started !== now);

/**
 * The dispatcher's loop: STEP (one tick), then a sleep of EVERY seconds, until
 * stopped. Before each tick but the first, CURRENT (the tool's own code
 * hash) is compared with STARTED: changed, it returns { stale: true } without
 * ticking, so the caller re-execs between ticks. --once ticks once. With WOKEN the
 * sleep runs in steps of at most a second and ends early once WOKEN() is true (a new
 * message in the mailbox); without it the sleep is one call.
 */
export async function runLoop(
  /** @type {{ every: number, once?: boolean, step: () => unknown, started: string | null,
   *   current: () => string | null, sleep?: (ms: number) => Promise<unknown>,
   *   woken?: () => boolean }} */ {
    every,
    once = false,
    step,
    started,
    current,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    woken,
  },
) {
  for (let n = 0; ; n++) {
    if (n > 0) {
      const now = current();
      if (staleCode(started, now)) return { stale: true, from: started, to: now };
    }
    await step();
    if (once) return { stale: false };
    if (!woken) {
      await sleep(every * 1000);
      continue;
    }
    for (let left = every * 1000; left > 0; left -= 1000) {
      await sleep(Math.min(1000, left));
      if (left > 1000 && woken()) break;
    }
  }
}

/**
 * Whether the mailbox holds a message the last tick didn't see: any id in UNDELIVERED
 * not in SEEN. @param {Iterable<string>} seen @param {Iterable<string>} undelivered
 */
export function newMail(seen, undelivered) {
  const known = new Set(seen);
  for (const id of undelivered) if (!known.has(id)) return true;
  return false;
}

/**
 * The ids of the undelivered messages in MAIN's own mailbox (messages.mjs ownMailbox),
 * oldest first; null when it can't be read. Each tick lists them (its `mail`), and the
 * loop's sleep wakes on one the tick didn't see.
 */
export function undeliveredIds(/** @type {string} */ main, env = process.env) {
  try {
    return listMessages(ownMailbox(main, env))
      .filter((m) => !m.deliveredAt)
      .map((m) => String(m.id));
  } catch {
    return null;
  }
}

/**
 * This project's name (its config's `name`), the suffix session.sh qualifies a Remote Control name
 * with (session-names.mjs), so keep-alive doesn't take another project's session for this one's
 * (RISA-1230); null when the config can't be read.
 */
function projectName(env = process.env) {
  try {
    return loadConfig({ env }).config.name ?? null;
  } catch {
    return null;
  }
}

export function pathsOf(/** @type {string} */ main, env = process.env) {
  const loops = join(main, ".loops");
  return {
    main,
    loops,
    lock: join(loops, ".dispatch.lock"),
    state: join(loops, ".dispatch.json"),
    log: join(loops, ".dispatch.log"),
    sessions: env.RISA_SESSIONS_DIR || join(loops, ".sessions"),
    asks: env.RISA_ASKS_DIR || join(loops, ".asks"),
    requests: env.RISA_REQUESTS_DIR || join(loops, ".requests"),
    notices: env.RISA_NOTICES_DIR || join(loops, ".notices"),
    cap: join(loops, ".prd-cap"),
    allow: join(loops, ".drain-allow"),
    waveMin: join(loops, ".wave-min"),
    waveGo: join(loops, ".wave-go"),
    watch: env.RISA_WATCH_DIR || join(loops, ".watch"),
    usage: env.RISA_USAGE_DIR || join(dirname(env.RISA_SESSIONS_DIR || join(loops, ".sessions")), ".usage"),
    landing: env.RISA_LANDING_DIR || join(loops, ".landing"),
  };
}

/** The highest --cap: the slots (lib.sh, 1-19). */
export const MAX_CAP = 19;

/** The stored --cap (.loops/.prd-cap, lib.sh reads it too), or null when none or not 1-MAX_CAP. */
export function storedCap(/** @type {string} */ file) {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  const n = /^[1-9][0-9]?$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= MAX_CAP ? n : null;
}

/** The PRD cap and what set it: the stored --cap, else RISA_MAX_PRDS, else 4. */
export function prdCapOf(/** @type {string} */ file, env = process.env) {
  const stored = storedCap(file);
  if (stored !== null) return { cap: stored, from: `${toolCmd.prd} dispatch --cap` };
  const fromEnv = positive(env.RISA_MAX_PRDS, 0);
  return fromEnv ? { cap: fromEnv, from: "RISA_MAX_PRDS" } : { cap: 4, from: "default" };
}

/** @typedef {{ paused?: { at: string, why: string, until?: string } | null, lastTickAt?: number,
 *   reopens?: Record<string, number>, planRestarts?: Record<string, number>,
 *   asked?: Record<string, { id: string, topic: string }>, lastTidy?: number,
 *   context?: Record<string, import("./dispatch-context.mjs").ContextEntry>,
 *   stuck?: { lastTickAt?: number, clockFrom?: number | null,
 *     sessions?: Record<string, import("./dispatch-stuck.mjs").StuckEntry>, reported?: string[] },
 *   keepAlive?: import("./keep-alive.mjs").KeepState,
 *   drain?: { state?: string, unknownReported?: boolean, reported?: string[], allow?: string | null },
 *   inboxReported?: boolean,
 *   home?: import("./home.mjs").HomeState,
 *   fleet?: import("./fleet-digest.mjs").DigestState,
 *   machine?: import("./fleet-machine.mjs").MachineState,
 *   resume?: { claimed?: Record<string, import("./resume.mjs").Claim> },
 *   finish?: { reported?: string[] },
 *   landIdle?: import("./land-idle.mjs").LandIdleState,
 *   code?: { hash: string | null, pid: number, at: string, root?: string, follows?: boolean,
 *     every?: number },
 *   stopped?: { pid: number, stoppedAt: string, why: string } | null,
 *   stopRequest?: { pid: number, by: string } | null,
 *   designSent?: Record<string, string>,
 *   standing?: Record<string, import("./dispatch-pick.mjs").StandingRun> }} DispatchState */

/** @returns {DispatchState} */
export function readState(/** @type {string} */ file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

/** Re-reads the state, applies FN, writes it atomically: a --pause written mid-tick survives. */
export function updateState(/** @type {string} */ file, /** @type {(s: DispatchState) => void} */ fn) {
  const s = readState(file);
  fn(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
  return s;
}

/** Counts one restart of TOPIC's planner in S (dispatch-pick.mjs rules 2 and 6). @param {DispatchState} s @param {string} topic */
const countRestart = (s, topic) => {
  s.planRestarts = { ...s.planRestarts, [topic]: (s.planRestarts?.[topic] ?? 0) + 1 };
};

const alive = (/** @type {number} */ pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/** The running dispatcher's pid, or null (no lock, or its pid is gone). */
export function lockHolder(/** @type {string} */ lock) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** How long a takeover guard's owner file may stand before it counts as a crashed taker's and is removed. */
export const TAKEOVER_STALE_MS = 10_000;
/** How long a taker waits for another's takeover guard before it gives up. */
const TAKEOVER_WAIT_MS = 2_000;
/** A takeover guard's owner file name starts so: `owner.<pid>.<random>`, unique to one taker. */
const GUARD_OWNER = "owner.";

const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `guard`'s entries, or null when it is gone. */
const guardNames = (/** @type {string} */ guard) => {
  try {
    return readdirSync(guard);
  } catch {
    return null;
  }
};

/**
 * Now on the filesystem's clock: a probe's mtime, written beside `path`; the
 * process clock when it can't be written (mirrors backlog/lock.mjs's, RISA-1213).
 */
const fsNow = (/** @type {string} */ path) => {
  const probe = `${path}.clock.${process.pid}`; // beside path, never in a guard
  try {
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  } catch {
    return Date.now();
  } finally {
    try {
      unlinkSync(probe);
    } catch {
      /* never written */
    }
  }
};

/**
 * True when `path` exists and is older than TAKEOVER_STALE_MS on the filesystem's
 * own clock, so a skewed file clock can't misjudge a guard (RISA-1213). The clock
 * probe goes beside `probeAt` (default `path`): an owner file is judged with no
 * probe landing in its guard.
 */
const guardOld = (/** @type {string} */ path, /** @type {string} */ probeAt = path) => {
  let mtime;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    return false; // gone: released meanwhile
  }
  return fsNow(probeAt) - mtime > TAKEOVER_STALE_MS;
};

/**
 * Takes `guard` for PID: its owner file name when this taker now holds it, null when
 * another's stands. Made whole in a directory of its own (one owner file) and renamed
 * into place, so a held guard is never empty; the rename lands only where no guard
 * is or an empty leftover is. A fresh empty guard is an older taker's (made bare by
 * mkdir) and is waited on.
 */
function takeGuard(/** @type {string} */ guard, /** @type {number} */ pid) {
  const names = guardNames(guard);
  if (names && names.length === 0 && !guardOld(guard)) return null;
  const owner = `${GUARD_OWNER}${pid}.${Math.random().toString(16).slice(2, 14)}`;
  const tmp = `${guard}.new.${owner}`;
  mkdirSync(tmp);
  try {
    writeFileSync(join(tmp, owner), "");
    renameSync(tmp, guard);
    return owner;
  } catch (e) {
    try {
      unlinkSync(join(tmp, owner));
    } catch {
      /* never written */
    }
    rmdirSync(tmp);
    if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(/** @type {NodeJS.ErrnoException} */ (e).code ?? ""))
      return null;
    throw e;
  }
}

/** Drops `guard`'s OWNER file, then the guard if that left it empty. */
function dropGuard(/** @type {string} */ guard, /** @type {string} */ owner) {
  try {
    unlinkSync(join(guard, owner));
  } catch {
    return; // not ours (any more): leave whatever stands
  }
  try {
    rmdirSync(guard);
  } catch {
    /* gone, or a new taker's guard was renamed onto the empty one meanwhile */
  }
}

/**
 * Takes the lock: { ok: true } or { ok: false, pid } (another runs; 0 when a
 * racing taker's takeover outlasts the wait). A dead holder's lock is taken over
 * under a guard directory (`<lock>.takeover`, holding one owner file and renamed
 * into place): only the guard's holder re-reads the lock, removes a still-dead
 * holder's and writes its own, so of two takers racing over one stale lock exactly
 * one holds it (B-454). A guard whose owner file is older than TAKEOVER_STALE_MS is
 * a crashed taker's and is removed by that owner file's name, then rmdir: a fresh
 * guard made meanwhile holds another owner file and survives (RISA-1212).
 * `between` (tests only) runs after the stale holder is read, before the takeover;
 * `onGuardStale` (tests only) after a guard is judged a crashed taker's, before its removal.
 */
export function takeLock(
  /** @type {string} */ lock,
  /** @type {{ pid?: number, between?: () => void, onGuardStale?: () => void }} */ {
    pid = process.pid,
    between,
    onGuardStale,
  } = {},
) {
  mkdirSync(dirname(lock), { recursive: true });
  const guard = `${lock}.takeover`;
  const deadline = Date.now() + TAKEOVER_WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lock, `${pid}\n`, { flag: "wx" });
      return { ok: true };
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
    }
    const holder = lockHolder(lock);
    if (holder && holder !== pid) return { ok: false, pid: holder };
    between?.();
    const owner = takeGuard(guard, pid);
    if (!owner) {
      // Another taker is mid-takeover: wait for it, or clear a crashed one's guard.
      for (const name of (guardNames(guard) ?? []).filter((n) => n.startsWith(GUARD_OWNER))) {
        if (!guardOld(join(guard, name), guard)) continue;
        onGuardStale?.();
        dropGuard(guard, name);
      }
      if (Date.now() > deadline) return { ok: false, pid: lockHolder(lock) ?? 0 };
      pause(20);
      continue;
    }
    try {
      // Re-read under the guard: a racing taker may have taken it since.
      const now = lockHolder(lock);
      if (now && now !== pid) return { ok: false, pid: now };
      try {
        unlinkSync(lock);
      } catch {
        /* already gone */
      }
      writeFileSync(lock, `${pid}\n`, { flag: "wx" });
      return { ok: true };
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      return { ok: false, pid: lockHolder(lock) ?? 0 };
    } finally {
      dropGuard(guard, owner);
    }
  }
}

/**
 * Sends HOLDER TERM and waits RISA_DISPATCH_STOP_SECS (10) for it to free the lock:
 * true once it has. It releases the lock on its way out (a zombie still answers kill 0).
 * BY (--stop, --restart) goes in the state first, for the stop mark's why (RISA-1037).
 */
async function stopHolder(
  /** @type {{ lock: string, state: string }} */ { lock, state },
  /** @type {number} */ holder,
  /** @type {string} */ by,
) {
  try {
    updateState(state, (s) => {
      s.stopRequest = { pid: holder, by };
    });
  } catch {
    /* the TERM still stops it; its mark just won't say who sent it */
  }
  process.kill(holder, "SIGTERM");
  const held = () => lockHolder(lock) === holder;
  const waits = Math.max(1, Math.round(Number(process.env.RISA_DISPATCH_STOP_SECS || 10) * 10));
  for (let i = 0; i < waits && held(); i++) await new Promise((r) => setTimeout(r, 100));
  return !held();
}

/** The running dispatcher's --every: the one its start wrote, else its command line's, else null. */
export function everyOf(/** @type {number} */ pid, /** @type {DispatchState} */ state) {
  const kept = state.code?.pid === pid ? Number(state.code?.every) : 0;
  if (kept > 0) return kept;
  const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  const m = /(?:^|\s)--every\s+([0-9.]+)(?:\s|$)/.exec(r.stdout ?? "");
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}

/** An error's first line, for a log line or a stop mark: "Error: boom". */
export const firstLine = (/** @type {unknown} */ e) =>
  (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).split("\n")[0];

/** The end hook a running dispatcher sets (RISA-1037): main's own rejection reaches it too. */
let onEnd = /** @type {((why: string) => void) | null} */ (null);

/** home.mjs, when the project has `inbox` (main loads it); null: no homes. */
let homeModule = /** @type {typeof import("./home.mjs") | null} */ (null);

/** fleet-digest.mjs, loaded with home.mjs; null: no digest. */
let fleetModule = /** @type {FleetDigest | null} */ (null);

/**
 * @typedef {Pick<typeof import("./fleet-digest.mjs"), "digestOf" | "digestStep" | "charterOf" | "targetOf"> &
 *   { answersStep?: typeof import("./fleet-asks.mjs").answersStep } &
 *   Partial<Pick<typeof import("./fleet-overlay.mjs"), "applyRanks" | "ranksNow">> &
 *   Partial<Pick<typeof import("./fleet-budget.mjs"), "applyBudget" | "budgetsNow" | "digestsNow">> &
 *   Partial<Pick<typeof import("./fleet-machine.mjs"), "machineStep" | "machineRecordOf" | "runningLanes" | "machinesNow">> &
 *   Partial<Pick<typeof import("./ready.mjs"), "readyAll" | "readinessOf">> &
 *   Partial<Pick<typeof import("./fleet-claims.mjs"), "applyClaims" | "claimsNow" | "claimIn" | "renewIn" |
 *     "landIn" | "dropIn" | "homeStep" | "laneStep" | "runningHere">> &
 *   Partial<Pick<typeof import("./live-backend.mjs"), "liveBackend">> &
 *   Partial<Pick<typeof import("./fleet-queue.mjs"), "awayFacts" | "placeTick" | "queueNow" | "hereOf">>} FleetDigest
 */

/** The config file's stat when loadHome last read it ("" before any read, null: none there). */
let homeSeen = /** @type {string | null} */ ("");

/** The config file's inode, size and mtime: what refreshHome compares (RISA-1083); null: no file. */
export function configStamp(env = process.env) {
  try {
    const st = statSync(configPath(env));
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return null;
  }
}

/**
 * Loads home.mjs for a project whose config has `inbox`; else null, loading nothing new
 * and dropping a module an earlier read loaded. A config that doesn't load keeps what
 * was there (a write in progress is no move) and is read again next time.
 */
export async function loadHome(env = process.env) {
  const seen = configStamp(env);
  let gated;
  try {
    gated = Boolean(inboxStore(loadConfig({ env }).config));
  } catch {
    homeSeen = "";
    return homeModule;
  }
  homeSeen = seen;
  homeModule = gated ? await import("./home.mjs") : null;
  // A copy of loops/ without the digest's module runs without the digest (and without
  // the answers' module, without the answers step).
  fleetModule = gated ? await loadFleet() : null;
  return homeModule;
}

/** The digest's module with the answers step beside it; null without the digest's. */
async function loadFleet() {
  const digest = await import("./fleet-digest.mjs").catch(() => null);
  if (!digest) return null;
  const answers = await import("./fleet-asks.mjs").catch(() => null);
  const overlay = await import("./fleet-overlay.mjs").catch(() => null);
  const budget = await import("./fleet-budget.mjs").catch(() => null);
  const machine = await import("./fleet-machine.mjs").catch(() => null);
  const ready = machine ? await import("./ready.mjs").catch(() => null) : null;
  const claims = await import("./fleet-claims.mjs").catch(() => null);
  const live = claims ? await import("./live-backend.mjs").catch(() => null) : null;
  const queue = await import("./fleet-queue.mjs").catch(() => null);
  return {
    ...digest,
    ...(answers ? { answersStep: answers.answersStep } : {}),
    ...(overlay ? { applyRanks: overlay.applyRanks, ranksNow: overlay.ranksNow } : {}),
    ...(budget
      ? { applyBudget: budget.applyBudget, budgetsNow: budget.budgetsNow, digestsNow: budget.digestsNow }
      : {}),
    ...(machine && ready
      ? {
          readyAll: ready.readyAll,
          readinessOf: ready.readinessOf,
          machineStep: machine.machineStep,
          machineRecordOf: machine.machineRecordOf,
          runningLanes: machine.runningLanes,
          machinesNow: machine.machinesNow,
        }
      : {}),
    ...(claims
      ? {
          applyClaims: claims.applyClaims,
          claimsNow: claims.claimsNow,
          claimIn: claims.claimIn,
          renewIn: claims.renewIn,
          landIn: claims.landIn,
          dropIn: claims.dropIn,
          homeStep: claims.homeStep,
          laneStep: claims.laneStep,
          runningHere: claims.runningHere,
        }
      : {}),
    ...(live ? { liveBackend: live.liveBackend } : {}),
    ...(queue
      ? {
          awayFacts: queue.awayFacts,
          placeTick: queue.placeTick,
          queueNow: queue.queueNow,
          hereOf: queue.hereOf,
        }
      : {}),
  };
}

/**
 * Between ticks (RISA-1083): the home module for the config as it is now. A config
 * file whose stat is unchanged since loadHome's read is not read again (one stat, no
 * fetch); a changed one is loaded again (LOAD: loadHome), so a project moved to an
 * inbox store (`backlog inbox to-repo`, then the pickup) is home-gated from the next
 * tick, and one whose `inbox` group went is no longer, with no restart.
 */
export async function refreshHome(env = process.env, load = loadHome) {
  if (homeSeen !== "" && configStamp(env) === homeSeen) return homeModule;
  return load(env);
}

const releaseLock = (/** @type {string} */ lock) => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    /* gone */
  }
};

// ---- facts -----------------------------------------------------------------------

const nowOf = (env = process.env) => {
  if (env.RISA_CLOCK_FILE) {
    const s = Number(readFileSync(env.RISA_CLOCK_FILE, "utf8").trim());
    if (Number.isFinite(s)) return s * 1000;
  }
  return Date.now();
};

/** A tick's limit for a command: RISA_DISPATCH_RUN_SECS, else RUN_TIMEOUT_MS. */
const runLimit = (env = process.env) =>
  Number(env.RISA_DISPATCH_RUN_SECS) > 0 ? Number(env.RISA_DISPATCH_RUN_SECS) * 1000 : RUN_TIMEOUT_MS;

/** The wrapper run() starts each command under: its own process group, its limit kept. */
const RUN_GROUP = join(HERE, "run-group.mjs");
/** How long past a command's limit the wrapper itself may take before it is killed too. */
const RUN_GROUP_GRACE_MS = 10_000;
/** The most a command may print on stdout or on stderr (spawnSync's old default buffer). */
export const RUN_OUTPUT_CAP = 1024 * 1024;

/** Kills group PGID and waits (at most 2 s) until none of it is left. */
const killGroupSync = (/** @type {number} */ pgid) => {
  killGroupNow(pgid);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + 2000; groupAlive(pgid) && Date.now() < until;) Atomics.wait(nap, 0, 0, 10);
};

/**
 * CMD ARGS, bounded (RISA-1094): one past its limit (opts.timeout, else runLimit) is killed
 * (SIGKILL, so one that ignores TERM goes too) and reads as failed, code null, its err the
 * limit; a caller's failure path handles it as any other failure, never as empty output.
 * It runs under run-group.mjs (RISA-1098), in a process group of its own, so the kill takes
 * the shells and installs under it too, and they are gone before this returns; one that ends
 * in time comes back as before, its output and exit code (or signal) its own. Output past
 * RUN_OUTPUT_CAP on either stream is killed the same way and reads as failed, never as
 * complete. A wrapper that died without ending the group (killed from outside, or past the
 * grace) has the group killed here, by the pgid its first stderr line names.
 */
export const run = (
  /** @type {string} */ cmd,
  /** @type {string[]} */ args,
  /** @type {Omit<import("node:child_process").SpawnSyncOptions, "stdio">} */ opts = {},
) => {
  const timeout = opts.timeout ?? runLimit();
  const r = spawnSync(process.execPath, [RUN_GROUP, String(timeout), String(RUN_OUTPUT_CAP), cmd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    killSignal: "SIGKILL",
    // Room past the cap for the wrapper's own lines: the wrapper's cap is always reached first.
    maxBuffer: RUN_OUTPUT_CAP + 64 * 1024,
    ...opts,
    timeout: timeout + RUN_GROUP_GRACE_MS,
  });
  const out = String(r.stdout ?? "").trim();
  const raw = String(r.stderr ?? "");
  const pgid = Number(PGID_LINE.exec(raw)?.[1] ?? 0);
  const err = raw.replace(PGID_LINE, "").trim();
  // The wrapper didn't end on its own terms: whatever is left of the group goes now.
  if (pgid && r.status === null) killGroupSync(pgid);
  const code = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code;
  if (code === "ETIMEDOUT" || (r.status === 124 && err.endsWith(TIMED_OUT)))
    return { ok: false, code: null, out, err: `timed out after ${timeout / 1000}s (killed)`, timedOut: true };
  if (code === "ENOBUFS" || (r.status === 125 && err.endsWith(OVERFLOW)))
    return {
      ok: false,
      code: null,
      out,
      err: `output passed ${RUN_OUTPUT_CAP / 1024 / 1024} MiB (killed)`,
      timedOut: false,
    };
  if (r.error) return { ok: false, code: null, out, err: `${r.error.message} (killed)`, timedOut: false };
  return { ok: r.status === 0, code: r.status, out, err, timedOut: false };
};

const backlog = (/** @type {string} */ main, /** @type {string[]} */ args) =>
  run("node", [join(HERE, "../backlog/backlog.mjs"), ...args], { cwd: main });

/** The names of G's headless records (session.sh --headless writes `headless`, RISA-438). */
const headlessNames = (/** @type {{ records: { name: string, record: Record<string, any> }[] }} */ g) =>
  new Set(
    g.records.filter((r) => r.record.headless === true || r.record.headless === "true").map((r) => r.name),
  );

/**
 * Ends session NAME and says how, for the log line: a headless one (RISA-438) through
 * `headless.mjs stop <name>` (its daemon's `claude stop <bgId>`; it writes `ended`), never
 * a signal to its pid; any other one's PID gets SIGNAL.
 */
function endSession(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {{ name: string, pid: number, headless: boolean, signal: "SIGTERM" | "SIGKILL" }} */ s,
) {
  if (s.headless) {
    const r = run("node", [join(HERE, "headless.mjs"), "stop", s.name], {
      cwd: p.main,
      env: { ...env, RISA_SESSIONS_DIR: p.sessions },
    });
    return r.ok
      ? "headless stop"
      : `headless stop failed (${(r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`})`;
  }
  const word = s.signal === "SIGTERM" ? "TERM" : "KILL";
  try {
    process.kill(s.pid, s.signal);
    return word;
  } catch (e) {
    return `${word} failed (${/** @type {NodeJS.ErrnoException} */ (e).code ?? e})`;
  }
}

/**
 * The earlier sessions a launch of SESSION supersedes (RISA-1249): its record's pid while
 * the record is live, and every live claude under `session.sh <session>` working in this
 * project's checkout (a reopen the record doesn't name, or one left running after its
 * worktree went): its cwd under the record's dir or MAIN (the main checkout, its `.loops/`
 * worktrees within), so another project's session of the same name is never ended
 * (RISA-1506). One running a call (finish.mjs idleOf) is `busy`: never ended mid-call, the
 * launch waits a tick. Pure.
 * @param {string} session
 * @param {{ record: Record<string, any> | null, live: boolean,
 *   table: Map<number, { ppid: number, args: string }>, claude: string,
 *   cwdOf: (pid: number) => string | null, main: string,
 *   heartbeats: { session: string, pid: number, running?: Record<string, { tool?: string }> }[] }} facts
 * @returns {{ end: { pid: number, headless: boolean }[], busy: { pid: number, tool: string }[] }}
 */
export function supersededOf(session, { record, live, table, claude, cwdOf, main, heartbeats }) {
  const headless = live && (record?.headless === true || record?.headless === "true");
  const pids = new Set(live && Number(record?.pid) > 0 ? [Number(record?.pid)] : []);
  const roots = [record?.dir, main]
    .filter((d) => typeof d === "string" && d)
    .map((d) => /** @type {string} */ (d).replace(/\/+$/, ""))
    .filter(Boolean);
  const ours = (/** @type {number} */ pid) => {
    const cwd = cwdOf(pid);
    return !!cwd && roots.some((r) => cwd === r || cwd.startsWith(`${r}/`));
  };
  for (const pid of table.keys())
    if (runs(table.get(pid)?.args ?? "", claude) && wrappedAs(pid, table, claude) === session && ours(pid))
      pids.add(pid);
  /** @type {{ pid: number, headless: boolean }[]} */ const end = [];
  /** @type {{ pid: number, tool: string }[]} */ const busy = [];
  for (const pid of pids) {
    const hb = heartbeats.filter((h) => h.session === session && h.pid === pid);
    const { call } = idleOf(hb, 0, 0);
    if (call) busy.push({ pid, tool: call.tool ?? "a tool" });
    else end.push({ pid, headless: headless && pid === Number(record?.pid) });
  }
  return { end, busy };
}

/**
 * Before a launch of SESSION (a start, plan or reopen), ends the earlier sessions it
 * supersedes (supersededOf), so one topic never has two orchestrators: a headless one
 * through `headless.mjs stop`, any other with TERM, its record marked ended (only while it
 * still names that pid). Returns false, ending nothing, when one is running a call: the
 * launch waits a tick, as finish does.
 */
function endSuperseded(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {string} */ session,
  /** @type {(l: string) => void} */ out,
) {
  const record = readRecord(p.sessions, session);
  const live = !!record && isLive(record, processOf(record.pid ?? 0));
  /** @type {Map<number, { ppid: number, args: string }>} */
  let table = new Map();
  try {
    table = processTable();
  } catch {
    /* ps refused: the record alone */
  }
  const heartbeats = readHeartbeats(heartbeatDirOf(p.sessions), (s) => s === session);
  let main = p.main;
  try {
    main = realpathSync(p.main);
  } catch {
    /* gone: its path as given */
  }
  const { end, busy } = supersededOf(session, {
    record,
    live,
    table,
    claude: claudeName(env),
    cwdOf,
    main,
    heartbeats,
  });
  if (busy.length) {
    const calls = busy.map((b) => `pid ${b.pid} is running ${b.tool}`).join("; ");
    out(`  ${session}: waits a tick: the earlier ${session} is mid-call (${calls})`);
    return false;
  }
  for (const s of end) {
    const how = endSession(p, env, { name: session, pid: s.pid, headless: s.headless, signal: "SIGTERM" });
    if (!s.headless)
      writeRecord(
        p.sessions,
        session,
        { ended: new Date().toISOString(), exit: "superseded" },
        { ifPid: s.pid },
      );
    out(`  ${session}: ended the earlier ${session} (pid ${s.pid}, ${how}): superseded by this launch`);
  }
  return true;
}

const PUSH_PREFIX = "Now send a PushNotification: ";
/**
 * The push line `risa ask` printed for the dispatcher's own question, or null when it
 * printed none: a live go-between relays it (asks.mjs RELAY_LINE), so no helper starts.
 */
const pushLineOf = (/** @type {string} */ printed) =>
  printed
    .split("\n")
    .find((l) => l.startsWith(PUSH_PREFIX))
    ?.slice(PUSH_PREFIX.length) ?? null;
/**
 * Why no helper starts for a filed question that printed no push line: one `risa ask`
 * addressed to a live tender (asks.mjs TENDER_LINE, `for: tender`) is held for it; any
 * other the backlog session relays.
 */
const noPushWhy = (/** @type {string} */ printed) =>
  `none started: ${printed.split("\n").includes(TENDER_LINE) ? "held for the tender" : "the backlog session relays it"}`;

/**
 * The .loops worktrees in PORCELAIN (`git worktree list --porcelain` of MAIN): { name, branch, dir }
 * for each on a branch, and { name, branch: "", dir, detached: true } for a detached plan-<topic>
 * checkout (a store topic's planner). Any other detached worktree is left out.
 * @param {string} porcelain @param {string} main
 * @returns {{ name: string, branch: string, dir: string, detached?: boolean }[]}
 */
export function parseWorktrees(porcelain, main) {
  const loops = join(main, ".loops");
  const out = [];
  let dir = "";
  for (const l of porcelain.split("\n")) {
    if (l.startsWith("worktree ")) dir = l.slice(9);
    else if (dirname(dir) !== loops) continue;
    else if (l.startsWith("branch "))
      out.push({ name: basename(dir), branch: l.slice(7).replace(/^refs\/heads\//, ""), dir });
    else if (l === "detached" && basename(dir).startsWith("plan-"))
      out.push({ name: basename(dir), branch: "", dir, detached: true });
  }
  return out;
}

/** The .loops worktrees: parseWorktrees of MAIN's. */
export function worktreesOf(/** @type {string} */ main) {
  return parseWorktrees(
    execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      timeout: runLimit(),
      killSignal: "SIGKILL",
    }),
    main,
  );
}

const positive = (/** @type {string | undefined} */ s, /** @type {number} */ d) =>
  s && Number(s) > 0 ? Number(s) : d;

/**
 * The landed topics (rule 8's guard) less any with an item truly left (RISA-1248): merged is
 * not finished, so such a topic's orchestrator is reopened, not left for finish to remove.
 * Finish's rule (landed.mjs workItemsLeft, RISA-1308): a landed topic has no slice left
 * (landedTopics), so its in-progress items are rm's close-out sweep's, not left, and its blocked
 * ones wait with the topic closed (RISA-1268): its dead orchestrator isn't reopened.
 * An unreadable item list keeps the topic landed, as before. ITEMS reads a topic's items.
 * @param {string} main @param {Record<string, { sha: string }>} landed
 * @param {(topic: string) => { id: string, status: string }[] | null} [items]
 */
export function withItemsLanded(main, landed, items = (t) => itemsOf(main, t)) {
  return Object.fromEntries(
    Object.entries(landed).filter(([t]) => {
      const list = items(t);
      return !list || !workItemsLeft(itemsLeft(list), inProgressOf(list), [], blockedOf(list)).length;
    }),
  );
}

/**
 * The done topics the tidy retires reports on (asks.mjs doneTopicsOf): ROWS (the tick's
 * `prd list`) flagged done, and the archive's rows, read in-process with no fetch (the tick's
 * `prd list --fetch` just fetched; `prd list` leaves them out). An unreadable archive adds none.
 * @param {string} main @param {{ topic: string, flags?: string[], state?: string }[]} rows
 * @param {NodeJS.ProcessEnv} env
 */
export function doneTopicsFor(main, rows, env) {
  let archived = [];
  try {
    archived = archivedRowsOf(archiveText(loadConfig({ env }).config, main, { fetch: false, env }) ?? "");
  } catch {
    /* no archive to read */
  }
  return doneTopicsOf(rows, archived);
}

/**
 * `no row: <id> waits on <topic>` for each triaged item whose topic has no row in ROWS
 * (the tick's `prd list`): the dry run's warning that nothing picks it up (RISA-1291).
 * @param {{ id: string, status: string, prd?: string }[]} items @param {{ topic: string }[]} rows
 */
export function noRowLines(items, rows) {
  const topics = new Set(rows.map((r) => r.topic));
  return items
    .filter((i) => i.status === "triaged" && i.prd && !topics.has(i.prd))
    .map((i) => `no row: ${i.id} waits on ${i.prd}`);
}

/**
 * The urgent topic's triaged and in-progress items, an in-progress one with its notes (a hotfix's
 * claim, urgent-hotfix.mjs), when ROWS has its row and it isn't done; else undefined (the pick
 * reads the row's waiting ids then), as when the backlog doesn't list.
 * @param {string} main @param {{ topic: string, state: string }[]} rows
 * @returns {import("./urgent-hotfix.mjs").UrgentItem[] | undefined}
 */
export function urgentItemsOf(main, rows) {
  const row = rows.find((r) => r.topic === URGENT_TOPIC);
  if (!row || row.state === "done") return undefined;
  const listed = backlog(main, ["list", "--json", "--prd", URGENT_TOPIC]);
  if (!listed.ok) return undefined;
  /** @type {{ id: string, status: string, prd?: string }[]} */
  let items;
  try {
    items = JSON.parse(listed.out);
  } catch {
    return undefined;
  }
  return items
    .filter((i) => i.prd === URGENT_TOPIC && (i.status === "triaged" || i.status === "in-progress"))
    .map((i) => {
      if (i.status !== "in-progress") return { id: i.id, status: i.status };
      const shown = backlog(main, ["show", i.id]);
      // Its notes follow the first blank line; unreadable, none (so no claim of a hotfix).
      const notes = shown.ok ? shown.out.split("\n\n").slice(1).join("\n\n") : "";
      return { id: i.id, status: i.status, notes };
    });
}

/** The backlog command's exit for a moved project whose hub is down, too old or not configured (backlog.mjs). */
const BACKLOG_HUB_EXIT = 69;

/**
 * The error for a backlog child that exited BACKLOG_HUB_EXIT: named HubDown, so the tick
 * reads it as the hub's outage, its message the child's own line, `backlog` set.
 * @param {{ out: string, err: string }} listed
 */
function backlogHubError(listed) {
  const said = `${listed.err}\n${listed.out}`
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return Object.assign(new Error(said[0] ?? "backlog: the hub is down"), { name: "HubDown", backlog: true });
}

/**
 * Everything the pick needs, and the records for the bookkeeping. ASKS false (the outage
 * tick's): no asks read, an empty list. BACKLOG false (the outage tick's, the backlog on
 * the hub, fleet-backlog): no backlog command runs: no rows, urgent items, design facts or
 * landed topics, and the standing memory as the state holds it, not recomputed from rows.
 * A `prd list` that exits 69 throws HubDown carrying its line (backlogHubError).
 */
export function gather(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  env = process.env,
  { asks = true, backlog: readBacklog = true } = {},
) {
  /** @type {any[]} */
  let rows = [];
  if (readBacklog) {
    // --fetch: the tick's fresh look at the store's backlog (a plain list reads the last fetched copy, RISA-1250).
    const listed = backlog(p.main, ["prd", "list", "--json", "--fetch"]);
    if (!listed.ok && listed.code === BACKLOG_HUB_EXIT) throw backlogHubError(listed);
    // A timeout too: never read as an empty registry, which could start or close work.
    if (!listed.ok)
      throw new Error(
        `${toolCmd.backlog} prd list ${listed.timedOut ? listed.err : `failed: ${listed.err || listed.out}`}`,
      );
    rows = JSON.parse(listed.out);
  }
  const records = readRecords(p.sessions).map(({ name, record }) => {
    // When it went rotating: the record's own time if it has one, else the file's mtime (the
    // last write is rotate-into.sh's marking), so an old marking reads as old, never as just now.
    let rotatingAt = record.rotating
      ? (/** @type {{ rotatingAt?: string }} */ (record).rotatingAt ?? null)
      : null;
    if (record.rotating && rotatingAt === null)
      try {
        rotatingAt = statSync(join(p.sessions, `${name}.json`)).mtimeMs;
      } catch {
        /* gone */
      }
    const live = isLive(record, processOf(record.pid ?? 0));
    // A session.sh still starting it (its start claim, RISA-1961): live to the pick and the
    // keep-alive, so neither opens a second one while its wrapper is slow to reach claude.
    return { name, record, live, starting: !live && pendingPid(p.sessions, name) !== null, rotatingAt };
  });
  // ps refused (a sandbox): no record's liveness is known, and the pick reads none as a death (RISA-1193).
  const psFailed = processOf(process.pid) === null;
  const state = readState(p.state);
  const gate = readLoadGate(env);
  const worktrees = worktreesOf(p.main);
  // The landed guard's candidates (dispatch-pick.mjs, rule 8): a planned row, or a prd/ worktree's topic.
  const candidates = new Set([
    ...rows
      .filter(
        (/** @type {{ state: string, flags?: string[] }} */ r) =>
          r.state === "planned" && !r.flags?.includes("standing"),
      )
      .map((/** @type {{ topic: string }} */ r) => r.topic),
    ...worktrees.flatMap((w) => {
      const t = branchKinds().nameOf(w.branch, "prd");
      return t && !t.includes("/") ? [t] : [];
    }),
  ]);
  // The standing starts it remembers (RISA-1569): a topic that closed with nothing runnable stays parked.
  // With no backlog read, the memory as it stands: recomputed from no rows it would forget them all.
  const memory = readBacklog
    ? standingMemory(state.standing ?? {}, { rows, worktrees })
    : {
        runs: state.standing ?? {},
        parked: Object.fromEntries(Object.entries(state.standing ?? {}).filter(([, r]) => r.parked)),
      };
  return {
    state,
    records,
    gate,
    standing: memory.runs,
    facts: {
      parked: memory.parked,
      rows,
      worktrees,
      landed: readBacklog ? withItemsLanded(p.main, landedTopics(p.main, [...candidates])) : {},
      sessions: [
        ...records.map((r) => ({
          name: r.name,
          live: r.live || r.starting,
          managed: r.record.managed === true,
          rotating: r.record.rotating === true,
          rotatingAt: r.rotatingAt,
          ...(r.record.bye ? { bye: r.record.bye } : {}),
          ...(r.record.removing ? { removing: r.record.removing } : {}),
          ...(psFailed ? { unknown: true } : {}),
        })),
        // A name whose first session.sh is still starting: a start claim, no record yet (RISA-1961).
        ...startingUnrecorded(p.sessions, new Set(records.map((r) => r.name))).map((name) => ({
          name,
          live: true,
          managed: false,
          rotating: false,
          rotatingAt: null,
        })),
      ],
      asks: asks ? listAsks(p.asks) : [],
      machine: thisMachine(env),
      reopens: state.reopens ?? {},
      planRestarts: state.planRestarts ?? {},
      busy: gate.busy,
      paused: Boolean(state.paused),
      caps: {
        prds: prdCapOf(p.cap, env).cap,
        planners: positive(env.RISA_MAX_PLANNERS, 1),
        fixesMin: waveMinOf(p.waveMin, env).min,
      },
      waveGo: readGoes(p.waveGo),
      urgentItems: readBacklog ? urgentItemsOf(p.main, rows) : undefined,
      now: nowOf(env),
      // The work switch (machine.mjs): off, nothing starts or is planned here.
      work: workSwitch({ main: p.main, env }),
      design: readBacklog ? designFacts(p, rows, env) : {},
    },
  };
}

/**
 * The names in SESSIONS with a live start claim (sessions.mjs pendingPid) and no record among
 * RECORDED: a first session.sh still on its way to claude (RISA-1961).
 * @param {string} sessions @param {Set<string>} recorded
 */
function startingUnrecorded(sessions, recorded) {
  let files;
  try {
    files = readdirSync(sessions);
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith(".pending"))
    .map((f) => f.slice(0, -".pending".length))
    .filter((name) => !recorded.has(name) && isSessionName(name) && pendingPid(sessions, name) !== null);
}

/**
 * Each planned `design` row's plan hash (the text `plans show` prints, as the design brief
 * and `skeptic record` hash it) and whether its latest design record is findings for that
 * plan: the pick's facts for its design gate (RISA-1412).
 * @param {ReturnType<typeof pathsOf>} p @param {{ topic: string, state: string, flags?: string[] }[]} rows
 * @param {NodeJS.ProcessEnv} env
 */
function designFacts(p, rows, env) {
  /** @type {Record<string, import("./dispatch-pick.mjs").DesignFact>} */
  const out = {};
  const dir = env.RISA_SKEPTIC_DIR || join(p.loops, ".skeptic");
  for (const r of rows) {
    if (r.state !== "planned" || !r.flags?.includes("design")) continue;
    let text = null;
    try {
      text = execFileSync(
        process.execPath,
        [join(HERE, "../backlog/backlog.mjs"), "plans", "show", r.topic, "plan"],
        {
          cwd: p.main,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 30_000,
        },
      );
    } catch {
      /* no plan text: no go can match */
    }
    const hash = text?.trim() ? planHash(text) : null;
    out[r.topic] = { hash, findings: designFindings(listRecords(dir, { topic: r.topic }), hash) };
  }
  return out;
}

/**
 * The design topics waiting only on their review (the pick's reasons): one message to this
 * project's backlog session (its own mailbox) per topic and plan hash, findings its own, the
 * key kept in the state so a tick never repeats it (RISA-1412). Returns the lines it printed.
 * @param {ReturnType<typeof pathsOf>} p @param {import("./dispatch-pick.mjs").Pick} choice
 * @param {{ design?: Record<string, import("./dispatch-pick.mjs").DesignFact> }} facts
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, now: number }} opts
 */
/** This machine's name, as home.mjs machineName has it (not loaded here: see designStep). */
const machineOf = (/** @type {NodeJS.ProcessEnv} */ env) =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";

export function designStep(p, choice, facts, { dryRun, env, now }) {
  const sent = readState(p.state).designSent ?? {};
  const notes = designNotes(choice.reasons, facts.design, sent);
  if (!notes.length) return [];
  if (dryRun) return notes.map((n) => `design: would tell the backlog session: ${n.text}`);
  // The project's store name (peers.mjs storeNameOf) and this machine's (home.mjs machineName),
  // without loading either module: home.mjs loads only for a project with `inbox`.
  const config = loadConfig({ env }).config;
  const store = inboxStore(config);
  const project = store ? store.file.replace(/\.md$/, "") : config.name;
  const from = { project, machine: machineOf(env), session: DISPATCH_SESSION };
  const lines = [];
  for (const n of notes) {
    createMessage(ownMailbox(p.main, env), { from, to: project, text: n.text, now });
    updateState(p.state, (s) => void ((s.designSent ??= {})[n.topic] = n.key));
    lines.push(`design: told the backlog session: ${n.text}`);
  }
  return lines;
}

// ---- the context follow-up -------------------------------------------------------

/** Gathers the context facts and applies the decision. Returns whether it did anything. */
function contextStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void,
   *   gates?: import("./dispatch-context.mjs").RotationGates }} */ { dryRun, env, out, gates = {} },
) {
  if (env.RISA_CONTEXT_WATCH === "off") return false;
  const now = g.facts.now;
  const dir = contextDirOf(p.sessions);
  // The follow-up starts at the hard limit; the hook alone handles the soft one.
  const limit = limitsFor("prd", { env }).hard ?? 225_000;
  const waitMs = positive(env.RISA_CONTEXT_NUDGE_MIN, 15) * 60_000;
  const entries = readState(p.state).context ?? {};
  const sessions = g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    kind: r.record.kind,
    topic: r.record.topic,
    managed: r.record.managed === true,
    live: r.live,
    rotating: r.record.rotating === true,
  }));
  /** @type {Record<string, any>} */
  const sizes = {};
  for (const s of sessions) if (s.live) sizes[s.name] = sizeRecord(dir, s.name, s.pid);
  /** @type {Record<string, any>} */
  const asks = {};
  for (const e of Object.values(entries)) if (e.askId) asks[e.askId] = getAsk(p.asks, e.askId);
  // The process table only when a rotation could follow; unreadable holds every rotation.
  const running = new Set();
  if (Object.values(entries).some((e) => e.askId)) {
    let table = null;
    try {
      table = processTable();
    } catch {
      /* held below */
    }
    for (const s of sessions) if (s.live && (!table || commandUnder(s.pid, table))) running.add(s.name);
  }
  // A backlog session's brief, when it could be used: a bad one is no brief, never a failed rotation.
  const briefFile = (/** @type {string} */ name) => join(dirname(p.sessions), ".briefs", `${name}.md`);
  /** @type {Record<string, number>} */
  const briefs = {};
  for (const s of sessions) {
    if (!s.live || s.kind !== "backlog" || !entries[s.name]?.askId) continue;
    const file = briefFile(s.name);
    if (!briefProblem(file)) briefs[s.name] = statSync(file).mtimeMs;
  }
  const actions = contextDecision({
    sessions,
    sizes,
    entries,
    asks,
    running,
    briefs,
    paused: g.facts.paused,
    limit,
    // The inbox session has no hard limit of its own (RISA-1270): its follow-up starts at
    // the orchestrator's, as a backlog session's does.
    inboxLimit: limitsFor("inbox", { env }).hard ?? limit,
    waitMs,
    now,
    gates,
  });

  const setEntry = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ fields) =>
    updateState(p.state, (s) => {
      s.context = {
        ...s.context,
        [name]: { .../** @type {any} */ (s.context?.[name]), .../** @type {any} */ (fields) },
      };
    });
  const askTool = (/** @type {string[]} */ args) =>
    run("node", [join(HERE, "ask.mjs"), ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  const lastLine = (/** @type {{ out: string, err: string }} */ r) =>
    (r.err || r.out).split("\n").pop() ?? "";

  let acted = false;
  for (const a of actions) {
    if (a.type === "hold") {
      out(
        `context: ${a.session} waits to rotate: a ${toolCmd.prd} or ${toolCmd.backlog} command is running under it`,
      );
      continue;
    }
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      const fresh = entries[a.session]?.gated !== a.why;
      if (dryRun || fresh) out(`context: ${a.session} isn't rotated here: ${a.why}`);
      if (!dryRun && fresh) {
        setEntry(a.session, { gated: a.why });
        acted = true;
      }
      continue;
    }
    if (dryRun) {
      if (a.type !== "answered") out(`context: would ${a.type} ${a.session}`);
      continue;
    }
    acted = true;
    if (a.type === "clear") {
      if (a.askId) dismissAsk(p.asks, a.askId, { now });
      updateState(p.state, (s) => void delete s.context?.[a.session]);
      out(`context: ${a.session} cleared`);
    } else if (a.type === "nudge") {
      updateRecord(join(dir, `${a.session}.json`), (r) =>
        r?.pid === a.pid && r.size > limit && !r.nudgeAt ? { ...r, nudgeAt: new Date(now).toISOString() } : r,
      );
      out(`context: ${a.session} nudged`);
    } else if (a.type === "answered") {
      setEntry(a.session, { answer: a.answer });
      out(`context: ask ${a.askId} means ${a.answer} for ${a.session}`);
    } else if (a.type === "ask") {
      const r = askTool([
        "ask",
        "--topic",
        a.topic,
        "--question",
        a.text,
        "--session",
        CONTEXT_SESSION,
        ...CONTEXT_OPTIONS.flatMap((o) => ["--option", o]),
        "--recommend",
        a.recommend,
        "--defaults",
      ]);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`context: filing the question for ${a.session} failed: ${lastLine(r)}`);
        continue;
      }
      updateState(p.state, (s) => {
        s.context = { ...s.context, [a.session]: { pid: a.pid, askId: id } };
      });
      out(`context: ${a.session} asked (${id})`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = run(
        "bash",
        [
          join(HERE, "open-session.sh"),
          "--command",
          helperLine({ main: p.main, ...helperClaude(p.main, env), line: push }),
          "--title",
          HELPER_SESSION,
          "--background",
        ],
        { cwd: p.main },
      );
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${lastLine(helper)}`);
    } else if (a.type === "rotate" || a.type === "rotate-backlog" || a.type === "rotate-inbox") {
      // A backlog or inbox session: `rotate --self` finds its caller by ancestry, so the tick opens its line.
      const brief =
        a.type === "rotate-backlog" ? (a.brief ? ` --brief ${sh(briefFile(a.session))}` : " --no-brief") : "";
      // The main backlog session comes back as a new captain: its tab title and Remote Control name.
      const captain =
        a.type === "rotate-backlog" && a.session === CAPTAIN_SESSION ? nextCaptain(p.sessions) : null;
      const bin = launchBin({ main: p.main, env });
      const r =
        a.type === "rotate"
          ? run("bash", [join(bin, "rotate.sh"), a.topic, "--mid-wave", "--reason", "context"], {
              cwd: p.main,
            })
          : run(
              "bash",
              [
                join(bin, "open-session.sh"),
                "--command",
                `cd ${sh(p.main)} && ${sh(join(bin, "rotate-into.sh"))} ${sh(a.session)} ${a.pid} --reason context${brief}` +
                  (captain ? ` --captain ${captain}` : ""),
                "--title",
                captain ?? a.session,
                "--background",
              ],
              { cwd: p.main },
            );
      const reported = entries[a.session]?.reported === true;
      setEntry(a.session, { triedAt: now, gated: undefined, ...(r.ok ? {} : { reported: true }) });
      if (r.ok) out(`context: ${a.session} rotating`);
      else {
        out(`context: rotating ${a.session} was refused: ${lastLine(r)}`);
        if (!reported)
          askTool([
            "ask",
            "--topic",
            a.topic,
            "--report",
            `${a.session} is over the context limit, and its rotation was refused: ${lastLine(r)}`,
            "--session",
            CONTEXT_SESSION,
          ]);
      }
    }
  }
  return acted;
}

// ---- the stuck orchestrator -------------------------------------------------------

/** A file's JSON, or null. */
const readJson = (/** @type {string} */ file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** A topic's watch marks (watch.mjs's marks.jsonl): { slice, at } lines; a bad line is skipped. */
function watchMarks(/** @type {string} */ file) {
  /** @type {{ slice: string, at: string }[]} */
  const out = [];
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n"))
    try {
      const m = JSON.parse(line);
      if (m && m.slice !== undefined && typeof m.at === "string")
        out.push({ slice: String(m.slice), at: m.at });
    } catch {
      /* not a mark */
    }
  return out;
}

/**
 * The push of a headless session's question (RISA-438): the oldest open ask with
 * `push: "dispatcher"` and no `pushedAt` (asks.mjs toPush) goes through the helper with
 * the line `ask` would have printed (the session's label, topic and text), one a tick;
 * it is marked `pushedAt` once the helper started, and a helper that didn't start is
 * tried again next tick. The tick never runs it while limited (the helper is a claude).
 * Returns whether it started one.
 */
function pushStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void }} */ { dryRun, env, out },
) {
  const [ask] = toPush(listAsks(p.asks));
  if (!ask) return false;
  const record = g.records.find((r) => r.name === ask.session)?.record;
  const lab = record?.kind
    ? sessionLabel({ name: ask.session, kind: record.kind, remote: record.remote ?? null }, machineFlavor())
    : "";
  const line = pushText(ask, lab ? `${lab} · ` : "");
  const who = ask.session ?? "a headless session";
  if (dryRun) {
    out(`push: would push ${ask.id} for ${who}: ${line}`);
    return false;
  }
  const helper = run(
    "bash",
    [
      join(launchBin({ main: p.main, env }), "open-session.sh"),
      "--command",
      helperLine({ main: p.main, ...helperClaude(p.main, env), line }),
      "--title",
      HELPER_SESSION,
      "--background",
    ],
    { cwd: p.main },
  );
  if (!helper.ok) {
    const why = (helper.err || helper.out).trim().split("\n").pop() || `exit ${helper.code ?? "timeout"}`;
    out(`push: ${HELPER_SESSION} didn't start for ${ask.id} (tried again next tick): ${why}`);
    return false;
  }
  markPushed(p.asks, ask.id, g.facts.now);
  out(`push: pushed ${ask.id} (${ask.topic}) for ${who}`);
  return true;
}

/** Gathers the stuck facts and applies the decision. Returns whether it did anything. */
function stuckStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void, every: number,
   *   gates?: import("./dispatch-context.mjs").RotationGates }} */ { dryRun, env, out, every, gates = {} },
) {
  if (env.RISA_STUCK_WATCH === "off") return false;
  const now = g.facts.now;
  const { limitMs, gapMs, notifiedMs } = stuckSettings(env, every);
  const prev = readState(p.state).stuck ?? {};
  const clockFrom = stuckClock(prev, now, gapMs);
  const sessions = g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    kind: r.record.kind,
    topic: r.record.topic,
    managed: r.record.managed === true,
    auto: r.record.auto === true,
    live: r.live,
    rotating: r.record.rotating === true,
    notifiedAt: /** @type {number | null} */ (null),
    // Reopened on its conversation, and when (RISA-1303).
    reopenedAt: reopenedAtOf(r.record),
  }));
  const watched = sessions.filter((s) => s.live && s.managed && s.auto && s.kind === "prd" && s.topic);
  const heartbeats = watched.length ? readHeartbeats(heartbeatDirOf(p.sessions)) : [];
  // A watched session's newest notification with no reply after it (RISA-1033).
  for (const s of watched) {
    const own = heartbeats.find((h) => h.session === s.name && h.pid === s.pid && !h.agent);
    s.notifiedAt = transcriptNotifiedAt(own?.transcript);
  }
  // The process table only when a session is watched; unreadable holds every one (busy).
  const running = new Set();
  if (watched.length) {
    let table = null;
    try {
      table = processTable();
    } catch {
      /* held below */
    }
    for (const s of watched) if (!table || busyUnder(s.pid, table)) running.add(s.name);
  }
  // The jobs (job.mjs), each one's state read: a running one of a watched session's topic
  // counts as running (RISA-1469); one whose runner is gone reads lost. Unreadable: none.
  let jobs = /** @type {ReturnType<typeof liveJobs>} */ ([]);
  if (watched.length)
    try {
      jobs = liveJobs(readJobRecords(jobsDirOf(env, p.main)), runnerAlive);
    } catch {
      /* no jobs folder: no jobs */
    }
  /** @type {Record<string, { state: any, marks: { slice: string, at: string }[], live: string[] }>} */
  const watch = {};
  const kinds = branchKinds();
  for (const s of watched) {
    const dir = join(p.watch, /** @type {string} */ (s.topic));
    watch[/** @type {string} */ (s.topic)] = {
      state: readJson(join(dir, "state.json")),
      marks: watchMarks(join(dir, "marks.jsonl")),
      // The topic's slices with a worktree: a landed one's action raises no stall (RISA-1581).
      live: g.facts.worktrees.flatMap((w) => {
        const sl = kinds.sliceOf(w.branch);
        return sl && sl.topic === s.topic ? [sl.n] : [];
      }),
    };
  }
  const entries = prev.sessions ?? {};
  // The open asks, and each entry's own (an answered or dismissed one isn't listed).
  const asks = [...g.facts.asks];
  for (const e of Object.values(entries))
    if (e.askId && !asks.some((a) => a.id === e.askId)) {
      const a = getAsk(p.asks, e.askId);
      if (a) asks.push(a);
    }
  const actions = stuckDecision({
    sessions,
    heartbeats,
    running,
    jobs,
    asks,
    watch,
    entries,
    reported: prev.reported ?? [],
    paused: g.facts.paused,
    clockFrom,
    limitMs,
    notifiedMs,
    now,
    gates,
    // An idle standing topic's question offers a close, not a mid-wave rotation (RISA-1124).
    idleWhy: (topic) => standingIdleWhy(g.facts, topic, { main: p.main }),
  });
  if (dryRun) {
    for (const a of actions)
      if (a.type === "gated") out(`stuck: ${a.session} isn't rotated here: ${a.why}`);
      else if (a.type !== "answered")
        out(`stuck: would ${a.type} ${a.type === "report" ? a.key : a.session}`);
    return false;
  }
  // The clocks: a paused tick writes nothing, so a long pause is a gap too.
  if (!g.facts.paused)
    updateState(p.state, (s) => {
      s.stuck = { ...s.stuck, lastTickAt: now, clockFrom };
    });

  /** @param {(st: NonNullable<DispatchState["stuck"]>) => void} fn */
  const setStuck = (fn) =>
    updateState(p.state, (s) => {
      s.stuck = { ...s.stuck, sessions: { ...s.stuck?.sessions } };
      fn(/** @type {any} */ (s.stuck));
    });
  const askTool = (/** @type {string[]} */ args) =>
    run("node", [join(HERE, "ask.mjs"), ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  const lastLine = (/** @type {{ out: string, err: string }} */ r) =>
    (r.err || r.out).split("\n").pop() ?? "";

  let acted = false;
  for (const a of actions) {
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      if (entries[a.session]?.gated === a.why) continue;
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) e.gated = a.why;
      });
      out(`stuck: ${a.session} isn't rotated here: ${a.why}`);
      acted = true;
      continue;
    }
    acted = true;
    if (a.type === "clear") {
      if (a.askId) dismissAsk(p.asks, a.askId, { now });
      setStuck((st) => void delete st.sessions?.[a.session]);
      out(`stuck: ${a.session} cleared`);
    } else if (a.type === "answered") {
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) e.answer = a.answer;
      });
      out(`stuck: ask ${a.askId} means ${a.answer === "leave" ? "leave it" : a.answer} for ${a.session}`);
    } else if (a.type === "report") {
      const r = askTool(["ask", "--topic", "dispatch", "--report", a.text, "--session", STUCK_SESSION]);
      if (!r.ok) {
        out(`stuck: filing the report failed: ${lastLine(r)}`);
        continue;
      }
      setStuck((st) => void (st.reported = [...(st.reported ?? []), a.key].slice(-20)));
      out(`stuck: reported ${a.sessions.join(", ")} quiet together`);
    } else if (a.type === "ask") {
      // It waits, like the reopen question: a rotation burns usage, so it never defaults.
      const r = askTool([
        "ask",
        "--topic",
        a.topic,
        "--question",
        a.text,
        "--session",
        STUCK_SESSION,
        ...a.options.flatMap((o) => ["--option", o]),
        "--waits",
      ]);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) {
        out(`stuck: filing the question for ${a.session} failed: ${lastLine(r)}`);
        continue;
      }
      setStuck((st) => {
        /** @type {any} */ (st.sessions)[a.session] = {
          pid: a.pid,
          since: a.since,
          askId: id,
          ...(a.idle ? { idle: true } : {}),
        };
      });
      out(`stuck: ${a.session} asked (${id})`);
      const push = pushLineOf(r.out);
      if (push === null) {
        out(`  ${HELPER_SESSION}: ${noPushWhy(r.out)}`);
        continue;
      }
      const helper = run(
        "bash",
        [
          join(HERE, "open-session.sh"),
          "--command",
          helperLine({ main: p.main, ...helperClaude(p.main, env), line: push }),
          "--title",
          HELPER_SESSION,
          "--background",
        ],
        { cwd: p.main },
      );
      if (!helper.ok) out(`  ${HELPER_SESSION} didn't start (ignored): ${lastLine(helper)}`);
    } else if (a.type === "rotate" || a.type === "close") {
      // A close: plain rotate, whose standing close removes the idle topic (rm.sh) and ends it.
      const mid = a.type === "rotate" ? ["--mid-wave"] : [];
      const r = run(
        "bash",
        [join(launchBin({ main: p.main, env }), "rotate.sh"), a.topic, ...mid, "--reason", "stuck"],
        {
          cwd: p.main,
        },
      );
      const reported = entries[a.session]?.reported === true;
      setStuck((st) => {
        const e = st.sessions?.[a.session];
        if (e) Object.assign(e, { triedAt: now, gated: undefined }, r.ok ? {} : { reported: true });
      });
      if (r.ok) out(`stuck: ${a.session} ${a.type === "close" ? "closing" : "rotating"}`);
      else {
        out(`stuck: rotating ${a.session} was refused: ${lastLine(r)}`);
        if (!reported)
          askTool([
            "ask",
            "--topic",
            a.topic,
            "--report",
            `${a.session} looks stuck, and its rotation was refused: ${lastLine(r)}`,
            "--session",
            STUCK_SESSION,
          ]);
      }
    }
  }
  return acted;
}

/** Every process's command line, or null when they can't be read. RISA_PROCESS_FILE stands in (tests). */
export function processLines(env = process.env) {
  try {
    if (env.RISA_PROCESS_FILE) return readFileSync(env.RISA_PROCESS_FILE, "utf8").split("\n").filter(Boolean);
    return [...processTable().values()].map((r) => r.args);
  } catch {
    return null;
  }
}

/** Applies the answers to the keep-alive's own questions. */
function settleKeepAnswers(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {(l: string) => void} */ out,
) {
  for (const [kind, entry] of Object.entries(readState(p.state).keepAlive ?? {})) {
    if (!entry.asked) continue;
    const { id } = entry.asked;
    const a = getAsk(p.asks, id);
    if (a && !a.answeredAt && !a.doneAt) continue;
    const what = a?.answeredAt ? keepAnswerAction(a.answer) : null;
    updateState(p.state, (s) => {
      const keep = (s.keepAlive ??= {});
      if (what === "open") delete keep[kind];
      else if (what === "stop") keep[kind] = { stopped: true };
      else if (keep[kind]) delete keep[kind].asked;
    });
    out(
      what === "open"
        ? `ask ${id} answered "${a?.answer}": ${kind} may be opened again`
        : what === "stop"
          ? `ask ${id} answered "${a?.answer}": ${kind} isn't kept alive until the dispatcher next starts`
          : `ask ${id} ${a?.answeredAt ? `answered "${a.answer}" (unclear)` : a ? "dismissed" : "is gone"}: asking again`,
    );
  }
}

/** The oldest pending session request: opened or refused, with a notice either way. Returns whether it acted. */
function requestStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void, starting: string[] }} */ {
    dryRun,
    env,
    out,
    starting,
  },
) {
  const now = g.facts.now;
  const state = readState(p.state);
  // A kept session opened moments ago counts until it is up.
  const opening = Object.entries(state.keepAlive ?? {})
    .filter(([, e]) => typeof e.openedAt === "number" && now - e.openedAt < START_GRACE_MS)
    .map(([kind]) => kind);
  const d = requestDecision({
    requests: readRequests(p.requests),
    sessions: g.records.map((r) => ({
      name: r.name,
      kind: r.record.kind,
      live: r.live,
      rotating: r.record.rotating === true,
      rotatingAt: r.rotatingAt,
    })),
    processes: processLines(env),
    // The tender and the coordinator are no backlog sessions: their opens never count toward the limit.
    starting: [...starting, ...opening].filter((k) => k !== TENDER_KIND && k !== COORDINATOR_KIND),
    paused: Boolean(state.paused),
    max: positive(env.RISA_MAX_BACKLOG_SESSIONS, DEFAULT_MAX_BACKLOG_SESSIONS),
    now,
    claude: claudeName(env),
    work: g.facts.work,
  });
  if (d.action === "none") {
    if (dryRun && d.why !== "no pending request") out(`session request: waits (${d.why})`);
    return false;
  }
  const { request } = d;
  if (dryRun) {
    out(`session request ${request.id}: would ${d.action} ${request.session} (${d.why})`);
    return false;
  }
  let opened = false;
  let why = d.why;
  if (d.action === "open") {
    const bin = launchBin({ main: p.main, env });
    const line = requestLine({ request, main: p.main, wrapper: join(bin, "session.sh"), sh });
    const r = run(
      "bash",
      [join(bin, "open-session.sh"), "--command", line, "--title", request.session, "--background"],
      { cwd: p.main },
    );
    opened = r.ok;
    if (!r.ok) why = `its tab didn't open (${(r.err || r.out).split("\n").pop()})`;
  }
  settleRequest(p.requests, request.id, {
    state: opened ? "opened" : "refused",
    ...(opened ? {} : { why }),
    now,
  });
  out(`session request ${request.id}: ${opened ? `opened ${request.session}` : `refused (${why})`}`);
  try {
    createNotice(p.notices, {
      text: requestNotice(request, { opened, why }),
      session: DISPATCH_SESSION,
      minutes: 360,
      now,
    });
  } catch (e) {
    // The requester reads it in `session requests`.
    const noticeFailed = e instanceof Error ? e.message : String(e);
    out(`  its notice failed: ${noticeFailed}`);
    try {
      settleRequest(p.requests, request.id, {
        state: opened ? "opened" : "refused",
        ...(opened ? {} : { why }),
        noticeFailed,
        now,
      });
    } catch {
      // The request is settled already; only its note is lost.
    }
  }
  return true;
}

// ---- the untrusted inbox ------------------------------------------------------------

/**
 * One report while the inbox session can't open (WHY: inboxUntrusted's line, naming the
 * folder and the command), recorded as inboxReported; a tick with it trusted clears the
 * record, so a later untrusted spell reports again. Returns whether it filed one.
 */
function inboxReportStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {string | null} */ why,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void }} */ { dryRun, env, out },
) {
  const reported = readState(p.state).inboxReported === true;
  if (!why) {
    if (reported && !dryRun)
      updateState(p.state, (s) => {
        delete s.inboxReported;
      });
    return false;
  }
  if (reported) return false;
  if (dryRun) {
    out("keep-alive inbox: would report it can't open");
    return false;
  }
  const r = run(
    "node",
    [
      join(HERE, "ask.mjs"),
      "ask",
      "--topic",
      "dispatch",
      "--report",
      `The inbox session can't open: ${why}. Until then the dispatcher doesn't keep it open.`,
      "--session",
      KEEP_SESSION,
    ],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) {
    out(`keep-alive inbox: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
    return false;
  }
  updateState(p.state, (s) => {
    s.inboxReported = true;
  });
  out("keep-alive inbox: reported it can't open");
  return true;
}

// ---- the job tick ----------------------------------------------------------------

/**
 * The job tick (job-tick.mjs, RISA-1202): `job.mjs tick --drain <DRAIN>` (and --dry-run on a
 * dry tick) in the main checkout, each line it prints logged as `jobs: <line>`; one that
 * fails is one line, never the tick's failure.
 */
function jobStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {string} */ drain,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void }} */ { dryRun, env, out },
) {
  const args = [join(HERE, "job.mjs"), "tick", "--drain", drain, ...(dryRun ? ["--dry-run"] : [])];
  const r = run("node", args, { cwd: p.main, env });
  for (const l of r.out.split("\n")) if (l.trim()) out(`jobs: ${l}`);
  if (!r.ok)
    out(`jobs: the job tick failed (exit ${r.code ?? "timeout"}): ${r.err.split("\n").pop() || "no output"}`);
}

// ---- the drain -------------------------------------------------------------------

/** The `session` of the drain's own reports. */
export const DRAIN_SESSION = "dispatch-usage";

const requireHere = createRequire(import.meta.url);

/**
 * @typedef {{ account: string | null, swap: import("./drain.mjs").SwapState | null,
 *   auto?: { accounts: import("./machine.mjs").MachineAccount[], current: import("./machine.mjs").MachineAccount,
 *     state: any, file: string, mod: typeof import("./account.mjs") } | null }} AccountsNow
 *   account: the account the dispatcher judges by; swap: the state file's swap, while its
 *   account is the current one; auto: what the automatic swap needs (none without accounts,
 *   a state file, or with RISA_CLAUDE_CONFIG_DIR naming the folder every claude opens on)
 */

/**
 * The account the dispatcher's drain judges by: with the machine config's `accounts`, the
 * current one (account.mjs currentAccountOf, through host.mjs accountKey), the one new
 * sessions open on; else its own environment's (claudeAccount). And the swap the state file
 * names, if any. account.mjs is loaded when first used (a copy of loops/ without it: none).
 * @param {NodeJS.ProcessEnv} env @returns {AccountsNow}
 */
export function accountsNow(env) {
  // RISA_CLAUDE_CONFIG_DIR: the folder every claude opens on (host.mjs claudeChoiceFor), so
  // the drain judges it, and no automatic swap moves anything (RISA-1148).
  const forced = env[CONFIG_DIR_VAR] ? accountKey(env[CONFIG_DIR_VAR], env) : undefined;
  const own = { account: forced === undefined ? claudeAccount(env) : forced, swap: null, auto: null };
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    return own;
  }
  const accounts = accountsOf(machine);
  if (!accounts.length) return own;
  /** @type {typeof import("./account.mjs")} */
  let mod;
  try {
    mod = requireHere("./account.mjs");
  } catch {
    return own;
  }
  const file = mod.accountStatePath(env);
  const state = mod.readAccountState(file);
  const current = /** @type {import("./machine.mjs").MachineAccount} */ (mod.currentAccount(accounts, state));
  const swap =
    state && state.account === current.name && state.from && state.from !== state.account
      ? { account: state.account, from: state.from, at: state.at ?? null }
      : null;
  if (forced !== undefined) return { ...own, swap };
  return {
    account: accountKey(current.dir, env),
    swap,
    auto: file ? { accounts, current, state, file, mod } : null,
  };
}

/**
 * The automatic swap's facts and decision (account.mjs autoSwapDecision): each account's
 * merged reading (through host.mjs accountKey) and its own plan's drain line; null without
 * ACCT's `auto` or with the usage watch off. `backup`: the account keys with a usable backup
 * (drain.mjs drainDecision's `backup`): the current one when a target is usable, and the one a
 * swap in progress left (its sessions move to the current one). `moving`: the live sessions
 * whose folder choice follows the current account (host.mjs claudeChoiceFor), so a swap moves
 * them; only these take the backup (RISA-1155): one pinned to a folder stops at the stop line.
 */
function autoSwapOf(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {AccountsNow} */ acct,
) {
  const a = acct.auto;
  if (!a || !p.usage || drainSettings(env).off) return null;
  const now = g.facts.now;
  /** @type {Record<string, import("./account.mjs").AccountDrain>} */
  const drains = {};
  for (const x of a.accounts) {
    const key = accountKey(x.dir, env);
    drains[x.name] = {
      usage: readUsage(p.usage, { now, env, account: key }),
      line: drainSettings(env, planOf(key, env)).drain,
    };
  }
  const facts = { accounts: a.accounts, current: a.current, drains, state: a.state, now };
  const target = a.mod.usableTarget(facts);
  const decision = a.mod.autoSwapDecision({ ...facts, swapLine: a.mod.swapPercent(env) });
  /** @type {Set<string | null>} */
  const backup = new Set();
  if (target) backup.add(acct.account);
  const from = acct.swap?.from ? a.accounts.find((x) => x.name === acct.swap?.from) : null;
  if (from) backup.add(accountKey(from.dir, env));
  /** @type {Set<string>} */
  const moving = new Set();
  /** @type {Map<string, boolean>} */
  const byRole = new Map();
  for (const r of g.records) {
    if (!r.live) continue;
    const role = roleOfKind(r.record.kind ?? r.name.replace(/-.*$/, ""));
    // A record naming its own account (RISA-1194) is judged alone: its own choice.
    const own = typeof r.record.account === "string";
    const key = own ? `session:${r.name}` : role;
    if (!byRole.has(key)) {
      let follows = true;
      try {
        const choice = claudeChoiceFor({ main: p.main, role, session: own ? r.name : undefined, env });
        follows = !choice || choice.from.startsWith("the current account");
      } catch {
        /* unreadable: the current account's, as swapOf takes it */
      }
      byRole.set(key, follows);
    }
    if (byRole.get(key)) moving.add(r.name);
  }
  return { decision, target, backup, moving, auto: a };
}

/** The drain decision from ACCOUNT's usage readings (an unreadable one is unknown: never drains). */
function drainOf(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {string | null} */ account = claudeAccount(env),
  backup = false,
) {
  const now = g.facts.now;
  return drainDecision(readUsage(p.usage, { now, env, account }), {
    ...drainSettings(env, planOf(account, env)),
    now,
    staleMs: staleMsOf(env),
    sessions: g.records.map((r) => ({ live: r.live, startedMs: Date.parse(r.record.started ?? "") })),
    allow: readAllowance(p.allow),
    backup,
  });
}

/**
 * The swap step's decision (drain.mjs swapActions) while the state file names a swap (ACCT,
 * accountsNow), from the sessions' readings and the process table (a landing under one); null
 * with no swap. Its `table`: whether the process table was read (unread, nothing is ended).
 */
function swapOf(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {AccountsNow} */ acct,
) {
  if (!acct.swap || !p.usage) return null;
  const now = g.facts.now;
  const readings = readReadings(p.usage);
  const sessions = g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    live: r.live,
    managed: r.record.managed === true,
    kind: r.record.kind,
  }));
  /** @type {Map<number, { ppid: number, args: string }> | null} */
  let table = null;
  try {
    table = processTable();
  } catch {
    /* nothing ended below */
  }
  const journalPids = new Set(
    listLandings(p.landing)
      .map((r) => Number(r.pid))
      .filter((n) => Number.isInteger(n) && n > 0),
  );
  const landing = new Set(
    sessions.filter((s) => s.live && table && landingUnder(s.pid, table, journalPids)).map((s) => s.name),
  );
  /** @type {Record<string, any>} */
  const stalls = {};
  for (const r of readings) if (r?.stalled) stalls[String(r.session)] = r.stalled;
  const prev = readState(p.state).swap;
  /** @type {string[]} */
  const reported = prev && prev.at === acct.swap.at ? (prev.reported ?? []) : [];
  // Each live session's expected account: the one its own folder choice picks now (a repo's or
  // role's pin first, host.mjs claudeChoiceFor), so a pinned session is never on the old one.
  /** @type {Record<string, string | null>} */
  const expected = {};
  /** @type {Map<string, string | null>} */
  const byRole = new Map();
  for (const s of sessions) {
    if (!s.live) continue;
    const role = roleOfKind(s.kind ?? s.name.replace(/-.*$/, ""));
    // A record naming its own account (RISA-1194) expects that one, not the machine's.
    const own = typeof g.records.find((r) => r.name === s.name)?.record.account === "string";
    const by = own ? `session:${s.name}` : role;
    if (!byRole.has(by)) {
      let key = acct.account;
      try {
        const choice = claudeChoiceFor({ main: p.main, role, session: own ? s.name : undefined, env });
        if (choice) key = accountKey(choice.dir, env);
      } catch {
        /* unreadable: the current account */
      }
      byRole.set(by, key);
    }
    expected[s.name] = /** @type {string | null} */ (byRole.get(by));
  }
  const step = swapActions({
    sessions,
    landing,
    stalls,
    readings,
    current: acct.account,
    expected,
    swap: acct.swap,
    reported,
    now,
    graceMs: swapGraceMs(env),
  });
  return { step, swap: acct.swap, reported, table: table !== null, stored: prev?.at === acct.swap.at };
}

/**
 * The drain's actions: first the automatic swap (AUTO, autoSwapOf: the state file written with
 * `auto: true` and the old account's reset, and one report; the swap step moves the sessions
 * from the next tick), then one report for an unknown reading, and each managed prd or plan session whose
 * own account is limited (sessionDrains: its reading's account) ended (marked stalled first)
 * unless it runs a landing, and one report naming the hand-opened, backlog and inbox ones
 * (never ended). Returns whether it
 * did anything.
 */
function drainStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {import("./drain.mjs").Drain} */ drain,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void, account?: string | null,
   *   swap?: ReturnType<typeof swapOf>, auto?: ReturnType<typeof autoSwapOf> }} */ {
    dryRun,
    env,
    out,
    account = claudeAccount(env),
    swap = null,
    auto = null,
  },
) {
  const now = g.facts.now;
  const prev = readState(p.state).drain ?? {};
  const report = (/** @type {string} */ text) => {
    const r = run(
      "node",
      [join(HERE, "ask.mjs"), "ask", "--topic", "dispatch", "--report", text, "--session", DRAIN_SESSION],
      { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
    );
    if (!r.ok) out(`usage: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
    return r.ok;
  };
  let acted = false;
  // Whether this tick's automatic swap moved the machine off ACCOUNT (its sessions are marked swap).
  let swappedNow = false;
  const d = auto?.decision;
  if (auto && d) {
    const from = auto.auto.current;
    if (dryRun) out(`account swap: would swap to ${d.swap.name} from ${from.name}: ${d.why}`);
    else {
      // Every unexpired exclusion kept, by account (RISA-1154).
      auto.auto.mod.writeAccountState(auto.auto.file, auto.auto.mod.autoSwapState(auto.auto.state, d, now));
      swappedNow = true;
      acted = true;
      out(`account swap: swapped to ${d.swap.name} from ${from.name}: ${d.why}`);
      const until = d.resetsAt === null ? "its reset" : `its reset (${new Date(d.resetsAt).toISOString()})`;
      report(
        `Automatic account swap: ${from.name}'s ${d.window} window reached ${d.percent}%, so the machine moved to ${d.swap.name}. New sessions and rotations open on ${d.swap.name}; orchestrators and planners still on ${from.name} hand off, and are ended past the ${span(swapGraceMs(env))} grace and reopened on ${d.swap.name}; backlog, inbox and hand-opened sessions are told, never ended. No automatic swap moves back to ${from.name} before ${until}.`,
      );
    }
  }
  let unknownReported = drain.unknown ? prev.unknownReported === true : false;
  if (drain.unknown && !unknownReported) {
    if (dryRun) out("usage: would report an unknown reading");
    else if (
      report(
        `The usage reading is unknown (${drain.why}) while sessions are live: the dispatcher can't drain before a limit. Check the sessions' status lines (${toolCmd.prd} usage).`,
      )
    ) {
      unknownReported = true;
      acted = true;
      out("usage: reported an unknown reading");
    }
  }
  const readings = readReadings(p.usage);
  const drains = sessionDrains(
    readings,
    g.records.map((r) => r.name),
    {
      ...drainSettings(env),
      now,
      staleMs: staleMsOf(env),
      account,
      planOf: (a) => planOf(a, env),
      env,
      backup: (a, name) => (auto?.backup.has(a) && auto.moving.has(name)) ?? false,
    },
  );
  const limited =
    drain.state === "limited" || g.records.some((r) => r.live && drains[r.name]?.state === "limited");
  /** @type {string[]} */
  let reported = limited ? (prev.reported ?? []) : [];
  const headless = headlessNames(g);
  if (limited) {
    /** @type {Map<number, { ppid: number, args: string }> | null} */
    let table = null;
    try {
      table = processTable();
    } catch {
      /* held below */
    }
    const sessions = g.records.map((r) => ({
      name: r.name,
      pid: r.record.pid ?? 0,
      live: r.live,
      managed: r.record.managed === true,
      kind: r.record.kind,
    }));
    if (!table && sessions.some((s) => s.live && s.managed))
      // A landing can't be told apart: none is ever stopped, so nothing is ended.
      out("usage limited: the process table can't be read, so nothing is ended this tick");
    else {
      const journalPids = new Set(
        listLandings(p.landing)
          .map((r) => Number(r.pid))
          .filter((n) => Number.isInteger(n) && n > 0),
      );
      const landing = new Set(
        sessions.filter((s) => s.live && table && landingUnder(s.pid, table, journalPids)).map((s) => s.name),
      );
      /** @type {Record<string, any>} */
      const stalls = {};
      for (const r of readings) if (r?.stalled) stalls[String(r.session)] = r.stalled;
      for (const a of limitActions({ sessions, landing, stalls, reported, drain, drains, now })) {
        if (a.type === "wait") {
          out(`usage limited: ${a.session} left running (${a.why})`);
          continue;
        }
        if (dryRun) {
          out(`usage limited: would ${a.type} ${a.type === "report" ? a.sessions.join(", ") : a.session}`);
          continue;
        }
        acted = true;
        if (a.type === "report") {
          if (report(a.text)) {
            reported = [...reported, ...a.sessions];
            out(
              `usage limited: reported ${a.sessions.join(", ")} (opened by hand, or backlog or inbox: never ended)`,
            );
          }
          continue;
        }
        if (a.type === "end") {
          // Marked first: the resume (after the reset) finds it by its mark. One on a swap's
          // old account is marked `swap`: resumed at once on the current one (RISA-1147), and so
          // is one this tick's automatic swap moves off its account (RISA-1152).
          const moved =
            (swap ? Object.hasOwn(swap.step.old, a.session) : false) ||
            (swappedNow &&
              (auto?.moving.has(a.session) ?? false) &&
              sessionAccount(readings, a.session, account) === account);
          let marked = moved ? "marked swap" : "marked stalled";
          try {
            markStalled(p.usage, a.session, {
              error: moved ? SWAP_ERROR : LIMITED_ERROR,
              resetsAt: moved ? now : (drains[a.session] ?? drain).resetsAt,
              pid: a.pid,
              now,
              // A default-account session's null is kept: never the dispatcher's account.
              account: sessionAccount(readings, a.session, account),
            });
          } catch (e) {
            marked = `its stall mark failed: ${e instanceof Error ? e.message : String(e)}`;
          }
          const sent = endSession(p, env, {
            name: a.session,
            pid: a.pid,
            headless: headless.has(a.session),
            signal: "SIGTERM",
          });
          out(`usage limited: ended ${a.session} (pid ${a.pid}, ${sent}; ${marked})`);
        } else if (headless.has(a.session)) {
          const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
          out(`usage limited: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
        } else {
          endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
          out(`usage limited: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
        }
      }
    }
  }
  if (swap) acted = swapStep(p, swap, { dryRun, env, headless, now, out, report }) || acted;
  const allow = drain.allow ?? null;
  const allowChanged = (prev.allow ?? null) !== allow;
  if (
    !dryRun &&
    (prev.state !== drain.state || prev.unknownReported !== unknownReported || acted || allowChanged)
  )
    updateState(p.state, (s) => {
      s.drain = { state: drain.state, unknownReported, reported, allow };
    });
  if (
    (prev.state !== drain.state && (prev.state !== undefined || drain.state !== "normal")) ||
    (allowChanged && drain.state === "draining")
  )
    out(`usage: now ${drain.state}: ${drain.why}`);
  if (dryRun) {
    const stored = readAllowance(p.allow);
    if (stored)
      out(
        `usage: allowance: ${stored} (${toolCmd.prd} dispatch --allow) ${
          drain.state === "draining"
            ? "starts, plans, reopens and resumes past the drain line"
            : drain.state === "limited"
              ? "ended at the stop: nothing starts"
              : "not in use: under the drain line"
        }`,
      );
  }
  return acted;
}

/**
 * The swap step's actions (swapOf's decision): each managed session still on the old account
 * past the grace ended (marked stalled, error `swap`, with its old account, so the resume
 * reopens it at once on the current one), one that ignores TERM killed, and one report
 * naming the backlog, inbox and hand-opened ones. Returns whether it did anything.
 */
function swapStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {NonNullable<ReturnType<typeof swapOf>>} */ swap,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, headless: Set<string>, now: number,
   *   out: (l: string) => void, report: (text: string) => boolean }} */ {
    dryRun,
    env,
    headless,
    now,
    out,
    report,
  },
) {
  let acted = false;
  let reported = swap.reported;
  const ending = swap.step.actions.some((a) => a.type === "end" || a.type === "kill");
  if (!swap.table && ending)
    // A landing can't be told apart: none is ever stopped, so nothing is ended.
    out("account swap: the process table can't be read, so nothing is ended this tick");
  for (const a of swap.step.actions) {
    if (a.type === "wait") {
      out(`account swap: ${a.session} left running (${a.why})`);
      continue;
    }
    if (!swap.table && a.type !== "report") continue;
    if (dryRun) {
      out(`account swap: would ${a.type} ${a.type === "report" ? a.sessions.join(", ") : a.session}`);
      continue;
    }
    acted = true;
    if (a.type === "report") {
      if (report(a.text)) {
        reported = [...reported, ...a.sessions];
        out(
          `account swap: reported ${a.sessions.join(", ")} (backlog, inbox or opened by hand: never ended)`,
        );
      }
    } else if (a.type === "end") {
      // Marked first: the resume finds it by its mark, and reopens it on the current account.
      let marked = "marked swap";
      try {
        markStalled(/** @type {string} */ (p.usage), a.session, {
          error: SWAP_ERROR,
          resetsAt: now,
          pid: a.pid,
          now,
          account: swap.step.old[a.session] ?? null,
        });
      } catch (e) {
        marked = `its stall mark failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      const sent = endSession(p, env, {
        name: a.session,
        pid: a.pid,
        headless: headless.has(a.session),
        signal: "SIGTERM",
      });
      out(
        `account swap: ended ${a.session} (pid ${a.pid}, ${sent}; ${marked}): reopened on ${swap.swap.account}`,
      );
    } else if (headless.has(a.session)) {
      const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
      out(`account swap: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
    } else {
      endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
      out(`account swap: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
    }
  }
  if (!dryRun && (!swap.stored || reported !== swap.reported))
    updateState(p.state, (s) => {
      s.swap = { at: swap.swap.at, reported };
    });
  return acted;
}

// ---- the pause until an item ships ---------------------------------------------------

/**
 * A pause with `until`: the hub's releases read once; one carrying the item clears the pause
 * (only the one this tick read: a --pause written since stays), logs it and files a report.
 * A down hub (or any failed read) logs one line and keeps the pause.
 */
function holdStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ env: NodeJS.ProcessEnv, out: (l: string) => void,
   *   list: (opts: { env: NodeJS.ProcessEnv }) => import("./releases.mjs").Release[] }} */ {
    env,
    out,
    list,
  },
) {
  const paused = /** @type {{ at: string, why: string, until: string }} */ (g.state.paused);
  let release;
  try {
    release = holdLifts(paused, list({ env }));
  } catch (e) {
    out(
      `pause kept: couldn't read the releases for ${paused.until} (${e instanceof Error ? e.message : String(e)})`,
    );
    return;
  }
  if (!release) return;
  let cleared = false;
  updateState(p.state, (s) => {
    if (s.paused?.until !== paused.until || s.paused?.at !== paused.at) return;
    s.paused = null;
    cleared = true;
  });
  if (!cleared) return;
  g.state.paused = null;
  g.facts.paused = false;
  const version = `v${String(release.version).replace(/^v/, "")}`;
  out(`pause lifted: ${paused.until} is in ${version}`);
  const text = `The dispatcher's pause (${paused.why}) lifted itself: ${paused.until} is in ${release.project} ${version}.`;
  const r = run(
    "node",
    [join(HERE, "ask.mjs"), "ask", "--topic", "dispatch", "--report", text, "--session", HOLD_SESSION],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) out(`pause lifted, but filing its report failed: ${(r.err || r.out).split("\n").pop()}`);
}

// ---- the pin bump ---------------------------------------------------------------

/**
 * @typedef {{ list: (opts: { env: NodeJS.ProcessEnv }) => { key: string, record: any }[],
 *   put: (args: { key: string, record: any, at: string, env: NodeJS.ProcessEnv }) => unknown }} PinMarks
 *   the hub's `pin-bump` marks, read and written (injected in tests)
 */

/** The hub's `pin-bump` marks, through loops/hub-kinds.mjs. @type {PinMarks} */
const hubPinMarks = {
  list: ({ env }) => listHubRecords({ kind: PIN_BUMP_KIND, env }),
  put: ({ key, record, at, env }) => putHubRecord({ kind: PIN_BUMP_KIND, key, record, at, env }),
};

/**
 * The pin bump's first step, on every tick with a hub, whatever the work switch and the home
 * gate say: this machine's refused pin-bump requests copied onto their hub marks as
 * `refusedAt` (refusalsToRecord), so the hourly retry reads only the hub. Returns the marks
 * as they now stand, for pinStep; null with no pin, Risa's own repo, or when the hub couldn't
 * be read (one line said).
 * @returns {import("./pin-bump.mjs").PinMark[] | null}
 */
function pinRefusalStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {{ env: NodeJS.ProcessEnv, out: (l: string) => void, marks: PinMarks }} */ { env, out, marks },
) {
  // A project with no pin (or Risa's own) has no pin bump: the hub isn't read for it.
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch {
    return null;
  }
  if (!config.risaVersion || config.tool?.self === true) return null;
  try {
    const records = marks.list({ env }).map((r) => r.record);
    const project = projectName(env);
    const refused = project
      ? refusalsToRecord(records, readRequests(p.requests), machineOf(env), project)
      : [];
    for (const mark of refused) {
      const key = pinMarkKey(String(mark.project), mark.version);
      marks.put({ key, record: mark, at: /** @type {string} */ (mark.refusedAt), env });
      records[records.findIndex((r) => r?.project === mark.project && r?.version === mark.version)] = mark;
      out(`pin bump: request ${mark.request} for v${mark.version} was refused; filed again after an hour`);
    }
    return records;
  } catch (e) {
    out(`pin bump skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
}

/**
 * A project pinning `risaVersion` below the newest safe Risa release on the hub, with no mark
 * holding that version back (MARKS, from pinRefusalStep): files a `backlog pin-v<x>-<y>-<z>`
 * session request with the bump's brief, then marks it on the hub, overwriting an older mark.
 * Run only where the home gate lets work start. Nothing filed (the work switch off, a refused
 * create): no mark, so a later tick tries again. A down hub logs one line and skips the step.
 */
function pinStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {{ env: NodeJS.ProcessEnv, out: (l: string) => void,
   *   list: (opts: { env: NodeJS.ProcessEnv }) => import("./releases.mjs").Release[], marks: PinMarks,
   *   records: import("./pin-bump.mjs").PinMark[] }} */ { env, out, list, marks, records },
) {
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch {
    return;
  }
  const pin = config.risaVersion ? String(config.risaVersion) : null;
  const self = config.tool?.self === true;
  if (!pin || self) return;
  const project = projectName(env);
  let version;
  try {
    const newest = newestSafe("risa", list({ env }));
    version = pinBumpDue({
      project,
      pin,
      newest: newest?.version ?? null,
      marks: records,
      self,
      now: g.facts.now,
    });
  } catch (e) {
    out(`pin bump skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  if (!version || !project) return;
  const name = pinRequestName(version);
  const workOff = workOffWhy(g.facts.work);
  if (workOff) {
    out(`pin bump to v${version} not filed: ${workOff}`);
    return;
  }
  const tmp = join(p.loops, `.pin-brief-${process.pid}-${Date.now()}.md`);
  let request;
  try {
    writeFileSync(tmp, pinBumpBrief(version, pin));
    request = createRequest(p.requests, { name, brief: tmp, from: null, now: g.facts.now });
  } catch (e) {
    out(`pin bump to v${version} not filed: ${e instanceof Error ? e.message : String(e)}`);
    return;
  } finally {
    rmSync(tmp, { force: true });
  }
  const at = new Date(g.facts.now).toISOString();
  try {
    marks.put({
      key: pinMarkKey(project, version),
      record: { project, version, from: pin, machine: machineOf(env), request: request.id, at },
      at,
      env,
    });
  } catch (e) {
    out(
      `pin bump: request ${request.id} filed, but its mark wasn't written (${e instanceof Error ? e.message : String(e)})`,
    );
    return;
  }
  out(`pin bump: request ${request.id} filed (backlog ${name}: ${pin} to ${version})`);
}

// ---- the resume after a limit -----------------------------------------------------

/** Files one report under the drain's session. Returns whether it was filed. */
function fileReport(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {NodeJS.ProcessEnv} */ env,
  /** @type {string} */ text,
  /** @type {(l: string) => void} */ out,
) {
  const r = run(
    "node",
    [join(HERE, "ask.mjs"), "ask", "--topic", "dispatch", "--report", text, "--session", DRAIN_SESSION],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) out(`resume: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
  return r.ok;
}

/**
 * The resume's decision, and its claims and marks applied (before the pick, so a claimed
 * session is never a death the reopen rule counts). Returns the decision and the sessions
 * the pick leaves to it.
 */
function resumePrep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {import("./drain.mjs").Drain} */ drain,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void, lanes?: string[] }} */ {
    dryRun,
    env,
    out,
    lanes,
  },
) {
  const now = g.facts.now;
  // Away from the home (lanes given): this machine's claimed lanes' sessions only; every other
  // mark and claim is left as it was, for the home to resume.
  const mine = (/** @type {string} */ s) =>
    !lanes || lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  const allClaimed = readState(p.state).resume?.claimed ?? {};
  const claimed = Object.fromEntries(Object.entries(allClaimed).filter(([s]) => mine(s)));
  const marks = readReadings(p.usage)
    .filter((r) => r?.stalled && typeof r.stalled === "object" && mine(String(r.session)))
    .map((r) => ({ session: String(r.session), stalled: r.stalled }));
  if (!marks.length && !Object.keys(claimed).length)
    return Object.keys(allClaimed).length
      ? {
          decision: /** @type {import("./resume.mjs").ResumeDecision} */ ({
            claim: [],
            clear: [],
            report: null,
            drop: [],
            acts: [],
            waits: [],
            reports: [],
          }),
          resuming: new Set(Object.keys(allClaimed)),
        }
      : null;
  /** @type {Map<number, { ppid: number, args: string }> | null} */
  let table = null;
  try {
    table = processTable();
  } catch {
    /* commands: null below */
  }
  const journals = listLandings(p.landing);
  const journalPids = new Set(journals.map((r) => Number(r.pid)).filter((n) => Number.isInteger(n) && n > 0));
  /** @type {Set<string>} */
  const landing = new Set();
  /** @type {import("./resume.mjs").ResumeJournal[]} */
  const held = [];
  for (const j of journals) {
    const branch = String(j.branch ?? "");
    const s = sessionOfBranch(branch);
    if (!s) continue;
    landing.add(s);
    const pid = Number(j.pid);
    const runs = Number.isInteger(pid) && pid > 0 && (table ? table.has(pid) : alive(pid));
    held.push({ session: s, branch, started: j.started == null ? null : String(j.started), live: runs });
  }
  /** @type {Set<string> | null} */
  const commands = table ? new Set() : null;
  for (const r of g.records) {
    if (!r.live || !r.record.pid || !table) continue;
    if (landingUnder(r.record.pid, table, journalPids)) landing.add(r.name);
    if (commandUnder(r.record.pid, table)) commands?.add(r.name);
  }
  const d = resumeDecision({
    marks,
    sessions: g.records
      .filter((r) => mine(r.name))
      .map((r) => ({
        name: r.name,
        live: r.live,
        managed: r.record.managed === true,
        pid: r.record.pid ?? null,
        started: r.record.started ?? null,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
      })),
    worktrees: g.facts.worktrees,
    rows: g.facts.rows,
    claimed,
    landing,
    journals: held,
    commands,
    drain,
    paused: g.facts.paused,
    now,
  });
  const clear = (/** @type {string} */ session) => {
    try {
      clearStalled(/** @type {string} */ (p.usage), session);
    } catch (e) {
      out(`resume: clearing ${session}'s stall mark failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (dryRun) {
    for (const c of d.claim)
      out(`resume: would claim ${c.session} (stalled on a limit; its reset has passed)`);
    for (const x of d.drop) out(`resume: would drop ${x.session} (${x.why})`);
    if (d.report) out(`resume: would report ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
    for (const r of d.reports)
      out(
        `resume: would report ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`,
      );
  } else {
    // The claim is written before the mark goes, so neither a crash nor a failed write loses it.
    if (d.claim.length || d.drop.length)
      updateState(p.state, (s) => {
        const c = { ...s.resume?.claimed };
        for (const x of d.claim) c[x.session] = x.claim;
        for (const x of d.drop) delete c[x.session];
        s.resume = { ...s.resume, claimed: c };
      });
    for (const x of d.claim) {
      clear(x.session);
      out(
        x.claim.error === SWAP_ERROR
          ? `resume: claimed ${x.session} (ended by the account swap: resumed at once on the current account)`
          : `resume: claimed ${x.session} (stalled on a limit, ${x.claim.error}; its reset has passed)`,
      );
    }
    for (const x of d.drop) out(`resume: dropped ${x.session} (${x.why})`);
    for (const session of d.clear) clear(session);
    if (d.report && fileReport(p, env, d.report.text, out)) {
      for (const session of d.report.sessions) clear(session);
      out(`resume: reported ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
    }
    for (const r of d.reports) {
      if (!fileReport(p, env, r.text, out)) continue;
      // Recorded once filed, so this journal is never reported again (a failed filing retries).
      updateState(p.state, (s) => {
        const c = s.resume?.claimed?.[r.session];
        if (c) c.journalReported = r.journal;
      });
      out(`resume: reported ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`);
    }
  }
  for (const w of d.waits) out(`resume: ${w.session} waits (${w.why})`);
  // The claims left aside stay the resume's: the pick leaves those sessions to it as before.
  const resuming = resumingOf(claimed, d);
  for (const s of Object.keys(allClaimed)) if (!mine(s)) resuming.add(s);
  return { decision: d, resuming };
}

/** The resume's acts: TERM or KILL a live stalled session, or reopen one. Returns whether it acted. */
function resumeActs(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {import("./resume.mjs").ResumeDecision} */ d,
  /** @type {{ now: number, out: (l: string) => void, env: NodeJS.ProcessEnv, headless: Set<string> }} */ {
    now,
    out,
    env,
    headless,
  },
) {
  let acted = false;
  for (const a of d.acts) {
    acted = true;
    if (a.type === "end") {
      const sent = endSession(p, env, {
        name: a.session,
        pid: a.pid,
        headless: headless.has(a.session),
        signal: "SIGTERM",
      });
      updateState(p.state, (s) => {
        const c = s.resume?.claimed?.[a.session];
        if (c) c.termPid = a.pid;
        if (c) c.termAt = now;
      });
      out(`resume: ended ${a.session} (pid ${a.pid}, ${sent}): resumed once it has ended`);
    } else if (a.type === "kill" && headless.has(a.session)) {
      const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
      out(`resume: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
    } else if (a.type === "kill") {
      endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
      out(`resume: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
    } else {
      const r = run(
        "bash",
        [join(launchBin({ main: p.main }), "open-session.sh"), a.worktree, "--background", "--carry-on"],
        {
          cwd: p.main,
        },
      );
      // Never counted. The claim goes once its tab opened; one that never did is retried.
      if (r.ok)
        updateState(p.state, (s) => {
          delete s.resume?.claimed?.[a.session];
        });
      const last = (r.err || r.out).split("\n").pop() || "ok";
      out(
        `  ${a.session}: ${r.ok ? last : `its tab never opened (failed (exit ${r.code}): ${last}); a later tick retries`}`,
      );
    }
  }
  return acted;
}

// ---- the finish of a landed topic --------------------------------------------------

/**
 * The finish step: gathers each landed topic's facts, decides, picks one, and acts
 * on it (or, dry, prints what it would do). Returns whether it acted.
 */
function finishStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {import("./drain.mjs").Drain} */ drain,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void }} */ { dryRun, env, out },
) {
  const paused = g.facts.paused;
  const draining = drain.state !== "normal";
  if (paused || draining) return false;
  const kinds = branchKinds();
  /** @type {{ topic: string, flags: string[] }[]} */
  const rows = g.facts.rows;
  const standing = new Set(rows.filter((r) => r.flags?.includes("standing")).map((r) => r.topic));
  const worktreeOf = new Map(
    g.facts.worktrees.flatMap((w) => {
      const t = kinds.nameOf(w.branch, "prd");
      return t && !t.includes("/") ? [[t, w.name]] : [];
    }),
  );
  /** @type {Set<string>} */
  const slots = new Set();
  const slotDir = join(p.loops, ".slots");
  for (const n of existsSync(slotDir) ? readdirSync(slotDir) : [])
    try {
      slots.add(readFileSync(join(slotDir, n, "name"), "utf8").trim());
    } catch {
      /* not a slot */
    }
  const open = (/** @type {string} */ t) => "flags" in doneFlags(rows, t);
  // Row order first, then the worktrees and slots no row names.
  const topics = [
    ...new Set([
      ...rows.map((r) => r.topic),
      ...[...worktreeOf.keys()].sort(),
      ...[...slots].filter((n) => n && !n.startsWith("plan-") && !n.includes("/")).sort(),
    ]),
  ].filter((t) => !standing.has(t) && (worktreeOf.has(t) || slots.has(t) || open(t)));
  const reported = readState(p.state).finish?.reported ?? [];
  const trunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(p.main, topics, trunk);
  const code = landedWithCode(
    p.main,
    topics.filter((t) => !plain[t]),
    trunk,
  );
  /** @type {Map<number, { ppid: number, args: string }> | undefined} */
  let table;
  try {
    table = processTable();
  } catch {
    /* gatherFinish reads it itself */
  }
  const candidates = topics
    .filter((t) => plain[t] || code[t])
    .map((topic) => {
      const facts = gatherFinish(topic, { main: p.main, env, now: g.facts.now, reported, rows, table });
      return {
        topic,
        tip: facts.tip,
        name: facts.worktree?.name ?? topic,
        decision: finishDecision(facts),
      };
    });
  // A key whose topic is no longer a candidate is spent: the topic finished or moved on.
  const live = new Set(candidates.map((c) => c.topic));
  const kept = reported.filter((k) => live.has(k.split("\t")[0]));
  const c = finishPick(candidates, { paused, draining, reported });
  if (dryRun) {
    for (const x of candidates)
      if (x.decision?.kind === "wait") out(`finish: ${x.topic} waits (${x.decision.why})`);
    const d = c?.decision;
    if (d?.kind === "act")
      out(`finish: would end ${d.end.length ? d.end.join(", ") : "no session"}, rm ${c?.name} (${d.why})`);
    else if (d?.kind === "report") out(`finish: would report ${d.topic}: ${d.why}`);
    return false;
  }
  /** @type {string[]} */
  const filed = [];
  if (c?.decision) {
    const d = c.decision;
    const did = applyFinish(d, { main: p.main, env: { ...env, RISA_ASKS_DIR: p.asks }, name: c.name });
    if (d.kind === "report" && did.filed) filed.push(d.key);
    if (d.kind === "act" && !did.ok) filed.push(failedKey(d.topic, c.tip));
    const [first, ...rest] = (did.report ?? "").split("\n");
    out(`finish: ${first}${did.filed ? "" : " (its report wasn't filed)"}`);
    for (const l of rest) out(`  ${l}`);
  }
  if (filed.length || kept.length !== reported.length)
    updateState(p.state, (s) => {
      s.finish = { ...s.finish, reported: [...new Set([...kept, ...filed])] };
    });
  return !!c;
}

// ---- the land-idle backstop -------------------------------------------------------

/** One land-idle report's text. @param {import("./land-idle.mjs").LandIdleAction} a @param {number} idleMin */
function landIdleText(a, idleMin) {
  const head =
    a.since === "start"
      ? `${a.session} started at ${a.landedAt}, has landed nothing since and has sat idle ${a.minutes} min (${a.why}).`
      : `${a.session} landed prd/${a.topic} at ${a.landedAt} and has sat idle ${a.minutes} min since with no rotation (${a.why}).`;
  if (a.type === "nudge")
    return `${head} If it stays idle ${2 * idleMin} min, the dispatcher runs ${toolCmd.prd} rotate ${a.topic} to free its lane.`;
  if (a.type === "report-refused")
    return `${toolCmd.prd} rotate ${a.topic}, run by the dispatcher after ${a.session}'s ${a.since === "start" ? "start" : "landing"} at ${a.landedAt}, failed: ${a.line ?? "no output"}. It isn't tried again for this landing: rotate or close it by hand (${toolCmd.prd} rotate ${a.topic}).`;
  return head;
}

/**
 * The land-idle backstop: gathers, decides, files each nudge and report, runs each rotate.
 * Returns whether it acted.
 */
function landIdleStep(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {ReturnType<typeof gather>} */ g,
  /** @type {import("./drain.mjs").Drain} */ drain,
  /** @type {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void,
   *   gates?: import("./dispatch-context.mjs").RotationGates }} */ { dryRun, env, out, gates = {} },
) {
  const paused = g.facts.paused;
  const draining = drain.state !== "normal";
  if (paused || draining) return false;
  const facts = {
    ...gatherLandIdle({
      main: p.main,
      env,
      sessionsDir: p.sessions,
      records: g.records,
      pickFacts: g.facts,
      paused,
      draining,
    }),
    gates,
  };
  const prev = readState(p.state).landIdle ?? {};
  const { actions, state } = landIdleDecide(facts, prev, g.facts.now);
  if (dryRun) {
    for (const a of actions)
      if (a.type === "gated") out(`land-idle: ${a.session} isn't rotated here: ${a.why}`);
      else
        out(
          `land-idle: would ${a.type === "nudge" ? "report" : a.type === "rotate" ? "rotate" : "report the failed rotate of"} ${a.topic} (${a.why})`,
        );
    return false;
  }
  const idleMin = facts.idleMin ?? 10;
  const report = (/** @type {string} */ topic, /** @type {string} */ text) =>
    run(
      "node",
      [join(HERE, "ask.mjs"), "ask", "--topic", topic, "--report", text, "--session", LAND_IDLE_SESSION],
      {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      },
    );
  let acted = false;
  for (const a of actions) {
    // The home is another machine's: no fresh orchestrator here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      if (prev[a.topic]?.gated === a.why) continue;
      out(`land-idle: ${a.session} isn't rotated here: ${a.why}`);
      acted = true;
      continue;
    }
    acted = true;
    if (a.type === "rotate") {
      const r = run("bash", [join(launchBin({ main: p.main, env }), "rotate.sh"), a.topic], {
        cwd: p.main,
        env,
      });
      const first =
        (r.out || r.err).split("\n")[0]?.trim() || (r.ok ? "done" : `exit ${r.code ?? "timeout"}`);
      if (!r.ok) {
        // Reported once, next tick (report-refused), from the entry.
        const e = state[a.topic];
        if (e) e.failed = first;
        out(`land-idle: ${toolCmd.prd} rotate ${a.topic} failed: ${first}`);
        continue;
      }
      const f = report(
        a.topic,
        `${landIdleText(a, idleMin)} The dispatcher ran ${toolCmd.prd} rotate ${a.topic}: ${first}`,
      );
      out(`land-idle: rotated ${a.topic}: ${first}${f.ok ? "" : " (its report wasn't filed)"}`);
      continue;
    }
    const f = report(a.topic, landIdleText(a, idleMin));
    if (!f.ok) {
      // Not filed: try it again next tick.
      if (a.type === "nudge") delete state[a.topic];
      else if (state[a.topic]) delete state[a.topic].refusedAt;
      out(`land-idle: filing the report for ${a.topic} failed: ${(f.err || f.out).split("\n").pop()}`);
      continue;
    }
    out(`land-idle: reported ${a.topic} (${a.type === "nudge" ? a.why : "the rotate failed"})`);
  }
  if (JSON.stringify(state) !== JSON.stringify(prev)) updateState(p.state, (s) => void (s.landIdle = state));
  return acted;
}

// ---- the message watcher ---------------------------------------------------------

/** The message watcher's lock in `.loops/` (message-pickup.mjs takes it): its pid. */
export const WATCH_LOCK = ".messages-watch.lock";

/** Beside the lock: the inbox store (`{ repo, file }`) the live watcher was started on. */
export const WATCH_INBOX = ".messages-watch.json";

/**
 * What the dispatcher does with the message watcher: start one when this machine holds
 * the project's home and none is live, stop the live one when it doesn't (or the project
 * has no inbox: holds false), restart the live one when its inbox store changed since
 * its start (RISA-1107), else nothing.
 * @param {{ holds: boolean, alive: boolean, changed?: boolean }} facts
 * @returns {"start" | "stop" | "restart" | "none"}
 */
export const watcherAction = ({ holds, alive, changed = false }) =>
  holds && !alive ? "start" : !holds && alive ? "stop" : alive && changed ? "restart" : "none";

/**
 * An inbox store as the record keeps it: `{ repo, file }`, with `away: true` for a watcher
 * in away mode; or null.
 * @param {any} s @param {boolean} [away]
 */
const inboxKey = (s, away = Boolean(s?.away)) =>
  s
    ? JSON.stringify(away ? { repo: s.repo, file: s.file, away: true } : { repo: s.repo, file: s.file })
    : null;

/** The inbox store the live watcher's record names (inboxKey), or null: none recorded or unreadable. */
export function watchedInbox(/** @type {ReturnType<typeof pathsOf>} */ p) {
  try {
    return inboxKey(JSON.parse(readFileSync(join(p.loops, WATCH_INBOX), "utf8")));
  } catch {
    return null;
  }
}

/** Records the inbox store a watcher was started on (KEY: inboxKey's), or removes the record (null). */
export function recordWatchedInbox(
  /** @type {ReturnType<typeof pathsOf>} */ p,
  /** @type {string | null} */ key,
) {
  const file = join(p.loops, WATCH_INBOX);
  if (key !== null) return writeFileSync(file, `${key}\n`);
  try {
    unlinkSync(file);
  } catch {
    /* none */
  }
}

/**
 * AWAY starts it in away mode (`--away`): only this machine's own live sessions' messages.
 * @typedef {{ spawn: (main: string, env: NodeJS.ProcessEnv, opts?: { away?: boolean }) => number | undefined,
 *   kill: (pid: number) => void }} Watcher
 */

/**
 * The real watcher, for the long-running loop alone: `message-pickup.mjs watch` started
 * detached by path (never imported here), without RISA_MESSAGES_DIR (the mailbox is the
 * main checkout's own), with `--away` in away mode; stopped with TERM.
 * @type {Watcher}
 */
export const realWatcher = {
  spawn: (main, env, { away = false } = {}) => {
    const { RISA_MESSAGES_DIR: _dir, ...rest } = env;
    const args = [join(HERE, "message-pickup.mjs"), "watch", "--main", main, ...(away ? ["--away"] : [])];
    const child = spawn(process.execPath, args, {
      cwd: main,
      detached: true,
      stdio: "ignore",
      env: rest,
    });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  },
  kill: (pid) => process.kill(pid, "SIGTERM"),
};

/** Stops a live watcher (the loop's start and each re-exec's): the next tick starts one on the current code. */
export function stopWatcher(/** @type {ReturnType<typeof pathsOf>} */ p, kill = realWatcher.kill) {
  const live = lockHolder(join(p.loops, WATCH_LOCK));
  if (!live) return null;
  try {
    kill(live);
  } catch {
    /* gone already */
  }
  recordWatchedInbox(p, null);
  return live;
}

// ---- the digest ------------------------------------------------------------------

/**
 * The name of the account new sessions open on (the machine config's account whose key is
 * KEY), else `default`.
 * @param {string | null} key @param {NodeJS.ProcessEnv} env
 */
function accountNameOf(key, env) {
  if (key === null) return "default";
  try {
    return accountsOf(loadMachineConfig({ env })).find((x) => accountKey(x.dir, env) === key)?.name ?? key;
  } catch {
    return key;
  }
}

/**
 * The release a project runs: its config's risaVersion, else, for a `tool.self` repo,
 * its checkout's package version; null: neither.
 * @param {string} main @param {Record<string, any>} config
 */
function releaseOf(main, config) {
  if (config.risaVersion) return String(config.risaVersion);
  if (!config.tool?.self) return null;
  try {
    return JSON.parse(readFileSync(join(main, "package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

/** The project's id prefix with no dash (`SAMPLE`), or null when its config names none. */
const idPrefixOf = (/** @type {Record<string, any>} */ config) => {
  try {
    return backlogIds(config).prefix.replace(/-$/, "");
  } catch {
    return null;
  }
};

/**
 * `list --json`'s rows from `list --all --json`'s (RISA-1763): no archived, live or dropped
 * item. Pure. @param {Record<string, any>[]} all
 */
export const listedOf = (all) => all.filter((i) => !i.archived && !["live", "dropped"].includes(i.status));

/**
 * The tick's digest step: the project's store and name, and a build that gathers the
 * account, the release, the usage reading, the open items and the charter, only when
 * the step calls it. Writes the step's state (not on a dry run); returns its lines.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {{ fleet: FleetDigest, env: NodeJS.ProcessEnv, now: number, dryRun: boolean,
 *   machine: string, choice: import("./dispatch-pick.mjs").Pick, account: string | null,
 *   offer?: import("./fleet-claims.mjs").Offer | null, toolRoot?: string }} opts
 *   toolRoot: the dispatcher's own folder, whose release is the digest's `running`
 */
function fleetStep(
  p,
  g,
  { fleet, env, now, dryRun, machine, choice, account, offer = null, toolRoot = OWN_ROOT },
) {
  const config = loadConfig({ env }).config;
  const target = fleet.targetOf(config, env);
  if (!target) return [];
  const build = () => {
    // Archived items too (RISA-1763): the highest id may be an archived one; the list
    // itself stays `list --json`'s (no archived, live or dropped item).
    const listed = backlog(p.main, ["list", "--json", "--all"]);
    if (!listed.ok)
      throw new Error(
        `${toolCmd.backlog} list ${listed.timedOut ? listed.err : `failed: ${listed.err || listed.out}`}`,
      );
    const all = JSON.parse(listed.out);
    return fleet.digestOf({
      project: target.project,
      machine,
      account: accountNameOf(account, env),
      release: releaseOf(p.main, config),
      // The release the dispatcher itself runs (null from a checkout): `release` is only the
      // checkout's version for a project with no pin (fleet-backlog's move reads this).
      running: runningRelease(toolRoot, env.HOME || homedir()),
      now,
      facts: g.facts,
      choice,
      usage: p.usage ? readUsage(p.usage, { now, env, account }) : null,
      items: listedOf(all),
      all,
      charter: fleet.charterOf(p.main, config),
      offer,
      prefix: idPrefixOf(config),
    });
  };
  const r = fleet.digestStep({
    store: target.store,
    project: target.project,
    state: g.state.fleet,
    build,
    now,
    dryRun,
  });
  if (!dryRun && r.state !== g.state.fleet) updateState(p.state, (s) => void (s.fleet = r.state));
  return r.lines;
}

/**
 * The unblock pass (RISA-1268): `backlog unblock --tell --json` from the main checkout,
 * at most once every UNBLOCK_EVERY_MS (`lastUnblock` in the state, stamped on a try, a
 * failed one too); a dry run passes `--dry-run` and stamps nothing. Its lines: each item
 * flipped (or that would be), its warning, its tell; a failure is one line.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, now: number }} opts
 * @returns {string[]}
 */
export function unblockStep(p, g, { dryRun, env, now }) {
  if (!unblockDue(g.state, now)) return [];
  if (!dryRun) updateState(p.state, (s) => void (s.lastUnblock = now));
  const r = run(
    "node",
    [join(HERE, "../backlog/backlog.mjs"), "unblock", "--tell", "--json", ...(dryRun ? ["--dry-run"] : [])],
    { cwd: p.main, env },
  );
  const last = (/** @type {string} */ t) => t.split("\n").filter(Boolean).pop() ?? "";
  if (!r.ok) return [`unblock: failed (exit ${r.code ?? "timeout"}): ${last(r.err || r.out)}`];
  /** @type {{ items?: { id: string, flip?: boolean, flipped?: boolean, note?: string | null }[], warning?: string | null, told?: string | null }} */
  let res;
  try {
    res = JSON.parse(r.out);
  } catch {
    return [`unblock: failed: its output isn't JSON: ${last(r.out)}`];
  }
  const verb = dryRun ? "would unblock" : "unblocked";
  return [
    ...(res.items ?? [])
      .filter((i) => (dryRun ? i.note : i.flipped))
      .map((i) => `unblock: ${i.id} ${verb}: ${String(i.note ?? "").replace(/^unblocked: /, "")}`),
    ...(res.warning ? [`unblock: ${res.warning}`] : []),
    ...(res.told ? [`unblock: ${res.told}`] : []),
  ];
}

/**
 * The account facts placement reads (RISA-1194): the machine config's accounts, each one's
 * merged reading over every configured repo's usage folder, its plan's drain line, the live
 * managed lanes on each (a record's `account`, else the current one's) over every configured
 * repo, this repo's own live managed lanes, and from the inbox store's last fetched copy the
 * machine records and the account budgets. Null with RISA_FLEET_PLACEMENT=off, no accounts,
 * or RISA_CLAUDE_CONFIG_DIR set (every claude opens on it).
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: FleetDigest | null, env: NodeJS.ProcessEnv, now: number,
 *   acct: AccountsNow }} opts
 */
function accountFactsOf(p, { fleet, env, now, acct }) {
  if (env.RISA_FLEET_PLACEMENT === "off" || env[CONFIG_DIR_VAR]) return null;
  const m = loadMachineConfig({ env });
  const accounts = accountsOf(m);
  if (!accounts.length) return null;
  /** @type {typeof import("./account.mjs")} */
  const mod = requireHere("./account.mjs");
  const dirs = [...new Set([p.usage, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".usage"))])];
  const all = dirs.flatMap((d) => (d ? readReadings(d) : []));
  const staleMs = staleMsOf(env);
  const watch = !drainSettings(env).off;
  /** @type {Record<string, any>} */
  const readings = {};
  /** @type {Record<string, number>} */
  const drains = {};
  for (const a of accounts) {
    const key = accountKey(a.dir, env);
    readings[a.name] = mergeReadings(
      all.filter((r) => (r.account ?? null) === key),
      { now, staleMs },
    );
    if (watch) drains[a.name] = drainSettings(env, planOf(key, env)).drain;
  }
  const current = accounts.find((a) => accountKey(a.dir, env) === acct.account)?.name ?? accounts[0].name;
  /** @type {Record<string, number>} */
  const lanesByAccount = {};
  /** @type {{ name: string, account: string }[]} */
  const lanes = [];
  const sessionDirs = [
    ...new Set([p.sessions, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".sessions"))]),
  ];
  for (const dir of sessionDirs)
    for (const { name, record } of readRecords(dir))
      if (
        record?.managed === true &&
        record.kind === "prd" &&
        isLive(record, processOf(record.pid ?? 0), now)
      ) {
        const own = typeof record.account === "string" ? record.account : null;
        lanesByAccount[own ?? current] = (lanesByAccount[own ?? current] ?? 0) + 1;
        if (own && dir === p.sessions) lanes.push({ name, account: own });
      }
  let fleetRecords = {};
  let budgets = null;
  const target = fleet ? fleet.targetOf(loadConfig({ env }).config, env) : null;
  if (target && fleet?.machinesNow) fleetRecords = fleet.machinesNow({ store: target.store, now });
  if (target && fleet?.budgetsNow) budgets = fleet.budgetsNow({ store: target.store, env });
  return { mod, accounts, readings, drains, lanesByAccount, lanes, fleet: fleetRecords, budgets };
}

/**
 * The account a start opens on (account.mjs headroomAccount, RISA-1194), from the account
 * facts (accountFactsOf). Null with none, or no usable account.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: FleetDigest | null, env: NodeJS.ProcessEnv, now: number,
 *   acct: AccountsNow }} opts
 * @returns {{ account: import("./machine.mjs").MachineAccount, why: string } | null}
 */
export function startAccountOf(p, opts) {
  const f = accountFactsOf(p, opts);
  if (!f) return null;
  const { mod, lanes: _lanes, ...facts } = f;
  return mod.headroomAccount({ ...facts, now: opts.now });
}

/**
 * The lane's account (account.mjs laneAccountStep, RISA-1194): each of this repo's live
 * managed lanes whose record account is at the swap line or stalled moves to the best other
 * account; each change is written to its record (`account`, `accountAt`; not on a dry run),
 * and the context hook tells the session to hand off. Its lines.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: FleetDigest | null, env: NodeJS.ProcessEnv, now: number,
 *   acct: AccountsNow, dryRun: boolean }} opts
 * @returns {string[]}
 */
export function laneAccountsTick(p, { dryRun, ...opts }) {
  const f = accountFactsOf(p, opts);
  if (!f || !f.lanes.length) return [];
  const { mod, ...facts } = f;
  const step = mod.laneAccountStep({ ...facts, swapLine: mod.swapPercent(opts.env), now: opts.now });
  if (dryRun) return step.lines.map((l) => `would move ${l}`);
  for (const c of step.changes)
    writeRecord(p.sessions, c.name, { account: c.account, accountAt: c.accountAt });
  return step.lines;
}

/**
 * The tick's machine step (fleet-machine.mjs): the inbox keeper's store, and a build that
 * gathers the load gate, the lane cap and running lanes, each account's merged reading over
 * every configured repo's usage folder, the tags and each repo's readiness (last fetched
 * copy), only when the step calls it. Writes the step's state (not on a dry run).
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {{ fleet: FleetDigest, env: NodeJS.ProcessEnv, now: number, dryRun: boolean,
 *   machine: string }} opts
 */
function machineTick(p, g, { fleet, env, now, dryRun, machine }) {
  const { machineStep, machineRecordOf, runningLanes, readyAll } = fleet;
  if (!machineStep || !machineRecordOf || !runningLanes || !readyAll) return [];
  const target = fleet.targetOf(loadConfig({ env }).config, env);
  if (!target) return [];
  const build = () => {
    const m = loadMachineConfig({ env });
    const dirs = [...new Set([p.usage, ...(m?.repos ?? []).map((r) => join(r.path, ".loops", ".usage"))])];
    const readings = dirs.flatMap((d) => (d ? readReadings(d) : []));
    const merged = (/** @type {string | null} */ key) =>
      mergeReadings(
        readings.filter((r) => (r.account ?? null) === key),
        { now, staleMs: staleMsOf(env) },
      );
    const listed = accountsOf(m);
    const accounts = listed.length
      ? listed.map((a) => ({ name: a.name, usage: merged(accountKey(a.dir, env)) }))
      : [{ name: accountNameOf(accountsNow(env).account, env), usage: merged(accountsNow(env).account) }];
    return machineRecordOf({
      machine,
      now,
      load: g.gate,
      lanes: { cap: laneCapOf(m), running: runningLanes(m, { now }) },
      accounts,
      tags: tagsOf(m),
      projects: readyAll({ env, fetch: false, machine: m }).map(({ main: _main, ...r }) => r),
    });
  };
  const r = machineStep({ store: target.store, machine, state: g.state.machine, build, now, dryRun });
  if (!dryRun && r.state !== g.state.machine) updateState(p.state, (s) => void (s.machine = r.state));
  return r.lines;
}

/**
 * TOPIC's plan file on origin's trunk (the last fetched copy), or null: not there, or no
 * git to read it. With `inbox.planning`, the plan's home answers (`plans show … --ref
 * origin/<trunk>`): the store's copy for a store topic. What the offer needs before the
 * fleet sees it.
 * @param {string} main @param {string} topic @param {NodeJS.ProcessEnv} env
 */
export function publishedPlan(main, topic, env = process.env) {
  try {
    const config = loadConfig({ env }).config;
    const trunk = `origin/${branchKinds(config).trunk}`;
    const opts = /** @type {const} */ ({
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    if (config.inbox?.planning === true)
      return execFileSync(
        process.execPath,
        [join(HERE, "../backlog/backlog.mjs"), "plans", "show", topic, "plan", "--ref", trunk],
        { ...opts, cwd: main, env },
      );
    return execFileSync("git", ["-C", main, "show", `${trunk}:${config.paths.plans}/${topic}-plan.md`], opts);
  } catch {
    return null;
  }
}

/**
 * Whether TOPIC's prd/ branch is merged into origin's trunk (the last fetched copy): a
 * branch still there (origin's, else the local one) by ancestry; a gone one (the land's
 * --delete-branch, rm's merged-branch removal) when DONE (its row reads done) or a trunk
 * commit names it. Never throws.
 * @param {string} main @param {string} topic
 * @param {{ config: Record<string, any>, done: boolean }} opts
 */
export function branchMerged(main, topic, { config, done }) {
  const kinds = branchKinds(config);
  const trunk = `refs/remotes/origin/${kinds.trunk}`;
  const branch = kinds.branch("prd", topic);
  const git = (/** @type {string[]} */ args) => {
    try {
      return execFileSync("git", ["-C", main, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
      }).trim();
    } catch {
      return null;
    }
  };
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`])
    if (git(["rev-parse", "--verify", "--quiet", ref]) !== null)
      return git(["merge-base", "--is-ancestor", ref, trunk]) !== null;
  if (done) return true;
  return Boolean(git(["log", trunk, "-1", "--format=%H", "--fixed-strings", `--grep=${branch}`]));
}

/**
 * The tick's placement (fleet-queue.mjs placeTick) on a machine away from the project's home:
 * the store's queue (last fetched copy) and this machine's facts on it (hereOf; this project's
 * plan by publishedPlan, its dispatcher this one), the claim through claimIn on ACCOUNT's
 * account, the trunk checks on the main checkout (clean, on the trunk branch), the trunk
 * fast-forwarded to origin's (`git merge --ff-only`), readinessOf without a fetch, START
 * making the topic the tick's start, and dropIn on a failure after the claim. Its lines go
 * to OUT; the topic placed, else null. A dry run claims, fast-forwards and drops nothing: it
 * prints `fleet: would place …` and starts nothing.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: Required<FleetDigest>, target: NonNullable<ReturnType<FleetDigest["targetOf"]>>,
 *   machine: string, gate: { busy?: boolean } | null, env: NodeJS.ProcessEnv, now: number,
 *   dryRun: boolean, account: (topic: string) => string | null,
 *   start: (topic: string, why: string) => void, out: (l: string) => void }} opts
 * @returns {string | null}
 */
export function placeStep(p, { fleet, target, machine, gate, env, now, dryRun, account, start, out }) {
  const { project, store } = target;
  const m = loadMachineConfig({ env });
  const { queue, records } = fleet.queueNow({ store, env, now });
  const here = fleet.hereOf({
    store,
    records,
    machine,
    config: m,
    env,
    now,
    gate,
    self: { project, published: (topic) => publishedPlan(p.main, topic, env) !== null },
  });
  const trunk = branchKinds(loadConfig({ env }).config).trunk;
  const git = (/** @type {string[]} */ args) => run("git", ["-C", p.main, ...args], { timeout: 30_000 });
  const lastLine = (/** @type {{ out: string, err: string, code: number | null }} */ r) =>
    (r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`;
  const ok = { ok: true, why: null };
  if (dryRun) {
    const r = fleet.placeTick({
      project,
      queue,
      here,
      claim: () => ({ ok: true, holder: machine }),
      onTrunk: () => ok,
      fastForward: () => ok,
      ready: () => ok,
      start: () => ok,
      drop: () => {},
      now,
    });
    if (r.placed)
      out(
        `fleet: would place ${project}/${r.placed} here (claim it, fast-forward ${trunk} to origin's, check its readiness, start it)`,
      );
    return null;
  }
  const r = fleet.placeTick({
    project,
    queue,
    here,
    claim: (e, { at }) => {
      const got = fleet.claimIn(store, { project, topic: e.topic, machine, account: account(e.topic), at });
      return { ok: got.holder?.machine === machine, holder: got.holder?.machine ?? null };
    },
    onTrunk: () => {
      const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
      if (!dirty.ok) return { ok: false, why: `git status ${lastLine(dirty)}` };
      if (dirty.out.trim()) return { ok: false, why: "the main checkout has uncommitted changes" };
      const on = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
      const branch = on.ok ? on.out.trim() : "";
      if (branch !== trunk)
        return {
          ok: false,
          why: `the main checkout isn't on ${trunk} (${branch ? `on ${branch}` : "no branch"})`,
        };
      return ok;
    },
    fastForward: () => {
      const ff = git(["merge", "--ff-only", "--quiet", `origin/${trunk}`]);
      return ff.ok ? ok : { ok: false, why: lastLine(ff) };
    },
    ready: () => {
      const r = fleet.readinessOf({ main: p.main, env, fetch: false, machine: m });
      return r.ready ? ok : { ok: false, why: r.why.join("; ") };
    },
    start: (e) => {
      start(e.topic, `placed here from the fleet queue (offered by ${project}'s home)`);
      return ok;
    },
    drop: (e) => void fleet.dropIn(store, { project, topic: e.topic, by: machine }),
    now,
  });
  for (const l of r.lines) out(l);
  return r.placed;
}

/**
 * The tick's lane step (fleet-claims.mjs laneStep): this machine's claims on the project's
 * topics, a lane live while its worktree is here (or CLAIMED, this tick's start); at HOME, a
 * landed claim goes once its row reads done. With `claims` on the hub (the re-claim,
 * fleet-state-2-3), a topic this machine runs (runningHere over WORKTREES, the tick's
 * list) with no claim row for the project is claimed again as a start claims; in git mode
 * none is. No store write on a dry run. Its lines.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: FleetDigest | null, target: NonNullable<ReturnType<FleetDigest["targetOf"]>>,
 *   claims: import("./fleet-claims.mjs").Claims, machine: string, home: boolean,
 *   rows: { topic: string, state: string }[], claimed: string | null, env: NodeJS.ProcessEnv,
 *   now: number, dryRun: boolean, worktrees?: { name: string, branch: string, dir: string }[],
 *   account?: (topic: string) => string | null }} opts
 * @returns {string[]}
 */
export function laneTick(
  p,
  { fleet, target, claims, machine, home, rows, claimed, env, now, dryRun, worktrees = [], account },
) {
  if (!fleet?.laneStep || !fleet.renewIn || !fleet.landIn || !fleet.dropIn) return [];
  const { renewIn, landIn, dropIn } = fleet;
  const config = loadConfig({ env }).config;
  const done = rows.filter((r) => r.state === "done").map((r) => r.topic);
  const lanes = claims.claims
    .filter((c) => c.project === target.project && c.machine === machine)
    .map((c) => c.topic)
    .filter((t) => t === claimed || existsSync(join(p.loops, t)));
  const at = new Date(now).toISOString();
  const { project } = target;
  const { claimIn, runningHere, liveBackend } = fleet;
  const onHub = Boolean(claimIn && runningHere && liveBackend?.(target.store, "claims") === "hub");
  const held = new Set(claims.claims.filter((c) => c.project === project).map((c) => c.topic));
  const kinds = branchKinds(config);
  const unclaimed =
    onHub && runningHere
      ? runningHere({ worktrees, rows, prdBranch: (t) => kinds.branch("prd", t) }).filter((t) => !held.has(t))
      : [];
  const r = fleet.laneStep({
    project,
    machine,
    lanes,
    claims,
    renew: (c) => dryRun || renewIn(target.store, { project, topic: c.topic, machine, at }),
    land: (c) => dryRun || landIn(target.store, { project, topic: c.topic, machine, at }),
    drop: (c) => dryRun || dropIn(target.store, { project, topic: c.topic, by: machine }),
    merged: (t) => branchMerged(p.main, t, { config, done: done.includes(t) }),
    done: home ? done : [],
    now,
    unclaimed,
    claim: (topic) =>
      dryRun ||
      /** @type {NonNullable<typeof claimIn>} */ (claimIn)(target.store, {
        project,
        topic,
        machine,
        account: account?.(topic) ?? null,
        at,
      }),
  });
  return dryRun ? r.lines.map((l) => l.replace(/^fleet: /, "fleet: would have ")) : r.lines;
}

// ---- the move's notices and a down hub (fleet-state-3) ----------------------------

/** Whether E is the hub down or too old (hub-db.mjs HubDown, HubOld; by name across the bridge). */
const hubOut = (/** @type {unknown} */ e) => {
  const name = /** @type {any} */ (e)?.name;
  return name === "HubDown" || name === "HubOld";
};

/** What a marked checkout's tick says, once per outage, when its hub is down (the outage tick). */
export const HUB_DOWN_LINE =
  "asks: the hub is down; running work is tended, nothing starts, plans or reopens";
/** The same, for a hub that answers on an older schema (HubOld). */
export const HUB_OLD_LINE =
  "asks: the hub's schema is older than this release (risa db migrate); running work is tended, nothing starts, plans or reopens";
/** What a moved project's tick says, once per outage, when its backlog command found the hub down (fleet-backlog). */
export const BACKLOG_HUB_DOWN_LINE =
  "backlog: the hub is down; running work is tended, nothing starts, plans or reopens";

/**
 * The outage tick's line for a backlog child's exit 69 (gather's HubDown, `backlog` set):
 * the hub down, BACKLOG_HUB_DOWN_LINE; else (no hub configured here, an old schema) the
 * child's own words, so it names the machine config or the migration, not an outage.
 * @param {string} said the child's line
 */
export const backlogOutageLine = (said) =>
  /^backlog: the hub is down\b/.test(said)
    ? BACKLOG_HUB_DOWN_LINE
    : `backlog: ${said.replace(/^backlog: /, "")}; running work is tended, nothing starts, plans or reopens`;

/**
 * Whether the project ENV's config names has its backlog on the hub (backlog-home.mjs
 * onHub, the switch in the store's clone, no fetch); an unreadable config or store: not.
 * @param {NodeJS.ProcessEnv} env
 */
function backlogOnHubOf(env) {
  try {
    return Boolean(backlogOnHub(loadConfig({ env }).config, { fetch: false, env }));
  } catch {
    return false;
  }
}

const DAY_MS = 86_400_000;

/**
 * The move's notices (asks-import.mjs moveNote): a checkout with a hub whose asks are still in
 * files, or a moved one holding ask files nobody sends (strays). Each condition's line is said
 * once (`moveNotice` in the state: its kind, its key, the report filed) and filed as a report
 * (topic `dispatch`) through the store; one done (expired or dismissed) while the condition
 * holds is filed again, at most once per REPORT_DAYS. Away from home an unmarked folder's files
 * reach nobody: its report goes to the hub directly (HUB, default defaultHub), once home has
 * moved (`asks.state`), under this machine's name; before that, or with the hub down, nothing
 * is filed and the next tick tries again. A dry run prints the line and records nothing. It
 * moves nothing.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, now: number, away: boolean,
 *   hub: ((op: string, args?: any) => any) | null, out: (l: string) => void }} opts
 */
export function moveNoticeStep(p, { dryRun, env, now, away, hub, out }) {
  let note;
  try {
    note = moveNote(p.asks, { env });
  } catch (e) {
    out(`asks: couldn't read the asks folder (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  const prev = readState(p.state).moveNotice ?? null;
  if (!note) {
    if (prev && !dryRun) updateState(p.state, (s) => void delete s.moveNotice);
    return;
  }
  const kind = "strays" in note ? "strays" : "unmoved";
  const key = "strays" in note ? note.strays.join(", ") : "unmoved";
  const line =
    kind === "unmoved"
      ? `asks: still in files; run ${toolCmd.prd} asks --move in this checkout`
      : `asks: ${key} filed as files after the move, unseen; run ${toolCmd.prd} asks --move`;
  if (dryRun) {
    out(line);
    return;
  }
  const same = prev?.kind === kind && prev?.key === key;
  if (!same) out(line);
  /** @type {{ kind: string, key: string, report?: { id: string, at: number, hub?: boolean } }} */
  const entry = same ? prev : { kind, key };
  const save = () => updateState(p.state, (s) => void (s.moveNotice = entry));
  const toHub = kind === "unmoved" && away;
  const call = () => hub ?? defaultHub(env);
  const filed = entry.report;
  if (filed) {
    // One report at a time: another only once this one is done and REPORT_DAYS have passed.
    if (now - filed.at < REPORT_DAYS * DAY_MS) return void (same || save());
    let done = false;
    try {
      const a = filed.hub
        ? call()("asks.get", { project: asksProjectOf(p.asks, env), id: filed.id })
        : getAsk(p.asks, filed.id);
      const ask = filed.hub ? a?.ask : a;
      done = !a || Boolean(a.archived) || Boolean(ask?.doneAt);
    } catch {
      // unreadable (the hub down): read again next tick
    }
    if (!done) return void (same || save());
  }
  const text =
    kind === "unmoved"
      ? `The asks of ${p.main} are still in files while a hub is configured: run ${toolCmd.prd} asks --move in that checkout to move them to the hub.`
      : `The asks folder of ${p.main} holds ask files filed after its move to the hub, unseen there (${key}): run ${toolCmd.prd} asks --move in that checkout to send them.`;
  try {
    if (toHub) {
      const project = asksProjectOf(p.asks, env);
      const hubCall = call();
      if (!hubCall("asks.state", { project })?.home) return void save();
      const at = new Date(now).toISOString();
      const ask = {
        kind: "report",
        session: DISPATCH_SESSION,
        topic: "dispatch",
        text,
        options: [],
        recommended: null,
        defaults: false,
        defaultAt: null,
        askedAt: at,
        answer: null,
        answeredAt: null,
        defaulted: false,
        doneAt: null,
      };
      const r = hubCall("asks.create", { project, machine: thisMachine(env), ask });
      entry.report = { id: r.id, at: now, hub: true };
    } else {
      const a = createAsk(p.asks, {
        kind: "report",
        topic: "dispatch",
        session: DISPATCH_SESSION,
        text,
        now,
      });
      entry.report = { id: a.id, at: now };
    }
  } catch (e) {
    // The hub down while filing on it: nothing filed, the next tick tries again.
    if (!(toHub && hubOut(e)))
      out(
        `asks: couldn't file the report (${e instanceof Error ? e.message : String(e)}); the next tick tries again`,
      );
  }
  save();
}

// ---- the hub outage check and the asks queue (fleet-state-3-2) ----------------------

/**
 * The hub outage check (hub-outage.mjs check): a raise or a clear is one line, as the
 * watchdog says it; an error is one line and the tick goes on.
 * @param {typeof outageCheck} check
 * @param {{ env: NodeJS.ProcessEnv, out: (l: string) => void }} opts
 */
function outageStep(check, { env, out }) {
  try {
    const o = check({ env, now: nowOf(env) });
    if (o.raised)
      out(`hub: down since ${o.state?.since}, ${o.state?.failures} checks failed: starts and landings wait`);
    if (o.cleared) out("hub: back");
  } catch (e) {
    out(`hub: couldn't check (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * File a marked checkout's queued asks (asks-store.mjs drainQueue, through HUB or the store's
 * own hub), one line naming each q<n> and its a<n>, one per refusal. Nothing queued: no hub
 * call. A down or old hub: no line. A dry run files nothing and says what it would.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void,
 *   hub: ((op: string, args?: any) => any) | null }} opts
 */
function queueStep(p, { dryRun, env, hub, out }) {
  try {
    if (dryRun) {
      const waiting = queueEntries(p.asks).filter((q) => !q.hubId && q.refused == null);
      if (waiting.length)
        out(`asks: would file ${waiting.length} queued (${waiting.map((q) => q.id).join(", ")})`);
      return;
    }
    // A test's fixed clock pins every entry; otherwise the drain reads the clock per entry (RISA-1867).
    const r = drainQueue(p.asks, {
      env,
      hub: hub ?? undefined,
      ...(env.RISA_CLOCK_FILE ? { now: nowOf(env) } : {}),
    });
    if (r.filed.length)
      out(`asks: filed ${r.filed.length} queued (${r.filed.map((f) => `${f.from} as ${f.to}`).join(", ")})`);
    for (const x of r.refused) out(`asks: ${x.id} refused by the hub (${x.message})`);
  } catch (e) {
    out(`asks: couldn't file the queued asks (${e instanceof Error ? e.message : String(e)})`);
  }
}

// ---- the steps a full tick and the outage tick share ----------------------------------

/**
 * The usage limits: the drain decision (drain.mjs; near a limit nothing new opens, past it
 * nothing opens a claude), into G's `facts.drain`, and the account swap.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {NodeJS.ProcessEnv} env @param {(l: string) => void} out
 */
function limitsOf(p, g, env, out) {
  const facts = g.facts;
  // With the machine config's `accounts`, judged by the current account (the one new sessions open on).
  const acct = accountsNow(env);
  // The automatic swap (account.mjs autoSwapDecision): a usable backup makes the stop line drain.
  /** @type {ReturnType<typeof autoSwapOf>} */
  let auto = null;
  try {
    auto = autoSwapOf(p, g, env, acct);
  } catch (e) {
    out(`account swap: ${e instanceof Error ? e.message : String(e)}`);
  }
  const drain = drainOf(p, g, env, acct.account, auto?.backup.has(acct.account) ?? false);
  /** @type {any} */ (facts).drain = { state: drain.state, why: drain.why, allow: drain.allow ?? null };
  // The account swap (drain.mjs swapActions): a managed session still on the old account holds
  // the pick as draining (no start, plan or reopen; no allowance past it).
  /** @type {ReturnType<typeof swapOf>} */
  let swap = null;
  /** @type {string | null} */
  let swapError = null;
  try {
    swap = swapOf(p, g, env, acct);
  } catch (e) {
    swapError = `account swap: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (swap?.step.holding && drain.state !== "limited")
    /** @type {any} */ (facts).drain = {
      state: "draining",
      why: drain.state === "normal" ? swap.step.why : `${drain.why}; ${swap.step.why}`,
      allow: null,
    };
  return { acct, auto, drain, swap, swapError, limited: drain.state === "limited" };
}

/**
 * The home step (home.mjs, a project with `inbox` only): another machine's stops this one.
 * Its lines are the caller's to print.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {{ home: typeof homeModule, now: number, dryRun: boolean, env: NodeJS.ProcessEnv }} opts
 */
function homeStepOf(p, g, { home, now, dryRun, env }) {
  /** @type {string[]} */
  const homeLines = [];
  /** @type {string | null} */
  let homeBlocked = null;
  /** @type {string | null} */
  let homeInbox = null;
  /** Whether this machine holds the project's home (null: no home step ran). @type {boolean | null} */
  let holds = null;
  /** This machine's name, as the home step has it. */
  let homeMe = "unknown";
  /** Whether this repo is the machine's inbox keeper (the machine record's writer). */
  let keepsInbox = false;
  /** Whether the homes file, read, names another machine as the project's home (fleet-placement-2). */
  let away = false;
  /** Whether the home step read the home (away or unknown included): the message watcher may run. */
  let homeRead = false;
  if (home)
    try {
      const h = home.homeTick({
        main: p.main,
        state: g.state.home,
        now,
        dryRun,
        env,
        report: (text) => {
          const r = run(
            "node",
            [
              join(HERE, "ask.mjs"),
              "ask",
              "--topic",
              "dispatch",
              "--report",
              text,
              "--session",
              HOME_SESSION,
            ],
            { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
          );
          if (!r.ok) homeLines.push(`home: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
          return r.ok;
        },
      });
      if (h) {
        homeLines.push(...h.lines);
        homeBlocked = h.blocked;
        homeInbox = h.inboxWhy;
        holds = !h.away?.[h.name] && !(h.unknown ?? []).includes(h.name);
        homeMe = h.me ?? homeMe;
        keepsInbox = h.keepsInbox === true;
        away = Boolean(h.away?.[h.name]);
        homeRead = true;
        if (!dryRun) updateState(p.state, (s) => void (s.home = h.state));
      }
    } catch (e) {
      homeBlocked = `the home couldn't be read (${e instanceof Error ? e.message : String(e)})`;
      homeInbox = homeBlocked;
      homeLines.push(`home: ${homeBlocked}: nothing starts, plans, reopens or is kept alive here`);
      holds = false;
    }
  return { homeLines, homeBlocked, homeInbox, holds, homeMe, keepsInbox, away, homeRead };
}

/**
 * The message watcher (message-pickup.mjs), after the home step and paused or not: a
 * message is not work. Only the long-running loop passes a real one; a dry run prints.
 * Home mode where this machine holds the home, away mode where the home is elsewhere or
 * unknown. A live one whose project has no inbox any more (no home step) is stopped, and
 * one whose inbox store or mode changed since its start (its record beside the lock)
 * restarted. Its lines go to HOMELINES.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ home: typeof homeModule, holds: boolean | null, homeRead: boolean, watcher: Watcher | null,
 *   dryRun: boolean, env: NodeJS.ProcessEnv, homeLines: string[] }} opts
 */
function watcherStep(p, { home, holds, homeRead, watcher, dryRun, env, homeLines }) {
  const lockFile = join(p.loops, WATCH_LOCK);
  const live = lockHolder(lockFile);
  if (!((home && holds !== null) || (holds === null && live && (watcher || dryRun)))) return;
  /** The inbox store as the config is now (inboxKey); undefined: the config didn't load. */
  let inbox;
  const awayMode = holds === false;
  if (holds !== null)
    try {
      inbox = inboxKey(inboxStore(loadConfig({ env }).config), awayMode);
    } catch {
      inbox = undefined;
    }
  const on = holds !== null && env.RISA_MESSAGES_WATCH !== "off" && (holds === true || homeRead);
  const was = live !== null ? watchedInbox(p) : null;
  const changed = live !== null && inbox !== undefined && inbox !== was;
  const a = watcherAction({ holds: on, alive: live !== null, changed });
  const why =
    holds === null
      ? "the project has no inbox any more"
      : env.RISA_MESSAGES_WATCH === "off"
        ? "RISA_MESSAGES_WATCH is off"
        : "the home couldn't be read";
  /** Why a restart: the mode moved, or the store. */
  const moved =
    was !== null && inbox != null && inboxKey(JSON.parse(was), false) === inboxKey(JSON.parse(inbox), false)
      ? `it moves to ${awayMode ? "away" : "home"} mode`
      : "its inbox store changed";
  const mode = awayMode ? " in away mode" : "";
  /** Starts one and records its inbox store and mode; its pid. */
  const start = () => {
    const pid = watcher?.spawn(p.main, env, { away: awayMode });
    recordWatchedInbox(p, inbox ?? null);
    return pid;
  };
  try {
    if (a !== "none" && dryRun)
      homeLines.push(
        `messages: would ${a} the watcher${a === "stop" ? "" : mode}${live ? ` (pid ${live})` : ""}`,
      );
    else if (a === "start" && watcher) {
      const pid = start();
      homeLines.push(`messages: started the watcher${mode}${pid ? ` (pid ${pid})` : ""}`);
    } else if (a === "stop" && watcher && live) {
      watcher.kill(live);
      recordWatchedInbox(p, null);
      homeLines.push(`messages: stopped the watcher (pid ${live}): ${why}`);
    } else if (a === "restart" && watcher && live) {
      watcher.kill(live);
      recordWatchedInbox(p, null);
      // The new one takes the lock only once the old one's exit frees it: wait a little.
      for (const until = Date.now() + 2000; lockHolder(lockFile) && Date.now() < until;) pause(50);
      if (lockHolder(lockFile))
        homeLines.push(`messages: stopped the watcher (pid ${live}): ${moved}; the next tick starts one`);
      else {
        const pid = start();
        homeLines.push(`messages: restarted the watcher${mode} (pid ${live} -> ${pid ?? "?"}): ${moved}`);
      }
    }
  } catch (e) {
    homeLines.push(`messages: couldn't ${a} the watcher (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * The claims read (fleet-claims.mjs, RISA-1194): the store's last fetched copy, read wherever
 * the project has a store (the lane step's too); and away from the home, placement on, the
 * topics this machine holds a running claim for here (`lanes`).
 * @param {{ fleet: FleetDigest | null, home: typeof homeModule, holds: boolean | null, away: boolean,
 *   homeMe: string, env: NodeJS.ProcessEnv, homeLines: string[] }} opts
 */
function claimsOf({ fleet, home, holds, away, homeMe, env, homeLines }) {
  const placing = env.RISA_FLEET_PLACEMENT !== "off";
  /** @type {ReturnType<FleetDigest["targetOf"]>} */
  let claimsTarget = null;
  /** @type {import("./fleet-claims.mjs").Claims | null} */
  let claimsRead = null;
  if (placing && fleet?.claimsNow && home && holds !== null)
    try {
      claimsTarget = fleet.targetOf(loadConfig({ env }).config, env);
      claimsRead = claimsTarget ? fleet.claimsNow({ store: claimsTarget.store }) : null;
    } catch (e) {
      homeLines.push(`fleet: ${e instanceof Error ? e.message : String(e)}; no claim read`);
    }
  const target = claimsTarget;
  /** @type {string[]} */
  const lanes =
    placing && away && target && claimsRead
      ? claimsRead.claims
          .filter((c) => c.state === "running" && c.machine === homeMe && c.project === target.project)
          .map((c) => c.topic)
      : [];
  return { placing, claimsTarget, claimsRead, lanes };
}

/**
 * The resume after a limit (resumePrep): its claims, its lines (RESUMELINES, the caller's to
 * print) and each session it takes marked `resuming` in G's facts. A failure: whatever was
 * claimed before stays the resume's.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {Pick<ReturnType<typeof limitsOf>, "drain" | "swap" | "limited">} lim
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv } & Pick<ReturnType<typeof claimsOf>,
 *   "placing" | "claimsTarget" | "claimsRead" | "lanes"> & { away: boolean }} opts
 */
function resumeOf(
  p,
  g,
  { drain, swap, limited },
  { dryRun, env, placing, away, claimsTarget, claimsRead, lanes },
) {
  /** @type {ReturnType<typeof resumePrep>} */
  let resume;
  /** @type {string[]} */
  const resumeLines = [];
  const resumeOut = (/** @type {string} */ l) => void resumeLines.push(l);
  try {
    // The swap's hold reaches the resume too: nothing reopens while old-account sessions hand off (RISA-1146).
    resume = resumePrep(p, g, swap?.step.holding && !limited ? { ...drain, ...g.facts.drain } : drain, {
      dryRun,
      env,
      out: resumeOut,
      lanes: placing && away && claimsTarget && claimsRead ? lanes : undefined,
    });
  } catch (e) {
    resumeOut(`resume: ${e instanceof Error ? e.message : String(e)}`);
    resume = {
      decision: { claim: [], clear: [], report: null, drop: [], acts: [], waits: [], reports: [] },
      resuming: new Set(Object.keys(readState(p.state).resume?.claimed ?? {})),
    };
  }
  for (const s of g.facts.sessions) if (resume?.resuming.has(s.name)) s.resuming = true;
  return { resume, resumeLines };
}

/**
 * The resume's acts: ending a live stalled session, or this tick's one resume. Another
 * machine's home: only a claimed lane's resume (laneCare), its open alone. Whether it acted.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {ReturnType<typeof resumePrep> | undefined} resume
 * @param {{ homeBlocked: string | null, laneCare: boolean, choice: import("./dispatch-pick.mjs").Pick,
 *   now: number, out: (l: string) => void, env: NodeJS.ProcessEnv }} opts
 */
function resumeActStep(p, g, resume, { homeBlocked, laneCare, choice, now, out, env }) {
  const resumeHere = !resume
    ? null
    : !homeBlocked
      ? resume.decision
      : laneCare && choice.action === "resume"
        ? {
            ...resume.decision,
            acts: resume.decision.acts.filter((a) => a.type === "open" && a.session === choice.session),
          }
        : null;
  if (!resumeHere?.acts.length) return false;
  try {
    return resumeActs(p, resumeHere, { now, out, env, headless: headlessNames(g) });
  } catch (e) {
    out(`resume: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * The lanes' accounts (account.mjs laneAccountStep: a lane whose own account runs dry moves)
 * and the lane step (fleet-claims.mjs laneStep), home or not: this machine's lanes' claims.
 * Each failure is one line.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ fleet: FleetDigest | null, env: NodeJS.ProcessEnv, now: number, acct: AccountsNow, dryRun: boolean,
 *   out: (l: string) => void, placing: boolean, claimsTarget: ReturnType<FleetDigest["targetOf"]>,
 *   claimsRead: import("./fleet-claims.mjs").Claims | null, homeMe: string, holds: boolean | null,
 *   rows: any[], worktrees: any[], claimed: string | null, account: (topic: string) => string | null }} opts
 */
function laneSteps(p, opts) {
  const { fleet, env, now, acct, dryRun, out, placing, claimsTarget, claimsRead } = opts;
  try {
    for (const l of laneAccountsTick(p, { fleet, env, now, acct, dryRun })) out(l);
  } catch (e) {
    out(`lane account: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (placing && claimsTarget && claimsRead)
    try {
      const said = laneTick(p, {
        fleet,
        target: claimsTarget,
        claims: claimsRead,
        machine: opts.homeMe,
        home: opts.holds === true,
        rows: opts.rows,
        claimed: opts.claimed,
        env,
        now,
        dryRun,
        worktrees: opts.worktrees,
        account: opts.account,
      });
      for (const l of said) out(l);
    } catch (e) {
      out(`fleet: the lane step: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/**
 * The pickup: lines pushed to origin/dev reach the main checkout. Beside the pick, never in
 * its way: a failure is one line.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {{ dryRun: boolean, out: (l: string) => void, env: NodeJS.ProcessEnv }} opts
 */
function pickupStep(p, g, { dryRun, out, env }) {
  const now = g.facts.now;
  const everyMs = pickupEvery(env.RISA_PICKUP_EVERY);
  if (!pickupDue(g.state, now, { paused: g.facts.paused, everyMs })) return;
  if (dryRun) return void out(`pickup: would run ${toolCmd.prd} dev-sync`);
  updateState(p.state, (s) => void (s.lastPickup = now));
  const r = run("bash", [join(HERE, "prd.sh"), "dev-sync", "the dispatcher's pickup"], {
    cwd: p.main,
    timeout: PICKUP_TIMEOUT_MS,
  });
  const last = (r.err || r.out).split("\n").pop() || "";
  if (!r.ok) out(`pickup: failed (exit ${r.code ?? "timeout"}): ${last}`);
  else if (!/already has/.test(last)) out(`pickup: ${last}`);
}

/**
 * The drain's actions (drainStep), then the job tick (job-tick.mjs: a job's re-arm or
 * report); a failure is one line each. Whether the drain acted.
 * @param {ReturnType<typeof pathsOf>} p @param {ReturnType<typeof gather>} g
 * @param {ReturnType<typeof limitsOf>} lim
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, out: (l: string) => void }} opts
 */
function drainJobsStep(p, g, { drain, swap, swapError, auto, acct }, { dryRun, env, out }) {
  let watched = false;
  try {
    if (swapError) out(swapError);
    watched = drainStep(p, g, drain, { dryRun, env, out, account: acct.account, swap, auto });
  } catch (e) {
    out(`usage: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    jobStep(p, /** @type {any} */ (g.facts).drain.state, { dryRun, env, out });
  } catch (e) {
    out(`jobs: ${e instanceof Error ? e.message : String(e)}`);
  }
  return watched;
}

/**
 * The outage tick (fleet-state-3-2): a marked checkout whose gather failed on a down or old
 * hub. It gathers again without what lives on the hub: the asks when they are marked
 * (READ.asks false), the backlog when it is moved (READ.backlog false, fleet-backlog: no
 * rows, the standing memory left as it is); a failure there ends it as any gather failure
 * does. It runs only the steps that tend running work and read no ask: the heartbeat, the
 * usage limits, the home step and the message watcher, the claims read, the resume after a
 * limit, the lanes' accounts and claims, the pickup, the drain's actions and the job tick.
 * Nothing starts, plans, reopens or asks. Its action is `resume` or `none`.
 * @param {ReturnType<typeof pathsOf>} p
 * @param {{ dryRun: boolean, env: NodeJS.ProcessEnv, home: typeof homeModule, fleet: FleetDigest | null,
 *   watcher: Watcher | null, lines: string[], out: (l: string) => void, ended: () => any,
 *   say: (l: string) => void, mail: any, read: { asks: boolean, backlog: boolean } }} opts
 */
function outageTick(p, { dryRun, env, home, fleet, watcher, lines, out, ended, say, mail, read }) {
  let g;
  try {
    g = gather(p, env, read);
  } catch (e) {
    out(`nothing: couldn't gather the facts (${e instanceof Error ? e.message : String(e)})`);
    return ended();
  }
  const { facts } = g;
  const now = facts.now;
  // The heartbeat (`status`'s last tick).
  if (!dryRun) updateState(p.state, (s) => void (s.lastTickAt = now));
  const lim = limitsOf(p, g, env, out);
  const hs = homeStepOf(p, g, { home, now, dryRun, env });
  const { homeLines, homeBlocked, holds, homeMe, away } = hs;
  watcherStep(p, { home, holds, homeRead: hs.homeRead, watcher, dryRun, env, homeLines });
  const claims = claimsOf({ fleet, home, holds, away, homeMe, env, homeLines });
  const { resume, resumeLines } = resumeOf(p, g, lim, { dryRun, env, away, ...claims });
  // The resume's open, the tick's one action; another machine's home passes only a claimed lane's.
  const open = resume?.decision.acts.find((a) => a.type === "open");
  const laneCare =
    open?.type === "open" &&
    Boolean(homeBlocked) &&
    claims.lanes.some((t) => open.session === `prd-${t}` || open.session === `plan-${t}`);
  /** @type {import("./dispatch-pick.mjs").Pick} */
  const choice =
    open?.type === "open" && (!homeBlocked || laneCare)
      ? { action: "resume", session: open.session, worktree: open.worktree, why: open.why, reasons: [] }
      : { action: "none", why: "the hub is out", reasons: [] };
  if (choice.action === "resume") lines.push(...formatPick(choice));
  lines.push(...resumeLines, ...homeLines);
  // With no backlog read the rows are none: the resume and the lanes take their topics from
  // the worktrees and session records, and no claim is dropped as done.
  laneSteps(p, {
    fleet,
    env,
    now,
    acct: lim.acct,
    dryRun,
    out,
    ...claims,
    homeMe,
    holds,
    rows: facts.rows,
    worktrees: facts.worktrees,
    claimed: null,
    account: () => accountNameOf(lim.acct.account, env),
  });
  pickupStep(p, g, { dryRun, out, env });
  let acted = drainJobsStep(p, g, lim, { dryRun, env, out });
  if (dryRun) {
    out("(dry run: nothing written, nothing opened)");
    for (const l of lines) say(l);
    return { lines, action: choice.action, acted: false, mail, laneCare: false };
  }
  if (resumeActStep(p, g, resume, { homeBlocked, laneCare, choice, now, out, env })) acted = true;
  for (const l of lines) say(l);
  return { lines, action: choice.action, acted: choice.action !== "none" || acted, mail, laneCare };
}

// ---- one tick --------------------------------------------------------------------

/** A number knob from the environment: unset, not a number or negative, the default. */
const knob = (/** @type {string | undefined} */ v, /** @type {number} */ dflt) => {
  const n = Number(v);
  return v && n >= 0 ? n : dflt;
};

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
  onEnd = markEnd;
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
    onEnd?.(`error: ${firstLine(e)}`);
    process.exit(1);
  });
}
