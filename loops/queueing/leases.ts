// The one reader of leases (RISA-4798): who holds, joined or waits for each kind of lease, runs
// without one or holds others off for a quiet run, whether they are alive, and letting go of a
// lease. On disk (lease-files.ts), and the same in an older release: `<kind>/<N>/name` (key=value
// lines), `<N>/joined/<pid>/name`, `.waiting/<pid>/name`, `.unleased/<pid>/name`,
// `.quiet/<pid>/name`, and the mutex folders `.takeover` and `.group-<group>`.
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { minSecs } from "../shared/age.ts";
import { leaseRoot } from "../shared/lease-root.ts";
import { realish } from "../shared/paths.ts";
import { dropDead } from "./core.ts";
import { isKindName, kindDirs, readKinds } from "./kinds.ts";
import {
  beingTaken,
  dropMutex,
  fieldsOf,
  groupMutex,
  holderAlive,
  linesOf,
  livenessOf,
  nameFile,
  namesIn,
  numberOf,
  pause,
  readFields,
  slotsIn,
  takeMutex,
  testPause,
  unlessGone,
} from "./lease-files.ts";
import type { Env, Fields, Processes } from "./lease-files.ts";

/** One who holds a lease, joined another's, waits for one, runs without one, or is a quiet run holding others off. */
export type Lease = {
  role: "holder" | "joiner" | "waiter" | "unleased" | "quiet";
  kind: string;
  /** the slot held or joined; null for the others */
  slot: number | null;
  /** its own folder */
  path: string;
  /** held in the kind's old folder */
  old: boolean;
  /** false for a slot just taken, whose holder has written nothing yet */
  recorded: boolean;
  worktree: string;
  /** the project it is in, by its main checkout's name, when that isn't the one asked for; null: the one asked for, or it doesn't say */
  project: string | null;
  label: string;
  pid: number | null;
  /** epoch seconds, as expect is seconds */
  started: number | null;
  expect: number | null;
  group: string | null;
  /** the mark its kind's owner gave as the hold began, from which its results count */
  from: number | null;
  /** a waiter's queue key, as seconds and nanoseconds */
  order: [secs: number, nanos: number] | null;
  /** a landing's, ahead of every other waiter */
  priority: boolean;
  /** still in its first try, so not in the queue yet */
  taking: boolean;
  /** a load run's */
  loadRun: boolean;
  /** a quiet run's: the 1-minute load, in hundredths, its hold starts at */
  near: number | null;
  alive: boolean;
};

/** How long letting go waits for a group's mutex. */
const GROUP_WAIT_MS = 5_000;
/** Where a record waits while its lease is handed on. */
const ASIDE = "name.released";

/** A waiter's queue key: its order, or, in a mark from before orders, the time it began. */
function orderOf(f: Fields): Lease["order"] {
  if (/^\d+$/.test(f.order ?? "")) return [Number(f.order!.slice(0, -9)), Number(f.order!.slice(-9))];
  return /^\d+$/.test(f.started ?? "") ? [Number(f.started), 0] : null;
}

/**
 * Where leases are, and who asks: the machine's (shared/lease-root.ts), asked by the project whose main
 * checkout is MAIN, or those in the folder ROOT; or, as text, a folder alone, whose leases are then
 * nobody else's.
 */
export type Place = { main: string; root?: string } | string;

/** PLACE's folder of leases. */
export const rootOf = (place: Place, env: Env = process.env): string =>
  typeof place === "string" ? place : (place.root ?? leaseRoot(place.main, env));

/** Of the main checkouts records name, the name of each that isn't PLACE's: two projects can each have a worktree of one name (RISA-5771). */
function projectsBut(place: Place): (main: string | undefined) => string | null {
  const here = typeof place === "string" ? "" : place.main && realish(place.main);
  const known = new Map<string, string | null>();
  return (main) => {
    if (!here || !main) return null;
    if (!known.has(main)) known.set(main, realish(main) === here ? null : basename(main));
    return known.get(main)!;
  };
}

/** The kinds to list under ROOT: the declared ones, then every other with a folder there. */
export const kindsUnder = (root: string, declared: string[]): string[] => [
  ...new Set([...declared, ...namesIn(root).filter(isKindName)]),
];

/**
 * Everyone on a lease at PLACE, whatever their project, kind by kind: its holders by
 * slot, each followed by those that joined it, the old folder's holders, then the waiters. KINDS:
 * the file declaring the kinds; ONLY: the kinds to read (default: all); UNLEASED: those running
 * without a lease too, then QUIET: the quiet runs' marks. One ps for the whole list, or none for the
 * processes PROCESSES has read.
 */
