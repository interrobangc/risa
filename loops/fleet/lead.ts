// The lead (fleet-reconciler, RISA-1333): the one machine per project that does what must happen
// once per project (the release chores) and keeps its standing sessions alive. It is a lease on
// the hub (lead-hub.ts, lead-rules.ts), under the project's name as `--project` names it (its
// store file's stem), and under `inbox` for the one inbox session. The lease stays with its
// machine while that machine renews it; once it has lapsed (LAPSE_MS) another machine's tick
// takes it. A machine whose work switch is off never leads. No machine is named in any file.
//
// A project whose claims aren't on the hub has no lease: leadTick answers null and all of it
// runs on its machine, as for a project with no inbox store.
//
//   node lead.ts                       the leases, one a line: name, machine, since
//   node lead.ts take [<project|inbox>] moves that lease (default: this project's) to this machine
//
// Whether a lease is in use is the store's marker, read strictly: one that can't be read is an
// unknown lead (leadTick `unknown`, leadsNow a StoreError), never "no lease in use", which would
// make every machine that can't read it the lead (RISA-5486).
//
// The homes file (`homes.json` in the inbox store) is what releases before this one read for
// the same answer. Nothing here reads it as the truth; mirrorHomes keeps it in step after a take
// while it exists, so a project still pinned to an older release follows the lead, and removes
// it once every name in it has a lease.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REMOVE, StoreError } from "../store/private-store-read.ts";
import type { ReadOpts } from "../store/private-store-read.ts";
import { findStoreRepo, storeFor, storeProjectList } from "../store/private-store-write.ts";
import {
  MARKER_FILE,
  cacheDir,
  defaultHub,
  defaultLog,
  liveBackend,
  parseMarker,
  viaHub,
} from "../store/live-backend.ts";
import { inboxStore, loadConfig, toolCmd } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { MachineConfigError } from "../config/machine.ts";
import { INBOX_LEAD } from "./lead-rules.ts";
import type { Lead } from "./lead-rules.ts";

/** The older releases' file of home machines, in the inbox store. */
const HOMES_FILE = "homes.json";

type Env = Record<string, string | undefined>;
type Store = {
  read: (file: string, opts?: ReadOpts) => string | null;
  /** Whether the store was ever fetched here, an empty one too; false: there is no copy to read. */
  fetched?: () => boolean;
  writeFiles: ReturnType<typeof storeFor>["writeFiles"];
};
type Hub = (op: string, args?: any) => any;
type HubOpts = { hub?: Hub; env?: Env; log?: (line: string) => void; dir?: string; now?: number };

/** A lease as the hub lists it: `lapsed` judged by the hub's clock. */
export type LeadRow = Lead & { lapsed: boolean };

/**
 * One tick's answer: null (the project's claims aren't on the hub: no lease in use),
 * `holds: true` (this machine leads), `holds: false` (another does, or nobody: `machine` null),
 * or `unknown` (the hub can't say, or the store's marker can't be read: this machine holds nothing).
 * `mend` is there for the marker's: what the user can do, as that lasts until it is done.
 */
export type LeadAnswer =
  | null
  | { holds: true; since: string; took: boolean }
  | { holds: false; machine: string | null }
  | { unknown: string; mend?: string };

/** How long the one fetch of a store never read here may take. */
const FIRST_FETCH_MS = 10_000;

/** The store's marker can't be read; `mend`: what puts it right. */
class MarkerUnread extends StoreError {
  readonly mend: string;
  constructor(message: string, mend: string) {
    super(message);
    this.mend = mend;
  }
}

/** READ's answer; its StoreError is thrown on as a MarkerUnread, put right by MEND. */
function orMend<T>(read: () => T, mend: string): T {
  try {
    return read();
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    throw new MarkerUnread(e.message, mend);
  }
}

/**
 * Whether STORE's marker puts the claims on the hub, so a lease is in use. Throws a StoreError when that
 * can't be told: a clone git can't read, a marker that doesn't parse, or a store with no copy here yet (fetched
 * first) that can't be fetched.
 */
function leaseInUse(store: Store): boolean {
  if (typeof store?.read !== "function") return false;
  // Whether there is a copy is asked before the marker is read: one another process fetches in between is
  // then read by the fetching read, never missed.
  const copied = store.fetched?.() !== false;
  const text =
    orMend(
      () => store.read(MARKER_FILE, { fetch: false, strict: true }),
      "remove that clone's folder: the next read makes it again",
    ) ??
    (copied
      ? null
      : orMend(
          () => store.read(MARKER_FILE, { fetch: true, strict: true, fetchMs: FIRST_FETCH_MS }),
          "see that this machine can fetch the inbox store (its network, its git login)",
        ));
  try {
    return parseMarker(text).kinds.includes("claims");
  } catch (e) {
    throw new MarkerUnread(
      `${MARKER_FILE} can't be read: ${e instanceof Error ? e.message : e}`,
      `correct ${MARKER_FILE} in the inbox store and push it, or update Risa here if a newer release wrote it`,
    );
  }
}

