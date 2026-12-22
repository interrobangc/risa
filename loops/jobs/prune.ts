// The ended jobs past their keep (RISA-1202, RISA-2159): the tick deletes them each time, so the
// folder stays small, and a caller may list them. A job still wanted is kept however old: one a live
// job's record or an unsettled follow-up names, one its caller names, and a lost one nobody was told of.
import { statSync } from "node:fs";
import { join } from "node:path";
import { settingOf } from "../config/setting.ts";
import { folderOf } from "./reader.ts";
import type { Jobs } from "./reader.ts";
import {
  LIVE_STATES,
  STATES,
  exitPath,
  groupLive,
  jobFolder,
  jobState,
  logPath,
  readRecords,
  runnerAlive,
} from "./record.ts";
import type { JobRecord } from "./record.ts";

type Env = Record<string, string | undefined>;
/** Whether a record's runner, and its command's group, live; tests stand in for them. */
export type Probes = { alive: (r: JobRecord) => boolean; groupAlive: (r: JobRecord) => boolean };
export const PROBES: Probes = { alive: runnerAlive, groupAlive: (r) => groupLive(r.pid) };

/** The states a job has ended in. */
export const ENDED = STATES.filter((s) => !LIVE_STATES.includes(s));
const DAY_MS = 86_400_000;

/** Days an ended job is kept, by its end state (`jobs.keepDays`; RISA_JOB_KEEP_DAYS stands in for all in tests). */
export function keepDays(env: Env, cwd: string): Record<string, number> {
  const raw = env.RISA_JOB_KEEP_DAYS;
  const all = raw && Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : null;
  return Object.fromEntries(ENDED.map((s) => [s, all ?? settingOf(`jobs.keepDays.${s}`, env, cwd)]));
}

/**
 * The ended jobs of RECORDS whose end is more than their state's KEEP (days) before NOW, oldest
 * first: never a `running` or `waiting` one (its runner lives), nor a `lost` one whose command's
 * group is live (its record is `stop`'s only handle) or whose loss nobody was told, nor one whose
 * runner lives on running its unsettled follow-up (it writes the exit there). A job's end is its
 * `ended`; a lost one's is its record's last write (`written`, ms, which the caller reads from the
 * file), else its `ended` or `started`.
 */
export function pastKeep(
  records: (JobRecord & { written?: number })[],
  now: number,
  keep: Record<string, number>,
  { alive, groupAlive }: Probes,
): { id: string; state: string; endedMs: number; ageMs: number }[] {
  const old: { id: string; state: string; endedMs: number; ageMs: number }[] = [];
  for (const r of records) {
    if (!r?.id || !STATES.includes(r.state)) continue;
    const state = jobState(r, LIVE_STATES.includes(r.state) && alive(r));
    if (!ENDED.includes(state)) continue;
    if (state === "lost" && (groupAlive(r) || !r.reported)) continue;
    if (r.then && typeof r.then.exit !== "number" && alive(r)) continue;
    const endedMs =
      state === "lost" && typeof r.written === "number" ? r.written : Date.parse(r.ended ?? r.started ?? "");
    if (!Number.isFinite(endedMs) || now - endedMs <= (keep[state] ?? 0) * DAY_MS) continue;
    old.push({ id: r.id, state, endedMs, ageMs: now - endedMs });
  }
  return old.sort((a, b) => a.endedMs - b.endedMs);
}

/**
 * The text that names jobs still wanted: each live job's record (a `job wait <id>`), each
 * unsettled follow-up's command. A job in ACTING (one this tick re-arms or tells of) counts as
 * live: its record still names its jobs.
 */
function namingText(records: JobRecord[], alive: Probes["alive"], acting: Set<string>) {
  const parts: string[] = [];
  for (const r of records) {
    const state = jobState(r, LIVE_STATES.includes(r.state) && alive(r));
    if (!ENDED.includes(state) || acting.has(r.id))
      parts.push(JSON.stringify({ cmd: r.cmd, then: r.then, watch: r.watch, data: r.data }));
    else if (r.then && typeof r.then.exit !== "number" && state !== "stopped") parts.push(String(r.then.cmd));
  }
  return parts.join("\n");
}

/** An ended job past its keep, with its files: its record, the job's handle, the last. */
export type OldJob = { id: string; state: string; ageMs: number; paths: string[] };

/** `oldJobs` in folder DIR, less those in ACTING (ids this tick acts on) and the jobs they name. */
export function oldIn(
  dir: string,
  {
    env,
    cwd,
    now,
    keep,
    probes = PROBES,
    records = readRecords(dir),
    acting = new Set(),
  }: {
    env: Env;
    cwd: string;
    now: number;
    keep: string[];
    probes?: Probes;
    records?: JobRecord[];
    acting?: Set<string>;
  },
): OldJob[] {
  const written = records.map((r) => {
    try {
      return { ...r, written: statSync(join(dir, `${r.id}.json`)).mtimeMs };
    } catch {
      // fallback: gone since it was read: its own times stand
      return r;
    }
  });
  const old = pastKeep(written, now, keepDays(env, cwd), probes);
  if (!old.length) return [];
  const named = namingText(records, probes.alive, acting);
  return old
    .filter((j) => !acting.has(j.id) && !keep.includes(j.id) && !named.includes(j.id))
    .map(({ id, state, ageMs }) => ({
      id,
      state,
      ageMs,
      paths: [logPath(dir, id), exitPath(dir, id), jobFolder(dir, id), join(dir, `${id}.json`)],
    }));
}

/** The ended jobs of JOBS past their state's keep, oldest first, each with its files; KEEP: ids still wanted. */
export function oldJobs(
  jobs: Exclude<Jobs, string>,
  { keep = [], now = Date.now() }: { keep?: string[]; now?: number } = {},
): OldJob[] {
  const cwd = "main" in jobs ? jobs.main : jobs.cwd;
  return oldIn(folderOf(jobs), { env: jobs.env ?? {}, cwd, now, keep });
}
