// Scheduling's door (RISA-5063): the only module of scheduling another context imports (seal.json, which
// also lists what it may export and the few taken by path); what scheduling is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken: never checkpoint-due.ts, which ends the process on one. The dispatcher and
// `risa account` load it, so only what is light and pure loads with it; the rest loads on a call.
// A module loaded on a call is a second copy under vitest, blind to one a test stubs.
import { createRequire } from "node:module";
export {
  autoSwapDecision,
  swapDue,
  autoSwapState,
  sliceAccount,
  swapPercent,
  swapTarget,
  swapText,
  usableTarget,
} from "./account-choice.ts";
export type { AccountDrain, AccountReading } from "./account-choice.ts";
export { ACCOUNT_MODES, modeInForce, modeText } from "./account-mode.ts";
export type { AccountModeName, MachineMode, ModeInForce } from "./account-mode.ts";
export {
  BUDGET_FILE,
  DEFAULT_CAPS,
  DIGEST_STALE_MS,
  MAX_ROW_LANES,
  URGENT_TOPIC,
  MAYBE_ELSEWHERE,
  worktreeKind,
} from "./caps.ts";
export type { Budgets } from "./budgets.ts";
export { CLAIMS_FILE, claimName, stale } from "./claim-rules.ts";
export type { Claims } from "./claim-rules.ts";
export type { LimitAction, SwapState, SwapStep } from "./drain-rules.ts";
export {
  END_WAIT_MS,
  LIMITED_ERROR,
  SWAP_ERROR,
  SWAP_REOPEN_MS,
  accountDrain,
  allowableTopic,
  drainHolds,
  ownProgram,
  probeAllowed,
} from "./drain-state.ts";
export type { Drain } from "./drain-state.ts";
export type { QueueRow } from "./offers.ts";
export type { Offering, OtherWith, StartHere } from "./start-here.ts";
export type { HubOpts as PauseHubOpts, PauseHere, PauseState } from "./pause.ts";
export type { PausedDispatcher } from "./pause-command.ts";
export {
  LEDGER_FILE,
  FleetError as RecordError,
  addPref,
  checkTarget,
  dropPref,
  markPastRounds,
  parseLedger,
  renderLedger,
} from "./ledger.ts";
export type { Ledger } from "./ledger.ts";
export { READ_MOST_MS, loadBrake } from "./load-brake.ts";
export type { CpuMark, MachineReads } from "./load-brake.ts";
export { pauseText } from "./pause-words.ts";
export { MAX_REOPENS, REOPEN_OPTIONS, SHARE_WHY } from "./pick-facts.ts";
export type {
  LandedUnread,
  Pick,
  PickFacts,
  PickRow,
  PickSession,
  Reason,
  SelfEnd,
  StandingRun,
} from "./pick-facts.ts";
export type { SwapEnded, SwapVerdict } from "./swap-rules.ts";
export type { UrgentItem } from "./urgent-hotfix.ts";
export {
  GO_BY,
  MAX_WAVE_MIN,
  goText,
  readGoes,
  spendGo,
  storeWaveMin,
  waveFiles,
  waveMinOf,
  writeGo,
} from "./wave-min.ts";
export type { WaveGo } from "./wave-min.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const urgentHotfixModule = (): typeof import("./urgent-hotfix.ts") => require("./urgent-hotfix.ts");
export const claimedBy = onCall(urgentHotfixModule, "claimedBy");
export const claimsIn = onCall(urgentHotfixModule, "claimsIn");
export const hotfixLanes = onCall(urgentHotfixModule, "hotfixLanes");
export const strandedClaims = onCall(urgentHotfixModule, "strandedClaims");
export const urgentWaiting = onCall(urgentHotfixModule, "urgentWaiting");

const laneAccountsModule = (): typeof import("./lane-accounts.ts") => require("./lane-accounts.ts");
export const clearLaneAccounts = onCall(laneAccountsModule, "clearLaneAccounts");

const lanesModule = (): typeof import("./lanes.ts") => require("./lanes.ts");
export const accountNameOf = onCall(lanesModule, "accountNameOf");
export const laneAccounts = onCall(lanesModule, "laneAccounts");
export const startAccountOf = onCall(lanesModule, "startAccountOf");
export const fleetLanesOf = onCall(lanesModule, "fleetLanesOf");

