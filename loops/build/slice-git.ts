// Git for a slice's start, rerun and model: an answer, or a Failure whose message is one line (RISA-5043).
import { spawnSync } from "node:child_process";

/** What a slice's command can't do; its message is the line it prints. */
export class Failure extends Error {}

/** The last line of OUT that says something. */
export const lastLine = (out: string) =>
  out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? "";

/** The main checkout: RISA_MAIN, else the repo's first worktree from CWD; LOST words git giving none, by its exit. */
export function mainCheckout(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
  lost: (exit: number | null) => string = () => "not in a git repository",
) {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = r.status === 0 ? r.stdout.split("\n")[0]?.replace(/^worktree /, "") : "";
  if (!first) throw new Failure(lost(r.status));
  return first;
}

/** git in DIR: its trimmed stdout, or a Failure naming git's error. */
export function git(dir: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0)
    throw new Failure(`git ${args.join(" ")}: ${lastLine(`${r.stderr ?? ""}`) || `exit ${r.status}`}`);
  return (r.stdout ?? "").trim();
}

/** The worktree BRANCH is checked out in, from MAIN's worktree list, else null. */
export function checkedOutAt(main: string, branch: string) {
  let dir: string | null = null;
  for (const line of git(main, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) dir = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}
