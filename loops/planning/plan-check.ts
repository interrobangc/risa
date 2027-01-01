// The plan check (`check-plan.mjs --plan`, loops/check-plan.ts), before a plan's review and at a
// topic's start (anchors.ts): the budget of its slices, and the rules beside it. What runs elsewhere
// is the caller's to hand in: the running topics, their hot files spelled out as path prefixes.
//
// A plan's slice budget (`doc planner`, The plan's shape): about 4 changed
// files (a file named only as read, imported or from, cited in a parenthetical or
// said to be not changed doesn't count, RISA-1386, RISA-1452), one
// test file named by the slice's Check field, and no Check file shared by two
// slices of one wave. It only warns: an old plan without Check still passes. A
// fields line slice-fields.ts refuses (an unknown Model) is an error.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  FILE_EXT,
  NO_CHECK,
  buildText,
  isFieldsLine,
  mergedSlices,
  opusReason,
  parseFieldsLine,
  planKind,
  sliceFields,
  sliceRows,
  sliceSections,
} from "./slice-fields.ts";
import type { UnitKind } from "./slice-fields.ts";
import { planNeeds } from "./plan-needs.ts";

/** A slice's fields, those read here (slice-fields.ts's sliceFields). */
type SliceFields = {
  blockedBy: number[];
  check: string[];
  checkNew: string[];
  errors: string[];
  given: string[];
  model: string;
  opusBecause: string | null;
  repo: string | null;
  tests: string[];
};
/** A line on one of a plan's slices. */
type SliceLine = { slice: number; text: string };
/** A running topic, as the caller read it: its hot files as path prefixes, and whether it is standing (it never closes). */
export type RunningTopic = { topic: string; hot: string[]; standing?: boolean };
/** The running topics, or why they can't be read. */
export type RunningRead = { ok: true; running: RunningTopic[] } | { ok: false; error: string };

/** Build files past this many warn. */
export const BUILD_FILES = 4;

/** The distinct backticked files a text names. */
const filesIn = (text: string) => [
  ...new Set([...text.matchAll(/`([^`\s]+)`/g)].map((f) => f[1]).filter((f) => FILE_EXT.test(f))),
];

/** The distinct backticked files a slice's Build paragraph names. */
export function buildFiles(body: string) {
  return filesIn(buildText(body));
}

/** A clause telling the slice to keep away from what it names. */
const KEEP_OUT = /\bleave\b.*\balone\b|\bdon['’]t touch\b|\bstay out of\b|\bkeep out of\b|\boff-limits\b/i;

/** Where a sentence's clause ends: a joining word starting a new one (not a list's "and `b`"). */
const CLAUSE_BREAK = /,?\s+(?:and|but|then)\s+(?!`)/i;

/** A sentence's clauses, a "leave … alone" kept whole whatever joining words it holds. */
function clauses(sentence: string) {
  const parts = sentence.split(CLAUSE_BREAK);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let c = parts[i];
    const end =
      /\bleave\b/i.test(c) && !/\bleave\b.*\balone\b/i.test(c)
        ? parts.findIndex((p, j) => j > i && /\balone\b/i.test(p))
        : -1;
    if (end > i) {
      c = parts.slice(i, end + 1).join(" and ");
      i = end;
    }
    out.push(c);
  }
  return out;
}

/**
 * The files a slice's Build paragraph names as work: those named only in a
 * clause that keeps the slice away from them ("Leave `x/` alone …", to the
 * clause's end) don't count; the rest of that sentence still does (RISA-1136).
 */
export function workFiles(body: string) {
  const sentences = buildText(body).split(/(?<=[.!?])\s+/);
  return filesIn(
    sentences
      .flatMap(clauses)
      .filter((t) => !KEEP_OUT.test(t))
      .join("\n"),
  );
}

/** A clause naming its files only as context: what the work reads, imports or calls. */
const CONTEXT =
  /\b(?:imports?|imported|reads?|read|from|see|as in|like|via|calls?|unchanged|untouched|sources?|sourced|covers?|covered|already|does|did)\b/i;

