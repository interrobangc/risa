// Dispatch's door (RISA-5075): the only module of loops/dispatch/ another context imports (seal.json, which
// also lists what it may export and the few still taken by path); what dispatch is and must never know is
// in PAGE.md.
//
// `risa status`, the tender and `risa recover` load it on every run, so what loads with it is light: the
// names, the lock and the state's readers, the code stamp, the heartbeat. The rest loads on a call.
// Neither ever reaches the tick, its steps or the front (page.test.mjs). It loads with require() too, so
// with no top-level await, and with a config that is missing or broken: nothing here reads it, or ends
// the process, as it loads.
import { createRequire } from "node:module";
import { readStateFile } from "./lock-holder.ts";
import type { DispatchState } from "./state.ts";

export type { DispatcherHere } from "./dispatcher-here.ts";
export type { DispatchState } from "./state.ts";
export { DISPATCH_SESSION, STUCK_IDLE_OPTIONS, STUCK_SESSION } from "./names.ts";
export { codeHash, codeTarget, linkedRoot, mainCheckout, staleCode } from "./code-stamp.ts";
export { lockHolder, pathsOf } from "./lock-holder.ts";
export { takeLock } from "./lock.ts";
export { stopText } from "./state-words.ts";
export {
  STALE_S,
  isStuck,
  minutesOf,
  pidAlive,
  pidDying,
  staleLimitS,
  stopPid,
  tickAgeS,
} from "./dispatch-tick.ts";
export { worktreesOf } from "./worktrees.ts";

/** The dispatcher's state as it is in FILE (`pathsOf`'s `state`), {} when there is none. */
export const readState = (file: string): DispatchState => readStateFile<DispatchState>(file);

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const here = (): typeof import("./dispatcher-here.ts") => require("./dispatcher-here.ts");
export const dispatcherHere = onCall(here, "dispatcherHere");

const gathered = (): typeof import("./gather-here.ts") => require("./gather-here.ts");
export const gatherHere = onCall(gathered, "gatherHere");

const log = (): typeof import("./log.ts") => require("./log.ts");
export const lastLineHere = onCall(log, "lastLineHere");
export const logHere = onCall(log, "logHere");

const finish = (): typeof import("./finish-command.ts") => require("./finish-command.ts");
export const finishCommand = onCall(finish, "finishCommand");

const resumes = (): typeof import("./resume-line.ts") => require("./resume-line.ts");
export const lastResumeHere = onCall(resumes, "lastResumeHere");

const marks = (): typeof import("./marks.ts") => require("./marks.ts");
export const readDispatchLock = onCall(marks, "readDispatchLock");
export const readDownRecord = onCall(marks, "readDownRecord");
export const readIntent = onCall(marks, "readIntent");
export const readRecoverLock = onCall(marks, "readRecoverLock");
export const stayDownMark = onCall(marks, "stayDownMark");

const live = (): typeof import("./live-main.ts") => require("./live-main.ts");
export const liveMainRefusal = onCall(live, "liveMainRefusal");

const work = (): typeof import("./live-work.ts") => require("./live-work.ts");
export const laneWaits = onCall(work, "laneWaits");
export const liveJobs = onCall(work, "liveJobs");

const itemsRead = (): typeof import("./topic-items.ts") => require("./topic-items.ts");
export const topicItemsNow = onCall(itemsRead, "topicItemsNow");

const landed = (): typeof import("./landed-now.ts") => require("./landed-now.ts");
export const landedNow = onCall(landed, "landedNow");

const jobs = (): typeof import("./tick-jobs.ts") => require("./tick-jobs.ts");
export const tickWords = onCall(jobs, "tickWords");

const service = (): typeof import("./dispatcher-service.ts") => require("./dispatcher-service.ts");
export const serviceInstalled = onCall(service, "serviceInstalled");

const unblock = (): typeof import("./unblock-states.ts") => require("./unblock-states.ts");
export const waitStates = onCall(unblock, "waitStates");
