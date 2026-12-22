// The backlog read for other areas (door.ts): parsed items and topics, never the text, on the
// config the caller hands in, from whichever home the project is on (backlog-home.ts). The parsers
// load at the first parse: they read the starting process's config as they load, and exit on a
// broken one (parse-config.ts), so a caller that only imports the door never meets that.
import { createRequire } from "node:module";
import { join } from "node:path";
import { inboxStore } from "../loops/config/config.ts";
import * as home from "./backlog-home.ts";
import { hasEntries, queueDir, refused, unfiled } from "./backlog-queue.ts";
import { storeFor } from "../loops/store/private-store-write.ts";
import type { Item } from "./format.ts";
import type { Facts, Row } from "./registry.ts";

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

export type { Item };
export type Topic = Row;

const require = createRequire(import.meta.url);
const formatModule = (): typeof import("./format.ts") => require("./format.ts");
const registryModule = (): typeof import("./registry.ts") => require("./registry.ts");
const checksModule = (): typeof import("./registry-checks.ts") => require("./registry-checks.ts");
const inboxModule = (): typeof import("./inbox/inbox-format.ts") => require("./inbox/inbox-format.ts");
const parseConfig = (): typeof import("./parse-config.ts") => require("./parse-config.ts");

/** FN with the parsers on CONFIG. */
const parsing = <T>(config: Config, fn: () => T): T =>
  parseConfig().withParseConfig(
    config as Parameters<typeof import("./parse-config.ts").withParseConfig>[0],
    fn,
  );

/**
 * `fetch: false` reads the last fetched copy, with no network; `env` finds the store's clones and
 * the hub; `archived` reads the archive too, in the same read (`"if-readable"`: one that can't be
 * read counts as none, WARN told why).
 */
export type ReadOpts = {
  fetch?: boolean;
  env?: Env;
  archived?: boolean | "if-readable";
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
  const { archived = false, warn, ...read } = opts;
  const texts =
    archived === "if-readable"
      ? home.backlogTextsOrNoArchive(config, main, { ...read, ...(warn ? { warn } : {}) })
      : archived
        ? home.backlogTexts(config, main, read)
        : { backlog: home.backlogText(config, main, read), archive: null };
  const table = () =>
    texts.backlog === null
      ? null
      : parsing(config, () => registryModule().parseRegistry(texts.backlog as string));
  const items = (text: string | null) =>
    text === null ? [] : parsing(config, () => formatModule().parse(text, { lenient: true }).items);
  return {
    topics: () => {
      const t = table();
      return t?.format === "new" ? t.rows : [];
    },
    oldTable: () => table()?.format === "old",
    items: () => items(texts.backlog),
    archivedTopics: () => {
      const { archive } = texts;
      return archive === null ? [] : parsing(config, () => checksModule().archivedRowsOf(archive));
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
  opts: Omit<ReadOpts, "archived"> = {},
): { topic: string; after: string[] }[] {
  const read = readBacklog(config, main, { ...opts, archived: "if-readable" });
  const rows = read.topics();
  if (!rows.length) return [];
  let archived: string[] = [];
  try {
    archived = read.archivedTopics().map((r) => r.topic);
  } catch (e) {
    // fallback: an archive that can't be parsed archives no topic (one may then read as waiting on it)
    (opts.warn ?? console.error)(
      `the archive can't be parsed, so no topic counts as archived: ${e instanceof Error ? e.message : e}`,
    );
  }
  return checksModule().openRowsOf(rows, archived);
}

/** A topic's worked-out state (`to-write`, `planned`, `running`, `idle`, …), given FACTS it doesn't store. */
export const topicState = (config: Config, row: Topic, facts: Facts): string =>
  parsing(config, () => registryModule().stateOf(row, facts));

/** The ids a commit's subject names, by CONFIG's id form (a former prefix's too). */
export const subjectIds = (config: Config, subject: string): string[] =>
  parsing(config, () => formatModule().subjectIds(subject));

/** Whether MAIN's project keeps its backlog on the hub, by the store's clone (`fetch: false`: as last fetched). */
export const onHub = (config: Config, opts: { fetch?: boolean; env?: Env } = {}): boolean =>
  Boolean(home.onHub(config, opts));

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
  const inbox = inboxModule();
  const entries = parsing(config, () => inbox.newInboxEntries(text));
  if (!entries.length) return 0;
  const read = readBacklog(config, main, { ...opts, archived: true });
  const items = [...read.items(), ...read.archivedItems()];
  return parsing(config, () => {
    const keys = inbox.inboxKeys(items);
    return entries.filter((e) => !keys.has(inbox.lineKey(e))).length;
  });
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
