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
import { HubDown } from "../store/hub-db.mjs";

/** The waits between tries, in seconds. */
export const RETRY_DELAYS = [5, 10, 20, 40];
/** The whole retry's bound, in ms: no try starts past it. */
export const RETRY_BUDGET_MS = 120_000;

const CONNECT =
  /CONNECT_TIMEOUT|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|took over \d+ s/;

/** Whether E is a failure to reach the hub (never a query error or an old schema). */
export const connectFailure = (e: unknown) =>
  (e instanceof HubDown || (e as any)?.name === "HubDown") && CONNECT.test(String((e as any)?.message ?? ""));

/** Waits MS, blocking: the callers are one-shot commands. */
export const sleepSync = (ms: number) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export type RetryOpts = {
  what?: string;
  log?: (line: string) => void;
  sleep?: (ms: number) => void;
  now?: () => number;
  delays?: number[];
  budgetMs?: number;
};

/** FN's answer, retried while it fails to connect. */
export function retryConnect<T>(fn: () => T, opts: RetryOpts = {}): T {
  const {
    what = "the hub",
    log = (line: string) => void process.stderr.write(`${line}\n`),
    sleep = sleepSync,
    now = Date.now,
    delays = RETRY_DELAYS,
    budgetMs = RETRY_BUDGET_MS,
  } = opts;
  const start = now();
  /** The wait before try I+1 after E, or null to give up. */
  const next = (e: unknown, i: number) => {
    if (!connectFailure(e) || i >= delays.length) return null;
    const ms = delays[i] * 1000;
    if (now() - start + ms > budgetMs) return null;
    const why = e instanceof Error ? e.message : String(e);
    log(
      `${what} didn't answer (${why}): trying again in ${delays[i]} s (retry ${i + 1} of ${delays.length})`,
    );
    return ms;
  };
  const attempt = (i: number): T => {
    let r: T;
    try {
      r = fn();
    } catch (e) {
      const ms = next(e, i);
      if (ms == null) throw e;
      sleep(ms);
      return attempt(i + 1);
    }
    if (r && typeof (r as any).then === "function")
      return (r as any).then(undefined, (e: unknown) => {
        const ms = next(e, i);
        if (ms == null) throw e;
        sleep(ms);
        return attempt(i + 1);
      });
    return r;
  };
  return attempt(0);
}

/** CALL with each call retried while it fails to connect. */
export const withRetry =
  <A extends any[], R>(call: (...args: A) => R, opts: RetryOpts = {}) =>
  (...args: A): R =>
    retryConnect(() => call(...args), opts);
