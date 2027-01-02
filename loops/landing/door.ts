// Landing's door (RISA-5042): the only module of loops/landing/ another context imports (seal.json, which
// also lists what it may export and the few taken by path); what landing is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken: nothing here reads it, or ends the process, as it loads. The record loads with it:
// the run log, the journal, the landed facts, the releases, the line. The rest loads on a call: the
// cross-repo names, the gates, the release proposal, the ship and the CI ports. A module loaded on a call is a second copy under vitest,
// so what throws a class or stores loads with the door (the landed facts share a tick's reads).
import { createRequire } from "node:module";
export { appendEvent, lastAttempt, noRotation, readRunLog, runLogPath, topicOfBranch } from "./run-log.ts";
export {
  JournalDown,
  foreignLanding,
  journalOf,
  landingDirOf,
  landingPids,
  type Journal,
} from "./journal-store.ts";
export { listReleases, releaseCarrying, type Release } from "./releases.ts";
export { writeAnswer, type CheckAnswer } from "./check-answer.ts";
export { QueueDown, QueueRefused, commit, defaultCall, enter, leave, place, queueLive } from "./land-line.ts";
export { running, startHold, stopHold, turn } from "./line-hold.ts";
export { doneFlags } from "./landed.ts";
export { pushBranch, type Pushed } from "./push-branch.ts";
export {
  blockedOf,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  parkedPhrase,
  planOn,
  triagedOf,
  workItemsLeft,
  type Item,
  type RegistryRow,
} from "./landed-items.ts";
export {
  changesNothing,
  holdsCode,
  landedWithCode,
  planLeft,
  tailOf,
  unlandedWork,
} from "./landed-slices.ts";
export { LANDING_BRANCH, isTree, landedLine, landingOfRef, landingRef } from "./landing-ref.ts";
export { forgetLocalBranches, gitWithin, landingsOf, lastLanding, type Bounds } from "./trunk-facts.ts";
export {
  landedCommit,
  landingOf,
  landingOutcome,
  reviewOf,
  reviewOutcome,
  type Landing,
  type Review,
} from "./outcome.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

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

const need = (): typeof import("./review-need.ts") => require("./review-need.ts");
export const ordinaryDocs = onCall(need, "ordinaryDocs");

const standing = (): typeof import("./on-order.ts") => require("./on-order.ts");
export const orderRefusedIn = onCall(standing, "orderRefusedIn");

const tag = (): typeof import("./tag-step.ts") => require("./tag-step.ts");
export const tagHere = onCall(tag, "tagHere");
export const tagStep = onCall(tag, "tagStep");
const answer = (): typeof import("./tag-answer.ts") => require("./tag-answer.ts");
export const answerStep = onCall(answer, "answerStep");

const ship = (): typeof import("./ship.ts") => require("./ship.ts");
export const runShip = onCall(ship, "runShip");

const start = (): typeof import("./land-start.ts") => require("./land-start.ts");
export const landStart = onCall(start, "landStart");
const retry = (): typeof import("./land-retry.ts") => require("./land-retry.ts");
export const recordRescue = onCall(retry, "recordRescue");
export const signalRetries = onCall(retry, "signalRetries");

const lists = (): typeof import("./ci-paths.ts") => require("./ci-paths.ts");
export const ciListPaths = onCall(lists, "ciListPaths");

const finish = (): typeof import("./plan-finish.ts") => require("./plan-finish.ts");
export const finishPlan = onCall(finish, "finishPlan");
export const finishSays = onCall(finish, "finishSays");

const credits = (): typeof import("./codex-credits.ts") => require("./codex-credits.ts");
export const codexOut = onCall(credits, "codexOut");

const ports = (): typeof import("./ci-ports.ts") => require("./ci-ports.ts");
export const ciPorts = onCall(ports, "ciPorts");
export const trunkSweep = onCall(ports, "trunkSweep");

const changelog = (): typeof import("./sync-changelog.ts") => require("./sync-changelog.ts");
export const applyInMerge = onCall(changelog, "applyInMerge");
export const splitChangelog = onCall(changelog, "splitChangelog");

const services = (): typeof import("./services-restart.ts") => require("./services-restart.ts");
export const restartPulled = onCall(services, "restartPulled");

const tidy = (): typeof import("./tidy-facts.ts") => require("./tidy-facts.ts");
export const tidyFacts = onCall(tidy, "tidyFacts");

const tree = (): typeof import("./landing-tree.ts") => require("./landing-tree.ts");
export const dropHeldRef = onCall(tree, "dropHeldRef");
export const dropLandingRef = onCall(tree, "dropLandingRef");
export const holdTree = onCall(tree, "holdTree");
export const landingAhead = onCall(tree, "landingAhead");
export const landingLeft = onCall(tree, "landingLeft");
export const landingLive = onCall(tree, "landingLive");
export const releaseTree = onCall(tree, "releaseTree");
export const treeOf = onCall(tree, "treeOf");
