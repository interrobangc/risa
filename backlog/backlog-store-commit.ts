// The store core's writes (RISA-3903): a backlog write on the trunk (one commit of the
// changed files, amending HEAD when amend.ts says so) or, with `inbox.planning`, one store
// commit (or the hub's write). Every function takes the run (backlog-context.ts) first.
import * as amend from "./amend.ts";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Checked, FiledEarlier, SIX, readText } from "./backlog-context.ts";
import { checkTrunk, guardMoved, noStoreBacklog, onHubNow, read, withLock } from "./backlog-store-io.ts";
import { refreshStatuses } from "./backlog-shared.ts";
import type { BacklogRun } from "./backlog-context.ts";

type Backlog = import("./items.ts").Backlog;

/** What a write's change may touch beside the backlog. */
export interface WriteContext {
  inbox: { text: string | null; edit?: (text: string) => string; commitAsIs?: boolean };
  archive: () => Backlog;
  commitHandEdits?: boolean;
  quarantine?: string | null;
  storeInbox?: { text: string | null };
}

/** The ids a write covered and its subject's text. */
export interface Describe {
  ids: string[];
  text: string;
}

/** A write's options. */
export interface WriteOpts {
  lenient?: boolean;
  afterCommit?: (committed: boolean) => void;
  trunk?: boolean;
  requarantine?: (b: Backlog) => string | null;
  input?: string;
}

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
): Partial<import("./amend.ts").AmendFacts> {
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
const nap = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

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
      if (locked && Date.now() < deadline) nap(Math.min(pause, Math.max(0, deadline - Date.now())));
      else break;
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
 * Commit `contents` ({ path: text }) onto the main checkout's branch, and
 * nothing else: built in a temporary index from HEAD, so neither the dev
 * keeper's staged work nor their unstaged edits of these files go in. The
 * real index then gets the committed copies, so their own edits show as
 * unstaged changes on top. The commit amends HEAD when shouldAmend says so
 * (its parent is HEAD's parent), and is a new commit on HEAD otherwise;
 * either way the ref only moves if HEAD is still the commit built on.
 * Returns false when nothing changed.
 */
export function commitContents(
  run: BacklogRun,
  contents: Record<string, string>,
  w: import("./amend.ts").Write,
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

/**
 * Read, change, write and commit the backlog on dev in the main checkout.
 * `change(backlog, ctx)` edits the parsed backlog. Only what the command
 * changed is committed (plans/backlog.md always, normalised, with any hand
 * edits of it):
 *   - `ctx.inbox.text = …` (ingest): the new inbox is written and committed;
 *   - `ctx.inbox.edit = fn` (archive): fn is applied to the committed inbox
 *     and, separately, to the working copy, so the user's uncommitted lines
 *     stay uncommitted;
 *   - `ctx.archive()` returns the archive (created if missing) to change;
 *   - `ctx.commitHandEdits` (the `commit` command): every file as it is.
 * Every write then recomputes derived statuses from local refs (no fetch).
 * `tool` is the command (the trailer); `describe` gives the ids it covered
 * and the subject's text, or is a function of `change`'s result that does.
 * With `inbox.planning` it is storeWrite's.
 */
export function write<T>(
  run: BacklogRun,
  tool: string,
  describe: Describe | ((result: T) => Describe),
  change: (b: Backlog, ctx: WriteContext) => T,
  opts: WriteOpts = {},
): T {
  // A queueing command's first run only checks its arguments (queueCommand).
  if (run.checking) throw new Checked();
  if (run.PLANNING) return storeWrite(run, tool, describe, change, opts);
  guardMoved(run);
  const { REL, INBOX_REL, ARCHIVE_REL, QUARANTINE_REL, mainCheckout, headText } = run;
  return withLock(run, () => {
    const readHead = checkTrunk(run);

    const b = read(run, opts);
    const workingInbox = readText(run.inboxFile);
    const archiveBefore = readText(run.archiveFile);
    let archive: Backlog | null = null;
    const loadArchive = (): Backlog =>
      (archive ??=
        archiveBefore === null
          ? { preamble: fmt.archivePreamble(run.form), items: [] }
          : fmt.parse(run.form, archiveBefore, opts));
    // Ids that are taken without being items here: archived ones, and inbox tags.
    b.archived =
      archiveBefore === null
        ? []
        : fmt.parse(run.form, archiveBefore, { lenient: true }).items.map((i) => i.id);
    b.reserved = [
      ...b.archived,
      ...(workingInbox === null
        ? []
        : inboxFmt.parseInbox(run.form, workingInbox).flatMap((e) => (e.id ? [e.id] : []))),
    ];

    const ctx: WriteContext = { inbox: { text: workingInbox }, archive: loadArchive };
    const result = change(b, ctx);
    const refreshed = refreshStatuses(run, b);

    /** What to write to disk, and what to commit (they differ only for an inbox edit). */
    const disk: Record<string, string> = { [REL]: fmt.render(run.form, b) };
    const commit: Record<string, string> = { [REL]: disk[REL] as string };
    if (ctx.inbox.edit) {
      const committed = headText(INBOX_REL);
      if (workingInbox !== null) disk[INBOX_REL] = ctx.inbox.edit(workingInbox);
      if (committed !== null) commit[INBOX_REL] = ctx.inbox.edit(committed);
    } else if (ctx.inbox.text !== workingInbox && ctx.inbox.text !== null) {
      disk[INBOX_REL] = commit[INBOX_REL] = ctx.inbox.text;
    } else if (ctx.commitHandEdits && workingInbox !== null) {
      commit[INBOX_REL] = workingInbox;
    }
    const archived = archive as Backlog | null;
    if (archived) disk[ARCHIVE_REL] = commit[ARCHIVE_REL] = fmt.render(run.form, archived);
    else if (ctx.commitHandEdits && archiveBefore !== null) commit[ARCHIVE_REL] = archiveBefore;

    // Hand edits that go in with this commit: the working copy differed from HEAD.
    const before: Record<string, string | null> = {
      [REL]: readFileSync(run.file, "utf8"),
      [INBOX_REL]: workingInbox,
      [ARCHIVE_REL]: archiveBefore,
    };
    const handEdited = Object.keys(commit).filter(
      (rel) => !(rel === INBOX_REL && ctx.inbox.edit) && before[rel] != null && before[rel] !== headText(rel),
    );

    // The quarantine: committed from HEAD's copy; the working copy follows unless it has hand edits.
    if (QUARANTINE_REL && typeof ctx.quarantine === "string" && ctx.quarantine !== headText(QUARANTINE_REL)) {
      commit[QUARANTINE_REL] = ctx.quarantine;
      if (readText(join(mainCheckout, QUARANTINE_REL)) === headText(QUARANTINE_REL))
        disk[QUARANTINE_REL] = ctx.quarantine;
    }

    for (const [rel, text] of Object.entries(disk)) writeFileSync(join(mainCheckout, rel), text);
    const { ids: covered, text } = typeof describe === "function" ? describe(result) : describe;
    const lines = [
      `By: ${run.who()}`,
      ...(handEdited.length ? [`Includes uncommitted hand edits of ${handEdited.join(" and ")}.`] : []),
      ...(refreshed.length ? [`Statuses from git: ${refreshed.join(", ")}.`] : []),
    ];
    const commits = [...b.items, ...(archived?.items ?? [])].map((i) => i.commit).filter(Boolean);
    const committed = commitContents(run, commit, { tool, ids: covered, text, lines }, readHead, commits);
    opts.afterCommit?.(committed);
    return result;
  });
}

/**
 * `write` with `inbox.planning`: one store commit of the backlog, the archive and the
 * project's store inbox (backlog-home.ts's writeBacklog), under the same lock. CHANGE
 * runs on the store tip's parse, inside the store's edit, so a refused push re-runs it
 * on the new tip; `ctx.storeInbox.text` is the store inbox's text to change (ingest,
 * doctor --fix), and the trunk inbox (`ctx.inbox`) is neither read nor written. The
 * message is a trunk commit's; describe's result names it. A changed `ctx.quarantine`
 * (ci-file, whose `opts.trunk` checks the main checkout first) is then the one file of
 * a trunk commit (commitContents), and `afterCommit` gets whether it was made.
 * On the hub (fleet-backlog) the hub's write takes no lock (its rev orders writers), and
 * only that trunk commit takes it. Only ingest and doctor read the store inbox.
 * `requarantine` (ci-file) works the list out again from the edited backlog, inside the lock.
 * A queued entry's replay (`run.replaying`) passes its queue number to the hub's write.
 * `input` (a note's text) is printed whole when the store write fails with no edit to keep.
 */
function storeWrite<T>(
  run: BacklogRun,
  tool: string,
  describe: Describe | ((result: T) => Describe),
  change: (b: Backlog, ctx: WriteContext) => T,
  opts: WriteOpts,
): T {
  const h = run.home as NonNullable<BacklogRun["home"]>;
  const { QUARANTINE_REL, mainCheckout } = run;
  const moved = onHubNow(run);
  // One of the six run straight (not a queue's replay) on a backlog found moved since the
  // command began: no hub call here; main sends it through the queue, so its entry and key
  // exist before the first hub write (RISA-1918).
  const direct = SIX.has(tool) && !run.replaying;
  if (moved && direct) throw new h.SwitchFound();
  const locked = <R>(fn: () => R): R => (moved ? fn() : withLock(run, fn));
  return locked(() => {
    const readHead = opts.trunk ? checkTrunk(run) : "";
    type Last = { result: T; refreshed: string[]; quarantine?: string | null; b: Backlog };
    let last: Last | null = null;
    const described = (): Describe => {
      const r = last as unknown as Last;
      return typeof describe === "function" ? describe(r.result) : describe;
    };
    const message = (): string => {
      const r = last as unknown as Last;
      const lines = [
        `By: ${run.who()}`,
        ...(r.refreshed.length ? [`Statuses from git: ${r.refreshed.join(", ")}.`] : []),
      ];
      return amend.writeMessage({ tool, ...described(), lines });
    };
    try {
      h.writeBacklog(
        run.config,
        (texts: { backlog: string | null; archive: string | null; inbox?: string | null }) => {
          run.storeFetched = true; // reads inside CHANGE see this tip: writeFiles has just fetched it
          // On the hub, reads inside CHANGE see the state it edits.
          if (moved) run.hubTexts = { backlog: texts.backlog, archive: texts.archive };
          if (texts.backlog === null) throw noStoreBacklog(run);
          const b = fmt.parse(run.form, texts.backlog, opts);
          let archive: Backlog | null = null;
          const loadArchive = (): Backlog =>
            (archive ??=
              texts.archive === null
                ? { preamble: fmt.archivePreamble(run.form), items: [] }
                : fmt.parse(run.form, texts.archive, opts));
          b.archived =
            texts.archive === null
              ? []
              : fmt.parse(run.form, texts.archive, { lenient: true }).items.map((i) => i.id);
          b.reserved = [...b.archived];
          const ctx: WriteContext = {
            inbox: { text: null },
            archive: loadArchive,
            storeInbox: { text: texts.inbox ?? null },
          };
          const result = change(b, ctx);
          last = { result, refreshed: refreshStatuses(run, b), quarantine: ctx.quarantine, b };
          const archived = archive as Backlog | null;
          return {
            backlog: fmt.render(run.form, b),
            archive: archived ? fmt.render(run.form, archived) : null,
            inbox: (ctx.storeInbox as { text: string | null }).text,
          };
        },
        message,
        {
          inbox: tool === "ingest" || tool === "doctor",
          hub: run.hub,
          queue: run.replaying?.queue,
          stopOnSwitch: direct,
          input: opts.input,
        },
      );
    } finally {
      run.hubTexts = null;
    }
    // A replay the hub had applied before: the edit never ran, nothing after it does.
    if (last === null && run.replaying?.queue?.already) throw new FiledEarlier();
    const r = last as unknown as Last;
    /** The quarantine list's trunk commit, at the main checkout's HEAD AT. */
    const quarantine = (at: string): boolean => {
      if (!QUARANTINE_REL || typeof r.quarantine !== "string") return false;
      const head = run.headText(QUARANTINE_REL);
      if (r.quarantine === head) return false;
      const lines = [`By: ${run.who()}`];
      if (readText(join(mainCheckout, QUARANTINE_REL)) === head)
        writeFileSync(join(mainCheckout, QUARANTINE_REL), r.quarantine);
      return commitContents(run, { [QUARANTINE_REL]: r.quarantine }, { tool, ...described(), lines }, at, []);
    };
    // On the hub the edit ran outside the lock: the list is worked out again inside it, on
    // the HEAD it commits onto (RISA-1887).
    const committed = moved
      ? typeof r.quarantine === "string"
        ? withLock(run, () => {
            const at = checkTrunk(run);
            if (opts.requarantine) r.quarantine = opts.requarantine(r.b);
            return quarantine(at);
          })
        : false
      : quarantine(readHead);
    opts.afterCommit?.(committed);
    return r.result;
  });
}
