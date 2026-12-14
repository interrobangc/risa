// The PRD registry: the "## PRDs" table in the backlog's preamble (the heading
// and the backlog's path are the project config's, read once as this loads).
// Pure: no git, no other file system (backlog.mjs gathers the facts and writes).
//
//   | PRD     | Flags          | After           | Hot files               | Doc and notes |
//   | ------- | -------------- | --------------- | ----------------------- | ------------- |
//   | `topic` | hold, standing | `other`, `more` | `loops/`, `x.ts` | any Markdown  |
//
// A hold set with a reason (`prd set <topic> flags=hold why="…"`) carries it
// and the date in its Flags cell: `standing, hold (2026-11-21: waits on the
// user)`; a bare `hold` (the older rows) is a hold with no reason.
//
// Row order is the priority. A row stores only what git can't say: its flags
// (FLAGS, or —) and a hold's reason, the topics it comes after, its hot files
// (repo path prefixes, which may name files not made yet) and notes. Whether
// a topic is to write, planned, running or idle is worked out by stateOf,
// never stored.
//
// `prd archive` moves done rows to the same table under the same heading in
// the item archive's preamble (config.paths.archive): `prd show` and a name
// already taken still find them, `prd list` leaves them out; `prd add` on an archived
// standing topic brings its row back (reopenRow, RISA-3593).
//
// A design review's go (`skeptic record --kind design`, RISA-1412) rides at the
// end of the row's notes cell: `notes [review 0123456789ab s12 2026-12-01]`, the
// sha256 of the plan text it judged (first 12 hex), the skeptic's id and the day.
// The registry is in the backlog store, so every machine's dispatcher reads it.
//
// The table before the registry (PRD, Doc, Depends on, Hot files: prose) is
// "old": it is recognised and refused, never read as rows (it was converted
// once, by hand-run tooling since removed).

import { createHash } from "node:crypto";
import { commandName, liveHot, loadConfigOrExit, neverHot, toolCmd } from "../loops/config/config.mjs";
import { BacklogError } from "./format.mjs";

// A broken config: one line named for the command that imported this, and exit 2.
const { config } = loadConfigOrExit(commandName("backlog"));

/**
 * hold: waits on the user; done: finished; standing: never finishes, runs while it has waiting items; alone: nothing else runs beside it;
 * plan-skeptic-fable: its plan pass runs on Fable; code-skeptic-fable: its waves' code reviews run on Fable;
 * skeptic-fable: both; design-fable: all Fable (its planner, its plan pass, its code reviews). Without them all three run on Opus
 * (the `design` flag is retired, RISA-2677);
 * replan: the dispatcher sends the topic back to its planner to replan the whole PRD, before it runs or, once running, at its next hand-over after a landing (the replanner clears it once its plan has landed);
 * draft: being planned: a planner's start sets it, and only a finished plan (`risa land plan/<topic>`) clears it, so a saved draft never starts;
 * lander: its waves land by code (`risa lander start`, fix-lander), allowed on a standing row only;
 * no-card-wait: the topic's card is asked but its plan does not wait on the answer (the user's word only; changes no state).
 */
export const FLAGS = [
  "hold",
  "done",
  "standing",
  "alone",
  "plan-skeptic-fable",
  "code-skeptic-fable",
  "skeptic-fable",
  "design-fable",
  "replan",
  "draft",
  "lander",
  "no-card-wait",
];
/** Flags no longer set or read; `flags-=` still removes them (design, RISA-2677). */
export const RETIRED_FLAGS = ["design"];
/** The refusal of `lander` on a row without `standing` (setRow, wherever the table is kept). */
export const LANDER_STANDING = "lander is for standing topics only";
/** The worked-out states, as `prd list` prints them. */
export const STATES = ["to-write", "planned", "running", "idle", "hold", "draft", "replan", "done"];
/** Item statuses that mean "still to do" for a topic (doctor's "waiting items"). */
export const WAITING = ["inbox", "triaged", "in-progress", "blocked"];

