// A dispatcher stopped and another started in its place (cut from main.ts, RISA-5075): through the service when
// it is installed, else as a detached process.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, statSync } from "node:fs";
import { toolCmd } from "../config/config.ts";
import { risaBin } from "../fleet/door.ts";
import { NO_HAND_OVER } from "../sessions/door.ts";
import { firstLine } from "../shared/first-line.ts";
import { sh } from "../shared/shell-word.ts";
import type { Asked } from "./args.ts";
import { nowOf } from "./cadence.ts";
import { HERE } from "./code-stamp.ts";
import { isStuck, staleLimitS, stopPid, tickAgeS } from "./dispatch-tick.ts";
import * as dispatcherService from "./dispatcher-service.ts";
import type { Log } from "./settings.ts";
import { everyOf, lockHolder, readState, stopHolder, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/**
 * How long a restart waits for the old dispatcher: it reads its TERM only between a tick's commands, and one
 * launch may take 120 s (RISA-5049: after 10 s it gave up, and the old one then ended with none after it).
 */
const RESTART_STOP_SECS = 180;

/** What a dispatcher that hasn't gone is waiting on, and what to do. */
export function stillThere(pid: number, state: { busy?: { what: string } }, limitS: number) {
  const on = state.busy ? `waiting on ${state.busy.what}` : "mid-tick";
  return `sent TERM to the dispatcher (pid ${pid}), which is still ${on}, so none was started: it goes when that ends. Run this again then; once it hasn't ticked for ${limitS / 60} min, this ends it by force`;
}

/** A restart's first step: TERM the lock's holder and wait for it, and KILL one that is stuck; another that won't go exits 1. Its pid, or null. */
async function stopForRestart(p: ReturnType<typeof pathsOf>) {
  const was = lockHolder(p.lock);
  const slow = setTimeout(
    () =>
      console.error(
        `${toolCmd.prd}: the dispatcher (pid ${was}) is mid-tick; waiting up to ${RESTART_STOP_SECS} s for it to stop`,
      ),
    10_000,
  );
  let stopped = !was || (await stopHolder(p, was, "--restart", RESTART_STOP_SECS));
  clearTimeout(slow);
  // One stuck in a call never reads its TERM (RISA-5585).
  if (was && !stopped && isStuck(true, tickAgeS(readState(p.state), Date.now(), was), staleLimitS()))
    stopped = await stopPid(was);
  if (!stopped) {
    console.error(`${toolCmd.prd}: ${stillThere(Number(was), readState(p.state), staleLimitS())}`);
    process.exit(1);
  }
  return was;
}

/**
 * A restart's last step: wait RISA_DISPATCH_START_SECS (60) for a new lock holder (not WAS)
 * whose start the state records. None in time exits 1, naming WHAT was started.
 */
async function newHolder(
  p: ReturnType<typeof pathsOf>,
  was: number | null,
  what: string,
  gone: () => string | null = () => null,
) {
  const limit = Number(process.env.RISA_DISPATCH_START_SECS || 60) * 1000;
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const pid = lockHolder(p.lock);
    const code = readState(p.state).code;
    if (pid && pid !== was && code?.pid === pid) return { pid, hash: code.hash };
    // The started process is gone without a start: no lock is coming, so say so now (RISA-4113).
    const died = gone();
    if (died) {
      console.error(`${toolCmd.prd}: ${died}`);
      return process.exit(1);
    }
    await new Promise((res) => setTimeout(res, 100));
  }
  console.error(
    `${toolCmd.prd}: the new dispatcher didn't take its lock within ${limit / 1000}s (${what}); its output is in ${p.log}`,
  );
  return process.exit(1);
}

