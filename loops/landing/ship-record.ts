// A ship's record and its lock: the phases, what ran of them, and the one ship of a project at a time.
//
//   PHASES                       check, ship, smoke, notify, each with its hook
//                                (shipCheck, ship, shipSmoke, shipNotify), then record,
//                                built in (no hook: recordPhase). Each hook
//                                is called with the version as its argument and
//                                RISA_SHIP_VERSION set, through hooks.ts's startHook.
//                                RISA_SHIP_AT (RISA-1453): --at's sha for every hook;
//                                without --at, once check has passed with a tip=<sha>
//                                fact (a resumed record's too), that sha for every
//                                later hook, so check and ship agree on one commit.
//   nextPhases(record, { from }) pure: { kept, run } (the results kept and the
//                                phases still to run), or { refused } for a finished
//                                record without --from, an unknown phase, or a
//                                --from past a phase that hasn't passed. --from drops
//                                that phase's result and every later one.
//   shipsDir()                   RISA_SHIPS_DIR, else the main checkout's .loops/.ships
//   readRecord / writeRecord     .ships/<version>.json: { version, startedAt,
//                                phases: [{ name, ok, at, facts, tail, skipped? }], doneAt }
//   takeLock / releaseLock       the folder's one .lock (pid and version), linked
//                                into place whole whatever the version: no two ships
//                                of a project at once. A dead pid's lock is taken over
//                                under .lock.takeover, so two takers never both win;
//                                an empty or unparsable lock is held, never dead.
//   setLockHook(dir, hookPid)    while a hook runs the lock also names it (hook=<pid>,
//                                written before the hook's command starts, cleared
//                                after): a ship killed mid-hook (SIGTERM or SIGKILL)
//                                leaves a lock no one takes over until that hook is
//                                gone too (RISA-1097). A lock with no hook= (an earlier
//                                release's) is judged by its pid alone.
//                                A rewound record (--from, or a finished one) is
//                                written before the first hook runs.
//   shipAtOf(record)             pure: the tip=<sha> fact of RECORD's passed check, or null
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pidAlive } from "./line-hold.ts";
import { shipsDirOf } from "./ship-place.ts";

/** The phases, in order, and each one's hook (null: built in, run by the runner). */
export const PHASES = Object.freeze([
  { name: "check", hook: "shipCheck" },
  { name: "ship", hook: "ship" },
  { name: "smoke", hook: "shipSmoke" },
  { name: "notify", hook: "shipNotify" },
  { name: "record", hook: null },
]);
export const NAMES = PHASES.map((p) => p.name);
/** How many of a failed hook's last output lines the record and report keep. */
export const TAIL_LINES = 20;

export type PhaseResult = {
  name: string;
  ok: boolean;
  at: string;
  facts: string[];
  tail: string[];
  skipped?: boolean;
};
export type ShipRecord = {
  version: string;
  startedAt: string;
  by?: string;
  for?: string;
  phases: PhaseResult[];
  doneAt: string | null;
};

/** The phases still to run. */
export function nextPhases(
  record: ShipRecord | null | undefined,
  { from }: { from?: string } = {},
): { kept: PhaseResult[]; run: string[]; refused?: undefined } | { refused: string } {
  const done = record?.phases ?? [];
  const passed = (name: string) => done.some((p) => p.name === name && p.ok);
  if (from !== undefined) {
    const i = NAMES.indexOf(from);
    if (i < 0) return { refused: `no phase ${from} (the phases: ${NAMES.join(", ")})` };
    const missing = NAMES.slice(0, i).find((n) => !passed(n));
    if (missing) return { refused: `--from ${from}: ${missing} hasn't passed yet` };
    return { kept: done.filter((p) => NAMES.indexOf(p.name) < i), run: NAMES.slice(i) };
  }
  if (record?.doneAt)
    return {
      refused: `${record.version} is shipped (${record.doneAt}); --from <phase> runs a phase again`,
    };
  const kept: PhaseResult[] = [];
  for (const name of NAMES) {
    const p = done.find((r) => r.name === name);
    if (!p?.ok) break;
    kept.push(p);
  }
  return { kept, run: NAMES.slice(kept.length) };
}

/** The main checkout: RISA_MAIN, else git's first worktree, else the current folder. */
export const mainCheckout = (env = process.env) => {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  return (r.status === 0 && /^worktree (.+)$/m.exec(r.stdout)?.[1]) || process.cwd();
};