/** A clause that changes what it names (it counts whole, whatever context words it holds). */
const CHANGE =
  /\b(?:adds?|added|edits?|change[sd]?|updates?|creates?|new|renames?|removes?|deletes?|drops?|replaces?|moves?|writes?|becomes|gains?|sets?|touch)\b/i;

/** A parenthetical citing where a thing comes from: "(imported from `x`)", "(`x` `f` on `y`)". */
const CITE = /\b(?:imports?|imported|from|on|in|see|uses?|via|calls?)\b/i;

/** Words before a bare "(`x`)" that make it the source of what they name: "`f` on `y` (`x`)", "`send` uses (`x`)". */
const CITE_BEFORE = /\b(?:imports?|imported|from|on|see|uses?|via|calls?|reads?)\b/i;

/** A clause saying the slice leaves a thing as it is ("the dispatcher is not changed", "leave that file alone"). */
const NOT_CHANGED = /(?:\s+(?:is|are|stays?|remains?))?\s+(?:not changed|unchanged|untouched)\b/i;
const LEAVE_THAT = /\bleave (?:that file|it|that one) alone\b/i;

/** A text with its parentheticals that only cite a file's source taken out (RISA-1452). */
function dropCitations(text: string) {
  const once = (t: string) =>
    t.replace(/\(([^()]*)\)/g, (paren, inner, at) => {
      if (!filesIn(inner).length) return paren;
      const words = inner.replace(/`[^`]*`/g, " ");
      if (CITE.test(words) && !CHANGE.test(words)) return " ";
      const bare = !inner.replace(/`[^`]*`|[\s,]|\band\b/g, "");
      const before =
        t
          .slice(0, at)
          .split(/[,;:(]/)
          .pop() ?? "";
      return bare && CITE_BEFORE.test(before.replace(/`[^`]*`/g, " ")) ? " " : paren;
    });
  // Innermost first, then the parentheticals around them.
  for (let next = once(text); next !== text; next = once(text)) text = next;
  return text;
}

/**
 * A text with its relative clauses that only cite a file taken out (RISA-1452):
 * ", which `x` sources", "as `x` does", to the next `,`, `;` or `.` outside
 * backticks, when the span has a context word and no change word.
 */
function dropRelatives(text: string) {
  return text.replace(/(?:,\s*|\s+)(?:which|that|as)\s+`[^`]*`(?:`[^`]*`|[^`,;.])*/gi, (span) => {
    const words = span.replace(/`[^`]*`/g, " ");
    return CONTEXT.test(words) && !CHANGE.test(words) ? " " : span;
  });
}

/** A name that is never a repo file: a glob, a home or absolute path, a URL (RISA-1770). */
const NOT_A_FILE = /[*?[\]{}]|^[~/]|:\/\//;

/** A clause saying the file it names is new (an untracked name counts only with one). */
const NEW_FILE = /\b(?:new|adds?|added|creates?|created)\b/i;

/**
 * The files a sentence says the slice leaves alone: the one just before "is not
 * changed" ("`x` is not changed", "the dispatcher (`x`) is not changed"), or,
 * when that's a name ("the dispatcher is not changed"), the file in its earlier
 * "the dispatcher (`x`)"; and the last one before "leave that file alone".
 */
function keptOut(sentence: string) {
  const out: string[] = [];
  for (const m of sentence.matchAll(new RegExp(NOT_CHANGED.source, "gi"))) {
    const before = sentence.slice(0, m.index).replace(/[\s)]+$/, "");
    const tick = /`([^`\s]+)`$/.exec(before);
    if (tick) {
      out.push(tick[1]);
      continue;
    }
    const name = /(?:^|[\s,:;(])(?:the |that |this )?([\w'’-]+(?: [\w'’-]+)?)$/i.exec(before)?.[1];
    if (!name) continue;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const named = new RegExp(`\\b${esc}\\s*\\(\\s*\`([^\`\\s]+)\`\\s*\\)`, "i").exec(before);
    if (named) out.push(named[1]);
  }
  const leave = LEAVE_THAT.exec(sentence);
  if (leave) {
    const last = [...sentence.slice(0, leave.index).matchAll(/`([^`\s]+)`/g)]
      .map((t) => t[1])
      .filter((f) => FILE_EXT.test(f))
      .pop();
    if (last) out.push(last);
  }
  return out.filter((f) => FILE_EXT.test(f));
}

/**
 * The files a slice's Build paragraph changes (planBudget's count): its clauses
 * (split at sentences, line breaks and `;`) less those that keep the slice away
 * from what they name (KEEP_OUT) and those that name files only as context: a
 * context word ("imports", "reads", "from") and no change word (RISA-1386). A
 * file cited in a parenthetical as a source ("(imported from `x`)", "`f` on
 * `y` (`x`)") doesn't count, nor one in a relative clause citing it (", which
 * `x` sources", "as `x` does"), nor one a sentence says is "not changed",
 * "unchanged", "untouched" or to "leave that file alone" (RISA-1452). A glob,
 * a home or absolute path and a URL never count (RISA-1770). Given `tracked`
 * (the repo's tracked paths), a name counts only if tracked, or untracked in a
 * clause with a new-file word ("new", "adds", "creates"); without it, any name.
 */
export function changedFiles(body: string, { tracked }: { tracked?: Set<string> } = {}) {
  const sentences = dropCitations(buildText(body)).split(/(?<=[.!?])\s+|\n+/);
  const out = new Set(sentences.flatMap(keptOut));
  const kept = sentences
    .flatMap((t) => dropRelatives(t).split(/;\s*/))
    .flatMap(clauses)
    .filter((t) => !KEEP_OUT.test(t) && !(CONTEXT.test(t) && !CHANGE.test(t)));
  const counts = (f: string, clause: string) =>
    !NOT_A_FILE.test(f) && !out.has(f) && (!tracked || tracked.has(f) || NEW_FILE.test(clause));
  return [...new Set(kept.flatMap((c) => filesIn(c).filter((f) => counts(f, c))))];
}

/**
 * Each unmerged slice's wave, and where it was read from: the slices' `Blocked by`
 * chains (when every one gives the field: a slice blocked by no unmerged slice is
 * wave 1, else one past its blockers'), failing that the _Status_ table's Wave
 * column (when it has a value for every one), failing that one wave of the slices
 * after the last merged one.
 * @param slices the unmerged ones
 */
export function sliceWaves(
  planText: string,
  slices: { n: number; blockedBy: number[]; given: string[] }[],
  merged: Set<number>,
): { waves: Map<number, string>; wavesFrom: string } {
  const waves = new Map<number, string>();
  if (slices.length && slices.every((s) => s.given.includes("blocked by"))) {
    const by = new Map(slices.map((s) => [s.n, s.blockedBy.filter((b) => !merged.has(b))]));
    // Memoized per slice (RISA-1224): a depth whose walk met no cycle is the same on
    // every path, so it's kept; one whose walk met a cycle depends on the path that
    // reached it, so it's worked out again each time, as before.
    const memo = new Map<number, number>();
    let cycles = 0;
    const depth = (n: number, seen = new Set<number>()): number => {
      if (seen.has(n)) {
        cycles++;
        return 1; // a cycle: stop counting
      }
      const known = memo.get(n);
      if (known !== undefined) return known;
      seen.add(n);
      const before = cycles;
      const up = (by.get(n) ?? []).filter((b) => by.has(b));
      const d = up.length ? 1 + Math.max(...up.map((b) => depth(b, new Set(seen)))) : 1;
      if (cycles === before) memo.set(n, d);
      return d;
    };
    for (const s of slices) waves.set(s.n, String(depth(s.n)));
    return { waves, wavesFrom: "waves from the slices' Blocked by chains" };
  }
  const status = new Map(sliceRows(planText).map((r) => [r.slice, r.cells.wave ?? ""]));
  if (slices.length && slices.every((s) => /\S/.test(status.get(s.n) ?? ""))) {
    for (const s of slices) waves.set(s.n, status.get(s.n) as string);
    return { waves, wavesFrom: "waves from the Status table's Wave column" };
  }
  const last = Math.max(0, ...merged);
  for (const s of slices) if (s.n > last) waves.set(s.n, "after");
  return { waves, wavesFrom: `one wave: the slices after the last merged one (${last || "none merged"})` };
}

/**
 * A plan's open slices: those not merged and, when the plan's Status table lists
 * any slice, listed there (status-trim moves a landed wave's rows out, so a slice
 * with no row has landed).
 */
function openSlices(planText: string, merged: Set<number>) {
  const listed = new Set(sliceRows(planText).map((r) => r.slice));
  return sliceSections(planText).filter(({ n }) => !merged.has(n) && (!listed.size || listed.has(n)));
}

/**
 * The rules beside the budget a draft plan is checked by before its review: an
 * open slice with no `Blocked by` field or no Build paragraph (RISA-4278), and one whose Build names a file under a
 * running topic's hot files as work (workFiles: not in a sentence keeping out of it) (`running`: the caller's, without the plan's own topic and one its row is After, which is done
 * before the plan starts; the line names that After fix, RISA-1376, but for a `standing`
 * topic, which never closes, the wave rule instead, RISA-1737). Each open slice
 * also names its model, and an Opus one proves it: an `Opus because: <test number>:
 * <evidence>` line under its fields line (opusMark, RISA-2894), and runs no
 * `vitest … -u <file>` (vitestUpdateMark, RISA-2844). Only `--plan` runs
 * these, so plans that landed before a rule keep running. A part (a builder topic's plan)
 * is held to the hot files and the `vitest … -u` rule alone: one session builds them all. Pure.
 */
export function planRules(
  planText: string,
  {
    merged = mergedSlices([planText]),
    running = [],
  }: {
    merged?: Set<number>;
    running?: RunningTopic[];
  } = {},
): SliceLine[] {
  const out = [];
  for (const { n, kind, body } of openSlices(planText, merged)) {
    const f: SliceFields = sliceFields(planText, n);
    if (kind === "slice" && !f.given.includes("blocked by"))
      out.push({ slice: n, text: "no Blocked by field (`Blocked by: none` when it waits for nothing)" });
    if (kind === "slice" && !buildText(body))
      out.push({
        slice: n,
        text: "no **Build:** paragraph, so its files can't be counted or checked against hot files",
      });
    const mark = kind === "slice" && opusMark(f);
    if (mark) out.push({ slice: n, text: mark });
    const update = vitestUpdateMark(body);
    if (update) out.push({ slice: n, text: update });
    // The Check field's files too: the slice writes its test (RISA-3654).
    for (const file of new Set([...workFiles(body), ...f.check]))
      for (const r of running) {
        const hot = r.hot.find((h) => file.startsWith(h)); // a path prefix, as the registry keeps it
        if (hot)
          out.push({
            slice: n,
            text: r.standing
              ? `names ${file}, under ${r.topic}'s hot files (${hot}), a standing topic that never closes: run this ${kind} in a wave no ${r.topic} slice edits that file, and say so under Decisions`
              : `names ${file}, under ${r.topic}'s hot files (${hot}): wait for a later wave, or, when this topic starts only after ${r.topic}, give its row after=${r.topic} and check again`,
          });
      }
  }
  return out;
}

/**
 * `vitest … -u <file>` on one line: Vitest reads the file as `-u`'s value, so the
 * run takes the whole suite and updates its snapshots (RISA-2844). A later flag
 * (`-u --run`), a placeholder (`-u <file>`, prose about the fault) or `--update` is fine.
 * The match stays within one shell command: it never crosses `&&`, `||`, `;`, `|` or a
 * line end, and never takes an operator as the file (`vitest run a.test.js -u && git diff`).
 */
const BARE_UPDATE = /\bvitest\b[^\n`&|;]*?[ \t]-u[ \t]+([^\s`<&|;-][^\s`&|;]*)/;

/**
 * A slice body's command that runs Vitest as `-u <file>`, wrong (planRules):
 * the line naming the right form, else undefined. Builders copy the plan's commands.
 * @param body a slice section's body (sliceSections)
 */
export function vitestUpdateMark(body: string): string | undefined {
  const m = BARE_UPDATE.exec(body);
  if (!m) return undefined;
  return `runs \`vitest … -u ${m[1]}\`: Vitest reads ${m[1]} as -u's value and updates the whole suite; write \`vitest run ${m[1]} --update\` (or the file before -u)`;
}

/** What the slice rules' `Opus because:` line looks like (RISA-2894). */
const OPUS_SHAPE =
  "`Opus because: <test number>: <evidence>` (the slice rules' test it fails, 1-4: the no-go area it touches, the hot file by path, the missing done referee, or the edit the plan can't spell out)";

/**
 * A slice's model mark, wrong (planRules): no Model field, or Opus with no
 * well-formed `Opus because:` line; undefined when it holds or the Model is
 * already a fields error (planBudget's). Any doubt is still Opus, written down.
 */
function opusMark(f: SliceFields): string | undefined {
  if (f.errors.some((e) => e.startsWith("Model"))) return undefined;
  if (!f.given.includes("model"))
    return `no Model field (\`Model: sonnet\` when it passes all four of the slice rules' tests, else \`Model: opus\` with ${OPUS_SHAPE})`;
  if (f.model !== "opus") return undefined;
  if (f.opusBecause === null) return `Model: opus with no ${OPUS_SHAPE} line under its fields line`;
  if (!opusReason(f.opusBecause))
    return `its \`Opus because:\` line names no test number and evidence: write ${OPUS_SHAPE}`;
  return undefined;
}

/**
 * Does a slice's fields line give `Check: none`, alone or then a parenthesised note
 * (`none (docs: pnpm format:check, …)`)? With `Tests: none` too, that is a slice with
 * no test file on purpose, not a Check naming 0 files (RISA-1467).
 * @param body a slice section's body (sliceSections)
 */
function checkIsNone(body: string) {
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!isFieldsLine(line)) return false;
    const values: Record<string, string> = parseFieldsLine(line).values;
    if ("check" in values) return NO_CHECK.test(values.check.trim());
  }
  return false;
}

