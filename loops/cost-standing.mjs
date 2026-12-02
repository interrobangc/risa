// The standing sweep (cost-measure-3, RISA-1546): the backlog, inbox, coordinator and
// tender sessions' spend into the hub's cost rows. Their Claude ids are tagged in the run
// log by their hooks (heartbeat.mjs: `session-claude` { sessionKind, name, id,
// transcript }); the sweep reads the tagged transcripts, and each one's
// subagents/agent-*.jsonl, changed since its last run, and puts their rows under topic =
// the session kind, each with `kind` (the same) and `subagent`, line `orchestration` or
// `subagent`. Untagged transcripts stay out.
//
// - standingTranscripts(events, { since, files }): pure. FILES maps each path that exists
//   (an event's transcript and its subagents' files) to its mtime (ms); the transcripts
//   to read: { path, kind, subagent } for those whose mtime is at or after SINCE (ms; none:
//   every one), one per path, the first event naming it giving its kind.
// - sweepStanding({ main, project, env, hub }): the runner. No hub configured (hubConfigured):
//   { status: "no-hub" }, nothing read. Else it takes the lock (a folder beside the run log,
//   made by mkdirSync without recursive, so one run holds it; one older than 10 minutes is
//   stale and taken; a fresh held one: { status: "running" }), notes its start, reads the
//   stamp (the last good run's start), and with nothing changed since returns
//   { status: "nothing" }: no hub call, no stamp. Else it puts the rows per kind and, only
//   once every put succeeded, stamps its start: { status: "put", rows, files }. A down hub
//   or one below cost-kinds throws (HubDown, HubOld) and leaves the stamp, so the next run
//   reads the same files again (the put is an upsert by message id).
//
// The paths, per checkout (sweepPaths): the run log is the hooks' (run-log.mjs runLogPath:
// RISA_RUN_LOG, else beside RISA_SESSIONS_DIR, else <main>/.loops/.run-log.jsonl); the stamp <main>/.loops/.cost-sweep.json;
// the lock .cost-sweep.lock beside the run log. `cost.mjs ledger --standing` runs it, and
// session.sh starts that at each standing session's start.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hubConfigured, parseTranscript } from "./cost.mjs";
import { putCostRows } from "./hub-cost.mjs";
import { hubEnv } from "./live-backend.mjs";
import { runLogPath } from "./run-log.mjs";

/** A lock older than this is a dead run's. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

/** The subagents folder beside a session transcript: <dir>/<id>/subagents. */
const subagentsOf = (/** @type {string} */ transcript) =>
  join(dirname(transcript), basename(transcript).replace(/\.jsonl$/, ""), "subagents");

const AGENT = /^agent-[^/\\]*\.jsonl$/;

/**
 * The transcripts the sweep reads: each `session-claude` event's transcript and its
 * subagents' files that FILES holds, with mtime at or after SINCE, one per path.
 * @param {any[]} events the run log's events
 * @param {{ since?: number | null, files: Map<string, number> }} opts
 * @returns {{ path: string, kind: string, subagent: boolean }[]}
 */
export function standingTranscripts(events, { since = null, files }) {
  /** @type {{ path: string, kind: string, subagent: boolean }[]} */
  const out = [];
  const seen = new Set();
  const paths = [...files.keys()];
  for (const e of events) {
    if (e?.kind !== "session-claude") continue;
    const { transcript, sessionKind: kind } = e;
    if (typeof transcript !== "string" || !transcript || typeof kind !== "string" || !kind) continue;
    const subs = subagentsOf(transcript);
    const candidates = [
      { path: transcript, subagent: false },
      ...paths
        .filter((p) => dirname(p) === subs && AGENT.test(basename(p)))
        .sort()
        .map((path) => ({ path, subagent: true })),
    ];
    for (const { path, subagent } of candidates) {
      const mtime = files.get(path);
      if (mtime === undefined || seen.has(path)) continue;
      seen.add(path);
      if (since == null || mtime >= since) out.push({ path, kind, subagent });
    }
  }
  return out;
}

/**
 * The sweep's files for the checkout MAIN.
 * @param {string} main @param {NodeJS.ProcessEnv} [env]
 */
export function sweepPaths(main, env = process.env) {
  const log = runLogPath(env, main);
  return { log, stamp: join(main, ".loops/.cost-sweep.json"), lock: join(dirname(log), ".cost-sweep.lock") };
}

