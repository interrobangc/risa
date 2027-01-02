#!/usr/bin/env node
// watchdog: decide whether the machine needs `recover`, and
// run it unattended when it does. The LaunchAgent or systemd units (`autostart
// install`) run it at login and every five minutes from the main checkout.
//
//   node watchdog.ts [--main DIR]             decide; on `recover`, run
//                                             commands/recover.sh --unattended, then
//                                             record the attempt
//   node watchdog.ts --dry-run [--json]       only the decision and its reason
//
// This file is the command: its arguments, then the acts in their order (`main`). The rules are in
// watchdog-rules.ts, what they read in watchdog-facts.ts and marks.ts, the cap's ask in watchdog-cap.ts, the
// notices and the pause in watchdog-notices.ts.
//
// `decide` is pure: the facts (the last boot, the down record and its time, the
// stay-down mark, the session records, the dispatcher's lock and pause, a kept
// dispatcher intent, a running recover, the usage reading, the last attempts)
// in, `recover` or `nothing` and a reason out. It acts only on evidence of a
// crash or a reboot:
//   - a down record older than the last boot (down, then a restart);
//   - the dispatcher's lock with its pid gone, or its kept intent to reopen (recover's, a
//     stuck one's below, or one a dispatcher keeps when a signal with no stop request ends
//     it, or a `dispatch --restart`'s stop does, so a successor that never starts is
//     reopened: signalIntent, RISA-3416, RISA-4204; the recover's line names its why);
//   - the dispatcher's lock with its pid alive but its last tick (.dispatch.json
//     lastTickAt) older than the stale limit (dispatch/dispatch-tick.ts, RISA_DISPATCH_STALE):
//     stuck (RISA-1461). Its recover first keeps the intent to reopen, then stops the
//     stuck one (TERM, KILL after the grace: stopPid), and runs recover only once it's
//     gone, so there are never two; an unknown tick age is never stuck;
//   - a hand-opened orchestrator or planner record with no end and its pid gone,
//     started after the last good recover (an older one is history the last
//     recover already saw; a managed one is the dispatcher's to reopen).
// A deliberate stop wins: `down --stay` (.loops/.stay-down.json), a
// paused dispatcher, a down record with no reboot since, or a clean
// `dispatch --stop` (its lock gone) leave everything alone. So does a usage
// reading that says limited (a recover would open sessions that spend): the
// drain's own rule (scheduling's readDrain, probeAllowed), so the watchdog and the
// dispatcher never disagree. And a recover already running.
//
// A failed recover backs off (10, 20, then every 30 minutes) and only the first
// failure of an incident files recover's report (RISA_RECOVER_REPORT=off for
// the rest); a healthy tick or a good recover ends the incident. While the machine's incident
// record is open (incident.ts quiet: ~/.risa/incident.json), no recover reports at all: the
// leader's incident tick, run after its sweep, files one report for the machine (RISA-4351); a
// working repo's recover with its dispatcher down reports anything but the dispatcher. recover exiting
// 75 means another one runs: no failure.
//
// The restart cap: every recover it runs, good or failed, is a dispatcher restart (`restarts`,
// the last CAP_WINDOW_MIN kept). At CAP_RESTARTS in the window it decides `capped` instead of
// `recover`: the first capped tick files one ask (--waits, RESTART_IT / LEAVE_DOWN, its session
// CAP_SESSION, one of the dispatcher's own: no skeptic) and keeps its id (`capAsk`); later ticks
// read its answer without waiting (capStep). RESTART_IT clears the window and recovers; LEAVE_DOWN
// is one line, then nothing. A dispatcher seen running clears the ask only: restarts leave the
// window by age alone, so one that restarts and dies minutes later still reaches the cap. A
// recover or dispatcher start by hand is never blocked. State: .loops/.watchdog.json. It prints
// a line only when its decision changes (launchd's log, .loops/.watchdog.log),
// and it never fails: a reading or write that breaks is logged and it exits 0.
// After deciding, unless --dry-run, it retires the reports the state has moved past
// (retireReports: the asks tidy with the trunk check, RISA-1502), logging a count when
// it retires any; a failed tidy is one line. Then, with the machine config's
// `usage.notice` set, it tells the user of each account and window at or over a line of its
// (tellUsageNotices: usage-notice.ts, RISA-1503), once per line and window's reset time, filed as a
// phone notice and a report, and marked on the hub (kind `usage-notice`); a down hub, or any failure, is
// one line and tells nothing that tick. After deciding, it runs the hub outage check
// (store/hub-outage.ts check, RISA-1460): a raise or a clear is one line, an error one line.
// Before deciding, unless --dry-run, it makes sure of the state tender
// (fleet's ensureTender), of the courier's unit (ensureCourier) and of the preview server's
// (ensurePreview), and prints a line when it starts, replaces or fails to start one. Then it brings the machine's copy of the project's pause in
// line with the hub's (syncHubPause), so `decide` reads a resume or a pause given on another
// machine; a failure is one line, and the copy stands.
//
// Env: the drain's (RISA_USAGE_STOP, RISA_USAGE_DRAIN, over the machine config's `usage`
// lines; RISA_USAGE_WATCH, RISA_USAGE_STALE_MIN: scheduling's),
// RISA_BOOT_TIME (tests: the last boot, epoch seconds), RISA_CLOCK_FILE
// (tests: the current epoch second), RISA_RECOVER_BIN (tests: commands/recover.sh),
// RISA_SESSIONS_DIR, RISA_USAGE_DIR, RISA_ASKS_DIR, RISA_ASK_REPORT_DAYS,
// RISA_ASK_ARCHIVE_DAYS (the tidy's), RISA_STATE_TENDER (off: no state tender), RISA_COURIER (off: no courier),
// RISA_DISPATCH_STALE and RISA_DISPATCH_STOP_SECS (dispatch/dispatch-tick.ts).
import { execFileSync, spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { dropSeatLaunch } from "../store/seat-launch.ts";
import { liveMainRefusal } from "./live-main.ts";
import { startOf, stopPid } from "./dispatch-tick.ts";
import { pathsOf } from "./lock-holder.ts";
import { keepIntent, stamp, writeWatchdogState } from "./marks.ts";
import { capAskerOf, capTick } from "./watchdog-cap.ts";
import { collect, nowOf } from "./watchdog-facts.ts";
import { retireReports, syncHubPause, tellUsageNotices } from "./watchdog-notices.ts";
import { decide, failedLinesOf, nextState } from "./watchdog-rules.ts";
import type { Decision, WatchdogFacts, WatchdogState } from "./watchdog-rules.ts";

const here = dirname(fileURLToPath(import.meta.url));
/** One run on MAIN: its environment, and a line of its log. */
type Run = { main: string; env: NodeJS.ProcessEnv; log: (line: string) => void };
const runOn = (main: string, env: NodeJS.ProcessEnv): Run => ({
  main,
  env,
  log: (line) => console.log(`${stamp(nowOf(env))} ${line}`),
});
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The command's arguments; a bad one ends the run with exit 2, and --help with its line. */
function argsOf(argv: string[]) {
  const o = { main: "", dry: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--main") o.main = argv[++i] ?? "";
    else if (a === "--dry-run" || a === "-n") o.dry = true;
    else if (a === "--json") o.json = true;
    else if (a === "-h" || a === "--help") {
      console.log(
        `${toolCmd.prd} watchdog [--dry-run [--json]]: recover after a reboot or crash (autostart runs it)`,
      );
      return null;
    } else {
      console.error(`watchdog: unknown argument ${a} (--dry-run, --json)`);
      process.exit(2);
    }
  }
  if (!o.main) o.main = process.env.RISA_MAIN ?? "";
  if (!o.main)
    o.main = execFileSync("git", ["-C", here, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
  return o;
}

/** The state tender, whatever this run decides; its failure never fails the watchdog. */
async function keepTender({ main, env, log }: Run) {
  const { ensureTender } = await import("../fleet/door.ts");
  const entry = fileURLToPath(new URL("../commands/state-tender.ts", import.meta.url));
  const t = await ensureTender({ main, entry, env });
  if (t.did === "started" || t.did === "replaced") log(`state tender ${t.did} (pid ${t.pid ?? "?"})`);
  else if (t.did === "waiting")
    log("state tender: the older one is still stopping; this release's starts once it has ended");
  else if (t.did === "failed") log(`state tender failed: ${t.message}`);
}

/** The machine's courier (phone chat), whatever this run decides; its failure never fails the watchdog. */
async function keepCourier({ main, env, log }: Run) {
  const { ensureCourier } = await import("../fleet/door.ts");
  const c = ensureCourier({ main, env });
  if (c.did === "started" || c.did === "replaced") log(`courier ${c.did}`);
  else if (c.did === "failed") log(`courier failed: ${c.message}`);
  const { followCourier } = await import("./courier-fault.ts");
  await followCourier({ main, env, log, now: nowOf(env), did: c.did, message: c.message });
}

/** The machine's preview server, whatever this run decides; its failure never fails the watchdog. */
async function keepPreview({ main, env, log }: Run) {
  const { ensurePreview } = await import("../fleet/door.ts");
  const { did, message } = ensurePreview({ main, env });
  if (did === "started" || did === "replaced") log(`preview server ${did}`);
  else if (did === "failed") log(`preview server failed: ${message}`);
}

/** The hub's pause, before the decision reads this machine's copy of it. */
async function followPause({ main, env, log }: Run) {
  try {
    for (const l of await syncHubPause(main, env)) log(l);
  } catch (e) {
    log(`pause: couldn't follow the hub's (${said(e)})`);
  }
}

/** The hub outage check (RISA-1460): a notice only, its result read for nothing but the log. */
async function checkHub({ env, log }: Run) {
  try {
    const { check } = await import("../store/hub-outage.ts");
    const o = check({ env, now: nowOf(env) });
    if (o.raised)
      log(`hub: down since ${o.state?.since}, ${o.state?.failures} checks failed: starts and landings wait`);
    if (o.cleared) log("hub: back");
  } catch (e) {
    log(`hub: couldn't check (${said(e)})`);
  }
}

/** The asks tidy (RISA-1502); its failure is one line and never stops the recover decision. */
async function tidyReports({ main, env, log }: Run) {
  try {
    const n = await retireReports(main, env);
    if (n) log(`asks: ${n} reports retired`);
  } catch (e) {
    log(`couldn't tidy the asks: ${said(e)}`);
  }
}

/** The usage notice (RISA-1503); a down hub or any failure is one line and tells nothing. */
async function tellUsage({ main, env, log }: Run) {
  try {
    const told = await tellUsageNotices(main, env);
    for (const n of told ?? []) log(`usage notice: ${n.account} ${n.window} at ${Math.round(n.percent)}%`);
  } catch (e) {
    log(`usage notice: nothing told this tick (${said(e)})`);
  }
}

/**
 * A stuck dispatcher (its pid, and its start as it was SEEN stuck): keep the intent to reopen (recover's own file), then stop it, so recover
 * reopens one and there are never two. False when either fails: a failed recover.
 */
async function stopStuck({ main, env, log }: Run, pid: number, seen: string | null): Promise<boolean> {
  try {
    keepIntent(main, { at: stamp(nowOf(env)), why: "the watchdog stopped a stuck dispatcher" });
  } catch (e) {
    log(`couldn't keep the dispatcher's intent: ${said(e)}`);
    return false;
  }
  const gone = await stopPid(pid, { env, state: pathsOf(main).state, seen });
  log(gone ? `stopped the stuck dispatcher (pid ${pid})` : `the stuck dispatcher (pid ${pid}) didn't stop`);
  return gone;
}

/** Run recover, unattended: its exit, and its "Didn't recover" lines. */
async function runRecover({ main, env, log }: Run, act: Decision, facts: WatchdogFacts) {
  const recover = env.RISA_RECOVER_BIN || join(here, "..", "commands/recover.sh");
  // An open incident (RISA-4351) reports for the whole machine: this recover files none. One
  // whose dispatcher is down (a stale lock, a kept intent, a stuck one stopped) leaves the
  // dispatcher to the leader's tick, which opens an incident for it after this recover if need
  // be, and still reports any other failure (RISA_RECOVER_REPORT=dispatcher).
  const { quiet } = await import("./incident.ts");
  const down =
    act.stop !== undefined ||
    facts.dispatcher.lock === "stale" ||
    (Boolean(facts.intent) && facts.dispatcher.lock !== "live");
  const mode = act.report ? quiet({ env, now: nowOf(env), bootAt: facts.bootAt, main, down }) : "off";
  // stderr kept for the cap's ask (its "Didn't recover" lines) and passed on to the log.
  const r = spawnSync(recover, ["--unattended"], {
    cwd: main,
    stdio: ["ignore", "inherit", "pipe"],
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...env, ...(mode === "on" ? {} : { RISA_RECOVER_REPORT: mode }) },
  });
  if (r.stderr) process.stderr.write(r.stderr);
  const code = r.status ?? 1;
  log(
    `recover ${code === 0 ? "succeeded" : code === 75 ? "was already running" : `failed (exit ${code})${act.report ? "; reported" : "; already reported this incident"}`}`,
  );
  return { code, failed: failedLinesOf(r.stderr ?? "") };
}

/** Carry ACT out: the exit (null: no recover was due) and the failed lines. A stuck one that won't stop is a failed recover. */
async function recoverStep(
  run: Run,
  act: Decision,
  facts: WatchdogFacts,
  seen: string | null,
): Promise<{ code: number | null; failed: string[] }> {
  if (act.action !== "recover") return { code: null, failed: [] };
  if (act.stop && !(await stopStuck(run, act.stop, seen))) return { code: 1, failed: [] };
  return runRecover(run, act, facts);
}

/**
 * The machine sweep (RISA-4350), last, so its installs never hold back this project's own recover: the
 * leader keeps every working project's watchdog job; one line each, never a stop. Then the leader's
 * incident tick (RISA-4351): one report per incident, one alarm for what stays down; and the phone's (RISA-6312).
 */
async function sweepMachine({ main, env, log }: Run, bootAt: number | null) {
  const { sweepIfLeader } = await import("./machine-sweep.ts");
  if (sweepIfLeader({ main, env, out: log }) === null) return;
  const { tick } = await import("./incident.ts");
  await tick({ main, env, out: log, now: nowOf(env), bootAt });
  const { phoneTick } = await import("./phone-watch.ts");
  await phoneTick({ main, env, out: log, now: nowOf(env) });
}

async function main() {
  const o = argsOf(process.argv.slice(2));
  if (!o) return;
  const env = process.env;
  // What it starts outlives whoever ran it, and acts for no session.
  dropSeatLaunch(env);
  const live = o.dry ? null : liveMainRefusal("watchdog", o.main, env);
  if (live) {
    console.error(live);
    process.exit(1);
  }
  const run = runOn(o.main, env);
  if (!o.dry) {
    await keepTender(run);
    await keepCourier(run);
    await keepPreview(run);
    await followPause(run);
  }
  // Of the very read that tells whether it is stuck: one that starts again meanwhile isn't that one (RISA-5585).
  let seen: string | null = null;
  const facts = await collect(o.main, env, (ds) => (seen = startOf(ds)));
  const d = decide(facts);
  if (o.dry) {
    console.log(o.json ? JSON.stringify({ ...d, facts }, null, 2) : `${d.action}: ${d.reason}`);
    return;
  }
  const line = `${d.action}: ${d.reason}`;
  if (line !== facts.state.lastLine || d.action === "recover") console.log(`${stamp(facts.now)} ${line}`);
  await checkHub(run);
  await tidyReports(run);
  await tellUsage(run);
  // The restart cap: file its ask, or read its answer; "Restart it" recovers.
  const { state, act, lines } = await capTick(facts.state, d, {
    project: basename(o.main),
    now: nowOf(env),
    asker: () => capAskerOf(o.main, here, env),
  });
  for (const l of lines) run.log(l);
  const { code, failed } = await recoverStep(run, act, facts, seen);
  // Seen running: a live lock that isn't stuck (a stuck one's decision names it to stop).
  const running = facts.dispatcher.lock === "live" && d.stop === undefined;
  const next: WatchdogState = nextState(state, act, code, nowOf(env), { running, failed });
  writeWatchdogState(o.main, { ...next, lastLine: line });
  await sweepMachine(run, facts.bootAt);
}

if (isMain(import.meta.url)) {
  // Watching never hurts the work: a broken reading or write is one line, exit 0.
  main().catch((e) => {
    console.error(`watchdog: ${e instanceof Error ? e.message : String(e)}`);
  });
}
