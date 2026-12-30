// The standing sweep (cost-measure-3, RISA-1546): the backlog, inbox, coordinator and
// tender sessions' spend into the hub's cost rows. Their Claude ids are tagged in the run
// log by their hooks (`session-claude` { sessionKind, name, id,
// transcript }); the sweep reads the tagged transcripts, and each one's
// subagents', changed since its last run, and puts their rows under topic =
// the session kind, each with `kind` (the same) and `subagent`, line `orchestration` or
// `subagent`. Untagged transcripts stay out.
//
// Hotfix, side and recovery sessions (cost-measure-4, RISA-1892..1894) are tagged the same
// way; their rows go under topic = kind = the session kind, line = the event's session name
// (`hotfix-<t>`, `side-<id>`, `recover`), subagent rows too (only the mark sets them apart).
// One whose transcript sits in a topic worktree's projects folder (folderTopic: a
// planner's or orchestrator's job agent runs in the caller's cwd) is skipped: that topic's
// ledger reads it, and stays its one writer (a put by message id overwrites topic and kind).
//
// - standingTranscripts(events, { since, files, agents }): pure. FILES maps each path that exists
//   (an event's transcript and its subagents' files) to its mtime (ms); the transcripts
//   to read: { path, kind, subagent } for those whose mtime is at or after SINCE (ms; none:
//   every one), one per path, the first event naming it giving its kind; a hotfix, side or
//   recovery event's carry `line` (its name), and SKIP(transcript) true leaves one out.
// - sweepStanding({ main, project, log, env, hub }): the runner. No hub configured (hubConfigured):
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
// The paths, per checkout (sweepPaths): the run log is the caller's to name (LOG, where the hooks write);
// the stamp <main>/.loops/.cost-sweep.json; the lock .cost-sweep.lock beside the run log.
// `ledger --standing` runs it, and
// session.sh starts that at each standing session's start.
//
// - backfillNamed(main, { log, tag, env }): the one-time backfill for named backlog sessions
//   (`backlog-<name>`, `researcher-<name>`, `task-<name>`) that ran before their hooks tagged them (RISA-1813): each top-level
//   transcript of MAIN's project folder whose custom title (within its first 20 lines) is
//   `<role> - <name>[ (…)]` gets its `session-claude` event, once per id (TAG, the caller's writer), and the stamp
//   goes, so the next sweep reads these older files. It does both under the sweep's lock
//   (RISA-1845: a sweep in flight would otherwise stamp over the removal): while a fresh
//   run holds it, it retries every second for up to BACKFILL_WAIT_MS (30 s, never past
//   STALE_LOCK_MS), then gives { status: "running" }, nothing tagged and the stamp left.
//   `ledger --standing --backfill` runs it before the sweep (and exits 1 on
//   "running"); nothing runs it at a session's start.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountsProgram } from "../providers/door.ts";
import { hubEnv } from "../store/live-backend.ts";
import { folderTopic } from "./collect.ts";
import { putCostRows } from "./hub-cost.ts";
import type { HubFn } from "./hub-cost.ts";
import { hubConfigured } from "./ledger.ts";
import { rowsOf } from "./rows.ts";
import type { Row } from "./rows.ts";

/** A lock older than this is a dead run's. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

/** How long a backfill waits for a fresh sweep's lock, and how often it retries. */
export const BACKFILL_WAIT_MS = Math.min(30_000, STALE_LOCK_MS);
const BACKFILL_RETRY_MS = 1000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The program whose transcripts are swept: an event names none, so it is the one whose accounts the machine lists. */
const program = () => accountsProgram();

/** The standing kinds: their rows' line is `orchestration` or `subagent`; any other tagged kind's, its session's name. */
const STANDING = new Set(["backlog", "inbox", "coordinator", "tender"]);

/**
 * The transcripts the sweep reads: each `session-claude` event's transcript and its
 * subagents' (AGENTS, by its path) that FILES holds, with mtime at or after SINCE, one per path.
 * EVENTS: the run log's events.
 */
