#!/usr/bin/env node
// Retried landings and repeated rescues report themselves (self-healing): two signals
// (signal.ts) read from the run log.
//
//   - landRetries(events, branch): pure; BRANCH's failed attempts since its last
//     landing: its `land-end` events with `landed` false and a `step` (the landing
//     journal's step at exit, land.sh), after its last one with `landed` true. A refusal
//     before the journal (a stale skeptic, a failing gate: no step) is the work's fault,
//     not the machinery's, and doesn't count.
//   - recordRescue(command, { log, evidence }): appends a `rescue` event (command,
//     evidence) and, when signal.ts's rescueDue says so (the third of COMMAND in 7
//     days), signals `rescue:<command>` as an inefficiency. Never throws.
//
//   node landing/land-retry.ts retries <branch>
//     land.sh, right after its land-start: two or more failed attempts signal
//     `land-retry:<last step>` (source `land`), its what naming only that step, the
//     evidence the count and each attempt's step and exit.
//   node landing/land-retry.ts rescue <command> [--evidence "<text>"]
//     land.sh's `--resume` (land-resume); finish.ts's acting CLI runs recordRescue
//     (finish) itself.
//
// Both always exit 0, as a signal never fails its caller. The run log is RISA_RUN_LOG,
// else the one in --loops <folder>, else the main checkout's.
import { join } from "node:path";
import { checkoutRoot } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { mainOf } from "../config/machine.ts";
import { readRunLog, appendEvent } from "./run-log.ts";
import { rescueDue } from "../attention/door.ts";
import { signalReport } from "../commands/report-facts.ts";

/** Failed attempts that make a landing's start a signal. */
export const RETRY_DUE_AT = 2;

/** A failed landing attempt: the journal step it stopped at, its exit and its time. */
export type Attempt = { step: string; exit: number | null; time: string };

/**
 * BRANCH's failed landing attempts that reached a journal step, since its last landing,
 * oldest first. EVENTS are the run log's events, in order.
 */
export function landRetries(events: Record<string, any>[], branch: string): Attempt[] {
  let out: Attempt[] = [];
  for (const e of events) {
    if (e?.kind !== "land-end" || e.branch !== branch) continue;
    if (e.landed === true) out = [];
    else if (typeof e.step === "string" && e.step.trim())
      out.push({ step: e.step.trim(), exit: Number.isFinite(e.exit) ? e.exit : null, time: e.time });
  }
  return out;
}

/**
 * The signal for BRANCH's ATTEMPTS, or null under RETRY_DUE_AT. Its what names only the
 * last step, so it stays the same as attempts at that step pile up and report.ts's
 * reportHash dedupes it (once a day per release, RISA-1792); the count and each
 * attempt's step and exit go in the evidence.
 */
export function retrySignal(attempts: ReturnType<typeof landRetries>, branch: string) {
  if (attempts.length < RETRY_DUE_AT) return null;
  const last = attempts[attempts.length - 1];
  const each = attempts.map((a) => `${a.step} (exit ${a.exit ?? "?"})`).join(", ");
  return {
    source: "land",
    key: `land-retry:${last.step}`,
    kind: "fault",
    what: `a landing started after repeated failed attempts on its branch, the last stopped at its ${last.step} step`,
    evidence: `${branch}: ${attempts.length} failed attempts since its last landing, stopped at ${each}`,
  };
}

/** The run log for ENV from CWD: RISA_RUN_LOG, else the main checkout's (as lib.sh's run_log and report.ts read it). */
function logOf(env: Record<string, string | undefined>, cwd: string): string | null {
  if (env.RISA_RUN_LOG) return env.RISA_RUN_LOG;
  const top = checkoutRoot(cwd);
  return top ? runLogIn(env, join(mainOf(top) ?? top, ".loops")) : null;
}

/**
 * Record a rescue by COMMAND in LOG, and signal it when due. Never throws; returns the
 * signal's outcome, or null when none was due (or the record failed).
 */
export function recordRescue(
  command: string,
  {
    log,
    evidence = null,
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
  }: {
    log?: string;
    evidence?: string | null;
    env?: Record<string, string | undefined>;
    cwd?: string;
    now?: number;
  } = {},
) {
  try {
    const file = log ?? logOf(env, cwd);
    if (!file) return null;
    const fields = evidence ? { command, evidence } : { command };
    if (!appendEvent(file, "rescue", fields, { now: new Date(now) })) return null;
    if (!rescueDue(readRunLog(file), command, now)) return null;
    return signalReport(
      {
        source: "rescue",
        key: `rescue:${command}`,
        kind: "inefficiency",
        what: `${command} rescued by hand 3 times in 7 days`,
        evidence,
      },
      { env: { ...env, RISA_RUN_LOG: file }, cwd, now },
    );
  } catch (e) {
    console.error(`land-retry: couldn't record the ${command} rescue: ${(e as Error).message}`);
    return null;
  }
}

/** `retries <branch>`: signal BRANCH's failed attempts when due. Never throws. */
export function signalRetries(
  branch: string,
  {
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
  }: { env?: Record<string, string | undefined>; cwd?: string; now?: number } = {},
) {
  try {
    const file = logOf(env, cwd);
    if (!file) return null;
    const signal = retrySignal(landRetries(readRunLog(file), branch), branch);
    if (!signal) return null;
    return signalReport(signal, { env: { ...env, RISA_RUN_LOG: file }, cwd, now });
  } catch (e) {
    console.error(`land-retry: couldn't signal ${branch}'s retries: ${(e as Error).message}`);
    return null;
  }
}

const USAGE = 'usage: land-retry retries <branch> | rescue <command> [--evidence "<text>"]';

if (isMain(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf("--loops");
    if (at >= 0) process.env.RISA_RUN_LOG = runLogIn(process.env, args.splice(at, 2)[1] ?? ".loops");
    const [sub, name, ...rest] = args;
    let evidence: string | null = null;
    if (rest[0] === "--evidence" && rest.length === 2) evidence = rest[1];
    const ok = name?.trim() && (rest.length === 0 || evidence !== null);
    let r: { outcome: string; lines: string[] } | null = null;
    if (sub === "retries" && ok && !evidence) r = signalRetries(name);
    else if (sub === "rescue" && ok) r = recordRescue(name, { evidence });
    else console.error(USAGE);
    for (const line of r?.lines ?? []) console.log(line);
  } catch {
    // fallback: a signal never fails its caller
  }
  process.exit(0);
}
