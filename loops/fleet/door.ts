// Fleet's door (RISA-4930): the only module of fleet's another context imports (seal.json, which also
// lists what it may export); what fleet is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with no project
// config, machine config or hub there: the hub's child process and the launcher load it, and
// `risa install` runs outside any project. None of them imports config-or-exit.ts, which exits as it
// loads: a broken config is the fronts' to tell. Nor does one import the store's hub-ops.ts, which
// imports this door. What only some callers need loads on a call: the peers, the readiness check,
// the state view, the state tender, the installs, the pin, the upgrade, the
// autostart job and the workspace move.
import { createRequire } from "node:module";
export { INBOX_LEAD, LAPSE_MS as LEAD_LAPSE_MS, RENEW_MS as LEAD_RENEW_MS } from "./lead-rules.ts";
export type { Lead } from "./lead-rules.ts";
export { leadOps, leadsSchema } from "./lead-hub.ts";
export { SEAT_ROLES, SESSION_SEATS, isSessionSeat } from "./seat-rules.ts";
export type { Seat, SeatRole, SessionSeat } from "./seat-rules.ts";
export { seatOps } from "./seat-hub.ts";
export type { SeatRow, SeatTaken } from "./seats.ts";
export {
  cloneConfigured,
  cloneDue,
  cloneUrls,
  readCloneTries,
  writeCloneTries,
  type CloneTries,
} from "./clone-configured.ts";
export type { LeadAnswer, LeadRow } from "./lead.ts";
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
  digestAsk,
  digestOf,
  digestStep,
  digestsFromRows,
  digestsNow,
  publishedDigest,
  parseDigest,
  statusFileFor,
  targetOf,
} from "./fleet-digest.ts";
export type { Digest, DigestState } from "./fleet-digest.ts";
export { TTL_SEC, factOps } from "./state-facts.ts";
export type { Peer } from "./peers.ts";
export type { Fit, Reason, ReasonId, Reasons } from "./ready.ts";
export type { Scanners } from "./tender-facts.ts";
export { INTERVAL_SECS, PROCESS_TYPE, execWord, risaBin, unitText, unitWord, xml } from "./unit-words.ts";
export type { Kind } from "./autostart.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const leads = (): typeof import("./lead.ts") => require("./lead.ts");
export const leadTick = onCall(leads, "leadTick");
export const leadOf = onCall(leads, "leadOf");
export const leadsNow = onCall(leads, "leadsNow");
export const leadsUnready = onCall(leads, "leadsUnready");
export const takeLead = onCall(leads, "take");

const seats = (): typeof import("./seats.ts") => require("./seats.ts");
export const actsInSeat = onCall(seats, "actsInSeat");
export const retireSeat = onCall(seats, "retireSeat");
export const seatLost = onCall(seats, "seatLost");
export const seatMine = onCall(seats, "seatMine");
export const seatTick = onCall(seats, "seatTick");
export const seatsNow = onCall(seats, "seatsNow");
export const seatsUsed = onCall(seats, "seatsUsed");
export const takeSeat = onCall(seats, "takeSeat");
export const yieldSeat = onCall(seats, "yieldSeat");

const keepers = (): typeof import("./inbox-keeper.ts") => require("./inbox-keeper.ts");
export const inboxKeeper = onCall(keepers, "inboxKeeper");

const beats = (): typeof import("./seat-beat-mark.ts") => require("./seat-beat-mark.ts");
export const noBeatWhy = onCall(beats, "noBeatWhy");

const peers = (): typeof import("./peers.ts") => require("./peers.ts");
export const peersOf = onCall(peers, "peersOf");
export const repoPeers = onCall(peers, "repoPeers");

const ready = (): typeof import("./ready.ts") => require("./ready.ts");
export const readinessOf = onCall(ready, "readinessOf");
export const checkoutFit = onCall(ready, "checkoutFit");
export const readyAll = onCall(ready, "readyAll");
export const readyCli = onCall(ready, "readyCli");
export const reasonsAll = onCall(ready, "reasonsAll");

const shown = (): typeof import("./machine-show.ts") => require("./machine-show.ts");
export const machineCommand = onCall(shown, "machineCommand");
export const maskSecrets = onCall(shown, "maskSecrets");