/** The run log's events, [] when there is none; a line that isn't JSON is skipped. */
function readEvents(/** @type {string} */ log) {
  let text;
  try {
    text = readFileSync(log, "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (!line.includes('"session-claude"')) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

/** The mtime (ms) of each tagged transcript and subagent file that exists. */
function filesOf(/** @type {any[]} */ events) {
  /** @type {Map<string, number>} */
  const files = new Map();
  const mtime = (/** @type {string} */ p) => {
    try {
      const s = statSync(p);
      if (s.isFile()) files.set(p, s.mtimeMs);
    } catch {
      // gone
    }
  };
  for (const e of events) {
    if (e?.kind !== "session-claude" || typeof e.transcript !== "string" || !e.transcript) continue;
    if (files.has(e.transcript)) continue;
    mtime(e.transcript);
    const subs = subagentsOf(e.transcript);
    let names;
    try {
      names = readdirSync(subs);
    } catch {
      continue;
    }
    for (const n of names) if (AGENT.test(n)) mtime(join(subs, n));
  }
  return files;
}

/** The stamp's time (ms), else null. */
function readStamp(/** @type {string} */ stamp) {
  try {
    const t = Date.parse(JSON.parse(readFileSync(stamp, "utf8"))?.since);
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/** Takes the lock folder LOCK: true when taken, false when a fresh run holds it. */
function takeLock(/** @type {string} */ lock, /** @type {number} */ now) {
  mkdirSync(dirname(lock), { recursive: true });
  for (let tries = 0; tries < 2; tries++) {
    try {
      mkdirSync(lock);
      return true;
    } catch (e) {
      if (/** @type {any} */ (e)?.code !== "EEXIST") throw e;
    }
    let age;
    try {
      age = now - statSync(lock).mtimeMs;
    } catch {
      continue; // just released: try again
    }
    if (age < STALE_LOCK_MS) return false;
    rmSync(lock, { recursive: true, force: true });
  }
  return false;
}

/** A parsed row as the hub's: line, kind and subagent set. */
const standingRow = (/** @type {any} */ r, /** @type {string} */ kind, /** @type {boolean} */ subagent) => ({
  id: r.id,
  model: r.model,
  input: r.input,
  output: r.output,
  cacheRead: r.cacheRead,
  cacheWrite: r.cacheWrite,
  ...(r.cacheWrite1h ? { cacheWrite1h: r.cacheWrite1h } : {}),
  ...(r.ci ? { ci: true } : {}),
  ...(r.runs ? { runs: r.runs } : {}),
  ...(r.at ? { at: r.at } : {}),
  line: subagent ? "subagent" : "orchestration",
  kind,
  subagent,
});

/**
 * Sweeps the checkout MAIN's tagged standing transcripts onto the hub as PROJECT's rows.
 * Throws HubDown or HubOld from a put, the stamp left as it was.
 * @param {{ main: string, project: string, env?: NodeJS.ProcessEnv,
 *   hub?: (op: string, args?: any) => any, now?: () => number }} opts
 * @returns {{ status: "no-hub" | "running" | "nothing" } | { status: "put", rows: number, files: number }}
 */
export function sweepStanding({ main, project, env = process.env, hub, now = Date.now }) {
  if (!hubConfigured(env)) return { status: "no-hub" };
  const { log, stamp, lock } = sweepPaths(main, env);
  const start = now();
  if (!takeLock(lock, start)) return { status: "running" };
  try {
    const events = readEvents(log);
    const read = standingTranscripts(events, { since: readStamp(stamp), files: filesOf(events) });
    if (!read.length) return { status: "nothing" };
    /** @type {Map<string, Map<string, any>>} */
    const byKind = new Map();
    for (const { path, kind, subagent } of read) {
      let text;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        continue; // gone since it was listed
      }
      if (!byKind.has(kind)) byKind.set(kind, new Map());
      const rows = /** @type {Map<string, any>} */ (byKind.get(kind));
      for (const r of parseTranscript(text, { file: path }).rows)
        rows.set(r.id, standingRow(r, kind, subagent));
    }
    let n = 0;
    for (const [kind, rows] of [...byKind].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      putCostRows(project, kind, [...rows.values()], { env: hubEnv(env), hub });
      n += rows.size;
    }
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, `${JSON.stringify({ since: new Date(start).toISOString() })}\n`);
    return { status: "put", rows: n, files: read.length };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
