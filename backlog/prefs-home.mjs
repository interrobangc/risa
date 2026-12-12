// The preferences home: the only code that knows where the project's preferences doc
// lives. Without `inbox.planning`, or with it and no doc in the store, the doc is the
// checkout's `paths.preferences` file; with it and the store holding
// `<folder>/preferences.md` (config.mjs's planningStore), it is the store's copy, read
// and written through the store module (inbox-store.mjs), which alone runs git there.
// Modelled on the plan's home (plan-home.mjs): a store read fetches first, else reads
// the last fetched copy; a store it can't fetch and has no fetched copy of is an error
// (a StoreError naming the store), never an empty store.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { planningStore } from "../loops/config/config.mjs";
import { storeFor } from "./inbox-store.mjs";

/** The doc's name in the planning store's folder. */
export const PREFS_FILE = "preferences.md";

/**
 * @typedef {{ fetch?: boolean, env?: Record<string, string | undefined> }} ReadOpts
 *   `fetch: false` reads the store clone's last fetched copy with no network; `env`
 *   finds the store's clones (RISA_INBOX_STORE)
 */

/**
 * The doc in the planning store's folder (`<folder>/preferences.md`), or null without
 * `inbox.planning`.
 * @param {Record<string, any>} config a valid config
 * @returns {string | null}
 */
export function prefsPath(config) {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${PREFS_FILE}` : null;
}

/**
 * The store's copy of the doc, or null without `inbox.planning` or with none there.
 * Throws a StoreError when the store can't be fetched and has no fetched copy.
 * @param {Record<string, any>} config
 * @param {ReadOpts} opts
 * @returns {string | null}
 */
function storeText(config, { env = process.env, fetch = true }) {
  const planning = planningStore(config);
  if (!planning) return null;
  return storeFor(planning.repo, { env }).read(/** @type {string} */ (prefsPath(config)), {
    fetch,
    strict: true,
  });
}

/**
 * Where the doc lives: "store" with `inbox.planning` and the store holding it, else
 * "repo". Throws a StoreError when the store can't be fetched and has no fetched copy.
 * @param {Record<string, any>} config a valid config
 * @param {ReadOpts} [opts]
 * @returns {"store" | "repo"}
 */
export function prefsHome(config, opts = {}) {
  return storeText(config, opts) === null ? "repo" : "store";
}

/**
 * The doc's text: the store's copy when it holds one, else the file at
 * `<root>/<paths.preferences>`, else null. Throws as prefsHome does.
 * @param {Record<string, any>} config a valid config
 * @param {string} root the checkout (or worktree) whose `paths.preferences` to read
 * @param {ReadOpts} [opts]
 * @returns {string | null}
 */
export function prefsText(config, root, opts = {}) {
  const stored = storeText(config, opts);
  if (stored !== null) return stored;
  const rel = config.paths?.preferences;
  if (!rel) return null;
  const path = join(root, rel);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * Writes TEXT as the store's copy of the doc in one store commit (`inbox.planning`
 * only). Returns the commit, or null when the store's copy already reads TEXT. Throws
 * without the setting, and a StoreError as the store's write does.
 * @param {Record<string, any>} config a valid config
 * @param {string} text
 * @param {string} message the commit message
 * @param {{ log?: (line: string) => void, env?: Record<string, string | undefined> }} [opts]
 * @returns {string | null} the store commit
 */
export function writePrefs(config, text, message, { env = process.env, ...opts } = {}) {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: the preferences are in the repo (no inbox.planning)`);
  return storeFor(planning.repo, { env }).write(
    /** @type {string} */ (prefsPath(config)),
    () => text,
    message,
    opts,
  );
}
