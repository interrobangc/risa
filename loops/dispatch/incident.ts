// incident: one "went down / came back" report per incident on this machine, and one ask for
// what stays down (RISA-4351). The leader's watchdog tick (machine-sweep.ts leads) calls `tick`
// after its sweep; every watchdog asks `quiet` before its recover, so while an incident is open
// (or a reboot or a tick gap is about to open one) no recover files a report of its own.
//
//   ~/.risa/incident.json   { lastTick, incident? }: the leader's last tick (ISO), and while an
//                           incident is open { start, cause, things, asked }, each thing
//                           { down, back } (ISO; back null while it is down). The incident is
//                           dropped when it closes; lastTick stays, so the next tick can tell a
//                           reboot or a gap from it.
//
// step({ now, bootAt, hubDown, projects, record, stillDownMin }) is pure. It opens an incident on
// a boot after the last tick (a reboot), no tick for over GAP_TICKS intervals, the hub outage
// check's down state, or a working project's dispatcher down without a clean stop (its stale lock
// or kept intent). A project's and the hub's down time come from their own state (.watchdog.json
// `incident.since`, hub-outage.ts downSince) the tick they are first seen down; the incident keeps
// it, since both are cleared once the thing is back and the report must still name it. When
// nothing is down it closes with one report naming each thing and when it went down and came
// back; past stillDownMin with anything down it files one ask, once per incident. A capped
// dispatcher (watchdog.ts CAP_RESTARTS) is the cap's ask's: it neither opens nor holds an
// incident, and the report only names it.
//
// tick({ main, env, run, out, now, bootAt }) reads the working repos, files through RUN
// (`risa ask --report`, and the ask `--waits` with the one option SEEN, as the dispatcher's
// own session CAP_SESSION: no skeptic) in MAIN's asks, and writes the record. A filing that
// fails keeps the incident as it was, so the next tick files again. Never throws.
//
// Env: RISA_STILL_DOWN_MIN (15).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMachineConfig } from "../config/machine.ts";
import { pidAlive } from "../commands/inventory-facts.ts";
import { downSince } from "../store/hub-outage.ts";
import { cacheDir } from "../store/live-backend.ts";
import { INTERVAL_SECS } from "../fleet/door.ts";
import { CAP_RESTARTS, CAP_SESSION, pathsOf, restartsIn } from "./watchdog.ts";

const MIN_MS = 60_000;
/** No tick for over this many watchdog intervals opens an incident. */
export const GAP_TICKS = 3;
/** Still down this long files the ask. */
export const STILL_DOWN_MIN = 15;
/** The still-down ask's one option. */
export const SEEN = "Seen";
export const INCIDENT_FILE = "incident.json";

export type ProjectState = "running" | "stopped" | "down" | "capped";
export type ProjectFact = {
  name: string;
  state: ProjectState;
  /** its watchdog's incident.since (ms), when it has one */
  since?: number | null;
  /** its last failed recover's "Didn't recover" lines */
  failed?: string[];
};
export type Thing = { down: string; back: string | null };
export type Incident = { start: string; cause: string; things: Record<string, Thing>; asked: boolean };
export type IncidentRecord = { lastTick?: string; incident?: Incident | null };
export type Step = { record: IncidentRecord; report: string | null; ask: string | null; closed: boolean };

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const hhmm = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + "Z";
const ms = (v: string | null | undefined) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isNaN(t) ? null : t;
};
const at = (v: string | null) => (ms(v) === null ? "?" : hhmm(ms(v) as number));
const MACHINE = "this machine";
const WATCHDOG = "the watchdog";
const HUB = "the hub";
const dispatcherOf = (name: string) => `${name}'s dispatcher`;