export function listLeases(
  place: Place,
  {
    kinds,
    only,
    unleased = false,
    quiet = false,
    processes,
    env = process.env,
  }: {
    kinds: string;
    only?: string[];
    unleased?: boolean;
    quiet?: boolean;
    processes?: Processes;
    env?: Env;
  },
): Lease[] {
  const root = rootOf(place, env);
  const declared = readKinds(kinds);
  const projectOf = projectsBut(place);
  const found: { lease: Omit<Lease, "alive">; fields: Fields | null }[] = [];
  const add = (role: Lease["role"], kind: string, slot: number | null, path: string, old = false) => {
    const fields = readFields(path);
    // Only a slot can be held with nothing written yet.
    if (!fields && role !== "holder") return;
    const f = fields ?? {};
    found.push({
      fields,
      lease: {
        ...{ role, kind, slot, path, old, recorded: !!fields },
        worktree: f.worktree ?? "",
        project: projectOf(f.main),
        label: f.check ?? "",
        pid: numberOf(f.pid),
        started: numberOf(f.started),
        expect: numberOf(f.expect),
        group: f.group || null,
        from: /^\d+$/.test(f.from ?? "") ? Number(f.from) : null,
        order: role === "waiter" ? orderOf(f) : null,
        priority: f.priority === "1",
        taking: f.taking === "1",
        loadRun: f.load === "1",
        near: /^\d+$/.test(f.near ?? "") ? Number(f.near) : null,
      },
    });
  };
  for (const kind of only ?? kindsUnder(root, Object.keys(declared))) {
    const { dir, oldDir } = kindDirs(root, kind, declared[kind], env);
    for (const n of slotsIn(dir)) {
      add("holder", kind, Number(n), join(dir, n));
      for (const j of namesIn(join(dir, n, "joined")))
        add("joiner", kind, Number(n), join(dir, n, "joined", j));
    }
    if (oldDir) for (const n of slotsIn(oldDir)) add("holder", kind, Number(n), join(oldDir, n), true);
    for (const w of namesIn(join(dir, ".waiting"))) add("waiter", kind, null, join(dir, ".waiting", w));
    if (unleased)
      for (const u of namesIn(join(dir, ".unleased"))) add("unleased", kind, null, join(dir, ".unleased", u));
    if (quiet) for (const q of namesIn(join(dir, ".quiet"))) add("quiet", kind, null, join(dir, ".quiet", q));
  }
  const runs = livenessOf(
    found.flatMap((l) => (l.fields ? [l.fields] : [])),
    processes,
  );
  return found.flatMap(({ lease, fields }) => {
    const alive = fields ? runs(fields) : beingTaken(lease.path);
    return alive === null ? [] : [{ ...lease, alive }];
  });
}

/** LEASE's worktree, after its project when that is another. */
export const whoseLease = ({ project, worktree }: Pick<Lease, "project" | "worktree">): string =>
  project ? `${project}/${worktree}` : worktree;

/** LEASE in a line: "worktree: label (pid P, 3m12s)". */
export function leaseLine(lease: Lease, now = Date.now()): string {
  if (!lease.recorded) return "(being taken)";
  const secs = lease.started ? Math.floor(now / 1000) - lease.started : 0;
  return `${whoseLease(lease)}: ${lease.label} (pid ${lease.pid ?? ""}, ${minSecs(secs)})`;
}

/** Removes the marks of the dead among LEASES that hold no slot: a killed waiter's, a quiet run's, or one's that ran without a lease. */
export function dropDeadMarks(leases: Lease[]): void {
  for (const l of leases)
    if (!l.alive && (l.role === "waiter" || l.role === "unleased" || l.role === "quiet"))
      rmSync(l.path, { recursive: true, force: true });
}

/** How letting go meets the others of a lease's group. */
export type LetGoOpts = {
  /** how long to wait for the group's mutex */
  groupWaitMs?: number;
  /** a group's mutex the caller holds already */
  held?: string | null;
  /** when the mutex can't be had: called in place of the line said, or "go": let go without it */
  busy?: (() => void) | "go";
};

/**
 * Runs WORK under the mutex of the group lease DIR names, so none of the group joins or releases
 * meanwhile. Without it one could join a lease just before it goes (RISA-2259), so when it can't be
 * had the lease is kept, which is said: once its holder is dead, the next taker takes it over.
 */
