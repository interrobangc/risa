// The lead (fleet-reconciler, RISA-1333): the one machine per project that does what must happen
// once per project (the release chores) and keeps its standing sessions alive. It is a lease on
// the hub (lead-hub.ts, lead-rules.ts), under the project's name as `--project` names it (its
// store file's stem), and under `inbox` for the one inbox session. The lease stays with its
// machine while that machine renews it; once it has lapsed (LAPSE_MS) another machine's tick
// takes it. A machine whose work switch is off never leads. No machine is named in any file.
//
// Every project with an inbox store has a lease; one with none has no lead, and all of it runs on its
// machine. A machine with no hub set can't tell who leads: its answer is unknown, with what mends it.
//
//   node lead.ts                       the leases, one a line: name, machine, since
//   node lead.ts take inbox            moves the inbox's lease to this machine
//
// A project's row is its `dispatcher` seat's (seat-hub.ts, lead-handover), written by the seat's own take and beat for
// older releases and for who asks which machine does the chores: it isn't taken by hand, its seat is freed instead.
//
// The homes file (`homes.json` in the inbox store) is what releases before this one read for
// the same answer. Nothing here reads it as the truth; mirrorHomes keeps it in step after a take
// while it exists, so a project still pinned to an older release follows the lead, and removes
// it once every name in it has a lease.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REMOVE, StoreError } from "../store/private-store-read.ts";
import type { ReadOpts } from "../store/private-store-read.ts";
import { findStoreRepo, storeFor } from "../store/private-store-write.ts";
import { cacheDir, defaultHub, defaultLog, hubConfigured, viaHub } from "../store/live-backend.ts";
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
  writeFiles: ReturnType<typeof storeFor>["writeFiles"];
};
type Hub = (op: string, args?: any) => any;
type HubOpts = { hub?: Hub; env?: Env; log?: (line: string) => void; dir?: string; now?: number };

/** A lease as the hub lists it: `lapsed` judged by the hub's clock. */
export type LeadRow = Lead & { lapsed: boolean };

/**
 * One tick's answer: `holds: true` (this machine leads), `holds: false` (another does, or nobody:
 * `machine` null; `why`, that this one can't), or `unknown` (the hub can't say: this machine holds nothing). `mend` is there when
 * no hub is set here: what the user can do, as that lasts until it is done.
 */
export type LeadAnswer =
  | { holds: true; since: string; took: boolean }
  | { holds: false; machine: string | null; why?: string }
  | { unknown: string; mend?: string };

/** What puts right a machine with no hub set. */
export const NO_HUB_MEND = `set hub.url in its machine config (~/.risa/machine.json) to the fleet's hub`;

/** Why ANSWER, the hub's to one of the leads' operations, says nothing of them; null: it does. */
export const leadsUnready = (answer: { ready?: unknown } | null | undefined): string | null =>
  answer?.ready === true ? null : "the hub has no leads table yet (it runs an older schema)";

/** A hub call through viaHub: its result, or the reason it has none, with what mends one that lasts. */
function call(
  op: string,
  args: unknown,
  { hub, env = process.env, log, dir, now }: HubOpts,
): { result: any } | { why: string; mend?: string } {
  if (!hub && !hubConfigured(env as NodeJS.ProcessEnv))
    return { why: "no hub is set on this machine", mend: NO_HUB_MEND };
  const run = hub ?? defaultHub(env as NodeJS.ProcessEnv);
  const r = viaHub(() => run(op, args), {
    log: log ?? defaultLog,
    dir: dir ?? cacheDir(env as NodeJS.ProcessEnv),
    now: now ?? Date.now(),
    kind: "leads",
  });
  if (r.down === true) return { why: "the hub can't be reached" };
  const why = leadsUnready(r.result);
  if (why !== null) return { why };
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
  return "why" in r ? { why: r.mend ? `${r.why}: ${r.mend}` : r.why } : { rows: r.result.leads as LeadRow[] };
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
 * it holds, so a machine that does no chores never leads.
 */
export function leadTick({
  project,
  machine,
  work,
  store,
  ...opts
}: { project: string; machine: string; work: boolean; store: Store } & HubOpts): LeadAnswer {
  const r = call("leads.edit", { project, edit: work ? "take" : "give", machine }, opts);
  if ("why" in r) return { unknown: r.why, ...(r.mend ? { mend: r.mend } : {}) };
  const lead = r.result.lead as Lead | null;
  if (lead?.machine !== machine) return { holds: false, machine: lead?.machine ?? null };
  const took = r.result.changed === true && lead.since === lead.renewedAt;
  if (took) mirrorAfter(store, project, machine, lead.since, opts);
  return { holds: true, since: lead.since, took };
}

/**
 * Every lease now, by name. Throws a StoreError when the hub can't say.
 */
export function leadsNow(opts: { store?: unknown } & HubOpts): Record<string, LeadRow> {
  const all = leases(opts);
  if ("why" in all) throw new StoreError(`the leads can't be read: ${all.why}`);
  return Object.fromEntries(all.rows.map((l) => [l.project, l]));
}

/**
 * The machine that leads PROJECT, or null: no lease, or a hub that can't say (a reader never
 * stops on it).
 */
export function leadOf(project: string, opts: { store?: unknown } & HubOpts): string | null {
  const one = leases(opts, project);
  return "why" in one ? null : (one.rows[0]?.machine ?? null);
}

/**
 * Moves PROJECT's lease to MACHINE, whoever held it (the user's command). Returns the lease and
 * whether it moved. Throws a StoreError when the hub can't say.
 */
export function take(
  project: string,
  { store, machine, ...opts }: { store: Store; machine: string } & HubOpts,
): { lead: Lead; moved: boolean } {
  const r = call("leads.edit", { project, edit: "take", machine, force: true }, opts);
  if ("why" in r)
    throw new StoreError(`${project}'s lease can't be taken: ${r.why}${r.mend ? `: ${r.mend}` : ""}`);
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
  if (verb === "take" && rest.length <= 1 && rest[0] !== INBOX_LEAD) {
    const name = rest[0] ?? projectHere();
    const of = name ? ` --project ${name}` : "";
    throw new StoreError(
      `${name ?? "a project"}'s lead isn't taken by hand: each role has a seat of its own (${toolCmd.prd} seats). Free the one to move with \`${toolCmd.prd} seats retire <role>${of}\`, and any able machine takes it`,
    );
  }
  const repo = findStoreRepo();
  const store = storeFor(repo);
  const me = machineName();
  if (verb === undefined) {
    const leads = leadsNow({ store });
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
  if (verb === "take" && rest.length === 1) {
    const { lead, moved } = take(INBOX_LEAD, { store, machine: me });
    console.log(
      moved ? `${INBOX_LEAD}'s lead is now ${me}` : `${INBOX_LEAD}'s lead is ${lead.machine} already`,
    );
    return;
  }
  throw new StoreError(`usage: ${toolCmd.prd} lead [take inbox]`);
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