const swapRulesModule = (): typeof import("./swap-rules.ts") => require("./swap-rules.ts");
export const swapVerdict = onCall(swapRulesModule, "swapVerdict");

const pauseModule = (): typeof import("./pause.ts") => require("./pause.ts");
export const holdLifts = onCall(pauseModule, "holdLifts");
export const liftPause = onCall(pauseModule, "liftPause");
export const pauseProject = onCall(pauseModule, "pauseProject");
export const syncPause = onCall(pauseModule, "syncPause");
export const untilId = onCall(pauseModule, "untilId");

const pauseCommandModule = (): typeof import("./pause-command.ts") => require("./pause-command.ts");
export const pauseCommand = onCall(pauseCommandModule, "pauseCommand");

const rankChecksModule = (): typeof import("./rank-checks.ts") => require("./rank-checks.ts");
export const checkCites = onCall(rankChecksModule, "checkCites");
export const checkLanes = onCall(rankChecksModule, "checkLanes");
export const closedIn = onCall(rankChecksModule, "closedIn");
export const decidedForYou = onCall(rankChecksModule, "decidedForYou");

const rankOverlayModule = (): typeof import("./rank-overlay.ts") => require("./rank-overlay.ts");
export const applyRanks = onCall(rankOverlayModule, "applyRanks");
export const ranksNow = onCall(rankOverlayModule, "ranksNow");

const claimsModule = (): typeof import("./claims.ts") => require("./claims.ts");
export const claimsNow = onCall(claimsModule, "claimsNow");
export const claimsUnread = onCall(claimsModule, "claimsUnread");
export const claimIn = onCall(claimsModule, "claimIn");
export const renewIn = onCall(claimsModule, "renewIn");
export const landIn = onCall(claimsModule, "landIn");
export const dropIn = onCall(claimsModule, "dropIn");

const claimStepsModule = (): typeof import("./claim-steps.ts") => require("./claim-steps.ts");
export const applyClaims = onCall(claimStepsModule, "applyClaims");
export const claimStep = onCall(claimStepsModule, "claimStep");
export const claimsFirst = onCall(claimStepsModule, "claimsFirst");
export const laneStep = onCall(claimStepsModule, "laneStep");
export const stillStarting = onCall(claimStepsModule, "stillStarting");
export const runningHere = onCall(claimStepsModule, "runningHere");

const claimReleaseModule = (): typeof import("./claim-release.ts") => require("./claim-release.ts");
export const releaseClaim = onCall(claimReleaseModule, "releaseClaim");

const claimsViewModule = (): typeof import("./claims-view.ts") => require("./claims-view.ts");
export const claimsListed = onCall(claimsViewModule, "claimsListed");
export const formatClaims = onCall(claimsViewModule, "formatClaims");
export const cacheNote = onCall(claimsViewModule, "cacheNote");

const budgetsModule = (): typeof import("./budgets.ts") => require("./budgets.ts");
export const parseBudgets = onCall(budgetsModule, "parseBudgets");
export const accountsOf = onCall(budgetsModule, "accountsOf");
export const sharesOf = onCall(budgetsModule, "sharesOf");
export const budgetHead = onCall(budgetsModule, "budgetHead");
export const sharesText = onCall(budgetsModule, "sharesText");
export const modelBudgets = onCall(budgetsModule, "modelBudgets");
export const setBudgetIn = onCall(budgetsModule, "setBudgetIn");
export const dropBudgetIn = onCall(budgetsModule, "dropBudgetIn");
export const applyBudget = onCall(budgetsModule, "applyBudget");
export const budgetsNow = onCall(budgetsModule, "budgetsNow");
export const overBudget = onCall(budgetsModule, "overBudget");

const startHereModule = (): typeof import("./start-here.ts") => require("./start-here.ts");
export const mayStartHere = onCall(startHereModule, "mayStartHere");
export const needsOf = onCall(startHereModule, "needsOf");
export const offering = onCall(startHereModule, "offering");
export const offeredBy = onCall(startHereModule, "offeredBy");

const offersModule = (): typeof import("./offers.ts") => require("./offers.ts");
export const queueNow = onCall(offersModule, "queueNow");
export const formatQueue = onCall(offersModule, "formatQueue");

const slotReadingModule = (): typeof import("./slot-reading.ts") => require("./slot-reading.ts");
export const isIdle = onCall(slotReadingModule, "isIdle");
export const worksIn = onCall(slotReadingModule, "worksIn");

