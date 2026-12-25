#!/usr/bin/env node
// A slice's fields from its plan: the line under a slice heading such as
//
//   ## Slice 3: Backlog write safety
//
//   Stack: no · Reads: docs/loops.md, docs/domain/sync.md · Tests: unit, e2e:invites
//
// Fields are separated by "·", ";" or "|"; names are case-insensitive. A part
// after a ";" that isn't a known `Name: value` joins the field before it, so a
// Reads value may hold a ";" (RISA-2335); after "·" or "|" it warns. A missing
// field gets its default (no stack, nothing extra to read, no tests named) and a
// warning, as does a malformed one. An optional `Blocked by: slice 3` (or `3`,
// `1, 2`, `none`) names the slices this one waits for (a `Blocks:`, its other end, is
// taken and read by nothing), and an optional
// `Check: loops/x.test.mjs` the one test file the slice's narrow check runs,
// (a Check of `none`, or `none` then a parenthesised note, as
// `none (Markdown only: pnpm format:check, …)`, names no check: RISA-1176;
// an entry's trailing parenthesised note, as `a.test.mjs (new)`, is dropped,
// and one pair of backticks around the value or an entry, RISA-1987),
// and an optional `Model: opus|sonnet` the model its agent runs on (opus when
// left out; any other model is an error, and the command exits 1); leaving any
// of them out is fine here (plan-check.ts's planBudget warns on a missing
// Check). An optional `Repo: <project name>` names the configured project
// whose code the slice changes (left out, the topic's own repo): a
// lowercase slug, else an error as a bad Model. (`doc planner`.) The first line
// after the fields line(s) may be `Opus because: <test number>: <evidence>`, the
// slice rules' test an Opus slice fails and the proof (opusReason; check-plan.mjs
// planRules refuses an Opus slice without it, RISA-2894).
//
//   node slice-fields.ts <n> [plan-file]   (the plan on stdin when no file)
//     prints "Stack: …", "Reads: …", "Tests: …" and "Model: …" (and "Repo: …"
//     when the slice gives one), warnings on stderr
//   node slice-fields.ts <n> [plan-file] --get stack|reads|tests|check|model|repo|build
//     prints one field's value only (stack: yes or no; model: opus or sonnet;
//     repo: the name, or an empty line; build: the body's **Build** paragraph,
//     sliceBuild, or an empty line)
// A slice's body is also read for line-number anchors (`file.mjs ~158`,
// `:231`), which go stale on hot files: `lineAnchors` finds them, and
// `anchors` (anchors.ts) warns on each.
import { readFileSync } from "node:fs";
import { fenceReader, headingsOf } from "../shared/headings.ts";
import { isMain } from "../shared/is-main.mjs";
import { wholeMarks } from "../shared/slice-subjects.ts";

export const FIELDS = ["stack", "reads", "tests"];
/** Known fields a slice may leave out without a warning. */
export const OPTIONAL_FIELDS = ["blocked by", "blocks", "check", "model", "repo"];
/** The models a slice may run on, the default first (haiku is a helper's, never a slice's). */
export const MODELS = ["opus", "sonnet"];
/** What `--get` prints. */
const GETS: string[] = [...FIELDS, "check", "model", "repo", "build"];
/** A Repo value: a project config's `name`, a lowercase slug. */
export const REPO_NAME = /^[a-z0-9][a-z0-9-]*$/;
const KNOWN = [...FIELDS, ...OPTIONAL_FIELDS];
/** The heading of a plan's _Status_ (status.ts reads what is under it). */
export const STATUS_HEADING = /^##\s+Status\s*$/;
/** What a plan is cut into: slices, or a builder topic's parts (a plan holds one kind). */
export type UnitKind = "slice" | "part";
const HEADINGS: Record<UnitKind, RegExp> = {
  slice: /^#{2,4}\s+Slice\s+(\d+)\b/i,
  part: /^#{2,4}\s+Part\s+(\d+)\b/i,
};
const FIELD = /^([A-Za-z]+(?:\s+[A-Za-z]+)*)\s*:\s*(.*)$/;
const fieldName = (raw: string) => raw.toLowerCase().replace(/\s+/g, " ");
/** The line under the fields line(s) giving an Opus slice's reason (RISA-2894). */
const OPUS_BECAUSE = /^\**Opus because:\**\s*(.*)$/i;