export function standingTranscripts(
  events: any[],
  {
    since = null,
    files,
    agents = new Map(),
    skip = () => false,
  }: {
    since?: number | null;
    files: Map<string, number>;
    agents?: Map<string, string[]>;
    skip?: (transcript: string) => boolean;
  },
): { path: string; kind: string; subagent: boolean; line?: string }[] {
  const out: { path: string; kind: string; subagent: boolean; line?: string }[] = [];
  const seen = new Set();
  for (const e of events) {
    if (e?.kind !== "session-claude") continue;
    const { transcript, sessionKind: kind } = e;
    if (typeof transcript !== "string" || !transcript || typeof kind !== "string" || !kind) continue;
    const named = !STANDING.has(kind);
    const line = named && typeof e.name === "string" && e.name ? e.name : kind;
    if (named && (seen.has(transcript) || skip(transcript))) continue;
    const candidates = [
      { path: transcript, subagent: false },
      ...(agents.get(transcript) ?? []).map((path) => ({ path, subagent: true })),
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

/** The sweep's files for the checkout MAIN, whose run log is LOG. */
export function sweepPaths(main: string, log: string) {
  return { stamp: join(main, ".loops/.cost-sweep.json"), lock: join(dirname(log), ".cost-sweep.lock") };
}

/** The run log's events, [] when there is none; a line that isn't JSON is skipped. */
function readEvents(log: string) {
  let text;
  try {
    text = readFileSync(log, "utf8");
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`cost-standing: reading ${log} failed: ${message}`);
    return [];
  }
  return text.split("\n").flatMap((line: string) => {
    if (!line.includes('"session-claude"')) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      // fallback: a line that isn't JSON (one half-written) is skipped
      return [];
    }
  });
}

/** The mtime (ms) of each tagged transcript and subagent's that exists (FILES), and each transcript's subagents' (AGENTS). */
function filesOf(events: any[]) {
  const files = new Map<string, number>();
  const agents = new Map<string, string[]>();
  const mtime = (p: string) => {
    try {
      const s = statSync(p);
      if (s.isFile()) files.set(p, s.mtimeMs);
    } catch {
      // fallback: gone since it was tagged
    }
  };
  for (const e of events) {
    if (e?.kind !== "session-claude" || typeof e.transcript !== "string" || !e.transcript) continue;
    if (agents.has(e.transcript)) continue;
    const subs = program().wrote.agentLogs(e.transcript);
    agents.set(e.transcript, subs);
    for (const path of [e.transcript, ...subs]) mtime(path);
  }
  return { files, agents };
}

/** The stamp's time (ms), else null. */
function readStamp(stamp: string) {
  try {
    const t = Date.parse(JSON.parse(readFileSync(stamp, "utf8"))?.since);
    return Number.isFinite(t) ? t : null;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`cost-standing: reading ${stamp} failed: ${message}`);
    return null;
  }
}

/** Takes the lock folder LOCK: true when taken, false when a fresh run holds it. */
function takeLock(lock: string, now: number) {
  mkdirSync(dirname(lock), { recursive: true });
  for (let tries = 0; tries < 2; tries++) {
    try {
      mkdirSync(lock);
      return true;
    } catch (e) {
      if ((e as any)?.code !== "EEXIST") throw e;
    }
    let age;
    try {
      age = now - statSync(lock).mtimeMs;
    } catch {
      // fallback: just released: try again
      continue;
    }
    if (age < STALE_LOCK_MS) return false;
    rmSync(lock, { recursive: true, force: true });
  }
  return false;
}

/** The mtime (ms) of the lock folder LOCK, else null. */
function lockTime(lock: string) {
  try {
    return statSync(lock).mtimeMs;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`cost-standing: ${lock} can't be looked at: ${message}`);
    return null;
  }
}

