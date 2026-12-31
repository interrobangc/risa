// The backlog on the hub: a project's rows (loops/store/hub-ops.ts backlog.*), keyed by the
// store's name for it. A read renders the two texts from the rows (rows.ts); a write runs the
// same edit on them and sends the difference at the read's rev, again on a stale answer. A
// project is here because its switch says so (store-home.ts), never because the hub answers:
// with the hub down a call throws HubDown (HubOld for an old schema), and with no hub URL on
// this machine NoHub. Each call has HUB_LIMIT_MS (callLimit).
import { storeNameOf } from "../../loops/config/config.ts";
import { HUB_VAR } from "../../loops/config/machine.ts";
import { hubCallNow } from "../../loops/store/tick-hub.ts";
import { callLimit, withRetry } from "../../loops/store/hub-db.ts";
import { hubEnv } from "../../loops/store/live-backend.ts";
import { StoreError, TRIES, backoffMs, sleepSync } from "../../loops/store/private-store-read.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { formOf } from "../form.ts";
import type { Form } from "../form.ts";
import { removeEntry } from "../inbox/inbox-edit.ts";
import { lineKey, newInboxEntries } from "../inbox/inbox-format.ts";
import { BacklogError } from "../items.ts";
import { MoveRefused, confirmMove, rowsOf, snapshotOf } from "./confirm.ts";
import type { Hub } from "./confirm.ts";
import { changes, editedRows, toTexts } from "./rows.ts";
import type { Rows, Texts } from "./rows.ts";
import { filesOf, inboxFileOf, parseSwitch, readSwitch, switchPath } from "./store-home.ts";
import type { Config, Edit, Edited, Env, Message } from "./store-home.ts";

export type { Hub };

/** Each hub call from the backlog's home may take this long. */
export const HUB_LIMIT_MS = 10_000;

/** The wait before a read's one retry, in seconds. */
const READ_RETRY = [1];

/** A moved project on a machine with no hub URL: not an outage, and nothing queues. */
export class NoHub extends Error {
  declare project: string;
  constructor(project: string) {
    super(`${project}'s backlog is on the hub and this machine has no hub configured`);
    this.name = "NoHub";
    this.project = project;
  }
}

/** The exit code for a moved project whose hub is down, too old, or not configured here. */
export const HUB_EXIT = 69;

/** The line for a command the hub stopped (E is NoHub, HubDown or HubOld) on CONFIG; null for any other error. */
export function hubErrorLine(e: unknown, config: Config): string | null {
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

/** Whether this machine has a hub URL (machine config or RISA_HUB_URL). */
export const hubConfigured = (env: Env): boolean => !!hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR];

/** NoHub when this machine has no hub URL: a moved project's commands check it first. */
export function checkHub(config: Config, env: Env): void {
  if (!hubConfigured(env)) throw new NoHub(storeNameOf(config));
}

/**
 * The hub call for ENV, or HUB injected. No hub URL: NoHub, before any call. RUN makes the
 * call (default: hubCall's child, or in a tick its held hub; the backlog command's: hub-worker.ts heldHub's).
 */
export function hubOf(config: Config, env: Env, hub?: Hub, run: typeof hubCallNow = hubCallNow): Hub {
  if (hub) return hub;
  const withUrl = hubEnv(env as NodeJS.ProcessEnv);
  if (!withUrl[HUB_VAR]) throw new NoHub(storeNameOf(config));
  return callBy(withUrl, run);
}

/** The hub call by RUN under WITHURL, an env that has the hub's URL. */
const callBy =
  (withUrl: NodeJS.ProcessEnv, run: typeof hubCallNow): Hub =>
  (op, args) =>
    run(op, args, { env: withUrl, timeoutMs: callLimit(HUB_LIMIT_MS, withUrl) });

/**
 * Which items a read wants: every one, those not archived, one topic's that aren't archived, or none (the
 * topics alone). The topics come with each. Only the hub narrows by it: the other homes give their whole
 * text, so a caller filters all the same. A narrowed read is never written from.
 */
export type Wanted = "all" | "open" | "none" | { prd: string };

/** WANTED as backlog.read takes it. */
const wantedArgs = (wanted: Wanted): { items?: false | "open"; prd?: string } =>
  typeof wanted === "object"
    ? { prd: wanted.prd }
    : wanted === "all"
      ? {}
      : { items: wanted === "none" ? false : "open" };

/** backlog.read's arguments for PROJECT's rows with the items WANTED, for the filing queue QUEUE when given. */
export const readArgs = (
  project: string,
  archived: boolean,
  { queue, wanted = "all" }: { queue?: string; wanted?: Wanted } = {},
) => ({ project, archived, ...(queue ? { queue } : {}), ...wantedArgs(wanted) });

/**
 * One hub read of PROJECT's rows, for the filing queue QUEUE when given, with the items WANTED; a
 * project the hub holds none of is refused.
 */
