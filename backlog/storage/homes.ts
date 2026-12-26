// A project's backlog, whichever of its three homes it is in: the hub (hub-home.ts), the private
// store (store-home.ts) or files on its trunk (trunk-home.ts). Without `inbox.planning` it is the
// trunk's; with it the store's, unless the switch in the store's clone says it moved to the hub.
// This module alone chooses, and gives one read (readHome) and one stored write (writeBacklog).
// A command holds what it read as a value, a Copy, and hands that on: nothing here remembers a
// read.
import { join } from "node:path";
import { planningStore, storeNameOf } from "../../loops/config/config.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { readText } from "../run.ts";
import type { BacklogRun } from "../run.ts";
import type { Form } from "../form.ts";
import * as fmt from "../items.ts";
import * as frozen from "./frozen.ts";
import { hubTexts, writeHub } from "./hub-home.ts";
import type { Hub, QueueRef, Wanted } from "./hub-home.ts";
import { onHub, readSwitch, writeStore } from "./store-home.ts";
import type { Config, Edit, Env, Message, ReadOpts } from "./store-home.ts";

type Backlog = import("../items.ts").Backlog;

// ---- one read ---------------------------------------------------------------

/** `hub` injects the hub (default: hubCall with this machine's hub URL and HUB_LIMIT_MS); `wanted`: the items the hub gives (all). */
export type HubOpts = ReadOpts & { hub?: Hub; wanted?: Wanted };

/** What a read of a project's home gave. */
interface HomeRead {
  home: "trunk" | "store" | "hub";
  /** Whether the store's clone was fetched for it, or is where it is from: what is read of the store next needs no fetch. */
  storeRead: boolean;
  /** Null when there is none. */
  backlog: string | null;
  /** Read when asked for, from the same state, with no fetch; on the hub in the read itself. */
  archive: () => string | null;
}

/**
 * MAIN's backlog by CONFIG, from its home; the hub's, store's and switch's errors pass through.
 * ARCHIVED: the archive is wanted too (on the hub one read gives both, at a cost).
 */
function readHome(
  config: Config,
  main: string,
  { fetch = true, env, hub, wanted = "all", archived }: HubOpts & { archived: boolean },
): HomeRead {
  const planning = planningStore(config);
  if (!planning)
    return {
      home: "trunk",
      storeRead: false,
      backlog: readText(join(main, config.paths.backlog)),
      archive: () => readText(join(main, config.paths.archive)),
    };
  const { value: moved, fetched } = readSwitch(config, { fetch, env, alone: wanted !== "all" });
  if (moved) {
    const texts = hubTexts(config, { env, hub, archived, wanted });
    return { home: "hub", storeRead: fetched, backlog: texts.backlog, archive: () => texts.archive };
  }
  const store = storeFor(planning.repo, { env });
  return {
    home: "store",
    storeRead: true,
    backlog: store.read(planning.backlog, { fetch: fetch && !fetched }),
    archive: () => store.read(planning.archive, { fetch: false }),
  };
}

/** The backlog's text; null when there is none. */
export const backlogText = (config: Config, main: string, opts: HubOpts): string | null =>
  readHome(config, main, { ...opts, archived: false }).backlog;

/** The archive's text; null when there is none. */
export const archiveText = (config: Config, main: string, opts: HubOpts): string | null =>
  readHome(config, main, { ...opts, archived: true }).archive();

/** The backlog's and archive's texts together, of one state. */
export function backlogTexts(config: Config, main: string, opts: HubOpts) {
  const read = readHome(config, main, { ...opts, archived: true });
  return { backlog: read.backlog, archive: read.archive() };
}

/**
 * backlogTexts for a reader that ranks by the rows (the asks relay, RISA-2985): a failed read of
 * the archive alone gives a null archive, WARN told why: an unreadable archive marks no topic
 * archived, never hides the backlog's rows. A failure of the hub, the switch or the backlog
 * throws with its own cause, and nothing is read again (RISA-3044).
 */
export function backlogTextsOrNoArchive(
  config: Config,
  main: string,
  { warn = (l) => console.error(l), ...opts }: HubOpts & { warn?: (line: string) => void },
) {
  const read = readHome(config, main, { ...opts, archived: true });
  let archive: string | null = null;
  try {
    archive = read.archive();
  } catch (e) {
    warn(
      `the backlog's archive can't be read (${e instanceof Error ? e.message : e}): no topic read as archived`,
    );
  }
  return { backlog: read.backlog, archive };
}

// ---- a command's copy -------------------------------------------------------

/** The backlog as a command read it, or as its write is about to change it: one state, passed on as a value. */
export interface Copy {
  home: HomeRead["home"];
  storeRead: boolean;
  /** It holds only the items its reader wanted: written back it would drop the rest, so a write refuses it. */
  narrowed?: boolean;
  text: string;
  archiveText: () => string | null;
  /** The backlog parsed, a new one each time: a write changes the one it asked for. */
  backlog: (opts?: { lenient?: boolean }) => Backlog;
  /** The archive parsed, a new one each time; null when there's none yet. */
  archive: (opts?: { lenient?: boolean }) => Backlog | null;
  /** The archive read leniently, parsed once: to look at, never to change. */
  archived: () => Backlog | null;
}

/** READ as a Copy in FORM. */
export function copyOf(form: Form, read: Omit<HomeRead, "backlog"> & { backlog: string }): Copy {
  const parsed = (text: string | null, opts?: { lenient?: boolean }) =>
    text === null ? null : fmt.parse(form, text, opts);
  let archived: Backlog | null | undefined;
  return {
    home: read.home,
    storeRead: read.storeRead,
    text: read.backlog,
    archiveText: read.archive,
    backlog: (opts) => fmt.parse(form, read.backlog, opts),
    archive: (opts) => parsed(read.archive(), opts),
    archived: () =>
      archived === undefined ? (archived = parsed(read.archive(), { lenient: true })) : archived,
  };
}

