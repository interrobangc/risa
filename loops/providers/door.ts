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
export { adapterFor } from "./registry.ts";
// Temporary (seal.json says until when).
export { recordFields } from "./adapters/claude.ts";
