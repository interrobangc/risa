// GitHub's copy of a landing's branch, looked at before its steps (RISA-6210): its commits the landing lacks. Its git
// commands over the network run as the landing's other steps do, so a signal ends them, each with a limit of its own.
import { readFileSync } from "node:fs";
import { ciClient } from "../testing/door.ts";
import { type CheckAnswer, failed } from "./check-answer.ts";
import { type Attempt, tail } from "./check-groups.ts";

/** What the look at the copy takes of an attempt. */
type Looking = Pick<Attempt, "dir" | "env" | "groups" | "file" | "branch" | "home" | "out" | "git">;

/** How long one git command over the network may take. */
const REMOTE_MS = 60_000;

/** How many of the commits only GitHub's copy has are named. */
const NAMED_COMMITS = 10;

/**
 * Git ARGS over the network in A's worktree, with no prompt and an end after LIMITMS, its words in the log NAME: its
 * stdout, or null and why.
 */
async function limited(
  a: Looking,
  limitMs: number,
  name: string,
  args: string[],
): Promise<{ out: string; why?: never } | { out: null; why: string }> {
  const { errLines, gitEnv } = await ciClient();
  const [log, out] = [a.file(`${name}.log`), a.file(`${name}.out`)];
  const env = { ...gitEnv(["-C", a.dir], a.env), GIT_TERMINAL_PROMPT: "0" };
  let timer: NodeJS.Timeout | undefined;
  let late = false;
  const onStart = (pid: number) => {
    timer = setTimeout(() => {
      late = true;
      void a.groups.end([pid]);
    }, limitMs);
  };
  const code = await a.groups.run("git", args, { cwd: a.dir, env, log, out, onStart });
  clearTimeout(timer);
  if (code === 0) return { out: readFileSync(out, "utf8") };
  if (late) return { out: null, why: `no answer in ${limitMs / 1000} s` };
  return { out: null, why: errLines(tail(log)) || `exit ${code}` };
}

/** Git ARGS over the network in A's worktree, as `limited` says, by the usual limit. */
export const remoteGit = (a: Looking, name: string, ...args: string[]) => limited(a, REMOTE_MS, name, args);

/**
 * The commits GitHub's copy of attempt A's branch has and the landing doesn't, as a failure: `pr` never forces its
 * push, so it would be refused there, after every other step. Null: none, no copy yet, or it can't be read, which is
 * said, with git's reason.
 */
export async function pushedAhead(a: Looking, limitMs = REMOTE_MS): Promise<CheckAnswer | null> {
  const unread = (why: string) => {
    a.out(
      `check-and-land: GitHub's copy of ${a.branch} can't be read (${why}): the push will say if it has other commits`,
    );
    return null;
  };
  const here = (...args: string[]): string | null => {
    try {
      return a.git(...args);
    } catch {
      // fallback: a commit not here yet is fetched, and one that can't be read is said by unread
      return null;
    }
  };
  const ref = `refs/heads/${a.branch}`;
  const listed = await limited(a, limitMs, "pushed-copy", ["ls-remote", "origin", ref]);
  if (listed.out === null) return unread(listed.why);
  const pushed = listed.out.split(/\s/)[0];
  if (!pushed) return null;
  if (here("cat-file", "-e", `${pushed}^{commit}`) === null) {
    const fetch = ["fetch", "--quiet", "--no-tags", "origin", ref];
    const fetched = await limited(a, limitMs, "pushed-copy-fetch", fetch);
    if (fetched.out === null) return unread(fetched.why);
  }
  const extra = here("log", "--format=%h %s", `HEAD..${pushed}`);
  if (extra === null) return unread(`git can't list its commits from ${pushed.slice(0, 7)}`);
  const commits = extra.split("\n").filter(Boolean);
  if (!commits.length) return null;
  const more = commits.length - NAMED_COMMITS;
  return failed(
    [
      `GitHub's copy of ${a.branch} has ${commits.length} commit(s) yours lacks, and the push is never forced:`,
      ...commits.slice(0, NAMED_COMMITS).map((c) => `  ${c}`),
      ...(more > 0 ? [`  and ${more} more`] : []),
      `Merge them in ${a.home}: \`git merge ${pushed}\`, or \`git merge -s ours ${pushed}\` once you have seen that yours holds all of their work`,
    ].join("\n"),
  );
}