export const SECTION = config.backlog.prdsHeading;
const BACKLOG = config.paths.backlog;
const ARCHIVE = config.paths.archive;
const HEADER = ["PRD", "Flags", "After", "Hot files", "Doc and notes"];
const NONE = "—";

/**
 * @typedef {{ date: string, why: string }} Held a hold's reason and the day it was given
 * @typedef {{ hash: string, id: string, date: string }} Review a design review's go: the plan hash, the skeptic id, the day
 * @typedef {{ topic: string, flags: string[], held?: Held, after: string[], hot: string[], notes: string, review?: Review }} Row
 *   held: only on a row whose hold was set with a reason; review: only on a row with a design review's go
 * @typedef {{ topic: string, doc: string, depends: string, hot: string }} OldRow
 * @typedef {{ format: "none" } | { format: "old", rows: OldRow[] } | { format: "new", rows: Row[] }} Registry
 */

// ---- cells ------------------------------------------------------------------

/** "| a | b \| c |" → ["a", "b | c"]. @param {string} line */
export const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

const isSeparator = (line) => /^\|(\s*:?-+:?\s*\|)+\s*$/.test(line.trim());
const unquote = (s) =>
  s
    .trim()
    .replace(/^`+|`+$/g, "")
    .trim();

/** "`a`, `b`" or "a,b" → ["a", "b"]; "—", "-" or "" → []. @param {string} cell */
export function parseList(cell) {
  const t = cell.trim();
  if (!t || t === NONE || t === "-") return [];
  return t
    .split(",")
    .map(unquote)
    .filter((s) => s && s !== NONE);
}

const escape = (s) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
const codeList = (xs) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : NONE);

// A hold with its reason: "hold (2026-11-21: why)". The reason runs to the
// cell's last ")" (no other flag has one), so it may hold commas and brackets.
const HELD = /(^|,)\s*hold\s*\((\d{4}-\d{2}-\d{2})(?::\s*(.*))?\)/s;

/** A Flags cell → its flags and, for a hold with a reason, that. @param {string} cell @returns {{ flags: string[], held?: Held }} */
export function parseFlags(cell) {
  const m = HELD.exec(cell);
  if (!m) return { flags: parseList(cell) };
  const rest = `${cell.slice(0, m.index)}${m[1]}hold${cell.slice(m.index + m[0].length)}`;
  return { flags: parseList(rest), held: { date: m[2], why: (m[3] ?? "").trim() } };
}

/** "2026-11-21: why" for a hold with a reason, else "". @param {{ held?: Held }} r */
export const heldText = (r) => (r.held ? `${r.held.date}${r.held.why ? `: ${r.held.why}` : ""}` : "");

/** @param {Row} r */
const flagsCell = (r) =>
  r.flags.length
    ? r.flags.map((f) => (f === "hold" && r.held ? `hold (${heldText(r)})` : f)).join(", ")
    : NONE;

// ---- a design review's go ------------------------------------------------------

const REVIEW = /(?:^|\s+)\[review ([0-9a-f]{12}) (s\d+) (\d{4}-\d{2}-\d{2})\]$/;

/** The hash a design review's go is bound to: sha256 of the plan text, first 12 hex. @param {string} text */
export const planHash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/** "0123456789ab s12 2026-12-01" for a review, else "". @param {{ review?: Review }} r */
export const reviewText = (r) => (r.review ? `${r.review.hash} ${r.review.id} ${r.review.date}` : "");

/** A notes cell → its notes and, at its end, a design review's go. @param {string} cell @returns {{ notes: string, review?: Review }} */
export function parseNotes(cell) {
  const text = cell === NONE ? "" : cell;
  const m = REVIEW.exec(text);
  if (!m) return { notes: text };
  const notes = text.slice(0, m.index).trim();
  return { notes: notes === NONE ? "" : notes, review: { hash: m[1], id: m[2], date: m[3] } };
}

/** @param {Row} r */
const notesCell = (r) =>
  [escape(r.notes), r.review ? `[review ${reviewText(r)}]` : ""].filter(Boolean).join(" ") || NONE;

