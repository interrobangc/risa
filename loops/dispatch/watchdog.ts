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
// drain's own rule (drain-core.ts readDrain, probeAllowed), so the watchdog and the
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
// `usage.notice` set, it tells the user of each account and window at or over its line
// (tellUsageNotices: usage-notice.ts, RISA-1503), once per window's reset time, filed as a
// pushed notice and marked on the hub (kind `usage-notice`); a down hub, or any failure, is
// one line and tells nothing that tick. After deciding, it runs the hub outage check
// (store/hub-outage.ts check, RISA-1460): a raise or a clear is one line, an error one line.
// Before deciding, unless --dry-run, it makes sure of the state tender
// (fleet's ensureTender) and prints a line when it starts,
// replaces or fails to start one. Then it brings the machine's copy of the project's pause in
// line with the hub's (syncHubPause), so `decide` reads a resume or a pause given on another
// machine; a failure is one line, and the copy stands.
//
// Env: the drain's (RISA_USAGE_STOP, RISA_USAGE_DRAIN, over the machine config's `usage`
// lines; RISA_USAGE_WATCH, RISA_USAGE_STALE_MIN: drain-core.ts),
// RISA_BOOT_TIME (tests: the last boot, epoch seconds), RISA_CLOCK_FILE
// (tests: the current epoch second), RISA_RECOVER_BIN (tests: commands/recover.sh),
// RISA_SESSIONS_DIR, RISA_USAGE_DIR, RISA_ASKS_DIR, RISA_ASK_REPORT_DAYS,
// RISA_ASK_ARCHIVE_DAYS (the tidy's), RISA_STATE_TENDER (off: no state tender),
// RISA_DISPATCH_STALE and RISA_DISPATCH_STOP_SECS (dispatch/dispatch-tick.ts).
import { sessionsDirFor } from "../sessions/door.ts";
import { toolCmd } from "../config/config.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { probeAllowed, readDrain } from "./drain-core.ts";
import type { Drain } from "./drain-core.ts";
import { usageFolder } from "../usage/door.ts";
import type { Notice } from "../usage/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { liveMainRefusal } from "./base.ts";
import { STALE_S, isStuck, minutesOf, staleLimitS, stopPid, tickAgeS } from "./dispatch-tick.ts";
import { asksDirOf } from "../attention/door.ts";
import { HUB_RESUMED } from "./resume-line.ts";

const MIN_MS = 60_000;
/** Back-off after the nth failed recover, in minutes: 10, 20, then 30. */
export const BACKOFF_MAX_MIN = 30;
export const backoffMs = (failures: number) =>
  failures > 0 ? Math.min(5 * 2 ** failures, BACKOFF_MAX_MIN) * MIN_MS : 0;
/** The restart cap: this many dispatcher restarts within the window, then an ask. */
export const CAP_RESTARTS = 3;
export const CAP_WINDOW_MIN = 60;
/** The cap ask's options, and its asker (asks.ts DISPATCHER_SESSIONS: no skeptic). */
export const RESTART_IT = "Restart it";
export const LEAVE_DOWN = "Leave it down";
export const CAP_SESSION = "dispatch-watchdog";
/** The session kinds a recover brings back (the recovery agent reopens them). */
const RECOVERED_KINDS = new Set(["prd", "plan"]);

export type SessionFact = {
  name: string;
  kind?: string;
  managed?: boolean;
  started?: string;
  ended?: string;
  live: boolean;
};
export type WatchdogState = {
  since?: number;
  lastSuccess?: number;
  lastAttempt?: number;
  failures?: number;
  incident?: { since: number; reported: boolean } | null;
  lastLine?: string;
  /** each dispatcher restart's time (ISO), the last CAP_WINDOW_MIN */
  restarts?: string[];
  /** the cap's ask id, while one is open */
  capAsk?: string | null;
  /** LEAVE_DOWN was read and logged */
  capLeft?: boolean;
  /** the last failed recover's "Didn't recover" lines */
  lastFailed?: string[];
};
/** dispatcher.tickAge: its last tick's age in seconds (null: unknown); staleS: the stale limit */
export type WatchdogFacts = {
  now: number;
  bootAt: number | null;
  stayDown: { at?: string; why?: string } | null;
  downRecord: { at?: string } | null;
  dispatcher: {
    lock: "none" | "live" | "stale";
    pid: number | null;
    paused: { at?: string; why?: string } | null;
    tickAge?: number | null;
    staleS?: number;
  };
  intent: boolean;
  /** the kept intent's why (a signal's names it) */
  intentWhy?: string | null;
  recover: { running: boolean; pid: number | null };
  sessions: SessionFact[];
  usage: { limited: boolean; why: string };
  state: WatchdogState;
};
/** stop: a stuck dispatcher's pid, stopped before recover runs (capped: before a recover the user allows) */
export type Decision = {
  action: "recover" | "capped" | "nothing";
  reason: string;
  report?: boolean;
  healthy?: boolean;
  stop?: number;
};

