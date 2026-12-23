// Landing's door (RISA-5042): the only module of loops/landing/ another context imports (seal.json, which
// also lists what it may export and the few taken by path); what landing is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken: nothing here reads it, or ends the process, as it loads. The record loads with it:
// the run log, the journal, the releases, the line. The rest loads on a call: the landed facts, the
// cross-repo names, the gates and the CI ports. A module loaded on a call is a second copy under vitest,
// so what throws a class or stores loads with the door.
import { createRequire } from "node:module";
export { appendEvent, noRotation, readRunLog, runLogPath, topicOfBranch } from "./run-log.ts";
export {
  JournalDown,
  foreignLanding,
  journalOf,
  landingDirOf,
  landingPids,
  type Journal,
} from "./journal-store.ts";
export { isSafe, listReleases, releaseCarrying, type Release } from "./releases.ts";
export { notRun, writeAnswer, type CheckAnswer, type CheckFinding } from "./check-answer.ts";
export { QueueDown, QueueRefused, commit, defaultCall, enter, leave, place, queueLive } from "./land-line.ts";
export { running, startHold, stopHold, turn } from "./line-hold.ts";
export type { Item, RegistryRow } from "./landed.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const landed = (): typeof import("./landed.ts") => require("./landed.ts");
export const blockedOf = onCall(landed, "blockedOf");
export const doneFlags = onCall(landed, "doneFlags");
export const forgetLocalBranches = onCall(landed, "forgetLocalBranches");
export const holdsCode = onCall(landed, "holdsCode");
export const inProgressOf = onCall(landed, "inProgressOf");
export const itemsLeft = onCall(landed, "itemsLeft");
export const itemsOf = onCall(landed, "itemsOf");
export const landedTopics = onCall(landed, "landedTopics");
export const landedWithCode = onCall(landed, "landedWithCode");
export const landingsOf = onCall(landed, "landingsOf");
export const lastLanding = onCall(landed, "lastLanding");
export const parkedPhrase = onCall(landed, "parkedPhrase");
export const planLeft = onCall(landed, "planLeft");
export const tailOf = onCall(landed, "tailOf");
export const triagedOf = onCall(landed, "triagedOf");
export const workItemsLeft = onCall(landed, "workItemsLeft");

const cross = (): typeof import("./cross.ts") => require("./cross.ts");
export const projectNamed = onCall(cross, "projectNamed");
export const readMarker = onCall(cross, "readMarker");
export const sideNames = onCall(cross, "sideNames");
export const sideRepos = onCall(cross, "sideRepos");

const target = (): typeof import("./land-target.ts") => require("./land-target.ts");
export const hotfixOf = onCall(target, "hotfixOf");
export const hotfixRecord = onCall(target, "hotfixRecord");

const go = (): typeof import("./land-skeptic.ts") => require("./land-skeptic.ts");
export const codeGo = onCall(go, "codeGo");

const lists = (): typeof import("./codex-review.ts") => require("./codex-review.ts");
export const ciListPaths = onCall(lists, "ciListPaths");

const ports = (): typeof import("./ci-ports.ts") => require("./ci-ports.ts");
export const ciPorts = onCall(ports, "ciPorts");
export const trunkSweep = onCall(ports, "trunkSweep");

const changelog = (): typeof import("./sync-changelog.ts") => require("./sync-changelog.ts");
export const applyInMerge = onCall(changelog, "applyInMerge");
export const splitChangelog = onCall(changelog, "splitChangelog");