/** Why STORE's marker can't be read here, and what mends it; null: it reads. Asks no hub. */
export function markerUnread(store: Store): { unknown: string; mend: string } | null {
  try {
    leaseInUse(store);
    return null;
  } catch (e) {
    if (!(e instanceof MarkerUnread)) throw e;
    return { unknown: e.message, mend: e.mend };
  }
}

/** A hub call through viaHub: its result, or the reason it has none. */
function call(op: string, args: unknown, { hub, env = process.env, log, dir, now }: HubOpts) {
  const run = hub ?? defaultHub(env as NodeJS.ProcessEnv);
  const r = viaHub(() => run(op, args), {
    log: log ?? defaultLog,
    dir: dir ?? cacheDir(env as NodeJS.ProcessEnv),
    now: now ?? Date.now(),
    kind: "leads",
  });
  if (r.down === true) return { why: "the hub can't be reached" };
  if (r.result?.ready !== true) return { why: "the hub has no leads table yet (it runs an older schema)" };
  return { result: r.result };
}

/**
 * The homes file kept in step after NAME's lease went to MACHINE: while the file exists, NAME's
 * entry names MACHINE; once every name in it is in LEASED (the names with a lease row), the file
 * is removed. No file: none is written. Returns "removed", "written" or null (nothing changed).
 */
export function mirrorHomes(
  store: Store,
  { name, machine, leased, since }: { name: string; machine: string; leased: string[]; since: string },
  { log = () => {} }: { log?: (line: string) => void } = {},
): "removed" | "written" | null {
  if (store.read(HOMES_FILE, { fetch: true }) === null) return null;
  let did: "removed" | "written" | null = null;
  let unread = false;
  store.writeFiles(
    [HOMES_FILE],
    (texts): Record<string, string | typeof REMOVE> => {
      did = null;
      unread = false;
      const text = texts[HOMES_FILE] ?? null;
      if (text === null) return {};
      let homes: Record<string, { machine?: string; since?: string }> | null = null;
      try {
        homes = JSON.parse(text);
      } catch {
        // fallback: a homes file no release can read is left as it is and said below; the user's to mend
      }
      if (typeof homes !== "object" || homes === null || Array.isArray(homes)) {
        unread = true;
        return {};
      }
      if (Object.keys(homes).every((n) => n === name || leased.includes(n))) {
        did = "removed";
        return { [HOMES_FILE]: REMOVE };
      }
      if (homes[name]?.machine === machine) return {};
      did = "written";
      const next = { ...homes, [name]: { machine, since } };
      const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
      return { [HOMES_FILE]: `${JSON.stringify(sorted, null, 2)}\n` };
    },
    () =>
      did === "removed" ? "lead: every name has a lease; the homes file goes" : `lead: ${name} on ${machine}`,
    { log },
  );
  if (unread)
    log(
      `lead: the homes file (${HOMES_FILE}) isn't an object of names: left as it is, so an older release doesn't read ${name}'s lead from it`,
    );
  return did;
}

/** The leases on the hub (PROJECT's alone when given), or the reason they can't be read. */
function leases(opts: HubOpts, project?: string): { rows: LeadRow[] } | { why: string } {
  const r = call("leads.list", project ? { project } : {}, opts);
  return "why" in r ? { why: r.why as string } : { rows: r.result.leads as LeadRow[] };
}

/** mirrorHomes after a take, its failure a line: the lease stands either way. */
function mirrorAfter(store: Store, name: string, machine: string, since: string, opts: HubOpts) {
  const log = opts.log ?? defaultLog;
  try {
    if (store.read(HOMES_FILE, { fetch: false }) === null) return;
    const all = leases(opts);
    if ("why" in all) return;
    const did = mirrorHomes(store, { name, machine, since, leased: all.rows.map((l) => l.project) }, { log });
    if (did === "removed") log("lead: every name in the homes file has a lease: the file is removed");
    else if (did === "written")
      log(`lead: wrote ${name} on ${machine} in the homes file, for older releases`);
  } catch (e) {
    log(`lead: the homes file isn't in step (${e instanceof Error ? e.message : e})`);
  }
}

/**
 * One tick's lease step for PROJECT (a project's name, or INBOX_LEAD) on MACHINE. With WORK on it
 * takes a missing or lapsed lease and renews its own; with WORK off it takes none and gives one
 * it holds, so a machine that does no chores never leads. EDIT says another step for one with WORK on:
 * `renew` keeps a lease it holds and takes none, `offer` gives one it has held HOLD_MS up for another machine.
 */