const ms = (v: unknown) => {
  const t = typeof v === "number" ? v : Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : null;
};
const hhmm = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + "Z";

/** The restarts still within the cap's window at NOW. Pure. */
export function restartsIn(restarts: string[] | undefined, now: number) {
  return (restarts ?? []).filter((t) => {
    const at = ms(t);
    return at !== null && now - at < CAP_WINDOW_MIN * MIN_MS;
  });
}

/**
 * Whether the drain says limited: the dispatcher's own rule (drain-core.ts), so the two never
 * disagree; nothing may open a claude then. Pure.
 */
export function limitedOf(d: Drain | null | undefined) {
  if (!d) return { limited: false, why: "no reading" };
  return { limited: !probeAllowed(d), why: d.why };
}

/** The watchdog's decision. Pure. */
export function decide(f: WatchdogFacts): Decision {
  const s = f.state ?? {};
  if (f.stayDown)
    return {
      action: "nothing",
      reason: `stay-down: ${toolCmd.prd} down --stay${f.stayDown.why ? ` (${f.stayDown.why})` : ""}; ${toolCmd.prd} recover by hand brings it back`,
    };
  if (f.recover.running) return { action: "nothing", reason: `a recover is running (pid ${f.recover.pid})` };
  if (f.dispatcher.paused)
    return {
      action: "nothing",
      reason: `the dispatcher is paused${f.dispatcher.paused.why ? ` (${f.dispatcher.paused.why})` : ""}`,
    };
  const downAt = f.downRecord ? ms(f.downRecord.at) : null;
  const rebootedSinceDown =
    f.downRecord !== null && f.bootAt !== null && (downAt === null || f.bootAt > downAt);
  if (f.downRecord && !rebootedSinceDown)
    return {
      action: "nothing",
      reason: `${toolCmd.prd} down at ${downAt ? hhmm(downAt) : "?"} and no reboot since: left down`,
    };
  if (f.usage.limited) return { action: "nothing", reason: `limited: ${f.usage.why}` };

  const evidence: string[] = [];
  if (rebootedSinceDown) evidence.push(`a reboot since ${toolCmd.prd} down`);
  const age = f.dispatcher.tickAge;
  const stuck =
    f.dispatcher.pid !== null && isStuck(f.dispatcher.lock === "live", age, f.dispatcher.staleS ?? STALE_S);
  if (f.dispatcher.lock === "stale") evidence.push(`the dispatcher's pid ${f.dispatcher.pid ?? "?"} is gone`);
  else if (stuck)
    evidence.push(
      `the dispatcher's pid ${f.dispatcher.pid} is alive but last ticked ${minutesOf(age as number)} min ago`,
    );
  else if (f.intent && f.dispatcher.lock !== "live")
    evidence.push(`the dispatcher's kept intent to reopen${f.intentWhy ? ` (${f.intentWhy})` : ""}`);
  const baseline = Math.max(s.since ?? f.now, s.lastSuccess ?? 0);
  const crashed = f.sessions
    .filter((r) => RECOVERED_KINDS.has(r.kind ?? "") && !r.managed && !r.ended && !r.live)
    .filter((r) => (ms(r.started) ?? 0) > baseline)
    .map((r) => r.name);
  if (crashed.length) evidence.push(`crashed: ${crashed.join(", ")}`);
  if (!evidence.length)
    return {
      action: "nothing",
      healthy: true,
      reason: f.dispatcher.lock === "none" ? "all healthy (the dispatcher isn't running)" : "all healthy",
    };

  const failures = s.failures ?? 0;
  const next = (s.lastAttempt ?? 0) + backoffMs(failures);
  if (failures > 0 && f.now < next)
    return {
      action: "nothing",
      reason: `backing off after ${failures} failed recover${failures > 1 ? "s" : ""}, until ${hhmm(next)} (${evidence.join("; ")})`,
    };
  const recent = restartsIn(s.restarts, f.now);
  if (recent.length >= CAP_RESTARTS)
    return {
      action: "capped",
      reason: `${recent.length} restarts since ${hhmm(ms(recent[0]) as number)}: left to the user's answer (${evidence.join("; ")})`,
      ...(stuck ? { stop: f.dispatcher.pid as number } : {}),
    };
  return {
    action: "recover",
    reason: evidence.join("; "),
    report: !s.incident?.reported,
    ...(stuck ? { stop: f.dispatcher.pid as number } : {}),
  };
}

