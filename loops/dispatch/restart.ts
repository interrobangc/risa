// A dispatcher stopped and another started in its place (cut from main.ts, RISA-5075): through the service when
// it is installed, else as a detached process.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, statSync } from "node:fs";
import { toolCmd } from "../config/config.ts";
import { risaBin } from "../fleet/door.ts";
import { NO_HAND_OVER } from "../sessions/door.ts";
import { firstLine } from "../shared/first-line.ts";
import { sh } from "../shared/shell-word.ts";
import type { Asked } from "./args.ts";
import { nowOf } from "./cadence.ts";
import { HERE } from "./code-stamp.ts";
import * as dispatcherService from "./dispatcher-service.ts";
import { settle } from "./restart-left.ts";
import { keepIntent, signalIntent } from "./marks.ts";
import type { Log } from "./settings.ts";
import { everyOf, lockHolder, readState, stopHolder, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/**
 * How long a restart waits for the old dispatcher: it reads its TERM only between a tick's commands, and one
 * launch may take 120 s (RISA-5049: after 10 s it gave up, and the old one then ended with none after it).
 */
const RESTART_STOP_SECS = 180;
/** How long the old dispatcher may take from reading its TERM to its end. */
const ENDING_MS = RESTART_STOP_SECS * 1000;
/** How long a restart left to the old dispatcher is watched, so that it is sure to know whose TERM it got. */
const LEFT_WAIT_MS = 2_000;

/**
 * Settles restart ID with WAS, the dispatcher that outlasted the wait (restart-left.ts). "left": it starts again in
 * its own place once its tick ends, at EVERY when given; "gone": it has ended, and the caller starts one; "no": it is
 * of an older release, was told something else since, or hangs in its end.
 */
async function leaveTo(
  p: ReturnType<typeof pathsOf>,
  { was, id, every }: { was: number; id: string; every: number | null },
): Promise<"left" | "gone" | "no"> {
  const { code } = readState(p.state);
  if (code?.pid !== was || !code.startsAgain) return "no";
  const ending = settle(p.loops, id, { by: "left", every }).by === "ending";
  const goneWithin = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (lockHolder(p.lock) !== was) return true;
      await new Promise((res) => setTimeout(res, 100));
    }
    return lockHolder(p.lock) !== was;
  };
  if (await goneWithin(ending ? ENDING_MS : LEFT_WAIT_MS)) return "gone";
  if (ending) return "no";
  const now = readState(p.state);
  // Its new start clears the request: that is the restart done, by itself.
  if (now.code?.pid === was && now.code.at !== code.at) return "left";
  if (now.stopRequest) return now.stopRequest.id === id ? "left" : "no";
  // A write of its own that began before the request's took it out: without it, it would end as told by no one.
  updateState(p.state, (s) => void (s.stopRequest ??= { pid: was, by: "--restart", id }));
  // It may have read the state before this write, and ended.
  return (await goneWithin(LEFT_WAIT_MS)) ? "gone" : "left";
}

/**
 * A restart's first step: TERM the lock's holder and wait for it. One still in its tick is never killed, as it may be
 * landing or starting a session: the restart is left to it, and this exits 1. EVERY: the period asked for, null when
 * none was. UNSERVED: whether the service was to take over from a dispatcher that isn't its own. Its pid, or null.
 */
async function stopForRestart(
  p: ReturnType<typeof pathsOf>,
  every: number | null,
  unserved: (was: number) => boolean = () => false,
) {
  const was = lockHolder(p.lock);
  // The start its state names: another by the same pid may have dropped the TERM on its way, as it re-exec'd.
  const start = () => {
    const { code } = readState(p.state);
    return code?.pid === was ? code.at : null;
  };
  let id = randomUUID();
  const slow = setTimeout(
    () =>
      console.error(
        `${toolCmd.prd}: the dispatcher (pid ${was}) is mid-tick; waiting up to ${RESTART_STOP_SECS} s for it to stop`,
      ),
    10_000,
  );
  let stopped = !was;
  // Once more for a start since the TERM: that one stops at the next, or is mid-tick itself.
  for (let tries = 0; was && !stopped && tries < 2; tries++) {
    const at = start();
    id = randomUUID();
    stopped = await stopHolder(p, was, "--restart", RESTART_STOP_SECS, { id, moot: () => start() !== at });
    if (start() === at) break;
  }
  clearTimeout(slow);
  if (stopped) return was;
  const left = await leaveTo(p, { was: Number(was), id, every });
  if (left === "gone") return was;
  if (left === "left")
    try {
      // Its tick may end by an error, which never reads the TERM: the watchdog then reopens it.
      const intent = signalIntent("SIGTERM", "--restart", nowOf());
      if (intent) keepIntent(p.main, intent);
    } catch (e) {
      console.error(`${toolCmd.prd}: couldn't keep the dispatcher's intent to reopen: ${firstLine(e)}`);
    }
  const { busy } = readState(p.state);
  const on = busy ? `waiting on ${busy.what}` : "in its tick";
  console.error(
    left === "left"
      ? `${toolCmd.prd}: sent TERM to the dispatcher (pid ${was}), still ${on}; ${unserved(Number(was)) ? "the service wasn't loaded: run this again once that tick has ended" : "nothing more to do"}: it starts again by itself, under the same pid, once that tick ends`
      : `${toolCmd.prd}: sent TERM to the dispatcher (pid ${was}), still ${on}; none was started: run this again once it has exited`,
  );
  return process.exit(1);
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
 * --restart (and a plain start) with the service installed: rewrite the unit when --every
 * changed (before the stop, so a failure stops nothing and a restart left to the old one has
 * it too), stop the holder as --stop does, clear the stop mark and record the stopped pid (the
 * service's start reads it as --restarted, so keep-alive stops are kept), then unload and load it (the holder is gone, so the unload TERMs nothing; the load starts the
 * unit on its current file) and wait for the new lock holder. Takes no lock itself.
 */
export async function restartThroughService(
  p: ReturnType<typeof pathsOf>,
  o: Pick<Asked, "every" | "everySet" | "restarted">,
  log: Log,
) {
  let every = dispatcherService.unitEvery();
  if (o.everySet && o.every !== every) {
    try {
      dispatcherService.write(p.main, { every: o.every });
    } catch (e) {
      console.error(
        `${toolCmd.prd}: couldn't write the dispatcher service, so nothing was stopped: ${firstLine(e)}`,
      );
      process.exit(1);
    }
    every = o.every;
  }
  const was = await stopForRestart(
    p,
    o.everySet ? o.every : null,
    (holder) => dispatcherService.pid() !== holder,
  );
  const from = was ?? (o.restarted && Number(o.restarted) > 0 ? Number(o.restarted) : null);
  const before = readState(p.state).restartedFrom ?? null;
  updateState(p.state, (s) => {
    s.stopped = null;
    s.restartedFrom = from;
  });
  try {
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
  const was = await stopForRestart(p, o.everySet ? o.every : null);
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
