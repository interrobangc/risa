// What counts as work a quiet session waits on (cut from dispatch-stuck.ts, RISA-5075): a busy command or a
// background one under it, a running job of its topic or of one of its slices. Pure, given what was read.
import { toldOf } from "../messaging/door.ts";
import { runsPrdCommand } from "./dispatch-context.ts";
import type { CommandOf } from "./dispatch-context.ts";
import { jobState, liveWait as live } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import { topicOfName } from "../roles/door.ts";

const WAIT =
  /(?:\bprd(?:\.sh)?|\brisa|\bcli\.ts)\s+(?:(?:watch|ask|messages)\b[^;&|]*\s--wait\b|wait\s+any\b(?![^'"]*(?:&&|;)\s*[^\s'"]))/;

/** Whether a command only waits (`watch … --wait`, `ask … --wait`, `messages … --wait`, `wait any`). */
export const onlyWaits = (command: string | null | undefined) => WAIT.test(command ?? "");

/** Whether a process command line is a tool or backlog command that isn't only a wait. */
export const busyCommand = (args: string, commandLineArgs: CommandOf) =>
  runsPrdCommand(args, commandLineArgs) && !onlyWaits(args);

/**
 * Whether a process under PID (never PID itself) is busy (busyCommand).
 */
export const busyUnder = (
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  commandLineArgs: CommandOf,
) => under(pid, table).some((p) => busyCommand(table.get(p)?.args ?? "", commandLineArgs));

/** The processes under PID (never PID itself). */
function under(pid: number, table: Map<number, { ppid: number; args: string }>) {
  const children: Map<number, number[]> = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const out: number[] = [];
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    todo.push(...(children.get(p) ?? []));
  }
  return out;
}

/** A command line with quotes and backslashes stripped: Claude Code's shell re-quotes it. */
const unquoted = (t: string) =>
  String(t ?? "")
    .replace(/["'\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** A background command's match key: its first line, unquoted, its first 60 characters. */
const bare = (t: string) => unquoted(String(t ?? "").split("\n")[0]).slice(0, 60);

/**
 * Whether a background command of session PID's heartbeats BEATS (its own or an agent's;
 * other pids' are stale) still runs (RISA-1641, RISA-2261, RISA-2603): a `background`
 * entry that isn't only a wait (onlyWaits) whose first line (quotes and backslashes
 * stripped, its first 60 characters) a process under PID's args contain. One whose
 * process is gone doesn't count, its notification come or not. Pure.
 */
export function liveBackground(
  beats: any[],
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
) {
  const keys = beats
    .filter((h) => h?.pid === pid)
    .flatMap((h) => Object.values<any>(h.background ?? {}))
    .map((b) => String(b?.command ?? ""))
    .filter((c) => c && !onlyWaits(c))
    .map(bare)
    .filter(Boolean);
  if (!keys.length) return false;
  const args = under(pid, table).map((p) => unquoted(table.get(p)?.args ?? ""));
  return keys.some((k) => args.some((a) => a.includes(k)));
}

/**
 * The sessions with a background command still running (liveBackground): each of SESSIONS
 * (the watched ones) and each live headless `slice-<topic>-<n>` of a watched topic. An
 * unreadable TABLE (null) holds every one. Pure.
 */
export function backgroundSessions(
  watched: { name: string; pid: number; topic?: string }[],
  all: { name: string; pid: number; live?: boolean }[],
  heartbeats: any[],
  table: Map<number, { ppid: number; args: string }> | null,
) {
  const topics = watched.map((s) => s.topic).filter((t): t is string => !!t);
  const slice = (n: string) => topics.includes(topicOfName(n, "slice") ?? "");
  const candidates = [...watched, ...all.filter((s) => s.live && slice(s.name))];
  const out = new Set<string>();
  for (const s of candidates)
    if (
      !table ||
      liveBackground(
        heartbeats.filter((h) => h.session === s.name),
        s.pid,
        table,
      )
    )
      out.add(s.name);
  return out;
}

/**
 * Job records (jobs/door.ts) with their state read: a `waiting` or `running` one whose runner
 * (ALIVE, tests' stand-in for looking) is gone reads `lost` (jobState). A wait (RISA-1708) carries its
 * `watch` (condition and role) and reads `running` while it is live (jobs'
 * `liveWait`), also `lost` between its runner's death and the tick's re-arm; one stamped
 * `watch.stopAsked` is dropped. Pure, given ALIVE.
 */
export const liveJobs = (
  records: JobRecord[],
  alive?: (record: JobRecord) => boolean,
): {
  id: string;
  owner?: string;
  label?: string;
  topic?: string;
  state: string;
  watch?: { condition: string; tell: string };
}[] =>
  records
    .filter((r) => !r.watch?.stopAsked)
    .map((r) => {
      const state = jobState(r, alive?.(r));
      const topic = r.data?.topic;
      return {
        id: String(r.id ?? ""),
        owner: r.owner,
        label: r.label,
        topic: typeof topic === "string" ? topic : undefined,
        state: r.watch && live(r, state) ? "running" : state,
        ...(r.watch ? { watch: { condition: r.watch.condition, tell: toldOf(r).tell ?? "" } } : {}),
      };
    });

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A `running` job of session S's topic (RISA-1469), or null: its `topic`, its owner
 * (the session's name, which its slice agents share), its id (named after the topic's
 * worktree, `<topic>[-<n>]-<yyyymmdd>-<hhmmss>-<hex>`) or its label (the topic as a
 * whole word) names it. A wait (one with `watch`) counts by its `topic` alone, whoever
 * declared it: a planner's or the backlog's wait quiets no orchestrator (RISA-1708). Pure.
 */
export function topicJob(s: { name: string; topic?: string }, jobs: ReturnType<typeof liveJobs>) {
  const topic = s.topic ?? "";
  if (!topic) return null;
  const t = escapeRe(topic);
  const id = new RegExp(`^${t}(?:-\\d+)?-\\d{8}-\\d{6}-[0-9a-f]+$`);
  const label = new RegExp(`(?:^|[^\\w-])${t}(?![\\w-])`);
  return (
    jobs.find(
      (j) =>
        j.state === "running" &&
        (j.topic === topic ||
          (!j.watch && (j.owner === s.name || id.test(j.id) || label.test(String(j.label ?? ""))))),
    ) ?? null
  );
}

/**
 * A `running` job of one of TOPIC's slices (RISA-1496), or null: its id is named after
 * the slice's worktree (`<topic>-<n>-<yyyymmdd>-<hhmmss>-<hex>`). Pure.
 */
export function sliceJob(topic: string, jobs: ReturnType<typeof liveJobs>) {
  if (!topic) return null;
  const id = new RegExp(`^${escapeRe(topic)}-\\d+-\\d{8}-\\d{6}-[0-9a-f]+$`);
  return jobs.find((j) => j.state === "running" && id.test(j.id)) ?? null;
}