function hubRead(
  call: Hub,
  project: string,
  archived: boolean,
  opts: { queue?: string; wanted?: Wanted } = {},
) {
  const r = call("backlog.read", readArgs(project, archived, opts));
  if (!r)
    throw new BacklogError(`the hub holds no backlog for ${project}, though its switch file says it moved`);
  return r;
}

/**
 * The statuses on the hub of PROJECT's items by their numbers NS, each with its commit (null: none), the archived
 * ones too (RISA-5754): any project's, by its store name, with no config of its own here. An item that isn't there has none; null: no hub is configured
 * on this machine, or the project's backlog isn't on it. A hub that can't answer throws HubDown or HubOld.
 */
export function hubStatuses(
  project: string,
  ns: number[],
  { env = process.env, hub }: { env?: Env; hub?: Hub } = {},
): Map<number, { status: string; commit: string | null }> | null {
  if (!hub && !hubConfigured(env)) return null;
  const call = hub ?? callBy(hubEnv(env as NodeJS.ProcessEnv), hubCallNow);
  const rows: { n: number; status: string; commit: string | null }[] | null = call("backlog.statuses", {
    project,
    ns,
  });
  return rows && new Map(rows.map(({ n, status, commit }) => [n, { status, commit }]));
}

/** The project's texts from one hub read, one state; the archive's null unless ARCHIVED asked for it; they hold the items WANTED. */
export function hubTexts(
  config: Config,
  { env, hub, archived, wanted }: { env: Env; hub?: Hub; archived: boolean; wanted?: Wanted },
): Texts {
  // A read changes nothing, so one that didn't get through is asked once more (RISA-3898); quietly: a hub still
  // down is said once, by the error. A write's own read isn't: it queues instead.
  const ask = withRetry(hubOf(config, env, hub), { delays: READ_RETRY, log: () => {} });
  const read = hubRead(ask, storeNameOf(config), archived, { wanted });
  return toTexts(formOf(config), rowsOf(read));
}

// ---- the write --------------------------------------------------------------

/** A filing queue's entry (queue.ts), stored once by its number; `already`: the hub had stored it before. */
export type QueueRef = { key: string; n: number; already?: boolean };

export type HubWriteOpts = {
  env: Env;
  inbox: boolean;
  hub?: Hub;
  queue?: QueueRef;
  sleep?: (ms: number) => void;
  log?: (line: string) => void;
};

/**
 * EDIT of PROJECT's texts, written as the difference of its rows. The rows are read (archived
 * ones too) and rendered, EDIT runs, then the guard: the edited texts must come back from rows
 * byte for byte, else a BacklogError names the first item or topic that differs and nothing is
 * written. Then one backlog.write at the read's rev; a stale rev reads and edits again, TRIES
 * times in all, then a StoreError as a refused push gives.
 *
 * On a project not yet live (a crash between the move's switch and its confirm) the rows may be
 * another machine's older import: a stale answer, or a refused edit (the rows lack an item only
 * the switch's frozen files hold), imports those files again and confirms them, once, then
 * reads and edits again. On a live project the refusal throws at once.
 *
 * With `inbox`, the entries EDIT took out of the store inbox's text are then removed from the
 * store's tip in one store write under MESSAGE. MESSAGE is not stored for the rows. No lock (the
 * rev orders writers), and no fetch but the inbox's.
 */
export function writeHub(
  config: Config,
  edit: Edit,
  message: Message,
  { env, inbox, hub, queue, sleep = sleepSync, log }: HubWriteOpts,
): void {
  const { repo } = filesOf(config);
  const project = storeNameOf(config);
  const form = formOf(config);
  const call = hubOf(config, env, hub);
  const store = storeFor(repo, { env });
  // The lines as they are now, not as a tick fetched them: one taken meanwhile isn't taken twice.
  if (inbox && !store.renew())
    (log ?? console.error)("backlog: the store can't be fetched, so its inbox is read as last fetched");
  const inboxText = inbox ? store.read(inboxFileOf(config), { fetch: false }) : null;
  const wait = waitOf(env);
  // The first write on a project not yet live confirms it, over the switch's snapshot only.
  const snapshot = snapshotOf(readSwitch(config, { fetch: false, env }).value);
  let repaired = false;
  const repair = () => {
    repaired = true;
    restoreMove(config, call, env);
  };
  let inboxAfter: string | null | undefined;
  for (let tries = 1; ;) {
    const read = hubRead(call, project, true, { queue: queue?.key });
    // A replay the hub applied before (its answer lost): not run again, so a change since
    // (the claim reassigned, the item archived) can't refuse what was filed.
    if (queue && Number.isSafeInteger(read.applied) && read.applied >= queue.n) {
      queue.already = true;
      break;
    }
    const before = rowsOf(read);
    let after: Rows;
    try {
      const next = editRows(form, before, edit, inbox ? { inbox: inboxText } : {});
      if (typeof message === "function") message();
      inboxAfter = next.inbox;
      after = next.rows();
    } catch (e) {
      const mayRepair = e instanceof BacklogError && snapshot && !repaired;
      if (!mayRepair || call("backlog.state", { project })?.live) throw e;
      repair();
      continue;
    }
    const diff = changes(before, after);
    if (!queue && isEmpty(diff)) break;
    const r = call("backlog.write", {
      project,
      rev: read.rev,
      ...diff,
      ...(queue ? { queue } : {}),
      ...(snapshot ? { snapshot } : {}),
    });
    if (r?.stale && !repaired) {
      repair();
      continue;
    }
    if (r?.ok) {
      if (r.already && queue) queue.already = true;
      break;
    }
    if (tries >= TRIES)
      throw new StoreError(
        `the hub refused ${TRIES} writes of ${project}'s backlog (it kept moving); nothing was written`,
      );
    log?.("the hub's backlog moved; building the edit on its new state");
    sleep(wait(tries++));
  }
  if (typeof inboxText === "string" && typeof inboxAfter === "string")
    dropTaken(config, env, inboxText, inboxAfter, message);
}

