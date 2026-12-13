// A hub call that rides out a brief outage (RISA-3412): the landing check
// (landing/land-fence.ts) and the landing queue's leave (landing/land-queue-cli.ts) try a
// call that fails to connect again a few times, with backoff, about two minutes in all,
// one LOG line a retry, then throw the last failure as before.
//
//   connectFailure(e) → whether E is a failure to reach the hub: a HubDown whose message
//     names a connect timeout, a refused or reset connect, an unreachable host, or a hub
//     call that took too long. A query error, HubOld, a missing package or a bad URL is not.
//   retryConnect(fn, { what, log, sleep, now, delays, budgetMs }) → FN's answer, FN tried
//     again after each delay (seconds: DELAYS, 5, 10, 20 and 40 by default) while it
//     fails to connect and the BUDGET (120 s) since the first try isn't spent. FN may
//     answer a promise: its rejection retries the same way.
//   withRetry(call, opts) → CALL, each call through retryConnect.

// The code lives in store/hub-db.mjs (RISA-3446), where .mjs modules a project runs from
// node_modules reach it too; this module gives it its types.
import {
  RETRY_BUDGET_MS as BUDGET,
  RETRY_DELAYS as DELAYS,
  connectFailure as failed,
  retryConnect as retry,
  sleepSync as sleep,
  withRetry as wrap,
} from "../store/hub-db.mjs";

export type RetryOpts = {
  what?: string;
  log?: (line: string) => void;
  sleep?: (ms: number) => void;
  now?: () => number;
  delays?: number[];
  budgetMs?: number;
};

/** The waits between tries, in seconds. */
export const RETRY_DELAYS: number[] = DELAYS;
/** The whole retry's bound, in ms: no try starts past it. */
export const RETRY_BUDGET_MS: number = BUDGET;
/** Whether E is a failure to reach the hub (never a query error or an old schema). */
export const connectFailure: (e: unknown) => boolean = failed;
/** Waits MS, blocking: the callers are one-shot commands. */
export const sleepSync: (ms: number) => void = sleep;
/** FN's answer, retried while it fails to connect. */
export const retryConnect: <T>(fn: () => T, opts?: RetryOpts) => T = retry;
/** CALL with each call retried while it fails to connect. */
export const withRetry: <A extends any[], R>(call: (...args: A) => R, opts?: RetryOpts) => (...args: A) => R =
  wrap;
