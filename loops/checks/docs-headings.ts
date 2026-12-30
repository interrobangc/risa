// docs-headings.ts: a project's role additions name the generic docs' ## headings
// (an additions section merges into the one it names) and continue the last
// section, so a release that adds, renames, removes or moves one says so. For each
// loops/docs/*.md, its ## headings and its last section's heading against the newest
// v* tag reachable from HEAD: each change needs a line under CHANGELOG.md's
// `## Unreleased` heading (or the pending release's `## v<version>`: pendingLines) naming
// the doc's file (`loop.md`) and the heading. No tag
// (a shallow checkout, a new repo) passes. Run as a script it prints each change no
// line names and exits 1.
// Each doc also ends with a pinned heading (LAST_HEADINGS: a project's additions
// continue the last section), so the script also prints each loops/docs/*.md with no
// LAST_HEADINGS entry or not ending with its own (unpinnedDocs, RISA-1368): a new doc
// needs its row here as well as in docs-budget.mjs's BUDGETS.
// It covers the reader type too (readerChanges, RISA-3768): a member added to or
// removed from the HubReader interface in types/hub-read.d.mts since the tag needs an
// Unreleased (or pending) line naming HubReader and the member, as a project's own fake
// reader must change with it. Only HubReader is guarded: other exported types a project
// implements still get their CHANGELOG line by hand.
// And planner.md's italic section citations (badCitations, RISA-1921): each `_Name_`
// outside code must be one of its ## headings or a NOT_HANDBOOK name, the rule
// prompt.test checks over the planner prompt, so a docs-only change fails here first.
//   node loops/checks/docs-headings.ts
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { headingsOf } from "../shared/headings.ts";

const DOCS = "loops/docs";

/** Each generic role doc's pinned last heading (a fold-in must not move it). */
export const LAST_HEADINGS = {
  "backlog.md": "## Deciding what's next",
  "builder.md": "## Bye",
  "coordinator.md": "## Its limits",
  "hotfix.md": "# Hotfix handbook",
  "hub.md": "## Moving the hub",
  "inbox.md": "## Research notes",
  "loop.md": "## Loop rules",
  "machinery.md": "## Worktrees and leases",
  "orchestration.md": "# How work gets done",
  "orchestrator.md": "## A lander topic",
  "planner.md": "## The plan's shape",
  "principles.md": "## Global planning",
  "project-config.md": "# The project config and the core's line",
  "prototype.md": "## The hand-off",
  "recovery.md": "# Recovery",
  "services.md": "## Tailscale and secrets",
  "ship.md": "# Ship",
  "slice-rules.md": "## Code checks",
};

/**
 * A Markdown text's last heading line, any level, outside code fences ("" for none).
 */
export const lastHeading = (text: string) => {
  let last = "";
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^#{1,6} /.test(line)) last = line.trimEnd();
  }
  return last;
};

/**
 * One line per .md in DIR with no LAST_HEADINGS entry, and one per doc not ending
 * with its pinned heading.
 * `dir` is a loops/docs folder.
 */
export function unpinnedDocs(dir: string, pins: Record<string, string> = LAST_HEADINGS): string[] {
  const out: string[] = [];
  const files = readdirSync(dir)
    .filter((f: string) => f.endsWith(".md"))
    .sort();
  for (const f of files) {
    const heading = Object.hasOwn(pins, f) ? pins[f] : undefined;
    if (heading === undefined) {
      out.push(
        `${DOCS}/${f}: no pinned last heading (add it to LAST_HEADINGS in loops/checks/docs-headings.ts)`,
      );
      continue;
    }
    const got = lastHeading(readFileSync(join(dir, f), "utf8"));
    if (got !== heading)
      out.push(
        `${DOCS}/${f} must end with "${heading}" (now "${got}"): a project's additions continue the generic doc's last section, so keep it last`,
      );
  }
  return out;
}

/**
 * The italic names a citation may give that are no handbook heading: the plan's own
 * sections, AGENTS.md's index, the bold items cited by name (the shared _Bye_ rule,
 * planner.md's _A topic's models_), and the card ask's answers planner.md names.
 */
