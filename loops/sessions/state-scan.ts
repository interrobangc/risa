// The process scan (state-tender): every Claude process on this machine as one
// `session` fact, Risa's or not, with its account and, for a Risa session, its
// project, name, kind, topic and whether it is busy or idle. It reads and never
// writes; the tender (state-tender.ts) publishes what it gives.
//
//   - scanSessions({ machine, repos, … }): one session fact per process of an agent program with
//     none above it (the providers' topPids): a session, not its subprocesses; and one per live record of a
//     program whose processes no command line tells (Codex's driver), by its pid and start (RISA-6029). The
//     PRD's shape { pid, startedAt, account, project, name, kind, topic, dir, state,
//     since, risa } (every field present, null when unknown). Pure over its readers:
//       account  the name in accountsOf(machine) whose folder (`~/…` against HOME) is
//                the process's CLAUDE_CONFIG_DIR (~/.claude when unset), paths
//                compared resolved; else that folder's path. A driver's: its record's configDir so, null without one
//       record   a session record in any repo's .loops/.sessions whose pid is the
//                process's and that is live by isLive (so a reused pid isn't it);
//                the latest started on a tie; else a headless record the daemon moved
//                to the process (liveness.ts liveState's pid, RISA-3355). Gives project (the repo's), name,
//                kind, topic, dir and risa: true; none: all null, risa: false
//       state    the record's own heartbeat (pid equal to the process's) by
//                sessions/activity.ts's rule: working or waiting on the user is `busy`,
//                idle `idle`, since when that began; no heartbeat or no record:
//                its driver's own word (activity.ts toldState), else `unknown`, since null
//       asking   whether a question dialog is open in it (askingSince: since when), its own, a
//                subagent's, or one its run file tells of (chat-run.ts), which a session
//                with no heartbeat has too. null: it can't be told (that file is unreadable, or its
//                question is older than it vouches for). A reader takes a missing one (an older
//                release's) as unknown too
//       dir      the record's dir, else the process's working folder (cwds, one read for all)
//     repos: project name to main checkout (an object or a Map); the readers
//     (table, env, cwds, proc, records, heartbeats) and the clock default to the real ones.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { activityOf, toldState } from "./activity.ts";
import { isAsking, launchOf, readRun } from "./chat-run.ts";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";
import { isLive, liveState, passProbe } from "./liveness.ts";
import { isHeadless, readUnended, sessionsDirOf } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { envOf } from "./session-processes.ts";
import { accountsOf } from "../config/machine.ts";
import type { Machine, MachineAccount } from "../config/machine.ts";
import { cwdsOf, processTable } from "../shared/processes.ts";
import type { CwdsRead } from "../shared/processes.ts";
import { can, topPids, unknownProgram } from "../providers/door.ts";

/**
 * Each process's account folder (its CLAUDE_CONFIG_DIR) as an earlier scan read it, by pid: a process keeps the
 * environment it began with, so one with the same start and command line isn't read again (RISA-5652).
 */
export type SeenFolders = Map<number, { startedMs: number; args: string; folder: string | undefined }>;

/** How far one process's start may differ between two scans: ps gives its age in whole seconds. */
const SAME_START_MS = 2000;

/** The account folder of PID, a process P with ARGS: SEEN's, else ENV's, then kept there. One whose environment can't be read isn't kept. */
function folderOf(
  pid: number,
  p: { startedMs: number } | null,
  args: string,
  env: (pid: number) => Record<string, string | undefined>,
  seen: SeenFolders | undefined,
): string | undefined {
  const known = seen?.get(pid);
  if (p && known?.args === args && Math.abs(known.startedMs - p.startedMs) <= SAME_START_MS)
    return known.folder;
  const vars = env(pid);
  const folder = vars.CLAUDE_CONFIG_DIR;
  if (p && Object.keys(vars).length) seen?.set(pid, { startedMs: p.startedMs, args, folder });
  else seen?.delete(pid);
  return folder;
}