/**
 * An `Opus because:` value read as the slice rules' tests it fails (1-4, one or a
 * comma list) and its evidence: "4: touches `loops/land.mjs`, a hot file" →
 * { tests: [4], evidence: "touches …" }; null when it isn't in that shape.
 */
export function opusReason(value: string): { tests: number[]; evidence: string } | null {
  const m = /^((?:[1-4]\s*,\s*)*[1-4])\s*:\s*(\S.*)$/s.exec(value.trim());
  if (!m) return null;
  return { tests: m[1]!.split(",").map((t) => Number(t.trim())), evidence: m[2]!.trim() };
}
/** A Check of `none`, alone or with a parenthesised note: no check (RISA-1176). */
export const NO_CHECK = /^none(?:\s*\(.*\))?$/is;

/** Split on commas outside parentheses: "a (b, c), d" → ["a (b, c)", "d"]. */
export function splitList(text: string) {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== "none");
}

/**
 * An entry without its trailing parenthesised note, after a space, when what's
 * left is one token (a file path) or one code span: "a.test.mjs (new)" →
 * "a.test.mjs", "`pnpm x` (fixture)" → "`pnpm x`" (RISA-1987); a command, as
 * "pnpm x && (pnpm y)", stays whole, its subshell runs (RISA-1176).
 */
export function stripNote(entry: string) {
  const whole = entry.trim();
  let s = whole;
  while (s.endsWith(")")) {
    let depth = 0;
    let i = s.length - 1;
    for (; i >= 0; i--) {
      if (s[i] === ")") depth++;
      if (s[i] === "(" && --depth === 0) break;
    }
    if (i <= 0 || !/\s/.test(s[i - 1]!)) break;
    s = s.slice(0, i).trim();
  }
  return /^\S+$/.test(s) || /^`[^`]+`$/.test(s) ? s : whole;
}

/**
 * A value without one pair of surrounding Markdown backticks, when they are its
 * only ones: "`pnpm x`" → "pnpm x"; inner backticks stay. check-hook.sh evals a
 * command Check, and bash would run a backticked one's output (RISA-1987).
 */
export function unquote(value: string) {
  const s = value.trim();
  return /^`[^`]+`$/.test(s) ? s.slice(1, -1).trim() : s;
}

/** Is this line a fields line (it starts with a known field name and a colon)? */
export function isFieldsLine(line: string) {
  const m = FIELD.exec(line.trim());
  return !!m && KNOWN.includes(fieldName(m[1]!));
}

/**
 * Parse one fields line. Returns the raw values found (lowercased names) and
 * warnings for unknown names and repeats.
 */
export function parseFieldsLine(line: string) {
  const values: Record<string, string> = {};
  const warnings: string[] = [];
  // Parts alternate with their separators: [part, sep, part, sep, …].
  const pieces = line.trim().split(/\s*([·;|])\s*/);
  /** The field the last part set, which a part after ";" may continue. */
  let last: string | null = null;
  for (let i = 0; i < pieces.length; i += 2) {
    const part = pieces[i];
    if (!part) continue;
    const m = FIELD.exec(part);
    const name = m ? fieldName(m[1]!) : null;
    if ((!name || !KNOWN.includes(name)) && pieces[i - 1] === ";" && last) {
      values[last] += `; ${part}`;
      continue;
    }
    last = null;
    if (!m || name === null) warnings.push(`can't read "${part}" (expected Name: value)`);
    else if (!KNOWN.includes(name)) warnings.push(`unknown field "${m[1]}"`);
    else if (name in values) warnings.push(`${m[1]} is given twice; using the first`);
    else {
      values[name] = m[2]!.trim();
      last = name;
    }
  }
  return { values, warnings };
}

