// The landing journal's one door (landing-queue-3, RISA-1589): every reader and writer of a
// landing's "how far did I get" record goes through journalOf, never the hub ops or the
// .landing folder itself.
//
//   journalOf({ config, store, env, root, hub, call, retry }) → { hub, step, note, get, drop, list }
//     HUB true and the project's store serving claims from the hub (queueLive's test, without
//     its file seam): the hub ops journal.step, journal.drop and journal.list
//     (store/hub-ops.ts), the project the config's store name, the machine thisMachine (the one
//     the landing queue's entries carry). Otherwise (the default until every reader goes
//     through here) today's files: RISA_LANDING_DIR, else ROOT/.landing (ROOT the main
//     checkout's .loops), one <branch with / as ->.json each (land-journal.ts readRecord,
//     recordStep, listRecords).
//   step(branch, step, fields?)  records STEP and FIELDS; returns the record
//   note(branch, fields)         merges FIELDS, the step left as it is; returns the record
//   get(branch)                  the record, or null
//   drop(branch)                 removes the record
//   list()                       the records (the hub's: only this machine's)
//
// On the hub, a call that can't be served (HubDown or HubOld) throws JournalDown: it never
// falls back to the folder, and no reader may take it as "no landing". Writes (step, note,
// drop) ride out a brief outage first (hub-retry.ts withRetry); get and list try once, for
// the readers that ask on every tick.
//
//   landingPids(records) → the records' pids that can name a live landing (positive integers).
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config/config.ts";
import { targetOf } from "../fleet/fleet-digest.ts";
import { storeNameOf } from "../fleet/peers.ts";
import { defaultHub, liveBackend, thisMachine } from "../store/live-backend.ts";
import { type RetryOpts, withRetry } from "./hub-retry.ts";
import { type JournalRecord, listRecords, readRecord, recordStep } from "./land-journal.ts";
import { unserved } from "./land-queue-wait.ts";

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

/** Whether the project's store serves claims from the hub (queueLive's test, no file seam). */
export function servedFromHub({
  config,
  store,
  env = process.env,
}: { config?: Record<string, any>; store?: any; env?: NodeJS.ProcessEnv } = {}): boolean {
  const cfg = config ?? loadConfig({ env }).config;
  const target = targetOf(cfg, env);
  if (!target) return false;
  return liveBackend(store ?? target.store, "claims") === "hub";
}

/** The journal file of BRANCH in DIR, as land.sh names it. */
export const journalFile = (dir: string, branch: string) => join(dir, `${branch.replace(/\//g, "-")}.json`);

const needBranch = (branch: string) => {
  if (typeof branch !== "string" || !branch) throw new Error("landing journal: no branch");
  return branch;
};

/** The journal of the project CONFIG names, on this machine. */
export function journalOf({
  config,
  store,
  env = process.env,
  root,
  hub = false,
  call,
  retry,
}: {
  config?: Record<string, any>;
  store?: any;
  env?: NodeJS.ProcessEnv;
  /** the main checkout's .loops, the folder's parent when RISA_LANDING_DIR is unset */
  root?: string;
  /** use the hub when the store serves claims from it (until slice 7, no caller does) */
  hub?: boolean;
  /** the hub call (the tests'); default the machine's hub */
  call?: HubCall;
  retry?: RetryOpts;
} = {}): Journal {
  if (hub) {
    const cfg = config ?? loadConfig({ env }).config;
    if (servedFromHub({ config: cfg, store, env }))
      return hubJournal({ project: storeNameOf(cfg), machine: thisMachine(env), call, env, retry });
  }
  return folderJournal(env.RISA_LANDING_DIR || (root ? join(root, ".landing") : ""));
}

function hubJournal({
  project,
  machine,
  env = process.env,
  call = defaultHub(env),
  retry,
}: {
  project: string;
  machine: string;
  call?: HubCall;
  env?: NodeJS.ProcessEnv;
  retry?: RetryOpts;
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
  const sure = guard(withRetry(call, { what: `land: ${project}'s landing journal on the hub`, ...retry }));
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
    step: (branch, step, fields = {}) => recordStep(file(branch), step, fields as { [key: string]: string }),
    note: (branch, fields) => {
      const f = file(branch);
      const next = { ...(readRecord(f) ?? { started: new Date().toISOString() }), ...fields };
      mkdirSync(dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
      renameSync(tmp, f);
      return next;
    },
    get: (branch) => readRecord(file(branch)),
    drop: (branch) => rmSync(file(branch), { force: true }),
    list: () => listRecords(folder()),
  };
}

/** The pids of RECORDS that can name a live landing: positive integers only. */
export function landingPids(records: JournalRecord[]): Set<number> {
  return new Set(records.map((r) => Number(r.pid)).filter((n) => Number.isInteger(n) && n > 0));
}
