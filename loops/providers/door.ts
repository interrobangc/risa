// Providers' door (RISA-4804): the only module of loops/providers/ another context imports
// (seal.json, which also lists what it may export); what providers is and must never know is in
// PAGE.md. It loads with require() too, so with no top-level await.
export { Refusal } from "./adapter.ts";
export type {
  Adapter,
  AgentRow,
  Capabilities,
  Launch,
  Launched,
  OneShot,
  RowsOpts,
  RunnerRecord,
  RunnerState,
  Stopped,
} from "./adapter.ts";
export type { CompanionSay, DriverTell, HandedText } from "./codex/companion.ts";
export type { CodexLimits } from "./codex/log.ts";
export { adapterFor } from "./registry.ts";
// Temporary (seal.json says until when).
export { recordFields } from "./adapters/claude.ts";
export {
  codexAsideFile,
  codexAsideSession,
  codexDraftFile,
  codexTurnsFile,
  codexTurnsSession,
  launchFiles,
} from "./codex/files.ts";
export type { DriverSpec, DriverState } from "./codex/files.ts";
export { codexLogs, parseCodexLog } from "./codex/log.ts";
