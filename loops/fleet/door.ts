// Fleet's door (RISA-4930): the only module of fleet's another context imports (seal.json, which also
// lists what it may export); what fleet is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with no project
// config, machine config or hub there: the hub's child process and the launcher load it, and
// `risa install` runs outside any project. None of them imports config-or-exit.ts, which exits as it
// loads: a broken config is the fronts' to tell. Nor does one import the store's hub-ops.ts, which
// imports this door. What only some callers need loads on a call: the peers, the readiness check and
// the state view.
import { createRequire } from "node:module";
export { HOMES_FILE, INBOX_HOME, homeOf, homeTick, homesOf } from "./home.ts";
export type { HomeState, Homes } from "./home.ts";
export {
  STALE_MS as MACHINE_STALE_MS,
  MACHINE_SUFFIX,
  MachineRecordError,
  machineFileFor,
  machineRecordOf,
  machineStep,
  machinesNow,
  parseMachineRecord,
} from "./fleet-machine.ts";
export type { MachineRecord, MachineState } from "./fleet-machine.ts";
export {
  DigestError,
  STATUS_SUFFIX,
  askTextOf,
  charterOf,
  digestBuilds,
  digestOf,
  digestStep,
  digestsFromRows,
  digestsNow,
  parseDigest,
  statusFileFor,
  targetOf,
} from "./fleet-digest.ts";
export type { Digest, DigestState } from "./fleet-digest.ts";
export { factOps } from "./state-facts.ts";
export type { Peer } from "./peers.ts";

type Peers = typeof import("./peers.ts");
type Ready = typeof import("./ready.ts");
type View = typeof import("./state-view.ts");
const require = createRequire(import.meta.url);
const peers = (): Peers => require("./peers.ts");
const ready = (): Ready => require("./ready.ts");
const view = (): View => require("./state-view.ts");

export const peersOf: Peers["peersOf"] = (...args) => peers().peersOf(...args);
export const repoPeers: Peers["repoPeers"] = (...args) => peers().repoPeers(...args);
export const readinessOf: Ready["readinessOf"] = (...args) => ready().readinessOf(...args);
export const readyAll: Ready["readyAll"] = (...args) => ready().readyAll(...args);
export const readyCli: Ready["readyCli"] = (...args) => ready().readyCli(...args);
export const stateView: View["stateView"] = (...args) => view().stateView(...args);
export const renderState: View["renderState"] = (...args) => view().renderState(...args);