export type ScannedSession = {
  pid: number;
  startedAt: string | null;
  account: string | null;
  project: string | null;
  name: string | null;
  kind: string | null;
  topic: string | null;
  dir: string | null;
  state: "busy" | "idle" | "unknown";
  since: string | null;
  asking: boolean | null;
  askingSince: string | null;
  risa: boolean;
};

type Asking = { asking: boolean | null; askingSince: string | null };

/**
 * Whether NAME, whose record is RECORD, has a question open by its run file. One older than that file vouches for
 * (chat-run.ts) may have been dismissed with no event: unknown, as is a file that can't be read.
 */
function runAsking(sessions: string, name: string, record: SessionRecord, now: number): Asking {
  const launch = launchOf(record);
  if (!launch) return { asking: false, askingSince: null };
  try {
    const file = readRun({ sessions, name, launch });
    if (!file?.asking) return { asking: false, askingSince: null };
    return { asking: isAsking(file, now) || null, askingSince: new Date(file.asking.at).toISOString() };
  } catch (e) {
    console.error(
      `state scan: ${name}'s run file can't be read: ${e instanceof Error ? e.message : String(e)}`,
    );
    return { asking: null, askingSince: null };
  }
}

/** P with its symlinks resolved when it exists, else made absolute. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** DIR with a leading `~` taken against HOME. */
const expand = (dir: string, home: string) =>
  dir === "~" ? home : dir.startsWith("~/") ? join(home, dir.slice(2)) : dir;

/**
 * The account name whose folder is DIR's (resolved), else DIR's path. DIR is the
 * process's CLAUDE_CONFIG_DIR.
 */
export function accountOf(dir: string | undefined, accounts: MachineAccount[], home: string) {
  const folder = real(expand(dir || "~/.claude", home));
  return accounts.find((a) => real(expand(a.dir, home)) === folder)?.name ?? folder;
}

const STATES = { working: "busy", "waiting-on-user": "busy", idle: "idle" } as const;

