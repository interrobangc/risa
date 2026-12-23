// Fleet's door (RISA-4930): the only module of fleet's another context imports (seal.json, which also
// lists what it may export); what fleet is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with no project
// config, machine config or hub there: the hub's child process and the launcher load it, and
// `risa install` runs outside any project. None of them imports config-or-exit.ts, which exits as it
// loads: a broken config is the fronts' to tell. Nor does one import the store's hub-ops.ts, which
// imports this door.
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
export { readinessOf, readyAll, readyCli } from "./ready.ts";
export { peersOf, repoPeers } from "./peers.ts";
export type { Peer } from "./peers.ts";
