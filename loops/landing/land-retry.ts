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
//   node commands/land-start-front.ts retries <branch>
//     land.sh, right after its land-start: two or more failed attempts signal
//     `land-retry:<last step>` (source `land`), its what naming only that step, the
//     evidence the count and each attempt's step and exit.
//   node commands/land-start-front.ts rescue <command> [--evidence "<text>"]
//     land.sh's `--resume` (land-resume); finish.ts's acting CLI runs recordRescue
//     (finish) itself.
//
// Both always exit 0, as a signal never fails its caller. The run log is RISA_RUN_LOG,
// else the one in --loops <folder>, else the main checkout's.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { checkoutRoot } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { mainOf } from "../config/machine.ts";
import { readRunLog, appendEvent } from "./run-log.ts";
import { rescueDue } from "../attention/door.ts";

/** What sends a signal: attention's, its ports handed in by the caller. */
export type Report = (
  signal: { source: string; key: string; kind: string; what: string; evidence: string | null },
  opts: { env: Record<string, string | undefined>; cwd: string; now: number },
) => { outcome: string; lines: string[] } | null;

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

/** The run log for ENV from CWD: RISA_RUN_LOG, else the one in LOOPS when given, else the main checkout's (as lib.sh's run_log and report.ts read it). */
function logOf(env: Record<string, string | undefined>, cwd: string, loops?: string): string | null {
  if (env.RISA_RUN_LOG) return env.RISA_RUN_LOG;
  if (loops) return runLogIn(env, loops);
  const top = checkoutRoot(cwd);
  return top ? runLogIn(env, join(mainOf(top) ?? top, ".loops")) : null;
}

/**
 * Record a rescue by COMMAND in LOG, and signal it when due. Never throws; returns the
 * signal's outcome, or null when none was due (or the record failed).
 */
export function recordRescue(
  command: string,
  report: Report,
  {
    log,
    evidence = null,
    loops,
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
  }: {
    log?: string;
    evidence?: string | null;
    /** the .loops folder whose log it is */
    loops?: string;
    env?: Record<string, string | undefined>;
    cwd?: string;
    now?: number;
  } = {},
) {
  try {
    const file = log ?? logOf(env, cwd, loops);
    if (!file) return null;
    const fields = evidence ? { command, evidence } : { command };
    if (!appendEvent(file, "rescue", fields, { now: new Date(now) })) return null;
    if (!rescueDue(readRunLog(file), command, now)) return null;
    return report(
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
  report: Report,
  {
    loops,
    env = process.env,
    cwd = process.cwd(),
    now = Date.now(),
  }: { loops?: string; env?: Record<string, string | undefined>; cwd?: string; now?: number } = {},
) {
  try {
    const file = logOf(env, cwd, loops);
    if (!file) return null;
    const signal = retrySignal(landRetries(readRunLog(file), branch), branch);
    if (!signal) return null;
    return report(signal, { env: { ...env, RISA_RUN_LOG: file }, cwd, now });
  } catch (e) {
    console.error(`land-retry: couldn't signal ${branch}'s retries: ${(e as Error).message}`);
    return null;
  }
}

/** The front that hands these their report, started as this file's program was: the way in of a land.sh already running. */
export function startFront(args: string[]): void {
  const front = join(import.meta.dirname, "../commands/land-start-front.ts");
  const ran = spawnSync(process.execPath, [...TS_HOOK_ARGS, front, ...args], { stdio: "inherit" });
  if (ran.status === null)
    console.error(`land-start: ${front} didn't finish: ${ran.error?.message ?? `ended by ${ran.signal}`}`);
  process.exitCode = ran.status ?? 2;
}

if (isMain(import.meta.url)) startFront(process.argv.slice(2));