/** The error for a project whose home holds no backlog. */
export const noBacklog = ({ PLANNING: p, file }: BacklogRun): Error =>
  new fmt.BacklogError(
    p
      ? `the inbox store (${p.repo}) has no ${p.backlog}: with inbox.planning the backlog lives there`
      : `${file} doesn't exist (is dev checked out there?)`,
  );

/**
 * The backlog as it is now. The store is fetched first, unless FETCH is false, or `"if-missing"`:
 * then only when the last fetched copy holds none. WANTED: a hub's copy holds only those items, to read and
 * never to write from (`narrowed`); the other homes' is whole.
 */
export function current(
  run: BacklogRun,
  { fetch = true, wanted }: { fetch?: boolean | "if-missing"; wanted?: Wanted } = {},
): Copy {
  const { env, hub } = run;
  const readWith = (now: boolean) =>
    readHome(run.config, run.mainCheckout, { fetch: now, env, hub, wanted, archived: true });
  let read = readWith(fetch === true);
  if (read.backlog === null && fetch === "if-missing" && read.home === "store") read = readWith(true);
  if (read.backlog === null) throw noBacklog(run);
  const copy = copyOf(run.form, { ...read, backlog: read.backlog });
  return { ...copy, narrowed: read.home === "hub" && wanted !== undefined && wanted !== "all" };
}

/**
 * Whether the run's backlog is on the hub, by the switch in the store's clone. With FETCH a clone
 * without it fetches once to look; one holding it never does. ALONE as readSwitch's.
 */
export const onHubNow = (
  run: BacklogRun,
  { fetch = false, alone = false }: { fetch?: boolean; alone?: boolean } = {},
): boolean => onHub(run.config, { fetch, env: run.env, alone }) !== null;

/** The project's private store (only with a config `inbox` group). */
export const projectStore = (run: BacklogRun) =>
  storeFor((run.STORE as { repo: string }).repo, { env: run.env });

// ---- the stored write -------------------------------------------------------

/**
 * A write that found the switch, stopped before any hub call (`stopOnSwitch`): its caller sends
 * the command through the filing queue.
 */
export class SwitchFound extends Error {
  constructor() {
    super("the backlog moved to the hub during the write; nothing was written");
    this.name = "SwitchFound";
  }
}

/**
 * `inbox`: the project's store inbox is a third text (ingest drops its filed lines). `queue`: the
 * filing queue's entry this write files (hub-home.ts). `stopOnSwitch`: the switch, in the clone or
 * on the store's tip, throws SwitchFound. `input` (the caller's own text): printed whole when a
 * failed store write has no edit to keep (private-store-write.ts).
 */
export type StoredWriteOpts = {
  log?: (line: string) => void;
  env: Env;
  inbox?: boolean;
  hub?: Hub;
  queue?: QueueRef;
  sleep?: (ms: number) => void;
  stopOnSwitch?: boolean;
  input?: string;
};

/**
 * The write of a backlog kept off the trunk: EDIT gets the texts (null: no file yet) and gives
 * their new ones (null: unchanged), run again on the new state when another writer came first.
 * In the store, one commit of them all, its sha (null when nothing changed); on the hub, one
 * write of the rows, null. The switch found on the store's tip (this clone hadn't fetched it)
 * ends the store's write with nothing committed, and the hub's takes over.
 */
export function writeBacklog(
  config: Config,
  edit: Edit,
  message: Message,
  { env, inbox = false, hub, queue, sleep, stopOnSwitch = false, ...opts }: StoredWriteOpts,
): string | null {
  if (!planningStore(config))
    throw new Error(`${config.name}: the backlog is on the trunk (no inbox.planning)`);
  if (!onHub(config, { fetch: false, env })) {
    const done = writeStore(config, edit, message, { env, inbox, ...opts });
    if (done.moved === false) return done.sha;
  }
  if (stopOnSwitch) throw new SwitchFound();
  writeHub(config, edit, message, { env, inbox, hub, queue, sleep, log: opts.log });
  return null;
}

// ---- the frozen files -------------------------------------------------------

/** The frozen files' drift on a moved project (frozen.ts), from the clone as fetched: once a command. */
export const driftNow = (run: BacklogRun): frozen.Drift | null =>
  run.once("drift", () =>
    run.checkDrift && onHubNow(run) ? frozen.frozenDrift(run.config, { env: run.env }) : null,
  );

/**
 * After a moved project's command fetched the store for a reason of its own: with the
 * frozen files changed since the move, one line on stderr, and a notice for each changed hash
 * not told yet (the mark in the main checkout's .loops), naming the commits.
 */
export function checkFrozen(run: BacklogRun): void {
  const d = driftNow(run);
  if (!d) return;
  run.warn(
    `backlog: the frozen git copy changed after the move (an older release wrote it); see ${run.form.tool.backlog} doctor`,
  );
  const told = frozen.toldMark(run.mainCheckout);
  const p = run.PLANNING as NonNullable<BacklogRun["PLANNING"]>;
  for (const which of d.changed) {
    const mark = `${which}:${d[which] ?? "none"}`;
    if (told.has(mark)) continue;
    run.notices.push({
      main: run.mainCheckout,
      project: storeNameOf(run.config),
      ids: [mark],
      text: frozen.driftMessage({
        repo: p.repo,
        file: p[which],
        commits: d.commits.filter((c) => c.files.includes(which)),
        cmd: run.form.tool.backlog,
      }),
      untold: "backlog: the frozen copy's change not told",
    });
  }
}
