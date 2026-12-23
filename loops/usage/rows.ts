// Token rows: what a program's log says was used, one row a reply (rowsOf), the line of its topic each
// belongs to (attribute), one per message id (mergeRows), and their UTC days. Pure.
//
// Each assistant message counts once, by its id, across every file and the ledger: a --continue copy
// adds nothing. A row keeps its message's time (`at`, ISO) and the 1-hour part of its cache write
// (`cacheWrite1h`). A message that ran a CI or sync command (CI_COMMAND) and the assistant message after
// it (reading the result) are the CI turns (`ci`); `runs` counts its `ci run` and `land` calls.
//
// A builder topic's one session (RISA-4690) is told by how its first prompt opens (the caller's
// roleOf): its line is `builder`, with its subagents and the reviewers started after it in the topic's
// worktree (builderSessions).
import type { Reply, UsageLog } from "../providers/door.ts";

/** The four counts, in the order the table shows them. */
export const COUNTS = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number };
export type Row = Counts & {
  id: string;
  model: string;
  file?: string;
  worktree?: string;
  subagent?: boolean | null;
  description?: string;
  prompt?: string;
  line?: string;
  ci?: boolean;
  runs?: number;
  cacheWrite1h?: number;
  at?: string | null;
  /** The session file it is from: its own, or its subagent's parent's. */
  session?: string;
};
/** A session in a topic's own worktree: its file, its first prompt and its first timestamp. */
export type Session = { session: string; prompt: string; start: string };
/** A CI or sync command in a Bash command: risa's (or prd.sh's) ci run, ci gate, ci status, sync or land. */
export const CI_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+(?:run|gate|status)|sync|land)\b/;
/** A call that requests a CI run: ci run or land. */
const RUN_COMMAND = /\b(?:risa|prd\.sh)\s+(?:ci\s+run|land)\b/g;

/**
 * A log's use (USED, its program's reading) as rows, one a reply, each with FILE, WORKTREE (its
 * worktree's name), whether it is a subagent's (AGENT) with what that was described as, and the
 * log's first prompt. A reply that ran a CI command and the next one (reading the result) are CI turns.
 */
