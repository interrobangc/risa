// incident: one "went down / came back" report per incident on this machine, and one alarm on the
// user's phone for what stays down (RISA-4351, RISA-6312). The leader's watchdog tick
// (machine-sweep.ts leads) calls `tick` after its sweep; every watchdog asks `quiet` before its
// recover, so while an incident is open (or a reboot or a tick gap is about to open one) no recover
// files a report of its own.
//
//   ~/.risa/incident.json   { lastTick, incident?, overs?, leads?, chats? }: the leader's last tick (ISO); while an
//                           incident is open, { start, cause, things, alarms }, each thing { down, back, tag, for,
//                           lasting } (ISO; back null while it is down; for: how long it counts as down, in ms) and
//                           each open alarm { id, tag, title, waits }, the things it named that aren't back yet; the
//                           ends of alarms still to be told; and each project's lead as last read. lastTick stays
//                           once the incident is dropped, so the next tick can tell a reboot or a gap from it.
//
// step({ now, bootAt, watched, record, stillDownMin }) is pure. It opens an incident on a boot after the last tick (a
// reboot), no tick for over GAP_TICKS intervals, or anything watched that is down (incident-facts.ts: the hub, a
// dispatcher, a backlog session, another machine). A thing's own state says since when, the tick it is first seen
// down; the incident keeps that, as the source clears it once the thing is back.
//
// - An alarm is due once a thing no open alarm waits for was down for stillDownMin, and names all that are down then.
//   It is over when all of those are back, and what goes down later rings on its own. While an alarm waits for the
//   hub, which takes others with it, nothing else rings, and their time starts once the hub is back.
// - Time doesn't count while a thing can't be read, which is neither down nor back, and starts anew after a reboot or
//   a gap: what heals by itself then rings nothing.
// - With nothing down it closes, with one report naming each thing and when it went down and came back; none where
//   only a lasting thing (a backlog session, a machine, a capped dispatcher) was gone, too briefly to ring.
//
// tick({ main, env, run, out, now, bootAt }) reads what is watched, files the report through RUN (`risa ask --report`)
// in MAIN's asks, rings by attention's door (on the hub, or with it down by this machine's sender), and writes the
// record. What fails is tried again at the next tick. Never throws.
//
// Env: RISA_STILL_DOWN_MIN (10).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMachineConfig, phoneOf } from "../config/machine.ts";
import { endAlarm, ring } from "../attention/door.ts";
import type { RingBy } from "../attention/door.ts";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { cacheDir, defaultHub, thisMachine } from "../store/live-backend.ts";
import { INTERVAL_SECS } from "../fleet/door.ts";
import { HUB, watchedNow } from "./incident-facts.ts";
import type { Lead, Watched } from "./incident-facts.ts";
import { pathsOf as watchdogPaths } from "./watchdog-facts.ts";
import { CAP_SESSION } from "./watchdog-rules.ts";

const MIN_MS = 60_000;
/** No tick for over this many watchdog intervals opens an incident. */
export const GAP_TICKS = 3;
/** Down this long rings the phone. */
export const STILL_DOWN_MIN = 10;
/** An end that nobody could be told of is dropped after this. */
const OVER_MS = 24 * 3_600_000;
export const INCIDENT_FILE = "incident.json";

/** TAG, FOR and LASTING: none in an older release's record. */
export type Thing = { down: string; back: string | null; tag?: string; for?: number; lasting?: boolean };
/** WAITS: the things it named that aren't back yet. OF: the other machine that filed it, which knows all it named. */
export type Alarm = { id: string; tag: string; title: string; waits: string[]; of?: string };
/** RANG: an alarm rang in it. ALARMS: none in an older release's record, whose incident hasn't rung. */
export type Incident = {
  start: string;
  cause: string;
  things: Record<string, Thing>;
  alarms?: Alarm[];
  rang?: boolean;
};
/** The end of the alarm ID, still to be told. OF: as its alarm's. */
export type Over = { id: string; title: string; text: string; at: string; of?: string };
export type IncidentRecord = {
  lastTick?: string;
  incident?: Incident | null;
  overs?: Over[];
  leads?: Lead[];
  /** The machine each project's backlog chat last beat on. */
  chats?: Record<string, string>;
};
/** An alarm to ring, on the outage TAG, for the things NAMES, the one of that tag first. */
export type Due = { names: string[]; tag: string; project?: string; title: string; text: string };
export type Step = { record: IncidentRecord; report: string | null; alarm: Due | null; closed: boolean };

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const hhmm = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + "Z";
const ms = (v: string | null | undefined) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isNaN(t) ? null : t;
};
const at = (v: string | null) => (ms(v) === null ? "?" : hhmm(ms(v) as number));
const MACHINE = "this machine";
const WATCHDOG = "the watchdog";

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** What is over already this tick, a reboot or a gap, and its words; null: neither. */
function pauseOf(last: number | null, now: number, bootAt: number | null, intervalMin: number) {
  if (last === null) return null;
  if (bootAt !== null && bootAt > last)
    return {
      name: MACHINE,
      thing: { down: iso(last), back: iso(bootAt) },
      cause: `a reboot at ${hhmm(bootAt)}`,
    };
  if (now - last <= GAP_TICKS * intervalMin * MIN_MS) return null;
  return {
    name: WATCHDOG,
    thing: { down: iso(last), back: iso(now) },
    cause: `no watchdog tick for ${Math.round((now - last) / MIN_MS)} min`,
  };
}