/**
 * A word of a Check entry that looks like code (proseCheck): an option (`-q`), a path or
 * file (`/`, `.`), an assignment (`=`), a backtick or a shell operator (`&&`, `||`, `|`,
 * `;`, `>`).
 */
const CODE_WORD = /^-|[/.=`|;>&]/;

/**
 * Is a Check entry prose ("the land test files you touch"), neither test files nor a
 * command? Judged by shape, not by a list of commands (`pytest -q`, `go test ./...`,
 * `cargo test` are all commands): it opens with no file path (FILE_EXT, `.test.`, a `/`)
 * and no assignment (`X=1`), has at least 4 words, and none of them looks like code
 * (CODE_WORD) (RISA-2154).
 * @param entry one of sliceFields' check entries
 */
function proseCheck(entry: string) {
  const words = entry.trim().split(/\s+/);
  if (words.length < 4) return false;
  const first = words[0] as string;
  if (FILE_EXT.test(first) || first.includes(".test.") || first.includes("/") || /^\w+=/.test(first)) {
    return false;
  }
  return !words.some((w) => CODE_WORD.test(w));
}

/**
 * The budget warnings for a plan's open slices (openSlices). `errors` are the fields
 * errors sliceFields gives those slices (an unknown Model), its own messages. With
 * `tracked`, a new file two slices of one wave both create is a warning on the later
 * one, as a shared Check file is: their second merge hits an add/add conflict (RISA-3722).
 * A plan of parts has no budget, only its fields errors.
 * @param opts the merged slices (default: the plan's
 *   own tables) and the repo's tracked paths (changedFiles: without them, any name counts)
 */
export function planBudget(
  planText: string,
  { merged = mergedSlices([planText]), tracked }: { merged?: Set<number>; tracked?: Set<string> } = {},
): { warnings: SliceLine[]; errors: SliceLine[]; wavesFrom: string } {
  const warnings: SliceLine[] = [];
  const errors: SliceLine[] = [];
  const slices = [];
  for (const { n, kind, body } of openSlices(planText, merged)) {
    const f: SliceFields = sliceFields(planText, n);
    for (const text of f.errors) errors.push({ slice: n, text });
    if (kind === "part") continue;
    const files = changedFiles(body, { tracked });
    const prose = f.check.some(proseCheck);
    // The files the slice creates: its untracked Build names (kept only in a new-file clause)
    // and its Check files marked (new). A side repo's slice names that repo's files.
    const creates =
      tracked && !f.repo ? [...new Set([...files.filter((x) => !tracked.has(x)), ...f.checkNew])] : [];
    slices.push({ n, blockedBy: f.blockedBy, given: f.given, check: f.check, creates });
    if (files.length > BUILD_FILES)
      warnings.push({
        slice: n,
        text: `Build changes ${files.length} files (budget: about ${BUILD_FILES}): split it`,
      });
    // A side repo's slice (Repo: side) names that repo's files: the home list doesn't describe them.
    if (tracked && !f.repo && !prose)
      for (const file of f.check) {
        // A file with arguments ("a.test.mjs -t name") or a command is not a path to look up.
        if (/\s/.test(file) || NOT_A_FILE.test(file)) continue;
        if (tracked.has(file) || f.checkNew.includes(file) || files.includes(file)) continue;
        const base = basename(file);
        const twin = [...tracked].find((t) => basename(t) === base);
        warnings.push({
          slice: n,
          text: `Check names ${file}, which the repo doesn't track${twin ? ` (${twin} does)` : ""}: fix the path, or mark it (new)`,
        });
      }
    if (!f.given.includes("check")) warnings.push({ slice: n, text: "no Check field (its one test file)" });
    else if (prose)
      warnings.push({
        slice: n,
        text: "Check is prose, neither test files nor a command: name the test file (or Check: none)",
      });
    else if (f.check.length !== 1 && !(checkIsNone(body) && !f.tests.length))
      warnings.push({ slice: n, text: `Check names ${f.check.length} test files, not one` });
  }
  const { waves, wavesFrom } = sliceWaves(planText, slices, merged);
  const named = new Map<string, number[]>();
  for (const s of slices) {
    if (!waves.has(s.n)) continue;
    for (const file of s.check) {
      const key = `${waves.get(s.n)}\0${file}`;
      named.set(key, [...(named.get(key) ?? []), s.n]);
    }
  }
  for (const [key, ns] of named)
    if (ns.length > 1)
      warnings.push({
        slice: ns.at(-1) as number,
        text: `shares its Check file ${key.split("\0")[1]} with slice ${ns.slice(0, -1).join(", ")} in one wave`,
      });
  const created = new Map<string, number[]>();
  for (const s of slices) {
    if (!waves.has(s.n)) continue;
    for (const file of s.creates) {
      const key = `${waves.get(s.n)}\0${file}`;
      created.set(key, [...(created.get(key) ?? []), s.n]);
    }
  }
  for (const [key, ns] of created)
    if (ns.length > 1)
      warnings.push({
        slice: ns.at(-1) as number,
        text: `creates ${key.split("\0")[1]}, which slice ${ns.slice(0, -1).join(", ")} also creates in one wave: the second merge hits an add/add conflict; give the file to one slice and have the other import it, or put them in different waves`,
      });
  return { warnings, errors, wavesFrom };
}

