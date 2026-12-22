// The backlog's home: the only code that knows where a project's backlog and archive
// live. Without `inbox.planning` they are the main checkout's files (paths.backlog,
// paths.archive); with it they are the inbox store's `<store>/backlog.md` and
// `<store>/backlog-archive.md` (config.ts's planningStore), read and written through
// the store module (private-store-write.ts), which alone runs git there. Every reader outside
// backlog.mjs asks it.
//
// The third home (fleet-backlog): with the switch file `<folder>/backlog-on-hub.json` in
// the store's clone the backlog is the hub's rows (loops/store/hub-ops.ts backlog.*), keyed by
// the store's name for the project. The texts are rendered from one hub read
// (backlog-rows.ts toTexts); a write runs the same edit on them and sends the difference
// at the read's rev, again on a stale answer. Never chosen by whether the hub answers: a
// moved project with the hub down throws HubDown (HubOld for an old schema), and with no
// hub URL on this machine NoHub. Each hub call has HUB_LIMIT_MS.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { inboxStore, planningStore, storeNameOf } from "../loops/config/config.ts";
import { hubCall } from "../loops/store/hub.ts";
import { hubEnv } from "../loops/store/live-backend.ts";
import { HUB_VAR } from "../loops/config/machine.ts";
import { formOf } from "./form.ts";
import { MoveRefused, confirmMove, rowsOf, snapshotOf } from "./backlog-confirm.ts";
import type { Form } from "./form.ts";
import type { Hub } from "./backlog-confirm.ts";
import type { Rows } from "./backlog-rows.ts";
import type { EditedText } from "../loops/store/private-store-read.ts";
import { StoreError, TRIES, backoffMs } from "../loops/store/private-store-read.ts";
import { storeFor } from "../loops/store/private-store-write.ts";

export { rowsOf, snapshotOf };
export type { Hub };

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;

// Loaded on a moved project's first hub use, never with this module: a reader of a git-form
// backlog needs none of them.
const require = createRequire(import.meta.url);
const rowsModule = (): typeof import("./backlog-rows.ts") => require("./backlog-rows.ts");
const fmtModule = (): typeof import("./items.ts") => require("./items.ts");
const inboxFmtModule = (): typeof import("./inbox/inbox-format.ts") => require("./inbox/inbox-format.ts");

/** The switch file's name, in the project's folder of the store. */
export const ON_HUB = "backlog-on-hub.json";
/** Each hub call from the backlog's home may take this long. */
export const HUB_LIMIT_MS = 10_000;

/** A moved project on a machine with no hub URL: not an outage, and nothing queues. */
export class NoHub extends Error {
  declare project: string;
  constructor(project: string) {
    super(`${project}'s backlog is on the hub and this machine has no hub configured`);
    this.name = "NoHub";
    this.project = project;
  }
}

/** Whether this machine has a hub URL (machine config or RISA_HUB_URL). */
export const hubConfigured = (_config: Config, env: Env = process.env) =>
  !!hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR];

/** NoHub when this machine has no hub URL: a moved project's commands check it first. */
export function checkHub(config: Config, env: Env = process.env) {
  if (!hubConfigured(config, env)) throw new NoHub(storeNameOf(config));
}

/**
 * The switch file's store path (`<folder>/backlog-on-hub.json`), or null without a
 * planning store.
 */
export function switchPath(config: Config) {
  const planning = planningStore(config);
  return planning ? `${planning.folder}/${ON_HUB}` : null;
}