/** A parsed row as the hub's: line (LINE, else a standing kind's), kind and subagent set. */
const standingRow = (r: any, kind: string, subagent: boolean, line: string | undefined) => ({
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

/** The rows of MAIN's tagged transcripts written at or after SINCE (ms; none: every one), by kind (ONLY's alone with it), and how many files they are in. */
function taggedRows(main: string, log: string, since: number | null, only?: string) {
  const events = readEvents(log).filter((e: { sessionKind?: string }) => !only || e.sessionKind === only);
  /** Each projects folder's answer, read once. */
  const topical = new Map<string, boolean>();
  const skip = (t: string) => {
    const folder = dirname(t);
    if (!topical.has(folder)) topical.set(folder, folderTopic(main, { cli: program().id, folder }) !== null);
    return topical.get(folder) as boolean;
  };
  const read = standingTranscripts(events, { since, ...filesOf(events), skip });
  const byKind = new Map<string, Map<string, any>>();
  for (const { path, kind, subagent, line } of read) {
    let used;
    try {
      used = program().wrote.usage(path);
    } catch (e) {
      // Gone since it was listed; any other is one log's fault, and the sweep goes on.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`cost: reading ${path} failed: ${(e as Error).message}`);
      continue;
    }
    if (!byKind.has(kind)) byKind.set(kind, new Map());
    const rows = byKind.get(kind) as Map<string, any>;
    for (const r of rowsOf(used, { file: path })) rows.set(r.id, standingRow(r, kind, subagent, line));
  }
  return { files: read.length, byKind };
}

/**
 * The hotfix rows of MAIN's transcripts the last sweep hasn't put on the hub, nor any older than
 * FROM (ms): read only, nothing is put or stamped (the lanes' report, RISA-5241).
 */
export function unsweptHotfixRows(main: string, log: string, from: number): (Row & { topic: string })[] {
  const since = Math.max(from, readStamp(sweepPaths(main, log).stamp) ?? 0);
  const rows = taggedRows(main, log, since, "hotfix").byKind.get("hotfix")?.values() ?? [];
  return [...rows].map((r) => ({ ...r, topic: "hotfix" }));
}

/**
 * Sweeps the checkout MAIN's tagged standing transcripts onto the hub as PROJECT's rows.
 * Throws HubDown or HubOld from a put, the stamp left as it was.
 */
export function sweepStanding({
  main,
  project,
  log,
  env = process.env,
  hub,
  now = Date.now,
}: {
  main: string;
  project: string;
  /** The run log its sessions are tagged in. */
  log: string;
  env?: NodeJS.ProcessEnv;
  hub?: HubFn;
  now?: () => number;
}): { status: "no-hub" | "running" | "nothing" } | { status: "put"; rows: number; files: number } {
  if (!hubConfigured(env)) return { status: "no-hub" };
  const { stamp, lock } = sweepPaths(main, log);
  const taken = now();
  if (!takeLock(lock, taken)) return { status: "running" };
  try {
    // The start on the filesystem's clock too (RISA-1850): a file's mtime comes from the
    // kernel's coarse clock, which can lag now() by a tick, so a write after now() could
    // carry an mtime below it; one after the lock was made carries the lock's or later.
    const start = Math.min(taken, Math.floor(lockTime(lock) ?? taken));
    const { files, byKind } = taggedRows(main, log, readStamp(stamp));
    if (!files) return { status: "nothing" };
    let n = 0;
    for (const [kind, rows] of [...byKind].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      putCostRows(project, kind, [...rows.values()], { env: hubEnv(env), hub });
      n += rows.size;
    }
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, `${JSON.stringify({ since: new Date(start).toISOString() })}\n`);
    return { status: "put", rows: n, files };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** A named backlog-kind session's custom title: `backlog - <name>`, `researcher - <name>` or `task - <name>`, maybe a `(…)` after. */
const NAMED_TITLE = /^(backlog|researcher|task) - ([a-z0-9-]+)( \(.*\))?$/;

/** The session a transcript's custom title names (`backlog - <name>`: `backlog-<name>`), else null. */
const namedBacklog = (path: string) => {
  const m = NAMED_TITLE.exec(program().wrote.title(path) ?? "");
  return m ? `${m[1]}-${m[2]}` : null;
};

/**
 * Tags the named backlog sessions' transcripts of the checkout MAIN in its run log LOG, once
 * per id (TAG writes one `session-claude` event of its fields: true when it wrote), and removes the sweep's stamp, both under the sweep's lock. FOUND: the named
 * transcripts; TAGGED: the events appended. A fresh run holding the lock past WAITMS
 * (capped at STALE_LOCK_MS; PAUSE between tries): { status: "running" }, nothing done.
 */
export function backfillNamed(
  main: string,
  {
    log,
    tag,
    env = process.env,
    now = Date.now,
    waitMs = BACKFILL_WAIT_MS,
    pause: wait = pause,
  }: {
    log: string;
    tag: (fields: Record<string, unknown>) => boolean;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    waitMs?: number;
    pause?: (ms: number) => void;
  },
): { status: "running" } | { status: "tagged"; tagged: number; found: number } {
  const { wrote } = program();
  const folder = join(wrote.root(env), wrote.folderName(main));
  const { stamp, lock } = sweepPaths(main, log);
  const retries = Math.floor(Math.min(waitMs, STALE_LOCK_MS) / BACKFILL_RETRY_MS);
  for (let i = 0; !takeLock(lock, now()); i++) {
    if (i >= retries) return { status: "running" };
    wait(BACKFILL_RETRY_MS);
  }
  try {
    let tagged = 0;
    let found = 0;
    for (const { path: transcript } of wrote.logs(folder, { agents: false })) {
      const name = namedBacklog(transcript);
      if (!name) continue;
      found++;
      const fields = {
        sessionKind: "backlog",
        name,
        id: wrote.run({ transcript }),
        transcript,
      };
      if (tag(fields)) tagged++;
    }
    rmSync(stamp, { force: true });
    return { status: "tagged", tagged, found };
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
