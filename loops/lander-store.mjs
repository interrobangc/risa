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
// The hub calls are hub-kinds.mjs's: a down hub throws HubDown, with no fallback. OPTS inject
// the hub call, the logger, the cache folder, the clock and the env (hub-kinds.mjs's).
// The lander folder is RISA_LANDER_DIR, else the main checkout's .loops/.lander, found from
// the git common dir whichever worktree the command runs in.
import { execFileSync, spawnSync } from "node:child_process";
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
import { listHubRecords, putHubRecord } from "./hub-kinds.mjs";
import { thisMachine } from "./live-backend.mjs";
import { lockHolder, releaseLock, takeLock } from "./state-tender.mjs";

export const KIND = "lander";

/** WAVE is another machine's: its name is `machine`. */
export class OtherMachine extends Error {
  constructor(/** @type {string} */ machine, /** @type {string} */ topic) {
    super(`the ${topic} wave runs on ${machine}; change it there`);
    this.name = "OtherMachine";
    this.machine = machine;
  }
}

/** The topic's lock is held by a live process `pid`. */
export class LockBusy extends Error {
  constructor(/** @type {string} */ topic, /** @type {number} */ pid) {
    super(`the ${topic} lander lock is held by pid ${pid}; run again`);
    this.name = "LockBusy";
    this.pid = pid;
  }
}

/** @typedef {import("./hub-kinds.mjs").HubKindOpts} HubOpts */

const waveKey = (/** @type {string} */ project, /** @type {string} */ topic) => `${project}/${topic}`;
const backKey = (/** @type {string} */ project, /** @type {string} */ topic) => `${project}/${topic}/back`;

const byKey = (/** @type {string} */ key, /** @type {HubOpts} */ opts) =>
  listHubRecords({ kind: KIND, ...opts }).find((r) => r.key === key)?.record ?? null;

/** The topic's wave record, or null. @param {string} project @param {string} topic @param {HubOpts} [opts] */
export const readWave = (project, topic, opts = {}) => byKey(waveKey(project, topic), opts);

/** Replace the topic's wave record. @param {Record<string, any>} wave @param {HubOpts} [opts] */
export function writeWave(wave, opts = {}) {
  return putHubRecord({
    kind: KIND,
    key: waveKey(wave.project, wave.topic),
    record: wave,
    at: new Date(opts.now ?? Date.now()).toISOString(),
    ...opts,
  });
}

/** The project's wave records (no requests). @param {string} project @param {HubOpts} [opts] */
export function listWaves(project, opts = {}) {
  return listHubRecords({ kind: KIND, ...opts })
    .filter((r) => r.key.startsWith(`${project}/`) && !r.key.endsWith("/back"))
    .map((r) => r.record);
}

/** Throws OtherMachine unless WAVE is MACHINE's. */
export function ownWave(
  /** @type {Record<string, any>} */ wave,
  /** @type {string} */ machine = thisMachine(),
) {
  if (wave.machine !== machine) throw new OtherMachine(wave.machine, wave.topic);
  return wave;
}

/**
 * Write the request to hand the topic's wave back: the wave's number and start time, the why,
 * who and when. The wave's machine applies it when it names the current wave.
 * @param {{ project: string, topic: string, wave: number, startedAt: string, why: string, by: string, now?: number } & HubOpts} a
 */
export function askBack({ project, topic, wave, startedAt, why, by, now = Date.now(), ...opts }) {
  const at = new Date(now).toISOString();
  return putHubRecord({
    kind: KIND,
    key: backKey(project, topic),
    record: { wave, startedAt, why, by, at },
    at,
    ...opts,
  });
}

/** The topic's hand-back request, or null. @param {string} project @param {string} topic @param {HubOpts} [opts] */
export const readBack = (project, topic, opts = {}) => byKey(backKey(project, topic), opts);

// ---- the machine's folder ------------------------------------------------------------

/**
 * The lander folder: RISA_LANDER_DIR, else <main checkout>/.loops/.lander, the main checkout
 * read from CWD's git common dir.
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [opts]
 */
export function landerDir({ env = process.env, cwd = process.cwd() } = {}) {
  if (env.RISA_LANDER_DIR) return resolve(env.RISA_LANDER_DIR);
  const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const common = r.status === 0 ? r.stdout.trim() : "";
  const main = common && basename(common) === ".git" ? dirname(common) : cwd;
  return join(main, ".loops", ".lander");
}

/** @typedef {{ env?: NodeJS.ProcessEnv, cwd?: string }} DirOpts */

const markerFile = (/** @type {string} */ topic, /** @type {DirOpts} */ opts) =>
  join(landerDir(opts), `${topic}.json`);

/** Write the topic's marker: `{ wave, startedAt }`. @param {string} topic @param {{ wave: number, startedAt: string }} marker @param {DirOpts} [opts] */
export function writeMarker(topic, marker, opts = {}) {
  const file = markerFile(topic, opts);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ topic, wave: marker.wave, startedAt: marker.startedAt })}\n`);
  renameSync(tmp, file);
}

/** The topic's marker, or null. @param {string} topic @param {DirOpts} [opts] */
export function readMarker(topic, opts = {}) {
  try {
    return JSON.parse(readFileSync(markerFile(topic, opts), "utf8"));
  } catch {
    return null;
  }
}

/** Every marker on the machine; none with no folder (and none made). @param {DirOpts} [opts] */
export function listMarkers(opts = {}) {
  const dir = landerDir(opts);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => readMarker(f.slice(0, -".json".length), opts))
    .filter(Boolean);
}

/** Remove the topic's marker. @param {string} topic @param {DirOpts} [opts] */
export function clearMarker(topic, opts = {}) {
  try {
    unlinkSync(markerFile(topic, opts));
  } catch {
    /* gone */
  }
}

// ---- the lock ---------------------------------------------------------------------------

/** When PID started (ms), from ps; null when it can't be read. */
export function processStart(/** @type {number} */ pid) {
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const t = Date.parse(out.trim());
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * FN under the topic's lock: taken, run, released in a finally (after FN's promise settles,
 * when it gives one). Held by a live process, it waits up to WAITMS, then throws LockBusy with
 * the pid. A holder that started after the lock was taken is a reused pid: the lock is taken.
 * @template T
 * @param {string} topic @param {() => T} fn
 * @param {{ waitMs?: number, startOf?: (pid: number) => number | null, pollMs?: number } & DirOpts} [opts]
 * @returns {T}
 */
export function withLock(topic, fn, { waitMs = 0, startOf = processStart, pollMs = 200, ...dir } = {}) {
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
          /* another took it first */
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
    if (out && typeof (/** @type {any} */ (out).then) === "function") {
      async = true;
      return /** @type {any} */ (Promise.resolve(out).finally(() => releaseLock(file)));
    }
    return out;
  } finally {
    if (!async) releaseLock(file);
  }
}
