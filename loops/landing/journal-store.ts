// The landing journal's one door (landing-queue-3, RISA-1589): every reader and writer of a
// landing's "how far did I get" record goes through journalOf, never the hub ops or the
// .landing folder itself.
//
//   journalOf({ config, store, env, root, hub, call, retry, wait }) → { hub, step, note, get, drop, list }
//     The project's store serving claims from the hub (queueLive's test, without its file
//     seam: store/served.ts servedFromHub; CONFIG default the one RISA_CONFIG names): the
//     hub ops journal.step, journal.drop and journal.list (store/hub-ops.ts), the project the
//     config's store name, the machine thisMachine (the one the landing queue's entries
//     carry). Otherwise today's files: RISA_LANDING_DIR, else ROOT/.landing (ROOT the main
//     checkout's .loops), one <branch with / as ->.json each (journal-files.ts loadRecord,
//     recordStep, noteRecord, listRecords). HUB false (the tests') takes the folder whatever
//     the store. No marker in the store (a project not on the hub) is the folder; a config,
//     store or marker that can't be read, or marker text that can't be parsed, throws
//     JournalDown: no guess at which (servedFromHub strict).
//   step(branch, step, fields?)  records STEP and FIELDS; returns the record
//   note(branch, fields)         merges FIELDS, the step left as it is; returns the record
//   get(branch)                  the record, or null; one there that can't be read throws
//   drop(branch)                 removes the record
//   list()                       the records (the hub's: only this machine's)
//
// On the hub, a call that can't be served (HubDown or HubOld) throws JournalDown: it never
// falls back to the folder, and no reader may take it as "no landing". Writes (step, note,
// drop) ride out a brief outage first (hub-retry.ts withRetry; with WAIT, a landing's
// before its merge, as long as land-line.ts waitOut does); get and list try once, for
// the readers that ask on every tick.
//
//   landingPids(records) → the records' pids that can name a live landing (positive integers).
//   foreignLanding(env, main) → the project folder owning ENV's RISA_LANDING_DIR when that is
//     another project's `<owner>/.loops/.<name>` than MAIN, else null (RISA-4216).
//   landingDirOf(main, env) → ENV's RISA_LANDING_DIR, else MAIN/.loops/.landing; another
//     project's throws, naming both: its journals are never read as MAIN's.
import { realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadConfig } from "../config/config.ts";
import { storeNameOf } from "../fleet/peers.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import { servedFromHub } from "../store/served.ts";
import { type RetryOpts, withRetry } from "./hub-retry.ts";
import { type JournalRecord, listRecords, loadRecord, noteRecord, recordStep } from "./journal-files.ts";
import { waitOut } from "./land-line.ts";

/** The journal is on the hub, and the hub can't serve it (down, or below its migration). */
export class JournalDown extends Error {
  constructor(message: string, opts?: ErrorOptions) {
    super(message, opts);
    this.name = "JournalDown";
  }
}

export type Fields = { [key: string]: unknown };

export type Journal = {
  /** whether the records are on the hub */
  hub: boolean;
  step(branch: string, step: string, fields?: Fields): JournalRecord;
  note(branch: string, fields: Fields): JournalRecord;
  get(branch: string): JournalRecord | null;
  drop(branch: string): void;
  list(): JournalRecord[];
};

type HubCall = (op: string, args?: any) => any;

/** The journal file of BRANCH in DIR, as land.sh names it. */
export const journalFile = (dir: string, branch: string) => join(dir, `${branch.replace(/\//g, "-")}.json`);

const needBranch = (branch: string) => {
  if (typeof branch !== "string" || !branch) throw new Error("landing journal: no branch");
  return branch;
};

const realish = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p); // not there (yet): its path as written
  }
};

/**
 * The project folder owning ENV's RISA_LANDING_DIR when that is `<owner>/.loops/.<name>` and
 * OWNER isn't MAIN (another project's landing folder), else null: unset, MAIN's own, or a
 * folder naming no project (a test's or a job's temp pin). No MAIN: null (RISA-4216).
 */
export function foreignLanding(env: NodeJS.ProcessEnv, main: string | undefined): string | null {
  const value = env.RISA_LANDING_DIR;
  if (!value || !main) return null;
  const m = /^(.+)\/\.loops\/\.[^/]+\/?$/.exec(value);
  if (!m) return null;
  return realish(m[1]) === realish(main) ? null : m[1];
}