/** One session fact per claude process with no claude ancestor, and per live driver. */
export function scanSessions({
  machine,
  repos,
  table = processTable(),
  env = envOf,
  cwds = cwdsOf,
  keep = true,
  // An ended record is no process's: its file isn't read again (RISA-5647).
  records = (dir) => readUnended(dir, { keep }),
  heartbeats = readHeartbeats,
  proc,
  seen,
  now = Date.now(),
  home = homedir(),
  own = process.env,
}: {
  machine: Machine | null;
  repos: Record<string, string> | Map<string, string>;
  table?: Map<number, { ppid: number; args: string }>;
  env?: (pid: number) => Record<string, string | undefined>;
  cwds?: CwdsRead;
  records?: (dir: string) => { name: string; record: SessionRecord }[];
  /** False: no index of the ended records is written (readUnended's). */
  keep?: boolean;
  heartbeats?: typeof readHeartbeats;
  proc?: (pid: number, now: number) => { startedMs: number } | null;
  /** Kept by a caller that scans again and again. */
  seen?: SeenFolders;
  now?: number;
  home?: string;
  /** This process's environment: where the program's command is looked up. */
  own?: NodeJS.ProcessEnv;
}): ScannedSession[] {
  const accounts = accountsOf(machine);
  const projects = [...(repos instanceof Map ? repos.entries() : Object.entries(repos ?? {}))].map(
    ([project, main]) => ({ project, sessions: sessionsDirOf(main) }),
  );
  const pids = topPids(table, own);
  const all = projects.flatMap(({ project, sessions }) =>
    records(sessions).map(({ name, record }) => ({ project, sessions, name, record })),
  );
  // The pid a headless record's session runs under now, read once a pass: the daemon
  // restarts its sessions under new pids (RISA-3355), so the record may name a gone one.
  const probe = proc
    ? (pid: number, at: number) => {
        const p = proc(pid, at);
        return p ? { state: "running" as const, proc: p } : { state: "gone" as const };
      }
    : // One ps for them all, not one each (RISA-5652).
      passProbe([...pids.map((pid) => ({ record: { pid } })), ...all], now);
  const procOf = (pid: number) => {
    const s = probe(pid, now);
    return s.state === "running" ? s.proc : null;
  };
  const moved = new Map<(typeof all)[number], number | null>();
  const movedPid = (r: (typeof all)[number]) => {
    if (!moved.has(r)) {
      const s = isHeadless(r.record) ? liveState(r.record, { now, probe }) : null;
      moved.set(r, s?.state === "live" ? s.pid : null);
    }
    return moved.get(r);
  };
  const started = (r: { record: SessionRecord }) => Date.parse(r.record.started ?? "") || 0;
  const latest = (rs: typeof all) => rs.sort((a, b) => started(b) - started(a))[0] ?? null;
  const matched = pids.map((pid) => {
    const p = procOf(pid);
    const match =
      latest(all.filter((r) => Number(r.record?.pid) === pid && isLive(r.record, p, now))) ??
      latest(all.filter((r) => Number(r.record?.pid) !== pid && movedPid(r) === pid));
    return { pid, p, match, driven: false };
  });
  const driven = all.filter(({ record: r }) => !unknownProgram(r) && !can(r, "hosted") && Number(r.pid) > 0);
  for (const pid of new Set(driven.map((r) => Number(r.record.pid)))) {
    const p = procOf(pid);
    const match = latest(driven.filter((r) => Number(r.record.pid) === pid && isLive(r.record, p, now)));
    if (match && !pids.includes(pid)) matched.push({ pid, p, match, driven: true });
  }
  const homeless = matched.filter(({ match }) => !match?.record.dir).map(({ pid }) => pid);
  const folders = homeless.length ? cwds(homeless) : new Map<number, string | null>();
  for (const pid of seen?.keys() ?? []) if (!pids.includes(pid)) seen?.delete(pid);
  return matched.map(({ pid, p, match, driven }) => {
    const beats = match
      ? heartbeats(
          heartbeatDirOf(match.sessions),
          (s, hpid) => s === match.name && Number(hpid) === pid,
          // Its folder alone: the ended sessions' thousands were read once per live one (RISA-5297).
          { sessions: (s) => s === match.name },
        )
      : [];
    const beat = beats.find((h) => !h.agent);
    const act = beat ? activityOf(beat, { now }) : null;
    const inBeat = act?.asking ?? beats.flatMap((h) => activityOf(h, { now }).asking ?? []).sort()[0];
    const byRun =
      match && !inBeat
        ? runAsking(match.sessions, match.name, match.record, now)
        : { asking: !!inBeat, askingSince: inBeat ?? null };
    // A heartbeat that shows no question settles what the run file can't tell.
    const asked = byRun.asking === null && beat ? { asking: false, askingSince: null } : byRun;
    const does = act?.state ?? (match ? toldState(match.sessions, match.name, match.record) : "unknown");
    const state: ScannedSession["state"] = STATES[does as keyof typeof STATES] ?? "unknown";
    const own = match?.record.configDir;
    return {
      pid,
      startedAt: p ? new Date(p.startedMs).toISOString() : null,
      account: !driven
        ? accountOf(folderOf(pid, p, table.get(pid)?.args ?? "", env, seen), accounts, home)
        : typeof own === "string" && own
          ? accountOf(own, accounts, home)
          : null,
      project: match?.project ?? null,
      name: match?.name ?? null,
      kind: match?.record.kind ?? null,
      topic: match?.record.topic ?? null,
      dir: match?.record.dir ?? folders.get(pid) ?? null,
      state,
      since: state === "unknown" ? null : (act?.since ?? null),
      ...asked,
      risa: !!match,
    };
  });
}
