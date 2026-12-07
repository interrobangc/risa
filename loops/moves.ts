// moves.ts: a diff's moves and the edits that only follow them (RISA-2572), so a slice
// check of a move runs the moved file's own tests and its importers', not every test
// reaching the files that only point at its new path. A move is pure when git finds it
// at 100% similarity, or when its content changed only in the paths it names: a
// relative path that resolves to the same file from the old and the new folder, or a
// path naming a moved file (by its name, the extension aside: land-fence.mjs and
// land-fence.ts are one). A follower is a file whose every changed line is such a path
// change. A file a move changed beyond that is a content change and counts as before.
//
// The check (check-hook.sh's unit step, check-tooling.mjs's diff) drops a pure move's
// old path and every follower that isn't a test file; the moved file (its new path) and
// a follower test stay. The rest waits for the wave's CI run, which runs the full set.
//
// CLI: node moves.ts --repo DIR --base REF < changed-files
//   → the changed files less those the moves drop, one a line, as given; a diff git
//     can't read passes through whole.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { isMain } from "./is-main.mjs";

/** A file git found moved from one path to another. */
export interface Move {
  from: string;
  to: string;
}

/** A diff's pure moves and the files whose edits only follow them. */
export interface Moves {
  moved: Move[];
  followers: string[];
}

/** One file's part of a diff: its paths (from === to unless moved), similarity, lines. */
export interface FileDiff {
  from: string;
  to: string;
  similarity: number | null;
  removed: string[];
  added: string[];
  binary: boolean;
  created: boolean;
  deleted: boolean;
}

const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A path-like run in a line: a word, a dotted name or a relative or folder path. */
const PATHISH = /[\w.@-]+(?:\/[\w.@-]+)*/g;

/** A file's extension, as a path names it: what makes a dotted token a path (RISA-2572). */
const EXTENSION = /\.(?:[cm]?[jt]sx?|d\.ts|sh|json|md|ya?ml|sql|html|css)$/;

/** A path's name without its extension: loops/land-fence.mjs → land-fence. */
const stem = (path: string): string => posix.basename(path).replace(EXTENSION, "");

/**
 * LINE with each path in it made comparable across a move: a relative path resolved
 * against DIR (the file's own folder, given for a moved file), and a path whose name is a
 * moved file's (old or new) the move's mark. Only a path counts: a token with a slash or
 * a file's extension, never a dotted call (config.get( beside a move of config.mjs).
 */
function canonical(line: string, moves: Move[], dir: string | null): string {
  return line.replace(PATHISH, (token) => {
    if (!isPath(token)) return token;
    const path =
      dir !== null && (token.startsWith("./") || token.startsWith("../"))
        ? posix.normalize(posix.join(dir, token))
        : token;
    const s = stem(path);
    const i = s === "" ? -1 : moves.findIndex((m) => stem(m.from) === s || stem(m.to) === s);
    return i < 0 ? path : `\u0000move${i}\u0000`;
  });
}

/** Whether a token is a path: it has a slash or a file's extension. */
const isPath = (token: string): boolean => token.includes("/") || EXTENSION.test(token);

/**
 * Whether a file's diff changes only paths: its removed and added lines, made comparable
 * (canonical), are the same lines. A moved file's relative paths resolve against its old
 * folder on the removed side and its new one on the added side. No changed line: only a
 * move at 100% is.
 */
export function onlyPaths(d: FileDiff, moves: Move[]): boolean {
  if (d.binary || d.created || d.deleted) return false;
  if (!d.removed.length && !d.added.length) return d.from !== d.to && d.similarity === 100;
  if (d.removed.length !== d.added.length) return false;
  const moved = d.from !== d.to;
  const was = d.removed.map((l) => canonical(l, moves, moved ? posix.dirname(d.from) : null)).sort();
  const is = d.added.map((l) => canonical(l, moves, moved ? posix.dirname(d.to) : null)).sort();
  return was.every((l, i) => l === is[i]);
}

/** A diff's pure moves and followers (Moves), from its files' diffs. */
export function movesOf(diffs: FileDiff[]): Moves {
  const all = diffs.filter((d) => d.from !== d.to).map((d) => ({ from: d.from, to: d.to }));
  const moved = all.filter((m) => {
    const d = diffs.find((x) => x.from === m.from && x.to === m.to);
    return d !== undefined && onlyPaths(d, all);
  });
  if (!moved.length) return { moved, followers: [] };
  const followers = diffs.filter((d) => d.from === d.to && onlyPaths(d, moved)).map((d) => d.to);
  return { moved, followers };
}

/**
 * CHANGED (a diff's files, read with no rename detection) less what MOVES drops: each pure
 * move's old path and each follower that isn't a test file.
 */
export function movedChanges(changed: string[], { moved, followers }: Moves): string[] {
  const drop = new Set([...moved.map((m) => m.from), ...followers.filter((f) => !TEST_FILE.test(f))]);
  return changed.filter((f) => !drop.has(f));
}

/** The files of `git diff -U0 -M` output (with --no-prefix: a header's paths are bare). */
export function parseDiff(text: string): FileDiff[] {
  const out: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let inHunk = false;
  for (const line of text.split("\n")) {
    const head = /^diff --git (\S+) (\S+)$/.exec(line);
    if (head) {
      cur = {
        from: head[1] ?? "",
        to: head[2] ?? "",
        similarity: null,
        removed: [],
        added: [],
        binary: false,
        created: false,
        deleted: false,
      };
      out.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (inHunk && line.startsWith("-")) cur.removed.push(line.slice(1));
    else if (inHunk && line.startsWith("+")) cur.added.push(line.slice(1));
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk) continue;
    else if (line.startsWith("rename from ")) cur.from = line.slice(12);
    else if (line.startsWith("rename to ")) cur.to = line.slice(10);
    else if (line.startsWith("similarity index ")) cur.similarity = Number.parseInt(line.slice(17), 10);
    else if (line.startsWith("new file mode")) cur.created = true;
    else if (line.startsWith("deleted file mode")) cur.deleted = true;
    else if (line.startsWith("Binary files")) cur.binary = true;
  }
  return out;
}

/**
 * The Moves of ROOT's diff against BASE (`BASE...HEAD`), among CHANGED only (a slice's
 * own changes when it merged the trunk); null when git can't tell.
 */
export function repoMoves(root: string, base: string, changed: string[]): Moves | null {
  if (!changed.length) return { moved: [], followers: [] };
  const r = spawnSync(
    "git",
    [
      "-C",
      root,
      "diff",
      "-U0",
      "-M",
      "--no-prefix",
      "--no-color",
      "--no-ext-diff",
      `${base}...HEAD`,
      "--",
      ...changed,
    ],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  if (r.status !== 0) return null;
  const own = new Set(changed);
  return movesOf(parseDiff(r.stdout).filter((d) => own.has(d.from) && own.has(d.to)));
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const repo = opt("--repo") ?? ".";
  const base = opt("--base");
  if (!base) {
    console.error("usage: moves.ts --repo DIR --base REF < changed-files");
    process.exit(2);
  }
  let piped = "";
  for await (const chunk of process.stdin) piped += chunk;
  const changed = piped.split("\n").filter(Boolean);
  const moves = repoMoves(repo, base, changed);
  const kept = moves ? movedChanges(changed, moves) : changed;
  if (kept.length) console.log(kept.join("\n"));
}
