// The backlog as files on the project's trunk (no `inbox.planning`): the main checkout's copies,
// and a write as one commit of exactly what it changed, amending HEAD when amend.ts says so. The
// lock every write on this machine takes is here, and the guards of a trunk commit. The keeper's
// staged work and their unstaged edits of other lines never go into a commit.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore } from "../../loops/config/config.ts";
import { withLock as withLockAt } from "../../loops/shared/lock.ts";
import { sleepSync } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { readText } from "../backlog-context.ts";
import type { BacklogRun } from "../backlog-context.ts";
import { BacklogError } from "../items.ts";
import * as amend from "./amend.ts";

// ---- the lock and the guards ------------------------------------------------

/** Run `fn` under the backlog lock (lock.ts), which a landing and a dev-sync take too. */
export const withLock = <T>(run: BacklogRun, fn: () => T): T =>
  withLockAt(run.lockDir, fn, {
    Error: BacklogError,
    what: "backlog",
    onWait: () =>
      run.warn(
        `waiting on the backlog lock (${run.lockDir}): another write or a landing on this machine holds it`,
      ),
  });

/** The main checkout is on the trunk and not mid-merge (a trunk commit's needs); returns its HEAD. */
export function checkTrunk(run: BacklogRun): string {
  const readHead = run.git(run.mainCheckout, "rev-parse", "HEAD");
  const branch = run.git(run.mainCheckout, "branch", "--show-current");
  if (branch !== run.TRUNK)
    throw new BacklogError(
      `the main checkout is on "${branch}", not ${run.TRUNK}; the backlog lives on ${run.TRUNK}`,
    );
  if (existsSync(join(run.gitDir, "MERGE_HEAD")))
    throw new BacklogError("the main checkout is in the middle of a merge; try again when it's done");
  return readHead;
}

/**
 * The switch-over guard: with an `inbox` group and no `inbox.planning`, refuse a trunk
 * write when the store holds the project's backlog (a move not pulled here). Best
 * effort: one fetch (none with FETCH false), else the last fetched copy, else it goes ahead.
 */
export function guardMoved({ STORE, PLANNING }: BacklogRun, { fetch }: { fetch: boolean }): void {
  if (!STORE || PLANNING) return;
  const to = planningStore({ inbox: { repo: STORE.repo, file: STORE.file, planning: true } });
  let text = null;
  try {
    text = storeFor(STORE.repo).read((to as { backlog: string }).backlog, { fetch });
  } catch {
    // fallback: no clone to make, or no store to reach: the write goes ahead
  }
  if (text !== null)
    throw new BacklogError(
      `the backlog moved to the inbox store (${STORE.repo}); run the pickup (dev-sync) and try again`,
    );
}

/** A file at a revision of the main checkout, or null. */
export const showAt = (run: BacklogRun, rev: string, rel: string): string | null => {
  try {
    return run.gitRaw(run.mainCheckout, ["show", `${rev}:${rel}`]);
  } catch {
    // fallback: no such revision or file there
    return null;
  }
};

// ---- the commit -------------------------------------------------------------

/**
 * What shouldAmend needs to know about `head`. `readHead` is the HEAD read at
 * the start of the write; `commits` are the items' commit fields.
 */
function amendFacts(
  run: BacklogRun,
  head: string,
  readHead: string,
  headRaw: string,
  commits: string[],
): Partial<amend.AmendFacts> {
  const { git, mainCheckout } = run;
  const trailer = amend.parseMessage(headRaw).backlog;
  // Most HEADs fail the cheap guards; ask git nothing more then (missing facts mean a new commit).
  if (!trailer || head !== readHead) return { trailer, moved: head !== readHead };
  const [commitTime, authorTime, ...parents] = git(mainCheckout, "log", "-1", "--format=%ct %at %P", head)
    .split(" ")
    .filter(Boolean);
  const singleParent = parents.length === 1;
  const files = singleParent
    ? git(mainCheckout, "diff-tree", "--no-commit-id", "--name-only", "-r", parents[0] ?? "", head)
        .split("\n")
        .filter(Boolean)
    : [];
  const otherRefs = git(mainCheckout, "for-each-ref", "--contains", head, "--format=%(refname)")
    .split("\n")
    .filter((r) => r && r !== `refs/heads/${run.TRUNK}`);
  const detachedHeads = git(mainCheckout, "worktree", "list", "--porcelain")
    .split(/\n\n+/)
    .filter((w) => /^detached$/m.test(w))
    .map((w) => /^HEAD ([0-9a-f]+)$/m.exec(w)?.[1])
    .filter((sha): sha is string => !!sha);
  const inDetached = detachedHeads.some(
    (sha) => run.tryGit(mainCheckout, "merge-base", "--is-ancestor", head, sha) !== null,
  );
  return {
    trailer,
    singleParent,
    onlyBacklogFiles: files.length > 0 && files.every((f) => run.BACKLOG_FILES.includes(f)),
    rewritten: commitTime !== authorTime,
    commitTime: Number(commitTime) * 1000,
    now: Date.now(),
    containedElsewhere: otherRefs.length > 0 || inDetached,
    moved: head !== readHead,
    referenced: commits.some((c) => /^[0-9a-f]{4,64}$/i.test(c) && head.startsWith(c.toLowerCase())),
  };
}

