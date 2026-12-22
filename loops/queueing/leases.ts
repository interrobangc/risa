// The one reader of lease files (RISA-4798): who holds, joined or waits for each kind of lease,
// or runs without one, whether they are alive, and letting go of a lease. The files are those loops/lease.sh writes,
// and an older release's: `<kind>/<N>/name` (key=value lines), `<N>/joined/<pid>/name`,
// `.waiting/<pid>/name`, `.unleased/<pid>/name`, and the mutex folders `.takeover` and `.group-<group>`.
//
// The liveness rule is lease.sh's lease_alive, which takes still use until they move here.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { minSecs } from "../shared/age.ts";
import { processLive } from "../shared/live.ts";
import { dropDead } from "./core.ts";
import { isKindName, kindDirs, readKinds } from "./kinds.ts";

type Env = Record<string, string | undefined>;

/** One who holds a lease, joined another's, waits for one, or runs without one. */
export type Lease = {
  role: "holder" | "joiner" | "waiter" | "unleased";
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
  alive: boolean;
};

/** A slot with no name file is being taken for this long; after it, its taker died. */
const TAKING_MS = 60_000;
/** A mutex older than this was left by a killed process. */
const MUTEX_STALE_MS = 30_000;
/** How long letting go waits for a group's mutex before it leaves the lease as it is. */
const GROUP_WAIT_MS = 5_000;
const PS_LIMIT_MS = 10_000;

const errorCode = (e: unknown) => (e as NodeJS.ErrnoException).code;
const isGone = (e: unknown) => ["ENOENT", "ENOTDIR"].includes(errorCode(e) ?? "");

/** What READ answers, or GONE's value when the file or folder isn't there (another process's to remove). */
function unlessGone<T, G>(read: () => T, gone: G): T | G {
  try {
    return read();
  } catch (e) {
    if (isGone(e)) return gone;
    throw e;
  }
}

/** The names in DIR, in order; none when it isn't there. */
const namesIn = (dir: string): string[] => unlessGone(() => readdirSync(dir).sort(), []);
const slotsIn = (dir: string): string[] =>
  namesIn(dir)
    .filter((n) => /^\d+$/.test(n))
    .sort((a, b) => Number(a) - Number(b));

const nameFile = (dir: string) => join(dir, "name");
/** Where a record waits while its lease is handed on. */
const ASIDE = "name.released";
const linesOf = (file: string): string[] | null =>
  unlessGone(() => readFileSync(file, "utf8").split("\n"), null);

type Fields = Record<string, string>;
/** LINES' key=value pairs, a later one winning, quotes dropped. */
function fieldsOf(lines: string[]): Fields {
  const out: Fields = {};
  for (const line of lines) {
    const at = line.indexOf("=");
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1).replaceAll('"', "");
  }
  return out;
}
/** The record in DIR's name file, or null when it has none. */
const readFields = (dir: string): Fields | null => {
  const lines = linesOf(nameFile(dir));
  return lines && fieldsOf(lines);
};

const numberOf = (value: string | undefined): number | null =>
  value && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;

/** A waiter's queue key: its order, or, in a mark from before orders, the time it began. */
function orderOf(f: Fields): Lease["order"] {
  if (/^\d+$/.test(f.order ?? "")) return [Number(f.order!.slice(0, -9)), Number(f.order!.slice(-9))];
  return /^\d+$/.test(f.started ?? "") ? [Number(f.started), 0] : null;
}

/** What ps says of PIDS, by pid; null when ps couldn't run, which says nothing of who is alive. */
function processTable(pids: number[]): Map<number, { start: string; command: string }> | null {
  const table = new Map<number, { start: string; command: string }>();
  if (!pids.length) return table;
  const r = spawnSync("ps", ["-p", pids.join(","), "-o", "pid=", "-o", "lstart=", "-o", "command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: PS_LIMIT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    console.error(
      `leases: ps failed, so every recorded pid that runs counts as its holder: ${r.error.message}`,
    );
    return null;
  }
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { start: m.slice(2, 7).join(" "), command: m[7]! });
  }
  return table;
}

/**
 * The liveness rule for RECORDS, from one ps: a record's pid runs, and with the start time
 * (pstart) and the piece of the command line (cmd) it recorded, a reused pid isn't it. One that
 * recorded neither is judged by its pid alone.
 */
function livenessOf(records: Fields[]): (record: Fields) => boolean {
  const pidOf = (f: Fields) => numberOf(f.pid);
  const pids = new Set(records.flatMap((f) => ((f.cmd || f.pstart) && pidOf(f)) || []));
  const table = processTable([...pids].filter(processLive));
  return (f) => {
    const pid = pidOf(f);
    if (!pid || !processLive(pid)) return false;
    if ((!f.cmd && !f.pstart) || !table) return true;
    const found = table.get(pid);
    return !!found && (!f.pstart || found.start === f.pstart) && (!f.cmd || found.command.includes(f.cmd));
  };
}

/** Whether slot folder DIR, with no name file, was made just now; null when it's gone. */
const beingTaken = (dir: string): boolean | null =>
  unlessGone(() => Date.now() - statSync(dir).mtimeMs < TAKING_MS, null);

