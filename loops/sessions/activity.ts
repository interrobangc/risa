// Session activity (`risa activity`): what each live recorded session is doing now,
// for the console's agent list and chat page, cheap enough to poll every few seconds.
// It reads, and writes nothing but the records' index of ended ones: the session records (sessions.ts), each session's own
// heartbeat record (heartbeat.ts, `.heartbeat/<name>/session.json`, written by the
// context hook) and the session's own `risa job` records (jobs/door.ts).
//
//   - activityOf(record, { now }): one heartbeat record's { state, since, commands,
//     subagents, asking }. Pure. State, in order: `waiting-on-user` (an AskUserQuestion call
//     in flight, or `waitingAt`; since the earlier), `working` (a call in flight, or
//     `busyAt` later than `stoppedAt`; since `busyAt`), else `idle` (since
//     `stoppedAt`, or the record's `firstAt`); no record: `unknown`, since null.
//     `commands`: the in-flight Bash calls, oldest first ({ text, startedAt,
//     background: false }), then the background ones (`background`; true), oldest
//     first. `subagents`: the record's live subagents, oldest first ({ label, type,
//     model, startedAt, background }).
//   - activityRows(sessions, { heartbeatDir, jobs, now, … }): one row per live
//     session (recordLive), in name order: name, pid, label (sessionLabel, or null),
//     role (roleOfSession), interactive (captain.ts userFacing: true or false), state, since, userAt (the heartbeat's promptAt), commands, subagents, jobs
//     (its owner's waiting or running jobs: { id, name, state, startedAt }), context
//     ({ size, limit, hard, over, note } as context-size.ts liveSizes reads it: limit and
//     hard its kind's under the project's config; size, over and note null with no
//     size record of its pid's), transcript (its own heartbeat record's transcript file,
//     or null), and from the session's record its cli, sessionId, model and configDir (each
//     null when absent); liveModel, the full id it runs on now (live-model.ts), or null. A heartbeat record under another pid is an earlier session's: none. With
//     none, state is the session's driver's own word where its program has one (toldState), since null.
//
// CLI (RISA_SESSIONS_DIR: the records' folder, as sessions.ts; RISA_JOBS_DIR as
// jobs/door.ts):
//   node activity.ts [--json] [--session <name>]
//     --json: the rows as a JSON array (--session: that session's row alone, [] when
//     it isn't live); without it, one line a session: `<name> <state> <since>`
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";
import { isMain } from "../shared/is-main.mjs";
import { codexSize, contextDirOf, recordLimits, sizeNote, sizeRecord } from "./context-size.ts";
import { jobState, readRecords as readJobs } from "../jobs/door.ts";
import type { Jobs } from "../jobs/door.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { CAPTAIN_SESSION, listingAhead, listingOf, machineFlavor, userFacing } from "./captain.ts";
import type { Listing } from "./captain.ts";
import { roleOfSession } from "../roles/door.ts";
import { sessionLabel } from "./session-names.ts";
import { defaultDir, launchFolder } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { adapterFor, can, unknownProgram } from "../providers/door.ts";
import { liveModel } from "./live-model.ts";
import { passProbe, recordLive } from "./liveness.ts";

const USAGE = "usage: risa activity [--json] [--session <name>]";

/** The job states a row lists. */
const OPEN_JOBS = ["waiting", "running"];

/** V when a non-empty string, else null. */
const textOr = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

const ms = (t: unknown) => (typeof t === "string" ? Date.parse(t) : NaN);

/** The earliest of TIMES (ISO strings; nulls skipped), or null. */
const earliest = (times: (string | null | undefined)[]) =>
  times.filter((t) => typeof t === "string" && !Number.isNaN(ms(t))).sort((a, b) => ms(a) - ms(b))[0] ?? null;

/** A record map's object entries, oldest (`at`) first. */
const entries = (map: unknown): any[] =>
  Object.values(map && typeof map === "object" ? map : {})
    .filter((e) => e && typeof e === "object")
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));

/** A command as it is shown: one line, and no more than its start (a wait is recorded whole). */
const oneLine = (command: string) => command.replace(/\s+/g, " ").slice(0, 200);

/**
 * One heartbeat record's activity. Pure.
 * @param record the session's own heartbeat record, or null
 * @param _opts the reader's clock (no rule reads it yet)
 */