export type SliceFields = {
  found: boolean;
  stack: boolean;
  reads: string[];
  readsText: string;
  tests: string[];
  blockedBy: number[];
  check: string[];
  checkNew: string[];
  model: "opus" | "sonnet";
  repo: string | null;
  opusBecause: string | null;
  given: string[];
  missing: string[];
  warnings: string[];
  errors: string[];
};

/**
 * The fields of slice `n` in a plan's text (part `n` in a plan of parts, where a Repo is an error).
 * `opusBecause` is the `Opus because:` line's value (the first line after the fields
 * line(s)), null when there is none.
 * `given` names the fields the slice's fields line gives (lowercased).
 * `found` is false when the plan has no such slice heading. Defaults apply to
 * anything missing or malformed, and each such case adds a warning; an
 * unknown Model, or a Repo that isn't a lowercase slug, is an error instead
 * (the model stays opus; the repo null).
 */
export function sliceFields(planText: string, n: string | number): SliceFields {
  const lines = planText.split(/\r?\n/);
  const result: SliceFields = {
    found: false,
    stack: false,
    reads: [],
    readsText: "",
    tests: [],
    blockedBy: [],
    check: [],
    checkNew: [],
    model: MODELS[0] as SliceFields["model"],
    repo: null,
    opusBecause: null,
    given: [],
    missing: [],
    warnings: [],
    errors: [],
  };
  const heads = headingsOf(lines);
  const kind = planKind(planText);
  const at = lines.findIndex((l, i) => {
    const m = heads[i] && HEADINGS[kind].exec(l);
    return !!m && Number(m[1]) === Number(n);
  });
  if (at < 0) {
    result.missing = [...FIELDS];
    result.warnings.push(`no "${kind === "part" ? "Part" : "Slice"} ${n}" heading in the plan`);
    return result;
  }
  result.found = true;

  // The fields line(s): the first non-blank lines under the heading that start
  // with a field name. Anything else ends the search.
  const values: Record<string, string> = {};
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (!isFieldsLine(line)) {
      const because = OPUS_BECAUSE.exec(line.trim());
      if (because) result.opusBecause = because[1]!.trim();
      break;
    }
    const parsed = parseFieldsLine(line);
    result.warnings.push(...parsed.warnings);
    for (const [k, v] of Object.entries(parsed.values)) if (!(k in values)) values[k] = v;
  }

  if ("stack" in values) {
    // "yes (needs the hub)": the note dropped, as Check and Blocked by do (RISA-3451).
    const v = stripNote(values.stack!).toLowerCase();
    if (v === "yes" || v === "no") result.stack = v === "yes";
    else result.warnings.push(`Stack must be yes or no, not "${values.stack}"; using no`);
  }
  if ("reads" in values) {
    result.readsText = values.reads!;
    result.reads = splitList(values.reads!);
  }
  if ("tests" in values) {
    result.tests = splitList(values.tests!);
    // "Tests: none" reads as no tests, as written; only a blank value warns (RISA-1952).
    if (!values.tests!.trim()) result.warnings.push("Tests is empty");
  }
  if ("blocked by" in values) {
    for (const item of splitList(values["blocked by"]!)) {
      const m = /^(?:slices?\s+)?(\d+)$/i.exec(item);
      if (m) result.blockedBy.push(Number(m[1]));
      // "none (slice 3 landed another way)": no blocker, as a Check of none (RISA-3311).
      else if (!/^nothing$/i.test(item) && !NO_CHECK.test(item))
        result.warnings.push(`Blocked by takes slice numbers, not "${item}"`);
    }
  }
  if ("check" in values && !NO_CHECK.test(values.check!.trim())) {
    const entries = splitList(unquote(values.check!))
      .map((s) => ({ file: unquote(stripNote(s)), isNew: /\(new\)\s*$/i.test(s.trim()) }))
      .filter((e) => e.file && e.file.toLowerCase() !== "none");
    result.check = entries.map((e) => e.file);
    // The entries marked "(new)": the slice makes them, so the repo needn't track them (RISA-3641).
    result.checkNew = entries.filter((e) => e.isNew).map((e) => e.file);
  }
  if ("model" in values) {
    const v = values.model!.toLowerCase();
    if (MODELS.includes(v)) result.model = v as SliceFields["model"];
    else result.errors.push(`Model must be ${MODELS.join(" or ")}, not "${values.model}"`);
  }
  if ("repo" in values) {
    if (kind === "part") result.errors.push("a plan of parts is for one repo: no Repo field in a part");
    else if (REPO_NAME.test(values.repo!)) result.repo = values.repo!;
    else
      result.errors.push(
        `Repo must be a project's name (lowercase letters, digits and -), not "${values.repo}"`,
      );
  }
  result.given = Object.keys(values);
  result.missing = FIELDS.filter((f) => !(f in values));
  for (const f of result.missing) result.warnings.push(`no ${f[0].toUpperCase()}${f.slice(1)} field`);
  return result;
}