/**
 * The intent to reopen a dispatcher ended by signal SIG keeps (RISA-3416): with no stop request
 * (BY empty: no `dispatch --stop`, `--restart` or `down`), nothing deliberate sent it, so the
 * watchdog's next tick recovers it. A `--restart` keeps one too (RISA-4204): it wants a
 * successor, so one that never takes the lock (the restarter gone between its stop and its
 * start) is reopened, and a successor that does start leaves the dispatcher live, where a kept
 * intent is ignored and dropped. Any other deliberate stop keeps none (null), and so does SIGINT:
 * a Ctrl-C in the dispatcher's own terminal is a person stopping it. Pure.
 */
export function signalIntent(sig: string, by: string, now: number) {
  if (by === "--restart")
    return { at: stamp(now), why: `stopped by --restart: its successor never took the lock` };
  return by || sig === "SIGINT"
    ? null
    : { at: stamp(now), why: `the dispatcher took ${sig} with no stop request` };
}

/** Keep the dispatcher's intent to reopen (recover's own file), atomically. */
export function keepIntent(main: string, intent: { at: string; why: string }, env = process.env) {
  writeState(pathsOf(main, env).intent, intent);
}

/**
 * Drop a kept intent to reopen: a deliberate stop outranks an earlier stray signal's intent,
 * so a dispatcher started by hand after one and then stopped on purpose stays stopped.
 */
export function dropIntent(main: string, env = process.env) {
  rmSync(pathsOf(main, env).intent, { force: true });
}

/**
 * The state after a tick. CODE is recover's exit (null when it didn't run); RUNNING: the
 * dispatcher was seen running this tick, which clears the cap's ask (never the restarts), except
 * on a capped tick, whose ask stays open for its answer.
 * FAILED: the recover's "Didn't recover" lines. Pure.
 */
export function nextState(
  state: WatchdogState,
  d: Decision,
  code: number | null,
  now: number,
  { running = false, failed = [] }: { running?: boolean; failed?: string[] } = {},
): WatchdogState {
  const base = { ...state, since: state.since ?? now };
  const restarts = restartsIn(base.restarts, now);
  const s: WatchdogState = {
    ...base,
    ...(base.restarts ? { restarts } : {}),
    // A capped tick keeps its ask (a live dispatcher with crashed sessions still caps): only a
    // dispatcher seen running on another tick clears it, so the ask is filed once and read.
    ...(running && base.capAsk && d.action !== "capped" ? { capAsk: null, capLeft: false } : {}),
  };
  if (d.action !== "recover") return d.healthy ? { ...s, failures: 0, incident: null } : s;
  if (code === 75) return s;
  const restarted = { ...s, restarts: [...restarts, stamp(now)] };
  if (code === 0)
    return { ...restarted, lastAttempt: now, lastSuccess: now, failures: 0, incident: null, lastFailed: [] };
  return {
    ...restarted,
    lastAttempt: now,
    failures: (s.failures ?? 0) + 1,
    incident: { since: s.incident?.since ?? now, reported: true },
    lastFailed: failed,
  };
}

/** The cap's ask: file one (its id, or null when filing failed), and read an answer (null: none yet). */
export type CapAsker = {
  file: (text: string, options: string[]) => string | null;
  answer: (id: string) => string | null;
};

