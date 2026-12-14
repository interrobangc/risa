// topic-folder.mjs: what a folder at .loops/<name> is to a start of its topic (RISA-2232).
// The dispatcher's start and `risa start` count it as the topic's worktree only when
// `git worktree list --porcelain` names it on a branch of the start's kind (prd/, plan/);
// a leftover holding nothing but node_modules goes, and anything else refuses the start,
// so a stray folder never reads as a worktree that is there.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";

/** The entries a refusal names, at most. */
const SHOWN = 3;

/** PATH resolved through its links (macOS's /var is /private/var), else as given. */
function real(/** @type {string} */ path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The branch (refs/heads/ dropped) MAIN's repo has checked out at DIR, "" detached, null unlisted. */
function listedBranch(/** @type {string} */ main, /** @type {string} */ dir) {
  const r = spawnSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return null;
  const want = real(dir);
  for (const block of r.stdout.split("\n\n")) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined || real(path) !== want) continue;
    return lines.find((l) => l.startsWith("branch "))?.slice("branch refs/heads/".length) ?? "";
  }
  return null;
}

/**
 * @typedef {{ state: "none" }
 *   | { state: "worktree" }
 *   | { state: "stray", clear: () => string }
 *   | { state: "refused", line: string }} TopicFolder
 */

/**
 * The folder DIR to a start whose branches begin PREFIX, in MAIN's repo: "none" (nothing
 * there), "worktree" (listed on a PREFIX branch), "stray" (unlisted, nothing but
 * node_modules: its `clear` removes it and returns the one line saying so) or "refused"
 * (anything else: the one line naming it and its first entries).
 * @param {{ main: string, dir: string, prefix: string }} o
 * @returns {TopicFolder}
 */
export function topicFolder({ main, dir, prefix }) {
  if (!existsSync(dir)) return { state: "none" };
  const branch = listedBranch(main, dir);
  if (branch && branch.startsWith(prefix)) return { state: "worktree" };
  const isDir = statSync(dir).isDirectory();
  const entries = isDir ? readdirSync(dir).sort() : [];
  if (isDir && entries.every((e) => e === "node_modules"))
    return {
      state: "stray",
      clear: () => {
        rmSync(dir, { recursive: true, force: true });
        return `${dir} wasn't a worktree and held only node_modules: removed it, starting fresh`;
      },
    };
  const shown = entries.slice(0, SHOWN).join(", ") + (entries.length > SHOWN ? ", …" : "");
  const what = isDir ? `holds ${shown}` : "is a file";
  return {
    state: "refused",
    line: `${dir} isn't a ${prefix} worktree and ${what}: move it away and start again; nothing started`,
  };
}
