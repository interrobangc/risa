// The topics: the "## PRDs" table in the backlog's preamble (the heading and the backlog's path
// are the project's, in the Form each function takes: form.ts). Pure: no git, no file system and
// no config of its own (the commands gather the facts and write).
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

import { liveHot } from "../loops/config/config.ts";
import { NEEDS, isOnFlag, needFlag } from "../loops/config/machine-needs.ts";
import { planHash } from "../loops/shared/plan-hash.ts";
import { BacklogError } from "./items.ts";
import { heldText } from "./questions.ts";
import type { Form } from "./form.ts";

export { heldText, planHash };

/**
 * hold: waits on the user; done: finished; standing: never finishes, runs while it has waiting items; alone: nothing else runs beside it;
 * plan-skeptic-fable: its plan pass runs on Fable; code-skeptic-fable: its waves' code reviews run on Fable;
 * skeptic-fable: both; design-fable: all Fable (its planner, its plan pass, its code reviews). Without them all three run on Opus
 * (the `design` flag is retired, RISA-2677);
 * builder-fable: its own session (`prd-<topic>`, its builder) runs on Fable from its next fresh start or hand-over (a resumed conversation keeps its model); without it, on Opus or the model it last ran on;
 * builder-codex: the same on Codex, whatever the machine's setting; never beside builder-fable (RISA-6374);
 * planner-codex: its planner runs on Codex; beside design-fable, that flag's reviews stay on Fable;
 * replan: the dispatcher sends the topic back to its planner to replan the whole PRD, before it runs or, once running, at its next hand-over after a landing (the replanner clears it once its plan has landed);
 * draft: being planned: a planner's start sets it, and only a finished plan (`risa land plan/<topic>`) clears it, so a saved draft never starts;
 * lander: its waves land by code (`risa lander start`, fix-lander), allowed on a standing row only, never beside builder;
 * no-card-wait: the topic's card is asked but its plan does not wait on the answer (the user's word only; changes no state);
 * builder: one session builds the whole topic from a plan in parts, with no slices, set by the topic's start unless a setting or the row says otherwise (commands/builder-default.ts); on a fix topic's row, one builder takes each batch of its waiting fixes, set or taken off by hand only while the topic isn't running;
 * slices: the topic stays with an orchestrator and slices while builders are the default, never beside builder;
 * hold-pushes: the dispatcher pushes none of the topic's branches to origin until it is taken off (RISA-6231); a landing still pushes;
 * needs-ios-build: only a machine that offers native iPhone builds starts it (RISA-6299); a topic none covers waits;
 * needs-iphone: the same for the user's phone;
 * needs-safari: the same for Safari checks;
 * needs-android: the same for the Android emulator;
 * needs-local-ai: the same for local AI models.
 * Beside these a row may carry one `on-<machine>` (knownFlag): that machine alone starts it, and its start takes the mark off.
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
  "builder-fable",
  "builder-codex",
  "planner-codex",
  "replan",
  "draft",
  "lander",
  "no-card-wait",
  "builder",
  "slices",
  "hold-pushes",
  ...NEEDS.map((n) => needFlag(n.id)),
];
/** Whether F may stand on a row: one of FLAGS, or the mark that keeps its topic for one machine. */
export const knownFlag = (f: string): boolean => FLAGS.includes(f) || isOnFlag(f);
/** What may stand on a row, for a refusal. */
export const FLAG_LIST = `${FLAGS.join(", ")}, on-<machine>`;
/** Flags no longer set or read; `flags-=` still removes them (design, RISA-2677). */
export const RETIRED_FLAGS = ["design"];
/** The refusal of `lander` on a row without `standing` (setRow, wherever the table is kept). */
export const LANDER_STANDING = "lander is for standing topics only";
/** The refusal of `builder` beside `lander` (setRow): a lander hands waves of slices to code, and a builder cuts none. */
export const BUILDER_LANDER = "a builder's topic has no slices for a lander to land";
/** The refusal of `slices` beside `builder` (setRow): each names the other way to build the topic. */
export const BUILDER_SLICES = "a topic is built by one builder or in slices, never both";
/** The refusal of `builder-codex` beside `builder-fable` (setRow). */
export const BUILDER_MODELS = "a topic's builder runs on one model";
/** The worked-out states, as `prd list` prints them. */
export const STATES = ["to-write", "planned", "running", "idle", "hold", "draft", "replan", "done"];
/** Item statuses that mean "still to do" for a topic (doctor's "waiting items"). */
export { WAITING } from "./questions.ts";

