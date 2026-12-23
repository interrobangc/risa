// The lander's record, markers and lock (fix-lander, PRD _The wave record_). The only reader and
// writer of the hub's `lander` records, the machine's markers and the per-topic lock.
//
//   readWave(project, topic)      the topic's wave record, or null (the list filtered by key)
//   writeWave(wave)               replaces it (one row per topic, key <project>/<topic>)
//   listWaves(project)            the project's wave records
//   ownWave(wave, machine)        throws OtherMachine when WAVE is another machine's
//   askBack({ project, topic, wave, startedAt, why, by, now })   the hand-back request (…/back)
//   readBack(project, topic)      the request, or null
//   writeMarker, readMarker, listMarkers, clearMarker   <lander dir>/<topic>.json
//   withLock(topic, fn, { waitMs })   FN under the topic's lock; LockBusy when a live process holds it
//
// The hub calls are store/hub-kinds.ts's: a down hub throws HubDown, with no fallback. OPTS inject
// the hub call, the logger, the cache folder, the clock and the env (store/hub-kinds.ts's).
// The lander folder is RISA_LANDER_DIR, else the main checkout's .loops/.lander, found from
// the git common dir whichever worktree the command runs in.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { thisMachine } from "../store/live-backend.ts";
import { lockHolder, releaseLock, takeLock } from "../fleet/state-tender.ts";
import { gitCommonDir } from "../shared/checkout.ts";
import { kindOfName } from "../roles/door.ts";

export const KIND = "lander";

/** WAVE is another machine's: its name is `machine`. */
export class OtherMachine extends Error {
  machine: string;
  constructor(machine: string, topic: string) {
    super(`the ${topic} wave runs on ${machine}; change it there`);
    this.name = "OtherMachine";
    this.machine = machine;
  }
}

/** The topic's lock is held by a live process `pid`. */
export class LockBusy extends Error {
  pid: number;
  constructor(topic: string, pid: number) {
    super(`the ${topic} lander lock is held by pid ${pid}; run again`);
    this.name = "LockBusy";
    this.pid = pid;
  }
}

export type HubOpts = import("../store/hub-kinds.ts").HubKindOpts;

const waveKey = (project: string, topic: string) => `${project}/${topic}`;
const backKey = (project: string, topic: string) => `${project}/${topic}/back`;

const byKey = (key: string, opts: HubOpts) =>
  listHubRecords({ kind: KIND, ...opts }).find((r) => r.key === key)?.record ?? null;

/** The topic's wave record, or null. */
export const readWave = (project: string, topic: string, opts: HubOpts = {}) =>
  byKey(waveKey(project, topic), opts);

/** Replace the topic's wave record. */
export function writeWave(wave: Record<string, any>, opts: HubOpts = {}) {
  return putHubRecord({
    kind: KIND,
    key: waveKey(wave.project, wave.topic),
    record: wave,
    at: new Date(opts.now ?? Date.now()).toISOString(),
    ...opts,
  });
}

/** The project's wave records (no requests). */
export function listWaves(project: string, opts: HubOpts = {}) {
  return listHubRecords({ kind: KIND, ...opts })
    .filter((r) => r.key.startsWith(`${project}/`) && !r.key.endsWith("/back"))
    .map((r) => r.record);
}

/** Throws OtherMachine unless WAVE is MACHINE's. */
export function ownWave(wave: Record<string, any>, machine: string = thisMachine()) {
  if (wave.machine !== machine) throw new OtherMachine(wave.machine, wave.topic);
  return wave;
}

/**
 * Write the request to hand the topic's wave back: the wave's number and start time, the why,
 * who and when. The wave's machine applies it when it names the current wave.
 */
export function askBack({
  project,
  topic,
  wave,
  startedAt,
  why,
  by,
  now = Date.now(),
  ...opts
}: {
  project: string;
  topic: string;
  wave: number;
  startedAt: string;
  why: string;
  by: string;
  now?: number;
} & HubOpts) {
  const at = new Date(now).toISOString();
  return putHubRecord({
    kind: KIND,
    key: backKey(project, topic),
    record: { wave, startedAt, why, by, at },
    at,
    ...opts,
  });
}

/** The topic's hand-back request, or null. */
export const readBack = (project: string, topic: string, opts: HubOpts = {}) =>
  byKey(backKey(project, topic), opts);

// ---- the machine's folder ------------------------------------------------------------

/**
 * The lander folder: RISA_LANDER_DIR, else <main checkout>/.loops/.lander, the main checkout
 * read from CWD's git common dir.
 */
export function landerDir({
  env = process.env,
  cwd = process.cwd(),
}: { env?: NodeJS.ProcessEnv; cwd?: string } = {}) {
  if (env.RISA_LANDER_DIR) return resolve(env.RISA_LANDER_DIR);
  const common = gitCommonDir(cwd) ?? "";
  const main = common && basename(common) === ".git" ? dirname(common) : cwd;
  return join(main, ".loops", ".lander");
}

export type DirOpts = { env?: NodeJS.ProcessEnv; cwd?: string; log?: (line: string) => void };

const markerFile = (topic: string, opts: DirOpts) => join(landerDir(opts), `${topic}.json`);

