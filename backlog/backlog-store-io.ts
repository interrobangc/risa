// The store core of `risa backlog` (RISA-3903): the arguments, reading the backlog, the
// archive and the store's texts, the hub switch, the frozen files' check, the lock and the
// guards a write runs first. backlog-store-commit.ts writes; backlog-shared.ts holds what
// several command groups call. Every function takes the run (backlog-context.ts) first.
import * as fmt from "./items.ts";
import { withLock as withLockAt } from "../loops/shared/lock.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore, storeNameOf, toolCmd } from "../loops/config/config.ts";
import { readText } from "./backlog-context.ts";
import type { BacklogRun } from "./backlog-context.ts";

type Backlog = import("./items.ts").Backlog;

// ---- arguments ------------------------------------------------------------

/**
 * `prd list`'s hot files: a list past HOT_SHOWN + 1 shows its first HOT_SHOWN and a count of
 * the rest (RISA-1999); `prd show` prints it whole.
 */
export const HOT_SHOWN = 3;
export const hotText = (hot: string[]): string =>
  !hot.length
    ? "—"
    : hot.length <= HOT_SHOWN + 1
      ? hot.join(", ")
      : `${hot.slice(0, HOT_SHOWN).join(", ")} +${hot.length - HOT_SHOWN} more (prd show)`;

/** The flags that take no value. */
const FLAGS = [
  "all",
  "anyway",
  "archived",
  "force",
  "no-fetch",
  "fetch",
  "json",
  "fix",
  "first",
  "last",
  "keep",
  "drop",
  "new",
  "push",
  "dry-run",
  "tell",
  "refreeze",
  "pending",
  "quiet",
  "notes",
  "undo",
  "items",
  "digest",
];

/** A command's words: its positional ones, and its `--` options (a flag true, any other its value). */
export function parseArgs(argv: string[]): {
  pos: string[];
  opts: Record<string, string | true | undefined>;
} {
  const pos: string[] = [];
  const opts: Record<string, string | true | undefined> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const flag = FLAGS.includes(key);
      opts[key] = flag ? true : argv[++i];
      if (!flag && opts[key] === undefined) throw new fmt.BacklogError(`${a} needs a value`);
    } else pos.push(a);
  }
  return { pos, opts };
}

/** The items a command names (each once, normalised); none named: which item? */
export const ids = (run: BacklogRun, pos: string[]): string[] => {
  if (!pos.length) throw new fmt.BacklogError(`which item? (${run.form.ids.prefix}n)`);
  return [...new Set(pos.map((id) => fmt.normId(run.form, id)))];
};

// ---- reading ----------------------------------------------------------------

/** The exit code for a moved project whose hub is down, too old, or not configured here. */
export const HUB_EXIT = 69;

/** The line for a command the hub stopped (E is NoHub, HubDown or HubOld) on CONFIG; null for any other error. */
export function hubErrorLine(e: unknown, config: BacklogRun["config"]): string | null {
  switch (e instanceof Error ? e.name : "") {
    case "NoHub":
      return `backlog: ${storeNameOf(config)}'s backlog is on the hub and this machine has no hub configured (hub.url in ~/.risa/machine.json)`;
    case "HubDown":
      return `backlog: the hub is down (${(e as Error).message}); nothing was read or written`;
    case "HubOld":
      return "backlog: the hub's schema is older than this release (risa db migrate)";
    default:
      return null;
  }
}

/**
 * Whether the backlog is on the hub: the switch file in the store's clone (backlog-home.ts
 * onHub). With FETCH a clone without it fetches once to look; one holding it never does.
 * Once seen, a moved project stays moved for the command (it never moves back).
 */
export const onHubNow = (run: BacklogRun, { fetch = false }: { fetch?: boolean } = {}): boolean =>
  (run.movedSeen ||= !!run.home && run.home.onHub(run.config, { fetch }) !== null);

/**
 * The store's backlog or archive text. With the setting, a command's first store read
 * fetches; later ones (and those inside a store write, which has just fetched its tip) read
 * that copy with no network. On the hub, one hub read serves both for the command.
 */
export const storeText = (run: BacklogRun, which: "backlog" | "archive"): string | null => {
  const h = run.home as NonNullable<BacklogRun["home"]>;
  if (onHubNow(run)) {
    run.hubTexts ??= h.backlogTexts(run.config, run.mainCheckout, { fetch: false, hub: run.hub });
    return run.hubTexts[which];
  }
  const textAt = (fetch: boolean): string | null =>
    (which === "backlog" ? h.backlogText : h.archiveText)(run.config, run.mainCheckout, {
      fetch,
      hub: run.hub,
    });
  let text = textAt(!run.storeFetched && !run.storeCached);
  if (text === null && !run.storeFetched && run.storeCached) text = textAt(true);
  run.storeFetched = true;
  return text;
};

/** The error for a store with no backlog file. */
export const noStoreBacklog = (run: BacklogRun): Error => {
  const p = run.PLANNING as NonNullable<BacklogRun["PLANNING"]>;
  return new fmt.BacklogError(
    `the inbox store (${p.repo}) has no ${p.backlog}: with inbox.planning the backlog lives there`,
  );
};

