// The PRD registry's archive rows and checks (split from registry.ts, RISA-2586): the rows
// `prd archive` moves, and the refusals, cycles and findings `prd` and doctor run on the
// table. Pure, as registry.ts is; this module imports from it, never the reverse.

import { toolCmd } from "../loops/config/config.ts";
import { BacklogError } from "./format.mjs";
import {
  ARCHIVE,
  BACKLOG,
  FLAGS,
  NONE,
  SECTION,
  WAITING,
  canReopen,
  parseRegistry,
  renderTable,
  rowsOf,
  withRows,
  type Row,
} from "./registry.ts";

// ---- the archive's rows ---------------------------------------------------------

/** The archive's text under its PRD table's heading, when `prd archive` adds the table. */
export const ARCHIVE_INTRO = `Done PRDs, moved here from the registry in ${BACKLOG} by \`${toolCmd.backlog} prd archive\`. \`${toolCmd.backlog} prd show <topic>\` still finds them; \`prd list\` leaves them out. Don't edit it by hand.`;

/** The archived rows in the archive's preamble; none when it has no PRD table yet. */
export const archivedRowsOf = (preamble: string): Row[] =>
  parseRegistry(preamble).format === "none" ? [] : rowsOf(preamble);

/**
 * The archive's preamble with `rows` as its PRD table: the section is added
 * at the preamble's end when it has none.
 */
export function withArchivedRows(preamble: string, rows: Row[]): string {
  if (parseRegistry(preamble).format !== "none") return withRows(preamble, rows);
  if (preamble.split("\n").some((l) => l.trim() === SECTION))
    throw new BacklogError(`${ARCHIVE} has a "${SECTION}" heading but no table under it`);
  return [preamble.trimEnd(), "", SECTION, "", ARCHIVE_INTRO, "", ...renderTable(rows)].join("\n");
}

/**
 * The done rows to move to the archive, and the rows left. A done row whose
 * prd/ worktree is still there (`worktrees`) stays, so the dispatcher can
 * still name it. The rows left keep the moved topics in their stored After:
 * the follow-on checkpoint reader (checkpoint-due.ts) reads it with the archived
 * topics to find a held follow-on of an archived topic; `prd list` and
 * `openRowsOf` drop them when they read (`withoutAfter`).
 */
export function archiveDone(
  rows: Row[],
  worktrees: Set<string> = new Set(),
): { rows: Row[]; moved: Row[]; kept: string[] } {
  const done = rows.filter((r) => r.flags.includes("done"));
  const moved = done.filter((r) => !worktrees.has(r.topic));
  const gone = new Set(moved.map((r) => r.topic));
  return {
    rows: rows.filter((r) => !gone.has(r.topic)),
    moved,
    kept: done.filter((r) => worktrees.has(r.topic)).map((r) => r.topic),
  };
}

/**
 * `rows` with `met` (topics) gone from their After. `prd list`, which the
 * dispatcher reads, passes the archived topics: an archived topic is done, so
 * an After that names it (set after the archive, or by hand) is met, as doctor
 * sees it, and the row doesn't wait on it. The stored cell keeps it.
 */
export const withoutAfter = (rows: Row[], met: Set<string>): Row[] =>
  rows.map((r) =>
    r.after.some((a) => met.has(a)) ? { ...r, after: r.after.filter((a) => !met.has(a)) } : r,
  );

/**
 * The open (not done) rows, each its topic and After with the archived topics
 * dropped, as `prd list` reads them: `risa ask`'s ranking (openRows) reads the
 * registry itself, and an archived topic is done, so it blocks no row.
 * ARCHIVED: the archived topics.
 */
export const openRowsOf = (rows: Row[], archived: Iterable<string>): { topic: string; after: string[] }[] =>
  withoutAfter(
    rows.filter((r) => !r.flags.includes("done")),
    new Set(archived),
  ).map((r) => ({ topic: r.topic, after: r.after }));

// ---- checks ----------------------------------------------------------------------

/**
 * Why filing a waiting item into `topic` is refused, or null when it may be filed (RISA-1623):
 * a topic with no row (none, or removed) is one nothing picks up, and a `done` one (archived
 * too: how a retired topic is closed) must not take new work, or a standing one's row starts
 * again with it (rule 5). Each names the topic and where the fix topics are; an archived
 * standing topic's also names `prd add`, which brings it back (RISA-3593).
 * ARCHIVED: the archive's rows.
 */
export function filingRefusal(rows: Row[], archived: Row[], topic: string): string | null {
  const where = `file into another topic (the fix topics: ${toolCmd.prd} doc backlog)`;
  const row = rows.find((r) => r.topic === topic);
  if (row?.flags.includes("done") || (!row && archived.some((r) => r.topic === topic)))
    return `${topic} is done or retired: ${where}${
      !row && canReopen(archived, topic)
        ? `, or bring it back first (${toolCmd.backlog} prd add ${topic})`
        : ""
    }`;
  if (!row) {
    // A fix topic this project has no row for names the project's own live fix topics, so
    // the item is refiled into one of them, not a guess (RISA-2362).
    const fixes = rows
      .filter((r) => r.topic.startsWith("fixes-") && !r.flags.includes("done"))
      .map((r) => r.topic);
    const own = !topic.startsWith("fixes-")
      ? ""
      : fixes.length
        ? `; this project's fix topics: ${fixes.join(", ")}`
        : "; this project has no fix topic";
    return `${topic} has no PRD row, so nothing would pick the item up: ${where}${own}, or add its row first (${toolCmd.backlog} prd add ${topic})`;
  }
  return null;
}