/** Write the topic's marker: `{ wave, startedAt }`. */
export function writeMarker(topic: string, marker: { wave: number; startedAt: string }, opts: DirOpts = {}) {
  const file = markerFile(topic, opts);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ topic, wave: marker.wave, startedAt: marker.startedAt })}\n`);
  renameSync(tmp, file);
}

/**
 * The topic's marker, or null. A marker that is there but can't be read or isn't JSON is logged
 * (OPTS.log, console.error by default) and read as none (RISA-3441).
 */
export function readMarker(topic: string, opts: DirOpts = {}) {
  const file = markerFile(topic, opts);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    // fallback: no marker (written by rename, so never half read)
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    (opts.log ?? console.error)(`lander: marker ${file} unreadable: ${(e as Error).message}`);
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    (opts.log ?? console.error)(`lander: marker ${file} isn't JSON: ${(e as Error).message}`);
    return null;
  }
}

/** Whether the topic has a marker here, one that can't be read too: its waves are held all the same. */
export const hasMarker = (topic: string, opts: DirOpts = {}) => existsSync(markerFile(topic, opts));

/** Every marker on the machine; none with no folder (and none made). */
export function listMarkers(opts: DirOpts = {}) {
  const dir = landerDir(opts);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f: string) => f.endsWith(".json"))
    .sort()
    .map((f: string) => readMarker(f.slice(0, -".json".length), opts))
    .filter(Boolean);
}

/** Where a topic's named jobs are kept: `<topic>.jobs` beside its marker, an id a line. */
export const namedJobsFile = (topic: string, opts: DirOpts = {}) => join(landerDir(opts), `${topic}.jobs`);

/** The ids of the jobs the waves with a marker name (lander.ts nameJobs), which the job tick keeps. */
export function namedJobs(opts: DirOpts = {}): string[] {
  const dir = landerDir(opts);
  if (!existsSync(dir)) return [];
  // By the marker's name alone: one that can't be read still keeps its topic's jobs.
  const topics = readdirSync(dir).flatMap((f: string) =>
    f.endsWith(".json") ? [f.slice(0, -".json".length)] : [],
  );
  return topics.flatMap((topic: string) => {
    try {
      return readFileSync(namedJobsFile(topic, opts), "utf8").split("\n").filter(Boolean);
    } catch (e) {
      // fallback: none named yet
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        (opts.log ?? console.error)(`lander: ${topic}'s named jobs unreadable: ${(e as Error).message}`);
      return [];
    }
  });
}

/** A session record the lander tick keeps: prd-<topic> marked `running` (lander.ts lostMarks). */
export const runningMark = (name: string, record: Record<string, any> | null | undefined) =>
  kindOfName(name) === "prd" && record?.lander === "running";

/**
 * Whether the lander tick has work (lander.ts tickAll, and the dispatcher's landerStep before it
 * spawns one, RISA-3006): a marker on the machine (listMarkers), or a session record among
 * RECORDS marked running (runningMark). A folder that can't be read throws.
 */
export function landerWork(
  records: { name: string; record: Record<string, any> | null }[],
  opts: DirOpts = {},
) {
  return listMarkers(opts).length > 0 || records.some((r) => runningMark(r.name, r.record));
}

/** Remove the topic's marker. */
export function clearMarker(topic: string, opts: DirOpts = {}) {
  try {
    unlinkSync(markerFile(topic, opts));
  } catch {
    // fallback: gone already
  }
}

// ---- the lock ---------------------------------------------------------------------------

/** When PID started (ms), from ps; null when it can't be read. */
export function processStart(pid: number): number | null {
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const t = Date.parse(out.trim());
    return Number.isFinite(t) ? t : null;
  } catch (e) {
    // fallback: ps exits 1 for a pid that is gone
    if ((e as { status?: number }).status !== 1)
      console.error(`lander-store: ps for pid ${pid} failed: ${(e as Error).message}`);
    return null;
  }
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * FN under the topic's lock: taken, run, released in a finally (after FN's promise settles,
 * when it gives one). Held by a live process, it waits up to WAITMS, then throws LockBusy with
 * the pid. A holder that started after the lock was taken is a reused pid: the lock is taken.
 */
export function withLock<T>(
  topic: string,
  fn: () => T,
  {
    waitMs = 0,
    startOf = processStart,
    pollMs = 200,
    ...dir
  }: { waitMs?: number; startOf?: (pid: number) => number | null; pollMs?: number } & DirOpts = {},
): T {
  const file = join(landerDir(dir), `${topic}.lock`);
  mkdirSync(dirname(file), { recursive: true });
  const until = Date.now() + waitMs;
  for (;;) {
    const holder = lockHolder(file);
    if (holder && holder.pid !== process.pid) {
      const started = startOf(holder.pid);
      const taken = Date.parse(holder.startedAt ?? "");
      if (started != null && Number.isFinite(taken) && started > taken) {
        try {
          unlinkSync(file);
        } catch {
          // fallback: another took it first
        }
        continue;
      }
    }
    if (takeLock(file)) break;
    const pid = lockHolder(file)?.pid ?? holder?.pid ?? 0;
    if (Date.now() >= until) throw new LockBusy(topic, pid);
    pause(Math.min(pollMs, Math.max(until - Date.now(), 1)));
  }
  let async = false;
  try {
    const out = fn();
    if (out && typeof (out as any).then === "function") {
      async = true;
      return Promise.resolve(out).finally(() => releaseLock(file)) as any;
    }
    return out;
  } finally {
    if (!async) releaseLock(file);
  }
}
