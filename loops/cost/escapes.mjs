// Bug escapes (RISA-1544): the bugs filed against a landing within seven days of it,
// for `risa metrics escapes`, to see whether faster landing lets more bugs through.
//
//   - escapes({ landings, bugs, filesOf, days, share, floor }): pure. Per landing
//     (newest first, as given), the bugs it let through and the rules each matched, a
//     bug counted once per landing however many rules match:
//       reopen  a reopen note on one of the landing's items, dated in the window;
//       named   a bug filed in the window whose first note names one of its items;
//       files   a bug filed in the window whose fix commit touches a file it changed,
//               common files aside.
//     A common file is one changed by more than SHARE (0.1) of the landings given and by
//     at least FLOOR (3) of them (RISA-1611): hot files like loops/prd.sh change in
//     nearly every landing, so they would match almost any bug. Only the files rule
//     sets them aside; reopen and named still match through such a landing. Returns
//     { landings, common }: the per-landing list and the common files (most changed
//     first).
//     The window is the landing's UTC day to DAYS (7) days after it, by day: a bug
//     filed eight days after counts for none. A bug the landing itself carries (its id
//     among the landing's) is its fix, never its escape, except by reopen.
//   - escapeTotals(result): landings, how many let a bug through, escapes, and the rate
//     (landings with an escape over landings), and byKind { reopen, named, files }: an
//     escape counted once per rule in its rules.
//   - readLandings(repo, trunk, since): the trunk's first-parent merges (since a date,
//     when given), newest first: sha, date (ISO, the committer's), the backlog ids in
//     the subject, the files the merge changed against its first parent.
//   - bugsOf(items, ids): backlog items (format.mjs parse) as escape candidates: each
//     bug with its filing date (its first note's), the ids that note names, its reopen
//     notes' dates and its commits; any other item only when reopened, by its reopens.
//   - readBugs(main, config): bugsOf the backlog and the archive (backlog-home.mjs),
//     since `backlog list --json` carries no notes.
//   - filesIn(repo): a commit's changed files, by git ([] when it can't be read).
//   - formatEscapes(result, since): the text report: a line per landing with escapes,
//     then the totals, a by-kind line, then how many common files were set aside (naming up to five).
import { execFileSync } from "node:child_process";

import { backlogIds, loadConfig } from "../config/config.mjs";

const DAY = 86_400_000;
/** An ISO time or a YYYY-MM-DD day → its UTC day. @param {string} t */
const dayOf = (t) => new Date(Date.parse(t)).toISOString().slice(0, 10);

/**
 * @typedef {{ sha: string, date: string, ids: string[], files: string[] }} Landing
 * @typedef {{ id: string, filed: string | null, named: string[], reopens: string[], commits: string[] }} Bug
 * @typedef {{ id: string, rules: ("reopen" | "named" | "files")[] }} Escape
 */

/**
 * The files changed by more than `share` of the landings and by at least `floor` of
 * them, most changed first (then by name).
 * @param {Landing[]} landings @param {number} share @param {number} floor
 * @returns {string[]}
 */
function commonFiles(landings, share, floor) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const l of landings) for (const f of new Set(l.files)) counts.set(f, (counts.get(f) ?? 0) + 1);
  return [...counts]
    .filter(([, n]) => n >= floor && n > share * landings.length)
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .map(([f]) => f);
}

/**
 * @param {{ landings: Landing[], bugs: Bug[], filesOf: (commit: string) => string[], days?: number, share?: number, floor?: number }} input
 * @returns {{ landings: (Landing & { escapes: Escape[] })[], common: string[] }}
 */
export function escapes({ landings, bugs, filesOf, days = 7, share = 0.1, floor = 3 }) {
  const common = commonFiles(landings, share, floor);
  const aside = new Set(common);
  /** @type {Map<string, string[]>} */
  const files = new Map();
  const touched = (/** @type {string} */ c) => {
    if (!files.has(c)) files.set(c, filesOf(c) ?? []);
    return /** @type {string[]} */ (files.get(c));
  };
  const result = landings.map((l) => {
    const start = Date.parse(dayOf(l.date));
    const inWindow = (/** @type {string | null} */ d) => {
      if (!d || Number.isNaN(Date.parse(d))) return false;
      const n = (Date.parse(dayOf(d)) - start) / DAY;
      return n >= 0 && n <= days;
    };
    const ids = new Set(l.ids);
    const changed = new Set(l.files.filter((f) => !aside.has(f)));
    /** @type {Escape[]} */
    const out = [];
    for (const b of bugs) {
      /** @type {Escape["rules"]} */
      const rules = [];
      if (ids.has(b.id) && b.reopens.some(inWindow)) rules.push("reopen");
      if (!ids.has(b.id) && inWindow(b.filed)) {
        if (b.named.some((id) => ids.has(id))) rules.push("named");
        if (b.commits.some((c) => touched(c).some((f) => changed.has(f)))) rules.push("files");
      }
      if (rules.length) out.push({ id: b.id, rules });
    }
    return { ...l, escapes: out };
  });
  return { landings: result, common };
}

