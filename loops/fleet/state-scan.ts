// The process scan (state-tender): every Claude process on this machine as one
// `session` fact, Risa's or not, with its account and, for a Risa session, its
// project, name, kind, topic and whether it is busy or idle. It reads and never
// writes; the tender (state-tender.ts) publishes what it gives.
//
//   - envOf(pid): the process's environment as an object, from /proc/<pid>/environ
//     when there is one, else from `ps eww -o command= -p <pid>` (envFromPs); {} when
//     the process can't be read. Only CLAUDE_CONFIG_DIR, RISA_SESSION_NAME and
//     RISA_SESSION_PID need to come out right.
//   - envFromPs(line): the NAME=value words of a `ps eww` line. Each value runs to the
//     next ` NAME=` or the line's end (so a value may hold spaces), and a later word
//     wins over an earlier one: the environment follows the command's arguments.
//   - claudeProcesses(table, name): the pids of processTable()'s rows that run claude
//     (sessions.ts runs) with no claude ancestor: a session, not its subprocesses.
//   - scanSessions({ machine, repos, … }): one session fact per such process, the
//     PRD's shape { pid, startedAt, account, project, name, kind, topic, dir, state,
//     since, risa } (every field present, null when unknown). Pure over its readers:
//       account  the name in accountsOf(machine) whose folder (`~/…` against HOME) is
//                the process's CLAUDE_CONFIG_DIR (~/.claude when unset), paths
//                compared resolved; else that folder's path
//       record   a session record in any repo's .loops/.sessions whose pid is the
//                process's and that is live by isLive (so a reused pid isn't it);
//                the latest started on a tie; else a headless record the daemon moved
//                to the process (sessions.ts liveState's pid, RISA-3355). Gives project (the repo's), name,
//                kind, topic, dir and risa: true; none: all null, risa: false
//       state    the record's own heartbeat (pid equal to the process's) by
//                sessions/activity.ts's rule: working or waiting on the user is `busy`,
//                idle `idle`, since when that began; no heartbeat or no record:
//                `unknown`, since null
//       dir      the record's dir, else the process's working folder (cwd)
//     repos: project name to main checkout (an object or a Map); the readers
//     (table, env, cwd, proc, records, heartbeats) and the clock default to the real ones.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { activityOf } from "../sessions/activity.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { accountsOf } from "../config/machine.ts";
import type { Machine, MachineAccount } from "../config/machine.ts";
import { cwdOf, processOf, processTable } from "../shared/processes.ts";
import {
  ancestorClaude,
  claudeName,
  isHeadless,
  isLive,
  liveState,
  readRecords,
  runs,
} from "../sessions/sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";

export type SessionFact = {
  pid: number;
  startedAt: string | null;
  account: string;
  project: string | null;
  name: string | null;
  kind: string | null;
  topic: string | null;
  dir: string | null;
  state: "busy" | "idle" | "unknown";
  since: string | null;
  risa: boolean;
};

const ENV_WORD = /(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g;

/** The NAME=value words of a `ps eww` line, as an object. Pure. */
export function envFromPs(line: string): Record<string, string> {
  const text = (line ?? "").replace(/\n+$/, "");
  const marks: { name: string; from: number; to: number }[] = [];
  for (const m of text.matchAll(ENV_WORD)) {
    const at = m.index as number;
    marks.push({ name: m[1], from: at + m[0].length, to: at });
  }
  const env: Record<string, string> = {};
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].to : text.length;
    env[m.name] = text.slice(m.from, end).replace(/\s+$/, "");
  });
  return env;
}

/** The environment of /proc/<pid>/environ's NUL-separated text. Pure. */
const envFromProc = (text: string) =>
  Object.fromEntries(
    text
      .split("\0")
      .filter((w) => w.includes("="))
      .map((w) => [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)]),
  );

/** PID's environment, or {} when it can't be read. */
export function envOf(pid: number): Record<string, string> {
  try {
    return envFromProc(readFileSync(`/proc/${pid}/environ`, "utf8"));
  } catch {
    // Not Linux, or not readable: ps.
  }
  try {
    const out = execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return envFromPs(out);
  } catch {
    return {};
  }
}