/** The cap ask's question: the project, the restart times, the last recover's failed lines. Pure. */
export function capQuestion(project: string, state: WatchdogState, now: number) {
  const times = restartsIn(state.restarts, now).map((t) => hhmm(ms(t) as number));
  const failed = state.lastFailed?.length ? state.lastFailed.join("; ") : "none listed";
  return `${project}'s dispatcher was restarted ${times.length} times within ${CAP_WINDOW_MIN} min (${times.join(", ")}) and is down again; the watchdog stops restarting it until you answer. The last recover's failures: ${failed}. "${RESTART_IT}" clears the count and recovers; "${LEAVE_DOWN}" leaves it for you (\`${toolCmd.prd} recover\` by hand is never blocked).`;
}

/**
 * A capped tick: with no ask open, file one and keep its id; with one, read its answer:
 * RESTART_IT clears the window and the ask and recovers; LEAVE_DOWN is one line, once; none
 * yet: nothing. Returns the state, whether to recover, and the lines to log.
 */
export function capStep(
  state: WatchdogState,
  { project, now, asker }: { project: string; now: number; asker: CapAsker },
): { state: WatchdogState; recover: boolean; lines: string[] } {
  if (!state.capAsk) {
    const id = asker.file(capQuestion(project, state, now), [RESTART_IT, LEAVE_DOWN]);
    return id
      ? { state: { ...state, capAsk: id, capLeft: false }, recover: false, lines: [`capped: asked ${id}`] }
      : { state, recover: false, lines: ["capped: couldn't file the ask; tries again next tick"] };
  }
  const answer = asker.answer(state.capAsk);
  if (answer === RESTART_IT)
    return {
      state: { ...state, restarts: [], capAsk: null, capLeft: false },
      recover: true,
      lines: [`capped: ${state.capAsk} answered "${RESTART_IT}": recovering`],
    };
  if (answer === LEAVE_DOWN && !state.capLeft)
    return {
      state: { ...state, capLeft: true },
      recover: false,
      lines: [`capped: ${state.capAsk} answered "${LEAVE_DOWN}": left down`],
    };
  return { state, recover: false, lines: [] };
}

/**
 * A tick's cap step, between `decide` and the recover: from the decision D and the state to the
 * state to keep, the act to carry out and the lines to log. Only a capped decision builds the
 * asker and changes anything: an answer to restart turns it into a recover, which keeps D's stop.
 */
export async function capTick(
  state: WatchdogState,
  d: Decision,
  { project, now, asker }: { project: string; now: number; asker: () => CapAsker | Promise<CapAsker> },
): Promise<{ state: WatchdogState; act: Decision; lines: string[] }> {
  if (d.action !== "capped") return { state, act: d, lines: [] };
  const c = capStep(state, { project, now, asker: await asker() });
  if (!c.recover) return { state: c.state, act: d, lines: c.lines };
  const act: Decision = {
    action: "recover",
    reason: `${RESTART_IT}, the user said`,
    report: !c.state.incident?.reported,
    ...(d.stop ? { stop: d.stop } : {}),
  };
  return { state: c.state, act, lines: c.lines };
}

/**
 * The cap's asker on MAIN: files through the release's own `ask` (as a dispatcher session,
 * --waits), handing the push to the dispatcher's push step when nobody relays it, and reads the
 * answer from MAIN's asks.
 */
export async function capAskerOf(main: string, here: string, env: NodeJS.ProcessEnv): Promise<CapAsker> {
  const { getAsk, queuePush } = await import("../attention/door.ts");
  const asks = pathsOf(main, env).asks;
  return {
    file: (text, options) => {
      const args = [
        join(here, "..", "commands", "ask-front.ts"),
        "ask",
        "--topic",
        "watchdog",
        "--question",
        text,
      ];
      for (const o of options) args.push("--option", o);
      args.push("--session", CAP_SESSION, "--waits");
      const r = spawnSync("node", args, {
        cwd: main,
        encoding: "utf8",
        env: { ...env, RISA_ASKS_DIR: asks },
      });
      const id = (r.stdout ?? "").split("\n")[0].trim();
      if (r.status !== 0 || !/^a\d+$/.test(id)) {
        console.log(
          `watchdog.ts: filing the cap's ask failed: ${(r.stderr || r.stdout || "").trim().split("\n").pop()}`,
        );
        return null;
      }
      if (/Now send a PushNotification/.test(r.stdout)) queuePush(asks, id);
      return id;
    },
    answer: (id) => getAsk(asks, id)?.answer ?? null,
  };
}