const EXTS = "mjs|cjs|js|jsx|ts|tsx|mts|cts|md|mdx|json|jsonc|ya?ml|sh|bash|sql|css|html|txt|toml|svg|png";
/** A backticked word ending in one of these extensions names a file (anchors.ts too). */
export const FILE_EXT = new RegExp(`\\.(?:${EXTS})$`);
const FILE_WORD = `[\\w./-]*\\.(?:${EXTS})\\b`;
/** A file name, maybe backticked, then ~158, :231, line 158 or #L158. */
const ANCHOR_AFTER_FILE = new RegExp(
  `(${FILE_WORD})\`?(?:\\s*~\\s*\\d+|:\\d+|#L\\d+|,?\\s+(?:at\\s+|near\\s+)?lines?\\s+~?\\d+)`,
  "g",
);
/** A code span that is only a line number: `~158`, `:231`, `L158`, `line 158`. */
const ANCHOR_SPAN = /`(?:~\s*\d+|:\d+(?:-\d+)?|L\d+|lines?\s+\d+)`/g;

/**
 * The line-number anchors in a slice's text (`file.mjs ~158`, `` `:231` ``,
 * `file.mjs line 40`), as written. A plain number in prose (`~120k`, `3 files`)
 * is not one.
 */
export function lineAnchors(text: string) {
  const found: { at: number; text: string }[] = [];
  for (const re of [ANCHOR_AFTER_FILE, ANCHOR_SPAN])
    for (const m of text.matchAll(re)) found.push({ at: m.index, text: m[0] });
  return found.sort((a, b) => a.at - b.at).map((f) => f.text);
}

/** The kind the first Slice or Part table of a plan's _Status_ is headed, or null with none. */
function statusKind(lines: string[], heads: ReturnType<typeof headingsOf>): UnitKind | null {
  const from = lines.findIndex((l, i) => heads[i] && STATUS_HEADING.test(l));
  if (from < 0) return null;
  for (let i = from + 1; i < lines.length && !(heads[i] && heads[i]!.level <= 2); i++) {
    const head = /^\s*\|\s*(slice|part)\s*\|/i.exec(lines[i]!);
    if (head) return head[1]!.toLowerCase() as UnitKind;
  }
  return null;
}

/**
 * What a plan is cut into: `part` when it has a `Part <n>` heading and no `Slice <n>`
 * one (a builder topic's plan), else `slice`. With both (a fix topic's, whose landed slices'
 * sections stayed when a builder took over), its _Status_ table's kind (RISA-4722). A fenced
 * line is no heading.
 */