/**
 * The pids of the claude processes in TABLE with no claude ancestor, in pid order.
 * NAME is the claude command's name.
 */
export function claudeProcesses(
  table: Map<number, { ppid: number; args: string }>,
  name: string = claudeName(),
) {
  return [...table.keys()]
    .filter((pid) => runs(table.get(pid)?.args ?? "", name) && ancestorClaude(pid, table, name) === null)
    .sort((a, b) => a - b);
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

/** One session fact per claude process with no claude ancestor. */
export function scanSessions({
  machine,
  repos,
  table = processTable(),
  env = envOf,
  cwd = cwdOf,
  records = readRecords,
  heartbeats = readHeartbeats,
  proc = processOf,
  now = Date.now(),
  home = homedir(),
  claude = claudeName(),
}: {
  machine: Machine | null;
  repos: Record<string, string> | Map<string, string>;
  table?: Map<number, { ppid: number; args: string }>;
  env?: (pid: number) => Record<string, string | undefined>;
  cwd?: (pid: number) => string | null;
  records?: (dir: string) => { name: string; record: SessionRecord }[];
  heartbeats?: (dir: string, live: (session: string, pid: number) => boolean) => any[];
  proc?: (pid: number, now: number) => { startedMs: number } | null;
  now?: number;
  home?: string;
  claude?: string;
}): SessionFact[] {
  const accounts = accountsOf(machine);
  const projects = [...(repos instanceof Map ? repos.entries() : Object.entries(repos ?? {}))].map(
    ([project, main]) => ({ project, sessions: join(main, ".loops", ".sessions") }),
  );
  const pids = claudeProcesses(table, claude);
  const all = pids.length
    ? projects.flatMap(({ project, sessions }) =>
        records(sessions).map(({ name, record }) => ({ project, sessions, name, record })),
      )
    : [];
  // The pid a headless record's session runs under now, read once a pass: the daemon
  // restarts its sessions under new pids (RISA-3355), so the record may name a gone one.
  const probe = (pid: number, at: number) => {
    const p = proc(pid, at);
    return p ? { state: "running" as const, proc: p } : { state: "gone" as const };
  };
  const moved = new Map<(typeof all)[number], number | null>();
  const movedPid = (r: (typeof all)[number]) => {
    if (!moved.has(r)) {
      const s = isHeadless(r.record) ? liveState(r.record, { now, probe }) : null;
      moved.set(r, s?.state === "live" ? s.pid : null);
    }
    return moved.get(r);
  };
  return pids.map((pid) => {
    const p = proc(pid, now);
    const started = (r: { record: SessionRecord }) => Date.parse(r.record.started ?? "") || 0;
    const latest = (rs: typeof all) => rs.sort((a, b) => started(b) - started(a))[0] ?? null;
    const match =
      latest(all.filter((r) => Number(r.record?.pid) === pid && isLive(r.record, p, now))) ??
      latest(all.filter((r) => Number(r.record?.pid) !== pid && movedPid(r) === pid));
    const beat = match
      ? (heartbeats(
          heartbeatDirOf(match.sessions),
          (s, hpid) => s === match.name && Number(hpid) === pid,
        ).find((h) => !h.agent) ?? null)
      : null;
    const act = beat ? activityOf(beat, { now }) : null;
    const state = act ? (STATES[act.state as keyof typeof STATES] ?? "unknown") : "unknown";
    return {
      pid,
      startedAt: p ? new Date(p.startedMs).toISOString() : null,
      account: accountOf(env(pid).CLAUDE_CONFIG_DIR, accounts, home),
      project: match?.project ?? null,
      name: match?.name ?? null,
      kind: match?.record.kind ?? null,
      topic: match?.record.topic ?? null,
      dir: match?.record.dir ?? cwd(pid) ?? null,
      state,
      since: state === "unknown" ? null : (act?.since ?? null),
      risa: !!match,
    };
  });
}
