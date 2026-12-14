// The backlog's home: the only code that knows where a project's backlog and archive
// live. Without `inbox.planning` they are the main checkout's files (paths.backlog,
// paths.archive); with it they are the inbox store's `<store>/backlog.md` and
// `<store>/backlog-archive.md` (config.mjs's planningStore), read and written through
// the store module (inbox-store.mjs), which alone runs git there. Every reader outside
// backlog.mjs asks it.
//
// The third home (fleet-backlog): with the switch file `<folder>/backlog-on-hub.json` in
// the store's clone the backlog is the hub's rows (loops/store/hub-ops.mjs backlog.*), keyed by
// the store's name for the project. The texts are rendered from one hub read
// (backlog-rows.mjs toTexts); a write runs the same edit on them and sends the difference
// at the read's rev, again on a stale answer. Never chosen by whether the hub answers: a
// moved project with the hub down throws HubDown (HubOld for an old schema), and with no
// hub URL on this machine NoHub. Each hub call has HUB_LIMIT_MS.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { inboxStore, planningStore, storeNameOf } from "../loops/config/config.mjs";
import { hubCall } from "../loops/store/hub.mjs";
import { hubEnv } from "../loops/store/live-backend.mjs";
import { HUB_VAR } from "../loops/config/machine.mjs";
import { MoveRefused, confirmMove, rowsOf, snapshotOf } from "./backlog-confirm.mjs";
import { StoreError, TRIES, backoffMs, storeFor } from "./inbox-store.mjs";

export { rowsOf, snapshotOf };

// format.mjs reads the project's config as it loads (and exits without one), so it and
// backlog-rows.mjs load on a moved project's first hub use, never with this module: a
// reader of a git-form backlog needs neither, and the store CLI names the config first.
const require = createRequire(import.meta.url);
/** @returns {typeof import("./backlog-rows.mjs")} */
const rowsModule = () => require("./backlog-rows.mjs");
/** @returns {typeof import("./format.mjs")} */
const fmtModule = () => require("./format.mjs");

/** The switch file's name, in the project's folder of the store. */
export const ON_HUB = "backlog-on-hub.json";
/** Each hub call from the backlog's home may take this long. */
export const HUB_LIMIT_MS = 10_000;

/** A moved project on a machine with no hub URL: not an outage, and nothing queues. */
export class NoHub extends Error {
  /** @param {string} project */
  constructor(project) {
    super(`${project}'s backlog is on the hub and this machine has no hub configured`);
    this.name = "NoHub";
    this.project = project;
  }
}

/**
 * Whether this machine has a hub URL (machine config or RISA_HUB_URL).
 * @param {Record<string, any>} _config @param {Record<string, string | undefined>} [env]
 */
export const hubConfigured = (_config, env = process.env) =>
  !!hubEnv(/** @type {NodeJS.ProcessEnv} */ (env))[HUB_VAR];

/**
 * NoHub when this machine has no hub URL: a moved project's commands check it first.
 * @param {Record<string, any>} config @param {Record<string, string | undefined>} [env]
 */
export function checkHub(config, env = process.env) {
  if (!hubConfigured(config, env)) throw new NoHub(storeNameOf(config));
}

/**
 * The switch file's store path (`<folder>/backlog-on-hub.json`), or null without a
 * planning store.
 * @param {Record<string, any>} config a valid config
 */
