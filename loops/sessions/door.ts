// Sessions' door (RISA-5020): the only module of loops/sessions/ another context imports (seal.json,
// which also lists what it may export); what sessions is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and without
// config-or-exit.ts, which would stop whoever loads it on a broken config. Every command, the message
// pickup and the dispatcher load it, so what few callers need loads on a call: the requests, which
// alone reach the hub, a session's end, a headless start, agent jobs, the prompts, the activity.
// A module loaded on a call is a second copy under vitest, blind to one a test stubs. The hooks
// load modules, never this door, but for a slice's (slice-context.ts and build's handoff-hook.ts).
import { createRequire } from "node:module";
export {
  defaultDir,
  dropRecord,
  dropRecordIf,
  isHeadless,
  liveDirRefusal,
  parseFields,
  readRecord,
  processIdOf,
  readRecordStrict,
  readRecords,
  recordChangedAt,
  recordNames,
  sessionIdOf,
  startedSince,
  sessionsDirOf,
  writeRecord,
} from "./record.ts";
export type { SessionRecord } from "./record.ts";
export type { RequestOutcome } from "./request-text.ts";
export { keepOpening, openingIn } from "./hotfix-opening.ts";
export {
  ROTATING_GRACE_MS,
  WATCH_LATE_MS,
  liveState,
  passProbe,
  recordLive,
  rotatingNow,
  wrappedAs,
} from "./liveness.ts";
export type { LiveState } from "./liveness.ts";
export { pendingPid, readPending, readPendings, startHolder, startingNames } from "./start-claim.ts";
export { holdFolder, launchRuns, lookIn, mayBeStarting, openedMs, recordEnds } from "./removal-hold.ts";
export type { Judged, Look } from "./removal-hold.ts";
export { LEAD_ROLE, areaOf, isLead } from "./lead-name.ts";
export { sessionFacts } from "./session-facts.ts";
export type { Seat, SessionFacts } from "./session-facts.ts";
export {
  COORDINATOR,
  HOLDERS,
  backlogLiveIn,
  coordinatorLiveIn,
  holdersWatch,
  roleUp,
  rolesElsewhere,
  sittingElsewhere,
  tenderLiveIn,
  whoIsLive,
} from "./coordinator-live.ts";
export type { HoldersWatch } from "./coordinator-live.ts";
export { processCwds } from "./session-processes.ts";
export { callerSession } from "./caller-session.ts";
export { callerIdentity, callingSession } from "./caller-identity.ts";
export type { Calling } from "./caller-identity.ts";
export {
  awayNow,
  bringsTheirWords,
  cardAnswer,
  consoleFlip,
  denyCall,
  denyDialog,
  mayFlip,
  nextAway,
  refreshAway,
  setAway,
} from "./away.ts";
export type { AwayMode, AwayRead, ProjectSession } from "./away.ts";
export { SESSION_STATE, factsPaths, sessionsDirFor } from "./facts-paths.ts";
export { CAPTAIN_SESSION, machineFlavor, nextCaptain, userFacing } from "./captain.ts";
export { fromOrchestrator, sessionLabel } from "./session-names.ts";
export { AGENT_CLI_VAR, CONTEXT_LINK, DEFAULT_HOOK, ONE_SHOT_TURN_LINE, headlessHere } from "./agent-cli.ts";
export { inboxModel, keptModel } from "./kept-model.ts";
export { modelProblems, programFor, startRefusal } from "./program-choice.ts";
export type { ProgramChoice } from "./program-choice.ts";
export { goesOn, savedFacts, startsAfresh } from "./saved-conversation.ts";
export { programMoved, startChoice } from "./start-choice.ts";
export type { RowAsk, RowFacts, StartAsk, StartChoice } from "./start-choice.ts";
export { heartbeatDirOf, readHeartbeats, recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
export { NO_HAND_OVER, handOver, ownCall } from "./hand-over.ts";
export { hookSession } from "./hook-session.ts";
export { removeEndedInboxes } from "./ended-jobs.ts";
export type { LaunchedJob } from "./ended-jobs.ts";
export { downIdle, idleBack, idleDownTopics, idleEndOf, namesNothing } from "./idle-end.ts";
export type { IdleEnd } from "./idle-end.ts";
export { inboxDirOf, inboxUntrusted } from "./inbox-place.ts";
export { launchOut, launchUnanswered, runningLanes } from "./running-lanes.ts";
export { modelByWords, releaseAsk, releaseCommand, releaseScript, scriptLoops } from "./release-script.ts";
export { sweepMain } from "./tabs.ts";
export { byHere } from "./written-by.ts";
export { keepsOneWait, oneWaiter, waitCommand } from "./wait-words.ts";
export { foregroundWait, recordAnswered, recordSeen } from "./heard.ts";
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
export { sliceIdle } from "./slice-idle.ts";
export type { Daemon, Post } from "./inbox-targets.ts";
export type { ByeGiven } from "./bye.ts";
export type { OpenFacts } from "./open-choice.ts";
export type { IntoGiven } from "./rotate-facts.ts";
export type { AccountBeside, HeadlessLaunch, HeadlessStart } from "./start-headless.ts";
export type { LaunchFound } from "./launch-find.ts";
export type { Env, Gathering } from "./prompt-facts.ts";
export type { StandingGiven } from "./standing-prompt.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const activityModule = (): typeof import("./activity.ts") => require("./activity.ts");
export const activityRows = onCall(activityModule, "activityRows");

const agentJobModule = (): typeof import("./agent-job.ts") => require("./agent-job.ts");
export const startAgent = onCall(agentJobModule, "startAgent");

const byeModule = (): typeof import("./bye.ts") => require("./bye.ts");
export const byeCommand = onCall(byeModule, "byeCommand");

const chatFactsModule = (): typeof import("./chat-facts.ts") => require("./chat-facts.ts");
export const chatFacts = onCall(chatFactsModule, "chatFacts");

const chatCloseModule = (): typeof import("./chat-close.ts") => require("./chat-close.ts");
export const closeDue = onCall(chatCloseModule, "closeDue");
export const endWaits = onCall(chatCloseModule, "endWaits");
export const endsWaiting = onCall(chatCloseModule, "endsWaiting");

export type { EndGiven, EndRest, EndingSession } from "./session-end.ts";
const endModule = (): typeof import("./session-end.ts") => require("./session-end.ts");
export const endCommand = onCall(endModule, "endCommand");

const headlessModule = (): typeof import("./headless.ts") => require("./headless.ts");
export const restartLine = onCall(headlessModule, "restartLine");

const startHeadlessModule = (): typeof import("./start-headless.ts") => require("./start-headless.ts");
export const startHeadless = onCall(startHeadlessModule, "startHeadless");
export const stopHeadless = onCall(startHeadlessModule, "stopHeadless");

const inboxTargetsModule = (): typeof import("./inbox-targets.ts") => require("./inbox-targets.ts");
export const inboxTargets = onCall(inboxTargetsModule, "inboxTargets");

const launchFactsModule = (): typeof import("./launch-facts.ts") => require("./launch-facts.ts");
export const contextLink = onCall(launchFactsModule, "contextLink");
export const projectRoles = onCall(launchFactsModule, "projectRoles");

const launchFindModule = (): typeof import("./launch-find.ts") => require("./launch-find.ts");
export const findLaunched = onCall(launchFindModule, "findLaunched");

const openChoiceModule = (): typeof import("./open-choice.ts") => require("./open-choice.ts");
export const chooseFor = onCall(openChoiceModule, "chooseFor");
export const chooseMainFor = onCall(openChoiceModule, "chooseMainFor");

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
export const cycledEntry = onCall(releaseCycleModule, "cycledEntry");

const rotateFactsModule = (): typeof import("./rotate-facts.ts") => require("./rotate-facts.ts");
export const briefProblem = onCall(rotateFactsModule, "briefProblem");
export const rotateInto = onCall(rotateFactsModule, "rotateInto");

const requestStoreModule = (): typeof import("./request-store.ts") => require("./request-store.ts");
export const createRequest = onCall(requestStoreModule, "createRequest");
export const markRequest = onCall(requestStoreModule, "markRequest");
export const readAllRequests = onCall(requestStoreModule, "readAllRequests");
export const readRequests = onCall(requestStoreModule, "readRequests");
export const remoteNameOf = onCall(requestStoreModule, "remoteNameOf");
export const sessionNameOf = onCall(requestStoreModule, "sessionNameOf");
export const stampRequest = onCall(requestStoreModule, "stampRequest");
export const takeOver = onCall(requestStoreModule, "takeOver");
export const takeUntold = onCall(requestStoreModule, "takeUntold");

const requestDecisionModule = (): typeof import("./request-decision.ts") => require("./request-decision.ts");
export const applyWatch = onCall(requestDecisionModule, "applyWatch");
export const requestDecision = onCall(requestDecisionModule, "requestDecision");
export const settleRequest = onCall(requestDecisionModule, "settleRequest");
export const watchDecision = onCall(requestDecisionModule, "watchDecision");
export const isAsked = onCall(requestDecisionModule, "isAsked");

// The open leads of areas, which are on the hub.
const areaLeadsModule = (): typeof import("./area-leads.ts") => require("./area-leads.ts");
export const closeLead = onCall(areaLeadsModule, "closeLead");
export const leadOf = onCall(areaLeadsModule, "leadOf");
export const leadsProject = onCall(areaLeadsModule, "leadsProject");
export const openLeads = onCall(areaLeadsModule, "openLeads");
export const putLead = onCall(areaLeadsModule, "putLead");
export type { AreaLead } from "./area-leads.ts";
const leadCloseModule = (): typeof import("./lead-close.ts") => require("./lead-close.ts");
export const signedOff = onCall(leadCloseModule, "signedOff");
export const comesBack = onCall(leadCloseModule, "comesBack");

const requestTextModule = (): typeof import("./request-text.ts") => require("./request-text.ts");
export const askerText = onCall(requestTextModule, "askerText");
export const askerOf = onCall(requestTextModule, "askerOf");
export const pendingPart = onCall(requestTextModule, "pendingPart");
export const requestLine = onCall(requestTextModule, "requestLine");
export const requestNotice = onCall(requestTextModule, "requestNotice");

const sessionCommandModule = (): typeof import("./session-command.ts") => require("./session-command.ts");
export const sessionCommand = onCall(sessionCommandModule, "sessionCommand");

const sideSessionModule = (): typeof import("./side-session.ts") => require("./side-session.ts");
export const sideRuns = onCall(sideSessionModule, "sideRuns");

const standingPromptModule = (): typeof import("./standing-prompt.ts") => require("./standing-prompt.ts");
export const standingPrompt = onCall(standingPromptModule, "standingPrompt");

const stateScanModule = (): typeof import("./state-scan.ts") => require("./state-scan.ts");
export const scanSessions = onCall(stateScanModule, "scanSessions");

const waitedSessionModule = (): typeof import("./waited-session.ts") => require("./waited-session.ts");
export const waitedSessionLive = onCall(waitedSessionModule, "waitedSessionLive");