/** Whether the lease in slot folder DIR has a live holder, read now. */
function holderAlive(dir: string): boolean {
  const fields = readFields(dir);
  return fields ? livenessOf([fields])(fields) : beingTaken(dir) === true;
}

/** The kinds to list under ROOT: the declared ones, then every other with a folder there. */
export const kindsUnder = (root: string, declared: string[]): string[] => [
  ...new Set([...declared, ...namesIn(root).filter(isKindName)]),
];

/**
 * Everyone on a lease under ROOT (`<main checkout>/.loops/.lease`), kind by kind: its holders by
 * slot, each followed by those that joined it, the old folder's holders, then the waiters. KINDS:
 * the file declaring the kinds; ONLY: the kinds to read (default: all); UNLEASED: those running
 * without a lease too, last. One ps for the whole list.
 */
export function listLeases(
  root: string,
  {
    kinds,
    only,
    unleased = false,
    env = process.env,
  }: { kinds: string; only?: string[]; unleased?: boolean; env?: Env },
): Lease[] {
  const declared = readKinds(kinds);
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
  }
  const runs = livenessOf(found.flatMap((l) => (l.fields ? [l.fields] : [])));
  return found.flatMap(({ lease, fields }) => {
    const alive = fields ? runs(fields) : beingTaken(lease.path);
    return alive === null ? [] : [{ ...lease, alive }];
  });
}

/** LEASE in a line: "worktree: label (pid P, 3m12s)". */
export function leaseLine(lease: Lease, now = Date.now()): string {
  if (!lease.recorded) return "(being taken)";
  const secs = lease.started ? Math.floor(now / 1000) - lease.started : 0;
  return `${lease.worktree}: ${lease.label} (pid ${lease.pid ?? ""}, ${minSecs(secs)})`;
}

/** Removes the marks of the dead among LEASES that hold no slot: a killed waiter's, or one's that ran without a lease. */
export function dropDeadMarks(leases: Lease[]): void {
  for (const l of leases)
    if (!l.alive && (l.role === "waiter" || l.role === "unleased"))
      rmSync(l.path, { recursive: true, force: true });
}

/** Makes folder DIR, or answers false when it is there. */
function makeDir(dir: string): boolean {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
}
/** Removes the empty folder DIR; one already gone, or not empty, stays as it is. */
function dropMutex(dir: string): void {
  try {
    rmdirSync(dir);
  } catch (e) {
    if (!isGone(e) && errorCode(e) !== "ENOTEMPTY") throw e;
  }
}
/** Takes the mutex folder DIR, one a killed process left included; false while another holds it. */
function takeMutex(dir: string): boolean {
  if (makeDir(dir)) return true;
  const since = unlessGone(() => statSync(dir).mtimeMs, null);
  if (since !== null && Date.now() - since > MUTEX_STALE_MS) dropMutex(dir);
  return makeDir(dir);
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs WORK under the mutex of the group lease DIR names, so none of the group joins or releases
 * meanwhile. Without it one could join a lease just before it goes, so when it can't be had the
 * lease is kept, which is said: once its holder is dead, the next taker takes it over.
 */
function underGroup(dir: string, waitMs: number, work: () => LetGo): LetGo {
  const group = (readFields(dir) ?? fieldsOf(linesOf(join(dir, ASIDE)) ?? [])).group;
  if (!group) return work();
  const mutex = join(dirname(dir), `.group-${group.replace(/[^A-Za-z0-9._-]/g, "_")}`);
  const end = Date.now() + waitMs;
  let held = takeMutex(mutex);
  while (!held && Date.now() < end) {
    pause(50);
    held = takeMutex(mutex);
  }
  if (!held) {
    console.error(`leases: left ${dir} as it is: another held ${mutex} for ${waitMs / 1000} s`);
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
 * GROUPWAITMS: how long to wait for its group's mutex.
 */
export function dropStale(path: string, { groupWaitMs = GROUP_WAIT_MS } = {}): LetGo {
  if (!/^\d+$/.test(basename(path))) throw new Error(`${path} isn't a lease (<root>/<kind>/<N>)`);
  if (!existsSync(path)) return "removed";
  const mutex = join(dirname(path), ".takeover");
  if (!takeMutex(mutex)) return "kept";
  try {
    if (holderAlive(path)) return "kept";
    return underGroup(path, groupWaitMs, () => {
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

/** Lets go of LEASE, a holder's as listLeases read it: a live joiner gets it first. Kept when another has taken it since, or holds its group's mutex past GROUPWAITMS. */
export function letGo(
  { path, pid }: Pick<Lease, "path" | "pid">,
  { groupWaitMs = GROUP_WAIT_MS } = {},
): LetGo {
  return underGroup(path, groupWaitMs, () => {
    const fields = readFields(path);
    if (!fields || numberOf(fields.pid) !== pid) return existsSync(path) ? "kept" : "removed";
    if (existsSync(join(path, "joined"))) {
      // Moved aside first: one joining from now on finds no holder and takes its own way.
      const aside = join(path, ASIDE);
      const moved = unlessGone(() => (renameSync(nameFile(path), aside), true), false);
      if (moved && handOver(path, aside)) return "handed";
    }
    return remove(path);
  });
}
