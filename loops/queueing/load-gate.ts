// The load gate: is the machine too busy to start more work? Busy is the 5-minute load above
// RISA_LOAD_BUSY (default twice the core count, or LIGHT_BUSY_PER_CORE times it with
// RISA_LOAD_LANE=light: short work and slice starts); RISA_LOAD_GATE=off is never busy, and a load
// that can't be read isn't busy either. What the caller calls small never waits (RISA-2714): the
// gate costs it more than it spares. Whether it is small, and the seconds it is expected to take,
// are the caller's to say (PAGE.md); the wait for the gate is load-gate.sh's.
//
// Who waits for it, and how long, is the callers' (sayGate is handed the words).
//
// RISA_LOAD_FILE stands in for the reading (tests; loops/shared/load.ts).
import { availableParallelism } from "node:os";
import { mainCheckout } from "../shared/checkout.ts";
import { leaseRoot } from "../shared/lease-root.ts";
import { positive, readLoad } from "../shared/load.ts";

export type Gate = {
  busy: boolean;
  off: boolean;
  load: number | null;
  threshold: number;
  /** the threshold with RISA_LOAD_LANE=light, by the cores alone */
  light: number;
  cores: number;
  /** the load over which nothing starts and no turn skips the wait, whatever RISA_LOAD_BUSY says */
  ceiling: number;
  setting: boolean;
  small: boolean;
  expected: number | null;
};

/** What a caller says of its work: whether it is small, and the seconds it should take (null: unknown). */
export type Work = { small?: boolean; expected?: number | null };

type Env = Record<string, string | undefined>;

/**
 * The load per core quick and slice checks and slice starts wait above (RISA-3331): once a
 * flat 30, whatever the cores, so a 10-core machine started a check at 29.7 that ended at
 * 51.6, and ~0.5 s tests crossed their 5 s limit. Twice the cores (20 on 10) starts it
 * where the rise a check adds (about 22 there) ends near 42, short tests still under it.
 */
export const LIGHT_BUSY_PER_CORE = 2;

/**
 * The load per core over which nothing starts, whatever is idle: a machine that far over slows all that runs on
 * it (mmm stood at 527 on 10 cores once nine slices had started, each on a load it only named; RISA-6117).
 */
const CEILING_PER_CORE = 6;

/** load: the 5-minute load (null when unreadable); env: the settings; small, expected: the caller's Work. */
export function loadGate({
  load,
  cores,
  env = {},
  small = false,
  expected = null,
}: { load: number | null; cores: number; env?: Env } & Work): Gate {
  const off = env.RISA_LOAD_GATE === "off";
  const set = positive(env.RISA_LOAD_BUSY);
  const threshold = set ?? (env.RISA_LOAD_LANE === "light" ? LIGHT_BUSY_PER_CORE * cores : 2 * cores);
  const readable = typeof load === "number" && Number.isFinite(load);
  return {
    busy: !off && readable && (load as number) > threshold && !small,
    off,
    load: readable ? load : null,
    threshold,
    light: LIGHT_BUSY_PER_CORE * cores,
    cores,
    ceiling: CEILING_PER_CORE * cores,
    setting: set !== null,
    small,
    expected,
  };
}

/** The gate on this machine for WORK: the load from RISA_LOAD_FILE, else the OS. */
export function readLoadGate(env: Env = process.env, work: Work = {}): Gate {
  return loadGate({ load: readLoad(env), cores: availableParallelism(), env, ...work });
}

const fmt = (n: number | null): string => (n === null ? "-" : String(Math.round(n * 100) / 100));

export function stateOf(g: Gate): string {
  return g.off ? "off" : g.load === null ? "unread" : g.busy ? "busy" : "ok";
}

/** The folder of the leases a script's command takes (shared/lease-root.ts): RISA_MAIN is the main checkout of its repo (lib.sh's find_repo). */
const leasesOf = (env: Env): string =>
  leaseRoot(env.RISA_MAIN || mainCheckout(process.cwd()) || process.cwd(), env);

/**
 * G in one line for scripts (load-gate.sh's load_gate): "<busy|ok|off|unread> <load or -> <threshold> <cores> <ceiling>
 * <the leases' folder>", the folder last, as it may have spaces.
 */
export const gateLine = (g: Gate, env: Env = process.env): string =>
  `${stateOf(g)} ${fmt(g.load)} ${fmt(g.threshold)} ${g.cores} ${fmt(g.ceiling)} ${leasesOf(env)}`;

/** G in one line for people; WAITS: what waits while it is busy, and for how long, in the caller's words. */
export function sayGate(g: Gate, waits = ""): string {
  const against = g.setting
    ? `${fmt(g.threshold)} (RISA_LOAD_BUSY)`
    : `${fmt(g.threshold)} (twice ${g.cores} cores)`;
  if (g.off) return "load gate: off (RISA_LOAD_GATE=off)";
  if (g.load === null) return `load gate: can't read the load; not busy (threshold ${against})`;
  if (g.small && g.load > g.threshold)
    return `load gate: 5-minute load ${fmt(g.load)} over ${against}, but this is small${g.expected === null ? "" : ` (about ${fmt(g.expected)}s)`}: no wait`;
  if (g.load > g.ceiling)
    return `load gate: 5-minute load ${fmt(g.load)} over ${fmt(g.ceiling)}, the most anything starts on: every start waits`;
  return g.busy
    ? `load gate: 5-minute load ${fmt(g.load)} over ${against}: BUSY${waits && `, ${waits}`}`
    : `load gate: 5-minute load ${fmt(g.load)} against ${against}: not busy`;
}