const HEADER = ["PRD", "Flags", "After", "Hot files", "Doc and notes"];
export const NONE = "—";

/** A hold's reason and the day it was given. */
export type Held = { date: string; why: string };
/** A design review's go: the plan hash, the skeptic id, the day. */
export type Review = { hash: string; id: string; date: string };
/** held: only on a row whose hold was set with a reason; review: only on a row with a design review's go. */
export type Row = {
  topic: string;
  flags: string[];
  held?: Held;
  after: string[];
  hot: string[];
  notes: string;
  review?: Review;
};
export type OldRow = { topic: string; doc: string; depends: string; hot: string };
export type Registry =
  { format: "none" } | { format: "old"; rows: OldRow[] } | { format: "new"; rows: Row[] };

// ---- cells ------------------------------------------------------------------

/** "| a | b \| c |" → ["a", "b | c"]. */
export const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

const isSeparator = (line: string) => /^\|(\s*:?-+:?\s*\|)+\s*$/.test(line.trim());
const unquote = (s: string) =>
  s
    .trim()
    .replace(/^`+|`+$/g, "")
    .trim();

/** "`a`, `b`" or "a,b" → ["a", "b"]; "—", "-" or "" → []. */
export function parseList(cell: string): string[] {
  const t = cell.trim();
  if (!t || t === NONE || t === "-") return [];
  return t
    .split(",")
    .map(unquote)
    .filter((s) => s && s !== NONE);
}

const escape = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
const codeList = (xs: string[]) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : NONE);

// A hold with its reason: "hold (2026-11-21: why)". The reason runs to the
// cell's last ")" (no other flag has one), so it may hold commas and brackets.
const HELD = /(^|,)\s*hold\s*\((\d{4}-\d{2}-\d{2})(?::\s*(.*))?\)/s;

/** A Flags cell → its flags and, for a hold with a reason, that. */
export function parseFlags(cell: string): { flags: string[]; held?: Held } {
  const m = HELD.exec(cell);
  if (!m) return { flags: parseList(cell) };
  const rest = `${cell.slice(0, m.index)}${m[1]}hold${cell.slice(m.index + m[0].length)}`;
  return { flags: parseList(rest), held: { date: m[2], why: (m[3] ?? "").trim() } };
}

const flagsCell = (r: Row) =>
  r.flags.length
    ? r.flags.map((f) => (f === "hold" && r.held ? `hold (${heldText(r)})` : f)).join(", ")
    : NONE;

// ---- a design review's go ------------------------------------------------------

const REVIEW = /(?:^|\s+)\[review ([0-9a-f]{12}) (s\d+) (\d{4}-\d{2}-\d{2})\]$/;

/** "0123456789ab s12 2026-12-01" for a review, else "". */
export const reviewText = (r: { review?: Review }): string =>
  r.review ? `${r.review.hash} ${r.review.id} ${r.review.date}` : "";

/** A notes cell → its notes and, at its end, a design review's go. */
export function parseNotes(cell: string): { notes: string; review?: Review } {
  const text = cell === NONE ? "" : cell;
  const m = REVIEW.exec(text);
  if (!m) return { notes: text };
  const notes = text.slice(0, m.index).trim();
  return { notes: notes === NONE ? "" : notes, review: { hash: m[1], id: m[2], date: m[3] } };
}

const notesCell = (r: Row) =>
  [escape(r.notes), r.review ? `[review ${reviewText(r)}]` : ""].filter(Boolean).join(" ") || NONE;

/**
 * The `prd set` pair that records a design verdict on its row: a go sets the
 * review (the plan text's hash, the skeptic's id, the day); findings or conflict clear it.
 */
