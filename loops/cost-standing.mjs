// The standing sweep (cost-measure-3, RISA-1546): the backlog, inbox, coordinator and
// tender sessions' spend into the hub's cost rows. Their Claude ids are tagged in the run
// log by their hooks (heartbeat.mjs: `session-claude` { sessionKind, name, id,
// transcript }); the sweep reads the tagged transcripts, and each one's
// subagents/agent-*.jsonl, changed since its last run, and puts their rows under topic =
// the session kind, each with `kind` (the same) and `subagent`, line `orchestration` or
// `subagent`. Untagged transcripts stay out.
//
// Hotfix, side and recovery sessions (cost-measure-4, RISA-1892..1894) are tagged the same
// way; their rows go under topic = kind = the session kind, line = the event's session name
// (`hotfix-<t>`, `side-<id>`, `recover`), subagent rows too (only the mark sets them apart).
// One whose transcript sits in a topic worktree's projects folder (cost.mjs folderTopic: a
// planner's or orchestrator's job agent runs in the caller's cwd) is skipped: that topic's
// ledger reads it, and stays its one writer (a put by message id overwrites topic and kind).
//
// - standingTranscripts(events, { since, files }): pure. FILES maps each path that exists
//   (an event's transcript and its subagents' files) to its mtime (ms); the transcripts
//   to read: { path, kind, subagent } for those whose mtime is at or after SINCE (ms; none:
//   every one), one per path, the first event naming it giving its kind; a hotfix, side or
//   recovery event's carry `line` (its name), and SKIP(transcript) true leaves one out.
// - sweepStanding({ main, project, env, hub }): the runner. No hub configured (hubConfigured):
//   { status: "no-hub" }, nothing read. Else it takes the lock (a folder beside the run log,
//   made by mkdirSync without recursive, so one run holds it; one older than 10 minutes is
//   stale and taken; a fresh held one: { status: "running" }), notes its start (the earlier of
//   now() and the lock's mtime, so a write after it never carries an older mtime), reads the
//   stamp (the last good run's start), and with nothing changed since returns
//   { status: "nothing" }: no hub call, no stamp. Else it puts the rows per kind and, only
//   once every put succeeded, stamps its start: { status: "put", rows, files }. A down hub
//   or one below cost-kinds throws (HubDown, HubOld) and leaves the stamp, so the next run
//   reads the same files again (the put is an upsert by message id).
//
// The paths, per checkout (sweepPaths): the run log is the hooks' (landing/run-log.mjs runLogPath:
// RISA_RUN_LOG, else beside RISA_SESSIONS_DIR, else <main>/.loops/.run-log.jsonl); the stamp <main>/.loops/.cost-sweep.json;
// the lock .cost-sweep.lock beside the run log. `cost.mjs ledger --standing` runs it, and
// session.sh starts that at each standing session's start.
//
// - backfillNamed(main, { env }): the one-time backfill for named backlog sessions
//   (`backlog-<name>`) that ran before their hooks tagged them (RISA-1813): each top-level
//   transcript of MAIN's project folder whose custom title (within its first 20 lines) is
//   `backlog - <name>[ (…)]` gets its `session-claude` event, once per id, and the stamp
//   goes, so the next sweep reads these older files. It does both under the sweep's lock
//   (RISA-1845: a sweep in flight would otherwise stamp over the removal): while a fresh
//   run holds it, it retries every second for up to BACKFILL_WAIT_MS (30 s, never past
//   STALE_LOCK_MS), then gives { status: "running" }, nothing tagged and the stamp left.
//   `cost.mjs ledger --standing --backfill` runs it before the sweep (and exits 1 on
//   "running"); nothing runs it at a session's start.
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { folderTopic, hubConfigured, parseTranscript } from "./cost.mjs";
import { claudeProjects, projectFolder } from "./host.mjs";
import { putCostRows } from "./cost/hub-cost.ts";
import { hubEnv } from "./store/live-backend.mjs";
import { appendEvent, runLogPath } from "./landing/run-log.mjs";

/** A lock older than this is a dead run's. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

/** How long a backfill waits for a fresh sweep's lock, and how often it retries. */
export const BACKFILL_WAIT_MS = Math.min(30_000, STALE_LOCK_MS);
const BACKFILL_RETRY_MS = 1000;

const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The subagents folder beside a session transcript: <dir>/<id>/subagents. */
const subagentsOf = (/** @type {string} */ transcript) =>
  join(dirname(transcript), basename(transcript).replace(/\.jsonl$/, ""), "subagents");

const AGENT = /^agent-[^/\\]*\.jsonl$/;

/** The standing kinds: their rows' line is `orchestration` or `subagent`; any other tagged kind's, its session's name. */
const STANDING = new Set(["backlog", "inbox", "coordinator", "tender"]);

/**
 * The transcripts the sweep reads: each `session-claude` event's transcript and its
 * subagents' files that FILES holds, with mtime at or after SINCE, one per path.
 * @param {any[]} events the run log's events
 * @param {{ since?: number | null, files: Map<string, number>, skip?: (transcript: string) => boolean }} opts
 * @returns {{ path: string, kind: string, subagent: boolean, line?: string }[]}
 */