/** recover's "Didn't recover:" lines from its stderr. Pure. */
export function failedLinesOf(stderr: string) {
  const lines = stderr.split("\n");
  const at = lines.findIndex((l) => /^Didn't recover:/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s{2}\S/.test(l)) break;
    out.push(l.trim());
  }
  return out;
}

// ---- the facts

const readObject = (p: string) => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.log(`watchdog.ts: couldn't read ${p}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
};

/** The last boot, in ms: RISA_BOOT_TIME (epoch seconds), else sysctl kern.boottime; null if unknown. */
export function bootTime(env = process.env) {
  if (env.RISA_BOOT_TIME) {
    const n = Number(env.RISA_BOOT_TIME);
    return Number.isFinite(n) && n > 0 ? n * 1000 : null;
  }
  try {
    const out = execFileSync("sysctl", ["-n", "kern.boottime"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const m = /sec\s*=\s*(\d+)/.exec(out);
    return m ? Number(m[1]) * 1000 : null;
  } catch (e) {
    // fallback: kern.boottime is macOS's own; elsewhere the boot time is unknown by design
    if (process.platform === "darwin")
      console.log(`watchdog.ts: couldn't read the boot time: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Now, in ms: RISA_CLOCK_FILE's epoch second, else the clock. */
export function nowOf(env = process.env) {
  if (env.RISA_CLOCK_FILE)
    try {
      const n = Number(readFileSync(env.RISA_CLOCK_FILE, "utf8").trim());
      if (Number.isFinite(n)) return n * 1000;
    } catch {
      // fallback: the tests' clock file isn't readable: the real clock
    }
  return Date.now();
}

/** Paths in the main checkout's .loops. */
export function pathsOf(main: string, env = process.env) {
  const loops = join(main, ".loops");
  return {
    loops,
    state: join(loops, ".watchdog.json"),
    stayDown: join(loops, ".stay-down.json"),
    dispatchState: join(loops, ".dispatch.json"),
    intent: join(loops, ".dispatch-intent.json"),
    sessions: sessionsDirFor(main, env),
    usage: env.RISA_USAGE_DIR || usageFolder(main),
    asks: asksDirOf(main, env),
  };
}

const daysKnob = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/**
 * Retire the reports the state has moved past (RISA-1502): the asks tidy (attention's tidyAsks)
 * on MAIN's asks folder with `risa asks --tidy`'s facts (tidyFacts: the trunk check, the done
 * and settled topics), so a landing report whose commit is on the trunk, or that a later
 * landing report on its topic supersedes, is dismissed. CONFIG (tests) else MAIN's. Returns
 * how many reports it retired.
 */
export async function retireReports(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  { config, now }: { config?: any; now?: number } = {},
) {
  const { ARCHIVE_DAYS, REPORT_DAYS, tidyAsks } = await import("../attention/door.ts");
  const { tidyFacts } = await import("../commands/ask-facts.ts");
  const { isLateCard } = await import("../planning/door.ts");
  const { configPath, loadConfig } = await import("../config/config.ts");
  const facts = await tidyFacts(main, {
    config: config ?? loadConfig({ path: configPath(env, main), env }).config,
  });
  const { expired } = tidyAsks(pathsOf(main, env).asks, {
    owed: isLateCard,
    now: now ?? nowOf(env),
    ...facts,
    reportDays: daysKnob(env.RISA_ASK_REPORT_DAYS, REPORT_DAYS),
    archiveDays: daysKnob(env.RISA_ASK_ARCHIVE_DAYS, ARCHIVE_DAYS),
  });
  return expired.length;
}

/**
 * The usage notice (RISA-1503): with MACHINE's `usage.notice` set, read the usage readings
 * (MAIN's, as collect does) and the hub's `usage-notice` records, and tell each account and
 * window at or over its line not yet told (usage-notice.ts noticeDue, tellUsage): filed in
 * MAIN's asks as a pushed notice (`notice`, `push: "go-between"`: the relay, or the
 * dispatcher's fallback, pushes it), then marked on the hub. Returns the notices told, or
 * null when the setting is off. Throws HubDown when the hub can't serve the records.
 * OPTS (tests): the machine config, the hub call and its cache folder, the filer, the clock.
 */
export async function tellUsageNotices(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    machine?: any;
    hub?: (op: string, args?: any) => any;
    dir?: string;
    file?: (n: Notice) => unknown;
    now?: number;
  } = {},
) {
  const { loadMachineConfig, noticeLinesOf } = await import("../config/machine.ts");
  const machine = opts.machine !== undefined ? opts.machine : loadMachineConfig({ env });
  const notice = noticeLinesOf(machine);
  if (!notice) return null;
  const {
    NOTICE_KIND,
    NOTICE_TOPIC,
    accountReadings,
    clock,
    noticeDue,
    noticeKey,
    noticeText,
    readReadings,
    staleMsOf,
    tellUsage,
  } = await import("../usage/door.ts");
  const { listHubRecords, putHubRecord } = await import("../store/hub-kinds.ts");
  const { accountKey } = await import("../providers/door.ts");
  const now = opts.now ?? nowOf(env);
  const p = pathsOf(main, env);
  const hubOpts = {
    env,
    now,
    ...(opts.hub ? { hub: opts.hub } : {}),
    ...(opts.dir ? { dir: opts.dir } : {}),
  };
  const accounts = (machine?.accounts ?? []) as { name: string; dir: string }[];
  const nameOf = (a: string | null) =>
    accounts.find((x) => accountKey(x.dir, env) === a)?.name ?? a ?? "default";
  const readings = accountReadings(readReadings(p.usage), { now, staleMs: staleMsOf(env), nameOf });
  const told = listHubRecords({ kind: NOTICE_KIND, ...hubOpts }).map((r) => r.key);
  const due = noticeDue(readings, notice, told);
  const { createAsk } = await import("../attention/door.ts");
  const file =
    opts.file ??
    ((n: Notice) =>
      createAsk(p.asks, {
        kind: "report",
        notice: true,
        push: "go-between",
        session: "watchdog",
        topic: NOTICE_TOPIC,
        text: noticeText(n, (ms) => clock(ms, now)),
        now,
      }));
  return tellUsage(due, {
    file,
    put: (n) =>
      putHubRecord({
        kind: NOTICE_KIND,
        key: noticeKey(n),
        record: { ...n, at: new Date(now).toISOString() },
        ...hubOpts,
      }),
  });
}