/** W, down now, as the incident keeps it: T is what it kept; ELAPSED, the time since the last tick, null after a pause. */
function downThing(w: Watched, t: Thing | undefined, now: number, elapsed: number | null): Thing {
  const more = { tag: w.tag, ...(w.lasting ? { lasting: true } : {}) };
  if (t && t.back === null) {
    // An older record has no count: from when it went down.
    const count = t.for === undefined ? now - (ms(t.down) ?? now) : t.for + (elapsed ?? 0);
    return { down: t.down, back: null, ...more, for: elapsed === null ? 0 : count };
  }
  const since = Math.min(w.since ?? now, now);
  return { down: iso(since), back: null, ...more, for: elapsed === null ? 0 : now - since };
}

/** Of a thing first seen down by a tick, which may come late after a recover: the third still rings, short by this much. */
const SLACK_MIN = 2;

const waitsForHub = (inc: Incident) => (inc.alarms ?? []).some((a) => a.waits.includes(HUB));

/** The order an alarm takes its tag in: what two machines both see comes first, so they file one alarm. */
const FIRST = ["hub", "machine:", "backlog:", "dispatcher:"];
const rankOf = (w: Watched) => FIRST.findIndex((f) => w.tag.startsWith(f));

/** The alarm due for INC, or null. WATCHED: what is watched now. */
function dueAlarm(inc: Incident, watched: Watched[], now: number, stillDownMin: number): Due | null {
  if (waitsForHub(inc)) return null;
  const alarms = inc.alarms ?? [];
  const waited = new Set(alarms.flatMap((a) => a.waits));
  const down = watched
    .filter((w) => w.state === "down" && !waited.has(w.name))
    .toSorted((x, y) => rankOf(x) - rankOf(y));
  const isLong = (w: Watched) => {
    const { for: count = 0, down: from } = inc.things[w.name];
    // Counted from its known start, but for the second its time is cut to: nothing came late.
    const isKnown = Boolean(w.since) && count + 1000 >= now - (ms(from) ?? now);
    return count >= (stillDownMin - (isKnown ? 0 : SLACK_MIN)) * MIN_MS;
  };
  if (!down.some(isLong)) return null;
  const [first, ...others] = down;
  const lines = down.map(
    (w) => `${w.name}, since ${at(inc.things[w.name].down)}${w.detail ? ` (${w.detail})` : ""}`,
  );
  // An alarm of that tag may still wait for another thing it named: it can't stand for this outage.
  const taken = alarms.some((a) => a.tag === first.tag);
  return {
    names: down.map((w) => w.name),
    tag: taken ? `${first.tag}:${iso(now)}` : first.tag,
    ...(first.project ? { project: first.project } : {}),
    title: `${capital(first.name)} is down${others.length ? `, and ${others.length} more` : ""}`,
    text: `Down: ${lines.join("; ")}.`,
  };
}

/** Takes what is back off INC's alarms: the ends of those that wait for nothing more. */
function endedAlarms(inc: Incident, now: number): Over[] {
  const isDown = (name: string) => inc.things[name]?.back === null;
  const left = (inc.alarms ?? []).map((a) => ({ ...a, waits: a.waits.filter(isDown) }));
  inc.alarms = left.filter((a) => a.waits.length);
  return left
    .filter((a) => !a.waits.length)
    .map(({ id, title, of }) => ({
      id,
      ...(of ? { of } : {}),
      title: `Over: ${title}`,
      text: `It is over: all that was down was back by ${hhmm(now)}.`,
      at: iso(now),
    }));
}