export function rowsOf(
  { replies, prompt }: UsageLog,
  {
    file = "",
    worktree = "",
    agent = false,
    description,
  }: { file?: string; worktree?: string; agent?: boolean; description?: string } = {},
): Row[] {
  const order = [...replies].sort((a, b) => a.begun - b.begun);
  const runsCi = (r: Reply) => r.commands.some((c) => CI_COMMAND.test(c));
  const ci = new Set(order.flatMap((r, i) => (runsCi(r) ? [r.id, order[i + 1]?.id] : [])));
  return replies.map((r) => {
    const runs = r.commands.reduce((n, c) => n + (c.match(RUN_COMMAND)?.length ?? 0), 0);
    return {
      id: r.id,
      model: r.model,
      input: r.input,
      output: r.output,
      cacheRead: r.cacheRead,
      cacheWrite: r.cacheWrite,
      ...(r.cacheWrite1h ? { cacheWrite1h: r.cacheWrite1h } : {}),
      ...(r.at ? { at: r.at } : {}),
      file,
      worktree,
      subagent: agent,
      ...(description ? { description } : {}),
      prompt,
      ...(ci.has(r.id) ? { ci: true } : {}),
      ...(runs ? { runs } : {}),
    };
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The role a session's first prompt opens with (`builder`, …), or none: the caller's word. */
export type RoleOf = (prompt: string) => string | null | undefined;

/**
 * Of SESSIONS, the files of those whose tokens are a builder's: its own sessions, and each other
 * one (its code reviewer's, a Codex run) whose latest builder or orchestrator started before it
 * was a builder.
 */
function builderSessions(sessions: Session[], roleOf: RoleOf) {
  const led = sessions
    .map((s) => ({ ...s, role: roleOf(s.prompt) }))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const before = (s: Session) =>
    s.start ? led.filter((l) => l.role && l.start && l.start <= s.start).at(-1)?.role : null;
  return new Set(led.filter((s) => (s.role ?? before(s)) === "builder").map((s) => s.session));
}

/**
 * ROWS with the line of TOPIC each belongs to: a plan-<topic> worktree's are
 * "planning"; a builder's session's in TOPIC's own worktree "builder" (builderSessions of
 * SESSIONS, those of that worktree, by ROLEOF), its subagents' too whatever they were described as;
 * a subagent's go to the slice its description names (`slice 2`),
 * else the slice worktree its first prompt names (.loops/<topic>-<n>); a slice
 * worktree's own session to its slice; the rest are "orchestration". A row that
 * already has a line (the ledger's) keeps it. With PLANTOPIC (plan-<topic> is a
 * topic of its own: planTopic), a plan-<topic> worktree's rows are that topic's,
 * not this one's planning, and are left out. Each row out is the ledger's shape:
 * id, model, the four counts, line, subagent (true for a subagent's
 * row, else false), and cacheWrite1h, ci, runs and at when set.
 */
export function attribute(
  rows: Row[],
  topic: string,
  { roleOf, planTopic = false, sessions = [] }: { roleOf: RoleOf; planTopic?: boolean; sessions?: Session[] },
) {
  const built = builderSessions(sessions, roleOf);
  if (planTopic) rows = rows.filter((r) => r.line || r.worktree !== `plan-${topic}`);
  const named = new RegExp(`\\.loops/${escape(topic)}-(\\d+)(?![\\w.-])`);
  const sliceDir = new RegExp(`^${escape(topic)}-(\\d+)$`);
  return rows.map((r) => {
    let line = r.line;
    if (!line) {
      const n =
        r.worktree === `plan-${topic}`
          ? null
          : r.subagent
            ? (/slice\s*(\d+)/i.exec(r.description ?? "")?.[1] ?? named.exec(r.prompt ?? "")?.[1])
            : sliceDir.exec(r.worktree ?? "")?.[1];
      line = r.worktree === `plan-${topic}` ? "planning" : n ? `slice ${Number(n)}` : "orchestration";
      if (r.worktree === topic && r.session && built.has(r.session)) line = "builder";
    }
    const { id, model, input, output, cacheRead, cacheWrite } = r;
    return {
      id,
      model,
      input,
      output,
      cacheRead,
      cacheWrite,
      ...(r.cacheWrite1h ? { cacheWrite1h: r.cacheWrite1h } : {}),
      line,
      subagent: !!r.subagent,
      ...(r.ci ? { ci: true } : {}),
      ...(r.runs ? { runs: r.runs } : {}),
      ...(r.at ? { at: r.at } : {}),
    };
  });
}

/**
 * One row per message id from LISTS in order: a later list's (or a later row's)
 * wins, keeping an earlier one's time and 1-hour write part when it has none (a
 * ledger row from before either was kept has neither).
 */
export function mergeRows<T extends Row>(...lists: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const list of lists)
    for (const r of list ?? []) {
      const was = byId.get(r.id);
      byId.set(
        r.id,
        was && ((was.at && !r.at) || (was.cacheWrite1h && !r.cacheWrite1h))
          ? {
              ...r,
              ...(r.at || !was.at ? {} : { at: was.at }),
              ...(r.cacheWrite1h || !was.cacheWrite1h ? {} : { cacheWrite1h: was.cacheWrite1h }),
            }
          : r,
      );
    }
  return [...byId.values()];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Whether D is a real day as YYYY-MM-DD. */
export const isDay = (d: unknown): d is string =>
  typeof d === "string" &&
  DAY.test(d) &&
  !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
  new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** ROW's UTC day (YYYY-MM-DD), else null for an undated row. */
export const dayOf = (row: { at?: string | null }) =>
  row.at ? new Date(row.at).toISOString().slice(0, 10) : null;

/**
 * Whether ROW falls in the UTC days SINCE … UNTIL (inclusive). With neither every row
 * does; with either an undated row doesn't.
 */
export function inRange(
  row: { at?: string | null },
  { since, until }: { since?: string; until?: string } = {},
) {
  if (!since && !until) return true;
  const day = dayOf(row);
  return !!day && (!since || day >= since) && (!until || day <= until);
}
