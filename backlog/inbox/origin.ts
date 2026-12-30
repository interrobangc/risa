// The origin writer: an edit of plans/inbox.md as a commit built on
// origin/dev's tip and pushed there (`backlog inbox add|move|edit|remove`). It reads
// and writes no working tree, index or HEAD: blobs, a tree from a temporary
// index, commit-tree, a push without force, and the remote-tracking ref.
//
//   1. fetch origin/dev;
//   2. under the backlog lock, when local dev is ahead of origin/dev by backlog
//      commits only (one parent, the Backlog-Tool: trailer, only the backlog
//      files), push local dev first (a fast-forward), so the inbox commit sits
//      on top of them and the pickup is a fast-forward. A commit of the user's
//      own is never pushed: the inbox commit then goes on origin/dev's tip;
//   3. apply the edit to origin/dev's copy (the edit also sees local dev's
//      committed copy, to know what `ingest` filed but hasn't pushed), commit
//      it on that tip, changing only the inbox, and push it to dev. A rejected
//      push is fetched and rebuilt on the new tip, TRIES times in all; then it
//      fails and nothing was written.
//
// The pickup (`dev-sync`) is the caller's, after this returns.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as amend from "../storage/amend.ts";
import { BacklogError } from "../items.ts";
import { gitMissingPath } from "../../loops/shared/is-main.mjs";

/** Pushes tried before the writer gives up. */
export const TRIES = 5;
const GIT_TIMEOUT_MS = 120_000;

export interface OriginWrite {
  /** the main checkout (its object store and refs) */
  main: string;
  /** its git dir, for the temporary index */
  gitDir: string;
  /** the project's name, which the temporary index carries */
  name: string;
  remote: string;
  trunk: string;
  rel: string;
  /** what a backlog commit may change */
  backlogFiles: string[];
  withLock: <T>(fn: () => T) => T;
  message: amend.Write;
  edit: (originText: string, localText: string | null) => string;
  /** after the first fetch, before anything is pushed (a throw stops it): the fetched tip and its file */
  precheck?: (tip: string, text: string | null) => void;
  log?: (line: string) => void;
}

/**
 * Push one inbox edit to origin/dev. Returns the pushed commit, or null when
 * the edit changed nothing.
 */
export function pushInboxEdit(o: OriginWrite): { commit: string | null; tries: number; text: string | null } {
  const log = o.log ?? ((line: string) => console.error(line));
  const tryGit = (...args: string[]) => {
    try {
      return run(o.main, args).trim();
    } catch {
      // fallback: each caller says or settles its refused fetch or missing ref
      return null;
    }
  };
  const tracking = `refs/remotes/${o.remote}/${o.trunk}`;
  const local = `refs/heads/${o.trunk}`;
  /** Fetches the trunk and returns its tip: each read once per fetch (RISA-3996). */
  const fetch = (): string => {
    if (tryGit("fetch", "--quiet", o.remote, o.trunk) === null)
      throw new BacklogError(`couldn't fetch ${o.remote}/${o.trunk}; nothing was written`);
    const tip = tryGit("rev-parse", "--verify", "--quiet", tracking);
    if (!tip) throw new BacklogError(`${o.remote} has no ${o.trunk}; nothing was written`);
    return tip;
  };
  const push = (sha: string) => pushTo(o, sha);

  let tip = fetch();
  let text = show(o.main, tip, o.rel);
  o.precheck?.(tip, text);
  const ahead = pushAhead({ ...o, log }, tip);
  // A push of local dev moved the tip to it; else the tip and its file stand.
  if (ahead.pushed === "pushed") {
    tip = ahead.here;
    text = show(o.main, tip, o.rel);
  }
  // Local dev's file: the sha read under the lock, the tip's text when they are one commit.
  let localText = ahead.here === tip ? text : show(o.main, ahead.here, o.rel);

  const tmpIndex = join(o.gitDir, `${o.name}-inbox-index-${process.pid}`);
  try {
    for (let tries = 1; tries <= TRIES; tries++) {
      if (tries > 1) {
        tip = fetch();
        text = show(o.main, tip, o.rel);
        localText = show(o.main, local, o.rel);
      }
      if (text === null)
        throw new BacklogError(`${o.remote}/${o.trunk} has no ${o.rel}; nothing was written`);
      let next;
      try {
        next = o.edit(text, localText);
      } catch (e) {
        if (e instanceof BacklogError) throw new BacklogError(`${e.message}; nothing was written`);
        throw e;
      }
      if (next === text) return { commit: null, tries, text };
      const env = { GIT_INDEX_FILE: tmpIndex };
      run(o.main, ["read-tree", tip], { env });
      const blob = run(o.main, ["hash-object", "-w", "--stdin"], { input: next }).trim();
      run(o.main, ["update-index", "--add", "--cacheinfo", `100644,${blob},${o.rel}`], { env });
      const tree = run(o.main, ["write-tree"], { env }).trim();
      const commit = run(o.main, ["commit-tree", tree, "-p", tip, "-F", "-"], {
        input: amend.writeMessage(o.message),
      }).trim();
      if (push(commit)) return { commit, tries, text: next };
      if (tries < TRIES) log(`${o.remote}/${o.trunk} moved; building the edit on its new tip`);
    }
  } finally {
    rmSync(tmpIndex, { force: true });
  }
  throw new BacklogError(
    `${o.remote}/${o.trunk} refused ${TRIES} pushes (it kept moving, or the push fails); nothing was written`,
  );
}