/** The next record and at most one report and one ask. Pure. */
export function step({
  now,
  bootAt,
  hubDown,
  projects,
  record,
  stillDownMin = STILL_DOWN_MIN,
  intervalMin = INTERVAL_SECS / 60,
}: {
  now: number;
  bootAt: number | null;
  /** when the hub's outage began (ms), or null: up */
  hubDown: number | null;
  projects: ProjectFact[];
  record: IncidentRecord;
  stillDownMin?: number;
  intervalMin?: number;
}): Step {
  const last = ms(record.lastTick);
  // What this tick sees: things over already (a reboot, a gap) and things down now.
  const over: Record<string, Thing> = {};
  const down: Record<string, number> = {};
  const causes: string[] = [];
  if (last !== null && bootAt !== null && bootAt > last) {
    over[MACHINE] = { down: iso(last), back: iso(bootAt) };
    causes.push(`a reboot at ${hhmm(bootAt)}`);
  } else if (last !== null && now - last > GAP_TICKS * intervalMin * MIN_MS) {
    over[WATCHDOG] = { down: iso(last), back: iso(now) };
    causes.push(`no watchdog tick for ${Math.round((now - last) / MIN_MS)} min`);
  }
  if (hubDown !== null) {
    down[HUB] = hubDown;
    causes.push("the hub is down");
  }
  for (const p of projects)
    if (p.state === "down") {
      down[dispatcherOf(p.name)] = p.since ?? now;
      causes.push(`${dispatcherOf(p.name)} is down`);
    }
  const open = record.incident ?? null;
  if (!open && !causes.length)
    return { record: { lastTick: iso(now) }, report: null, ask: null, closed: false };

  const inc: Incident = open
    ? { ...open, things: { ...open.things } }
    : { start: iso(now), cause: causes.join("; "), things: {}, asked: false };
  for (const [name, t] of Object.entries(over)) inc.things[name] = inc.things[name] ?? t;
  for (const [name, since] of Object.entries(down)) {
    const t = inc.things[name];
    // Kept from its first sighting: the source clears it once the thing is back.
    inc.things[name] = t && t.back === null ? t : { down: iso(Math.min(since, now)), back: null };
  }
  for (const [name, t] of Object.entries(inc.things))
    if (t.back === null && !(name in down)) inc.things[name] = { ...t, back: iso(now) };

  const capped = projects.filter((p) => p.state === "capped").map((p) => dispatcherOf(p.name));
  const stillDown = Object.keys(down);
  if (!stillDown.length) {
    const lines = Object.entries(inc.things).map(([name, t]) =>
      capped.includes(name)
        ? `${name}: down at ${at(t.down)}, restarts capped: left to its own ask`
        : `${name}: down at ${at(t.down)}, back at ${at(t.back)}`,
    );
    for (const c of capped) if (!(c in inc.things)) lines.push(`${c}: restarts capped: left to its own ask`);
    const report = `Went down and came back (${inc.cause}, from ${at(inc.start)}): ${lines.join("; ")}.`;
    return { record: { lastTick: iso(now), incident: inc }, report, ask: null, closed: true };
  }
  let ask: string | null = null;
  if (!inc.asked && now - (ms(inc.start) as number) >= stillDownMin * MIN_MS) {
    const named = stillDown.map((name) => {
      const p = projects.find((x) => dispatcherOf(x.name) === name);
      const failed = p?.failed?.length ? ` (its last recover's failures: ${p.failed.join("; ")})` : "";
      return `${name} since ${at(inc.things[name].down)}${failed}`;
    });
    ask = `Still down after ${stillDownMin} min (${inc.cause}): ${named.join("; ")}. The watchdog keeps trying; this asks once per incident. "${SEEN}" only marks it read.`;
    inc.asked = true;
  }
  return { record: { lastTick: iso(now), incident: inc }, report: null, ask, closed: false };
}

/** The record file's path. */
export const incidentFile = (env: NodeJS.ProcessEnv = process.env) => join(cacheDir(env), INCIDENT_FILE);