export function planKind(planText: string): UnitKind {
  const lines = planText.split(/\r?\n/);
  const heads = headingsOf(lines);
  const has = (kind: UnitKind) => lines.some((l, i) => heads[i] && HEADINGS[kind].test(l));
  if (!has("part")) return "slice";
  return has("slice") ? (statusKind(lines, heads) ?? "slice") : "part";
}

/**
 * Each slice's, or in a plan of parts each part's, heading number and body (the heading to
 * the next heading of its level or above), in plan order, with its `kind` (planKind). A
 * fenced line is no heading (RISA-2754).
 */
export function sliceSections(planText: string) {
  const lines = planText.split(/\r?\n/);
  const heads = headingsOf(lines);
  const kind = planKind(planText);
  const out: { n: number; kind: UnitKind; heading: string; body: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = heads[i];
    const m = head && HEADINGS[kind].exec(lines[i]!);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !(heads[j] && heads[j]!.level <= head!.level)) j++;
    out.push({ n: Number(m[1]), kind, heading: lines[i]!, body: lines.slice(i + 1, j).join("\n") });
    i = j - 1;
  }
  return out;
}

const BUILD = /^(?:\*\*(?:What to )?build\b|(?:What to )?build:)/i;
const AFTER_BUILD = /^(?:\*\*[^*]+:\*\*|acceptance(?: criteria)?:|#)/i;

/**
 * The Build (or What to build) paragraph of a slice's BODY, its label bold or plain (RISA-4278): to the
 * next bold label, `Acceptance criteria:` or heading. Empty when it has none. A fenced line ends nothing
 * (RISA-5348).
 */
export function buildText(body: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => BUILD.test(l));
  if (start < 0) return "";
  const inFence = fenceReader();
  const fenced = lines.map((l) => inFence(l));
  let end = start + 1;
  while (end < lines.length && (fenced[end] || !AFTER_BUILD.test(lines[end]!))) end++;
  return lines.slice(start, end).join("\n").trim();
}

/**
 * Slice N's Build text (buildText).
 * check-hook.sh reads it for the quarantine ids the slice fixes (RISA-3054).
 */
export function sliceBuild(planText: string, n: string | number) {
  const section = sliceSections(planText).find((s) => s.n === Number(n));
  return section ? buildText(section.body) : "";
}

const SHA = /\b[0-9a-f]{7,40}\b/;
const DONE_STATE = /^\s*(?:merged|landed|done)\b/i;

/**
 * The rows of a plan's (or its history's) tables that have a Slice column (a Part one in a
 * plan of parts), each as { slice, cells } with cells keyed by the lowercased column name.
 */
export function sliceRows(text: string) {
  const kind = planKind(text);
  const rows: { slice: number; cells: Record<string, string> }[] = [];
  let cols: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) {
      cols = null;
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
    if (!cols) {
      cols = cells.map((c) => c.toLowerCase());
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    // The cell's leading number: a bare `3` or a numbered `3. Name` (RISA-4041).
    const slice = /^\d+/.exec(cells[cols.indexOf(kind)] ?? "");
    if (!slice) continue;
    rows.push({
      slice: Number(slice[0]),
      cells: Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? ""])),
    });
  }
  return rows;
}

/** The numbers of the backlog ids a text names (`RISA-9`, a former `B-9`: both 9). */
const itemNumbers = (text: string) =>
  [...text.matchAll(/\b[A-Z][A-Z0-9]*-(\d+)\b/g)].map((m) => Number(m[1]));

/** The parts of a plan of parts whose _Status_ row says `landed`: the trunk has them (a `done` one is only committed). */
export const landedParts = (planText: string): Set<number> =>
  new Set(
    planKind(planText) === "part"
      ? sliceRows(planText)
          .filter((r) => /^\W*landed\b/i.test(r.cells.state ?? ""))
          .map((r) => r.slice)
      : [],
  );