export interface TrunkPush {
  main: string;
  remote: string;
  trunk: string;
  backlogFiles: string[];
  withLock: <T>(fn: () => T) => T;
  log?: (line: string) => void;
}

/** What pushBacklogAhead did. */
export type PushedAhead = "even" | "pushed" | "own" | "behind" | "refused";

/** Push `sha` to the remote's trunk, never forced; the tracking ref follows. */
function pushTo(o: TrunkPush, sha: string): boolean {
  try {
    run(o.main, ["push", "--quiet", o.remote, `${sha}:refs/heads/${o.trunk}`]);
  } catch {
    // fallback: a refused push is the caller's answer to handle
    return false;
  }
  try {
    run(o.main, ["update-ref", `refs/remotes/${o.remote}/${o.trunk}`, sha]);
  } catch {
    // fallback: the next fetch sets it
  }
  return true;
}

/**
 * The trunk writer's rule, after a fetch: under the backlog lock, when local trunk is
 * ahead of the fetched remote trunk by backlog commits only (one parent, the
 * Backlog-Tool: trailer, only the backlog files), push it (a fast-forward). A commit of
 * the user's own is never pushed: it is logged and nothing goes.
 * Returns what happened:
 *   nothing to push, pushed, a commit of the user's own in the way, local not ahead
 *   (diverged or behind), or the push refused
 */
export function pushBacklogAhead(o: TrunkPush): PushedAhead {
  return pushAhead(o).pushed;
}

/**
 * pushBacklogAhead, with the tracking tip `there` when the caller just fetched it (not
 * read again), and local trunk's sha as read under the lock.
 */
function pushAhead(o: TrunkPush, there?: string): { pushed: PushedAhead; here: string } {
  const log = o.log ?? ((line: string) => console.error(line));
  const git = (...args: string[]) => run(o.main, args).trim();
  const tracking = `refs/remotes/${o.remote}/${o.trunk}`;
  const local = `refs/heads/${o.trunk}`;
  const isBacklogCommit = (sha: string) => isBacklogOnly(o.main, sha, o.backlogFiles);
  return o.withLock(() => {
    const here = git("rev-parse", local);
    const result = (pushed: PushedAhead) => ({ pushed, here });
    there ??= git("rev-parse", tracking);
    if (here === there) return result("even");
    try {
      run(o.main, ["merge-base", "--is-ancestor", there, here]);
    } catch {
      return result("behind");
    }
    const own = git("rev-list", `${there}..${here}`).split("\n").filter(Boolean);
    if (!own.every(isBacklogCommit)) {
      log(`${o.trunk} has a commit of your own that isn't pushed: it stays yours to push`);
      return result("own");
    }
    if (!pushTo(o, here)) return result("refused");
    log(`pushed ${own.length} backlog commit(s) of ${o.trunk} first`);
    return result("pushed");
  });
}

/**
 * Whether SHA, in the checkout MAIN, is a backlog commit: one parent, the Backlog-Tool:
 * trailer, and only BACKLOG_FILES changed.
 */
export function isBacklogOnly(main: string, sha: string, backlogFiles: string[]): boolean {
  const git = (...args: string[]) => run(main, args).trim();
  const parents = git("rev-list", "--parents", "-n", "1", sha).split(" ").length - 1;
  if (parents !== 1) return false;
  if (!amend.parseMessage(run(main, ["log", "-1", "--format=%B", sha])).backlog) return false;
  const files = git("diff-tree", "--no-commit-id", "--name-only", "-r", sha).split("\n").filter(Boolean);
  return files.length > 0 && files.every((f: string) => backlogFiles.includes(f));
}

/** A file at a commit, or null. */
function show(cwd: string, rev: string, rel: string): string | null {
  try {
    // In git's own words, never translated: gitMissingPath reads them.
    return run(cwd, ["show", `${rev}:${rel}`], { env: { LC_ALL: "C" } });
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    // No local trunk branch holds no file either.
    if (!gitMissingPath(why) && !/^fatal: invalid object name '/m.test(why))
      console.error(`origin: reading ${rel} at ${rev} failed: ${why.split("\n").at(-1)}`);
    return null;
  }
}

/** git with the output untouched, optional stdin and env. */
function run(
  cwd: string,
  args: string[],
  { input, env }: { input?: string; env?: Record<string, string> } = {},
) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    input,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  });
}