const view = (): typeof import("./state-view.ts") => require("./state-view.ts");
export const stateView = onCall(view, "stateView");
export const renderState = onCall(view, "renderState");

const tenders = (): typeof import("./state-tender.ts") => require("./state-tender.ts");
export const runTender = onCall(tenders, "run");

const tenderScan = (): typeof import("./tender-facts.ts") => require("./tender-facts.ts");
export const tenderFacts = onCall(tenderScan, "tenderFacts");
/** The seconds between a tender's scans. */
export const tenderScanSec = (): number => tenderScan().SCAN_SEC;

const tenderText = (): typeof import("./tender-text.ts") => require("./tender-text.ts");
export const tenderFault = onCall(tenderText, "message");
export const tenderToldOnce = onCall(tenderText, "toldOnce");

const starts = (): typeof import("./state-tender-start.ts") => require("./state-tender-start.ts");
export const ensureTender = onCall(starts, "ensureTender");

const couriers = (): typeof import("./courier-unit.ts") => require("./courier-unit.ts");
export const ensureCourier = onCall(couriers, "ensureCourier");
export const courierState = onCall(couriers, "courierState");
export const turnCourierOff = onCall(couriers, "turnCourierOff");
export const turnCourierOn = onCall(couriers, "turnCourierOn");

const previews = (): typeof import("./preview-unit.ts") => require("./preview-unit.ts");
export const ensurePreview = onCall(previews, "ensurePreview");
export const previewState = onCall(previews, "previewState");
export const turnPreviewOff = onCall(previews, "turnPreviewOff");
export const turnPreviewOn = onCall(previews, "turnPreviewOn");

const wakes = (): typeof import("./tender-wake.ts") => require("./tender-wake.ts");
export const wakeTender = onCall(wakes, "wakeTender");

const installs = (): typeof import("./install.ts") => require("./install.ts");
export const autostartScript = onCall(installs, "autostartScript");
export const install = onCall(installs, "install");

const links = (): typeof import("./link-check.ts") => require("./link-check.ts");
export const binLink = onCall(links, "binLink");
export const linkPart = onCall(links, "linkPart");
export const linkStep = onCall(links, "linkStep");
export const linkedVersion = onCall(links, "linkedVersion");
export const machineRepos = onCall(links, "machineRepos");
export const pinnedBelow = onCall(links, "pinnedBelow");
export const releasesDir = onCall(links, "releasesDir");
export const relink = onCall(links, "relink");

const pins = (): typeof import("./pin.ts") => require("./pin.ts");
export const pinTarget = onCall(pins, "pinTarget");
export const pinWarningAt = onCall(pins, "pinWarningAt");
export const runningRelease = onCall(pins, "runningRelease");

const bumps = (): typeof import("./pin-bump.ts") => require("./pin-bump.ts");
export const pinMarkKey = onCall(bumps, "pinMarkKey");
export const releaseDue = onCall(bumps, "releaseDue");
export const releaseWord = onCall(bumps, "releaseWord");
export const sortNotices = onCall(bumps, "sortNotices");

const upgrades = (): typeof import("./upgrade.ts") => require("./upgrade.ts");
export const upgrade = onCall(upgrades, "upgrade");
export const upgradeRun = onCall(upgrades, "upgradeRun");

const auto = (): typeof import("./autostart.ts") => require("./autostart.ts");
export const autostartMain = onCall(auto, "main");
export const jobLabel = onCall(auto, "jobLabel");
export const jobMainOf = onCall(auto, "jobMainOf");
export const jobToolOf = onCall(auto, "jobToolOf");
export const launcherGone = onCall(auto, "launcherGone");
export const otherRelease = onCall(auto, "otherRelease");
export const otherReleaseLine = onCall(auto, "otherReleaseLine");
export const runsRelease = onCall(auto, "runsRelease");
export const watchdogJobPath = onCall(auto, "watchdogJobPath");
export const where = onCall(auto, "where");

const workspace = (): typeof import("./workspace.ts") => require("./workspace.ts");
export const workspaceMain = onCall(workspace, "main");