export function reviewPair(
  record: { verdict: string; id: string },
  planText: string | null,
  today: string,
): string {
  if (record.verdict !== "go") return "review=—";
  if (planText == null) throw new BacklogError("a design go needs the plan text it judged");
  return `review=${planHash(planText)} ${record.id} ${today}`;
}

/**
 * Has the row a design review's go for this plan text? Ok only for a go whose
 * hash matches the text's.
 */
export function designReview(
  row: { review?: Review } | undefined,
  planText: string | null,
): { ok: boolean; why: string } {
  const r = row?.review;
  if (!r) return { ok: false, why: "no design review go" };
  if (planText == null) return { ok: false, why: `${r.id}'s go has no plan text to match` };
  if (planHash(planText) !== r.hash)
    return { ok: false, why: `${r.id}'s go (${r.date}) was for another plan text: the plan changed since` };
  return { ok: true, why: `${r.id} gave the plan a go on ${r.date}` };
}

const rowLine = (r: Row) =>
  `| \`${r.topic}\` | ${escape(flagsCell(r))} | ${codeList(r.after)} | ${codeList(r.hot)} | ${notesCell(r)} |`;

/** The table's lines for `rows`, in order. */
export const renderTable = (rows: Row[]): string[] => [
  `| ${HEADER.join(" | ")} |`,
  `| ${HEADER.map((h) => "-".repeat(h.length)).join(" | ")} |`,
  ...rows.map(rowLine),
];

// ---- the section in the preamble ---------------------------------------------

/** Where the section and its table sit in the preamble's lines. */
function locate(
  form: Form,
  lines: string[],
): { start: number; end: number; tableStart: number; tableEnd: number } | null {
  const start = lines.findIndex((l) => l.trim() === form.heading);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##? /.test(l));
  if (end < 0) end = lines.length;
  const tableStart = lines.findIndex((l, i) => i > start && i < end && l.trim().startsWith("|"));
  if (tableStart < 0) return { start, end, tableStart: -1, tableEnd: -1 };
  let tableEnd = tableStart;
  while (tableEnd < end && lines[tableEnd].trim().startsWith("|")) tableEnd++;
  return { start, end, tableStart, tableEnd };
}

export function parseRegistry(form: Form, preamble: string): Registry {
  const lines = preamble.replace(/\r\n/g, "\n").split("\n");
  const at = locate(form, lines);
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
  throw new BacklogError(`the "${form.heading}" table's header isn't one this tool knows: ${head.trim()}`);
}

/**
 * The preamble with the section's table replaced by `rows` (and, with
 * `intro`, the text between the heading and the table replaced by it).
 */
export function withRows(form: Form, preamble: string, rows: Row[], opts: { intro?: string } = {}): string {
  const lines = preamble.replace(/\r\n/g, "\n").split("\n");
  const at = locate(form, lines);
  if (!at || at.tableStart < 0) throw new BacklogError(`${form.backlog} has no "${form.heading}" table`);
  const before =
    opts.intro === undefined
      ? lines.slice(0, at.tableStart)
      : [...lines.slice(0, at.start + 1), "", opts.intro, ""];
  return [...before, ...renderTable(rows), ...lines.slice(at.tableEnd)].join("\n");
}

/** The registry's rows, or an error for the old prose table or none. */
export function rowsOf(form: Form, preamble: string): Row[] {
  const reg = parseRegistry(form, preamble);
  if (reg.format === "new") return reg.rows;
  if (reg.format === "old")
    throw new BacklogError(
      `the PRD table is in the old prose form (PRD | Doc | Depends on | Hot files); the tooling reads only the registry's columns (${HEADER.join(" | ")})`,
    );
  throw new BacklogError(`${form.backlog} has no "${form.heading}" table`);
}

// ---- the worked-out state --------------------------------------------------------

/**
 * plans: topics with plans/<topic>-plan.md on dev; worktrees: topics with a
 * prd/<topic> worktree; waiting: triaged items per topic; blocked: blocked items per topic.
 */
export type Facts = {
  plans: Set<string>;
  worktrees: Set<string>;
  waiting: Map<string, number>;
  blocked?: Map<string, number>;
};

