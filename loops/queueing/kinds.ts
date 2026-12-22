// A kind of lease as its owner declares it (RISA-4798), in a data file the caller names: where its
// leases live and how many there are. The environment beats the declaration (PAGE.md's env
// contract), and an undeclared kind has one slot.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Env = Record<string, string | undefined>;

/** One kind's declaration. */
export type Kind = {
  /** the shared slots; 1 when it doesn't say */
  slots?: number;
  /** the shared and load-free slots together, and the variable that sets them */
  slotsMax?: number;
  slotsMaxEnv?: string;
  /** the slots after those, for short takes alone */
  shortSlots?: number;
  /** the variable that moves this kind's folder alone */
  dirEnv?: string;
  /** a folder its leases used to live in, beside the lease root, and the variable that moves it */
  oldDir?: string;
  oldDirEnv?: string;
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
  const own = (suffix: string) => env[`RISA_${name.toUpperCase().replaceAll("-", "_")}_${suffix}`];
  const shared = whole(own("SLOTS"), kind.slots ?? 1);
  const max = kind.slotsMax ? whole(env[kind.slotsMaxEnv ?? ""], kind.slotsMax) : 0;
  const noLoad = env.RISA_LEASE_ROOT && !env.RISA_LEASE_LOAD;
  return {
    shared,
    extra: noLoad ? 0 : Math.max(0, max - shared),
    short: whole(own("SHORT_SLOTS"), kind.shortSlots ?? 0),
  };
}