/**
 * The `prd set` pair that records a design verdict on its row: a go sets the
 * review (the plan text's hash, the skeptic's id, the day); findings or conflict clear it.
 * @param {{ verdict: string, id: string }} record @param {string | null} planText @param {string} today
 */
export function reviewPair(record, planText, today) {
  if (record.verdict !== "go") return "review=—";
  if (planText == null) throw new BacklogError("a design go needs the plan text it judged");
  return `review=${planHash(planText)} ${record.id} ${today}`;
}

/**
 * Has the row a design review's go for this plan text? Ok only for a go whose
 * hash matches the text's.
 * @param {{ review?: Review } | undefined} row @param {string | null} planText
 * @returns {{ ok: boolean, why: string }}
 */
export function designReview(row, planText) {
  const r = row?.review;
  if (!r) return { ok: false, why: "no design review go" };
  if (planText == null) return { ok: false, why: `${r.id}'s go has no plan text to match` };
  if (planHash(planText) !== r.hash)
    return { ok: false, why: `${r.id}'s go (${r.date}) was for another plan text: the plan changed since` };
  return { ok: true, why: `${r.id} gave the plan a go on ${r.date}` };
}

/** @param {Row} r */
const rowLine = (r) =>
  `| \`${r.topic}\` | ${escape(flagsCell(r))} | ${codeList(r.after)} | ${codeList(r.hot)} | ${notesCell(r)} |`;

/** The table's lines for `rows`, in order. @param {Row[]} rows */
export const renderTable = (rows) => [
  `| ${HEADER.join(" | ")} |`,
  `| ${HEADER.map((h) => "-".repeat(h.length)).join(" | ")} |`,
  ...rows.map(rowLine),
];

// ---- the section in the preamble ---------------------------------------------

/** Where the section and its table sit in the preamble's lines. @param {string[]} lines */
function locate(lines) {
  const start = lines.findIndex((l) => l.trim() === SECTION);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##? /.test(l));
  if (end < 0) end = lines.length;
  const tableStart = lines.findIndex((l, i) => i > start && i < end && l.trim().startsWith("|"));
  if (tableStart < 0) return { start, end, tableStart: -1, tableEnd: -1 };
  let tableEnd = tableStart;
  while (tableEnd < end && lines[tableEnd].trim().startsWith("|")) tableEnd++;
  return { start, end, tableStart, tableEnd };
}

/** The model a row's planner runs on: Fable when flagged `design-fable`, else opus. @param {{ flags?: string[] } | undefined} row */
export const plannerModel = (row) => (row?.flags?.includes("design-fable") ? "fable" : "opus");
/** The flags that put a row's plan pass on Fable (RISA-2677). */
export const PLAN_SKEPTIC_FABLE = ["plan-skeptic-fable", "skeptic-fable", "design-fable"];
/** The flags that put a row's wave code reviews on Fable (RISA-2677). */
export const CODE_SKEPTIC_FABLE = ["code-skeptic-fable", "skeptic-fable", "design-fable"];
/** Has the row any flag that runs one of its sessions on Fable? @param {{ flags?: string[] } | undefined} row */
export const fableRow = (row) =>
  !!row?.flags?.some((f) => [...PLAN_SKEPTIC_FABLE, ...CODE_SKEPTIC_FABLE].includes(f));

/** @param {string} preamble @returns {Registry} */
export function parseRegistry(preamble) {
  const lines = preamble.replace(/\r\n/g, "\n").split("\n");
  const at = locate(lines);
  if (!at || at.tableStart < 0) return { format: "none" };
  const [head, ...body] = lines.slice(at.tableStart, at.tableEnd);
  const header = cells(head);
  const rows = body.filter((l) => !isSeparator(l)).map(cells);
  if (header.join("|") === HEADER.join("|"))
    return {
      format: "new",
      rows: rows.map(([topic = "", flags = "", after = "", hot = "", notes = ""]) => ({
        topic: unquote(topic),
        ...parseFlags(flags),
        after: parseList(after),
        hot: parseList(hot),
        ...parseNotes(notes),
      })),
    };
  if (header[0] === "PRD" && header[1] === "Doc")
    return {
      format: "old",
      rows: rows.map(([topic = "", doc = "", depends = "", hot = ""]) => ({
        topic: unquote(topic),
        doc,
        depends,
        hot,
      })),
    };
  throw new BacklogError(`the "${SECTION}" table's header isn't one this tool knows: ${head.trim()}`);
}

