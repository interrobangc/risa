// The one write of a backlog command, whichever home the project is on. A change is a function
// of the parsed backlog: it runs on the home's current copy, and again on a newer one when another
// writer came first, so it must work out everything it does from what it is given. The trunk makes
// one commit (trunk-home.ts); the store one commit and the hub one write of the rows (homes.ts
// writeBacklog). Every write also works out the derived statuses from local refs, with no fetch.
import type { BacklogRun } from "../run.ts";
import { readText } from "../run.ts";
import { refreshStatuses } from "../statuses.ts";
import { parseInbox } from "../inbox/inbox-format.ts";
import * as fmt from "../items.ts";
import * as amend from "./amend.ts";
import { SwitchFound, copyOf, current, noBacklog, onHubNow, writeBacklog } from "./homes.ts";
import type { Copy } from "./homes.ts";
import type { QueueRef } from "./hub-home.ts";
import type { TrunkFile } from "./trunk-home.ts";
import { checkTrunk, commitTrunkFile, guardMoved, withLock, writeTrunk } from "./trunk-home.ts";

type Backlog = import("../items.ts").Backlog;

/** What a change is given beside the backlog it edits, and may touch. */
export interface WriteContext {
  /** The copy the backlog was parsed from: a change reads the archive here, never from its home again. */
  copy: Copy;
  /** The archive to change, made when there's none yet. */
  archive: () => Backlog;
  /**
   * The trunk's inbox, null off it: `text` set (ingest) is written and committed; `edit` (archive)
   * is applied to the committed inbox and, separately, to the working copy.
   */
  inbox: { text: string | null; edit?: (text: string) => string };
  /** The project's store inbox, only for a write that asked for it (`storeInbox`). */
  storeInbox?: { text: string | null };
  /** Set, commits every trunk file as it is, hand edits and all (the `commit` command). */
  commitHandEdits?: boolean;
  /** A file of the caller's to commit on the trunk too; `text` null: as it is. */
  trunkFile?: TrunkFile;
}

/** The ids a write covered and its subject's text. */
export interface Describe {
  ids: string[];
  text: string;
}

/** A write's options. */
export interface WriteOpts {
  lenient?: boolean;
  /** The store was just fetched: the trunk's switch-over guard needn't fetch it again. */
  storeRead?: boolean;
  /** The project's store inbox is changed in the same write (`ctx.storeInbox`). */
  storeInbox?: boolean;
  /** The switch found on a project thought to be on the store throws SwitchFound (homes.ts). */
  stopOnSwitch?: boolean;
  /** The caller's own text (a note's), printed whole when a store write fails with no edit to keep. */
  input?: string;
  /** The write commits on the trunk too (its caller's file): the main checkout is checked first. */
  trunk?: boolean;
  /** That file worked out again, from the backlog as written, on the trunk's HEAD of then. */
  trunkFileAgain?: (b: Backlog, copy: Copy) => string | null;
  /** Called under the lock with whether a trunk commit was made. */
  afterCommit?: (committed: boolean) => void;
}

/** One write: the command (the trailer), the subject it gets from its result, and the change. */
export interface Change<T = any> {
  tool: string;
  describe: Describe | ((result: T) => Describe);
  change: (b: Backlog, ctx: WriteContext) => T;
  opts?: WriteOpts;
}

/** A change's outcome on one copy. */
interface Changed<T> {
  result: T;
  b: Backlog;
  /** The archive, when the change took it up. */
  archive: Backlog | null;
  ctx: WriteContext;
  /** "B-n a → b" for each status git moved. */
  refreshed: string[];
}

/** Read, change and write the backlog, by CHANGE; its result. TOOL and DESCRIBE name it in the message. */
export function write<T>(
  run: BacklogRun,
  tool: string,
  describe: Change<T>["describe"],
  change: Change<T>["change"],
  opts?: WriteOpts,
): T {
  const w: Change<T> = { tool, describe, change, opts };
  return run.PLANNING ? (toStore(run, w) as { result: T }).result : toTrunk(run, w);
}

/**
 * CHANGE as the filing queue's entry QUEUE, on a moved project: the hub stores its number once.
 * `already`: it had it before (the answer was lost), and nothing is written twice.
 */
export const writeQueued = <T>(
  run: BacklogRun,
  change: Change<T>,
  queue: QueueRef,
): { already: true } | { already: false; result: T } => toStore(run, change, queue);

/** W's change run on COPY, a whole one, with the INBOX it may touch. */
export function changeOf<T>(
  run: BacklogRun,
  { change, opts }: Change<T>,
  copy: Copy,
  inbox: { trunk: string | null; store?: string | null },
): Changed<T> {
  if (copy.narrowed) throw new Error("a backlog read of only some items is never written from");
  const lenient = { lenient: opts?.lenient };
  const b = copy.backlog(lenient);
  // Ids that are taken without being items here: archived ones, and inbox tags.
  b.archived = copy.archived()?.items.map((i) => i.id) ?? [];
  const tags = inbox.trunk === null ? [] : parseInbox(run.form, inbox.trunk).flatMap((e) => e.id ?? []);
  b.reserved = [...b.archived, ...tags];
  let archive: Backlog | null = null;
  const ctx: WriteContext = {
    copy,
    archive: () =>
      (archive ??= copy.archive(lenient) ?? { preamble: fmt.archivePreamble(run.form), items: [] }),
    inbox: { text: inbox.trunk },
    ...(inbox.store === undefined ? {} : { storeInbox: { text: inbox.store } }),
  };
  const result = change(b, ctx);
  return { result, b, ctx, refreshed: refreshStatuses(run, b), archive };
}

