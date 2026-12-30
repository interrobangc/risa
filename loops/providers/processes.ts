// Which of the machine's processes are an agent program's, asked over every adapter, so no caller
// matches a program's command line itself. A program whose processes are told by their pid and
// start alone (Codex's driver) says none is its by its command line.
//
// Two walks up stay two questions (RISA-4249): whose session a shell runs under, which counts a
// program's background sessions (`background`), and which process may be ended by a signal, which
// never does: a signal to one took down the service that runs them all.
import { cwdsOf, workingIn } from "../shared/processes.ts";
import type { CwdsRead, ProcTable } from "../shared/processes.ts";
import type { Adapter, LaunchFound, LeftLaunch, OwnJob, ProcessAsk } from "./adapter.ts";
import { adapters } from "./registry.ts";

/** Whether a ps command line is one of ours: an agent program's. */
export const isOurs = (args: string, ask: ProcessAsk = {}): boolean =>
  adapters().some((a) => a.ours(args, ask));

/** The conversation a process of ours runs, by its command line, else by the ENV its shells have; null: neither says. */
export function conversationOf(args: string, env: NodeJS.ProcessEnv): string | null {
  for (const a of adapters()) {
    const id = a.conversationOf(args, env);
    if (id) return id;
  }
  return null;
}

/** Whether it is a program's own service: no session, and ending it ends every session it runs. */
export const isService = (args: string): boolean => adapters().some((a) => a.service(args));

/**
 * The first of ours above PID (where the walk starts, not itself a candidate) in TABLE. The walk
 * ends, with none, at a program's service: above it nothing is the calling shell's session.
 */
export function oursAbove(pid: number, table: ProcTable, ask: ProcessAsk = {}): number | null {
  const seen = new Set<number>();
  let p = table.get(pid)?.ppid;
  while (p && p > 1 && !seen.has(p)) {
    seen.add(p);
    const row = table.get(p);
    if (!row || isService(row.args)) return null;
    if (isOurs(row.args, ask)) return p;
    p = row.ppid;
  }
  return null;
}

/** The pids of TABLE's sessions: a background one counts, a program's service doesn't (RISA-4463, RISA-4491). */
export const sessionPids = (table: ProcTable, env?: NodeJS.ProcessEnv): number[] =>
  [...table]
    .filter(([, p]) => isOurs(p.args, { env, background: true }) && !isService(p.args))
    .map(([pid]) => pid);

/** The pids of TABLE's processes of ours with none of ours above them, in order: sessions, not what they start. */
export const topPids = (table: ProcTable, env?: NodeJS.ProcessEnv): number[] =>
  [...table]
    .filter(([pid, p]) => isOurs(p.args, { env }) && oursAbove(pid, table, { env }) === null)
    .map(([pid]) => pid)
    .sort((a, b) => a - b);

/** The sessions (sessionPids) working in DIR, recorded or not, and those whose folder is unread: only to report them, never to signal one. */
export const oursIn = (
  dir: string,
  { table, env, read = cwdsOf }: { table: ProcTable; env?: NodeJS.ProcessEnv; read?: CwdsRead },
): { live: number[]; unread: number[] } => workingIn(dir, sessionPids(table, env), read);

/** The background session whose shell has ENV, and its program: by ENV's word, so a caller checks its process. */
export function ownJob(env: NodeJS.ProcessEnv): (OwnJob & { cli: string }) | null {
  for (const a of adapters()) {
    const job = a.ownJob(env);
    if (job) return { ...job, cli: a.id };
  }
  return null;
}

/**
 * The session a launch left running, whichever program's. One with no service of its own is asked
 * first: it knows its launch by the launch's own file, a hosted one by the folder it works in.
 */
export function findLaunch(left: LeftLaunch): LaunchFound {
  const inOrder = [...adapters()].sort((a, b) => Number(a.can.hosted) - Number(b.can.hosted));
  return firstFound(inOrder, left);
}

/** findLaunch, of the programs with no service alone: their processes are told by no command line, so no scan of a folder finds one (RISA-5990). */
export const findUnhosted = (left: LeftLaunch): LaunchFound =>
  firstFound(
    adapters().filter((a) => !a.can.hosted),
    left,
  );

function firstFound(programs: readonly Adapter[], left: LeftLaunch): LaunchFound {
  for (const a of programs) {
    const found = a.find(left);
    if (found.state !== "none") return found;
  }
  return { state: "none" };
}
