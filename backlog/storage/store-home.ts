// The backlog in the private store: two files of the project's folder there, read and written
// through the base's access to it (loops/store/private-store-write.ts), which alone runs git in
// the clone. And the switch file beside them, `<folder>/backlog-on-hub.json`, whose presence
// says the backlog moved to the hub: hub-home.ts reads it then, and these two files stay, frozen.
import { inboxStore, planningStore } from "../../loops/config/config.ts";
import type { EditedText } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";

export type Config = Record<string, any>;
export type Env = Record<string, string | undefined>;

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE).
 */
export type ReadOpts = { fetch?: boolean; env: Env };

/** The project's files in the store, for one known to have them. */
export const filesOf = (config: Config) =>
  planningStore(config) as NonNullable<ReturnType<typeof planningStore>>;
/** The project's inbox file in the store. */
export const inboxFileOf = (config: Config): string => (inboxStore(config) as { file: string }).file;

// ---- the switch -------------------------------------------------------------

/** The switch file's name, in the project's folder of the store. */
export const ON_HUB = "backlog-on-hub.json";

/** The switch file's store path (`<folder>/backlog-on-hub.json`), or null without a planning store. */
export function switchPath(config: Config): string | null {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${ON_HUB}` : null;
}

/** The switch's value: its JSON, or {} when it can't be parsed (its presence decides). */
export function parseSwitch(text: string): Record<string, any> {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    // fallback: a switch that can't be read still says the project moved
    return {};
  }
}

/**
 * The switch as read: from the clone with no fetch first (a moved project never moves
 * back), then, absent there and with FETCH, from a fetched tip. `fetched` says whether a
 * fetch ran, so the read that follows needn't fetch again. ALONE: the two backlog files aren't
 * read with it, for a read that wants only some of a moved project's items (RISA-5272).
 */
export function readSwitch(
  config: Config,
  { fetch = true, env, alone = false }: ReadOpts & { alone?: boolean },
): { value: Record<string, any> | null; fetched: boolean } {
  const planning = planningStore(config);
  if (!planning) return { value: null, fetched: false };
  const path = switchPath(config) as string;
  const st = storeFor(planning.repo, { env });
  // The backlog and archive come in the same read (RISA-3645): a git-form command reads them next.
  const files = alone ? [path] : [path, planning.backlog, planning.archive];
  let text = st.readMany(files, { fetch: false })[path];
  let fetched = false;
  if (text === null && fetch) {
    text = st.read(path, { fetch: true });
    fetched = true;
  }
  return { value: text === null ? null : parseSwitch(text), fetched };
}

/**
 * The project's switch file from the store's clone, parsed; null when absent (the backlog
 * is in git); ALONE as readSwitch's. With `fetch` a clone without it fetches once; one holding it never does.
 */
export const onHub = (config: Config, opts: ReadOpts & { alone?: boolean }) => readSwitch(config, opts).value;

// ---- the write --------------------------------------------------------------

/** The texts a write edits; `inbox` (the store's, only when asked for) beside them. */
export type Edited = { backlog?: string | null; archive?: string | null; inbox?: string | null };
/** A write's change of the texts, null for one unchanged: run again on newer texts when another writer came first. */
export type Edit = (texts: {
  backlog: string | null;
  archive: string | null;
  inbox?: string | null;
}) => Edited;
/** A write's message; a function is called after each edit. */
export type Message = string | (() => string);

/**
 * EDIT of the backlog's and archive's files (and with INBOX the inbox's) as one store commit,
 * the switch read with them. Its sha, or null when nothing changed; `moved` when the switch is
 * on the store's tip (this clone hadn't fetched it): nothing was edited or committed then.
 */
export function writeStore(
  config: Config,
  edit: Edit,
  message: Message,
  { env, inbox, ...opts }: { env: Env; inbox: boolean; log?: (line: string) => void; input?: string },
): { moved: true } | { moved: false; sha: string | null } {
  const { repo, backlog, archive } = filesOf(config);
  const switchFile = switchPath(config) as string;
  const inboxFile = inbox ? inboxFileOf(config) : null;
  let moved = false;
  const sha = storeFor(repo, { env }).writeFiles(
    [backlog, archive, switchFile, ...(inboxFile ? [inboxFile] : [])],
    (texts): Record<string, EditedText> => {
      moved = texts[switchFile] != null;
      if (moved) return {};
      const next =
        edit({
          backlog: texts[backlog] ?? null,
          archive: texts[archive] ?? null,
          ...(inboxFile ? { inbox: texts[inboxFile] ?? null } : {}),
        }) ?? {};
      return {
        [backlog]: next.backlog ?? null,
        [archive]: next.archive ?? null,
        ...(inboxFile ? { [inboxFile]: next.inbox ?? null } : {}),
      };
    },
    message,
    opts,
  );
  return moved ? { moved } : { moved: false, sha };
}