/**
 * The preamble with the section's table replaced by `rows` (and, with
 * `intro`, the text between the heading and the table replaced by it).
 * @param {string} preamble @param {Row[]} rows @param {{ intro?: string }} [opts]
 */
export function withRows(preamble, rows, opts = {}) {
  const lines = preamble.replace(/\r\n/g, "\n").split("\n");
  const at = locate(lines);
  if (!at || at.tableStart < 0) throw new BacklogError(`${BACKLOG} has no "${SECTION}" table`);
  const before =
    opts.intro === undefined
      ? lines.slice(0, at.tableStart)
      : [...lines.slice(0, at.start + 1), "", opts.intro, ""];
  return [...before, ...renderTable(rows), ...lines.slice(at.tableEnd)].join("\n");
}

/** The registry's rows, or an error for the old prose table or none. @param {string} preamble */
export function rowsOf(preamble) {
  const reg = parseRegistry(preamble);
  if (reg.format === "new") return reg.rows;
  if (reg.format === "old")
    throw new BacklogError(
      `the PRD table is in the old prose form (PRD | Doc | Depends on | Hot files); the tooling reads only the registry's columns (${HEADER.join(" | ")})`,
    );
  throw new BacklogError(`${BACKLOG} has no "${SECTION}" table`);
}

// ---- the archive's rows ---------------------------------------------------------

/** The archive's text under its PRD table's heading, when `prd archive` adds the table. */
export const ARCHIVE_INTRO = `Done PRDs, moved here from the registry in ${BACKLOG} by \`${toolCmd.backlog} prd archive\`. \`${toolCmd.backlog} prd show <topic>\` still finds them; \`prd list\` leaves them out. Don't edit it by hand.`;

/** The archived rows in the archive's preamble; none when it has no PRD table yet. @param {string} preamble */
export const archivedRowsOf = (preamble) =>
  parseRegistry(preamble).format === "none" ? [] : rowsOf(preamble);

/**
 * The archive's preamble with `rows` as its PRD table: the section is added
 * at the preamble's end when it has none.
 * @param {string} preamble @param {Row[]} rows
 */