export function standingTranscripts(events, { since = null, files, skip = () => false }) {
  /** @type {{ path: string, kind: string, subagent: boolean, line?: string }[]} */
  const out = [];
  const seen = new Set();
  const paths = [...files.keys()];
  for (const e of events) {
    if (e?.kind !== "session-claude") continue;
    const { transcript, sessionKind: kind } = e;
    if (typeof transcript !== "string" || !transcript || typeof kind !== "string" || !kind) continue;
    const named = !STANDING.has(kind);
    const line = named && typeof e.name === "string" && e.name ? e.name : kind;
    if (named && (seen.has(transcript) || skip(transcript))) continue;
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
      if (since == null || mtime >= since) out.push({ path, kind, subagent, ...(named ? { line } : {}) });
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

/** The mtime (ms) of the lock folder LOCK, else null. */
function lockTime(/** @type {string} */ lock) {
  try {
    return statSync(lock).mtimeMs;
  } catch {
    return null;
  }
}

/** A parsed row as the hub's: line (LINE, else a standing kind's), kind and subagent set. */
const standingRow = (
  /** @type {any} */ r,
  /** @type {string} */ kind,
  /** @type {boolean} */ subagent,
  /** @type {string | undefined} */ line,
) => ({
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
  line: line ?? (subagent ? "subagent" : "orchestration"),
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
  const taken = now();
  if (!takeLock(lock, taken)) return { status: "running" };
  try {
    // The start on the filesystem's clock too (RISA-1850): a file's mtime comes from the
    // kernel's coarse clock, which can lag now() by a tick, so a write after now() could
    // carry an mtime below it; one after the lock was made carries the lock's or later.
    const start = Math.min(taken, Math.floor(lockTime(lock) ?? taken));
    const events = readEvents(log);
    /** @type {Map<string, boolean>} each projects folder's answer, read once */
    const topical = new Map();
    const skip = (/** @type {string} */ t) => {
      const folder = dirname(t);
      if (!topical.has(folder)) topical.set(folder, folderTopic(main, folder) !== null);
      return /** @type {boolean} */ (topical.get(folder));
    };
    const read = standingTranscripts(events, { since: readStamp(stamp), files: filesOf(events), skip });
    if (!read.length) return { status: "nothing" };
    /** @type {Map<string, Map<string, any>>} */
    const byKind = new Map();
    for (const { path, kind, subagent, line } of read) {
      let text;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        continue; // gone since it was listed
      }
      if (!byKind.has(kind)) byKind.set(kind, new Map());
      const rows = /** @type {Map<string, any>} */ (byKind.get(kind));
      for (const r of parseTranscript(text, { file: path }).rows)
        rows.set(r.id, standingRow(r, kind, subagent, line));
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

/** A named backlog session's custom title: `backlog - <name>`, maybe a `(…)` after. */
const NAMED_TITLE = /^backlog - ([a-z0-9-]+)( \(.*\))?$/;

/** The first N lines of the file PATH ([] when unreadable), read in chunks. */
function headLines(/** @type {string} */ path, n = 20) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return [];
  }
  try {
    const buf = Buffer.alloc(64 * 1024);
    let text = "";
    for (;;) {
      const got = readSync(fd, buf, 0, buf.length, null);
      if (!got) break;
      text += buf.toString("utf8", 0, got);
      if (text.split("\n").length > n) break;
    }
    return text.split("\n").slice(0, n);
  } catch {
    return [];
  } finally {
    closeSync(fd);
  }
}

/** The name in a transcript's custom title (`backlog - <name>`), else null. */
function namedBacklog(/** @type {string} */ path) {
  for (const line of headLines(path)) {
    if (!line.includes('"custom-title"')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.type !== "custom-title" || typeof e.customTitle !== "string") continue;
    const m = NAMED_TITLE.exec(e.customTitle);
    return m ? m[1] : null;
  }
  return null;
}

/**
 * Tags the named backlog sessions' transcripts of the checkout MAIN in its run log, once
 * per id, and removes the sweep's stamp, both under the sweep's lock. FOUND: the named
 * transcripts; TAGGED: the events appended. A fresh run holding the lock past WAITMS
 * (capped at STALE_LOCK_MS; PAUSE between tries): { status: "running" }, nothing done.
 * @param {string} main
 * @param {{ env?: NodeJS.ProcessEnv, now?: () => number, waitMs?: number,
 *   pause?: (ms: number) => void }} [opts]
 * @returns {{ status: "running" } | { status: "tagged", tagged: number, found: number }}
 */
export function backfillNamed(
  main,
  { env = process.env, now = Date.now, waitMs = BACKFILL_WAIT_MS, pause: wait = pause } = {},
) {
  const folder = join(claudeProjects(env), projectFolder(main));
  const { log, stamp, lock } = sweepPaths(main, env);
  const retries = Math.floor(Math.min(waitMs, STALE_LOCK_MS) / BACKFILL_RETRY_MS);
  for (let i = 0; !takeLock(lock, now()); i++) {
    if (i >= retries) return { status: "running" };
    wait(BACKFILL_RETRY_MS);
  }
  try {
    let names = [];
    try {
      names = readdirSync(folder, { withFileTypes: true })
        .filter((d) => d.isFile() && d.name.endsWith(".jsonl"))
        .map((d) => d.name)
        .sort();
    } catch {
      // no project folder
    }
    let tagged = 0;
    let found = 0;
    for (const file of names) {
      const transcript = join(folder, file);
      const name = namedBacklog(transcript);
      if (!name) continue;
      found++;
      const fields = {
        sessionKind: "backlog",
        name: `backlog-${name}`,
        id: file.replace(/\.jsonl$/, ""),
        transcript,
      };
      if (appendEvent(log, "session-claude", fields, { once: ["id"] })) tagged++;
    }
    rmSync(stamp, { force: true });
    return { status: "tagged", tagged, found };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