/**
 * The slice numbers a plan's (or its history's) tables mark merged (anchors.ts,
 * check-plan.mjs), and, given `subjects` (`git log --format=%s` of the checked ref,
 * one per line) and `topic`, every slice a subject scoped to that topic names
 * (`feat(<topic>): … (slice 3, RISA-9)`): a plan trimmed with no history file
 * still knows its merged slices (RISA-1128). A subject naming items counts only
 * for a slice whose row or body names one of them, or none (numbers restart).
 */
export function mergedSlices(
  texts: string[],
  { subjects = "", topic = "" }: { subjects?: string; topic?: string } = {},
) {
  const merged = new Set<number>();
  for (const text of texts)
    for (const { slice, cells } of sliceRows(text)) {
      // A part's state alone says it is done: its Merge may name a commit of unfinished work.
      const merge = planKind(text) === "slice" && Object.keys(cells).find((c) => c.startsWith("merge"));
      if ((merge && SHA.test(cells[merge])) || DONE_STATE.test(cells.state ?? "")) merged.add(slice);
    }
  if (!topic) return merged;
  // A topic's slice numbers restart with a new plan (the old run's subjects
  // stay in history), so a subject that names items counts only for a slice
  // whose row or body names one of them, or names none.
  const ids = new Map<number, Set<number>>();
  const addIds = (n: number, text: string) => {
    const set = ids.get(n) ?? new Set<number>();
    for (const id of itemNumbers(text)) set.add(id);
    ids.set(n, set);
  };
  for (const text of texts) {
    for (const { slice, cells } of sliceRows(text)) addIds(slice, Object.values(cells).join(" "));
    for (const { n, heading, body } of sliceSections(text)) addIds(n, `${heading}\n${body}`);
  }
  for (const line of subjects.split(/\r?\n/)) {
    for (const { n, text } of wholeMarks(line, topic)) {
      const named = itemNumbers(text);
      const known = ids.get(n);
      if (!named.length || !known?.size || named.some((id) => known.has(id))) merged.add(n);
    }
  }
  return merged;
}

/** The four lines prompt.sh prints, and a fifth, Repo, only when the slice gives one. */
export function formatFields(f: SliceFields) {
  return [
    `Stack: ${f.stack ? "yes" : "no"}`,
    `Reads: ${f.readsText || "nothing besides AGENTS.md"}`,
    `Tests: ${f.tests.length ? f.tests.join(", ") : "none named"}`,
    `Model: ${f.model}`,
    ...(f.repo ? [`Repo: ${f.repo}`] : []),
  ].join("\n");
}

function main(argv: string[]) {
  const args = [...argv];
  let get: string | undefined;
  const gi = args.indexOf("--get");
  if (gi >= 0) {
    get = args[gi + 1] ?? "";
    args.splice(gi, 2);
    if (!GETS.includes(get)) {
      process.stderr.write(`--get takes ${GETS.join(", ")}\n`);
      return 2;
    }
  }
  const [n, file] = args;
  if (!n || !/^\d+$/.test(n)) {
    process.stderr.write(`usage: slice-fields.ts <n> [plan-file] [--get ${GETS.join("|")}]\n`);
    return 2;
  }
  const text = readFileSync(file ?? 0, "utf8");
  const f = sliceFields(text, n);
  for (const w of f.warnings) process.stderr.write(`warning: slice ${n}: ${w}\n`);
  for (const e of f.errors) process.stderr.write(`error: slice ${n}: ${e}\n`);
  if (f.errors.length) return 1;
  if (get === "stack") process.stdout.write(`${f.stack ? "yes" : "no"}\n`);
  else if (get === "reads") process.stdout.write(`${f.readsText}\n`);
  else if (get === "tests") process.stdout.write(`${f.tests.join(", ")}\n`);
  else if (get === "check") process.stdout.write(`${f.check.join(", ")}\n`);
  else if (get === "model") process.stdout.write(`${f.model}\n`);
  else if (get === "repo") process.stdout.write(`${f.repo ?? ""}\n`);
  else if (get === "build") process.stdout.write(`${sliceBuild(text, n)}\n`);
  else process.stdout.write(`${formatFields(f)}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
