// `risa messages --stop [--orphans]` (RISA-2745; RISA-2838, RISA-3318, RISA-4069): stops stray
// `messages --wait` processes by their own command line, never by a pgrep match, which also
// takes every claude session whose role prompt holds the words. message.ts runs this module
// in a process of its own, as it runs mailbox-move.ts. A session's one wait (sessions/wait-any.ts)
// is such a wait too: it ends its children, the `messages --wait` among them.
//
// Without --orphans it stops the caller session's own waits. A wait is the caller's when its
// environment's CLAUDE_PID (Claude Code's own process, set in every shell it runs, a hotfix's
// too) is the caller's, wherever both carry one: a slice's shells carry their orchestrator's
// RISA_SESSION_NAME and never take its waits. With RISA_SESSION_NAME set, a wait must also carry
// that name and the caller's project (projectOf: its RISA_SESSIONS_DIR, else its RISA_MAIN's
// records folder; a wait with neither is never taken, as two projects' headless sessions share
// names and carry no RISA_SESSION_PID), and its RISA_SESSION_PID, when both are set, is the
// caller's. Without one, CLAUDE_PID alone decides (and CLAUDE_CODE_SESSION_ID, when both carry
// one); a shell with neither is refused. It names each wait it stops, or says it found none.
//
// With --orphans it stops only the waits whose owning session is gone (ownerOf): a wait's
// CLAUDE_PID, else its RISA_SESSION_PID, decides by whether that pid runs; with neither, its
// session's record (RISA_SESSION_NAME in its project) by whether it has ended; with none of
// those, its parent being pid 1 (the shell that started it is gone). Anything else can't be
// told: that wait is named with why and left running. A live session's wait is never taken,
// whatever its process tree looks like (a headless session's claude may sit right under pid 1:
// RISA-4069 stopped one on that). Each is sent SIGTERM (the wait's endOnSignal exits 143);
// one whose environment can't be read is skipped and named.
//
// --orphans takes `asks --watch` processes too (RISA-4347: a rotated or ended backlog session left
// its watch running), by the same owner test; the own-waits stop leaves them, a session's watch
// being its listener. --owner <pid> stops the waits and asks watches whose session process
// (CLAUDE_PID or RISA_SESSION_PID) is exactly PID: bye's close stops its own session's that way,
// and rotate-into.sh the old session's once it has ended (rotate-facts.ts after-end). Exact pids
// only, never a pattern kill.
//
//   node wait-stop.ts [--orphans | --owner <pid>]
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { readRecord } from "../sessions/sessions.ts";

export type PsRow = { pid: number; ppid: number; command: string; env?: Record<string, string> };
export type StopFacts = {
  self: number[];
  session: string | null;
  sessionPid: number | null;
  project: string | null;
  /** The caller's Claude Code process (its CLAUDE_PID), and its CLAUDE_CODE_SESSION_ID. */
  claudePid?: number | null;
  claudeSession?: string | null;
  alive: (pid: number) => boolean;
  /** NAME's record in the records folder PROJECT: its `ended`, or null when there is none. */
  record?: (project: string, name: string) => { ended?: string } | null;
  orphans?: boolean;
  /** The session process whose waits and watches to stop (--owner). */
  owner?: number | null;
};

/** A wait's command line, from its start: never a substring of a longer line (a claude prompt, a shell). */
const WAIT =
  /^\S*node\s+\S*\/loops\/(?:(?:asks\/)?message\.(?:mjs|ts)\s+messages\s(?:.*\s)?--wait\b|sessions\/wait-any\.ts\s)/;

/** An `asks --watch` process's command line, from its start (asks/ask.ts; an older release's ask.mjs). */
const WATCH = /^\S*node\s+\S*\/loops\/(?:asks\/)?ask\.(?:mjs|ts)\s+asks\s(?:.*\s)?--watch\b/;

/** Whether COMMAND is an `asks --watch` process. */
export const isAsksWatch = (command: string): boolean => WATCH.test(command.trimStart());

/** The rows of ROWS that are `messages --wait` processes, and with WATCHES `asks --watch` ones too. */
export const waitProcesses = (rows: PsRow[], { watches = false }: { watches?: boolean } = {}): PsRow[] =>
  rows.filter((r) => WAIT.test(r.command.trimStart()) || (watches && isAsksWatch(r.command)));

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

/** Whether wait W is the caller's own, by FACTS (see the header). */
function isOwn(w: PsRow, facts: StopFacts): boolean {
  const env = w.env ?? {};
  const claude = pidOf(env.CLAUDE_PID);
  const { session, sessionPid, project, claudePid = null, claudeSession = null } = facts;
  if (claude !== null && claudePid !== null && claude !== claudePid) return false;
  if (session) {
    if (env.RISA_SESSION_NAME !== session) return false;
    if (!project || projectOf(env) !== project) return false;
    const pid = pidOf(env.RISA_SESSION_PID);
    return pid === null || sessionPid === null || pid === sessionPid;
  }
  if (claudePid === null || claude !== claudePid) return false;
  const id = env.CLAUDE_CODE_SESSION_ID;
  return !id || !claudeSession || id === claudeSession;
}

