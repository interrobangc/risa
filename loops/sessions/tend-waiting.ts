// Sessions stuck on the user (RISA-2524): the tender's `waiting` items. A session that
// meets a permission prompt or a dialog waits, headless or in a tab nobody watches, until
// someone answers it there; the context hook records when it began as its heartbeat's
// waitingAt (heartbeat.ts: a permission_prompt or *_dialog Notification, not idle_prompt
// and none while the session's own AskUserQuestion call is open, RISA-2621), and nothing
// else would tell anyone (one sat 8 hours).
//
//   - waitingSessions(sessionsDir, { now, proc, daemon, live }): each live recorded session
//     (sessions.ts liveState: a headless one the daemon moved too, RISA-3340) whose own
//     heartbeat record holds a waitingAt: { session, since }, oldest first; none from an
//     unreadable sessions folder. A heartbeat is the session's under the record's pid or the
//     pid liveState found it live under (a moved headless session's new one, RISA-3357), never
//     another. It reads and never writes. `live`, the live records a caller has just probed
//     (tend's gather, RISA-2528), each with that live pid as `pid` when it has one, skips its
//     own read and probe, so a poll probes each pid and asks the daemon once.
//   - waitingItems(waiting, marks, now, { waitMin, coordinator, cmd, project }): pure. One
//     item per session waiting WAIT_MIN (RISA_TEND_WAIT_MIN) minutes or more, key
//     `waiting:<session>:<since>`, none once that key is marked handed: `to-coordinator`
//     with a coordinator live (`line`: the `message` to the project telling it), else, and
//     for the coordinator's own wait, `to-user` (`line`: the question the tender asks). A
//     new waitingAt is a new key.
//     The tender's own wait is the dispatcher's (dispatch/tender-wait-step.ts, RISA-2530): a
//     tender stopped on a prompt runs no tend, so its `to-user` item here is never the path.
import { COORDINATOR } from "./coordinator-live.ts";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";
import { processOf } from "../shared/processes.ts";
import { liveState, readRecords } from "./sessions.ts";

/** Minutes a session waits on the user before the tender raises it (RISA_TEND_WAIT_MIN). */
export const WAIT_MIN = 5;

export type Waiting = { session: string; since: string };

/** A live record as waitingSessions reads it: PID, when known, the pid liveState found it live under. */
export type LiveRecord = { name: string; record: any; pid?: number };

type Item = {
  key: string;
  step: "to-user" | "to-coordinator";
  session: string;
  line: string;
  why: string;
};

/** An ISO time as hh:mm UTC. */
const hhmm = (iso: string) => new Date(Date.parse(iso)).toISOString().slice(11, 16) + " UTC";

/** The live sessions in SESSIONSDIR waiting on the user, oldest first. */
export function waitingSessions(
  sessionsDir: string,
  {
    now = Date.now(),
    proc = processOf,
    daemon,
    live: given,
  }: {
    now?: number;
    proc?: (pid: number, now?: number) => { startedMs: number } | null;
    daemon?: (
      record: any,
      opts?: { since?: number },
    ) => { state: "live"; pid: number } | { state: "gone" } | { state: "unknown"; cause: string };
    live?: LiveRecord[];
  } = {},
): Waiting[] {
  let live = given;
  if (!live) {
    let records: { name: string; record: any }[];
    try {
      records = readRecords(sessionsDir);
    } catch (e) {
      // No sessions folder is normal.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`tend-waiting: can't read the sessions folder: ${(e as Error).message}`);
      return []; // none live, as tend's other facts read it
    }
    const probe = (pid: number, at: number) => {
      const p = proc(pid, at);
      return p ? { state: "running" as const, proc: p } : { state: "gone" as const };
    };
    live = [];
    for (const { name, record } of records) {
      const st = liveState(record, { now, probe, daemon });
      if (st.state !== "dead") live.push({ name, record, ...(st.state === "live" ? { pid: st.pid } : {}) });
    }
  }
  if (!live.length) return [];
  // Each session's heartbeat pids: its record's, and the one it is live under when moved.
  const pids = new Map(
    live.map(({ name, record, pid }) => [name, new Set([Number(record.pid), ...(pid ? [Number(pid)] : [])])]),
  );
  const out: Waiting[] = [];
  for (const r of readHeartbeats(
    heartbeatDirOf(sessionsDir),
    (s, pid) => pids.get(s)?.has(Number(pid)) === true,
  ))
    if (!r.agent && typeof r.waitingAt === "string" && !Number.isNaN(Date.parse(r.waitingAt)))
      out.push({ session: r.session, since: r.waitingAt });
  return out.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}

/** The tender's items for WAITING. Pure. */
export function waitingItems(
  waiting: Waiting[],
  marks: Record<string, { mark: string }>,
  now: number,
  {
    waitMin = WAIT_MIN,
    coordinator = false,
    cmd = "risa",
    project = "<project>",
  }: { waitMin?: number; coordinator?: boolean; cmd?: string; project?: string } = {},
): Item[] {
  const items: Item[] = [];
  for (const { session, since } of waiting) {
    const key = `waiting:${session}:${since}`;
    if (now - Date.parse(since) < waitMin * 60_000 || marks[key]?.mark === "handed") continue;
    const what = `${session} has waited on a permission prompt or dialog since ${hhmm(since)}: it does nothing until the user answers it in that session`;
    const why = `${session} has waited on the user ${waitMin}+ minutes (its heartbeat's waitingAt)`;
    items.push(
      coordinator && session !== COORDINATOR
        ? {
            key,
            step: "to-coordinator",
            session,
            line: `${cmd} message ${project} "The tender: ${what}. Raise it with the user."`,
            why,
          }
        : {
            key,
            step: "to-user",
            session,
            line: `${what}. Answer it there now, or leave it waiting?`,
            why,
          },
    );
  }
  return items;
}
