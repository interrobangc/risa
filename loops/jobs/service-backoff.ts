// Crash-loop backoff for a service's wrapper (the services-2 PRD, _Backoff_): the
// host restarts a crashed service after its throttle (10 s) forever, so the wrapper
// (service-run.sh) keeps the start times of the last minutes in the state file and,
// at `starts` or more starts in `windowMinutes`, sleeps before running the command:
// `firstWaitSeconds`, doubling with each further start, capped at `maxWaitSeconds`
// (the jobs.serviceRestart settings, settings.json).
//
// - nextDelay(starts, now, policy): the delay in seconds before this start (0 when none).
// - recordStart(state, now, policy): the state with now appended to `starts`, pruned.
//
// CLI, as the wrapper runs it before its prechecks:
//
//   node service-backoff.ts record <state file> <the service's folder>
//
// reads the state file (missing or bad is {}), records this start, sets `backoffUntil`
// (epoch ms) when the delay is above 0 (else drops it), writes the file atomically, and
// prints two lines: the delay in seconds, then `starts` as JSON (the wrapper's later
// state writes keep it).
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { settingOf } from "../config/setting.ts";

/** How long a start is kept in the state file at least, in ms (the window, when that is longer). */
export const KEEP_MS = 10 * 60 * 1000;

/** When a service that keeps starting waits, and for how long. */
export type Policy = {
  starts: number;
  windowMinutes: number;
  firstWaitSeconds: number;
  maxWaitSeconds: number;
};

/** The policy of a service run in DIR: its settings. */
export function policyOf(env: Record<string, string | undefined>, dir: string): Policy {
  const of = (key: keyof Policy) => settingOf(`jobs.serviceRestart.${key}`, env, dir);
  return {
    starts: of("starts"),
    windowMinutes: of("windowMinutes"),
    firstWaitSeconds: of("firstWaitSeconds"),
    maxWaitSeconds: of("maxWaitSeconds"),
  };
}

const windowMs = (policy: Policy) => policy.windowMinutes * 60 * 1000;

/**
 * The delay in seconds before a start, given STARTS (epoch ms, this one included) at NOW: 0 under
 * the policy's `starts` in its window, otherwise its first wait doubled per further start, capped.
 */
export function nextDelay(starts: number[], now: number, policy: Policy) {
  const n = starts.filter((t) => now - t < windowMs(policy) && t <= now).length;
  if (n < policy.starts) return 0;
  return Math.min(policy.firstWaitSeconds * 2 ** (n - policy.starts), policy.maxWaitSeconds);
}

/**
 * STATE with NOW appended to its `starts`, and the starts past their keep dropped.
 * Starts that aren't numbers are dropped too. STATE is not changed.
 */
export function recordStart(state: Record<string, unknown>, now: number, policy: Policy) {
  const keep = Math.max(KEEP_MS, windowMs(policy));
  const prior = Array.isArray(state.starts) ? state.starts : [];
  const starts = prior.filter((t: unknown) => typeof t === "number" && Number.isFinite(t) && now - t < keep);
  return { ...state, starts: [...starts, now] };
}

/** The files whose failed read was said: once per process. */
const said = new Set<string>();

/** The state file's object, or {} when it is missing or unreadable. */
function readState(file: string) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`service-backoff: reading ${file} failed: ${message}`);
    }
    return {};
  }
}

/**
 * The CLI's `record`: records a start in FILE and returns its delay and starts.
 */
export function record(file: string, policy: Policy, now: number = Date.now()) {
  const state: Record<string, unknown> = recordStart(readState(file), now, policy);
  const starts = state.starts as number[];
  const delay = nextDelay(starts, now, policy);
  if (delay > 0) state.backoffUntil = now + delay * 1000;
  else delete state.backoffUntil;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, file);
  return { delay, starts };
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

if (isMain()) {
  const [cmd, file, dir] = process.argv.slice(2);
  if (cmd !== "record" || !file || !dir) {
    process.stderr.write("usage: service-backoff.ts record <state file> <the service's folder>\n");
    process.exit(2);
  }
  const { delay, starts } = record(file, policyOf(process.env, dir));
  process.stdout.write(`${delay}\n${JSON.stringify(starts)}\n`);
}