/** Whether wait W's owning session is gone (true), live (false) or can't be told (null), and why. */
export function ownerOf(w: PsRow, facts: StopFacts): { gone: boolean | null; why: string } {
  const env = w.env ?? {};
  for (const key of ["CLAUDE_PID", "RISA_SESSION_PID"] as const) {
    const pid = pidOf(env[key]);
    if (pid !== null)
      return facts.alive(pid)
        ? { gone: false, why: `its session's process ${pid} runs` }
        : { gone: true, why: `its session's process ${pid} is gone` };
  }
  const name = env.RISA_SESSION_NAME;
  const project = projectOf(env);
  const record = name && project && facts.record ? facts.record(project, name) : null;
  if (record) {
    return record.ended
      ? { gone: true, why: `${name}'s record has ended` }
      : { gone: false, why: `${name}'s record is live` };
  }
  if (w.ppid === 1) return { gone: true, why: "its parent is gone" };
  return {
    gone: null,
    why: `it names no session process${name ? ` and ${name} has no record` : " or session"}, and its parent ${w.ppid} runs`,
  };
}

/** Whether wait W's session process (its CLAUDE_PID or RISA_SESSION_PID) is exactly OWNER. */
const ownedBy = (w: PsRow, owner: number): boolean =>
  pidOf(w.env?.CLAUDE_PID) === owner || pidOf(w.env?.RISA_SESSION_PID) === owner;

/** The waits of WAITS (each with its env) to stop, by FACTS (see the header). */
export function toStop(waits: PsRow[], facts: StopFacts): PsRow[] {
  return waits.filter(
    (w) =>
      !facts.self.includes(w.pid) &&
      (facts.owner
        ? ownedBy(w, facts.owner)
        : facts.orphans
          ? ownerOf(w, facts).gone === true
          : isOwn(w, facts)),
  );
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
export function readEnv(pid: number, command: string): Record<string, string> | null {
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
  record?: (project: string, name: string) => { ended?: string } | null;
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
    claudePid?: number | null;
    claudeSession?: string | null;
    owner?: number | null;
    self: number[];
  },
  deps: StopDeps,
): number {
  if (!opts.orphans && !opts.owner && !opts.session && !opts.claudePid) {
    deps.err(
      "messages: --stop stops your session's waits, and this shell has neither RISA_SESSION_NAME nor CLAUDE_PID to know them by (--orphans: the ones whose session is gone)",
    );
    return 1;
  }
  if (!opts.orphans && !opts.owner && opts.session && !opts.project) {
    deps.err(
      "messages: --stop stops your session's waits, and this shell names no project (RISA_SESSIONS_DIR or RISA_MAIN)",
    );
    return 1;
  }
  const waits: PsRow[] = [];
  for (const w of waitProcesses(parsePs(deps.ps()), { watches: Boolean(opts.orphans || opts.owner) })) {
    if (opts.self.includes(w.pid)) continue;
    const env = deps.env(w.pid, w.command);
    if (env) waits.push({ ...w, env });
    else deps.err(`messages: skipped ${w.pid}: its environment can't be read`);
  }
  const facts: StopFacts = { ...opts, alive: deps.alive, record: deps.record };
  if (opts.orphans && !opts.owner)
    for (const w of waits) {
      const owner = ownerOf(w, facts);
      if (owner.gone === null)
        deps.err(`messages: left ${w.pid}: can't tell whether its session is gone: ${owner.why}`);
    }
  const chosen = toStop(waits, facts);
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
    const reason = opts.orphans && !opts.owner ? `, ${ownerOf(w, facts).why}` : "";
    const kind = isAsksWatch(w.command) ? "asks watch, " : "";
    deps.out(
      `stopped ${w.pid} (${kind}${w.env?.RISA_SESSION_NAME || "no session"}, ${releaseOf(w.command)}${reason})`,
    );
  }
  if (stopped) deps.out(`messages: stopped ${stopped} ${stopped === 1 ? "wait" : "waits"}`);
  else
    deps.out(
      opts.owner
        ? `messages: stopped no wait: none is session process ${opts.owner}'s`
        : opts.orphans
          ? "messages: stopped no wait: none's session is gone"
          : `messages: stopped no wait: none is this session's (${opts.session ? `RISA_SESSION_NAME ${opts.session}` : `CLAUDE_PID ${opts.claudePid}`})`,
    );
  return code;
}

/** NAME's record in PROJECT, null when it has none or NAME can't name one. */
export const recordOf = (project: string, name: string): { ended?: string } | null => {
  try {
    return readRecord(project, name);
  } catch {
    // fallback: a name no record can carry: no record
    return null;
  }
};

/** The real process table, environments, signals and records, writing to the console. */
export const liveDeps = (): StopDeps => ({
  ps: () =>
    execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  env: readEnv,
  kill: (pid, signal) => process.kill(pid, signal),
  alive: isAlive,
  record: recordOf,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});

/** The stop as this process asks it: its own environment says whose waits are its session's. */
const stopFromHere = (opts: { orphans: boolean; owner: number | null }): number => {
  const env = process.env;
  return runStop(
    {
      ...opts,
      session: env.RISA_SESSION_NAME || null,
      sessionPid: pidOf(env.RISA_SESSION_PID),
      project: projectOf(env),
      claudePid: pidOf(env.CLAUDE_PID),
      claudeSession: env.CLAUDE_CODE_SESSION_ID || null,
      self: [process.pid, process.ppid],
    },
    liveDeps(),
  );
};

/** --owner's stop, in the caller's process (rotate-facts.ts after-end, RISA-4573): its exit code. */
export const stopOwned = (owner: number): number => stopFromHere({ orphans: false, owner });

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--owner");
  const owner = at >= 0 ? pidOf(argv[at + 1]) : null;
  const rest = at >= 0 ? argv.filter((_: string, i: number) => i !== at && i !== at + 1) : argv;
  if ((at >= 0 && (owner === null || rest.length)) || rest.some((a: string) => a !== "--orphans")) {
    console.error("usage: wait-stop.ts [--orphans | --owner <pid>]");
    process.exit(2);
  }
  process.exitCode = stopFromHere({ orphans: rest.includes("--orphans"), owner });
}