/** The wait after the n-th stale answer; RISA_INBOX_STORE_BACKOFF_MS gives the first (tests). */
function waitOf(env: Env): (tries: number) => number {
  const first = Number(env.RISA_INBOX_STORE_BACKOFF_MS);
  const base = env.RISA_INBOX_STORE_BACKOFF_MS && Number.isFinite(first) ? first : undefined;
  return (tries) => backoffMs(tries, base === undefined ? {} : { base });
}

/**
 * EDIT run on BEFORE's texts (INBOX's beside them). `rows`: the edited rows, refused when the
 * texts hold what rows don't carry.
 */
function editRows(
  form: Form,
  before: Rows,
  edit: Edit,
  inbox: { inbox?: string | null },
): { inbox: string | null | undefined; rows: () => Rows } {
  const texts = toTexts(form, before);
  const next: Edited = edit({ ...texts, ...inbox }) ?? {};
  return {
    inbox: next.inbox,
    rows: () => {
      const after = { backlog: next.backlog ?? texts.backlog, archive: next.archive ?? texts.archive };
      // An edit that never rendered the archive (a set, a note) leaves its rows as read.
      const rows = editedRows(form, before, after, after.archive === texts.archive);
      if ("first" in rows)
        throw new BacklogError(
          `the edit holds what the hub's rows don't carry (first at ${rows.first}); nothing was written`,
        );
      return rows;
    },
  };
}

/** Whether a difference holds nothing to write. */
const isEmpty = ({ put, drop, ...rest }: ReturnType<typeof changes>): boolean =>
  !put.length && !drop.length && !Object.keys(rest).length;

/**
 * Confirm a moved project live over its switch (read from the store's fetched tip), its
 * frozen files imported again when the hub answers stale: the first write after a crash
 * between the move's switch and its confirm, when another move's import came since.
 */
function restoreMove(config: Config, call: Hub, env: Env): void {
  const { repo, backlog, archive } = filesOf(config);
  const project = storeNameOf(config);
  const store = storeFor(repo, { env });
  // Fetched now, whatever a tick fetched before (RISA-5272): an old switch fits its own old files, whose rows
  // would then be written over a newer move's. So a store out of reach stops it too.
  if (!store.renew())
    throw new StoreError(
      `${project}'s move can't be confirmed: the store can't be fetched; nothing was written`,
    );
  const text = store.read(switchPath(config) as string, { fetch: false });
  try {
    confirmMove(formOf(config), call, project, snapshotOf(text === null ? null : parseSwitch(text)), () => ({
      backlog: store.read(backlog, { fetch: false }),
      archive: store.read(archive, { fetch: false }),
    }));
  } catch (e) {
    if (e instanceof MoveRefused)
      throw new Error(`${project}'s move can't be confirmed: ${e.message}`, { cause: e });
    throw e;
  }
}

/**
 * The store inbox's entries an edit took out (in BEFORE, not in AFTER), removed whole from the
 * store's tip by their key; one already gone is skipped, and none taken writes nothing.
 */
function dropTaken(config: Config, env: Env, before: string, after: string, message: Message): void {
  const form = formOf(config);
  const keysIn = (text: string) => newInboxEntries(form, text).map(lineKey);
  const kept = new Set(keysIn(after));
  const taken = new Set(keysIn(before).filter((k) => !kept.has(k)));
  if (!taken.size) return;
  storeFor(filesOf(config).repo, { env }).write(
    inboxFileOf(config),
    (tip) => {
      // Parsed again after each removal: removeEntry also collapses blank lines anywhere in the
      // text, so an entry's saved line can move even above the one removed.
      for (let text = tip; ;) {
        const e = text === null ? undefined : newInboxEntries(form, text).find((x) => taken.has(lineKey(x)));
        const next = e ? removeEntry(text as string, e.line) : text;
        if (next === text) return text;
        text = next;
      }
    },
    typeof message === "function" ? message() : message,
  );
}