export function activityOf(
  record: any,
  _opts: { now?: number } = {},
): {
  state: "working" | "idle" | "waiting-on-user" | "unknown";
  since: string | null;
  /** Since when a question dialog is open in it; null: none, a permission prompt among them. */
  asking: string | null;
  commands: { text: string; startedAt: string; background: boolean }[];
  subagents: {
    label: string | null;
    type: string | null;
    model: string | null;
    startedAt: string;
    background: boolean;
  }[];
} {
  if (!record || typeof record !== "object")
    return { state: "unknown", since: null, asking: null, commands: [], subagents: [] };
  const running = Object.values(
    record.running && typeof record.running === "object" ? record.running : {},
  ).filter((c: any) => c && typeof c === "object") as any[];
  const commands = running
    .filter((c) => c.tool === "Bash" && typeof c.command === "string")
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .map((c) => ({ text: oneLine(c.command), startedAt: c.at, background: false }));
  for (const c of entries(record.background).filter((c) => typeof c.command === "string"))
    commands.push({ text: oneLine(c.command), startedAt: c.at, background: true });
  const subagents = entries(record.subagents).map((s) => ({
    label: s.label ?? null,
    type: s.type ?? null,
    model: s.model ?? null,
    startedAt: s.at,
    background: s.background === true,
  }));
  const asked = running.filter((c) => c.tool === "AskUserQuestion").map((c) => c.at);
  const out = (state: any, since: string | null) => ({
    state,
    since,
    asking: earliest(asked),
    commands,
    subagents,
  });
  if (asked.length || record.waitingAt) return out("waiting-on-user", earliest([...asked, record.waitingAt]));
  const busy = ms(record.busyAt);
  const stopped = ms(record.stoppedAt);
  if (running.length || (!Number.isNaN(busy) && (record.stoppedAt == null || busy > stopped)))
    return out("working", record.busyAt ?? earliest(running.map((c) => c.at)) ?? record.lastStart ?? null);
  return out("idle", record.stoppedAt ?? record.firstAt ?? null);
}

/** What a driver's own word of its session is in activityOf's; any other word is unknown. */
const DRIVEN: Record<string, "working" | "idle"> = { starting: "working", running: "working", idle: "idle" };

/**
 * What NAME of SESSIONS does by its program's own word, for one with no heartbeat (RISA-6029): only of a program
 * with no service, whose driver keeps it in a file; asking a service of each session would cost too much here.
 */