/** The ships folder: RISA_SHIPS_DIR, else the main checkout's .loops/.ships. */
export function shipsDir(env = process.env) {
  return env.RISA_SHIPS_DIR || shipsDirOf(mainCheckout(env), env);
}

const recordPath = (dir: string, version: string) => join(dir, `${version}.json`);

export function readRecord(dir: string, version: string): ShipRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(dir, version), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Writes the record whole (a temp file renamed over it). */
export function writeRecord(dir: string, record: ShipRecord) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  renameSync(tmp, recordPath(dir, record.version));
}

/**
 * Creates FILE with TEXT only when it doesn't exist; false when it does. The file
 * appears whole (a temp file linked into place), so a reader never sees it empty.
 */
const createExclusive = (file: string, text: string) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  try {
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
};

/** The lock's holder: { pid, version }, or null when there's no lock. */
export const lockHolder = (file: string) => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const [pid, version = "?", ...rest] = text.trim().split(/\s+/);
  // An empty or unreadable lock names no holder that can be judged dead: valid is false.
  const n = Number(pid);
  const hook = Number(/^hook=(\d+)$/.exec(rest.find((w) => w.startsWith("hook=")) ?? "")?.[1] ?? 0);
  return { pid: n, version, hook, text, valid: Number.isInteger(n) && n > 0 };
};

/** Replaces the lock's text whole (a temp file renamed over it). */
const rewriteLock = (file: string, text: string) => {
  const tmp = join(dirname(file), `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, text);
  renameSync(tmp, file);
};

/** Takes the project's one ship lock for VERSION. */
export function takeLock(
  dir: string,
  version: string,
  pid: number = process.pid,
): { ok: true; why?: undefined } | { ok: false; why: string } {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, ".lock");
  const text = `${pid} ${version}\n`;
  for (let tries = 0; tries < 2; tries++) {
    if (createExclusive(file, text)) return { ok: true };
    const holder = lockHolder(file);
    if (!holder) continue;
    if (!holder.valid) return { ok: false, why: "the ship lock names no pid (another ship may hold it)" };
    if (pidAlive(holder.pid))
      return { ok: false, why: `a ship of ${holder.version} is running (pid ${holder.pid})` };
    if (holder.hook && pidAlive(holder.hook))
      return {
        ok: false,
        why: `a hook of the ship of ${holder.version} is still running (pid ${holder.hook}; its ship, pid ${holder.pid}, is gone)`,
      };
    // A dead holder: take it over, one taker at a time, re-reading inside.
    const takeover = join(dir, ".lock.takeover");
    if (!createExclusive(takeover, text))
      return { ok: false, why: "another ship is taking over a dead ship's lock" };
    try {
      const again = lockHolder(file);
      if (again && again.text === holder.text) rmSync(file, { force: true });
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  return { ok: false, why: "the ship lock is held" };
}

/**
 * Names HOOKPID in this process's lock (0 clears it); nothing when the lock isn't its.
 */
export function setLockHook(dir: string, hookPid: number, pid: number = process.pid) {
  const file = join(dir, ".lock");
  const holder = lockHolder(file);
  if (holder?.pid !== pid) return;
  rewriteLock(file, `${pid} ${holder.version}${hookPid ? ` hook=${hookPid}` : ""}\n`);
}

/** Removes the lock when it is still this process's. */
export function releaseLock(dir: string, pid: number = process.pid) {
  const file = join(dir, ".lock");
  if (lockHolder(file)?.pid === pid) rmSync(file, { force: true });
}

/** The tip=<sha> fact of PHASES' passed check, or null (RISA-1453). */
export const shipAtOf = (phases: PhaseResult[]) => {
  const check = phases.find((p) => p.name === "check" && p.ok && !p.skipped);
  const tip = check?.facts
    .findLast((f) => f.startsWith("tip="))
    ?.slice("tip=".length)
    .trim();
  return tip || null;
};

export const nowIso = () => new Date().toISOString();
export const say = (s: string) => process.stdout.write(`${s}\n`);
export const warn = (s: string) => process.stderr.write(`${s}\n`);

/** The versions of DIR's finished records. */
export const finishedVersions = (dir: string): string[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    // A missing ships folder is a project with no ship yet.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      warn(`ship: ships folder unread: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
  return names.flatMap((f) => {
    const v = /^(\d+\.\d+\.\d+)\.json$/.exec(f)?.[1];
    if (!v) return [];
    try {
      return readRecord(dir, v)?.doneAt ? [v] : [];
    } catch (e) {
      warn(`ship: ship record ${f} unread: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
};