/** The backlog's text: the store's copy with the setting, else the main checkout's file. */
export const backlogNow = (run: BacklogRun): string => {
  if (run.PLANNING) {
    const text = storeText(run, "backlog");
    if (text === null) throw noStoreBacklog(run);
    return text;
  }
  if (!existsSync(run.file))
    throw new fmt.BacklogError(`${run.file} doesn't exist (is dev checked out there?)`);
  return readFileSync(run.file, "utf8");
};

/** The archive's text, from where backlogNow reads; null when there's none yet. */
export const archiveNow = (run: BacklogRun): string | null =>
  run.PLANNING ? storeText(run, "archive") : readText(run.archiveFile);

/** The backlog, parsed. */
export const read = (run: BacklogRun, opts?: { lenient?: boolean }): Backlog =>
  fmt.parse(run.form, backlogNow(run), opts);

/** The archive, or null when there's none yet. */
export const readArchive = (run: BacklogRun, opts?: { lenient?: boolean }): Backlog | null => {
  const text = archiveNow(run);
  return text === null ? null : fmt.parse(run.form, text, opts);
};

/** A file at a revision of the main checkout, or null. */
export const showAt = (run: BacklogRun, rev: string, rel: string): string | null => {
  try {
    return run.gitRaw(run.mainCheckout, ["show", `${rev}:${rel}`]);
  } catch {
    return null;
  }
};

/** The project's inbox store (only with a config `inbox` group). */
export const projectStore = (run: BacklogRun) =>
  (run.store as NonNullable<BacklogRun["store"]>).storeFor((run.STORE as { repo: string }).repo);

// ---- the frozen files -------------------------------------------------------

/** The frozen files' drift on a moved project (backlog-frozen.ts), from the clone as fetched: once a command. */
export const driftNow = (run: BacklogRun): import("./backlog-frozen.ts").Drift | null =>
  run.drift === undefined
    ? (run.drift = run.frozen && onHubNow(run) ? run.frozen.frozenDrift(run.config) : null)
    : run.drift;

/**
 * After a moved project's command fetched the store for a reason of its own: with the
 * frozen files changed since the move, one line on stderr, and the project's backlog
 * session told once per changed hash (the mark in the main checkout's .loops), naming the
 * commits. Never fails the command.
 */
export function checkFrozen(run: BacklogRun): void {
  const d = driftNow(run);
  if (!d) return;
  const f = run.frozen as NonNullable<BacklogRun["frozen"]>;
  run.warn(
    `backlog: the frozen git copy changed after the move (an older release wrote it); see ${toolCmd.backlog} doctor`,
  );
  const told = f.toldMark(run.mainCheckout);
  const p = run.PLANNING as NonNullable<BacklogRun["PLANNING"]>;
  for (const which of d.changed) {
    const mark = `${which}:${d[which] ?? "none"}`;
    if (told.has(mark)) continue;
    const text = f.driftMessage({
      repo: p.repo,
      file: p[which],
      commits: d.commits.filter((c) => c.files.includes(which)),
      cmd: toolCmd.backlog,
    });
    try {
      run.warn(
        f.send({ main: run.mainCheckout, project: storeNameOf(run.config), text, session: "backlog" }),
      );
      f.markTold(run.mainCheckout, mark);
    } catch (e) {
      run.warn(`backlog: the frozen copy's change not told: ${e instanceof Error ? e.message : e}`);
    }
  }
}

// ---- the lock and the guards ------------------------------------------------

/** Run `fn` under the backlog lock (lock.ts: a stale one is taken over under its guard, as lib.sh does). */
export const withLock = <T>(run: BacklogRun, fn: () => T): T =>
  withLockAt(run.lockDir, fn, {
    Error: fmt.BacklogError,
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
    throw new fmt.BacklogError(
      `the main checkout is on "${branch}", not ${run.TRUNK}; the backlog lives on ${run.TRUNK}`,
    );
  if (existsSync(join(run.gitDir, "MERGE_HEAD")))
    throw new fmt.BacklogError("the main checkout is in the middle of a merge; try again when it's done");
  return readHead;
}

/**
 * The switch-over guard: with an `inbox` group and no `inbox.planning`, refuse a trunk
 * write when the store holds the project's backlog (a move not pulled here). Best
 * effort: one fetch (none when the command has fetched the store already), else the
 * last fetched copy, else it goes ahead.
 */
export function guardMoved(run: BacklogRun): void {
  const STORE = run.STORE;
  if (!STORE || run.PLANNING) return;
  const to = planningStore({ inbox: { repo: STORE.repo, file: STORE.file, planning: true } });
  let text = null;
  try {
    text = projectStore(run).read((to as { backlog: string }).backlog, { fetch: !run.storeFetched });
  } catch {
    // no clone to make: go ahead
  }
  run.storeFetched = true;
  if (text !== null)
    throw new fmt.BacklogError(
      `the backlog moved to the inbox store (${STORE.repo}); run the pickup (dev-sync) and try again`,
    );
}