/**
 * Bring MAIN's copy of its project's pause in line with the hub's (dispatch-pause.ts syncPause), no
 * follower mark: the watchdog is no dispatcher. Nothing where the state names no follower on this
 * machine: a pinned release's dispatcher that never reads the hub's pause, whose resume lifts only
 * the copy, which this would bring back. OPTS inject the hub call. A resume found here goes to the dispatcher's log
 * too, since the dispatcher's own sync then finds nothing to say and a fresh coordinator reads the
 * last resume there (resume-line.ts lastResume). Returns the lines to print.
 */
export async function syncHubPause(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  opts: import("./dispatch-pause.ts").HubOpts = {},
): Promise<string[]> {
  const { configPath, loadConfig, storeNameOf } = await import("../config/config.ts");
  // A config that doesn't load is thrown here, for the caller's one line: dispatch-pause.ts reaches
  // config-or-exit.ts, which would end the watchdog as it loads.
  loadConfig();
  const { syncPause } = await import("./dispatch-pause.ts");
  const { thisMachine } = await import("../store/live-backend.ts");
  const p = pathsOf(main, env);
  const machine = thisMachine(env);
  // Only where a dispatcher that reads the hub's pause runs here (RISA-3533): its own sync marks it.
  if (readObject(p.dispatchState)?.pauseFollower !== machine) return [];
  const lines = syncPause({
    state: p.dispatchState,
    project: storeNameOf(loadConfig({ path: configPath(env, main), env }).config) ?? null,
    machine,
    env,
    follower: false,
    opts,
  });
  if (lines.includes(HUB_RESUMED)) {
    const { logEntry } = await import("./state.ts");
    logEntry({ loops: p.loops, log: join(p.loops, ".dispatch.log") }, [HUB_RESUMED], nowOf(env));
  }
  return lines;
}

