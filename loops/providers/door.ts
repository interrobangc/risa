// Providers' door (RISA-4804): the only module of loops/providers/ another context imports
// (seal.json, which also lists what it may export); what providers is and must never know is in
// PAGE.md. It loads with require() too, so with no top-level await.
export { Refusal } from "./adapter.ts";
export type {
  Adapter,
  Capabilities,
  Launch,
  LaunchFound,
  Launched,
  LeftLaunch,
  OneShot,
  ProcessAsk,
  RunnerRecord,
  RunnerState,
  StateOpts,
  Stopped,
} from "./adapter.ts";
export type { CompanionSay, DriverTell, HandedText } from "./codex/companion.ts";
export type { CodexLimits } from "./codex/log.ts";
export {
  findLaunch,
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
  accountStatePath,
  claudeChoiceFor,
  currentAccount,
  currentAccountOf,
  readAccountState,
  startEnv,
  writeAccountState,
} from "./accounts.ts";
export type { Account, AccountState } from "./accounts.ts";
export {
  CLAUDE_DIR,
  accountKey,
  claudeAccount,
  claudeBin,
  claudeEnv,
  claudeHome,
  claudeState,
  defaultHome,
  folderTrusted,
  trustFolder,
} from "./claude/home.ts";
export { linkProblems, setUpAccount } from "./claude/links.ts";
export { codexHome } from "./codex/home.ts";
export { loginCheckOff } from "./login.ts";
export type { AccountFacts, Login, LoginCache, LoginRun } from "./login.ts";
export { REFUSALS, noteLogin, refusalOf } from "./login-refusals.ts";
export { hookInput } from "./hook-input.ts";
export type { InputWindow } from "./hook-input.ts";
export { adapterFor, adapters } from "./registry.ts";
export type {
  AgentRun,
  CheckoutMove,
  LogFile,
  LoginSigns,
  Reply,
  RunTurn,
  SessionLog,
  Turn,
  UsageLog,
} from "./transcripts.ts";
export type { DriverSpec, DriverState } from "./codex/files.ts";
