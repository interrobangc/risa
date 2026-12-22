// Which slots a take of a lease may have now (RISA-4798). Pure: it reads the leases, the load and the
// numbers of the kind's declaration, and never the kind's name.
//
// - Shared slots go by the queue (lease-queue.ts).
// - A load run (one that may be long and heavy) leaves one shared slot to the others (RISA-2611):
//   two of them once held both for half an hour. Over that limit it waits, holding nobody else off.
// - Load-free slots, after the shared ones, open while the load leaves half the cores free
//   (RISA-1614). With the load within the light load gate's limit, one also opens to a take that is
//   no load run for each load run that holds a shared slot: it stands in for it (RISA-3923).
// - The short slots, last, are for small takes alone, by their own queue (RISA-1561).
// - A quiet run's mark holds the others off while the load is within its near bound or its command
//   runs (RISA-4065, RISA-4073), so it gets the slots that end meanwhile, and the machine quietens.
//   A landing's take passes it, as does one its own command makes.
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { positive } from "../shared/load.ts";
import { loadRunsFull, waitersAhead } from "./lease-queue.ts";
import type { Env } from "./lease-files.ts";
import type { Lease } from "./leases.ts";
import { LIGHT_BUSY_PER_CORE } from "./load-gate.ts";

export type Slots = { shared: number; extra: number; short: number };

/** The machine a take looks at: the 1-minute load in hundredths (null: unread), its cores, and the light load gate's limit in hundredths. */
export type Machine = { load: number | null; cores: number; light: number };

/** A load as text (18.37) in hundredths, null when it isn't one. */
export const loadOf = (text: string | undefined): number | null =>
  /^\d+([.,]\d*)?$/.test(text ?? "") ? Math.trunc(Number(text!.replace(",", ".")) * 100 + 1e-6) : null;

/** Hundredths as a load: 4.00. */
export const loadText = (x100: number): string => (x100 / 100).toFixed(2);

/** The 1-minute load: RISA_LEASE_LOAD, RISA_LEASE_LOAD_FILE's first word (tests), else the OS's. */
function readLoad1(env: Env): number | null {
  if (env.RISA_LEASE_LOAD) return loadOf(env.RISA_LEASE_LOAD);
  if (env.RISA_LEASE_LOAD_FILE) {
    if (!existsSync(env.RISA_LEASE_LOAD_FILE)) return null;
    return loadOf(readFileSync(env.RISA_LEASE_LOAD_FILE, "utf8").trim().split(/\s+/)[0]);
  }
  return Math.round(loadavg()[0]! * 100);
}

export function readMachine(env: Env): Machine {
  const set = Number(env.RISA_LEASE_CORES);
  const cores = Number.isInteger(set) && set > 0 ? set : availableParallelism();
  const light = Math.trunc((positive(env.RISA_LOAD_BUSY) ?? LIGHT_BUSY_PER_CORE * cores) * 100);
  return { load: readLoad1(env), cores, light };
}

/** The cores the 1-minute load leaves free, at least 1. */
export const freeCores = ({ load, cores }: Machine): number =>
  Math.max(1, cores - Math.ceil((load ?? 0) / 100));

/** What a take says of itself. */
export type Taker = {
  /** its place in the queue: its own waiting record */
  me: Lease;
  /** it is small, as are the waiters expected to take less than SMALLUNDER seconds */
  small: boolean;
  smallUnder: number;
  /** its own mark, when it is a quiet run */
  quiet: Lease | null;
  /** the quiet run its caller runs under */
  within: number | null;
  passSecs: number;
  expectSecs: number;
};

/** The quiet run of LEASES that TAKER waits behind: of two quiet runs, the later waits for the earlier (RISA-4067). */
export function quietAhead(leases: Lease[], { me, quiet, within }: Taker, load: number | null): Lease | null {
  if (me.priority) return null;
  const holdsOff = (q: Lease): boolean => {
    if (q.role !== "quiet" || !q.alive || q.path === quiet?.path || q.pid === within) return false;
    // An unreadable mark, load or bound stays ahead.
    if (quiet) {
      if (q.started === null || q.pid === null) return true;
      return q.started - quiet.started! < 0 || (q.started === quiet.started && q.pid < quiet.pid!);
    }
    return q.near === null || load === null || load <= q.near || existsSync(join(q.path, "running"));
  };
  return leases.find(holdsOff) ?? null;
}

/** The holders of LEASES in the kind's own folder, numbered FROM to TO. */
const within = (leases: Lease[], from: number, to: number) =>
  leases.filter((l) => l.role === "holder" && !l.old && l.slot! >= from && l.slot! <= to);

/** The free slots of LEASES numbered FROM to TO. */
export function freeSlots(leases: Lease[], from: number, to: number): number[] {
  const held = new Set(within(leases, from, to).map((l) => l.slot));
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).filter((n) => !held.has(n));
}

/**
 * How many load-free slots TAKER may have now standing in for a load run: the live load runs on
 * shared slots, less the load-free slots others hold, at most those free. None for a load run, or
 * with the load over the light limit.
 */
export function standInsOpen(leases: Lease[], slots: Slots, me: Lease, { load, light }: Machine): number {
  const last = slots.shared + slots.extra;
  if (me.loadRun || !slots.extra || load === null || load > light) return 0;
  const runs = within(leases, 1, slots.shared).filter((l) => l.loadRun && l.alive).length;
  const standing = within(leases, slots.shared + 1, last).filter((l) => !l.loadRun).length;
  return Math.max(0, Math.min(runs - standing, freeSlots(leases, slots.shared + 1, last).length));
}

/** What is open to a take now. */
export type Open = {
  /** the waiter that goes first: the front one, else the quiet run; the take has no shared or load-free slot while there is one */
  first: Lease | null;
  quiet: Lease | null;
  /** live holders in the kind's old folder: they count against the shared slots, and nothing else opens beside them */
  old: number;
  /** a load run over the load runs' limit */
  over: boolean;
  /** why load-free slots are open, null when they aren't */
  extra: "cores" | "stand-in" | null;
  /** the short slots are for it too, and who goes first there */
  short: boolean;
  shortFirst: Lease | null;
};

/** What of SLOTS is open to TAKER among LEASES (its own waiting mark left out) on MACHINE at NOW. */
export function openTo(
  leases: Lease[],
  slots: Slots,
  taker: Taker,
  machine: Machine,
  now = Date.now(),
): Open {
  const { me, small, smallUnder, passSecs, expectSecs } = taker;
  const loadFull = loadRunsFull(leases, slots.shared);
  const rule = { passSecs, expectSecs, now, first: me.priority || !!taker.quiet };
  const quiet = quietAhead(leases, taker, machine.load);
  const old = leases.filter((l) => l.role === "holder" && l.old && l.alive).length;
  const smaller = leases.filter((l) => l.role === "waiter" && l.expect !== null && l.expect < smallUnder);
  const half = freeCores(machine) * 2 >= machine.cores;
  const stands = standInsOpen(leases, slots, me, machine) > 0;
  return {
    first: waitersAhead(leases, me, { ...rule, loadFull })[0] ?? quiet,
    quiet,
    old,
    over: me.loadRun && loadFull,
    extra: !slots.extra || old ? null : half ? "cores" : stands ? "stand-in" : null,
    short: small && slots.short > 0 && !old,
    // The load runs' limit is on the shared slots alone.
    shortFirst: waitersAhead(smaller, me, { ...rule, loadFull: false })[0] ?? quiet,
  };
}
