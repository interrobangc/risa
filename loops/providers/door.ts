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
export { adapterFor } from "./registry.ts";
// Temporary (seal.json says until when).
export {
  codexAsideFile,
  codexAsideSession,
  codexDraftFile,
  codexTurnsFile,
  codexTurnsSession,
} from "./codex/files.ts";
export type { DriverSpec, DriverState } from "./codex/files.ts";
export { codexLogs, parseCodexLog } from "./codex/log.ts";