/** The next record and at most one report and one alarm. Pure. */
export function step({
  now,
  bootAt,
  watched,
  whole = true,
  record,
  stillDownMin = STILL_DOWN_MIN,
  intervalMin = INTERVAL_SECS / 60,
}: {
  now: number;
  bootAt: number | null;
  watched: Watched[];
  /** Whether WATCHED is all there is to watch: else one that isn't in it isn't known to be back. */
  whole?: boolean;
  record: IncidentRecord;
  stillDownMin?: number;
  intervalMin?: number;
}): Step {
  const last = ms(record.lastTick);
  const pause = pauseOf(last, now, bootAt, intervalMin);
  const elapsed = pause ? null : Math.max(0, now - (last ?? now));
  const down = watched.filter((w) => w.state === "down");
  const { incident: open, ...kept } = record;
  const next: IncidentRecord = { ...kept, lastTick: iso(now) };
  if (!open && !pause && !down.length) return { record: next, report: null, alarm: null, closed: false };

  const cause = [...(pause ? [pause.cause] : []), ...down.map((w) => `${w.name} is down`)].join("; ");
  const inc: Incident = open
    ? { ...open, things: { ...open.things } }
    : { start: iso(now), cause, things: {}, alarms: [] };
  next.incident = inc;
  if (pause) inc.things[pause.name] ??= pause.thing;
  for (const w of down) inc.things[w.name] = downThing(w, inc.things[w.name], now, elapsed);
  const states = new Map(watched.map((w) => [w.name, w.state]));
  for (const [name, t] of Object.entries(inc.things))
    if (t.back === null && (states.get(name) ?? (whole ? "up" : "unknown")) === "up")
      inc.things[name] = { ...t, back: iso(now) };
  const overs = endedAlarms(inc, now);
  if (overs.length) next.overs = [...(record.overs ?? []), ...overs];
  if (waitsForHub(inc))
    for (const [name, t] of Object.entries(inc.things))
      if (t.back === null) inc.things[name] = { ...t, for: 0 };

  const things = Object.entries(inc.things);
  if (things.some(([, t]) => t.back === null))
    return { record: next, report: null, alarm: dueAlarm(inc, watched, now, stillDownMin), closed: false };
  const lines = things.map(([name, t]) => `${name}: down at ${at(t.down)}, back at ${at(t.back)}`);
  const told = inc.rang || things.some(([, t]) => !t.lasting);
  const report = `Went down and came back (${inc.cause}, from ${at(inc.start)}): ${lines.join("; ")}.`;
  if (!told) delete next.incident;
  return { record: next, report: told ? report : null, alarm: null, closed: true };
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
 * Whether a recover should file no report of its own: an incident is open over more than lasting things, or the record shows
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
  // A lasting thing alone hushes nothing: it may be gone for days.
  const down = Object.values(record.incident?.things ?? {}).filter((t) => t.back === null);
  if (record.incident && (!down.length || down.some((t) => !t.lasting))) return true;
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

export type Run = (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => { status: number | null; out: string };

export const defaultRun: Run = (cmd, args, opts) => {
  const r = spawnSync(cmd, args, { ...opts, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

const ASK = join(dirname(fileURLToPath(import.meta.url)), "..", "commands", "ask-front.ts");

/** File through RUN in MAIN's asks: the ask's id, one queued till the hub is back too (`q<n>`), or null (one line on OUT, as WHO). */
export async function file(
  main: string,
  env: NodeJS.ProcessEnv,
  run: Run,
  out: (l: string) => void,
  args: string[],
  who = "incident",
): Promise<string | null> {
  const asks = watchdogPaths(main, env).asks;
  const r = run("node", [ASK, "ask", "--topic", "watchdog", ...args, "--session", CAP_SESSION], {
    cwd: main,
    env: { ...env, RISA_ASKS_DIR: asks },
  });
  const id = (r.out ?? "").split("\n")[0].trim();
  if (r.status !== 0 || !/^[aq]\d+$/.test(id)) {
    out(`${who}: filing failed (exit ${r.status ?? "none"}): ${(r.out ?? "").split("\n").pop()}`);
    return null;
  }
  return id;
}

/** Rings ALARM and notes it in INC, or says why nothing rang: the next tick tries again. */
function ringFor(alarm: Due, inc: Incident, project: string, by: RingBy, out: (l: string) => void) {
  const { names, tag, title } = alarm;
  const text = `${alarm.text} Seen from ${thisMachine(by.env)}.`;
  const rung = ring({ kind: "alarm", project: alarm.project ?? project, tag, title, text }, by);
  if (rung.how === "failed") return out(`incident: the alarm didn't ring: ${rung.why}`);
  // Another machine's alarm for this outage names that one thing alone: what else is down here still rings.
  const [id, waits] = rung.how === "open" ? [rung.open.id, names.slice(0, 1)] : [rung.id, names];
  const of = rung.how === "open" && rung.open.machine !== thisMachine(by.env) ? rung.open.machine : undefined;
  inc.alarms = [...(inc.alarms ?? []), { id, tag, title, waits, ...(of ? { of } : {}) }];
  inc.rang = true;
  out(`incident: alarm ${id} (${rung.how}): ${waits.join(", ")}`);
}

/**
 * Tells the ends OVERS: those still to be told. Another machine's alarm is its own to end, as it may have named more
 * than is seen here; only for one not HEARD from is it ended from here. Asked of the machines themselves, not of what is
 * watched: one that filed it may lead no project any more (RISA-6320). HEARD undefined: not read, tried again.
 */
function tellOvers(
  overs: Over[],
  heard: Set<string> | undefined,
  by: RingBy,
  now: number,
  out: (l: string) => void,
): Over[] {
  return overs.filter((over) => {
    if (over.of && heard?.has(over.of)) return false;
    if (over.of && !heard) return now - (ms(over.at) ?? 0) < OVER_MS;
    const ended = endAlarm(over, by);
    if (ended.how !== "failed") {
      out(`incident: alarm ${over.id} is over`);
      return false;
    }
    out(`incident: the end of alarm ${over.id} wasn't told: ${ended.why}`);
    return now - (ms(over.at) ?? 0) < OVER_MS;
  });
}

/** The store's name of the project in MAIN. */
const projectAt = (main: string, env: NodeJS.ProcessEnv) => {
  const path = configIn(main);
  return path ? storeNameOf(loadConfig({ path, env, peer: true }).config) : basename(main);
};

/** The leader's incident tick (see the header). HUB and SEND: a test's. Returns the step taken, or null on a failure. */
export async function tick({
  main,
  env = process.env,
  run = defaultRun,
  out = () => {},
  now = Date.now(),
  bootAt,
  hub = defaultHub(env),
  send,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  out?: (line: string) => void;
  now?: number;
  bootAt: number | null;
  hub?: RingBy["hub"];
  send?: RingBy["send"];
}): Promise<Step | null> {
  try {
    const machine = loadMachineConfig({ env });
    const repos = (machine?.repos ?? []).filter((r) => r.work === true).map((r) => r.path);
    const record = readRecord(env);
    const open = Object.values(record.incident?.things ?? {}).flatMap((t) =>
      t.back === null && t.tag ? [t.tag] : [],
    );
    const last = { leads: record.leads, chats: record.chats };
    const { leads, chats, heard, ...seen } = watchedNow({ env, now, repos, ...last, open, hub, out });
    const n = Number(env.RISA_STILL_DOWN_MIN);
    const s = step({
      now,
      bootAt,
      ...seen,
      record: { ...record, ...(leads ? { leads } : {}), ...(chats ? { chats } : {}) },
      stillDownMin: env.RISA_STILL_DOWN_MIN && Number.isFinite(n) && n >= 0 ? n : STILL_DOWN_MIN,
    });
    const next = s.record;
    if (!record.incident && next.incident) out(`incident: opened (${next.incident.cause})`);
    const by: RingBy = { phone: phoneOf(machine), env, now, hub, ...(send ? { send } : {}) };
    // Written before anything rings too: a run cut off meanwhile never forgets what is down.
    writeRecord(env, next);
    if (next.overs) next.overs = tellOvers(next.overs, heard, by, now, out);
    if (!next.overs?.length) delete next.overs;
    if (s.alarm && next.incident) ringFor(s.alarm, next.incident, projectAt(main, env), by, out);
    if (s.report) {
      const id = await file(main, env, run, out, ["--report", s.report]);
      if (id) {
        out(`incident: closed: reported ${id}`);
        delete next.incident;
      }
    }
    writeRecord(env, next);
    return s;
  } catch (e) {
    out(`incident: nothing this tick (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
}