// How long the index refresh after a landed commit waits out another git
// process's index.lock, like git's own lock retries (RISA-1206).
const INDEX_LOCK_WAIT_MS = 2_000;

/**
 * Point the real index's entries for these files (BLOBS, [rel, blob] pairs) at the committed
 * blobs, and only those: the dev keeper's own unstaged edits stay unstaged. The commit has
 * already landed, so this never fails the command: a held index.lock is waited out a short
 * while, and past that (or on any other failure) one line names the stale entries and the
 * command that repairs them.
 */
function refreshIndex(run: BacklogRun, blobs: [string, string][]): void {
  const args = [
    "update-index",
    "--add",
    ...blobs.flatMap(([rel, blob]) => ["--cacheinfo", `100644,${blob},${rel}`]),
  ];
  const deadline = Date.now() + INDEX_LOCK_WAIT_MS;
  for (let pause = 25; ; pause = Math.min(pause * 2, 200)) {
    try {
      run.gitRaw(run.mainCheckout, args);
      return;
    } catch (e) {
      const locked = /index\.lock/.test(String((e as { stderr?: unknown }).stderr ?? e));
      if (!locked || Date.now() >= deadline) break;
      sleepSync(Math.min(pause, deadline - Date.now()));
    }
  }
  const quote = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`);
  console.error(
    `backlog: committed, but the index could not be updated (index.lock held?), so it still has the old ${blobs
      .map(([rel]) => rel)
      .join(", ")}; to repair: git -C ${[run.mainCheckout, ...args].map(quote).join(" ")}`,
  );
}

/**
 * Commit CONTENTS ({ path: text }) onto the main checkout's branch, and
 * nothing else: built in a temporary index from HEAD, so neither the dev
 * keeper's staged work nor their unstaged edits of these files go in. The
 * real index then gets the committed copies, so their own edits show as
 * unstaged changes on top. The commit amends HEAD when shouldAmend says so
 * (its parent is HEAD's parent), and is a new commit on HEAD otherwise;
 * either way the ref only moves if HEAD is still the commit built on.
 * READHEAD is the HEAD the write began on, COMMITS the items' commit fields.
 * Returns false when nothing changed.
 */
function commitContents(
  run: BacklogRun,
  contents: Record<string, string>,
  w: amend.Write,
  readHead: string,
  commits: string[],
): boolean {
  const { git, gitRaw, mainCheckout } = run;
  const head = git(mainCheckout, "rev-parse", "HEAD");
  const tmpIndex = join(run.gitDir, `${run.NAME}-backlog-index-${process.pid}`);
  const env = { GIT_INDEX_FILE: tmpIndex };
  try {
    gitRaw(mainCheckout, ["read-tree", "HEAD"], { env });
    const blobs = Object.entries(contents).map(([rel, text]): [string, string] => {
      const blob = gitRaw(mainCheckout, ["hash-object", "-w", "--stdin"], { input: text }).trim();
      gitRaw(mainCheckout, ["update-index", "--add", "--cacheinfo", `100644,${blob},${rel}`], { env });
      return [rel, blob];
    });
    const tree = gitRaw(mainCheckout, ["write-tree"], { env }).trim();
    if (tree === git(mainCheckout, "rev-parse", "HEAD^{tree}")) return false;
    const headRaw = gitRaw(mainCheckout, ["log", "-1", "--format=%B", head]);
    // A commit carrying more than the backlog's files never folds into an earlier one.
    const onlyBacklog = Object.keys(contents).every((rel) => run.BACKLOG_FILES.includes(rel));
    const amending =
      onlyBacklog && amend.shouldAmend(amendFacts(run, head, readHead, headRaw, commits)) === "amend";
    const parent = amending ? git(mainCheckout, "rev-parse", `${head}^`) : head;
    const message = amending ? amend.amendedMessage(headRaw, w) : amend.writeMessage(w);
    const commit = gitRaw(mainCheckout, ["commit-tree", tree, "-p", parent, "-F", "-"], {
      input: message,
    }).trim();
    const subject = message.split("\n")[0];
    git(
      mainCheckout,
      "update-ref",
      "-m",
      `backlog: ${amending ? "amend " : ""}${subject}`,
      "HEAD",
      commit,
      head,
    );
    refreshIndex(run, blobs);
    return true;
  } finally {
    rmSync(tmpIndex, { force: true });
  }
}

/** A file of a write's caller, committed with it on the trunk: its path in the repo, and its new text (null: as it is). */
export interface TrunkFile {
  rel: string;
  text: string | null;
}

/**
 * Commit FILE beside CONTENTS' files: whether there is one to commit (a text, unlike HEAD's). The
 * working copy follows in DISK unless it has hand edits.
 */
function addTrunkFile(
  run: BacklogRun,
  file: TrunkFile | undefined,
  contents: Record<string, string>,
  disk: Record<string, string>,
): boolean {
  if (typeof file?.text !== "string") return false;
  const { rel, text } = file;
  const committed = run.headText(rel);
  if (text === committed) return false;
  contents[rel] = text;
  if (readText(join(run.mainCheckout, rel)) === committed) disk[rel] = text;
  return true;
}

const writeDisk = (run: BacklogRun, disk: Record<string, string>): void => {
  for (const [rel, text] of Object.entries(disk)) writeFileSync(join(run.mainCheckout, rel), text);
};

/** FILE as one trunk commit of its own, on READHEAD: whether it was made. */
export function commitTrunkFile(
  run: BacklogRun,
  file: TrunkFile | undefined,
  message: () => amend.Write,
  readHead: string,
): boolean {
  const contents: Record<string, string> = {};
  const disk: Record<string, string> = {};
  if (!addTrunkFile(run, file, contents, disk)) return false;
  writeDisk(run, disk);
  return commitContents(run, contents, message(), readHead, []);
}

// ---- a write ----------------------------------------------------------------

/** The trunk's files as a write found them; null for one that isn't there. */
export interface TrunkFiles {
  backlog: string;
  inbox: string | null;
  archive: string | null;
}

/** What a write leaves of them. */
export interface TrunkChange {
  backlog: string;
  /** The archive when the change took it up, else null. */
  archive: string | null;
  /** The inbox's new text, or an edit made of the committed inbox and, apart, of the working copy. */
  inbox: { text: string | null; edit?: (text: string) => string };
  /** Every file committed as it is (the `commit` command). */
  handEdits: boolean;
  trunkFile?: TrunkFile;
  /** The items' commit fields: no such commit is amended. */
  commits: string[];
}

/**
 * CHANGE of the files FOUND, written to the checkout and committed. Only what it changed is
 * committed: the backlog always, normalised, with any hand edits of it; the inbox and the archive
 * when it touched them; an inbox edit is applied to the committed inbox and, separately, to the
 * working copy, so the user's own uncommitted lines stay uncommitted. MESSAGE gets the files whose
 * hand edits go in. READHEAD: the HEAD the write began on. Whether a commit was made.
 */
export function writeTrunk(
  run: BacklogRun,
  found: TrunkFiles,
  change: TrunkChange,
  message: (handEdited: string[]) => amend.Write,
  readHead: string,
): boolean {
  const { REL, INBOX_REL, ARCHIVE_REL, headText } = run;
  const { inbox } = change;
  /** What to write to disk, and what to commit (they differ only for an inbox edit). */
  const disk: Record<string, string> = { [REL]: change.backlog };
  const commit: Record<string, string> = { [REL]: change.backlog };
  if (inbox.edit) {
    const committed = headText(INBOX_REL);
    if (found.inbox !== null) disk[INBOX_REL] = inbox.edit(found.inbox);
    if (committed !== null) commit[INBOX_REL] = inbox.edit(committed);
  } else if (inbox.text !== found.inbox && inbox.text !== null) {
    disk[INBOX_REL] = commit[INBOX_REL] = inbox.text;
  } else if (change.handEdits && found.inbox !== null) {
    commit[INBOX_REL] = found.inbox;
  }
  if (change.archive !== null) disk[ARCHIVE_REL] = commit[ARCHIVE_REL] = change.archive;
  else if (change.handEdits && found.archive !== null) commit[ARCHIVE_REL] = found.archive;

  // Hand edits that go in with this commit: the working copy differed from HEAD.
  const before = { [REL]: found.backlog, [INBOX_REL]: found.inbox, [ARCHIVE_REL]: found.archive };
  const handEdited = Object.keys(commit).filter(
    (rel) => !(rel === INBOX_REL && inbox.edit) && before[rel] != null && before[rel] !== headText(rel),
  );
  addTrunkFile(run, change.trunkFile, commit, disk);
  writeDisk(run, disk);
  return commitContents(run, commit, message(handEdited), readHead, change.commits);
}
