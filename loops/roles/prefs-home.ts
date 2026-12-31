// The preferences home: the only code that knows where the project's preferences doc
// lives. Without `inbox.planning`, or with it and no doc in the store, the doc is the
// checkout's `paths.preferences` file; with it and the store holding
// `<folder>/preferences.md` (config.ts's planningStore), it is the store's copy, read
// and written through the store module (private-store-write.ts), which alone runs git there.
// Modelled on the plan's home (plan-home.ts): a store read fetches first, else reads
// the last fetched copy; a store it can't fetch and has no fetched copy of is an error
// (a StoreError naming the store), never an empty store.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore } from "../config/config.ts";
import { storeFor } from "../store/private-store-write.ts";

/** The doc's name in the planning store's folder. */
export const PREFS_FILE = "preferences.md";

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE); `current` throws a StoreError where the store can't be
 * fetched, though it has a fetched copy.
 */
export type ReadOpts = { fetch?: boolean; env?: Env; current?: boolean };

/**
 * The doc in the planning store's folder (`<folder>/preferences.md`), or null without
 * `inbox.planning`.
 */
export function prefsPath(config: Config): string | null {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${PREFS_FILE}` : null;
}

/**
 * The store's copy of the doc, or null without `inbox.planning` or with none there.
 * Throws a StoreError when the store can't be fetched and has no fetched copy.
 */
function storeText(
  config: Config,
  { env = process.env, fetch = true, current = false }: ReadOpts,
): string | null {
  const planning = planningStore(config);
  if (!planning) return null;
  return storeFor(planning.repo, { env }).read(prefsPath(config) as string, {
    fetch,
    strict: true,
    current,
  });
}

/**
 * Where the doc lives: "store" with `inbox.planning` and the store holding it, else
 * "repo". Throws a StoreError when the store can't be fetched and has no fetched copy.
 */
export function prefsHome(config: Config, opts: ReadOpts = {}): "store" | "repo" {
  return storeText(config, opts) === null ? "repo" : "store";
}

/**
 * The doc's text: the store's copy when it holds one, else the file at
 * `<root>/<paths.preferences>` (ROOT: the checkout or worktree), else null. Throws as
 * prefsHome does, and for a file that is there and can't be read.
 */
export function prefsText(config: Config, root: string, opts: ReadOpts = {}): string | null {
  const stored = storeText(config, opts);
  if (stored !== null) return stored;
  const rel = config.paths?.preferences;
  if (!rel) return null;
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch (e) {
    // Only a file that isn't there is no doc: one behind a folder that can't be searched, or is a file, is unread (RISA-5890).
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Writes TEXT as the store's copy of the doc in one store commit (`inbox.planning`
 * only). Returns the commit, or null when the store's copy already reads TEXT. Throws
 * without the setting, and a StoreError as the store's write does.
 */
export function writePrefs(
  config: Config,
  text: string,
  message: string,
  { env = process.env, ...opts }: { log?: (line: string) => void; env?: Env } = {},
): string | null {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: the preferences are in the repo (no inbox.planning)`);
  return storeFor(planning.repo, { env }).write(prefsPath(config) as string, () => text, message, opts);
}
