// Sessions' door (RISA-5020): the only module of loops/sessions/ another context imports (seal.json,
// which also lists what it may export); what sessions is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and without
// config-or-exit.ts, which would stop whoever loads it on a broken config. Every command, the message
// pickup and the dispatcher load it, so what few callers need loads on a call: the requests, which
// alone reach the hub, whether a hand-over closes, a headless start, agent jobs, the prompts, the activity.
// A module loaded on a call is a second copy under vitest, blind to one a test stubs. The hooks
// load modules, never this door, but for a headless slice's (slice-context.ts, build's by the map).
import { createRequire } from "node:module";
export {
  defaultDir,
  dropRecord,
  isHeadless,
  liveDirRefusal,
  parseFields,
  readRecord,
  readRecordStrict,
  readRecords,
  recordChangedAt,
  sessionIdOf,
  sessionsDirOf,
  writeRecord,
} from "./record.ts";
export type { SessionRecord } from "./record.ts";
export { ROTATING_GRACE_MS, liveState, passProbe, recordLive, rotatingNow, wrappedAs } from "./liveness.ts";
export type { LiveState } from "./liveness.ts";
export { pendingPid, readPending, startHolder, startingNames } from "./start-claim.ts";
export { sessionFacts } from "./session-facts.ts";
export type { Seat, SessionFacts } from "./session-facts.ts";
export {
  COORDINATOR,
  HOLDERS,
  backlogLiveIn,
  coordinatorLiveIn,
  tenderLiveIn,
  whoIsLive,
} from "./coordinator-live.ts";
export { processCwds } from "./session-processes.ts";
export { callerSession } from "./caller-session.ts";
export { SESSION_STATE, factsPaths, sessionsDirFor } from "./facts-paths.ts";
export { CAPTAIN_SESSION, machineFlavor, nextCaptain } from "./captain.ts";
export { fromOrchestrator, sessionLabel, userFacing } from "./session-names.ts";
export {
  AGENT_CLI_VAR,
  CONTEXT_LINK,
  DEFAULT_HOOK,
  ONE_SHOT_TURN_LINE,
  agentFor,
  headlessHere,
} from "./agent-cli.ts";
export { heartbeatDirOf, readHeartbeats, recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
export { NO_HAND_OVER, handOver, ownCall } from "./hand-over.ts";
export { inboxDirOf, inboxUntrusted } from "./inbox-place.ts";
export { runningLanes } from "./running-lanes.ts";
export { releaseAsk, releaseCommand, releaseScript, scriptLoops } from "./release-script.ts";
export { sweepMain } from "./tabs.ts";
export { byHere } from "./written-by.ts";
export { keepsOneWait, oneWaiter, waitCommand } from "./wait-words.ts";
export { PromptRefusal, STANDING_KINDS } from "./prompt-kinds.ts";
export { DEFAULT_MAX_BACKLOG_SESSIONS, isRequestError } from "./request-error.ts";
export {
  LOOP_HARD,
  LOOP_SOFT,
  contextDirOf,
  kilo,
  limitsFor,
  liveSizes,
  recordLimits,
  sessionSize,
  sizeNote,
  sizeRecord,
} from "./context-size.ts";
export { hookDecision } from "./context-reminder.ts";
export { inboxEvent, recordInbox } from "./inbox-socket.ts";
export { reportGoneCompanion } from "./companion-gone.ts";
export type { Daemon, Post } from "./inbox-targets.ts";
export type { LaunchFound } from "./launch-find.ts";
export type { Env, Gathering } from "./prompt-facts.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const activityModule = (): typeof import("./activity.ts") => require("./activity.ts");
export const activityRows = onCall(activityModule, "activityRows");

const agentJobModule = (): typeof import("./agent-job.ts") => require("./agent-job.ts");
export const startAgent = onCall(agentJobModule, "startAgent");

const closeChoiceModule = (): typeof import("./close-choice.ts") => require("./close-choice.ts");
export const belowWave = onCall(closeChoiceModule, "belowWave");
export const claimedItems = onCall(closeChoiceModule, "claimedItems");
export const clearsHot = onCall(closeChoiceModule, "clearsHot");
export const standingClose = onCall(closeChoiceModule, "standingClose");

const headlessModule = (): typeof import("./headless.ts") => require("./headless.ts");
export const restartLine = onCall(headlessModule, "restartLine");

const inboxTargetsModule = (): typeof import("./inbox-targets.ts") => require("./inbox-targets.ts");
export const inboxTargets = onCall(inboxTargetsModule, "inboxTargets");

const launchFactsModule = (): typeof import("./launch-facts.ts") => require("./launch-facts.ts");
export const projectRoles = onCall(launchFactsModule, "projectRoles");

const launchFindModule = (): typeof import("./launch-find.ts") => require("./launch-find.ts");
export const findLaunched = onCall(launchFindModule, "findLaunched");

const presenceFactsModule = (): typeof import("./presence-facts.ts") => require("./presence-facts.ts");
export const presenceFacts = onCall(presenceFactsModule, "presenceFacts");

const promptFactsModule = (): typeof import("./prompt-facts.ts") => require("./prompt-facts.ts");
export const commonFacts = onCall(promptFactsModule, "commonFacts");
export const gathering = onCall(promptFactsModule, "gathering");
export const runScript = onCall(promptFactsModule, "runScript");
export const waitsFor = onCall(promptFactsModule, "waitsFor");
export const whyOf = onCall(promptFactsModule, "whyOf");

const releaseCycleModule = (): typeof import("./release-cycle.ts") => require("./release-cycle.ts");
export const cycleAfterRelink = onCall(releaseCycleModule, "cycleAfterRelink");
export const cycleSessions = onCall(releaseCycleModule, "cycleSessions");
export const cycleTarget = onCall(releaseCycleModule, "cycleTarget");
export const cycledEntry = onCall(releaseCycleModule, "cycledEntry");

const rotateFactsModule = (): typeof import("./rotate-facts.ts") => require("./rotate-facts.ts");
export const briefProblem = onCall(rotateFactsModule, "briefProblem");

const sessionRequestsModule = (): typeof import("./session-requests.ts") => require("./session-requests.ts");
export const applyWatch = onCall(sessionRequestsModule, "applyWatch");
export const coordinatorText = onCall(sessionRequestsModule, "coordinatorText");
export const createRequest = onCall(sessionRequestsModule, "createRequest");
export const fromCoordinator = onCall(sessionRequestsModule, "fromCoordinator");
export const markRequest = onCall(sessionRequestsModule, "markRequest");
export const pendingPart = onCall(sessionRequestsModule, "pendingPart");
export const readRequests = onCall(sessionRequestsModule, "readRequests");
export const requestDecision = onCall(sessionRequestsModule, "requestDecision");
export const requestLine = onCall(sessionRequestsModule, "requestLine");
export const requestNotice = onCall(sessionRequestsModule, "requestNotice");
export const sessionNameOf = onCall(sessionRequestsModule, "sessionNameOf");
export const settleRequest = onCall(sessionRequestsModule, "settleRequest");
export const stampRequest = onCall(sessionRequestsModule, "stampRequest");
export const watchDecision = onCall(sessionRequestsModule, "watchDecision");

const sideSessionModule = (): typeof import("./side-session.ts") => require("./side-session.ts");
export const sideRuns = onCall(sideSessionModule, "sideRuns");

const standingPromptModule = (): typeof import("./standing-prompt.ts") => require("./standing-prompt.ts");
export const standingPrompt = onCall(standingPromptModule, "standingPrompt");

const stateScanModule = (): typeof import("./state-scan.ts") => require("./state-scan.ts");
export const scanSessions = onCall(stateScanModule, "scanSessions");

const waitedSessionModule = (): typeof import("./waited-session.ts") => require("./waited-session.ts");
export const waitedSessionLive = onCall(waitedSessionModule, "waitedSessionLive");