export const NOT_HANDBOOK: ReadonlySet<string> = new Set([
  "Status",
  "Decisions",
  "Hand-over",
  "How to run this plan",
  "Area index",
  "Bye",
  "A topic's models",
  "Build it as carded",
  "Build it without the added parts",
  "Steer",
  "Don't build it",
]);

/** An italic section citation: `_Name_`, capitalised, not inside a word or a code span's edge. */
export const CITATION = /(?<![\w`])_([A-Z][^_`\n]*)_(?![\w`])/g;

/** A Markdown text's ## heading names. */
export const sectionHeadings = (text: string): Set<string> =>
  new Set(
    text
      .split("\n")
      .filter((l) => l.startsWith("## "))
      .map((l) => l.slice(3).trim()),
  );

/** The names TEXT cites in italics (CITATION), outside fences and code spans, in order. */
export function citedNames(text: string): string[] {
  let fence = false;
  const prose: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence) prose.push(line.replace(/(`+)[^`]*?\1/g, " "));
  }
  return [...prose.join("\n").matchAll(CITATION)].map((m) => m[1]);
}

/**
 * One line per name planner.md in DOCSDIR cites in italics that is none of its ##
 * headings and not NOT_HANDBOOK (RISA-1921); none without the file.
 */
export function badCitations(docsDir: string): string[] {
  const file = join(docsDir, "planner.md");
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  const headings = sectionHeadings(text);
  return [...new Set(citedNames(text))]
    .filter((name) => !NOT_HANDBOOK.has(name) && !headings.has(name))
    .map(
      (name) =>
        `${DOCS}/planner.md cites _${name}_, no ## heading of it: name a heading, or make it bold (**${name}**) if it is no section`,
    );
}

const git = (root: string, ...args: string[]) =>
  spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });

/**
 * The newest v* tag reachable from HEAD, or undefined.
 */
export function latestTag(root: string) {
  const r = git(root, "tag", "-l", "v*", "--merged", "HEAD", "--sort=-v:refname");
  return r.status === 0 ? r.stdout.split("\n").find(Boolean) : undefined;
}

/**
 * A doc's ## headings and its last heading (any level).
 */
const outline = (markdown: string) => {
  const heads = headingsOf(markdown.split("\n")).filter((h) => h !== undefined);
  return { sections: heads.filter((h) => h.level === 2).map((h) => h.text), last: heads.at(-1)?.text };
};

/** The items of a not in b's longest common subsequence with it. */
const outOfOrder = (a: string[], b: string[]) => {
  const n = a.length;
  const m = b.length;
  const len = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const kept = new Set();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) {
      kept.add(a[i]);
      i++;
      j++;
    } else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return a.filter((h) => !kept.has(h));
};

/**
 * The heading changes between two versions of a doc: each with the headings a
 * CHANGELOG line may name for it (any one does) and what changed.
 */
export function headingDiff(before: string, after: string): { headings: string[]; what: string }[] {
  const a = outline(before);
  const b = outline(after);
  const changes = [];
  for (const h of a.sections)
    if (!b.sections.includes(h)) changes.push({ headings: [h], what: `"${h}" is gone` });
  for (const h of b.sections)
    if (!a.sections.includes(h)) changes.push({ headings: [h], what: `"${h}" is new` });
  const common = b.sections.filter((h) => a.sections.includes(h));
  const was = a.sections.filter((h) => b.sections.includes(h));
  for (const h of outOfOrder(common, was)) changes.push({ headings: [h], what: `"${h}" moved` });
  if (a.last !== undefined && b.last !== undefined && a.last !== b.last)
    changes.push({ headings: [b.last, a.last], what: `the last section is "${b.last}" (was "${a.last}")` });
  return changes;
}

/**
 * The lines of CHANGELOG.md's first ## section whose heading matches RE (none without one).
 */
const sectionLines = (root: string, re: RegExp) => {
  const file = join(root, "CHANGELOG.md");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  const heads = headingsOf(lines);
  const start = heads.findIndex((h) => h?.level === 2 && re.test(h.text));
  if (start < 0) return [];
  const end = heads.findIndex((h, i) => i > start && h !== undefined && h.level <= 2);
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((l: string) => l.trim());
};

/**
 * The lines under CHANGELOG.md's `## Unreleased` heading (none without one).
 */
