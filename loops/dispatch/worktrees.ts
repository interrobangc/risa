// A project's .loops worktrees (cut from facts.ts), and the longest a command the dispatcher runs may
// take. Light: the door loads it at once, and run.ts, which bounds every command by runLimit, doesn't.
import { execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import type { Bounds } from "../landing/door.ts";
import { kindOfName } from "../roles/door.ts";

/**
 * The longest any other command a tick runs may take (RISA-1094): past it the command is
 * killed and the call reads as failed, so a hung one ends the tick rather than hold it, and a
 * stop with it, for good. RISA_DISPATCH_RUN_SECS overrides it (the tests' short limit).
 */
export const RUN_TIMEOUT_MS = 120_000;
/** A tick's limit for a command: RISA_DISPATCH_RUN_SECS, else RUN_TIMEOUT_MS. */
export const runLimit = (env = process.env) =>
  Number(env.RISA_DISPATCH_RUN_SECS) > 0 ? Number(env.RISA_DISPATCH_RUN_SECS) * 1000 : RUN_TIMEOUT_MS;
/** What git's reads of one topic may take of that, where a tick reads many topics: a hung one leaves the others time. */
export const topicLimit = () => Math.max(1, Math.ceil(runLimit() / 6));
/** The bounds of a tick's read of many topics (landing's), UNREAD told of each it gives no answer on; MS for all of it. */
export const tickBounds = (unread: Bounds["unread"], ms = runLimit()): Bounds => ({
  ms,
  topicMs: topicLimit(),
  unread,
});

/**
 * The longest a session's launch may take: a loaded machine's start still makes progress past
 * RUN_TIMEOUT_MS, and killing it there only makes the next one start over (RISA-5034).
 */
export const LAUNCH_TIMEOUT_MS = 300_000;
/** A launch's limit: RISA_DISPATCH_RUN_SECS, else LAUNCH_TIMEOUT_MS. */
export const launchLimit = (env = process.env) =>
  Number(env.RISA_DISPATCH_RUN_SECS) > 0 ? runLimit(env) : LAUNCH_TIMEOUT_MS;

/** A removal's own limit: one killed part way leaves a half-deleted worktree, so it gets longer than a tick's other commands. */
const REMOVAL_TIMEOUT_MS = 10 * 60_000;
export const removalLimit = () => Math.max(REMOVAL_TIMEOUT_MS, runLimit());

/**
 * The .loops worktrees in PORCELAIN (`git worktree list --porcelain` of MAIN): { name, branch, dir }
 * for each on a branch, and { name, branch: "", dir, detached: true } for a detached plan-<topic>
 * checkout (a store topic's planner). Any other detached worktree is left out.
 */
export function parseWorktrees(
  porcelain: string,
  main: string,
): { name: string; branch: string; dir: string; detached?: boolean }[] {
  const loops = join(main, ".loops");
  const out = [];
  let dir = "";
  for (const l of porcelain.split("\n")) {
    if (l.startsWith("worktree ")) dir = l.slice(9);
    else if (dirname(dir) !== loops) continue;
    else if (l.startsWith("branch "))
      out.push({ name: basename(dir), branch: l.slice(7).replace(/^refs\/heads\//, ""), dir });
    else if (l === "detached" && kindOfName(basename(dir)) === "plan")
      out.push({ name: basename(dir), branch: "", dir, detached: true });
  }
  return out;
}

/** The .loops worktrees: parseWorktrees of MAIN's, read within TIMEOUT ms. */
export function worktreesOf(main: string, timeout = runLimit()) {
  return parseWorktrees(
    execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      timeout,
      killSignal: "SIGKILL",
    }),
    main,
  );
}
