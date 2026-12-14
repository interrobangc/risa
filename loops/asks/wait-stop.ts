// `risa messages --stop [--orphans]` (RISA-2745; RISA-2838, RISA-3318): stops stray
// `messages --wait` processes by their own command line, never by a pgrep match, which also
// takes every claude session whose role prompt holds the words. message.ts runs this module
// in a process of its own, as it runs mailbox-move.ts.
//
// Without --orphans it stops the caller session's own waits: those whose environment's
// RISA_SESSION_NAME is the caller's, whose project is the caller's (projectOf: its
// RISA_SESSIONS_DIR, else its RISA_MAIN's records folder; a wait with neither is never taken,
// as two projects' headless sessions share names and carry no RISA_SESSION_PID), and whose
// RISA_SESSION_PID, when both are set, is the caller's. With --orphans it stops the waits no session holds: those whose parent, or whose
// parent shell's parent, is pid 1, or whose RISA_SESSION_PID names a dead pid (the waits from
// releases before v0.18, which never ended with their session). Each is sent SIGTERM (the
// wait's endOnSignal exits 143); one whose environment can't be read is skipped and named.
//
//   node wait-stop.ts [--orphans]
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";

export type PsRow = { pid: number; ppid: number; command: string; env?: Record<string, string> };
export type StopFacts = {
  self: number[];
  session: string | null;
  sessionPid: number | null;
  project: string | null;
  alive: (pid: number) => boolean;
  parentOf: (pid: number) => number | null;
  orphans?: boolean;
};

/** A wait's command line, from its start: never a substring of a longer line (a claude prompt, a shell). */
const WAIT = /^\S*node\s+\S*\/loops\/(?:asks\/)?message\.(?:mjs|ts)\s+messages\s(?:.*\s)?--wait\b/;

/** The rows of ROWS that are `messages --wait` processes. */
export const waitProcesses = (rows: PsRow[]): PsRow[] => rows.filter((r) => WAIT.test(r.command.trimStart()));

const pidOf = (v: string | undefined): number | null => {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 ? n : null;
};

/** A process's project (ENV's sessions folder: RISA_SESSIONS_DIR, else RISA_MAIN's), null with neither. */
export const projectOf = (env: Record<string, string | undefined>): string | null =>
  env.RISA_SESSIONS_DIR
    ? resolve(env.RISA_SESSIONS_DIR)
    : env.RISA_MAIN
      ? resolve(join(env.RISA_MAIN, ".loops", ".sessions"))
      : null;

/** The waits of WAITS (each with its env) to stop, by FACTS (see the header). */
export function toStop(waits: PsRow[], facts: StopFacts): PsRow[] {
  const { self, session, sessionPid, project, alive, parentOf, orphans } = facts;
  return waits.filter((w) => {
    if (self.includes(w.pid)) return false;
    const env = w.env ?? {};
    const pid = pidOf(env.RISA_SESSION_PID);
    if (orphans) return w.ppid === 1 || parentOf(w.ppid) === 1 || (pid !== null && !alive(pid));
    if (!session || env.RISA_SESSION_NAME !== session) return false;
    if (!project || projectOf(env) !== project) return false;
    return pid === null || sessionPid === null || pid === sessionPid;
  });
}

/** The release a wait runs from (`…/releases/<v>/loops/…`), else "a checkout". */
export const releaseOf = (command: string): string =>
  /\/releases\/([^/\s]+)\/loops\//.exec(command)?.[1] ?? "a checkout";

/** `ps -axo pid=,ppid=,command=` output read as rows. */
export function parsePs(out: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? "" });
  }
  return rows;
}

/** The KEY=value pairs of `ps eww` output after COMMAND, or null when it shows none (not readable). */
export function envFromPs(out: string, command: string): Record<string, string> | null {
  const line = out.trim();
  const tail = line.startsWith(command.trim()) ? line.slice(command.trim().length) : line;
  const env: Record<string, string> = {};
  for (const m of tail.matchAll(/(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=(\S*)/g)) env[m[1] ?? ""] = m[2] ?? "";
  return Object.keys(env).length ? env : null;
}

/** A process's environment, null when it can't be read. */
function readEnv(pid: number, command: string): Record<string, string> | null {
  try {
    if (process.platform === "linux") {
      const env: Record<string, string> = {};
      for (const kv of readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
        const at = kv.indexOf("=");
        if (at > 0) env[kv.slice(0, at)] = kv.slice(at + 1);
      }
      return env;
    }
    const out = execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return envFromPs(out, command);
  } catch {
    // fallback: unreadable (gone, or another user's); the caller skips it and names it
    return null;
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // fallback: EPERM means it runs, as another user
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export type StopDeps = {
  ps: () => string;
  env: (pid: number, command: string) => Record<string, string> | null;
  kill: (pid: number, signal: NodeJS.Signals) => void;
  alive: (pid: number) => boolean;
  out: (line: string) => void;
  err: (line: string) => void;
};

/** Runs the stop for OPTS over DEPS; its exit code (0 with nothing to stop). */
export function runStop(
  opts: {
    orphans: boolean;
    session: string | null;
    sessionPid: number | null;
    project: string | null;
    self: number[];
  },
  deps: StopDeps,
): number {
  if (!opts.orphans && !opts.session) {
    deps.err(
      "messages: --stop stops your session's waits, and this shell has no RISA_SESSION_NAME (--orphans: the ones no session holds)",
    );
    return 1;
  }
  if (!opts.orphans && !opts.project) {
    deps.err(
      "messages: --stop stops your session's waits, and this shell names no project (RISA_SESSIONS_DIR or RISA_MAIN)",
    );
    return 1;
  }
  const rows = parsePs(deps.ps());
  const parents = new Map(rows.map((r) => [r.pid, r.ppid]));
  const waits: PsRow[] = [];
  for (const w of waitProcesses(rows)) {
    if (opts.self.includes(w.pid)) continue;
    const env = deps.env(w.pid, w.command);
    if (env) waits.push({ ...w, env });
    else deps.err(`messages: skipped ${w.pid}: its environment can't be read`);
  }
  const chosen = toStop(waits, { ...opts, alive: deps.alive, parentOf: (pid) => parents.get(pid) ?? null });
  let stopped = 0;
  let code = 0;
  for (const w of chosen) {
    try {
      deps.kill(w.pid, "SIGTERM");
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code;
      // fallback: ESRCH means it ended on its own meanwhile
      if (why !== "ESRCH") {
        deps.err(`messages: ${w.pid} not stopped: ${why ?? String(e)}`);
        code = 1;
      }
      continue;
    }
    stopped++;
    deps.out(`stopped ${w.pid} (${w.env?.RISA_SESSION_NAME || "no session"}, ${releaseOf(w.command)})`);
  }
  deps.out(`messages: stopped ${stopped} ${stopped === 1 ? "wait" : "waits"}`);
  return code;
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.some((a: string) => a !== "--orphans")) {
    console.error("usage: wait-stop.ts [--orphans]");
    process.exit(2);
  }
  const env = process.env;
  process.exitCode = runStop(
    {
      orphans: argv.includes("--orphans"),
      session: env.RISA_SESSION_NAME || null,
      sessionPid: pidOf(env.RISA_SESSION_PID),
      project: projectOf(env),
      self: [process.pid, process.ppid],
    },
    {
      ps: () =>
        execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        }),
      env: readEnv,
      kill: (pid, signal) => process.kill(pid, signal),
      alive: isAlive,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    },
  );
}
