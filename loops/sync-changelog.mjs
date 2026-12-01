// The CHANGELOG in `risa sync`'s merge of the trunk into a branch (RISA-1339). Git's
// line merge put a branch's Unreleased lines under the trunk's newly released section
// and swapped that section's lines for the branch's; `docs:headings` then failed. When
// the trunk changed CHANGELOG.md since the merge base, prd.sh's sync_merge runs
// `node sync-changelog.mjs apply <dir>` mid-merge, which writes and stages:
//
// - the trunk's text before `## Unreleased`, and its released sections, byte for byte;
// - `## Unreleased`: the trunk's Unreleased, then the branch's own Unreleased lines
//   (those not in the merge base's file) that the trunk has nowhere, each under its
//   `###` subsection (one the trunk's Unreleased lacks comes after its last).
//
// A file on either side without a `## Unreleased` heading is left to git's merge.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const UNRELEASED = "## Unreleased";

/**
 * Split TEXT at its `## Unreleased` heading: the text before it, the Unreleased body,
 * and the rest from the next `## ` heading on (empty when there is none).
 * @param {string} text
 * @returns {{ head: string, body: string[], rest: string } | null}
 */
export function splitChangelog(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trimEnd() === UNRELEASED);
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return {
    head: lines
      .slice(0, at)
      .map((l) => `${l}\n`)
      .join(""),
    body: lines.slice(at + 1, end),
    rest: lines.slice(end).join("\n"),
  };
}

/**
 * Unreleased BODY lines as subsections: [{ title, lines }], title "" for lines before
 * any `###`. Blank lines are dropped.
 * @param {string[]} body
 */
function subsections(body) {
  /** @type {{ title: string, lines: string[] }[]} */
  const out = [{ title: "", lines: [] }];
  for (const l of body) {
    if (l.startsWith("### ")) out.push({ title: l.trimEnd(), lines: [] });
    else if (l.trim()) out.at(-1)?.lines.push(l.trimEnd());
  }
  return out;
}

/** The trimmed non-blank lines of TEXT. */
const lineSet = (/** @type {string} */ text) =>
  new Set(
    text
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim()),
  );

/**
 * The CHANGELOG a sync's merge should leave: TRUNK's released sections and the text
 * before Unreleased as they are, Unreleased as TRUNK's plus BRANCH's own lines
 * (not in BASE, the merge base's file) that TRUNK lacks. Null when either side has no
 * `## Unreleased` heading.
 * @param {{ branch: string, trunk: string, base?: string }} sides
 * @returns {string | null}
 */
export function rebuildChangelog({ branch, trunk, base = "" }) {
  const t = splitChangelog(trunk);
  const b = splitChangelog(branch);
  if (!t || !b) return null;
  const known = lineSet(trunk);
  const inBase = lineSet(base);
  const sections = subsections(t.body);
  for (const { title, lines } of subsections(b.body)) {
    const own = lines.filter((l) => !inBase.has(l) && !known.has(l));
    if (!own.length) continue;
    let into = sections.find((s) => s.title === title);
    if (!into) sections.push((into = { title, lines: [] }));
    into.lines.push(...own);
    for (const l of own) known.add(l);
  }
  const parts = [];
  for (const { title, lines } of sections) {
    if (title) parts.push(title);
    if (lines.length) parts.push(lines.join("\n"));
  }
  const unreleased = [UNRELEASED, ...parts].join("\n\n");
  if (!t.rest) return `${t.head}${unreleased}\n`;
  return `${t.head}${unreleased}\n\n${t.rest}`;
}

/**
 * Git's copy of FILE at REV in DIR, or "" when it has none.
 * @param {string} dir @param {string} rev @param {string} file
 */
function show(dir, rev, file) {
  try {
    return execFileSync("git", ["-C", dir, "show", `${rev}:${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return "";
  }
}

/**
 * Mid-merge in DIR (MERGE_HEAD set): when the merged-in side changed FILE since the
 * merge base, write the rebuilt CHANGELOG and stage it. Returns whether it did.
 * @param {string} dir @param {string} [file]
 */
export function applyInMerge(dir, file = "CHANGELOG.md") {
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  let baseRev = "";
  try {
    baseRev = git("merge-base", "HEAD", "MERGE_HEAD");
  } catch {
    /* no common history: every branch line is its own */
  }
  const trunk = show(dir, "MERGE_HEAD", file);
  const branch = show(dir, "HEAD", file);
  const base = baseRev ? show(dir, baseRev, file) : "";
  if (!trunk || !branch || trunk === base) return false;
  const text = rebuildChangelog({ branch, trunk, base });
  if (text === null) return false;
  writeFileSync(join(dir, file), text);
  git("add", "--", file);
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd, dir] = process.argv.slice(2);
  if (cmd !== "apply" || !dir) {
    console.error("usage: sync-changelog.mjs apply <dir>");
    process.exit(2);
  }
  if (applyInMerge(dir)) console.log("CHANGELOG.md: kept the branch's Unreleased lines under Unreleased");
}