export function leadTick({
  project,
  machine,
  work,
  edit = "take",
  store,
  ...opts
}: {
  project: string;
  machine: string;
  work: boolean;
  edit?: "take" | "renew" | "offer";
  store: Store;
} & HubOpts): LeadAnswer {
  try {
    if (!leaseInUse(store)) return null;
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return { unknown: e.message, ...(e instanceof MarkerUnread ? { mend: e.mend } : {}) };
  }
  const r = call("leads.edit", { project, edit: work ? edit : "give", machine }, opts);
  if ("why" in r) return { unknown: r.why as string };
  const lead = r.result.lead as Lead | null;
  if (lead?.machine !== machine) return { holds: false, machine: lead?.machine ?? null };
  const took = r.result.changed === true && lead.since === lead.renewedAt;
  if (took) mirrorAfter(store, project, machine, lead.since, opts);
  return { holds: true, since: lead.since, took };
}

/**
 * Every lease now, by name; null when the claims aren't on the hub (no lease in use). Throws a
 * StoreError when the hub can't say, or the store's marker can't be read.
 */
export function leadsNow({ store, ...opts }: { store: Store } & HubOpts): Record<string, LeadRow> | null {
  if (!leaseInUse(store)) return null;
  const all = leases(opts);
  if ("why" in all) throw new StoreError(`the leads can't be read: ${all.why}`);
  return Object.fromEntries(all.rows.map((l) => [l.project, l]));
}

/**
 * The machine that leads PROJECT, or null: no lease, no hub claims, or a hub that can't say
 * (a reader never stops on it).
 */
export function leadOf(project: string, { store, ...opts }: { store: Store } & HubOpts): string | null {
  if (liveBackend(store, "claims") !== "hub") return null;
  const one = leases(opts, project);
  return "why" in one ? null : (one.rows[0]?.machine ?? null);
}

/**
 * Moves PROJECT's lease to MACHINE, whoever held it (the user's command). Returns the lease and
 * whether it moved. Throws a StoreError when there is no lease in use or the hub can't say.
 */
export function take(
  project: string,
  { store, machine, ...opts }: { store: Store; machine: string } & HubOpts,
): { lead: Lead; moved: boolean } {
  if (!leaseInUse(store))
    throw new StoreError(
      "the claims aren't on the hub, so there is no lease: every step runs on this machine",
    );
  const r = call("leads.edit", { project, edit: "take", machine, force: true }, opts);
  if ("why" in r) throw new StoreError(`${project}'s lease can't be taken: ${r.why}`);
  const lead = r.result.lead as Lead;
  const moved = r.result.changed === true && lead.since === lead.renewedAt;
  if (moved) mirrorAfter(store, project, machine, lead.since, opts);
  return { lead, moved };
}

// ---- CLI ---------------------------------------------------------------------

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: a path that can't be resolved isn't this file run as a program
    return false;
  }
};

/** This checkout's project, as the store names it (null: none, or no config here). */
function projectHere() {
  try {
    const s = inboxStore(loadConfig().config);
    return s ? s.file.replace(/\.md$/, "") : null;
  } catch {
    // fallback: outside a project there is no default name; the command asks for one
    return null;
  }
}

function cli(argv: string[]) {
  const [verb, ...rest] = argv;
  const repo = findStoreRepo();
  const store = storeFor(repo);
  const me = machineName();
  if (verb === undefined) {
    const leads = leadsNow({ store });
    if (leads === null) {
      console.log("no lease in use: the claims aren't on the hub, so every step runs on this machine");
      return;
    }
    const names = Object.keys(leads).sort();
    if (!names.length)
      console.log("no lead yet: a machine with work on takes it on its dispatcher's next tick");
    for (const n of names) {
      const l = leads[n];
      const note = [l.machine === me ? "this machine" : "", l.lapsed ? "lapsed" : ""]
        .filter(Boolean)
        .join(", ");
      console.log([n, l.machine, l.since, note ? `(${note})` : ""].join("\t").trimEnd());
    }
    return;
  }
  if (verb === "take" && rest.length <= 1) {
    const name = rest[0] ?? projectHere();
    const known = [INBOX_LEAD, ...storeProjectList(repo).map((p) => p.project)];
    if (!name || !known.includes(name))
      throw new StoreError(
        `${name ?? "no project here"}: not a project in the inbox store (${known.join(", ")})`,
      );
    const { lead, moved } = take(name, { store, machine: me });
    console.log(moved ? `${name}'s lead is now ${me}` : `${name}'s lead is ${lead.machine} already`);
    return;
  }
  throw new StoreError(`usage: ${toolCmd.prd} lead [take [<project|inbox>]]`);
}

if (isMain()) {
  try {
    cli(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof StoreError || e instanceof MachineConfigError)) throw e;
    console.error(`lead: ${e.message.replace(/\n/g, "; ")}`);
    process.exit(1);
  }
}