/** The record; a missing or broken file is an empty one. */
export function readRecord(env: NodeJS.ProcessEnv = process.env): IncidentRecord {
  try {
    const v = JSON.parse(readFileSync(incidentFile(env), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.log(`incident: couldn't read ${incidentFile(env)}: ${(e as Error).message}`);
    return {};
  }
}

function writeRecord(env: NodeJS.ProcessEnv, record: IncidentRecord) {
  const file = incidentFile(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/**
 * Whether a recover should file no report of its own: an incident is open, or the record shows
 * a reboot or a tick gap the leader's next tick opens one on. Pure.
 */
export function quietFor(
  record: IncidentRecord,
  {
    now,
    bootAt,
    intervalMin = INTERVAL_SECS / 60,
  }: { now: number; bootAt: number | null; intervalMin?: number },
) {
  if (record.incident) return true;
  const last = ms(record.lastTick);
  if (last === null) return false;
  return (bootAt !== null && bootAt > last) || now - last > GAP_TICKS * intervalMin * MIN_MS;
}

/**
 * What a recover's own report does (RISA_RECOVER_REPORT): "off" while an incident is open or a
 * reboot or gap is about to open one (quietFor on this machine's record); "dispatcher" for a
 * working repo whose own dispatcher is down (DOWN), an incident cause the leader's tick opens,
 * maybe only after this recover: recover then stays quiet only when the dispatcher is all that
 * failed, and reports any other failure; "on" otherwise. With no machine config there is no
 * leader, so no incident: "on" (and a test's run never reads the machine's own record).
 */
export function quiet({
  env = process.env,
  now,
  bootAt,
  main,
  down = false,
}: {
  env?: NodeJS.ProcessEnv;
  now: number;
  bootAt: number | null;
  main?: string;
  down?: boolean;
}): "off" | "dispatcher" | "on" {
  let working: boolean;
  try {
    const config = loadMachineConfig({ env });
    if (!config) return "on";
    working =
      main !== undefined && config.repos.some((r) => r.work === true && resolve(r.path) === resolve(main));
  } catch (e) {
    console.log(`incident: no machine config read, so no incident (${(e as Error).message})`);
    return "on";
  }
  if (quietFor(readRecord(env), { now, bootAt })) return "off";
  return down && working ? "dispatcher" : "on";
}

const readObject = (p: string) => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    // fallback: a missing or broken state file reads as none, as watchdog.ts's own readObject
    return null;
  }
};

/**
 * REPO's dispatcher, from its files: running (its lock's pid alive), capped (CAP_RESTARTS in its
 * watchdog's window), down (a lock whose pid is gone, or a kept intent to reopen), else stopped
 * (no lock and no intent: a clean stop, or never started).
 */
export function projectFact(repo: string, now: number, env: NodeJS.ProcessEnv = process.env): ProjectFact {
  const p = pathsOf(repo, env);
  const name = basename(repo);
  const lockPid = (() => {
    try {
      return Number(readFileSync(join(p.loops, ".dispatch.lock"), "utf8").trim()) || 0;
    } catch {
      // fallback: no lock file: no dispatcher holds it
      return null;
    }
  })();
  const w = readObject(p.state) ?? {};
  const since = typeof w.incident?.since === "number" ? w.incident.since : null;
  const failed = Array.isArray(w.lastFailed) ? w.lastFailed.map(String) : [];
  if (lockPid !== null && pidAlive(lockPid)) return { name, state: "running" };
  if (restartsIn(w.restarts, now).length >= CAP_RESTARTS) return { name, state: "capped", since, failed };
  if (lockPid !== null || readObject(p.intent)) return { name, state: "down", since, failed };
  return { name, state: "stopped" };
}

export type Run = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => { status: number | null; out: string };

const defaultRun: Run = (cmd, args, opts) => {
  const r = spawnSync(cmd, args, { ...opts, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

const ASK = join(dirname(fileURLToPath(import.meta.url)), "..", "commands", "ask-front.ts");

/** File through RUN in MAIN's asks: the ask's id, or null (one line on OUT). */
async function file(
  main: string,
  env: NodeJS.ProcessEnv,
  run: Run,
  out: (l: string) => void,
  args: string[],
): Promise<string | null> {
  const asks = pathsOf(main, env).asks;
  const r = run("node", [ASK, "ask", "--topic", "watchdog", ...args, "--session", CAP_SESSION], {
    cwd: main,
    env: { ...env, RISA_ASKS_DIR: asks },
  });
  const id = (r.out ?? "").split("\n")[0].trim();
  if (r.status !== 0 || !/^a\d+$/.test(id)) {
    out(`incident: filing failed (exit ${r.status ?? "none"}): ${(r.out ?? "").split("\n").pop()}`);
    return null;
  }
  if (/Now send a PushNotification/.test(r.out)) {
    const { queuePush } = await import("../attention/door.ts");
    queuePush(asks, id);
  }
  return id;
}

/** The leader's incident tick (see the header). Returns the step taken, or null on a failure. */
export async function tick({
  main,
  env = process.env,
  run = defaultRun,
  out = () => {},
  now = Date.now(),
  bootAt,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  out?: (line: string) => void;
  now?: number;
  bootAt: number | null;
}): Promise<Step | null> {
  try {
    const repos = (loadMachineConfig({ env })?.repos ?? []).filter((r) => r.work === true);
    const record = readRecord(env);
    const n = Number(env.RISA_STILL_DOWN_MIN);
    const s = step({
      now,
      bootAt,
      hubDown: downSince({ env, now }),
      projects: repos.map((r) => projectFact(r.path, now, env)),
      record,
      stillDownMin: env.RISA_STILL_DOWN_MIN && Number.isFinite(n) && n >= 0 ? n : STILL_DOWN_MIN,
    });
    let next = s.record;
    if (!record.incident && s.record.incident) out(`incident: opened (${s.record.incident.cause})`);
    if (s.ask) {
      const id = await file(main, env, run, out, ["--question", s.ask, "--option", SEEN, "--waits"]);
      if (id) out(`incident: still down: asked ${id}`);
      else next = { ...next, incident: { ...next.incident!, asked: false } };
    }
    if (s.report) {
      const id = await file(main, env, run, out, ["--report", s.report]);
      if (id) {
        out(`incident: closed: reported ${id}`);
        next = { lastTick: next.lastTick };
      }
    }
    writeRecord(env, next);
    return s;
  } catch (e) {
    out(`incident: nothing this tick (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
}