/** The words a follow-on topic's hold reason carries (`risa doc backlog "Follow-on topics"`). */
export const CHECKPOINT_MARKER = "waits for the user's pick at its checkpoint";

/** Whether ROW is a held follow-on: held, its reason carrying CHECKPOINT_MARKER. */
export const isFollowOn = (row: Row): boolean =>
  row.flags.includes("hold") && (row.held?.why ?? "").includes(CHECKPOINT_MARKER);

/**
 * The word a lift carries: `why=`'s text when `pairs` take a held row off hold
 * (and not to done), else "" (RISA-1876).
 */
export function liftWord(before: Row, after: Row, pairs: string[]): string {
  if (!before.flags.includes("hold") || after.flags.includes("hold") || after.flags.includes("done"))
    return "";
  const why =
    pairs
      .findLast((p) => p.startsWith("why="))
      ?.slice(4)
      .trim() ?? "";
  return why === NONE ? "" : why;
}

/**
 * Why lifting BEFORE's hold (AFTER, the row once set) is refused, or null (RISA-2333): a held
 * follow-on released with no unfinished item in it would start with nothing to build, its
 * card's later parts lost. One set done is closed, not started, so it may go (RISA-3485).
 * ITEMS: its unfinished items' count.
 */
export function liftRefusal(before: Row, after: Row, items: number): string | null {
  if (!isFollowOn(before) || items > 0) return null;
  if (after.flags.includes("hold") || after.flags.includes("done")) return null;
  return `${before.topic} is a follow-on with no items: file the parts it follows up (its topic's card, "Later, if you want it") with \`${toolCmd.backlog} add <type> <title> --prd ${before.topic} --status triaged\` or move them in with \`${toolCmd.backlog} set <id> prd=${before.topic}\`, then lift its hold; or close it with \`${toolCmd.backlog} prd set ${before.topic} flags=done\``;
}

// ---- doctor -------------------------------------------------------------------------

/**
 * Cycles in the After graph, each once, as "a → b → a" (starting from the
 * topic that comes first in the table).
 */
export function cycles(rows: Row[]): string[] {
  const after = new Map(rows.map((r) => [r.topic, r.after]));
  const order = new Map(rows.map((r, i) => [r.topic, i]));
  const found = new Map<string, string>();
  const state = new Map<string, number>(); // 1: on the stack, 2: done
  const stack: string[] = [];
  const visit = (t: string): void => {
    state.set(t, 1);
    stack.push(t);
    for (const n of after.get(t) ?? []) {
      if (!after.has(n)) continue; // unknown: its own finding
      if (state.get(n) === 1) {
        const loop = stack.slice(stack.indexOf(n));
        const startAt = loop.reduce(
          (m, x, i) => ((order.get(x) ?? 0) < (order.get(loop[m]) ?? 0) ? i : m),
          0,
        );
        const ordered = [...loop.slice(startAt), ...loop.slice(0, startAt)];
        const key = [...ordered].sort().join(" ");
        if (!found.has(key)) found.set(key, [...ordered, ordered[0]].join(" → "));
      } else if (!state.has(n)) visit(n);
    }
    stack.pop();
    state.set(t, 2);
  };
  for (const r of rows) if (!state.has(r.topic)) visit(r.topic);
  return [...found.values()];
}

/**
 * The registry's findings, in doctor's form (none fixable): a topic twice, an
 * unknown flag, an After topic with no row, a cycle, waiting items with no
 * row, a waiting item on a done topic. An archived row (`archived`) is a
 * known, done topic; one in both tables is a finding.
 */
export function findings(
  rows: Row[],
  items: { id: string; status: string; prd: string }[],
  archived: Row[] = [],
): { id: string; problem: string; fixable: false }[] {
  const out: { id: string; problem: string; fixable: false }[] = [];
  const add = (id: string, problem: string) => out.push({ id, problem, fixable: false });
  const topics = new Set([...rows, ...archived].map((r) => r.topic));
  const inArchive = new Set(archived.map((r) => r.topic));
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.topic)) add(r.topic, "has more than one row in the PRD table");
    else if (inArchive.has(r.topic)) add(r.topic, `has a row in the PRD table and in ${ARCHIVE}`);
    seen.add(r.topic);
    for (const f of r.flags)
      if (!FLAGS.includes(f)) add(r.topic, `has an unknown flag "${f}" (flags: ${FLAGS.join(", ")})`);
    for (const a of r.after)
      if (!topics.has(a)) add(r.topic, `comes after "${a}", which has no row in the PRD table`);
  }
  for (const c of cycles(rows)) add(c.split(" → ")[0], `is in a cycle of After: ${c}`);
  const waiting = items.filter((i) => i.prd && WAITING.includes(i.status));
  const orphans = new Map<string, string[]>();
  for (const i of waiting) if (!topics.has(i.prd)) orphans.set(i.prd, [...(orphans.get(i.prd) ?? []), i.id]);
  for (const [topic, ids] of orphans)
    add(
      topic,
      `has ${ids.length} waiting item${ids.length === 1 ? "" : "s"} (${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}) but no row in the PRD table`,
    );
  const done = new Set([...rows.filter((r) => r.flags.includes("done")), ...archived].map((r) => r.topic));
  for (const i of waiting) if (done.has(i.prd)) add(i.id, `is ${i.status}, but its topic ${i.prd} is done`);
  return out;
}
