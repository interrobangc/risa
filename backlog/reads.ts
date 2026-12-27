// The backlog read for other areas (door.ts): parsed items and topics, never the text, on the
// config the caller hands in, from whichever home the project is on (storage/homes.ts).
import { join } from "node:path";
import { inboxStore, planningStore, storeNameOf } from "../loops/config/config.ts";
import * as home from "./storage/homes.ts";
import { hasEntries, queueDir, refused, unfiled } from "./storage/queue.ts";
import { onHub as isOnHub, switchPath } from "./storage/store-home.ts";
import { storeFor, storeRoot } from "../loops/store/private-store-write.ts";
import { formOf } from "./form.ts";
import { inboxKeys, lineKey, newInboxEntries } from "./inbox/inbox-format.ts";
import { parse, subjectIds as idsIn } from "./items.ts";
import { archivedRowsOf, openRowsOf } from "./topic-checks.ts";
import { parseRegistry, stateOf } from "./topics.ts";
import type { Item } from "./items.ts";
import { readArgs } from "./storage/hub-home.ts";
import type { Wanted } from "./storage/hub-home.ts";
import type { Facts, Row } from "./topics.ts";

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

export type { Item };
export type Topic = Row;

/**
 * `fetch: false` reads the last fetched copy, with no network; `env` finds the store's clones and
 * the hub; `archived` reads the archive too, in the same read (`"if-readable"`: one that can't be
 * read counts as none, WARN told why).
 */
export type ReadOpts = {
  fetch?: boolean;
  env?: Env;
  /** The hub call, for a caller that holds a connection; one of its own by default. */
  hub?: (op: string, args?: any) => any;
  archived?: boolean | "if-readable";
  /** The items the caller wants (all): the hub reads no others, "none" for a reader of the topics alone; the other homes give all. */
  wanted?: Wanted;
  warn?: (line: string) => void;
};

/** One read of the backlog. Each call parses what it gives, and throws when that part can't be parsed. */
export type BacklogRead = {
  /** The topics' rows in their order; none with no backlog, no table, or one in the old prose form. */
  topics(): Topic[];
  /** Whether the table is in the old prose form, which has no rows to read. */
  oldTable(): boolean;
  /** The items, one id twice included (`doctor` names those). */
  items(): Item[];
  /** The archive's rows and items; none unless the read asked for them (`archived`). */
  archivedTopics(): Topic[];
  archivedItems(): Item[];
};

/** MAIN's backlog, by CONFIG. A home that can't be read throws its own error (StoreError, HubDown, NoHub). */
export function readBacklog(config: Config, main: string, opts: ReadOpts = {}): BacklogRead {
  const { archived = false, warn, env = process.env, fetch, hub, wanted } = opts;
  const read = { env, fetch, hub, wanted };
  const texts =
    archived === "if-readable"
      ? home.backlogTextsOrNoArchive(config, main, { ...read, ...(warn ? { warn } : {}) })
      : archived
        ? home.backlogTexts(config, main, read)
        : { backlog: home.backlogText(config, main, read), archive: null };
  return readOf(config, texts);
}

/** The read of TEXTS, a backlog's and its archive's. */
function readOf(config: Config, texts: { backlog: string | null; archive: string | null }): BacklogRead {
  const form = formOf(config);
  const table = () => (texts.backlog === null ? null : parseRegistry(form, texts.backlog));
  const items = (text: string | null) => (text === null ? [] : parse(form, text, { lenient: true }).items);
  return {
    topics: () => {
      const t = table();
      return t?.format === "new" ? t.rows : [];
    },
    oldTable: () => table()?.format === "old",
    items: () => items(texts.backlog),
    archivedTopics: () => {
      const { archive } = texts;
      return archive === null ? [] : archivedRowsOf(form, archive);
    },
    archivedItems: () => items(texts.archive),
  };
}

/**
 * MAIN's open topics, each with what it comes after less the archived ones (a finished topic
 * blocks none), from one read. An archive that can't be read or parsed marks no topic archived.
 */
export function openTopics(
  config: Config,
  main: string,
  opts: Omit<ReadOpts, "archived" | "wanted"> = {},
): { topic: string; after: string[] }[] {
  return openTopicsOf(readBacklog(config, main, { ...opts, archived: "if-readable", wanted: "none" }), opts);
}

/** openTopics, of READ. */
function openTopicsOf(
  read: BacklogRead,
  { warn = console.error }: Pick<ReadOpts, "warn">,
): { topic: string; after: string[] }[] {
  const rows = read.topics();
  if (!rows.length) return [];
  let archived: string[] = [];
  try {
    archived = read.archivedTopics().map((r) => r.topic);
  } catch (e) {
    // fallback: an archive that can't be parsed archives no topic (one may then read as waiting on it)
    warn(
      `the archive can't be parsed, so no topic counts as archived: ${e instanceof Error ? e.message : e}`,
    );
  }
  return openRowsOf(rows, archived);
}

