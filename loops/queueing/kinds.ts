// A kind of lease as its owner declares it (RISA-4798), in a data file the caller names: where its
// leases live and how many there are. The environment beats the declaration (PAGE.md's env
// contract), and an undeclared kind has one slot.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Env = Record<string, string | undefined>;

/** A command of the owner's: a module beside its declaration, and its first arguments. */
export type OwnerCommand = [module: string, ...args: string[]];

/** One kind's declaration. */
export type Kind = {
  /** the shared slots; 1 when it doesn't say */
  slots?: number;
  /** the shared and load-free slots together, and the variable that sets them */
  slotsMax?: number;
  slotsMaxEnv?: string;
  /** the slots after those, for short takes alone */
  shortSlots?: number;
  /** how long a take waits before it gives up; 1200 when it doesn't say */
  waitSecs?: number;
  /** what a waiter that records no expected time counts as in the queue; 600 when it doesn't say */
  expectSecs?: number;
  /** the variable that moves this kind's folder alone */
  dirEnv?: string;
  /** a folder its leases used to live in, beside the lease root, and the variable that moves it */
  oldDir?: string;
  oldDirEnv?: string;
  /** prints where a run's results start, asked as a hold begins */
  mark?: OwnerCommand;
  /** prints what a worktree's runs recorded (`--worktree W`, `--since MARK` or `--last`); exit 0 recorded, 1 it failed, 3 nothing recorded */
  results?: OwnerCommand;
  /** prints the usual seconds of a hold with each LABEL it is given, a line each, empty when it knows none */
  usual?: OwnerCommand;
};
/** The declared kinds, in the order they are listed. */
export type Kinds = Record<string, Kind>;

export const isKindName = (name: string): boolean => /^[a-z][a-z0-9-]*$/.test(name);

/** The kinds declared in FILE. */
export const readKinds = (file: string): Kinds => JSON.parse(readFileSync(file, "utf8")) as Kinds;

/** NAME's folder under ROOT, and its old one (null: it has none, or the leases were moved). */
export function kindDirs(
  root: string,
  name: string,
  kind: Kind = {},
  env: Env = process.env,
): { dir: string; oldDir: string | null } {
  const moved = kind.dirEnv ? env[kind.dirEnv] : undefined;
  const oldMoved = kind.oldDirEnv ? env[kind.oldDirEnv] : undefined;
  const oldHere = kind.oldDir && !env.RISA_LEASE_ROOT && !moved ? join(dirname(root), kind.oldDir) : null;
  return { dir: moved || join(root, name), oldDir: oldMoved || oldHere };
}

/** The variable of NAME alone that ends in SUFFIX: RISA_<KIND>_<SUFFIX>. */
const ownVar = (name: string, suffix: string) => `RISA_${name.toUpperCase().replaceAll("-", "_")}_${suffix}`;

/** The time between two looks of one waiting for NAME. */
export function kindPollMs(name: string, env: Env = process.env): number {
  const secs = env[ownVar(name, "POLL")] || env.RISA_LEASE_POLL || "";
  return /^(\d+\.?\d*|\.\d+)$/.test(secs) ? Number(secs) * 1000 : 5000;
}

const whole = (value: string | undefined, otherwise: number): number =>
  value && /^\d+$/.test(value) ? Number(value) : otherwise;

/**
 * NAME's slots, numbered in this order: the shared ones, the load-free extras, those for short
 * takes. No extras under a moved root (RISA_LEASE_ROOT, the tests') unless its load is given too.
 */
export function kindSlots(
  name: string,
  kind: Kind = {},
  env: Env = process.env,
): { shared: number; extra: number; short: number } {
  const own = (suffix: string) => env[ownVar(name, suffix)];
  const shared = whole(own("SLOTS"), kind.slots ?? 1);
  const max = kind.slotsMax ? whole(env[kind.slotsMaxEnv ?? ""], kind.slotsMax) : 0;
  const noLoad = env.RISA_LEASE_ROOT && !env.RISA_LEASE_LOAD;
  return {
    shared,
    extra: noLoad ? 0 : Math.max(0, max - shared),
    short: whole(own("SHORT_SLOTS"), kind.shortSlots ?? 0),
  };
}

/** What a waiter for NAME that records no expected time counts as in the queue, in seconds. */
export const kindExpect = (name: string, kind: Kind = {}, env: Env = process.env): number =>
  whole(env[ownVar(name, "EXPECT")], kind.expectSecs ?? 600);

/** The variable that says how long a take of NAME waits. */
export const waitVar = (name: string): string => ownVar(name, "WAIT");
/** How long a take of NAME waits before it gives up, in seconds. */
export const kindWait = (name: string, kind: Kind = {}, env: Env = process.env): number =>
  whole(env[waitVar(name)], kind.waitSecs ?? 1200);
