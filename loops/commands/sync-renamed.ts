// sync-renamed.ts: after sync's merge, the imports the merge left pointing at a file the trunk
// renamed or removed (RISA-3944). Git merges cleanly when the trunk renames machine.mjs to
// machine.ts and the branch adds a file importing ./machine.mjs; the break shows only when the
// command runs. This names each such line, so the sync can report it.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";

/** A git step that failed: its command and its stderr (sync turns it into a loud exit). */
export class GitFailed extends Error {}

/** `git ARGS` in DIR with ENV: its stdout; a code outside OK throws GitFailed. */
function git(dir: string, args: string[], env: NodeJS.ProcessEnv, ok: number[] = [0]): string {
  const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8", maxBuffer: Infinity });
  if (r.error || r.status === null || !ok.includes(r.status))
    throw new GitFailed(
      `git ${args.join(" ")} failed (${r.error?.message ?? `exit ${r.status}`}): ${(r.stderr ?? "").trim()}`,
    );
  return r.stdout ?? "";
}

/** The paths the trunk removed (to "") or renamed (to the new name) since BASE, from `--name-status -z`. */
function moved(dir: string, base: string, trunk: string, env: NodeJS.ProcessEnv): Map<string, string> {
  const out = git(dir, ["diff", "-z", "--name-status", "-M", "--diff-filter=DR", base, trunk], env);
  const parts = out.split("\0");
  const map = new Map<string, string>();
  for (let i = 0; i < parts.length && parts[i];) {
    const status = parts[i];
    if (status.startsWith("R")) {
      map.set(parts[i + 1], parts[i + 2]);
      i += 3;
    } else {
      map.set(parts[i + 1], "");
      i += 2;
    }
  }
  return map;
}

/** The lines git grep picks: a relative specifier after from, import or require. */
const GREP = `(from|import|require)[[:space:]]*[(]?[[:space:]]*["'][.][.]?/`;
/** Each relative specifier on a line: `from "./x"`, `import("./x")`, `import "./x"`, `require("./x")`. */
const SPEC = /\b(?:from|import|require)\s*\(?\s*(["'])(\.\.?\/[^"']*)\1/g;

/**
 * The imports at DIR's HEAD that point at a file the trunk TRUNK removed or renamed since its
 * merge base with BEFORE (the branch's tip before the merge), and that no longer exists at HEAD:
 * `<file>:<line> imports <specifier>, which <trunk> renamed to <new>` (or `removed`). A `.mjs`
 * kept beside its `.ts` still exists, so it is never named. A git failure throws GitFailed.
 */
export function staleImports(
  dir: string,
  before: string,
  trunk: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const base = git(dir, ["merge-base", before, trunk], env).trim();
  const gone = moved(dir, base, trunk, env);
  if (!gone.size) return [];
  const present = new Set(git(dir, ["ls-tree", "-r", "-z", "--name-only", "HEAD"], env).split("\0"));
  // git grep exits 1 when nothing matches.
  const hits = git(
    dir,
    ["grep", "-nE", "--no-color", GREP, "HEAD", "--", "*.ts", "*.mjs", "*.js"],
    env,
    [0, 1],
  );
  const lines: string[] = [];
  for (const hit of hits.split("\n")) {
    const m = /^HEAD:(.+?):(\d+):(.*)$/.exec(hit);
    if (!m) continue;
    const [, file, line, text] = m;
    for (const [, , spec] of text.matchAll(SPEC)) {
      const target = posix.normalize(posix.join(posix.dirname(file), spec));
      if (!gone.has(target) || present.has(target)) continue;
      const to = gone.get(target);
      lines.push(`${file}:${line} imports ${spec}, which ${trunk} ${to ? `renamed to ${to}` : "removed"}`);
    }
  }
  return lines;
}