export function toldState(
  sessions: string,
  name: string,
  record: SessionRecord,
): "working" | "idle" | "unknown" {
  if (unknownProgram(record) || can(record, "hosted")) return "unknown";
  try {
    const now = adapterFor(record).state({ ...record, name, files: launchFolder(sessions) });
    return (now.state === "live" && DRIVEN[now.status ?? ""]) || "unknown";
  } catch (e) {
    console.error(`activity: what ${name} does can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return "unknown";
  }
}

/**
 * A live session's context use: its size record (one of its own pid's, else none), or its driver's live size where
 * it has one, and its kind's limits (none for a builder's). No size: size, over and note null, never a guess.
 */
function contextOf(
  dir: string,
  name: string,
  record: any,
  {
    config,
    now,
    sessions,
  }: { config: Record<string, any> | null | undefined; now: number; sessions: string },
): {
  size: number | null;
  limit: number | null;
  hard: number | null;
  over: boolean | null;
  note: string | null;
} {
  const { soft: limit, hard } = recordLimits(record, config === undefined ? {} : { config });
  const pid = record.pid ?? 0;
  const live = can(record, "companion") ? codexSize(sessions, name, pid) : null;
  const size = live === null ? sizeRecord(dir, name, pid) : { ...sizeRecord(dir, name, pid), size: live };
  if (typeof size?.size !== "number") return { size: null, limit, hard, over: null, note: null };
  return {
    size: size.size,
    limit,
    hard,
    over: limit !== null && size.size > limit,
    note: sizeNote(size, { limit, hard, now }),
  };
}

/** The flavor to read the worn names under: the main backlog's own name needs no other's. */
const wornIn = (flavor: string, session: string | null) => (session === CAPTAIN_SESSION ? "none" : flavor);

/**
 * One row per live session in SESSIONS (the records' folder), in name order.
 * @param opts session: that one session alone; config: the project's, for the context limits
 *   (unset: limitsFor reads the cwd's); listing: SESSIONS' (listingOf), read already; keep: false writes no index of ended records; proc, jobAlive: the process and job-runner checks (tests fake them)
 */
export function activityRows(
  sessions: string,
  {
    heartbeatDir = heartbeatDirOf(sessions),
    contextDir = contextDirOf(sessions),
    config = undefined,
    jobs: from = null,
    now = Date.now(),
    flavor = machineFlavor(),
    session = null,
    listing,
    keep = true,
    proc,
    jobAlive,
  }: {
    heartbeatDir?: string;
    contextDir?: string;
    config?: Record<string, any> | null;
    jobs?: Jobs | null;
    now?: number;
    flavor?: string;
    session?: string | null;
    listing?: Listing;
    keep?: boolean;
    proc?: (pid: number) => { startedMs: number } | null;
    jobAlive?: (job: any) => boolean;
  } = {},
) {
  const { records, worn } = listing ?? listingOf(sessions, wornIn(flavor, session), keep);
  const asked = records.filter(({ name }) => session === null || name === session);
  // One ps for them all, not one each.
  const probe = proc
    ? (pid: number) => {
        const p = proc(pid);
        return p ? { state: "running" as const, proc: p } : { state: "gone" as const };
      }
    : (worn?.probe() ?? passProbe(asked, now));
  const live = asked.filter(({ record }) => recordLive(record, { now, probe }));
  if (!live.length) return [];
  const pids = new Map(
    live.map(({ name, record }: { name: string; record: any }) => [name, Number(record.pid)]),
  );
  const beats = new Map<string, any>();
  for (const r of readHeartbeats(heartbeatDir, (s, pid) => pids.get(s) === Number(pid), {
    sessions: (s) => pids.has(s),
  }))
    if (!r.agent) beats.set(r.session, r);
  const jobs: any[] = [];
  if (from)
    for (const j of readJobs(from)) {
      if (!j.owner || !pids.has(j.owner) || !OPEN_JOBS.includes(j.state)) continue;
      const state = jobState(j, jobAlive?.(j));
      if (OPEN_JOBS.includes(state))
        jobs.push({ owner: j.owner, id: j.id, name: j.label ?? null, state, startedAt: j.started ?? null });
    }
  return live.map(({ name, record }: { name: string; record: any }) => {
    const beat = beats.get(name) ?? null;
    const { state: beaten, since, commands, subagents } = activityOf(beat, { now });
    const state = beat ? beaten : toldState(sessions, name, record);
    const transcript = typeof beat?.transcript === "string" ? beat.transcript : null;
    return {
      name,
      pid: record.pid,
      label: sessionLabel({ ...record, name }, flavor, worn) || null,
      role: roleOfSession(record.kind ?? "", record.role),
      interactive: userFacing({ ...record, name }),
      state,
      since,
      userAt: typeof beat?.promptAt === "string" ? beat.promptAt : null,
      commands,
      subagents,
      jobs: jobs.filter((j) => j.owner === name).map(({ owner: _owner, ...j }) => j),
      context: contextOf(contextDir, name, record, { config, now, sessions }),
      transcript,
      cli: textOr(record.cli),
      sessionId: textOr(record.sessionId),
      model: textOr(record.model),
      liveModel: liveModel(sessions, name, record, transcript),
      configDir: textOr(record.configDir),
    };
  });
}

/** The CLI; returns the exit code. */
export async function cli(args: string[], env = process.env, cwd = process.cwd()) {
  let json = false;
  let session: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") json = true;
    else if (args[i] === "--session" && args[i + 1]) session = args[++i];
    else {
      console.error(USAGE);
      return 2;
    }
  }
  // No git checkout and no RISA_JOBS_DIR: no jobs.
  const jobs = env.RISA_JOBS_DIR || mainCheckout(cwd) ? { env, cwd } : null;
  const [sessions, flavor] = [defaultDir(), machineFlavor()];
  const listing = await listingAhead(sessions, wornIn(flavor, session), session);
  const rows = activityRows(sessions, { jobs, session, flavor, listing });
  if (json) console.log(JSON.stringify(rows));
  else for (const r of rows) console.log(`${r.name} ${r.state} ${r.since ?? "-"}`);
  return 0;
}

// No top-level await: sessions' door loads this with require().
if (isMain(import.meta.url))
  void cli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