/** The message of a write DONE as W: who, any EXTRA lines, and the statuses git moved. */
function messageOf<T>(
  run: BacklogRun,
  { tool, describe }: Change<T>,
  done: Changed<T>,
  extra: string[] = [],
): amend.Write {
  return {
    tool,
    ...(typeof describe === "function" ? describe(done.result) : describe),
    lines: [
      `By: ${run.who()}`,
      ...extra,
      ...(done.refreshed.length ? [`Statuses from git: ${done.refreshed.join(", ")}.`] : []),
    ],
  };
}

/** W on the trunk's files: one commit, under the lock. */
function toTrunk<T>(run: BacklogRun, w: Change<T>): T {
  guardMoved(run, { fetch: !w.opts?.storeRead });
  return withLock(run, () => {
    const readHead = checkTrunk(run);
    const copy = current(run);
    const found = {
      backlog: copy.text,
      inbox: readText(run.inboxFile),
      archive: copy.archiveText(),
    };
    const done = changeOf(run, w, copy, { trunk: found.inbox });
    const { b, archive, ctx } = done;
    const committed = writeTrunk(
      run,
      found,
      {
        backlog: fmt.render(run.form, b),
        archive: archive && fmt.render(run.form, archive),
        inbox: ctx.inbox,
        handEdits: !!ctx.commitHandEdits,
        trunkFile: ctx.trunkFile,
        commits: [...b.items, ...(archive?.items ?? [])].map((i) => i.commit).filter(Boolean),
      },
      (edited) =>
        messageOf(
          run,
          w,
          done,
          edited.length ? [`Includes uncommitted hand edits of ${edited.join(" and ")}.`] : [],
        ),
      readHead,
    );
    w.opts?.afterCommit?.(committed);
    return done.result;
  });
}

/**
 * W on a backlog kept off the trunk: one store commit under the lock, or the hub's write, which
 * takes none (the rows' rev orders writers). A changed file of the caller's (CI's) is then a trunk
 * commit of its own: on the store under the same lock, on the hub under one taken for it, the file
 * worked out again there on the HEAD it commits onto (RISA-1887).
 */
function toStore<T>(
  run: BacklogRun,
  w: Change<T>,
  queue?: QueueRef,
): { already: true } | { already: false; result: T } {
  const { opts = {} } = w;
  const moved = onHubNow(run);
  // Stopped before any hub call: the caller files it through the queue, so its entry and key
  // exist before the first hub write (RISA-1918).
  if (moved && opts.stopOnSwitch) throw new SwitchFound();
  const store = () => {
    const readHead = opts.trunk ? checkTrunk(run) : "";
    let last: Changed<T> | null = null;
    const done = () => last as unknown as Changed<T>;
    const sent = queue && { ...queue, already: false };
    writeBacklog(
      run.config,
      (texts) => {
        if (texts.backlog === null) throw noBacklog(run);
        const { backlog, archive } = texts;
        const copy = copyOf(run.form, {
          home: moved ? "hub" : "store",
          storeRead: true,
          backlog,
          archive: () => archive,
        });
        last = changeOf(run, w, copy, {
          trunk: null,
          ...(opts.storeInbox ? { store: texts.inbox ?? null } : {}),
        });
        return {
          backlog: fmt.render(run.form, last.b),
          archive: last.archive && fmt.render(run.form, last.archive),
          inbox: last.ctx.storeInbox?.text,
        };
      },
      () => amend.writeMessage(messageOf(run, w, done())),
      {
        inbox: opts.storeInbox,
        env: run.env,
        hub: run.hub,
        queue: sent,
        stopOnSwitch: opts.stopOnSwitch,
        input: opts.input,
      },
    );
    if (sent?.already) return { already: true as const };
    const { result, b, ctx } = done();
    const commitFile = (f: TrunkFile | undefined, at: string) =>
      commitTrunkFile(run, f, () => ({ ...messageOf(run, w, done()), lines: [`By: ${run.who()}`] }), at);
    const f = ctx.trunkFile;
    const committed = !moved
      ? commitFile(f, readHead)
      : typeof f?.text === "string" &&
        withLock(run, () => {
          const at = checkTrunk(run);
          return commitFile(
            opts.trunkFileAgain ? { rel: f.rel, text: opts.trunkFileAgain(b, ctx.copy) } : f,
            at,
          );
        });
    opts.afterCommit?.(committed);
    return { already: false as const, result };
  };
  return moved ? store() : withLock(run, store);
}