/** The landing folder MAIN's readers use: ENV's RISA_LANDING_DIR, else MAIN/.loops/.landing; another project's throws. */
export function landingDirOf(main: string, env: NodeJS.ProcessEnv = process.env): string {
  refuseForeign(env, main);
  return env.RISA_LANDING_DIR || join(main, ".loops", ".landing");
}

function refuseForeign(env: NodeJS.ProcessEnv, main: string | undefined) {
  const owner = foreignLanding(env, main);
  if (owner)
    throw new Error(
      `landing journal: RISA_LANDING_DIR ${env.RISA_LANDING_DIR} is ${owner}'s landing folder, not ${main}'s (RISA_MAIN): refusing to read another project's journals; unset it (env -u RISA_LANDING_DIR)`,
    );
}

/** The journal of the project CONFIG names, on this machine. */
export function journalOf({
  config,
  store,
  env = process.env,
  root,
  hub = true,
  call,
  retry,
  wait = false,
}: {
  config?: Record<string, any>;
  store?: any;
  env?: NodeJS.ProcessEnv;
  /** the main checkout's .loops, the folder's parent when RISA_LANDING_DIR is unset */
  root?: string;
  /** false: the folder whatever the store (the tests'); default the hub when the store serves claims from it */
  hub?: boolean;
  /** the hub call (the tests'); default the machine's hub */
  call?: HubCall;
  retry?: RetryOpts;
  /** whether the writes wait out a long outage (waitOut) */
  wait?: boolean;
} = {}): Journal {
  if (hub) {
    let cfg: Record<string, any>;
    let onHub: boolean;
    try {
      cfg = config ?? loadConfig({ env }).config;
      onHub = servedFromHub({ config: cfg, store, env, strict: true });
    } catch (e) {
      // Which journal is the project's can't be told: never the folder's "no landing".
      throw new JournalDown(
        `the landing journal's place can't be told: the config, its store or its store marker can't be read (${
          e instanceof Error ? e.message : String(e)
        })`,
        { cause: e },
      );
    }
    if (onHub)
      return hubJournal({ project: storeNameOf(cfg), machine: thisMachine(env), call, env, retry, wait });
  }
  refuseForeign(env, root ? dirname(root) : env.RISA_MAIN);
  return folderJournal(env.RISA_LANDING_DIR || (root ? join(root, ".landing") : ""));
}

function hubJournal({
  project,
  machine,
  env = process.env,
  call = defaultHub(env),
  retry,
  wait,
}: {
  project: string;
  machine: string;
  call?: HubCall;
  env?: NodeJS.ProcessEnv;
  retry?: RetryOpts;
  wait?: boolean;
}): Journal {
  const down = (e: unknown) =>
    new JournalDown(
      `${project}'s landing journal is on the hub, and the hub can't be asked (${
        e instanceof Error ? e.message : String(e)
      })`,
      { cause: e },
    );
  const guard =
    (c: HubCall): HubCall =>
    (op, args) => {
      try {
        return c(op, { project, machine, ...args });
      } catch (e) {
        if (unserved(e)) throw down(e);
        throw e;
      }
    };
  const once = guard(call);
  const opts = { what: `land: ${project}'s landing journal on the hub`, ...retry };
  const sure = guard(wait ? waitOut(call, { ...opts, env }) : withRetry(call, opts));
  const list = (): JournalRecord[] => once("journal.list", {}) ?? [];
  return {
    hub: true,
    step: (branch, step, fields = {}) => sure("journal.step", { branch: needBranch(branch), step, fields }),
    note: (branch, fields) => sure("journal.step", { branch: needBranch(branch), fields }),
    get: (branch) => list().find((r) => r.branch === needBranch(branch)) ?? null,
    drop: (branch) => void sure("journal.drop", { branch: needBranch(branch) }),
    list,
  };
}

function folderJournal(dir: string): Journal {
  const folder = () => {
    if (!dir) throw new Error("landing journal: no folder (RISA_LANDING_DIR or the .loops root)");
    return dir;
  };
  const file = (branch: string) => journalFile(folder(), needBranch(branch));
  return {
    hub: false,
    step: (branch, step, fields = {}) => recordStep(file(branch), step, fields),
    note: (branch, fields) => noteRecord(file(branch), fields),
    get: (branch) => loadRecord(file(branch)),
    drop: (branch) => rmSync(file(branch), { force: true }),
    list: () => listRecords(folder()),
  };
}

/** The pids of RECORDS that can name a live landing: positive integers only. */
export function landingPids(records: JournalRecord[]): Set<number> {
  return new Set(records.map((r) => Number(r.pid)).filter((n) => Number.isInteger(n) && n > 0));
}