/** @param {ReturnType<typeof escapes>} escaped */
export function escapeTotals({ landings: result }) {
  const withEscapes = result.filter((l) => l.escapes.length).length;
  const byKind = { reopen: 0, named: 0, files: 0 };
  for (const l of result) for (const e of l.escapes) for (const r of e.rules) byKind[r] += 1;
  return {
    landings: result.length,
    withEscapes,
    escapes: result.reduce((n, l) => n + l.escapes.length, 0),
    rate: result.length ? withEscapes / result.length : null,
    byKind,
  };
}

const git = (/** @type {string} */ repo, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
const lines = (/** @type {string} */ s) => s.split("\n").filter(Boolean);

/** A commit's changed files ([] when it can't be read). @param {string} repo */
export const filesIn = (repo) => (/** @type {string} */ commit) => {
  try {
    return lines(git(repo, ["show", "--name-only", "--no-renames", "--format=", commit, "--"]));
  } catch {
    return [];
  }
};

/**
 * @param {string} repo @param {string} trunk @param {string} [since] a date git reads
 * @param {{ ids?: ReturnType<typeof backlogIds> }} [opts]
 * @returns {Landing[]}
 */
export function readLandings(repo, trunk, since, { ids = backlogIds() } = {}) {
  const find = new RegExp(ids.lookupPattern, "gi");
  const args = ["log", "--first-parent", "--merges", "--format=%H%x09%cI%x09%s"];
  if (since) args.push(`--since=${since}`);
  return lines(git(repo, [...args, trunk, "--"])).map((line) => {
    const [sha = "", date = "", subject = ""] = line.split("\t");
    return {
      sha,
      date,
      ids: [...new Set([...subject.matchAll(find)].map((m) => ids.normalize(m[0])))],
      files: lines(git(repo, ["diff", "--name-only", "--no-renames", `${sha}^1`, sha, "--"])),
    };
  });
}

const NOTE = /^- (\d{4}-\d{2}-\d{2}) \([^)]*\): (.*)$/m;
const REOPEN = /^- Reopened \((\d{4}-\d{2}-\d{2})\b/gm;

/**
 * @param {{ id: string, type: string, commit: string, notes: string }[]} items
 * @param {ReturnType<typeof backlogIds>} [ids]
 * @returns {Bug[]}
 */
export function bugsOf(items, ids = backlogIds()) {
  const find = new RegExp(ids.lookupPattern, "gi");
  return items.flatMap((it) => {
    const id = ids.normalize(it.id);
    const reopens = [...(it.notes ?? "").matchAll(REOPEN)].map((m) => /** @type {string} */ (m[1]));
    if (it.type !== "bug")
      return reopens.length ? [{ id, filed: null, named: [], reopens, commits: [] }] : [];
    const first = NOTE.exec(it.notes ?? "");
    const named = first ? [...(first[2] ?? "").matchAll(find)].map((m) => ids.normalize(m[0])) : [];
    return [
      {
        id,
        filed: first?.[1] ?? null,
        named: [...new Set(named)].filter((n) => n !== id),
        reopens,
        commits: (it.commit ?? "").split(/[\s,]+/).filter(Boolean),
      },
    ];
  });
}

/**
 * The backlog's and the archive's items as bugsOf reads them.
 * @param {string} main the main checkout @param {Record<string, any>} [config]
 * @returns {Promise<Bug[]>}
 */
export async function readBugs(main, config = loadConfig().config) {
  const fmt = await import("../../backlog/format.mjs");
  const { archiveText, backlogText } = await import("../../backlog/backlog-home.mjs");
  const items = [backlogText(config, main), archiveText(config, main)].flatMap((t) =>
    t === null ? [] : fmt.parse(t, { lenient: true }).items,
  );
  return bugsOf(items, backlogIds(config));
}

const pct = (/** @type {number | null} */ r) => (r === null ? "-" : `${(r * 100).toFixed(1)}%`);

/** @param {ReturnType<typeof escapes>} escaped @param {string} [since] */
export function formatEscapes(escaped, since) {
  const { landings: result, common } = escaped;
  const out = [`Bug escapes${since ? ` since ${since}` : ""} (bugs filed within 7 days of a landing)`];
  for (const l of result) {
    if (!l.escapes.length) continue;
    const ids = l.ids.length ? ` (${l.ids.join(", ")})` : "";
    const bugs = l.escapes.map((e) => `${e.id} ${e.rules.join(", ")}`).join("; ");
    out.push(`  ${dayOf(l.date)} ${l.sha.slice(0, 8)}${ids}: ${bugs}`);
  }
  const t = escapeTotals(escaped);
  out.push(
    t.landings
      ? `Landings: ${t.landings}, ${t.withEscapes} with escapes (${pct(t.rate)}); escapes ${t.escapes}`
      : "Landings: none in the range",
  );
  if (t.landings)
    out.push(`by kind: reopen ${t.byKind.reopen} · named ${t.byKind.named} · files ${t.byKind.files}`);
  const named = common.slice(0, 5).join(", ") + (common.length > 5 ? `, and ${common.length - 5} more` : "");
  out.push(
    `Common files set aside from the files rule: ${common.length}${common.length ? ` (${named})` : ""}`,
  );
  return out.join("\n");
}
