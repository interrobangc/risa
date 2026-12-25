#!/usr/bin/env node
// anchors: a plan's file and symbol anchors, checked against the base
// before the first slice starts (B-874). A plan written ahead of its PRD names
// files and functions that may have moved since; the orchestrator runs this at
// PRD start and fixes the plan's misses (`doc orchestrator`).
//
//   node anchors.ts <topic> [--base <ref>] [--repo <dir>] [--plans <dir>]
//     For every slice not yet merged (its row in the plan's or history's
//     tables has a merge SHA, or a State of merged, landed or done, or a
//     commit subject on <ref> scoped to <topic> names it: `(slice 3, …)`):
//       - each backticked repo path in its body exists on <ref> (default dev,
//         else origin/dev): a word with a file extension (`slice-fields.ts`;
//         a bare name or a path's tail, `commands/new.sh`, matches any file it
//         ends), or one with a slash whose first part is a top-level entry
//         (`loops/`);
//       - each backticked symbol beside a path (`path` `fn`, `path` (`fn`),
//         `path`: `fn`, `fn2`, `path`'s `fn`) is found in that file (a plain
//         text search). Only these adjacent forms: a word between them ("`x.mjs`
//         skips anything under `node_modules`") makes the second a prose word,
//         no symbol of the path (RISA-3075).
//     A path the slice creates is marked so: "a new `x.mjs`", "adds `x.mjs`",
//     "`x.mjs` (new)", "`x.mjs`, new;" (not ", new `fn`"); so is one its code
//     writes or makes ("writes `landed.json`", "makes `x.json`", or "`x.json` …
//     under `<main>/.loops/`", a placeholder or runtime directory, RISA-1428),
//     or one it moves, renames, splits, extracts, copies or relocates into
//     ("move `a.mjs` to `b/a.mjs`", "split `a.mjs` into `a1.mjs` and `a2.mjs`",
//     "`b.mjs` (moved from `a.mjs`)", "`b.mjs`, extracted from": the source
//     stays checked; a bare "to" with no moving word makes nothing new, RISA-2330),
//     and with it every mention of that path in the slice; so is a file its
//     Check field names (either path ending the other at a `/`: its own new
//     test, RISA-1387) and one an earlier unmerged slice of the plan creates
//     (plan order, or a slice its Blocked by names, followed through theirs, a
//     cycle ignored, RISA-1923; a bare name matches a path it ends, and either
//     way round), with every symbol in it. A symbol missing from an existing
//     file passes when such an earlier unmerged slice's body backticks its name
//     (that slice likely adds it). A path on a line saying it lies in another
//     repo ("another repo", "other repo", "a clone", "the clone", "workspace
//     clone", also with 's: RISA-1982, RISA-1986) or is made up for a test
//     ("fictional", "made-up", "invented", "sample", "fixture path": RISA-2054)
//     is not checked, nor a relative span there a warning: it prints as "not
//     checked (another repo)" or "(fictional)", one line a slice; the marker
//     holds for its own line only. Placeholders (`<topic>`, `*`), words
//     with spaces and bare dotfile names (`.claude.json`: a home or machine
//     file as often as the repo's) are not anchors, nor is a word after a
//     comma beside a path ("`package.json` version, `pid`"), nor one after a
//     clause's conjunction ("`a.json`, and `UPDATED` contains", RISA-1387).
//     A path starting `../` or `./` is relative to a module: it resolves against
//     the directory of the nearest backticked repo path with a slash before it in
//     the slice body (a file's folder, or a folder itself: `loops/backlog/`), and
//     is checked as that path, a miss naming it resolved; with no such path
//     before it, or one that climbs above the repo, it is a warning (its base
//     can't be pinned), never a repo-root path (RISA-2161). Missing there, it is
//     tried against each earlier such path's folder, newest first, and counts as
//     the first that exists (its symbols checked there); a miss still names the
//     nearest resolution (RISA-2641).
//     A symbol after a moving preposition ("`x.mjs` off `checkJsSkip`": from,
//     to, into, out of) is no symbol of that path, a word lying between them;
//     one missing from its file passes when `tsconfig.json` on <ref> holds it
//     (a config key, RISA-2161); a slice merely naming `tsconfig.json` exempts
//     nothing else. Line-number
//     anchors (`file.mjs ~158`) are warnings (slice-fields.ts lineAnchors):
//     name the function instead.
//     Also each backticked identifier not beside a path, when code-shaped
//     (camelCase, snake_case, a call `fn()` or a dotted name, its last name at
//     least 4 characters), is looked for as a word anywhere in <ref>'s tree
//     (outside the plans directory, `git grep -w`): one found nowhere is a
//     warning, likely removed or renamed (RISA-1447); one that is a file's
//     stem (its basename cut at the first dot) counts as found (RISA-1750).
//     Not one after an adding
//     word ("add `newThing`"), one an earlier slice of the plan names, or one in
//     the slice's own Check field.
//     A name the slice says it adds is neither a symbol miss nor loose, at every
//     mention in the slice: one up to 40 characters after an adding word (new,
//     add, gains, defines, …; no preposition between: "add a check to `fn`"
//     reads `fn`) and the list after it ("new columns `a`, `b` on `x.ts`",
//     "`x.ts`: add `a`, `b`", "a new group `g` in `x.ts`", RISA-1597), the one
//     after a path added to ("add to `tsconfig.json` a `key`"), and one
//     marked new after it as a path is ("`x.json` `key` (new)", "`key`, new;",
//     RISA-3075).
//     Also each unmerged slice's budget (check-plan.ts planBudget: its Build
//     files, only those in <ref>'s tree or named new, its Check field, a Check file shared within a wave), as warnings,
//     and its fields errors (an unknown Model), as check-plan --plan prints them.
//     Also each RISA- id an unmerged slice's Build header names that a subject
//     on <ref> already names, unless its body says what is there (a commit sha,
//     "on main", "on the base"): a warning (earlierCommits, RISA-2186).
//     A path the repo's .gitignore ignores (it or a folder it is under, past a
//     symlink too: a generated `.risa-types/x.mjs`) is not checked against
//     <ref>: it prints as "ignored, not checked", one line a slice (RISA-2730);
//     so is one under `node_modules/`, a dependency's installed file, ignored
//     by the repo or not (RISA-2330). A build output named without its folder
//     ("`server/index.js` in the build folder") can't be told from a repo path:
//     it stays a miss; name it with its folder (`build/server/index.js`).
//     Prints only the misses (a slice's missing paths on one line, a file's
//     missing symbols on one), the ignored paths, the warnings (each text once, naming every slice
//     it holds for) and one summary line, never a line per anchor found: exit 0
//     with or without misses (it never stops a PRD start), 1 on a fields error
//     (after the anchor lines; the plan `check-plan --plan` refuses), 2 on a
//     usage error.
//     A plan of parts (slice-fields.ts planKind) is checked the same way, its lines saying
//     "part": a part marked `done` but not `landed` isn't checked again, but what it creates
//     and names still counts for the later ones, since <ref> doesn't hold it yet. A plan
//     with neither slices nor parts says nothing was checked (exit 0: a fix topic's starts empty).
//
// Pure parts (codeSpans, anchorsOf, mergedSlices, checkAnchors, earlierCommits, warningLines,
// missLines, ignoredLines, foreignLines, summaryLine) take text and a view of the base's files; the CLI
// reads the plan and asks git (the base's files and, once, its commit subjects;
// a git failure leaves just the tables).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, posix } from "node:path";
import { configIn, loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import {
  FILE_EXT,
  landedParts,
  lineAnchors,
  mergedSlices,
  planKind,
  sliceFields,
  sliceSections,
} from "./slice-fields.ts";
import type { UnitKind } from "./slice-fields.ts";
import { planFile } from "./plan-home.ts";
import { fieldsErrorLine, planBudget } from "./plan-check.ts";

/** A symbol's last name, without a call's parentheses: `a.b()` → `b`. */
const symbolWord = (symbol: string) => symbol.replace(/\(\)$/, "").split(".").pop() ?? symbol;

/** The backticked spans of one line: { text, start, end } (end is past the closing tick). */
export function codeSpans(line: string) {
  const out = [];
  const re = /(`+)([^`]+?)\1(?!`)/g;
  for (const m of line.matchAll(re))
    out.push({ text: m[2].trim(), start: m.index, end: m.index + m[0].length });
  return out;
}

const IDENT = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
/** A preposition between an adding word and a span: the span is where it adds, not what ("add a check to `x`"). */
const WHERE = String.raw`\b(?:to|in|into|on|onto|from|of|for|with|by|at|via|inside|after|before|around|through|calls?|uses?|reads?)\b`;
const NEW_BEFORE = new RegExp(
  String.raw`\b(?:new|adds?|creates?|introduces?|writes?|makes?)\b(?:(?!${WHERE})[^\`).;]){0,16}$`,
  "i",
);
/**
 * A moving word, then a destination right before a path: "move `a.mjs` to", "split `a.mjs`
 * into", "rename it as" (at most 40 characters between, each code span counted as `x`,
 * no sentence end): the destination is created (RISA-2330).
 */
const MOVES_BEFORE =
  /\b(?:mov(?:e|es|ed|ing)|renam(?:e|es|ed|ing)|split(?:s|ting)?|extract(?:s|ed|ing)?|cop(?:y|ies|ied|ying)|relocat(?:e|es|ed|ing))\b(?:[^.;!?]|[.!?](?=\S)){0,40}?\b(?:to|into|as)\s+$/i;
/** A path's origin right after it: "`x.mjs` (moved from `y.mjs`)", "`x.mjs`, extracted from" (RISA-2330). */
const MOVED_FROM = /^\s*[(,]\s*(?:moved|renamed|split|extracted|copied|relocated)\s+(?:from|out\s+of)\b/i;
/**
 * An adding word shortly before a symbol: "new columns `a`", "`x.ts`: add `a`",
 * "`x.ts` gains a new catalog group `g`" (RISA-1597); a list after it is added too.
 */
const ADDS_BEFORE = new RegExp(
  String.raw`\b(?:new|adds?|adding|creates?|introduces?|gains?|defines?|writes?|makes?)\b(?:(?!${WHERE})[^\`).;:!?]){0,40}$`,
  "i",
);
/**
 * A file the slice's code puts somewhere at run time: "`x.json` (…) under
 * `<main>/.loops/.services/`", the directory a placeholder, a home or a runtime dir.
 */
const UNDER_RUNTIME =
  /^(?:(?!\.\s)[^;]){0,80}?\b(?:under|into)\s+`(?:[^`]*<[^`>]+>|~|\$|\.loops\/|\.risa\/)/i;
/** An adding word with where it adds, just before a path: "add to `tsconfig.json` a `key`" (RISA-3075). */
const ADDS_INTO = /\b(?:adds?|adding|introduces?|defines?)\s+(?:to|in|into|on)\s+(?:the\s+)?$/i;
/** "(new" after a path, or ", new" then punctuation or the line's end (not ", new `fn`"). */
const NEW_AFTER = /^\s*(?:\(new\b|,\s*new\s*(?:[;,.:)]|$))/i;
/** "(new)" or ", new" right after a symbol: not "`fn` (new test case)", which adds a case, not `fn` (RISA-3077). */
const NEW_AFTER_SYMBOL = /^\s*(?:\(new\s*\)|,\s*new\s*(?:[;,.:)]|$))/i;
/** The gap after "add to `path`" before the symbol it adds: no where-word ("a branch in `fn`", RISA-3077). */
const INTO_GAP = new RegExp(String.raw`^(?:(?!${WHERE})[^.;!?]){0,40}$`, "i");
/**
 * The gap after "add to `path`" before where it adds: words with no where-word, then
 * in/inside/of ("a branch in `fn`", RISA-3077); any other wording ("a call to `fn`")
 * makes the symbol no anchor of that path (RISA-3090).
 */
const INTO_WHERE_GAP = new RegExp(
  String.raw`^(?=[^.;!?]{0,40}$)(?:(?!${WHERE})[^.;!?]){0,40}?\b(?:in|inside|of)(?:\s+the)?\s*$`,
  "i",
);
const LIST_GAP = /^\s*(?:,|and|or|,\s*and|,\s*or|\/)?\s*$/;
/**
 * The gap between a path and the first symbol beside it: only the adjacent forms
 * (`path` `fn`, `path` (`fn`), `path`: `fn`, `path`'s `fn`); any word between
 * them ("`x.mjs` skips anything under `node_modules`", "`x.mjs` off `checkJsSkip`",
 * "`x.mjs` and `fn`") makes it a prose word, no symbol of the path (RISA-3075).
 */
const SYMBOL_GAP = /^\s*(?:['’]s)?\s*[:(]?\s*$/;
/** A module-relative path: `../x.mjs`, `./x.mjs`, `../../backlog/` (RISA-2161). */
const RELATIVE = /^(?:\.\.?\/)+[^\s<>*{}$?[\]:"'|\\]*$/;
/** Words that look like identifiers but name no symbol. */
const NOT_SYMBOLS = new Set(["null", "undefined", "true", "false", "yes", "no", "none"]);
/** A line naming a path in another repo (RISA-1982, RISA-1986). */
const OTHER_REPO = /\b(?:(?:an)?other repo|(?:a|the|workspace) clone)(?:['’]s)?\b/i;
/** A line feeding made-up paths to a test (RISA-2054). */
const FICTIONAL = /\b(?:fictional|made-up|invented|sample|fixture path)\b/i;
/** Why a line's paths are not checked: its marker, read outside its code spans, or null. */
function foreignWhy(line: string) {
  const prose = line.replace(/(`+)[^`]+?\1(?!`)/g, " ");
  return OTHER_REPO.test(prose) ? "another repo" : FICTIONAL.test(prose) ? "fictional" : null;
}

/** An identifier shaped like code: camelCase, snake_case, a call or a dotted name (RISA-1447). */
const codeShaped = (text: string) =>
  IDENT.test(text) &&
  !NOT_SYMBOLS.has(text) &&
  /[a-z][A-Z]|[A-Za-z\d]_[A-Za-z\d]|\(\)$|\./.test(text) &&
  symbolWord(text).length >= 4;

/**
 * A backticked word as a repo path, or null. `tops` holds the base's
 * top-level entries.
 */
export function asPath(text: string, tops: Set<string>) {
  if (/[\s<>*{}$?[\]:"'|\\]/.test(text) || /^[-/~]/.test(text)) return null;
  const p = text.replace(/^\.\//, "");
  if (/^\.[^/]+$/.test(p)) return null; // a bare dotfile: a home or machine file as often as the repo's
  if (FILE_EXT.test(p)) return p;
  if (p.includes("/") && tops.has(p.split("/")[0])) return p.replace(/\/+$/, "");
  return null;
}

/**
 * A module-relative span resolved against the nearest repo path before it
 * (its folder, or itself when a folder), or null when there is none or it
 * climbs above the repo (RISA-2161).
 */
export function resolveRelative(text: string, from: string | null) {
  if (!from) return null;
  const dir = FILE_EXT.test(from) ? posix.dirname(from) : from;
  const p = posix.normalize(posix.join(dir, text)).replace(/\/+$/, "");
  return p === "." || p === ".." || p.startsWith("../") ? null : p;
}

/**
 * A slice body's anchors: { paths: [{ path, isNew, rel?, alts? }], unpinned: string[], symbols: [{ path, symbol, alts? }], loose: string[],
 * adds: string[], otherRepo: [{ path, why }] }: `adds` holds the names the slice says it adds (their last names, RISA-1597);
 * `otherRepo` the paths on a line marked another repo's or fictional, not checked (foreignWhy).
 * A relative path's `alts` are its resolutions against the earlier bases, newest first (RISA-2641);
 * its symbols carry them too.
 * A symbol belongs to the path it follows on the same line, only adjacent
 * (`path` `fn`, `path` (`fn`, `fn2`), `path`'s `fn`, RISA-3075); a code-shaped identifier beside no
 * path, and not after an adding word ("add `newThing`"), is loose (RISA-1447).
 * A symbol after an adding word (within 40 characters, no preposition between:
 * "new columns `a`", "`x.ts`: add `a`", "gains a new group `g`"), or listed
 * after one ("`a`, `b` and `c`"), or marked new after it ("`a` (new)", RISA-3075), is
 * added: not a symbol, not loose, and in `adds`.
 */
export function anchorsOf(body: string, tops: Set<string>) {
  const paths: { path: string; isNew: boolean; rel?: string; alts?: string[] }[] = [];
  const symbols: { path: string; symbol: string; alts?: string[] }[] = [];
  const loose: string[] = [];
  const adds: string[] = [];
  const unpinned: string[] = []; // relative paths with no base before them (RISA-2161)
  const otherRepo: { path: string; why: string }[] = []; // paths another repo's or fictional
  let from: string | null = null; // the nearest repo path with a slash: a relative path's base
  const bases: string[] = []; // every repo path with a slash so far, newest first: a relative path's other bases (RISA-2641)
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    let owner: string | null = null; // the path symbols attach to
    let ownerAlts: string[] | undefined; // its other resolutions, a relative path's (RISA-2641)
    let listed = 0; // symbols attached to it so far
    let prevEnd = 0;
    let prevNew = false;
    let prevAdded = false; // the span before was a symbol the slice adds
    let into = false; // the span before was a path after "add to": the next one is added there
    const why = foreignWhy(line);
    for (const span of codeSpans(line)) {
      const gap = line.slice(prevEnd, span.start);
      prevEnd = span.end;
      const rel = RELATIVE.test(span.text) && (FILE_EXT.test(span.text) || span.text.endsWith("/"));
      if (why && (rel || asPath(span.text, tops))) {
        const path = rel ? span.text : (asPath(span.text, tops) as string);
        if (!otherRepo.some((o) => o.path === path)) otherRepo.push({ path, why });
        owner = null;
        prevNew = false;
        prevAdded = false;
        into = false;
        continue;
      }
      const path: string | null = rel ? resolveRelative(span.text, from) : asPath(span.text, tops);
      if (rel && !path) {
        if (!unpinned.includes(span.text)) unpinned.push(span.text);
        owner = null;
        prevNew = false;
        prevAdded = false;
        into = false;
        continue;
      }
      if (path) {
        if (!rel && path.includes("/")) {
          from = path;
          if (bases.includes(path)) bases.splice(bases.indexOf(path), 1);
          bases.unshift(path);
        }
        const alts = rel ? alternatives(span.text, path, bases) : [];
        const isNew: boolean =
          NEW_BEFORE.test(line.slice(0, span.start)) ||
          NEW_AFTER.test(line.slice(span.end)) ||
          MOVES_BEFORE.test(line.slice(0, span.start).replace(/(`+)[^`]+?\1(?!`)/g, "`x`")) ||
          MOVED_FROM.test(line.slice(span.end)) ||
          UNDER_RUNTIME.test(line.slice(span.end)) ||
          (prevNew && LIST_GAP.test(gap));
        paths.push(rel ? { path, isNew, rel: span.text, ...(alts.length ? { alts } : {}) } : { path, isNew });
        owner = isNew ? null : path;
        ownerAlts = alts.length ? alts : undefined;
        into = ADDS_INTO.test(line.slice(0, span.start));
        listed = 0;
        prevNew = isNew;
        prevAdded = false;
        continue;
      }
      prevNew = false;
      // A name the slice adds: after an adding word, or listed after one it adds (RISA-1597).
      const added: boolean =
        ADDS_BEFORE.test(line.slice(0, span.start)) ||
        NEW_AFTER_SYMBOL.test(line.slice(span.end)) ||
        (into && INTO_GAP.test(gap)) ||
        (prevAdded && LIST_GAP.test(gap));
      // "Add to `path` a branch in `fn`": `fn` is where it adds, so that path's symbol (RISA-3077).
      const intoWhere = into && !added && INTO_WHERE_GAP.test(gap);
      into = false;
      prevAdded = added && IDENT.test(span.text);
      if (prevAdded && !adds.includes(symbolWord(span.text))) adds.push(symbolWord(span.text));
      // The first symbol sits close after its path (`path`'s `fn`, `path` (`fn`);
      // more follow as a list (`fn`, `fn2` and `fn3`); anything else ends it.
      const beside = listed
        ? LIST_GAP.test(gap)
        : intoWhere || SYMBOL_GAP.test(gap.replace(/\bnew\s*$/i, ""));
      if (!owner || !beside || !IDENT.test(span.text) || NOT_SYMBOLS.has(span.text)) {
        owner = null;
        if (codeShaped(span.text) && !added && !why && !loose.includes(span.text)) loose.push(span.text);
        continue;
      }
      listed++;
      if (!added)
        symbols.push(
          ownerAlts
            ? { path: owner, symbol: span.text, alts: ownerAlts }
            : { path: owner, symbol: span.text },
        );
    }
  }
  return { paths, symbols, loose, adds, unpinned, otherRepo };
}

/** A relative span's resolutions against `bases` other than `nearest`, in order, each once (RISA-2641). */
function alternatives(text: string, nearest: string, bases: string[]) {
  const out: string[] = [];
  for (const b of bases) {
    const p = resolveRelative(text, b);
    if (p && p !== nearest && !out.includes(p)) out.push(p);
  }
  return out;
}

export { mergedSlices };

/** A Check entry that is a test file's path. */
const TEST_FILE = /^\S+\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The base's files as checkAnchors reads them (gitBase makes one). */
export type AnchorsBase = {
  files: string[];
  read(path: string): string | null | undefined;
  ignored(path: string): boolean;
  grep?(word: string): boolean | undefined;
  /** Whether a code file holds this name as a whole quoted string. */
  quoted?(name: string): boolean;
  /** Told once of every word `grep` will be asked, to look for them together (RISA-4817). */
  seek?(words: string[]): void;
};
/** A path or symbol the base lacks. */
export type Miss = { slice: number; kind: "path" | "symbol"; path: string; symbol?: string };
/** A slice's warning. */
export type Warning = { slice: number; text: string };

/** A path the repo ignores, not checked (RISA-2730). */
export type Ignored = { slice: number; path: string };
/** A path on a line marked another repo's or fictional, not checked (RISA-1982, RISA-2054). */
export type Foreign = { slice: number; path: string; why: string };

/**
 * Check every unmerged slice's anchors.
 *   base: { files: string[], read(path) → text | null, ignored(path) → boolean,
 *           grep?(word) → boolean (the word anywhere in the tree; without it, no loose check) }
 *   subjects, topic: the base's commit subjects and the plan's topic (mergedSlices)
 *   whole: the commands that run a whole suite, which no slice's point may ask for
 * → { checked: number[], misses: [{ slice, kind: "path" | "symbol", path, symbol? }],
 *     warnings: [{ slice, text }], ignored: [{ slice, path }] (not checked, RISA-2730),
 *     otherRepo: [{ slice, path, why }] (another repo's or fictional, not checked) }
 * Two passes: each slice's anchors first, then each slice checked against the
 * slices before it and those its Blocked by names, transitively (RISA-1923).
 */
export function checkAnchors({
  planText,
  historyText = "",
  subjects = "",
  topic = "",
  whole = [],
  base,
}: {
  planText: string;
  historyText?: string;
  subjects?: string;
  topic?: string;
  /** The project's commands that run a whole suite. */
  whole?: string[];
  base: AnchorsBase;
}) {
  const files = new Set(base.files);
  const tops = new Set(base.files.map((f) => f.split("/")[0]));
  // each file's basename cut at its first dot: a loose name that is one counts as found (RISA-1750)
  const stems = new Set(base.files.map((f) => (f.split("/").pop() ?? "").split(".")[0]));
  const merged = mergedSlices([planText, historyText], { subjects, topic });
  // Parts committed on the branch and not yet on the base.
  const onBase = landedParts(planText);
  const ahead = (n: number) => planKind(planText) === "part" && merged.has(n) && !onBase.has(n);
  /**
   * The base's files a path names: itself, or, short of the full path (a bare
   * name, `commands/x.sh`), every file it ends; a directory exists with none.
   */
  const resolve = (p: string) => {
    if (files.has(p)) return { exists: true, files: [p] };
    const named = base.files.filter((f) => f.endsWith(`/${p}`));
    if (named.length) return { exists: true, files: named };
    const dir = base.files.some((f) => f.startsWith(`${p}/`) || f.includes(`/${p}/`));
    return { exists: dir, files: [] };
  };
  const sameFile = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
  const checked: number[] = [];
  const misses: Miss[] = [];
  const warnings: Warning[] = [];
  const ignored: Ignored[] = [];
  const otherRepo: Foreign[] = [];
  // Pass one: every slice's backticked names, Blocked by, and, unmerged, its anchors and the paths it creates.
  const sections = sliceSections(planText).map(({ n, body }: { n: number; body: string }) => {
    const names = new Set<string>();
    for (const line of body.split(/\r?\n/))
      for (const { text } of codeSpans(line)) if (IDENT.test(text)) names.add(symbolWord(text));
    const fields = sliceFields(planText, n);
    if (merged.has(n) && !ahead(n))
      return { n, body, merged: true, names, blockedBy: fields.blockedBy as number[], created: [] };
    const own: string[] = fields.check; // the slice's own test files, likely new
    const anchors = anchorsOf(body, tops);
    // its own test files, and every mention of a file the slice says it creates
    const makes = anchors.paths.filter((p) => p.isNew).map((p) => p.path);
    for (const p of anchors.paths) if ([...own, ...makes].some((c) => sameFile(c, p.path))) p.isNew = true;
    const created = anchors.paths.filter((p) => p.isNew).map((p) => p.path);
    // its own test files (never a command's words) that nothing says are new
    const unmarked = own.filter(
      (c) => TEST_FILE.test(c) && ![...fields.checkNew, ...makes].some((m) => sameFile(c, m)),
    );
    return {
      n,
      body,
      merged: false,
      names,
      blockedBy: fields.blockedBy as number[],
      created,
      own,
      anchors,
      unmarked,
    };
  });
  const at = new Map<number, number[]>(); // a slice number → its sections
  sections.forEach((s, i) => at.set(s.n, [...(at.get(s.n) ?? []), i]));
  /** The sections before section i: earlier in the plan, or blocking it, transitively (a cycle ignored). */
  const before = (i: number) => {
    const out = new Set<number>(sections.slice(0, i).map((_, j) => j));
    const todo = [...sections[i].blockedBy];
    const seen = new Set([sections[i].n]);
    while (todo.length) {
      const m = todo.pop() as number;
      if (seen.has(m)) continue;
      seen.add(m);
      for (const j of at.get(m) ?? []) {
        out.add(j);
        todo.push(...sections[j].blockedBy);
      }
    }
    return [...out].map((j) => sections[j]);
  };
  base.seek?.(sections.flatMap((s) => (s.anchors?.loose ?? []).map(symbolWord)));
  // Pass two: each unmerged slice against those before it.
  sections.forEach((section, i) => {
    const { n, body, own, anchors } = section;
    if (section.merged || ahead(n) || !own || !anchors) return;
    checked.push(n);
    const prior = before(i);
    /** Paths a prior unmerged slice creates; names a prior unmerged slice (named) or any (earlier, RISA-1447) backticks. */
    const created = prior.flatMap((s) => s.created);
    const named = new Set(prior.filter((s) => !s.merged).flatMap((s) => [...s.names]));
    const earlier = new Set(prior.flatMap((s) => [...s.names]));
    const createdBefore = (p: string) => created.some((c) => sameFile(c, p));
    for (const a of lineAnchors(body))
      warnings.push({ slice: n, text: `line-number anchor "${a}": name the file and function instead` });
    const { paths, symbols, loose, adds, unpinned } = anchors;
    for (const o of anchors.otherRepo) otherRepo.push({ slice: n, ...o });
    // The slice check refuses a Check file the slice's commit doesn't hold (RISA-4501).
    for (const f of section.unmarked ?? [])
      if (!resolve(f).exists && !createdBefore(f))
        warnings.push({
          slice: n,
          text: `its Check field names \`${f}\`, which isn't there: name a test file that is, or mark it (new)`,
        });
    // Run on the slice's machine it takes an hour, where its check takes minutes (RISA-3802).
    const asked = body.split("\n").filter((l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l));
    for (const cmd of whole)
      if (asked.some((l) => codeSpans(l).some(({ text }) => text.trim() === cmd)))
        warnings.push({
          slice: n,
          text: `a point asks for \`${cmd}\`, the whole suite: name the test files it needs (CI runs the rest)`,
        });
    for (const r of unpinned)
      warnings.push({
        slice: n,
        text: `relative path \`${r}\` has no repo path before it to resolve against`,
      });
    const added = new Set(adds); // names this slice adds: none is a miss anywhere in it (RISA-1597)
    const missing = new Set<string>();
    /** A relative path's resolution: the nearest, or the first alt the base has, ignores or an earlier slice makes (RISA-2641). */
    const known = (p: string) =>
      createdBefore(p) || resolve(p).exists || p.split("/")[0] === "node_modules" || base.ignored(p);
    const chosen = new Map<string, string>();
    const pick = (path: string, alts?: string[]) => {
      if (!alts?.length) return path;
      const key = [path, ...alts].join("\0");
      if (!chosen.has(key)) chosen.set(key, [path, ...alts].find(known) ?? path);
      return chosen.get(key) as string;
    };
    for (const entry of paths) {
      const { isNew } = entry;
      const path = pick(entry.path, entry.alts);
      if (isNew || missing.has(path) || createdBefore(path)) continue;
      if (resolve(path).exists) continue;
      // a dependency's installed file is never in the base, whatever the repo's .gitignore says (RISA-2330)
      if (path.split("/")[0] === "node_modules" || base.ignored(path)) {
        if (!ignored.some((g) => g.slice === n && g.path === path)) ignored.push({ slice: n, path });
        continue;
      }
      // A bare name the code itself writes in quotes is a file made at run time, never in git (RISA-4270).
      if (!path.includes("/") && base.quoted?.(path)) {
        if (!ignored.some((g) => g.slice === n && g.path === path)) ignored.push({ slice: n, path });
        continue;
      }
      missing.add(path);
      misses.push({ slice: n, kind: "path", path });
    }
    const seen = new Set<string>();
    for (const entry of symbols) {
      const { symbol } = entry;
      const path = pick(entry.path, entry.alts);
      const key = `${path} ${symbol}`;
      if (seen.has(key) || missing.has(path) || added.has(symbolWord(symbol))) continue;
      seen.add(key);
      const r = resolve(path);
      if (!r.files.length) continue; // a directory, ignored, or created earlier
      const word = symbolWord(symbol);
      const re = new RegExp(`(?<![\\w$])${word.replace(/\$/g, "\\$")}(?![\\w$])`);
      if (r.files.some((f) => re.test(base.read(f) ?? "")) || named.has(word)) continue;
      // a tsconfig property name, not the module's; a string value (a file name) is no key (RISA-2161)
      const configKey = new RegExp(`"${word.replace(/\$/g, "\\$")}"\\s*:`);
      if (configKey.test(base.read("tsconfig.json") ?? "")) continue;
      misses.push({ slice: n, kind: "symbol", path, symbol });
    }
    for (const id of loose) {
      if (!base.grep || earlier.has(symbolWord(id)) || added.has(symbolWord(id))) continue;
      if (own.some((c) => c.includes(id))) continue;
      if (stems.has(symbolWord(id))) continue;
      if (!base.grep(symbolWord(id)))
        warnings.push({ slice: n, text: `\`${id}\` is found nowhere in the tree: removed or renamed?` });
    }
    for (const text of earlierCommits(body, subjects)) warnings.push({ slice: n, text });
  });
  return { checked, misses, warnings, ignored, otherRepo };
}

/**
 * The ids a slice's Build header names (`**Build (RISA-a; also RISA-b):**`), each
 * one some line of `subjects` already names, unless the body says what is there
 * (a commit sha, "on main", "on the base"): a warning each (RISA-2186).
 */
export function earlierCommits(body: string, subjects: string) {
  if (!subjects) return [];
  const header = /^\*\*Build\b(.*?)\*\*/m.exec(body);
  if (!header) return [];
  if (/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/.test(body) || /\bon (?:main|the base)\b/i.test(body)) return [];
  const ids = [...new Set(header[1].match(/\bRISA-\d+\b/g) ?? [])];
  const lines = subjects.split(/\r?\n/);
  const out: string[] = [];
  for (const id of ids) {
    const re = new RegExp(`\\b${id}(?!\\d)`);
    const subject = lines.find((l) => re.test(l));
    if (!subject) continue;
    const cut = subject.length > 80 ? `${subject.slice(0, 79)}…` : subject;
    out.push(
      `${id} already has a commit on the base (${cut}): run \`git show\` on it and say in the Build what is on main and the part that still fails, or drop the item`,
    );
  }
  return out;
}

/**
 * The warnings as lines, each text once: the slices that share it on one line
 * (`warning: slices 2, 3: no Check field …`), in first-seen order.
 */
export function warningLines(warnings: Warning[], kind: UnitKind = "slice") {
  const by = new Map<string, number[]>();
  for (const { slice, text } of warnings) {
    const ns = by.get(text) ?? [];
    if (!ns.includes(slice)) ns.push(slice);
    by.set(text, ns);
  }
  return [...by].map(([text, ns]) => `warning: ${kind}${ns.length > 1 ? "s" : ""} ${ns.join(", ")}: ${text}`);
}

/**
 * The misses as lines, one per slice for its paths and one per file for its
 * symbols: `slice 3: not on main: \`a.mjs\`, \`b.mjs\``,
 * `slice 3: not in \`a.mjs\` on main: \`fn\``, in first-seen order.
 */
export function missLines(misses: Miss[], ref: string, kind: UnitKind = "slice") {
  const by = new Map<string, string[]>();
  for (const m of misses) {
    const key =
      m.kind === "path"
        ? `${kind} ${m.slice}: not on ${ref}`
        : `${kind} ${m.slice}: not in \`${m.path}\` on ${ref}`;
    by.set(key, [...(by.get(key) ?? []), `\`${m.kind === "path" ? m.path : m.symbol}\``]);
  }
  return [...by].map(([key, names]) => `${key}: ${names.join(", ")}`);
}

/**
 * The ignored paths as lines, one per slice: `slice 2: ignored, not checked: \`.risa-types/x.mjs\``
 * (a generated file, never on the base, RISA-2730).
 */
export function ignoredLines(ignored: Ignored[], kind: UnitKind = "slice") {
  const by = new Map<number, string[]>();
  for (const { slice, path } of ignored) by.set(slice, [...(by.get(slice) ?? []), `\`${path}\``]);
  return [...by].map(([slice, names]) => `${kind} ${slice}: ignored, not checked: ${names.join(", ")}`);
}

/**
 * The paths not checked as another repo's or fictional, one line per slice and reason:
 * `slice 2: not checked (another repo): \`.claude/settings.json\`` (RISA-1982, RISA-2054).
 */
export function foreignLines(otherRepo: Foreign[], unit: UnitKind = "slice") {
  const by = new Map<string, string[]>();
  for (const { slice, path, why } of otherRepo) {
    const key = `${unit} ${slice}: not checked (${why})`;
    by.set(key, [...(by.get(key) ?? []), `\`${path}\``]);
  }
  return [...by].map(([key, names]) => `${key}: ${names.join(", ")}`);
}

/**
 * The run's one summary line: the slices checked (a count), the misses, and,
 * with budget warnings, where the waves were read from.
 */
export function summaryLine({
  ref,
  checked,
  misses,
  budget,
  kind = "slice",
}: {
  ref: string;
  checked: number[];
  misses: number;
  budget: { warnings: unknown[]; wavesFrom: string };
  kind?: UnitKind;
}) {
  const n = checked.length;
  const slices = n ? `${n} unmerged ${kind}${n > 1 ? "s" : ""}` : `no unmerged ${kind}s`;
  const from = budget.warnings.length ? `; budget ${budget.wavesFrom}` : "";
  return misses
    ? `${misses} anchor(s) missing on ${ref} (${slices}${from}): fix the plan before ${kind === "part" ? "building" : "the first slice"}`
    : `anchors ok on ${ref} (${slices}${from})`;
}

/** A view of `ref`'s files in `repo`, through git. */
export function gitBase(repo: string, ref: string, { exclude = [] }: { exclude?: string[] } = {}) {
  const git = (args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  const files = git(["ls-tree", "-r", "--name-only", "-z", ref]).split("\0").filter(Boolean);
  const cache = new Map<string, string | null>();
  const found = new Map<string, boolean>();
  return {
    files,
    read(p: string) {
      if (!cache.has(p)) {
        const r = spawnSync("git", ["-C", repo, "show", `${ref}:${p}`], {
          encoding: "utf8",
          maxBuffer: 1 << 26,
        });
        cache.set(p, r.status === 0 ? r.stdout : null);
      }
      return cache.get(p);
    },
    /**
     * One `git grep` for all of WORDS, noting those it finds: a grep a word read the whole tree each time,
     * minutes for one plan on a loaded machine. One it doesn't find is left to `grep`, which asks for it alone.
     */
    seek(words: string[]) {
      const asked = [...new Set(words)].filter((word) => !found.has(word));
      if (!asked.length) return;
      const skip = exclude.map((d) => `:(exclude)${d.replace(/\/+$/, "")}/`);
      const each = asked.flatMap((word) => ["-e", word]);
      const r = spawnSync(
        "git",
        ["-C", repo, "grep", "-h", "-o", "-w", "-F", ...each, ref, "--", ".", ...skip],
        {
          encoding: "utf8",
          maxBuffer: 1 << 28,
        },
      );
      if (r.error || (r.status ?? 2) > 1)
        console.error(
          `anchors: the one grep for all words failed (${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)}): asking for each alone`,
        );
      const seen = new Set((r.stdout ?? "").split("\n"));
      for (const word of asked) if (seen.has(word)) found.set(word, true);
    },
    /** The word anywhere in the tree but `exclude`'s directories; a git failure counts as found. */
    grep(word: string) {
      if (!found.has(word)) {
        const skip = exclude.map((d) => `:(exclude)${d.replace(/\/+$/, "")}/`);
        const r = spawnSync("git", [
          "-C",
          repo,
          "grep",
          "-q",
          "-w",
          "-F",
          "-e",
          word,
          ref,
          "--",
          ".",
          ...skip,
        ]);
        found.set(word, r.status !== 1);
      }
      return found.get(word);
    },
    /** NAME in quotes in a code file of the tree, tests left out; a git failure counts as not found. */
    quoted(name: string) {
      const text = name.replace(/[.\\[\]*^$+?(){}|]/g, "\\$&");
      const code = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.sh"].map((g) => `:(glob)**/${g}`);
      const tests = ["test", "spec"].map((k) => `:(exclude,glob)**/*.${k}.*`);
      const args = [
        "-C",
        repo,
        "grep",
        "-q",
        "-E",
        "-e",
        `["'\`]${text}["'\`]`,
        ref,
        "--",
        ...code,
        ...tests,
      ];
      return spawnSync("git", args).status === 0;
    },
    /**
     * Ignored by the repo's `.gitignore`: the path or a folder it is under. Each
     * leading folder is asked first, since check-ignore fails (128) on a path
     * past a symlink, a generated folder linked in (`.risa-types/`, RISA-2730).
     */
    ignored(p: string) {
      const parts = p.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const sub = parts.slice(0, i).join("/");
        if (spawnSync("git", ["-C", repo, "check-ignore", "-q", "--no-index", sub]).status === 0) return true;
      }
      return false;
    },
  };
}

/** `ref`'s commit subjects, one per line; "" when git fails. */
export function gitSubjects(repo: string, ref: string) {
  const r = spawnSync("git", ["-C", repo, "log", "--format=%s", ref], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return r.status === 0 ? r.stdout : "";
}

/** A directory as a pathspec inside the repo, or none: the plans dir, when relative and inside. */
const inRepo = (dir: string) => (isAbsolute(dir) || /^\.\.(?:\/|$)/.test(dir) ? [] : [dir]);

function refExists(repo: string, ref: string) {
  return spawnSync("git", ["-C", repo, "rev-parse", "--verify", "-q", `${ref}^{commit}`]).status === 0;
}

function main(argv: string[]) {
  const usage = "usage: anchors.ts <topic> [--base <ref>] [--repo <dir>] [--plans <dir>]";
  const opts: Record<string, string> = { base: "", repo: "", plans: "plans" };
  let topic = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = /^--(base|repo|plans)$/.exec(a);
    if (flag) {
      const v = argv[++i];
      if (!v) return die(usage);
      opts[flag[1]] = v;
    } else if (a.startsWith("-") || topic) return die(usage);
    else topic = a;
  }
  if (!topic) return die(usage);
  const repo =
    opts.repo ||
    spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim() ||
    process.cwd();
  const plan = planFile({ paths: { plans: opts.plans } }, topic, "plan");
  if (!existsSync(join(repo, plan))) return die(`anchors: no ${plan} in ${repo}`, 2);
  let run;
  try {
    run = anchorsRun({ topic, repo, ref: opts.base, plans: opts.plans });
  } catch (e) {
    if (e instanceof AnchorsRefError) return die(e.message, 2);
    throw e;
  }
  for (const line of run.stderr) process.stderr.write(`${line}\n`);
  for (const line of run.stdout) process.stdout.write(`${line}\n`);
  for (const line of run.errors) process.stderr.write(`${line}\n`);
  return run.errors.length ? 1 : 0;
}

/** REPO's command that runs every tooling test (commands.toolingTests), if any; none, said, when its config doesn't load. */
function wholeSuites(repo: string): string[] {
  const path = configIn(repo);
  if (!path) return [];
  try {
    const { commands } = loadConfig({ path }).config;
    return commands?.toolingTests ? [commands.toolingTests] : [];
  } catch (e) {
    console.error(
      `anchors: ${path} didn't load, so no whole-suite command is looked for: ${e instanceof Error ? e.message : e}`,
    );
    return [];
  }
}

/** A base ref the anchors run can't find. */
export class AnchorsRefError extends Error {}

/**
 * The anchors run `main` prints: the plan `<plans>/<topic>-plan.md` in REPO checked against
 * REF (default dev, else origin/dev; a ref only origin has reads as `origin/<ref>`).
 * → { result: checkAnchors's, stdout: lines for stdout (ignored, other-repo, misses,
 *     the summary), misses: the miss lines, summary: the summary line, stderr: warning
 *     lines, errors: the plan's field-error lines }.
 * Throws an AnchorsRefError when the ref is missing.
 */
export function anchorsRun({
  topic,
  repo,
  ref: wanted = "",
  plans,
}: {
  topic: string;
  repo: string;
  ref?: string;
  plans: string;
}) {
  const pathOf = (kind: "plan" | "history") => join(repo, planFile({ paths: { plans } }, topic, kind));
  const historyFile = pathOf("history");
  let ref = wanted;
  if (!ref) ref = refExists(repo, "dev") ? "dev" : "origin/dev";
  else if (!refExists(repo, ref) && refExists(repo, `origin/${ref}`)) ref = `origin/${ref}`;
  if (!refExists(repo, ref)) throw new AnchorsRefError(`anchors: no ${ref} in ${repo}`);
  const planText = readFileSync(pathOf("plan"), "utf8");
  const historyText = existsSync(historyFile) ? readFileSync(historyFile, "utf8") : "";
  const subjects = gitSubjects(repo, ref);
  const base = gitBase(repo, ref, { exclude: inRepo(plans) });
  const r = checkAnchors({ planText, historyText, subjects, topic, whole: wholeSuites(repo), base });
  const merged = mergedSlices([planText, historyText], { subjects, topic });
  const budget = planBudget(planText, { merged, tracked: new Set(base.files) });
  const kind = planKind(planText);
  const misses = missLines(r.misses, ref, kind);
  const summary = sliceSections(planText).length
    ? summaryLine({ ref, checked: r.checked, misses: r.misses.length, budget, kind })
    : "no anchors checked: the plan has no Slice <n> or Part <n> section";
  return {
    result: r,
    ref,
    misses,
    summary,
    merged,
    stderr: warningLines([...r.warnings, ...budget.warnings], kind),
    stdout: [...ignoredLines(r.ignored, kind), ...foreignLines(r.otherRepo, kind), ...misses, summary],
    errors: budget.errors.map((e) => fieldsErrorLine(e, kind)),
  };
}

function die(msg: string, code = 2) {
  process.stderr.write(`${msg}\n`);
  return code;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
