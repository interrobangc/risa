// The backlog's reads made in a caller's process, with no node child, on the config the caller
// hands in: the dispatcher tick's (RISA-4473), what `backlog prd list --json --items [--fetch]
// [--digest]` prints; a slice start's (RISA-4554), `prd list --json`'s rows with `list --prd
// <topic> --json --notes`'s; one topic's items (the tick's steps, RISA-5272); the topics on hold
// (status, RISA-5273); and a close-out's, with its sweep (RISA-4577). The steps are the command's own: the filing queue filed first on the hub,
// then the rows and the items. Their git calls (the store's one fetch among them) stay children,
// each with its own limit.
import { planningStore } from "../loops/config/config.ts";
import { listedItems } from "./command-items.ts";
import { withFound } from "./notices.ts";
import { opening } from "./opening.ts";
import { fileWaiting } from "./storage/drain.ts";
import { containment } from "./statuses.ts";
import { current } from "./storage/homes.ts";
import { hubErrorLine } from "./storage/hub-home.ts";
import { listItems, listRows, sweep } from "./topic-facts.ts";
import { preambleOf } from "./items.ts";
import { rowsOf } from "./topics.ts";
import type { Item } from "./items.ts";
import type { Notice } from "./notices.ts";
import type { BacklogRun, Handed, LoadedConfig, RunOpts } from "./run.ts";

/** What each read is handed: what the backlog can't know, and its caller's environment. */
export type ReadIn = Handed & BareIn;
/** What every read needs, as each files the queue first: the environment, and which items carry an order. */
export type BareIn = Pick<RunOpts, "env" | "orderItems">;

/**
 * FN on a run of CONFIG, the project's own (never that of the folder the caller started in,
 * RISA-4578), in its main checkout MAIN. A read's warnings are dropped, as a caller dropped a
 * successful child's stderr. DRIFT: a fetch checks the frozen files. Beside FN's answer,
 * `notices`: what the caller must send (notices.ts).
 */
function reading<T extends object>(
  config: LoadedConfig,
  main: string,
  { drift = false, ...handed }: BareIn & Partial<Handed> & { drift?: boolean },
  fn: (run: BacklogRun) => T,
): T & { notices: Notice[] } {
  const checkDrift = drift && planningStore(config.config) !== null;
  const open = opening(config, { ...handed, here: main, checkDrift, warn: () => {} });
  try {
    const run = open.run();
    return { ...fn(run), notices: run.notices };
  } catch (e) {
    const line = hubErrorLine(e, config.config);
    if (line) throw Object.assign(new Error(line, { cause: e }), { name: "HubDown", backlog: true });
    throw e;
  } finally {
    open.close();
  }
}

/**
 * MAIN's registry rows, open items and blocked count; with DIGEST the digest's fields and the
 * closed ids too; with FETCH the store fetched first. OPEN: the caller needs no archived item, so
 * none is read, but for a DIGEST, which takes the closed ids from them. A moved project whose hub is down, too
 * old or not configured throws HubDown, its message the command's line, `backlog` set.
 */
export function tickRead(
  config: LoadedConfig,
  main: string,
  {
    digest = false,
    fetch = false,
    open = false,
    ...handed
  }: { digest?: boolean; fetch?: boolean; open?: boolean } & ReadIn,
) {
  return reading(config, main, { ...handed, drift: true }, (run) => {
    fileWaiting(run, { landed: null });
    const { b, copy, rows } = listRows(run, { fetch, wanted: open && !digest ? "open" : "all" });
    return { rows, ...listItems(run, b, copy, { digest }) };
  });
}

/**
 * TOPIC's items that aren't archived, by the store's last fetched copy: their statuses from git, as
 * `list --prd <topic> --all --json` gives them. Only finished items are archived, so what is left of the
 * topic is all here. The errors are tickRead's.
 */
export function topicItems(config: LoadedConfig, main: string, topic: string, handed: BareIn) {
  return reading(config, main, handed, (run) => {
    fileWaiting(run, { landed: null });
    const copy = current(run, { fetch: false, wanted: { prd: topic } });
    const mine = copy.backlog().items.filter((i) => i.prd === topic);
    const status = containment(run, false);
    status.prime(mine);
    return { items: mine.map(({ notes: _notes, ...i }) => ({ ...i, status: status(i as Item) })) };
  });
}

/** FN's answer, or null when it fails. */
function orNull<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    // fallback: each read is best effort, as the command it replaces was for its caller
    return null;
  }
}

/**
 * MAIN's registry rows and TOPIC's items for a slice's start, each null when it couldn't be
 * read. The caller has fetched the store: every read takes that copy.
 */
export function sliceRead(config: LoadedConfig, main: string, topic: string, handed: ReadIn) {
  return reading(config, main, handed, (run) => {
    orNull(() => fileWaiting(run, { landed: null }));
    const copy = orNull(() => current(run, { fetch: false }));
    if (!copy) return { rows: null, items: null };
    return {
      rows: orNull(() => listRows(run, { copy, fetchPlans: false }).rows),
      items: orNull(() => listedItems(run, { prd: topic }, copy)),
    };
  });
}

/** Runs one after another in the folder HERE on one hub connection, the queue filed before each; `notices` takes what they found so far. */
function readings(config: LoadedConfig, here: string, handed: BareIn & Partial<Handed>) {
  const open = opening(config, { ...handed, here, checkDrift: planningStore(config.config) !== null });
  let notices: Notice[] = [];
  return {
    on: <T>(fn: (run: BacklogRun) => T): T => {
      const run = open.run();
      try {
        fileWaiting(run, { landed: null });
        return fn(run);
      } finally {
        notices = withFound(notices, run.notices);
      }
    },
    notices: () => notices.splice(0),
    close: open.close,
  };
}

/** The topics' rows, the store's plans listed from the copy last fetched (RISA-4593). */
const rowsIn = (run: BacklogRun) => listRows(run, { fetchPlans: false }).rows;

/** The topics on hold and not done, in their order, from the folder HERE with no item read, and the notices the caller must send. */
export function heldTopics(config: LoadedConfig, here: string, handed: BareIn) {
  const { on, notices, close } = readings(config, here, handed);
  try {
    const rows = on((run) =>
      rowsOf(run.form, preambleOf(current(run, { fetch: "if-missing", wanted: "none" }).text)),
    );
    const held = rows.filter((r) => r.flags.includes("hold") && !r.flags.includes("done"));
    return { held: held.map(({ topic, flags, held }) => ({ topic, flags, held })), notices: notices() };
  } finally {
    close();
  }
}

/**
 * The close-out's backlog (commands/rm-checks.ts), in the folder HERE: the topics' rows, `prd
 * sweep`'s write (the ids swept) and a topic's items with their statuses from git, each on a run of
 * its own. Each throws the command's own line where it would exit; `notices` takes what the caller
 * must send, and `drop` ends the hub connection they share.
 */
export function closeOut(config: LoadedConfig, here: string, handed: ReadIn) {
  const { on, notices, close } = readings(config, here, handed);
  const said = <T>(fn: (run: BacklogRun) => T): T => {
    try {
      return on(fn);
    } catch (e) {
      const line = hubErrorLine(e, config.config) ?? `backlog: ${e instanceof Error ? e.message : e}`;
      throw new Error(line, { cause: e });
    }
  };
  return {
    rows: () => said(rowsIn),
    sweep: (topic: string): string[] => said((run) => sweep(run, topic)),
    items: (topic: string) =>
      said((run) => listedItems(run, { all: true, prd: topic }).map(({ id, status }) => ({ id, status }))),
    notices,
    drop: close,
  };
}