export function withArchivedRows(preamble, rows) {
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
 * @param {Row[]} rows @param {Set<string>} [worktrees]
 * @returns {{ rows: Row[], moved: Row[], kept: string[] }}
 */
export function archiveDone(rows, worktrees = new Set()) {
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
 * @param {Row[]} rows @param {Set<string>} met
 */
export const withoutAfter = (rows, met) =>
  rows.map((r) =>
    r.after.some((a) => met.has(a)) ? { ...r, after: r.after.filter((a) => !met.has(a)) } : r,
  );

/**
 * The open (not done) rows, each its topic and After with the archived topics
 * dropped, as `prd list` reads them: `risa ask`'s ranking (openRows) reads the
 * registry itself, and an archived topic is done, so it blocks no row.
 * @param {Row[]} rows @param {Iterable<string>} archived the archived topics
 * @returns {{ topic: string, after: string[] }[]}
 */
export const openRowsOf = (rows, archived) =>
  withoutAfter(
    rows.filter((r) => !r.flags.includes("done")),
    new Set(archived),
  ).map((r) => ({ topic: r.topic, after: r.after }));

// ---- the worked-out state --------------------------------------------------------

/**
 * @typedef {{ plans: Set<string>, worktrees: Set<string>, waiting: Map<string, number>, blocked?: Map<string, number> }} Facts
 *   plans: topics with plans/<topic>-plan.md on dev; worktrees: topics with a
 *   prd/<topic> worktree; waiting: triaged items per topic; blocked: blocked items per topic
 */

/**
 * A topic's state. `done` first; then `running` (a hand start of a held topic
 * still runs, and a flagged `replan` one is left to its orchestrator); then
 * `hold`; then `draft` for a row being planned (a saved plan that isn't
 * finished: neither startable nor finished); then `replan` for a row flagged so (standing or not, its plan on dev
 * or not: it waits for its planner); then a standing topic is `planned` while
 * it has triaged items and `idle` without; any other is `planned` once its
 * plan is on dev, else `to-write`.
 * @param {Row} row @param {Facts} facts
 */
export function stateOf(row, facts) {
  if (row.flags.includes("done")) return "done";
  if (facts.worktrees.has(row.topic)) return "running";
  if (row.flags.includes("hold")) return "hold";
  if (row.flags.includes("draft")) return "draft";
  if (row.flags.includes("replan")) return "replan";
  if (row.flags.includes("standing")) return (facts.waiting.get(row.topic) ?? 0) > 0 ? "planned" : "idle";
  return facts.plans.has(row.topic) ? "planned" : "to-write";
}

// ---- edits ----------------------------------------------------------------------

const TOPIC = /^[a-z0-9][a-z0-9-]*$/;
/** @param {string} t */
export function checkTopic(t) {
  if (!TOPIC.test(t ?? ""))
    throw new BacklogError(`"${t ?? ""}" isn't a topic (lowercase letters, digits, -)`);
}

const indexOf = (rows, topic) => {
  const i = rows.findIndex((r) => r.topic === topic);
  if (i < 0) throw new BacklogError(`no PRD row "${topic}" (${toolCmd.backlog} prd list --all)`);
  return i;
};

/**
 * @typedef {{ first: true } | { last: true } | { before: string } | { after: string }} Position
 */

/** `row` put into `rows` at `pos`; a new array. @param {Row[]} rows @param {Row} row @param {Position} pos */
function insert(rows, row, pos) {
  const out = [...rows];
  if ("first" in pos) out.unshift(row);
  else if ("last" in pos) out.push(row);
  else if ("before" in pos) out.splice(indexOf(out, pos.before), 0, row);
  else out.splice(indexOf(out, pos.after) + 1, 0, row);
  return out;
}

const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Apply "key=value" pairs (flags, after, hot: comma-separated, — or empty
 * clears; notes: text; why: a hold's reason, — clears it; review: a design
 * review's go, "<hash> <skeptic id> <date>", — clears it) to a copy of `row`.
 * `flags+=a,b` adds flags and `flags-=a,b` removes them (a retired one too), keeping the others
 * (a hold keeps `standing`). `why=` records its reason with `today`; it needs
 * the row held once the pairs are applied, or held before them: on a lift it is
 * the lift's word, kept by the caller, not the row. A hold that stays keeps its reason;
 * clearing the hold clears it. `lander` needs `standing` once the pairs are applied.
 * @param {Row} row @param {string[]} pairs @param {{ today?: string }} [opts] @returns {Row}
 */
export function setRow(row, pairs, opts = {}) {
  const r = { ...row };
  /** @type {string | undefined} */
  let why;
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq < 1) throw new BacklogError(`"${p}" isn't key=value`);
    let key = p.slice(0, eq);
    const value = p.slice(eq + 1);
    const op = /[+-]$/.test(key) ? key.slice(-1) : "";
    if (op) {
      key = key.slice(0, -1);
      if (key !== "flags") throw new BacklogError(`"${p}": only flags takes += or -=`);
    }
    if (key === "notes") r.notes = value.trim() === NONE ? "" : value.trim();
    else if (key === "why") why = value.trim() === NONE ? "" : value.trim();
    else if (key === "flags") {
      const flags = [...new Set(parseList(value))];
      // Removing also takes a retired flag, so a leftover one can be cleared.
      const known = op === "-" ? [...FLAGS, ...RETIRED_FLAGS] : FLAGS;
      const bad = flags.filter((f) => !known.includes(f));
      if (bad.length) throw new BacklogError(`unknown flag ${bad.join(", ")} (flags: ${FLAGS.join(", ")})`);
      if (op === "+") r.flags = [...new Set([...r.flags, ...flags])];
      else if (op === "-") r.flags = r.flags.filter((f) => !flags.includes(f));
      else r.flags = flags;
    } else if (key === "after") {
      const after = [...new Set(parseList(value))];
      after.forEach(checkTopic);
      if (after.includes(r.topic)) throw new BacklogError(`${r.topic} can't come after itself`);
      r.after = after;
    } else if (key === "hot")
      r.hot = liveHot([...new Set(parseList(value))], neverHot(config)); // never a never-hot path (RISA-2806, RISA-3325)
    else if (key === "review") {
      const v = value.trim();
      if (!v || v === NONE) delete r.review;
      else {
        const m = /^([0-9a-f]{12}) (s\d+) (\d{4}-\d{2}-\d{2})$/.exec(v);
        if (!m) throw new BacklogError(`"${p}": a review is "<12 hex of the plan hash> <skeptic id> <date>"`);
        r.review = { hash: m[1], id: m[2], date: m[3] };
      }
    } else throw new BacklogError(`can't set "${key}" (use flags, after, hot, notes, why or review)`);
  }
  if (r.flags.includes("lander") && !r.flags.includes("standing"))
    throw new BacklogError(
      row.flags.includes("lander") && row.flags.includes("standing")
        ? `${LANDER_STANDING}: ${r.topic} keeps standing while it has lander (flags-=lander first)`
        : `${LANDER_STANDING}: ${r.topic} isn't standing`,
    );
  if (!r.flags.includes("hold")) {
    // On a lift, why= is the lift's word: the caller's commit carries it, the row doesn't (RISA-1876).
    if (why && !row.flags.includes("hold"))
      throw new BacklogError(`why= is a hold's reason: ${r.topic} isn't held (add flags+=hold)`);
    delete r.held;
  } else if (why === "") delete r.held;
  else if (why !== undefined) r.held = { date: opts.today ?? localDate(), why };
  return r;
}

/**
 * A new row. A topic in `opts.archived` (the archive's rows) is taken too.
 * @param {Row[]} rows @param {string} topic @param {string[]} pairs @param {Position} pos
 * @param {{ today?: string, archived?: string[] }} [opts]
 */
export function addRow(rows, topic, pairs, pos = { last: true }, opts = {}) {
  checkTopic(topic);
  if (rows.some((r) => r.topic === topic)) throw new BacklogError(`there's already a PRD row "${topic}"`);
  if (opts.archived?.includes(topic))
    throw new BacklogError(
      `there's already a PRD row "${topic}" (archived in ${ARCHIVE}): use a new topic name`,
    );
  return insert(rows, setRow({ topic, flags: [], after: [], hot: [], notes: "" }, pairs, opts), pos);
}

/** Whether TOPIC is an archived standing one, which `prd add` brings back. @param {Row[]} archived @param {string} topic */
const canReopen = (archived, topic) =>
  archived.some((r) => r.topic === topic && r.flags.includes("standing"));

/**
 * An archived standing topic's row back in the live table (RISA-3593), the reverse of
 * archiveDone: put at `pos` without `done`, its other cells kept, then `pairs` applied.
 * Null when the topic isn't one to bring back (addRow then adds or refuses it).
 * @param {Row[]} rows @param {Row[]} archived @param {string} topic @param {string[]} pairs
 * @param {Position} pos @param {{ today?: string }} [opts]
 * @returns {{ rows: Row[], archived: Row[] } | null}
 */
export function reopenRow(rows, archived, topic, pairs, pos, opts = {}) {
  if (rows.some((r) => r.topic === topic) || !canReopen(archived, topic)) return null;
  const old = /** @type {Row} */ (archived.find((r) => r.topic === topic));
  const row = setRow({ ...old, flags: old.flags.filter((f) => f !== "done") }, pairs, opts);
  return { rows: insert(rows, row, pos), archived: archived.filter((r) => r.topic !== topic) };
}

/**
 * `opts.archived` (the archive's rows): a missing row that is an archived standing topic's
 * is refused with the way back.
 * @param {Row[]} rows @param {string} topic @param {string[]} pairs
 * @param {{ today?: string, archived?: Row[] }} [opts]
 */
export function updateRow(rows, topic, pairs, opts = {}) {
  if (!rows.some((r) => r.topic === topic) && canReopen(opts.archived ?? [], topic))
    throw new BacklogError(
      `no PRD row "${topic}": it is archived in ${ARCHIVE}; bring it back first (${toolCmd.backlog} prd add ${topic})`,
    );
  const i = indexOf(rows, topic);
  if (!pairs.length) throw new BacklogError("usage: prd set <topic> flags=… after=… hot=… notes=… why=…");
  return rows.map((r, j) => (j === i ? setRow(r, pairs, opts) : r));
}

/** @param {Row[]} rows @param {string} topic @param {Position} pos */
export function moveRow(rows, topic, pos) {
  const row = rows[indexOf(rows, topic)];
  const anchor = "before" in pos ? pos.before : "after" in pos ? pos.after : null;
  if (anchor === topic) throw new BacklogError(`can't move ${topic} next to itself`);
  if (anchor !== null) indexOf(rows, anchor);
  return insert(
    rows.filter((r) => r !== row),
    row,
    pos,
  );
}

/**
 * Why filing a waiting item into `topic` is refused, or null when it may be filed (RISA-1623):
 * a topic with no row (none, or removed) is one nothing picks up, and a `done` one (archived
 * too: how a retired topic is closed) must not take new work, or a standing one's row starts
 * again with it (rule 5). Each names the topic and where the fix topics are; an archived
 * standing topic's also names `prd add`, which brings it back (RISA-3593).
 * @param {Row[]} rows @param {Row[]} archived the archive's rows @param {string} topic
 */
export function filingRefusal(rows, archived, topic) {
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

/** Whether ROW is a held follow-on: held, its reason carrying CHECKPOINT_MARKER. @param {Row} row */
export const isFollowOn = (row) =>
  row.flags.includes("hold") && (row.held?.why ?? "").includes(CHECKPOINT_MARKER);

/**
 * The word a lift carries: `why=`'s text when `pairs` take a held row off hold
 * (and not to done), else "" (RISA-1876).
 * @param {Row} before @param {Row} after @param {string[]} pairs @returns {string}
 */
export function liftWord(before, after, pairs) {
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
 * @param {Row} before @param {Row} after @param {number} items
 */
export function liftRefusal(before, after, items) {
  if (!isFollowOn(before) || items > 0) return null;
  if (after.flags.includes("hold") || after.flags.includes("done")) return null;
  return `${before.topic} is a follow-on with no items: file the parts it follows up (its topic's card, "Later, if you want it") with \`${toolCmd.backlog} add <type> <title> --prd ${before.topic} --status triaged\` or move them in with \`${toolCmd.backlog} set <id> prd=${before.topic}\`, then lift its hold; or close it with \`${toolCmd.backlog} prd set ${before.topic} flags=done\``;
}

// ---- doctor -------------------------------------------------------------------------

/**
 * Cycles in the After graph, each once, as "a → b → a" (starting from the
 * topic that comes first in the table). @param {Row[]} rows
 */
export function cycles(rows) {
  const after = new Map(rows.map((r) => [r.topic, r.after]));
  const order = new Map(rows.map((r, i) => [r.topic, i]));
  const found = new Map();
  const state = new Map(); // 1: on the stack, 2: done
  const stack = [];
  const visit = (t) => {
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
 * @param {Row[]} rows @param {{ id: string, status: string, prd: string }[]} items @param {Row[]} [archived]
 * @returns {{ id: string, problem: string, fixable: false }[]}
 */
export function findings(rows, items, archived = []) {
  /** @type {{ id: string, problem: string, fixable: false }[]} */
  const out = [];
  const add = (id, problem) => out.push({ id, problem, fixable: false });
  const topics = new Set([...rows, ...archived].map((r) => r.topic));
  const inArchive = new Set(archived.map((r) => r.topic));
  const seen = new Set();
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
  const orphans = new Map();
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