export function switchPath(config) {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${ON_HUB}` : null;
}

/** The switch's value: its JSON, or {} when it can't be parsed (its presence decides). */
const parseSwitch = (/** @type {string} */ text) => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/**
 * The switch as read: from the clone with no fetch first (a moved project never moves
 * back), then, absent there and with FETCH, from a fetched tip. `fetched` says whether a
 * fetch ran, so the read that follows needn't fetch again.
 * @param {Record<string, any>} config @param {{ fetch?: boolean, env?: Record<string, string | undefined> }} opts
 */
function switchOf(config, { fetch = true, env = process.env }) {
  const planning = planningStore(config);
  if (!planning) return { value: null, fetched: false };
  const path = /** @type {string} */ (switchPath(config));
  const st = storeFor(planning.repo, { env });
  // The backlog and archive come in the same read (RISA-3645): a git-form command reads them next.
  let text = st.readMany([path, planning.backlog, planning.archive], { fetch: false })[path];
  let fetched = false;
  if (text === null && fetch) {
    text = st.read(path, { fetch: true });
    fetched = true;
  }
  return { value: text === null ? null : parseSwitch(text), fetched };
}

/**
 * The project's switch file from the store's clone, parsed; null when absent (the backlog
 * is in git). With `fetch` a clone without it fetches once; one holding it never does.
 * @param {Record<string, any>} config a valid config
 * @param {ReadOpts} [opts]
 */
export const onHub = (config, opts = {}) => switchOf(config, opts).value;

/**
 * @typedef {(op: string, args?: any) => any} Hub a hub call, as hubCall makes it
 * @typedef {ReadOpts & { hub?: Hub }} HubOpts `hub` injects the hub (default: hubCall with
 *   this machine's hub URL and HUB_LIMIT_MS)
 */

/**
 * The hub call for ENV, or HUB injected. No hub URL: NoHub, before any call.
 * @param {Record<string, any>} config @param {Record<string, string | undefined>} env @param {Hub} [hub]
 * @returns {Hub}
 */
export function hubOf(config, env, hub) {
  if (hub) return hub;
  const withUrl = hubEnv(/** @type {NodeJS.ProcessEnv} */ (env));
  if (!withUrl[HUB_VAR]) throw new NoHub(storeNameOf(config));
  return (op, args) => hubCall(op, args, { env: withUrl, timeoutMs: HUB_LIMIT_MS });
}

/** One hub read of PROJECT's rows; a project the hub holds none of is refused. */
function hubRead(
  /** @type {Hub} */ call,
  /** @type {string} */ project,
  /** @type {boolean} */ archived,
  /** @type {string | undefined} */ queue = undefined,
) {
  const r = call("backlog.read", { project, archived, ...(queue ? { queue } : {}) });
  if (!r)
    throw new (fmtModule().BacklogError)(
      `the hub holds no backlog for ${project}, though its switch file says it moved`,
    );
  return r;
}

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
 * @param {HubOpts} opts
 * @returns {string | null}
 */
function textOf(config, main, which, { fetch = true, env = process.env, hub }) {
  const planning = planningStore(config);
  if (planning) {
    const s = switchOf(config, { fetch, env });
    if (s.value) {
      const project = storeNameOf(config);
      const texts = rowsModule().toTexts(
        rowsOf(hubRead(hubOf(config, env, hub), project, which === "archive")),
      );
      return texts[which];
    }
    return storeFor(planning.repo, { env }).read(planning[which], { fetch: fetch && !s.fetched });
  }
  const path = join(main, config.paths[which]);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/**
 * The backlog's text: the store's copy with `inbox.planning`, else the main
 * checkout's paths.backlog; null when missing. On the hub (the switch in the store's
 * clone) it is rendered from the hub's rows; the hub's errors pass through.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {HubOpts} [opts]
 */
export const backlogText = (config, main, opts = {}) => textOf(config, main, "backlog", opts);

/**
 * The archive's text, as backlogText reads the backlog's (paths.archive without the setting).
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {HubOpts} [opts]
 */
export const archiveText = (config, main, opts = {}) => textOf(config, main, "archive", opts);

/**
 * The backlog's and archive's texts: on the hub from one read (one state, one call), whose
 * failure throws; else backlogText's, whose failure throws, then the archive's with no
 * second fetch, read through READ (it gets the read and may answer for its failure).
 * @param {Record<string, any>} config @param {string} main @param {HubOpts} opts
 * @param {(read: () => string | null) => string | null} read
 * @returns {{ backlog: string | null, archive: string | null }}
 */
function textsOf(config, main, { fetch = true, env = process.env, hub }, read) {
  if (planningStore(config)) {
    const s = switchOf(config, { fetch, env });
    if (s.value) {
      const project = storeNameOf(config);
      return rowsModule().toTexts(rowsOf(hubRead(hubOf(config, env, hub), project, true)));
    }
  }
  const backlog = textOf(config, main, "backlog", { fetch, env, hub });
  return { backlog, archive: read(() => textOf(config, main, "archive", { fetch: false, env, hub })) };
}

/**
 * The backlog's and archive's texts together: on the hub from one read (one state, one
 * call); else backlogText's, then archiveText's with no second fetch.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {HubOpts} [opts]
 * @returns {{ backlog: string | null, archive: string | null }}
 */
export const backlogTexts = (config, main, opts = {}) => textsOf(config, main, opts, (read) => read());

/**
 * backlogTexts for a reader that ranks by the rows (the asks relay: asks/ask.ts openRows,
 * RISA-2985): the same reads, but a failed read of the archive alone gives a null archive,
 * WARN told why: an unreadable archive marks no topic archived, never hides the backlog's
 * rows. A failure of the hub, the switch or the backlog throws with its own cause, and
 * nothing is read again (RISA-3044).
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {HubOpts & { warn?: (line: string) => void }} [opts]
 * @returns {{ backlog: string | null, archive: string | null }}
 */
export function backlogTextsOrNoArchive(config, main, { warn = (l) => console.error(l), ...opts } = {}) {
  return textsOf(config, main, opts, (read) => {
    try {
      return read();
    } catch (e) {
      warn(
        `the backlog's archive can't be read (${e instanceof Error ? e.message : e}): no topic read as archived`,
      );
      return null;
    }
  });
}

/**
 * A git-form write that found the switch on the store's tip, stopped before any hub call
 * (WriteOpts `stopOnSwitch`): its caller sends the command through the filing queue.
 */
export class SwitchFound extends Error {
  constructor() {
    super("the backlog moved to the hub during the write; nothing was written");
    this.name = "SwitchFound";
  }
}

/**
 * @typedef {(texts: { backlog: string | null, archive: string | null, inbox?: string | null }) =>
 *   { backlog?: string | null, archive?: string | null, inbox?: string | null }} Edit
 * @typedef {{ log?: (line: string) => void, env?: Record<string, string | undefined>,
 *   inbox?: boolean, hub?: Hub, queue?: { key: string, n: number, already?: boolean },
 *   sleep?: (ms: number) => void, stopOnSwitch?: boolean, input?: string }} WriteOpts `queue` (a filing
 *   queue's entry, backlog-queue.mjs): the hub stores its number once; a replay it had stored
 *   before sets `queue.already`. `stopOnSwitch`: a switch found on the store's tip throws
 *   SwitchFound, no hub call made; `input` (the caller's own text): printed whole when a
 *   failed store write has no edit to keep (inbox-store.mjs)
 */

/**
 * The backlog's write: EDIT gets the backlog's and archive's texts (null: no file yet)
 * and returns their new texts (null: unchanged), run again on the new state when another
 * writer came first. With `inbox`, the project's store inbox file is a third
 * (`texts.inbox`; ingest drops its filed lines). MESSAGE may be a function, called after
 * each EDIT. Throws without `inbox.planning`: the trunk's backlog is backlog.mjs's to write.
 *
 * In git (no switch): one store commit changes them all, the switch file read with them;
 * the commit, or null when nothing changed. A switch on the store's tip (this clone hadn't
 * fetched it) aborts that write, nothing committed, and takes the hub's (with
 * `stopOnSwitch`, throws SwitchFound instead, as for a switch already in the clone).
 *
 * On the hub: the rows read (archived ones too) and rendered, EDIT, then the guard: the
 * edited texts must come back from rows byte for byte (backlog-rows.mjs normal), else a
 * BacklogError names the first item or topic that differs and nothing is written. Then one
 * backlog.write of the difference at the read rev (`queue` passed through); a stale rev
 * reads and edits again, TRIES times in all, then a StoreError as a refused push gives.
 * On a project not yet live (a crash between the move's switch and its confirm) the rows
 * may be another machine's older import: a stale answer, or a BacklogError from EDIT or the
 * guard (the hub's rows lack an item only the switch's frozen files hold), imports those
 * files again and confirms them, once, then reads and edits again (EDIT may run twice); a
 * confirm refused throws "move can't be confirmed". On a live project the BacklogError
 * throws at once.
 * MESSAGE is called and not stored. With `inbox`, the entries EDIT took out of the store
 * inbox's text are then removed by their key (format.mjs lineKey), whole, from the store's tip in one store write under MESSAGE, as backlog.mjs dropFiled
 * removes them (one already gone skipped). Returns null. No lock, and no fetch but the inbox's.
 * @param {Record<string, any>} config a valid config
 * @param {Edit} edit
 * @param {string | (() => string)} message the commit message
 * @param {WriteOpts} [opts]
 * @returns {string | null} the store commit
 */
export function writeBacklog(
  config,
  edit,
  message,
  { env = process.env, inbox = false, hub, queue, sleep, stopOnSwitch = false, ...opts } = {},
) {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: the backlog is on the trunk (no inbox.planning)`);
  const hubOpts = { env, inbox, hub, queue, sleep, log: opts.log };
  if (onHub(config, { fetch: false, env })) {
    // Found in the clone (another command fetched it since this one began): as on the tip.
    if (stopOnSwitch) throw new SwitchFound();
    return hubWrite(config, edit, message, hubOpts);
  }
  const { backlog, archive } = planning;
  const switchFile = /** @type {string} */ (switchPath(config));
  const inboxFile = inbox ? /** @type {{ file: string }} */ (inboxStore(config)).file : null;
  let moved = false;
  const sha = storeFor(planning.repo, { env }).writeFiles(
    [backlog, archive, switchFile, ...(inboxFile ? [inboxFile] : [])],
    (texts) => {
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
  if (moved && stopOnSwitch) throw new SwitchFound();
  return moved ? hubWrite(config, edit, message, hubOpts) : sha;
}

/**
 * Confirm a moved project live over its switch (read from the store's fetched tip), its
 * frozen files imported again when the hub answers stale: the first write after a crash
 * between the move's switch and its confirm, when another move's import came since.
 * @param {Record<string, any>} config @param {Hub} call @param {Record<string, string | undefined>} env
 */
function restoreMove(config, call, env) {
  const planning = /** @type {NonNullable<ReturnType<typeof planningStore>>} */ (planningStore(config));
  const project = storeNameOf(config);
  const store = storeFor(planning.repo, { env });
  const text = store.read(/** @type {string} */ (switchPath(config)), { fetch: true });
  try {
    confirmMove(call, project, snapshotOf(text === null ? null : parseSwitch(text)), () => ({
      backlog: store.read(planning.backlog, { fetch: false }),
      archive: store.read(planning.archive, { fetch: false }),
    }));
  } catch (e) {
    if (e instanceof MoveRefused)
      throw new Error(`${project}'s move can't be confirmed: ${e.message}`, { cause: e });
    throw e;
  }
}

const sleepSync = (/** @type {number} */ ms) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** @returns {typeof import("./inbox-edit.mjs")} */
const editsModule = () => require("./inbox-edit.mjs");

/**
 * The keys (format.mjs lineKey) of the store inbox entries EDIT took out of BEFORE (AFTER
 * lacks them): what the cleanup drops from the tip.
 * @param {string} before @param {string} after
 */
function takenKeys(before, after) {
  const fmt = fmtModule();
  const kept = new Set(fmt.newInboxEntries(after).map(fmt.lineKey));
  return new Set(
    fmt
      .newInboxEntries(before)
      .map(fmt.lineKey)
      .filter((k) => !kept.has(k)),
  );
}

/**
 * TEXT (the store inbox's tip) without its whole entries (bullet and details) whose key is
 * in KEYS, as backlog.mjs dropFiled drops them; null stays null.
 * @param {string | null} text @param {Set<string>} keys
 */
function dropKeys(text, keys) {
  if (text === null) return text;
  const fmt = fmtModule();
  // Parsed again after each removal: removeEntry also collapses blank lines anywhere in the
  // text, so an entry's saved line can move even above the one removed.
  for (let acc = text; ;) {
    const e = fmt.newInboxEntries(acc).find((x) => keys.has(fmt.lineKey(x)));
    const next = e ? editsModule().removeEntry(acc, e.line) : acc;
    if (next === acc) return acc;
    acc = next;
  }
}

/**
 * writeBacklog on the hub.
 * @param {Record<string, any>} config @param {Edit} edit @param {string | (() => string)} message
 * @param {WriteOpts} opts
 * @returns {null}
 */
function hubWrite(config, edit, message, { env = process.env, inbox, hub, queue, sleep = sleepSync, log }) {
  const planning = /** @type {NonNullable<ReturnType<typeof planningStore>>} */ (planningStore(config));
  const project = storeNameOf(config);
  const call = hubOf(config, env, hub);
  const { changes, normal, toRows, toTexts } = rowsModule();
  const inboxFile = inbox ? /** @type {{ file: string }} */ (inboxStore(config)).file : null;
  const store = storeFor(planning.repo, { env });
  const inboxText = inboxFile ? store.read(inboxFile) : null;
  const firstWait = Number(env.RISA_INBOX_STORE_BACKOFF_MS);
  const base = env.RISA_INBOX_STORE_BACKOFF_MS && Number.isFinite(firstWait) ? firstWait : undefined;
  /** @type {string | null | undefined} */
  let inboxAfter;
  let stored = false;
  // The first write on a project not yet live confirms it, over the switch's snapshot only.
  const snapshot = snapshotOf(switchOf(config, { fetch: false, env }).value);
  let restored = false;
  for (let tries = 1; tries <= TRIES && !stored; tries++) {
    const read = hubRead(call, project, true, queue?.key);
    // A replay the hub applied before (its answer lost): not run again, so a change since
    // (the claim reassigned, the item archived) can't refuse what was filed.
    if (queue && Number.isSafeInteger(read.applied) && read.applied >= queue.n) {
      queue.already = true;
      break;
    }
    const rows = rowsOf(read);
    const texts = toTexts(rows);
    /** @type {{ backlog: string | null, archive: string | null }} */
    let after;
    try {
      const next = edit({ ...texts, ...(inboxFile ? { inbox: inboxText } : {}) }) ?? {};
      if (typeof message === "function") message();
      inboxAfter = next.inbox;
      after = { backlog: next.backlog ?? texts.backlog, archive: next.archive ?? texts.archive };
      const ok = normal(after);
      if (ok !== true)
        throw new (fmtModule().BacklogError)(
          `the edit holds what the hub's rows don't carry (first at ${ok.first}); nothing was written`,
        );
    } catch (e) {
      // An edit refused on a project not yet live: the rows may be another machine's older
      // import, lacking what only the switch's frozen files hold. Repaired once, edited again.
      // By name too: a caller's own import of format.mjs (a test's) is another class.
      const refused = e instanceof fmtModule().BacklogError || e?.constructor?.name === "BacklogError";
      if (!refused || !snapshot || restored) throw e;
      restored = true;
      if (call("backlog.state", { project })?.live) throw e;
      restoreMove(config, call, env);
      tries--;
      continue;
    }
    const diff = changes(rows, toRows(after));
    const changed =
      diff.put.length || diff.drop.length || Object.keys(diff).some((k) => k !== "put" && k !== "drop");
    if (!changed && !queue) break;
    const r = call("backlog.write", {
      project,
      rev: read.rev,
      ...diff,
      ...(queue ? { queue } : {}),
      ...(snapshot ? { snapshot } : {}),
    });
    if (r?.stale && !restored) {
      // A crash between the move's switch and its confirm, and another move's import since:
      // the rows are imported again from the switch's frozen files and confirmed, once.
      restored = true;
      restoreMove(config, call, env);
      tries--;
    } else if (r?.ok) {
      stored = true;
      // A replay the hub had stored before (its answer lost): the caller hears it here.
      if (r.already && queue) queue.already = true;
    } else if (tries < TRIES) {
      log?.("the hub's backlog moved; building the edit on its new state");
      sleep(backoffMs(tries, base === undefined ? {} : { base }));
    } else
      throw new StoreError(
        `the hub refused ${TRIES} writes of ${project}'s backlog (it kept moving); nothing was written`,
      );
  }
  if (inboxFile && typeof inboxText === "string" && typeof inboxAfter === "string") {
    const keys = takenKeys(inboxText, inboxAfter);
    if (keys.size)
      store.write(inboxFile, (t) => dropKeys(t, keys), typeof message === "function" ? message() : message);
  }
  return null;
}