/** How old a store clone's last good fetch may be for its topics to count as current. */
export const CLONE_FRESH_MS = 5 * 60_000;
/** Each project's open topics as last parsed from its store's clone, at COMMIT. */
const PARSED = new Map<string, { commit: string; topics: ReturnType<typeof openTopics> }>();

/**
 * openTopics for a loop that holds a hub connection: one read through CALL for a project on the hub, none for
 * one whose backlog is in its checkout, and never a fetch. One whose store's clone holds no switch is read from
 * the clone, parsed once a commit, while its last good fetch is under CLONE_FRESH_MS old at NOW; null past that,
 * as its topics can't be known current: the project's dispatcher keeps it fetched. A read that fails, a clone git
 * can't read included, rejects. PARSED is told of each backlog it parses.
 */
export async function openTopicsOn(
  config: Config,
  main: string,
  call: (op: string, args?: any) => Promise<any>,
  {
    env = process.env,
    warn,
    now = Date.now(),
    parsed = () => {},
  }: Pick<ReadOpts, "env" | "warn"> & { now?: number; parsed?: () => void } = {},
): Promise<ReturnType<typeof openTopics> | null> {
  const opts = { env, fetch: false, ...(warn ? { warn } : {}) };
  const planning = planningStore(config);
  if (!planning) {
    parsed();
    return openTopics(config, main, opts);
  }
  const store = storeFor(planning.repo, { env });
  // The time first: a fetch meanwhile makes what is read newer than it says, never older. Then all of one commit:
  // a file git can't read throws, where openTopics takes it for no file, and so for no topic.
  const fetchedAt = store.lastFetch();
  const commit = store.commit();
  if (!commit) return null;
  const moved = switchPath(config) as string;
  if (store.readAt(commit, [moved])[moved] !== null) {
    const read = await call("backlog.read", readArgs(storeNameOf(config), true, { wanted: "none" }));
    parsed();
    return openTopics(config, main, { ...opts, hub: () => read });
  }
  if (fetchedAt === null || now - fetchedAt >= CLONE_FRESH_MS) return null;
  const key = JSON.stringify([storeRoot(env), planning.repo, planning.folder, config.backlog]);
  const kept = PARSED.get(key);
  if (kept?.commit === commit) return kept.topics;
  const texts = store.readAt(commit, [planning.backlog, planning.archive]);
  parsed();
  const topics = openTopicsOf(
    readOf(config, { backlog: texts[planning.backlog], archive: texts[planning.archive] }),
    opts,
  );
  PARSED.set(key, { commit, topics });
  return topics;
}

/** A topic's worked-out state (`to-write`, `planned`, `running`, `idle`, …), given FACTS it doesn't store. */
export const topicState = (row: Topic, facts: Facts): string => stateOf(row, facts);

/** The ids a commit's subject names, by CONFIG's id form (a former prefix's too). */
export const subjectIds = (config: Config, subject: string): string[] => idsIn(formOf(config), subject);

/** Whether MAIN's project keeps its backlog on the hub, by the store's clone (`fetch: false`: as last fetched). Reads the switch alone. */
export const onHub = (config: Config, opts: { fetch?: boolean; env?: Env } = {}): boolean =>
  Boolean(isOnHub(config, { env: process.env, ...opts, alone: true }));

/** How many lines of the project's store inbox no item was filed from; 0 with no store. */
export function newInboxLines(
  config: Config,
  main: string,
  opts: { fetch?: boolean; env?: Env } = {},
): number {
  const store = inboxStore(config);
  if (!store) return 0;
  const text = storeFor(store.repo, opts.env ? { env: opts.env } : {}).read(store.file, {
    fetch: opts.fetch,
  });
  if (text === null) return 0;
  const entries = newInboxEntries(formOf(config), text);
  if (!entries.length) return 0;
  const read = readBacklog(config, main, { ...opts, archived: true });
  const items = [...read.items(), ...read.archivedItems()];
  const keys = inboxKeys(items);
  return entries.filter((e) => !keys.has(lineKey(e))).length;
}

/** An entry of the filing queue not filed yet: its name (`f<n>`), its file, and its command, or why that can't be read. */
export type QueuedEntry = { name: string; file: string; argv: string[] | null; unreadable?: string };

/** The filing queue's folder in the main checkout MAIN. */
export const queueFolder = (main: string): string => queueDir(main);

/** The entries MAIN's filing queue still has to file, in their order. */
export function unfiledEntries(main: string): QueuedEntry[] {
  const dir = queueDir(main);
  if (!hasEntries(dir)) return [];
  return unfiled(dir).map((e: { n: number; argv?: unknown; unreadable?: string }) => ({
    name: `f${e.n}`,
    file: join(dir, `f${e.n}.json`),
    argv: Array.isArray(e.argv) ? (e.argv as string[]) : null,
    ...(e.unreadable === undefined ? {} : { unreadable: e.unreadable }),
  }));
}

/** Whether MAIN's filing queue still holds the entry NAME (`f<n>`): waiting, or refused and kept. */
export function stillQueued(main: string, name: string): boolean {
  const dir = queueDir(main);
  return hasEntries(dir) && [...unfiled(dir), ...refused(dir)].some((e) => `f${e.n}` === name);
}