/** One of planBudget's errors as a line: `error: slice <n>: <text>`, or `part <n>` by the plan's KIND (check-plan --plan, anchors.ts). */
export function fieldsErrorLine(e: SliceLine, kind: UnitKind = "slice") {
  return `error: ${kind} ${e.slice}: ${e.text}`;
}

/**
 * The checkout a plan FILE is read against: its own git top level, else (a draft under
 * $TMPDIR, in no checkout) the caller's, process.cwd() (RISA-2853, RISA-3292).
 */
function planRepo(file: string) {
  const top = spawnSync("git", ["-C", dirname(file), "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return top.status === 0 ? top.stdout.trim() : process.cwd();
}

/** The tracked paths of the repo at REPO (planRepo; planBudget's tree), or an error. */
function planTracked(repo: string): { ok: true; tracked: Set<string> } | { ok: false; error: string } {
  const top = spawnSync("git", ["-C", repo, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) return { ok: false, error: top.stderr.trim() || "not in a git checkout" };
  const ls = spawnSync("git", ["-C", top.stdout.trim(), "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (ls.status !== 0) return { ok: false, error: ls.stderr.trim() || `git ls-files exited ${ls.status}` };
  return { ok: true, tracked: new Set<string>(ls.stdout.split("\0").filter(Boolean)) };
}

/**
 * `--plan <file>`: a line on stderr per budget warning, rule broken (planRules)
 * and fields error, then how the waves were read; exit 1 on any. The running
 * topics (RUNNINGTOPICS, the caller's read) are read in the plan's own checkout, or the caller's for a plan in none
 * (planRepo); when they can't be, a note says so, the other rules still run, and
 * the unread check counts as one to fix (`hot files unchecked` when it is the only
 * one, never `plan ok`, RISA-2853); so with the repo's tracked files (the budget's
 * tree): unread, the budget counts every named file. A plan of parts ends with how many
 * parts were checked; a plan with neither slices nor parts exits 1: it checked nothing.
 */
export function planCli(file: string, runningTopics: (repo: string, own: string) => RunningRead) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    console.error(`check-plan: can't read ${file} (${e instanceof Error ? e.message : e})`);
    process.exit(2);
  }
  if (!sliceSections(text).length) {
    console.log("nothing checked: the plan has no Slice <n> or Part <n> section");
    process.exit(1);
  }
  const kind = planKind(text);
  const history = file.replace(/-plan\.md$/, "-history.md");
  let historyText = "";
  if (history !== file)
    try {
      historyText = readFileSync(history, "utf8");
    } catch {
      // fallback: no history yet
    }
  const merged = mergedSlices([text, historyText]);
  const repo = planRepo(file);
  const tree = planTracked(repo);
  if (tree.ok === false)
    console.error(`note: the budget counted every named file, the repo's files unread (${tree.error})`);
  const { warnings, errors, wavesFrom } = planBudget(text, {
    merged,
    tracked: tree.ok ? tree.tracked : undefined,
  });
  const own = basename(file).replace(/-plan\.md$/, "");
  const hot = runningTopics(repo, own);
  if (hot.ok === false) console.error(`note: the running topics' hot files weren't checked (${hot.error})`);
  const flagged = [...warnings, ...planRules(text, { merged, running: hot.ok ? hot.running : [] })].sort(
    (a, b) => a.slice - b.slice,
  );
  for (const w of flagged) console.error(`${kind} ${w.slice}: ${w.text}`);
  for (const e of errors) console.error(fieldsErrorLine(e, kind));
  // Its landing refuses a plan without the line (RISA-6299).
  const needs = planNeeds(text);
  if (needs.ok === false) console.error(`needs: ${needs.why}`);
  const count = flagged.length + errors.length + (needs.ok ? 0 : 1) + (hot.ok ? 0 : 1);
  const verdict = count === 1 && !hot.ok ? "hot files unchecked" : count ? `${count} to fix` : "plan ok";
  const parts = openSlices(text, merged).length;
  console.log(
    `${verdict}; ${kind === "part" ? `${parts} open part${parts === 1 ? "" : "s"} checked` : wavesFrom}`,
  );
  if (count) process.exit(1);
}