/**
 * A topic's state. `done` first; then `running` (a hand start of a held topic
 * still runs, and a flagged `replan` one is left to its orchestrator); then
 * `hold`; then `draft` for a row being planned (a saved plan that isn't
 * finished: neither startable nor finished); then `replan` for a row flagged so (standing or not, its plan on dev
 * or not: it waits for its planner); then a standing topic is `planned` while
 * it has triaged items and `idle` without; any other is `planned` once its
 * plan is on dev, else `to-write`.
 */
export function stateOf(row: Row, facts: Facts): string {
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
/** Whether T is shaped as a topic. */
export const isTopic = (t: string | undefined): boolean => TOPIC.test(t ?? "");
export function checkTopic(t: string): void {
  if (!isTopic(t)) throw new BacklogError(`"${t ?? ""}" isn't a topic (lowercase letters, digits, -)`);
}

const indexOf = (form: Form, rows: Row[], topic: string): number => {
  const i = rows.findIndex((r) => r.topic === topic);
  if (i < 0) throw new BacklogError(`no PRD row "${topic}" (${form.tool.backlog} prd list --all)`);
  return i;
};

export type Position = { first: true } | { last: true } | { before: string } | { after: string };

/** `row` put into `rows` at `pos`; a new array. */
function insert(form: Form, rows: Row[], row: Row, pos: Position): Row[] {
  const out = [...rows];
  if ("first" in pos) out.unshift(row);
  else if ("last" in pos) out.push(row);
  else if ("before" in pos) out.splice(indexOf(form, out, pos.before), 0, row);
  else out.splice(indexOf(form, out, pos.after) + 1, 0, row);
  return out;
}

const localDate = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Apply "key=value" pairs (flags, after, hot: comma-separated, — or empty
 * clears; notes: text; why: a hold's reason, — clears it; review: a design
 * review's go, "<hash> <skeptic id> <date>", — clears it) to a copy of `row`.
 * `flags+=a,b` adds flags and `flags-=a,b` removes them (a retired one too), keeping the others
 * (a hold keeps `standing`). `why=` records its reason with `today`; it needs
 * the row held once the pairs are applied, or held before them: on a lift it is
 * the lift's word, kept by the caller, not the row. A hold that stays keeps its reason;
 * clearing the hold clears it. `lander` needs `standing` once the pairs are applied,
 * `builder` refuses `lander` and `slices`, and only one `on-<machine>` may stand.
 */
export function setRow(form: Form, row: Row, pairs: string[], opts: { today?: string } = {}): Row {
  const r = { ...row };
  let why: string | undefined;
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
      const bad = flags.filter((f) => !knownFlag(f) && !(op === "-" && RETIRED_FLAGS.includes(f)));
      if (bad.length) throw new BacklogError(`unknown flag ${bad.join(", ")} (flags: ${FLAG_LIST})`);
      if (op === "+") r.flags = [...new Set([...r.flags, ...flags])];
      else if (op === "-") r.flags = r.flags.filter((f) => !flags.includes(f));
      else r.flags = flags;
    } else if (key === "after") {
      const after = [...new Set(parseList(value))];
      after.forEach(checkTopic);
      if (after.includes(r.topic)) throw new BacklogError(`${r.topic} can't come after itself`);
      r.after = after;
    } else if (key === "hot")
      r.hot = liveHot([...new Set(parseList(value))], form.never); // never a never-hot path (RISA-2806, RISA-3325)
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
  if (r.flags.includes("builder") && r.flags.includes("lander"))
    throw new BacklogError(`${BUILDER_LANDER}: take one of the two flags off ${r.topic}`);
  if (r.flags.includes("builder") && r.flags.includes("slices"))
    throw new BacklogError(`${BUILDER_SLICES}: take builder or slices off ${r.topic}`);
  if (r.flags.includes("builder-codex") && r.flags.includes("builder-fable"))
    throw new BacklogError(`${BUILDER_MODELS}: take builder-codex or builder-fable off ${r.topic}`);
  const kept = r.flags.filter(isOnFlag);
  if (kept.length > 1)
    throw new BacklogError(`${r.topic} can be kept for one machine only: take one of ${kept.join(", ")} off`);
  if (!r.flags.includes("hold")) {
    // On a lift, why= is the lift's word: the caller's commit carries it, the row doesn't (RISA-1876).
    if (why && !row.flags.includes("hold"))
      throw new BacklogError(`why= is a hold's reason: ${r.topic} isn't held (add flags+=hold)`);
    delete r.held;
  } else if (why === "") delete r.held;
  else if (why !== undefined) r.held = { date: opts.today ?? localDate(), why };
  return r;
}

/** The fix topics every project may have (`risa doc filing "Which fix topic"`): each stands. A numbered one is planned. */
const STANDING_FIXES = /^fixes-(?:urgent|bug|perf|ui|tooling|nit)$/;

/**
 * A new row. A topic in `opts.archived` (the archive's rows) is taken too. A generic fix topic's
 * starts `standing`, as its plan's skeleton says it is (RISA-2701); `flags=` in PAIRS replaces that.
 */
export function addRow(
  form: Form,
  rows: Row[],
  topic: string,
  pairs: string[],
  pos: Position = { last: true },
  opts: { today?: string; archived?: string[] } = {},
): Row[] {
  checkTopic(topic);
  if (rows.some((r) => r.topic === topic)) throw new BacklogError(`there's already a PRD row "${topic}"`);
  if (opts.archived?.includes(topic))
    throw new BacklogError(
      `there's already a PRD row "${topic}" (archived in ${form.archive}): use a new topic name`,
    );
  return insert(
    form,
    rows,
    setRow(
      form,
      { topic, flags: STANDING_FIXES.test(topic) ? ["standing"] : [], after: [], hot: [], notes: "" },
      pairs,
      opts,
    ),
    pos,
  );
}

/** Whether TOPIC is an archived standing one, which `prd add` brings back. */
export const canReopen = (archived: Row[], topic: string): boolean =>
  archived.some((r) => r.topic === topic && r.flags.includes("standing"));

/**
 * An archived standing topic's row back in the live table (RISA-3593), the reverse of
 * archiveDone: put at `pos` without `done`, its other cells kept, then `pairs` applied.
 * Null when the topic isn't one to bring back (addRow then adds or refuses it).
 */
export function reopenRow(
  form: Form,
  rows: Row[],
  archived: Row[],
  topic: string,
  pairs: string[],
  pos: Position,
  opts: { today?: string } = {},
): { rows: Row[]; archived: Row[] } | null {
  if (rows.some((r) => r.topic === topic) || !canReopen(archived, topic)) return null;
  const old = archived.find((r) => r.topic === topic) as Row;
  const row = setRow(form, { ...old, flags: old.flags.filter((f) => f !== "done") }, pairs, opts);
  return { rows: insert(form, rows, row, pos), archived: archived.filter((r) => r.topic !== topic) };
}

/**
 * `opts.archived` (the archive's rows): a missing row that is an archived standing topic's
 * is refused with the way back.
 */
export function updateRow(
  form: Form,
  rows: Row[],
  topic: string,
  pairs: string[],
  opts: { today?: string; archived?: Row[] } = {},
): Row[] {
  if (!rows.some((r) => r.topic === topic) && canReopen(opts.archived ?? [], topic))
    throw new BacklogError(
      `no PRD row "${topic}": it is archived in ${form.archive}; bring it back first (${form.tool.backlog} prd add ${topic})`,
    );
  const i = indexOf(form, rows, topic);
  if (!pairs.length) throw new BacklogError("usage: prd set <topic> flags=… after=… hot=… notes=… why=…");
  return rows.map((r, j) => (j === i ? setRow(form, r, pairs, opts) : r));
}

export function moveRow(form: Form, rows: Row[], topic: string, pos: Position): Row[] {
  const row = rows[indexOf(form, rows, topic)];
  const anchor = "before" in pos ? pos.before : "after" in pos ? pos.after : null;
  if (anchor === topic) throw new BacklogError(`can't move ${topic} next to itself`);
  if (anchor !== null) indexOf(form, rows, anchor);
  return insert(
    form,
    rows.filter((r) => r !== row),
    row,
    pos,
  );
}
