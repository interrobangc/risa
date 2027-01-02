// Providers' door (RISA-4804): the only module of loops/providers/ another context imports
// (seal.json, which also lists what it may export); what providers is and must never know is in
// PAGE.md. It loads with require() too, so with no top-level await. The memory's modules load on a
// call: few callers need them, and every hook loads this file.
import { createRequire } from "node:module";

export { Refusal } from "./adapter.ts";
export type {
  Adapter,
  Capabilities,
  Conversation,
  Launch,
  LaunchFound,
  LaunchWords,
  Launched,
  LeftLaunch,
  OneShot,
  Posts,
  ProcessAsk,
  RunnerRecord,
  RunnerState,
  StartAsk,
  StartShape,
  StateOpts,
  Stopped,
  TerminalLaunch,
} from "./adapter.ts";
export type { CompanionSay, DriverTell, HandedText } from "./codex/companion.ts";
export type { CodexLimits as UsageLimits } from "./codex/log.ts";
export {
  conversationOf,
  findLaunch,
  findUnhosted,
  isOurs,
  isService,
  oursAbove,
  oursIn,
  ownJob,
  sessionPids,
  topPids,
} from "./processes.ts";
export {
  CONFIG_DIR_VAR,
  accountChoice,
  accountEnv,
  accountStatePath,
  currentAccount,
  currentAccountOf,
  folderOf,
  followsCurrent,
  recordFirst,
  launchChoice,
  lockRefusal,
  readAccountState,
  startEnv,
  writeAccountState,
} from "./accounts.ts";
export type { Account, AccountState, LockRead } from "./accounts.ts";
export type { FleetMode, FleetModeName, FleetModeRead } from "./fleet-mode.ts";
export { accountKey } from "./claude/home.ts";
export { linkProblems, setUpAccount } from "./claude/links.ts";
export { isOwnAccount, loginCheckOff } from "./login.ts";
export type { AccountFacts, LimitName, LimitsAnswer, Login, LoginCache, LoginRun } from "./login.ts";
export { REFUSALS, noteLogin, refusalOf } from "./login-refusals.ts";
export { hookInput, modelFamily } from "./hook-input.ts";
export { driverWrote } from "./codex/wake.ts";
export type { InputWindow } from "./hook-input.ts";
export {
  accountsProgram,
  adapterFor,
  adapters,
  can,
  onOwnAccount,
  programOf,
  programOfModel,
  unknownProgram,
  withoutSession,
} from "./registry.ts";
export type {
  AgentRun,
  CheckoutMove,
  LogEntries,
  LogEntry,
  LogFile,
  LoginSigns,
  Reply,
  RunTurn,
  SaidAsk,
  SentFiles,
  SessionLog,
  Turn,
  UsageLog,
} from "./transcripts.ts";

const require = createRequire(import.meta.url);
type Said = typeof import("./said.ts");
/** The hash of the answer a Stop hook's input gives; null: none. */
export const saidAtStop: Said["saidAtStop"] = (...a) => (require("./said.ts") as Said).saidAtStop(...a);
type Copy = typeof import("./memory-copy.ts");
type Retire = typeof import("./memory-retire.ts");
type Mode = typeof import("./fleet-mode.ts");
const mode = (): Mode => require("./fleet-mode.ts");
type Outages = typeof import("./outages.ts");
const outages = (): Outages => require("./outages.ts");
/** A program that is out, noted once until it answers again, and that whoever must hear of it has. */
export const noteOutage: Outages["noteOutage"] = (...a) => outages().noteOutage(...a);
export const outageKey: Outages["outageKey"] = (...a) => outages().outageKey(...a);
export const outageTold: Outages["outageTold"] = (...a) => outages().outageTold(...a);
export const clearOutage: Outages["clearOutage"] = (...a) => outages().clearOutage(...a);
export const noteFailure: Outages["noteFailure"] = (...a) => outages().noteFailure(...a);
export const failureTold: Outages["failureTold"] = (...a) => outages().failureTold(...a);
export const clearFailures: Outages["clearFailures"] = (...a) => outages().clearFailures(...a);
/** The fleet's account mode, one row on the hub: read, set, and the account a lock names. */
export const fleetModeNow: Mode["fleetModeNow"] = (...a) => mode().fleetModeNow(...a);
export const fleetLock: Mode["fleetLock"] = (...a) => mode().fleetLock(...a);
export const readFleetMode: Mode["readFleetMode"] = (...a) => mode().readFleetMode(...a);
export const setFleetMode: Mode["setFleetMode"] = (...a) => mode().setFleetMode(...a);
/** A row kept as if read: a dry run's, which reads no hub. */
export const keepFleetMode: Mode["keepFleetMode"] = (...a) => mode().keepFleetMode(...a);
const copy = (): Copy => require("./memory-copy.ts");
const retiring = (): Retire => require("./memory-retire.ts");
/** A project's Claude memory and its store's copy: made one, and what that would do. */
export const syncMemory: Copy["sync"] = (...a) => copy().sync(...a);
export const memoryStatus: Copy["status"] = (...a) => copy().status(...a);
/** That memory retired for every machine, turned back, and the line that says what is left to move. */
export const retireMemory: Retire["retire"] = (...a) => retiring().retire(...a);
export const restoreMemory: Retire["undo"] = (...a) => retiring().undo(...a);
export const memoryNotice: Retire["memoryNotice"] = (...a) => retiring().memoryNotice(...a);
type Try = typeof import("./claude/try-session.ts");
/** One small real background session, opened, heard and ended: whether they work on this machine. */
export const trySession: Try["trySession"] = (...a) =>
  (require("./claude/try-session.ts") as Try).trySession(...a);
export type { Tried } from "./claude/try-session.ts";
export type { DriverSpec, DriverState } from "./codex/files.ts";