/** The switch's value: its JSON, or {} when it can't be parsed (its presence decides). */
const parseSwitch = (text: string) => {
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
 */
function switchOf(config: Config, { fetch = true, env = process.env }: ReadOpts) {
  const planning = planningStore(config);
  if (!planning) return { value: null, fetched: false };
  const path = switchPath(config) as string;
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
 */
export const onHub = (config: Config, opts: ReadOpts = {}) => switchOf(config, opts).value;

/** `hub` injects the hub (default: hubCall with this machine's hub URL and HUB_LIMIT_MS). */
export type HubOpts = ReadOpts & { hub?: Hub };

/**
 * The hub call for ENV, or HUB injected. No hub URL: NoHub, before any call. RUN makes the
 * call (default: hubCall's child; the backlog command's and the tick's: hub-worker.ts heldHub's).
 */
export function hubOf(config: Config, env: Env, hub?: Hub, run: typeof hubCall = hubCall): Hub {
  if (hub) return hub;
  const withUrl = hubEnv(env as NodeJS.ProcessEnv);
  if (!withUrl[HUB_VAR]) throw new NoHub(storeNameOf(config));
  return (op, args) => run(op, args, { env: withUrl, timeoutMs: HUB_LIMIT_MS });
}

/** One hub read of PROJECT's rows; a project the hub holds none of is refused. */
function hubRead(call: Hub, project: string, archived: boolean, queue: string | undefined = undefined) {
  const r = call("backlog.read", { project, archived, ...(queue ? { queue } : {}) });
  if (!r)
    throw new (fmtModule().BacklogError)(
      `the hub holds no backlog for ${project}, though its switch file says it moved`,
    );
  return r;
}

/**
 * `fetch: false` reads the store clone's last fetched copy with no network; `env`
 * finds the store's clones (RISA_INBOX_STORE).
 */
export type ReadOpts = { fetch?: boolean; env?: Env };

/**
 * One of the backlog's files: the store's copy with the setting, else the main
 * checkout's; null when there is none.
 */
function textOf(
  config: Config,
  main: string,
  which: "backlog" | "archive",
  { fetch = true, env = process.env, hub }: HubOpts,
): string | null {
  const planning = planningStore(config);
  if (planning) {
    const s = switchOf(config, { fetch, env });
    if (s.value) {
      const project = storeNameOf(config);
      const texts = rowsModule().toTexts(
        formOf(config),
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
 */
export const backlogText = (config: Config, main: string, opts: HubOpts = {}) =>
  textOf(config, main, "backlog", opts);

/** The archive's text, as backlogText reads the backlog's (paths.archive without the setting). */
export const archiveText = (config: Config, main: string, opts: HubOpts = {}) =>
  textOf(config, main, "archive", opts);

/**
 * The backlog's and archive's texts: on the hub from one read (one state, one call), whose
 * failure throws; else backlogText's, whose failure throws, then the archive's with no
 * second fetch, read through READ (it gets the read and may answer for its failure).
 */
function textsOf(
  config: Config,
  main: string,
  { fetch = true, env = process.env, hub }: HubOpts,
  read: (read: () => string | null) => string | null,
): { backlog: string | null; archive: string | null } {
  if (planningStore(config)) {
    const s = switchOf(config, { fetch, env });
    if (s.value) {
      const project = storeNameOf(config);
      return rowsModule().toTexts(formOf(config), rowsOf(hubRead(hubOf(config, env, hub), project, true)));
    }
  }
  const backlog = textOf(config, main, "backlog", { fetch, env, hub });
  return { backlog, archive: read(() => textOf(config, main, "archive", { fetch: false, env, hub })) };
}

/**
 * The backlog's and archive's texts together: on the hub from one read (one state, one
 * call); else backlogText's, then archiveText's with no second fetch.
 */
export const backlogTexts = (config: Config, main: string, opts: HubOpts = {}) =>
  textsOf(config, main, opts, (read) => read());

/**
 * backlogTexts for a reader that ranks by the rows (the asks relay: asks/ask.ts openRows,
 * RISA-2985): the same reads, but a failed read of the archive alone gives a null archive,
 * WARN told why: an unreadable archive marks no topic archived, never hides the backlog's
 * rows. A failure of the hub, the switch or the backlog throws with its own cause, and
 * nothing is read again (RISA-3044).
 */
export function backlogTextsOrNoArchive(
  config: Config,
  main: string,
  { warn = (l) => console.error(l), ...opts }: HubOpts & { warn?: (line: string) => void } = {},
) {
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

type Edit = (texts: { backlog: string | null; archive: string | null; inbox?: string | null }) => {
  backlog?: string | null;
  archive?: string | null;
  inbox?: string | null;
};
/**
 * `queue` (a filing queue's entry, backlog-queue.ts): the hub stores its number once; a replay
 * it had stored before sets `queue.already`. `stopOnSwitch`: a switch found on the store's tip
 * throws SwitchFound, no hub call made; `input` (the caller's own text): printed whole when a
 * failed store write has no edit to keep (private-store-write.ts).
 */
type WriteOpts = {
  log?: (line: string) => void;
  env?: Env;
  inbox?: boolean;
  hub?: Hub;
  queue?: { key: string; n: number; already?: boolean };
  sleep?: (ms: number) => void;
  stopOnSwitch?: boolean;
  input?: string;
};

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
 * edited texts must come back from rows byte for byte (backlog-rows.ts normal), else a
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
 * inbox's text are then removed by their key (inbox-format.ts lineKey), whole, from the store's tip in one store write under MESSAGE, as backlog.mjs dropFiled
 * removes them (one already gone skipped). Returns null. No lock, and no fetch but the inbox's.
 */
export function writeBacklog(
  config: Config,
  edit: Edit,
  message: string | (() => string),
  { env = process.env, inbox = false, hub, queue, sleep, stopOnSwitch = false, ...opts }: WriteOpts = {},
): string | null {
  const planning = planningStore(config);
  if (!planning) throw new Error(`${config.name}: the backlog is on the trunk (no inbox.planning)`);
  const hubOpts = { env, inbox, hub, queue, sleep, log: opts.log };
  if (onHub(config, { fetch: false, env })) {
    // Found in the clone (another command fetched it since this one began): as on the tip.
    if (stopOnSwitch) throw new SwitchFound();
    return hubWrite(config, edit, message, hubOpts);
  }
  const { backlog, archive } = planning;
  const switchFile = switchPath(config) as string;
  const inboxFile = inbox ? (inboxStore(config) as { file: string }).file : null;
  let moved = false;
  const sha = storeFor(planning.repo, { env }).writeFiles(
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
  if (moved && stopOnSwitch) throw new SwitchFound();
  return moved ? hubWrite(config, edit, message, hubOpts) : sha;
}

/**
 * Confirm a moved project live over its switch (read from the store's fetched tip), its
 * frozen files imported again when the hub answers stale: the first write after a crash
 * between the move's switch and its confirm, when another move's import came since.
 */
function restoreMove(config: Config, call: Hub, env: Env) {
  const planning = planningStore(config) as NonNullable<ReturnType<typeof planningStore>>;
  const project = storeNameOf(config);
  const store = storeFor(planning.repo, { env });
  const text = store.read(switchPath(config) as string, { fetch: true });
  try {
    confirmMove(formOf(config), call, project, snapshotOf(text === null ? null : parseSwitch(text)), () => ({
      backlog: store.read(planning.backlog, { fetch: false }),
      archive: store.read(planning.archive, { fetch: false }),
    }));
  } catch (e) {
    if (e instanceof MoveRefused)
      throw new Error(`${project}'s move can't be confirmed: ${e.message}`, { cause: e });
    throw e;
  }
}

const sleepSync = (ms: number) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const editsModule = (): typeof import("./inbox/inbox-edit.ts") => require("./inbox/inbox-edit.ts");

/**
 * The keys (inbox-format.ts lineKey) of the store inbox entries EDIT took out of BEFORE (AFTER
 * lacks them): what the cleanup drops from the tip.
 */
function takenKeys(form: Form, before: string, after: string) {
  const fmt = inboxFmtModule();
  const kept = new Set(fmt.newInboxEntries(form, after).map(fmt.lineKey));
  return new Set(
    fmt
      .newInboxEntries(form, before)
      .map(fmt.lineKey)
      .filter((k) => !kept.has(k)),
  );
}

/**
 * TEXT (the store inbox's tip) without its whole entries (bullet and details) whose key is
 * in KEYS, as backlog.mjs dropFiled drops them; null stays null.
 */
function dropKeys(form: Form, text: string | null, keys: Set<string>) {
  if (text === null) return text;
  const fmt = inboxFmtModule();
  // Parsed again after each removal: removeEntry also collapses blank lines anywhere in the
  // text, so an entry's saved line can move even above the one removed.
  for (let acc = text; ;) {
    const e = fmt.newInboxEntries(form, acc).find((x) => keys.has(fmt.lineKey(x)));
    const next = e ? editsModule().removeEntry(acc, e.line) : acc;
    if (next === acc) return acc;
    acc = next;
  }
}

/** writeBacklog on the hub. */
function hubWrite(
  config: Config,
  edit: Edit,
  message: string | (() => string),
  { env = process.env, inbox, hub, queue, sleep = sleepSync, log }: WriteOpts,
): null {
  const planning = planningStore(config) as NonNullable<ReturnType<typeof planningStore>>;
  const project = storeNameOf(config);
  const form = formOf(config);
  const call = hubOf(config, env, hub);
  const { changes, editedRows, toTexts } = rowsModule();
  const inboxFile = inbox ? (inboxStore(config) as { file: string }).file : null;
  const store = storeFor(planning.repo, { env });
  const inboxText = inboxFile ? store.read(inboxFile) : null;
  const firstWait = Number(env.RISA_INBOX_STORE_BACKOFF_MS);
  const base = env.RISA_INBOX_STORE_BACKOFF_MS && Number.isFinite(firstWait) ? firstWait : undefined;
  let inboxAfter: string | null | undefined;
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
    const texts = toTexts(form, rows);
    let afterRows: Rows;
    try {
      const next = edit({ ...texts, ...(inboxFile ? { inbox: inboxText } : {}) }) ?? {};
      if (typeof message === "function") message();
      inboxAfter = next.inbox;
      const after = { backlog: next.backlog ?? texts.backlog, archive: next.archive ?? texts.archive };
      // An edit that never rendered the archive (a set, a note) leaves its rows as read.
      const ok = editedRows(form, rows, after, after.archive === texts.archive);
      if ("first" in ok)
        throw new (fmtModule().BacklogError)(
          `the edit holds what the hub's rows don't carry (first at ${ok.first}); nothing was written`,
        );
      afterRows = ok;
    } catch (e) {
      // An edit refused on a project not yet live: the rows may be another machine's older
      // import, lacking what only the switch's frozen files hold. Repaired once, edited again.
      // By name too: a caller's own import of items.ts (a test's) is another class.
      const refused =
        e instanceof fmtModule().BacklogError ||
        (e as { constructor?: { name?: string } } | null | undefined)?.constructor?.name === "BacklogError";
      if (!refused || !snapshot || restored) throw e;
      restored = true;
      if (call("backlog.state", { project })?.live) throw e;
      restoreMove(config, call, env);
      tries--;
      continue;
    }
    const diff = changes(rows, afterRows);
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
    const keys = takenKeys(form, inboxText, inboxAfter);
    if (keys.size)
      store.write(
        inboxFile,
        (t) => dropKeys(form, t, keys),
        typeof message === "function" ? message() : message,
      );
  }
  return null;
}
