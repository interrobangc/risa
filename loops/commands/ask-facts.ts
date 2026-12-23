// The facts attention is handed for its asks (loops/attention/PAGE.md): the sessions and who waits on
// what, the registry's rows, and what the tidy retires a report on. Each is optional: a missing folder,
// backlog or ps gives none.
import { execFileSync } from "node:child_process";
import { doneTopicsOf } from "../asks/asks.ts";
import type { AskFacts, SessionFact } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { factsPaths } from "../sessions/facts-paths.ts";
import { isHeadless } from "../sessions/headless.ts";
import { passProbe, readRecords, recordLive } from "../sessions/sessions.ts";
import { processTable } from "../shared/processes.ts";

/** A session as its record tells it, with its process. */
export type LiveSession = SessionFact & { pid?: number };

/**
 * The session records of DIR's sessions folder (factsPaths), each with its liveness, only
 * those named in NAMES when given; none when the folder can't be read.
 */
export function gatherSessions(dir: string, names?: string[]): LiveSession[] {
  const now = Date.now();
  try {
    const records: { name: string; record: any }[] = readRecords(factsPaths(dir).sessionsDir).filter(
      ({ name }: { name: string }) => !names || names.includes(name),
    );
    // One ps for every record's pid (RISA-2985).
    const probe = passProbe(records, now);
    return records.map(({ name, record }) => ({
      name,
      kind: record.kind,
      topic: record.topic,
      live: recordLive(record, { now, probe }),
      headless: isHeadless(record),
      pid: record.pid,
    }));
  } catch {
    // fallback: an unreadable sessions folder: no sessions
    return [];
  }
}

/** Whether a process under PID (never PID itself) runs `ask --wait ID`. */
export function waitsUnder(
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  id: string,
): boolean {
  const wanted = new RegExp(`(^|\\s)ask\\s+(.*\\s)?--wait\\s+${id}(\\s|$)`);
  const children = new Map<number, number[]>();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    if (wanted.test(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/**
 * The facts rankAsks reads, gathered from the asks folder (factsPaths): the session
 * records with their liveness, whether one waits on an ask (the process table, read only with a live
 * session) and the main checkout's registry rows.
 * Each is optional: a missing folder, backlog file or ps gives none. The registry module
 * loads lazily, so filing an ask needs no backlog/ beside loops/ (a fixture copying loops/ only).
 */
export async function gatherFacts(
  dir: string,
): Promise<Omit<AskFacts, "sessions"> & { sessions: LiveSession[] }> {
  const { main } = factsPaths(dir);
  const sessions = gatherSessions(dir);
  let table: ReturnType<typeof processTable> = new Map();
  if (sessions.some((s) => s.live))
    try {
      table = processTable();
    } catch {
      // fallback: no ps: no waits seen
    }
  let rows: { topic: string; after?: string[] }[] = [];
  try {
    rows = await openRows(main);
  } catch {
    // fallback: no backlog file there (or no backlog/ beside loops/): no rows
  }
  const pids = new Map(sessions.map((s) => [s.name, s.pid]));
  const waitedOn = (session: string, id: string) => {
    const pid = pids.get(session);
    return !!pid && waitsUnder(pid, table, id);
  };
  return { sessions, rows, waitedOn };
}

/**
 * MAIN's open registry rows (not done), each its topic and `after` less the archived topics
 * (backlog's openTopics: one read, on the hub one call, RISA-2985); none for a missing backlog.
 * Backlog loads lazily (see gatherFacts). MAIN is the project's main checkout.
 */
export async function openRows(main: string): Promise<{ topic: string; after?: string[] }[]> {
  const { openTopics } = await import("../../backlog/door.ts");
  return openTopics(loadConfig().config, main);
}

/**
 * What `asks --tidy` retires reports on, from MAIN: doneTopics (asks/asks.ts doneTopicsOf: the
 * registry rows flagged done and the archive's rows), settledTopics (those and the rows the
 * backlog's topicState calls idle: standing, no prd worktree, no triaged item) and landed (a
 * commit is an ancestor of the local trunk or its origin copy). The backlog is read
 * in-process through its home with no fetch, as the bye check reads it; a missing or
 * unreadable backlog gives no topics, and a commit git can't place is not landed.
 * CONFIG (else the loaded one) names the trunk, the prd prefix and the backlog's home.
 * MAIN: the project's main checkout.
 */
export async function tidyFacts(
  main: string,
  { config = loadConfig().config }: { config?: Record<string, any> } = {},
): Promise<{ doneTopics: Set<string>; settledTopics: Set<string>; landed: (sha: string) => boolean }> {
  const trunk = config.branches.trunk;
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", main, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map<string, boolean>();
  const landed = (sha: string): boolean => {
    if (!seen.has(sha))
      seen.set(
        sha,
        [trunk, `origin/${trunk}`].some((ref) => {
          try {
            git(["merge-base", "--is-ancestor", sha, ref]);
            return true;
          } catch {
            // fallback: a commit git can't place is not landed
            return false;
          }
        }),
      );
    return seen.get(sha) === true;
  };
  try {
    const { readBacklog, topicState } = await import("../../backlog/door.ts");
    const read = readBacklog(config, main, { fetch: false, archived: true });
    const rows = read.topics();
    const doneTopics = doneTopicsOf(rows, read.archivedTopics());
    const prd = config.branches.prefixes.prd;
    let worktrees = new Set<string>();
    try {
      worktrees = new Set(
        [...git(["worktree", "list", "--porcelain"]).matchAll(/^branch refs\/heads\/(.+)$/gm)]
          .map((m: RegExpMatchArray) => m[1])
          .filter((b: string) => b.startsWith(prd))
          .map((b: string) => b.slice(prd.length)),
      );
    } catch {
      // fallback: no git: no worktrees
    }
    const waiting = new Map<string, number>();
    try {
      for (const i of read.items())
        if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    } catch {
      // fallback: no items section: none waiting
    }
    const idle = rows.filter((r) => topicState(r, { plans: new Set(), worktrees, waiting }) === "idle");
    return { doneTopics, settledTopics: new Set([...doneTopics, ...idle.map((r) => r.topic)]), landed };
  } catch {
    // fallback: no backlog (or no backlog/ beside loops/)
    return { doneTopics: new Set<string>(), settledTopics: new Set<string>(), landed };
  }
}