export const unreleasedLines = (root: string) => sectionLines(root, /^unreleased$/i);

/**
 * The pending release's lines (RISA-1165): those under `## v<version>` when <version>
 * is package.json's and no v<version> tag is reachable from HEAD yet, as on a release
 * bump commit before its tag; else none.
 */
export function pendingLines(root: string) {
  let version;
  try {
    version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`docs-headings: reading ${join(root, "package.json")} failed: ${message}`);
    return [];
  }
  if (typeof version !== "string" || !version) return [];
  const tag = `v${version}`;
  const r = git(root, "tag", "-l", tag, "--merged", "HEAD");
  if (r.status !== 0 || r.stdout.trim()) return [];
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return sectionLines(root, new RegExp(`^${escaped}$`));
}

const READER = "types/hub-read.d.mts";

/**
 * The member names of TEXT's `HubReader` interface, in order (none without one).
 */
export function readerMembers(text: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^\s*(export\s+)?interface\s+HubReader\b/.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*}/.test(line)) break;
    const m = /^\s+(\w+)\(/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/**
 * Each HubReader member added or removed since the newest tag, with a line naming it
 * and HubReader; none with no tag or no reader file at the tag.
 * `root` is the repo.
 */
export function readerChanges(root: string, tag = latestTag(root)): { member: string; line: string }[] {
  if (!tag) return [];
  const old = git(root, "show", `${tag}:${READER}`);
  if (old.status !== 0) return [];
  const file = join(root, READER);
  const before = readerMembers(old.stdout);
  const after = existsSync(file) ? readerMembers(readFileSync(file, "utf8")) : [];
  const note = `no CHANGELOG.md line under "## Unreleased" names HubReader and`;
  return [
    ...before
      .filter((m) => !after.includes(m))
      .map((m) => ({ member: m, line: `${READER}: HubReader lost ${m}() since ${tag}; ${note} ${m}` })),
    ...after
      .filter((m) => !before.includes(m))
      .map((m) => ({ member: m, line: `${READER}: HubReader gained ${m}() since ${tag}; ${note} ${m}` })),
  ];
}

/**
 * The heading changes since the newest tag that no unreleased CHANGELOG line names,
 * one line each, then the HubReader members likewise (readerChanges); none without a tag.
 * `root` is the repo.
 */
export function unloggedHeadingChanges(root: string): string[] {
  const tag = latestTag(root);
  if (!tag) return [];
  const tagged = git(root, "ls-tree", "--name-only", `${tag}:${DOCS}`);
  const now = existsSync(join(root, DOCS)) ? readdirSync(join(root, DOCS)) : [];
  const names = [...new Set([...(tagged.status === 0 ? tagged.stdout.split("\n") : []), ...now])]
    .filter((f: string) => f.endsWith(".md"))
    .sort();
  const logged = [...unreleasedLines(root), ...pendingLines(root)];
  const out: string[] = [];
  for (const name of names) {
    const old = git(root, "show", `${tag}:${DOCS}/${name}`);
    const before = old.status === 0 ? old.stdout : "";
    const file = join(root, DOCS, name);
    const after = existsSync(file) ? readFileSync(file, "utf8") : "";
    for (const c of headingDiff(before, after)) {
      const named = logged.some((l) => l.includes(name) && c.headings.some((h) => l.includes(h)));
      if (!named)
        out.push(
          `${DOCS}/${name}: ${c.what} since ${tag}; no CHANGELOG.md line under "## Unreleased" names ${name} and "${c.headings[0]}"`,
        );
    }
  }
  for (const c of readerChanges(root, tag))
    if (!logged.some((l) => l.includes("HubReader") && l.includes(c.member))) out.push(c.line);
  return out;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

if (isMain()) {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const out = [
    ...unpinnedDocs(join(root, DOCS)),
    ...badCitations(join(root, DOCS)),
    ...unloggedHeadingChanges(root),
  ];
  if (out.length) {
    for (const line of out) console.log(line);
    process.exit(1);
  }
  console.log(
    "docs headings: every generic role doc ends with its pinned heading, planner.md cites only its own headings, and each heading or HubReader change since the last tag is in CHANGELOG.md",
  );
}
