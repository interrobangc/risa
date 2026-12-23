// Scheduling's door (RISA-5063): the only module of scheduling another context imports (seal.json, which
// also lists what it may export and the few taken by path); what scheduling is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken: never checkpoint-due.ts, which ends the process on one. The dispatcher and
// `risa account` load it, so only what is light and pure loads with it; the rest loads on a call.
// A module loaded on a call is a second copy under vitest, blind to one a test stubs.
import { createRequire } from "node:module";
export {
  autoSwapDecision,
  autoSwapState,
  headroomAccount,
  laneAccountStep,
  sliceAccount,
  swapPercent,
  swapTarget,
  swapText,
  usableTarget,
} from "./account-choice.ts";
export type { AccountDrain, AccountReading } from "./account-choice.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const laneAccountsModule = (): typeof import("./lane-accounts.ts") => require("./lane-accounts.ts");
export const clearLaneAccounts = onCall(laneAccountsModule, "clearLaneAccounts");

const rankOverlayModule = (): typeof import("./rank-overlay.ts") => require("./rank-overlay.ts");
export const applyRanks = onCall(rankOverlayModule, "applyRanks");
export const ranksNow = onCall(rankOverlayModule, "ranksNow");
