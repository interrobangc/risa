// Queueing's door (RISA-4798): the only module of loops/queueing/ another context imports
// (seal.json, which also lists what it may export); what queueing is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await. It never imports a
// module that runs as a process, nor the store's hub-ops.ts, which imports it.
export { KINDS as LINE_KINDS, LEASE_MS as LINE_LEASE_MS, holderName } from "./line.ts";
export type { LineNote, QueueEntry } from "./line.ts";
export { fileCall } from "./line-file.ts";
export { lineOps } from "./line-hub.ts";
export {
  QueueDown,
  QueueRefused,
  commit,
  enter,
  hold,
  keepPlace,
  leave,
  list,
  place,
  pollMs,
} from "./line-wait.ts";
export type { QueueOpts } from "./line-wait.ts";
export { holderLines } from "./holder-lines.ts";
export { dropStale, leaseLine, letGo, listLeases } from "./leases.ts";
export type { Lease } from "./leases.ts";
export { gateLine, readLoadGate, sayGate } from "./load-gate.ts";
export type { Gate } from "./load-gate.ts";