/** The last error-like line LOG gained past byte FROM, or null (RISA-4113). */
function lastErrorLine(log: string, from: number) {
  let text: string;
  try {
    text = readFileSync(log).subarray(from).toString("utf8");
  } catch {
    // fallback: no log to read: the error names the log file alone
    return null;
  }
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const errors = lines.filter((l) => /error|fail|couldn't|cannot|can't|not found|stopped \(/i.test(l));
  return errors.at(-1) ?? null;
}

/**
 * --restart (and a plain start) with the service installed: stop the holder as --stop does,
 * clear the stop mark and record the stopped pid (the service's start reads it as
 * --restarted, so keep-alive stops are kept), rewrite the unit when --every changed, then
 * unload and load it (the holder is gone, so the unload TERMs nothing; the load starts the
 * unit on its current file) and wait for the new lock holder. Takes no lock itself.
 */
export async function restartThroughService(
  p: ReturnType<typeof pathsOf>,
  o: Pick<Asked, "every" | "everySet" | "restarted">,
  log: Log,
) {
  const was = await stopForRestart(p);
  const from = was ?? (o.restarted && Number(o.restarted) > 0 ? Number(o.restarted) : null);
  const before = readState(p.state).restartedFrom ?? null;
  updateState(p.state, (s) => {
    s.stopped = null;
    s.restartedFrom = from;
  });
  let every = dispatcherService.unitEvery();
  try {
    if (o.everySet && o.every !== every) {
      dispatcherService.write(p.main, { every: o.every });
      every = o.every;
    }
    dispatcherService.reload();
  } catch (e) {
    // The mark is for the start this hands keep-alive stops to; none came, so put it back.
    updateState(p.state, (s) => {
      s.restartedFrom = before;
    });
    console.error(`${toolCmd.prd}: couldn't start the dispatcher service: ${firstLine(e)}`);
    process.exit(1);
  }
  const now = await newHolder(p, was, "the service was reloaded");
  log(
    [`restart: pid ${was ?? "none"} -> ${now.pid} through the service, code ${now.hash ?? "unknown"}`],
    nowOf(),
  );
  console.log(
    `Restarted the dispatcher through its service: pid ${was ?? "none"} -> ${now.pid}, code ${now.hash ?? "unknown"} (every ${every ?? "?"}s${from ? ", keep-alive kept" : ""}).`,
  );
}

/**
 * LINE run detached for MAIN, its output in LOG: a node process, it needs no terminal. Hands back how it
 * ended, null while it runs.
 */
function startDetached(line: string, main: string, log: string): () => string | null {
  let exited: string | null = null;
  const out = openSync(log, "a");
  const child = spawn("bash", ["-c", line], {
    cwd: main,
    detached: true,
    // The caller's mark is this restart's alone: the sessions it opens hand over (RISA-4701).
    env: { ...process.env, [NO_HAND_OVER]: undefined },
    stdio: ["ignore", out, out],
  });
  child.on("exit", (code: number | null, sig: NodeJS.Signals | null) => {
    exited = sig ? `signal ${sig}` : `code ${code}`;
  });
  child.on("error", (e: Error) => {
    exited = `error: ${e.message}`;
  });
  child.unref();
  closeSync(out);
  return () => exited;
}

/** --restart with no service installed: stop the holder as --stop does, then start one that keeps its --every. */
export async function restartLoose(
  p: ReturnType<typeof pathsOf>,
  o: Pick<Asked, "every" | "everySet">,
  log: Log,
) {
  const held = lockHolder(p.lock);
  const every = o.everySet ? o.every : (held && everyOf(held, readState(p.state))) || 60;
  const was = await stopForRestart(p);
  // Through the tool's command, so the new one runs the release it points to now.
  // The watchdog's PATH may hold no `risa`: for risa itself, this release's absolute bin/risa
  // (the project's pin still applies); another tool command runs as it is.
  const cmd = toolCmd.prd === "risa" ? sh(risaBin(HERE)) : toolCmd.prd;
  const line = `cd ${sh(p.main)} && ${cmd} dispatch --every ${every}${was ? ` --restarted ${was}` : ""}`;
  const from = existsSync(p.log) ? statSync(p.log).size : 0;
  let exited: () => string | null;
  try {
    exited = startDetached(line, p.main, p.log);
  } catch (e) {
    console.error(`${toolCmd.prd}: couldn't start the dispatcher: ${(e as Error).message}`);
    return process.exit(1);
  }
  // Its exit before it holds the lock ends the wait at once, naming the log (RISA-4113).
  const now = await newHolder(p, was, "it was started", () => {
    const how = exited();
    if (how === null) return null;
    const last = lastErrorLine(p.log, from);
    return `the new dispatcher exited (${how}) before taking its lock; its reason is in ${p.log}${last ? `: ${last}` : ""}`;
  });
  log([`restart: pid ${was ?? "none"} -> ${now.pid}, code ${now.hash ?? "unknown"}`], nowOf());
  console.log(
    `Restarted the dispatcher: pid ${was ?? "none"} -> ${now.pid}, code ${now.hash ?? "unknown"} (every ${every}s${was ? ", keep-alive kept" : ""}).`,
  );
}