const slotFactsModule = (): typeof import("./slot-facts.ts") => require("./slot-facts.ts");
export const isMergedSlice = onCall(slotFactsModule, "isMergedSlice");

const slotClaimsModule = (): typeof import("./slice-claims.ts") => require("./slice-claims.ts");
export const sliceQueue = onCall(slotClaimsModule, "sliceQueue");

const slotCommandModule = (): typeof import("./slice-budget.ts") => require("./slice-budget.ts");
export const budgetCommand = onCall(slotCommandModule, "budgetCommand");

const drainRulesModule = (): typeof import("./drain-rules.ts") => require("./drain-rules.ts");
export const drainDecision = onCall(drainRulesModule, "drainDecision");
export const landingUnder = onCall(drainRulesModule, "landingUnder");
export const limitActions = onCall(drainRulesModule, "limitActions");
export const sessionAccount = onCall(drainRulesModule, "sessionAccount");
export const stalledSessions = onCall(drainRulesModule, "stalledSessions");
export const swapActions = onCall(drainRulesModule, "swapActions");

const drainFactsModule = (): typeof import("./drain-facts.ts") => require("./drain-facts.ts");
export const drainCheck = onCall(drainFactsModule, "drainCheck");
export const drainLineFor = onCall(drainFactsModule, "drainLineFor");
export const drainSettings = onCall(drainFactsModule, "drainSettings");
export const fallbackAccount = onCall(drainFactsModule, "fallbackAccount");
export const planOf = onCall(drainFactsModule, "planOf");
export const readAllowance = onCall(drainFactsModule, "readAllowance");
export const readDrain = onCall(drainFactsModule, "readDrain");
export const sessionDrains = onCall(drainFactsModule, "sessionDrains");
export const swapGraceMs = onCall(drainFactsModule, "swapGraceMs");

const pickModule = (): typeof import("./pick.ts") => require("./pick.ts");
export const pick = onCall(pickModule, "pick");

const closeRulesModule = (): typeof import("./close-rules.ts") => require("./close-rules.ts");
export const belowWave = onCall(closeRulesModule, "belowWave");
export const clearsHot = onCall(closeRulesModule, "clearsHot");
export const handOverGo = onCall(closeRulesModule, "handOverGo");
export const replanClose = onCall(closeRulesModule, "replanClose");
export const standingClose = onCall(closeRulesModule, "standingClose");

const closeFactsModule = (): typeof import("./close-facts.ts") => require("./close-facts.ts");
export const claimedItems = onCall(closeFactsModule, "claimedItems");
export const claimedOf = onCall(closeFactsModule, "claimedOf");

const pickViewModule = (): typeof import("./pick-view.ts") => require("./pick-view.ts");
export const lanesNow = onCall(pickViewModule, "lanesNow");
export const emptyLanes = onCall(pickViewModule, "emptyLanes");

const pickHoldsModule = (): typeof import("./pick-holds.ts") => require("./pick-holds.ts");
export const awaited = onCall(pickHoldsModule, "awaited");
export const downTopics = onCall(pickHoldsModule, "downTopics");
export const openQuestions = onCall(pickHoldsModule, "openQuestions");
export const planRestartsKept = onCall(pickHoldsModule, "planRestartsKept");
export const worktreeOf = onCall(pickHoldsModule, "worktreeOf");

const restRulesModule = (): typeof import("./rest-rules.ts") => require("./rest-rules.ts");
export const restOf = onCall(restRulesModule, "restOf");

const pickStandingModule = (): typeof import("./pick-standing.ts") => require("./pick-standing.ts");
export const coordinatorOrdered = onCall(pickStandingModule, "coordinatorOrdered");
export const goUnparks = onCall(pickStandingModule, "goUnparks");
export const selfEndMemory = onCall(pickStandingModule, "selfEndMemory");
export const standingMemory = onCall(pickStandingModule, "standingMemory");
export const standingRun = onCall(pickStandingModule, "standingRun");
export const waitedItems = onCall(pickStandingModule, "waitedItems");

const pickWordsModule = (): typeof import("./pick-words.ts") => require("./pick-words.ts");
export const coordinatorTells = onCall(pickWordsModule, "coordinatorTells");
export const formatPick = onCall(pickWordsModule, "formatPick");

const nextPickModule = (): typeof import("./next-pick.ts") => require("./next-pick.ts");
export const nextPick = onCall(nextPickModule, "nextPick");