/** Gather the facts. Read-only. */
export async function collect(main: string, env: NodeJS.ProcessEnv = process.env): Promise<WatchdogFacts> {
  const now = nowOf(env);
  const p = pathsOf(main, env);
  const { collectFacts } = await import("../commands/inventory-facts.ts");
  const { readRecords, recordLive } = await import("../sessions/door.ts");
  const inv = collectFacts({ main, env, now });
  const lock = inv.locks!.find((l) => l.kind === "dispatch");
  const ds = readObject(p.dispatchState);
  return {
    now,
    bootAt: bootTime(env),
    stayDown: readObject(p.stayDown),
    downRecord: inv.downRecord ?? (inv.downRecordError ? {} : null),
    dispatcher: {
      lock: lock ? (lock.alive ? "live" : "stale") : "none",
      pid: inv.dispatcher!.pid as number | null,
      paused: ds?.paused ?? null,
      tickAge: tickAgeS(ds, now),
      staleS: staleLimitS(env),
    },
    intent: inv.dispatchIntent !== null,
    intentWhy: inv.dispatchIntent?.why ?? null,
    recover: { running: inv.recover!.running, pid: inv.recover!.pid as number | null },
    sessions: readRecords(p.sessions).map(({ name, record }: { name: string; record: SessionRecord }) => ({
      name,
      kind: record.kind,
      managed: record.managed === true,
      started: record.started,
      ended: record.ended,
      live: recordLive(record),
    })),
    usage: limitedOf(readDrain(p.usage, { now, env })),
    state: readObject(p.state) ?? {},
  };
}

function writeState(file: string, state: object) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function stamp(t: number) {
  return new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
}

