// The backlog's home: the only code that knows where a project's backlog and archive
// live. Without `inbox.planning` they are the main checkout's files (paths.backlog,
// paths.archive); with it they are the inbox store's `<store>/backlog.md` and
// `<store>/backlog-archive.md` (config.mjs's planningStore), read and written through
// the store module (inbox-store.mjs), which alone runs git there. Every reader outside
// backlog.mjs asks it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inboxStore, planningStore } from "../loops/config.mjs";
import { storeFor } from "./inbox-store.mjs";

/**
 * @typedef {{ fetch?: boolean, env?: Record<string, string | undefined> }} ReadOpts
 *   `fetch: false` reads the store clone's last fetched copy with no network; `env`
 *   finds the store's clones (RISA_INBOX_STORE)
 */

/**
 * One of the backlog's files: the store's copy with the setting, else the main
 * checkout's; null when there is none.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {"backlog" | "archive"} which
 * @param {ReadOpts} opts
 * @returns {string | null}
 */
function textOf(config, main, which, { fetch = true, env = process.env }) {
  const planning = planningStore(config);
  if (planning) return storeFor(planning.repo, { env }).read(planning[which], { fetch });
  const path = join(main, config.paths[which]);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * The backlog's text: the store's copy with `inbox.planning`, else the main
 * checkout's paths.backlog; null when missing.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {ReadOpts} [opts]
 */
export const backlogText = (config, main, opts = {}) => textOf(config, main, "backlog", opts);

/**
 * The archive's text, as backlogText reads the backlog's (paths.archive without the setting).
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {ReadOpts} [opts]
 */
export const archiveText = (config, main, opts = {}) => textOf(config, main, "archive", opts);

/**
 * The store write of the backlog and archive (`inbox.planning` only): EDIT gets the
 * store tip's `{ backlog, archive }` (null: no file yet) and returns their new texts
 * (null: unchanged), run again on the new tip when another push came first. With
 * `inbox`, the project's store inbox file is a third (`texts.inbox`; ingest drops its
 * filed lines in the same commit). One commit changes them all; null when nothing
 * changed. MESSAGE may be a function, called after each EDIT. Throws without the
 * setting: the trunk's backlog is backlog.mjs's to write.
 * @param {Record<string, any>} config a valid config
 * @param {(texts: { backlog: string | null, archive: string | null, inbox?: string | null }) =>
 *   { backlog?: string | null, archive?: string | null, inbox?: string | null }} edit
 * @param {string | (() => string)} message the commit message
 * @param {{ log?: (line: string) => void, env?: Record<string, string | undefined>,
 *   inbox?: boolean }} [opts]
 * @returns {string | null} the store commit
 */
export function writeBacklog(config, edit, message, { env = process.env, inbox = false, ...opts } = {}) {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: the backlog is on the trunk (no inbox.planning)`);
  const { backlog, archive } = planning;
  const inboxFile = inbox ? /** @type {{ file: string }} */ (inboxStore(config)).file : null;
  return storeFor(planning.repo, { env }).writeFiles(
    inboxFile ? [backlog, archive, inboxFile] : [backlog, archive],
    (texts) => {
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
}