function underGroup(
  dir: string,
  { groupWaitMs = GROUP_WAIT_MS, held: ours = null, busy }: LetGoOpts,
  work: () => LetGo,
): LetGo {
  const group = (readFields(dir) ?? fieldsOf(linesOf(join(dir, ASIDE)) ?? [])).group;
  if (!group) return work();
  const mutex = groupMutex(dirname(dir), group);
  if (mutex === ours) return work();
  const end = Date.now() + groupWaitMs;
  let held = takeMutex(mutex);
  while (!held && Date.now() < end) {
    pause(50);
    held = takeMutex(mutex);
  }
  if (!held) {
    if (busy === "go") return work();
    if (busy) busy();
    else console.error(`leases: left ${dir} as it is: another held ${mutex} for ${groupWaitMs / 1000} s`);
    return "kept";
  }
  try {
    return work();
  } finally {
    dropMutex(mutex);
  }
}

/** The lines of a record that are its taker's own, not the lease's. */
const TAKERS_OWN = /^(pid|cmd|pstart|check|load)=/;

/**
 * Gives lease DIR to its first live joiner, dropping the dead ones: the record in SRC goes on
 * under the joiner's pid. False when no live joiner is left. Called under the group's mutex.
 */
function handOver(dir: string, src: string): boolean {
  const joined = namesIn(join(dir, "joined")).flatMap((n) => {
    const path = join(dir, "joined", n);
    const lines = linesOf(nameFile(path));
    return lines ? [{ path, lines, fields: fieldsOf(lines) }] : [];
  });
  const runs = livenessOf(joined.map((j) => j.fields));
  const { live, dead } = dropDead(joined, (j) => runs(j.fields));
  for (const j of dead) rmSync(j.path, { recursive: true, force: true });
  const kept = (linesOf(src) ?? []).filter((l) => l && !TAKERS_OWN.test(l));
  for (const j of live) {
    const tmp = join(dir, `name.tmp.hand.${process.pid}`);
    writeFileSync(tmp, `${[...kept, ...j.lines.filter((l) => TAKERS_OWN.test(l))].join("\n")}\n`);
    testPause("hand");
    if (!existsSync(nameFile(j.path))) {
      rmSync(tmp, { force: true });
      continue;
    }
    renameSync(tmp, nameFile(dir));
    rmSync(j.path, { recursive: true, force: true });
    if (src !== nameFile(dir)) rmSync(src, { force: true });
    return true;
  }
  return false;
}

/** What came of letting go: the slot is free, a live joiner has it, or it wasn't ours to touch. */
export type LetGo = "removed" | "handed" | "kept";

const remove = (dir: string): LetGo => {
  rmSync(dir, { recursive: true, force: true });
  return "removed";
};

/**
 * Frees the lease in slot folder PATH if its holder is dead, read again now under the kind's
 * take-over mutex: a live joiner gets it first. Kept when its holder runs or another is at it.
 */
export function dropStale(path: string, opts: LetGoOpts = {}): LetGo {
  if (!/^\d+$/.test(basename(path))) throw new Error(`${path} isn't a lease (<root>/<kind>/<N>)`);
  if (!existsSync(path)) return "removed";
  const mutex = join(dirname(path), ".takeover");
  if (!takeMutex(mutex)) return "kept";
  try {
    if (holderAlive(path)) return "kept";
    testPause("over");
    return underGroup(path, opts, () => {
      // Again under the group's mutex: a release may have handed it on meanwhile.
      if (!existsSync(path)) return "removed";
      if (holderAlive(path)) return "kept";
      // One killed while it handed the lease on left the record moved aside.
      const src = [nameFile(path), join(path, ASIDE)].find((f) => existsSync(f));
      return src && handOver(path, src) ? "handed" : remove(path);
    });
  } finally {
    dropMutex(mutex);
  }
}

/**
 * Lets go of LEASE for the process PID, a holder's or one's that joined it: a live joiner gets a
 * holder's first. Kept when another has it, or holds its group's mutex past the wait.
 */
export function letGo({ path, pid }: Pick<Lease, "path" | "pid">, opts: LetGoOpts = {}): LetGo {
  return underGroup(path, opts, () => {
    // One that joined leaves the lease to its holder, unless it was handed it meanwhile (RISA-2260).
    rmSync(join(path, "joined", String(pid)), { recursive: true, force: true });
    const fields = readFields(path);
    if (!fields || numberOf(fields.pid) !== pid) return existsSync(path) ? "kept" : "removed";
    if (existsSync(join(path, "joined"))) {
      // Moved aside first: one joining from now on finds no holder and takes its own way.
      const aside = join(path, ASIDE);
      const moved = unlessGone(() => (renameSync(nameFile(path), aside), true), false);
      testPause("release");
      if (moved && handOver(path, aside)) return "handed";
    }
    testPause("drop");
    return remove(path);
  });
}