async function main() {
  const argv = process.argv.slice(2);
  let mainDir = "";
  let dry = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--main") mainDir = argv[++i] ?? "";
    else if (a === "--dry-run" || a === "-n") dry = true;
    else if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") {
      console.log(
        `${toolCmd.prd} watchdog [--dry-run [--json]]: recover after a reboot or crash (autostart runs it)`,
      );
      return;
    } else {
      console.error(`watchdog: unknown argument ${a} (--dry-run, --json)`);
      process.exit(2);
    }
  }
  const here = dirname(fileURLToPath(import.meta.url));
  if (!mainDir) mainDir = process.env.RISA_MAIN ?? "";
  if (!mainDir)
    mainDir = execFileSync("git", ["-C", here, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
  const env = process.env;
  const live = dry ? null : liveMainRefusal("watchdog", mainDir, env);
  if (live) {
    console.error(live);
    process.exit(1);
  }
  const p = pathsOf(mainDir, env);
  if (!dry) {
    // The state tender, whatever this run decides; its failure never fails the watchdog.
    const { ensureTender } = await import("../fleet/door.ts");
    const entry = fileURLToPath(new URL("../commands/state-tender.ts", import.meta.url));
    const t = await ensureTender({ main: mainDir, entry, env });
    if (t.did === "started" || t.did === "replaced")
      console.log(`${stamp(nowOf(env))} state tender ${t.did} (pid ${t.pid ?? "?"})`);
    else if (t.did === "failed") console.log(`${stamp(nowOf(env))} state tender failed: ${t.message}`);
    // The hub's pause, before the decision reads this machine's copy of it.
    try {
      for (const l of await syncHubPause(mainDir, env)) console.log(`${stamp(nowOf(env))} ${l}`);
    } catch (e) {
      console.log(
        `${stamp(nowOf(env))} pause: couldn't follow the hub's (${e instanceof Error ? e.message : String(e)})`,
      );
    }
  }
  const facts = await collect(mainDir, env);
  const d = decide(facts);
  if (dry) {
    console.log(json ? JSON.stringify({ ...d, facts }, null, 2) : `${d.action}: ${d.reason}`);
    return;
  }
  const line = `${d.action}: ${d.reason}`;
  if (line !== facts.state.lastLine || d.action === "recover") console.log(`${stamp(facts.now)} ${line}`);
  // The hub outage check (RISA-1460): a notice only, its result read for nothing but the log.
  try {
    const { check } = await import("../store/hub-outage.ts");
    const o = check({ env, now: nowOf(env) });
    if (o.raised)
      console.log(
        `${stamp(nowOf(env))} hub: down since ${o.state?.since}, ${o.state?.failures} checks failed: starts and landings wait`,
      );
    if (o.cleared) console.log(`${stamp(nowOf(env))} hub: back`);
  } catch (e) {
    console.log(`${stamp(nowOf(env))} hub: couldn't check (${e instanceof Error ? e.message : String(e)})`);
  }
  // The asks tidy (RISA-1502); its failure is one line and never stops the recover decision.
  try {
    const n = await retireReports(mainDir, env);
    if (n) console.log(`${stamp(nowOf(env))} asks: ${n} reports retired`);
  } catch (e) {
    console.log(`${stamp(nowOf(env))} couldn't tidy the asks: ${e instanceof Error ? e.message : String(e)}`);
  }
  // The usage notice (RISA-1503); a down hub or any failure is one line and tells nothing.
  try {
    const told = await tellUsageNotices(mainDir, env);
    for (const n of told ?? [])
      console.log(`${stamp(nowOf(env))} usage notice: ${n.account} ${n.window} at ${Math.round(n.percent)}%`);
  } catch (e) {
    console.log(
      `${stamp(nowOf(env))} usage notice: nothing told this tick (${e instanceof Error ? e.message : String(e)})`,
    );
  }
  // The restart cap: file its ask, or read its answer; "Restart it" recovers.
  const { state, act, lines } = await capTick(facts.state, d, {
    project: basename(mainDir),
    now: nowOf(env),
    asker: () => capAskerOf(mainDir, here, env),
  });
  for (const l of lines) console.log(`${stamp(nowOf(env))} ${l}`);
  let code = null;
  let failed: string[] = [];
  // A stuck dispatcher: keep the intent to reopen (recover's own file), then stop it, so
  // recover reopens one and there are never two. One that won't stop is a failed recover.
  if (act.action === "recover" && act.stop) {
    try {
      keepIntent(mainDir, { at: stamp(nowOf(env)), why: "the watchdog stopped a stuck dispatcher" }, env);
    } catch (e) {
      console.log(
        `${stamp(nowOf(env))} couldn't keep the dispatcher's intent: ${e instanceof Error ? e.message : String(e)}`,
      );
      code = 1;
    }
    if (code === null) {
      const gone = await stopPid(act.stop, { env });
      console.log(
        `${stamp(nowOf(env))} ${gone ? `stopped the stuck dispatcher (pid ${act.stop})` : `the stuck dispatcher (pid ${act.stop}) didn't stop`}`,
      );
      if (!gone) code = 1;
    }
  }
  if (act.action === "recover" && code === null) {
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
    const mode = act.report
      ? quiet({ env, now: nowOf(env), bootAt: facts.bootAt, main: mainDir, down })
      : "off";
    // stderr kept for the cap's ask (its "Didn't recover" lines) and passed on to the log.
    const r = spawnSync(recover, ["--unattended"], {
      cwd: mainDir,
      stdio: ["ignore", "inherit", "pipe"],
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...env, ...(mode === "on" ? {} : { RISA_RECOVER_REPORT: mode }) },
    });
    if (r.stderr) process.stderr.write(r.stderr);
    failed = failedLinesOf(r.stderr ?? "");
    code = r.status ?? 1;
    const end = nowOf(env);
    console.log(
      `${stamp(end)} recover ${code === 0 ? "succeeded" : code === 75 ? "was already running" : `failed (exit ${code})${act.report ? "; reported" : "; already reported this incident"}`}`,
    );
  }
  // Seen running: a live lock that isn't stuck (a stuck one's decision names it to stop).
  const running = facts.dispatcher.lock === "live" && d.stop === undefined;
  writeState(p.state, { ...nextState(state, act, code, nowOf(env), { running, failed }), lastLine: line });
  // The machine sweep (RISA-4350), last, so its installs never hold back this project's own
  // recover: the leader keeps every working project's watchdog job; one line each, never a stop.
  const { sweepIfLeader } = await import("./machine-sweep.ts");
  const log = (l: string) => console.log(`${stamp(nowOf(env))} ${l}`);
  if (sweepIfLeader({ main: mainDir, env, out: log }) === null) return;
  // The leader's incident tick (RISA-4351): one report per incident, one ask for what stays down.
  const { tick } = await import("./incident.ts");
  await tick({ main: mainDir, env, out: log, now: nowOf(env), bootAt: facts.bootAt });
}

if (isMain(import.meta.url)) {
  // Watching never hurts the work: a broken reading or write is one line, exit 0.
  main().catch((e) => {
    console.error(`watchdog: ${e instanceof Error ? e.message : String(e)}`);
  });
}
