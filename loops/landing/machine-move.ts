#!/usr/bin/env node
// The machine move (self-healing-3, US 5-8): every project's dispatcher, each tick, moves
// this machine's `risa` link to the hub's newest Risa release, so no one relinks by hand
// after a ship. Only a link into the releases folder moves (a development checkout's is
// left), never while the machine is busy (machine-busy.ts: a check lease held, a landing
// running), one mover per machine, at once (not waiting for a safe mark, RISA-1671).
//
//   moveDue({ newest, link, linked, releases, busy, lock, state, now })   pure: `{ version,
//                         failed }` to move to VERSION (FAILED: the last attempt, not put
//                         off, left the link behind for an hour: one failure to count),
//                         or `{ skip: <why> }`. LINK is the link's resolved target,
//                         LINKED its version, LOCK the move lock's age in ms (null: none)
//   moveStep(p, opts)     the dispatcher's step: the hub's newest `risa` release, the link,
//                         the busy reader, then the lock and the state, and one detached
//                         job (`move-v<x>`) running the link's `risa install <x>` (which
//                         checks busy again right before its relink, exits 75 when busy,
//                         and reinstalls the autostart job). It catches its own errors: a
//                         down hub logs one line and starts nothing.
//   takeMoveLock(releases, opts) / freeMoveLock(releases, token)   the lock
//   runMove({ releases, version, token, risa })   the job's command: the install, then (75:
//                         put off, no failure) the state marked and the lock freed
//
// The lock is `<releases>/.moving`, a folder made exclusively, its `owner` file naming the
// holder's token; the job frees it. One older than 30 minutes is stale: taken over only
// under the `.moving.takeover` mutex (exclusive too, stale itself after 2 minutes), its
// staleness judged again inside, as ship.ts's `.lock.takeover` does. The state is
// machine-wide, `<releases>/.move.json` (`{ version, attempts, at, failures, putOff }`),
// read and written only under the lock, so every project's dispatcher shares it: a failure
// counts once an hour per machine, and the third for one version sends one signal report
// (signal.ts, key `move-v<x>`).
//
// Off: `"followReleases": false` in the machine config, `RISA_MOVE=off` for one process; a
// dry run (the tick doesn't call it) or no hub configured does nothing.
//
//   node machine-move.ts run <releases> <version> <token> <risa>   (the job; exits as the install)
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { hubConfigured } from "../store/hub-outage.ts";
import { isMain } from "../shared/is-main.mjs";
import { startJob } from "../jobs/door.ts";
import { binLink, linkedVersion, releasesDir } from "../fleet/door.ts";
import { compareVersions } from "../shared/versions.ts";
import { machineBusy } from "./machine-busy.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { listReleases, newestRelease } from "./releases.ts";
import type { Release } from "./releases.ts";
import { signalReport } from "../asks/signal.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A move lock this old belongs to a mover that died. */
export const LOCK_STALE_MS = 30 * 60_000;
/** A takeover mutex this old belongs to a taker that died inside it. */
export const TAKEOVER_STALE_MS = 2 * 60_000;
/** How long after an attempt a link still behind counts a failure, and the move is tried again. */
export const RETRY_MS = 60 * 60_000;
/** The failure for one version that sends the signal report. */
export const SIGNAL_AT = 3;
/** The install's exit on a busy machine: the move is put off. */
export const PUT_OFF_EXIT = 75;

export type MoveState = { version: string; attempts: number; at: number; failures: number; putOff?: boolean };

/** The lock folder, its takeover mutex and the state file in RELEASES. */
const lockOf = (releases: string) => join(releases, ".moving");
const mutexOf = (releases: string) => join(releases, ".moving.takeover");
export const stateOf = (releases: string) => join(releases, ".move.json");

/** Whether P is inside DIR. */
const inside = (p: string, dir: string) => p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Whether to move the link, and to what. Pure.
 */
export function moveDue({
  newest,
  link,
  linked,
  releases,
  busy,
  lock,
  state,
  now,
}: {
  newest: string | null;
  link: string | null;
  linked: string | null;
  releases: string;
  busy: string | null;
  lock: number | null;
  state: MoveState | null;
  now: number;
}): { version: string; failed: boolean } | { skip: string } {
  if (!newest) return { skip: "no Risa release on the hub" };
  if (!link) return { skip: "no link" };
  if (!inside(link, releases)) return { skip: "the link isn't a release's" };
  if (linked && compareVersions(linked, newest) >= 0) return { skip: `the link runs v${linked}` };
  if (busy) return { skip: `the machine is busy: ${busy}` };
  if (lock !== null && lock < LOCK_STALE_MS) return { skip: "another move runs" };
  const same = state?.version === newest;
  if (same && !state?.putOff && now - state.at < RETRY_MS)
    return { skip: "the last try is under an hour old" };
  return { version: newest, failed: Boolean(same && !state?.putOff) };
}

/** PATH's age in ms by its mtime, or null when it's missing. */
const ageOf = (path: string) => {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    // fallback: a missing lock or mutex has no age
    return null;
  }
};

/** Make DIR exclusively: true when this call made it. */
const makeExclusive = (dir: string) => {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
};

/**
 * Take the move lock: made exclusively, its owner file naming a new token; a stale one
 * (LOCK_STALE_MS) is taken over under the takeover mutex, judged stale again inside.
 * `afterStaleCheck` is a test hook, called between judging the lock stale and the takeover.
 * Returns the token, or null when another mover holds it.
 */
export function takeMoveLock(
  releases: string,
  { afterStaleCheck }: { afterStaleCheck?: () => void } = {},
): string | null {
  const lock = lockOf(releases);
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const own = () => {
    writeFileSync(join(lock, "owner"), token);
    return token;
  };
  if (makeExclusive(lock)) return own();
  const age = ageOf(lock);
  if (age === null || age < LOCK_STALE_MS) return null;
  afterStaleCheck?.();
  const mutex = mutexOf(releases);
  if (!makeExclusive(mutex)) {
    const held = ageOf(mutex);
    if (held !== null && held > TAKEOVER_STALE_MS) rmSync(mutex, { recursive: true, force: true });
    return null;
  }
  try {
    const again = ageOf(lock);
    if (again !== null && again < LOCK_STALE_MS) return null;
    rmSync(lock, { recursive: true, force: true });
    return makeExclusive(lock) ? own() : null;
  } finally {
    rmSync(mutex, { recursive: true, force: true });
  }
}

/** Free the move lock while TOKEN still holds it. */
export function freeMoveLock(releases: string, token: string) {
  const lock = lockOf(releases);
  try {
    if (readFileSync(join(lock, "owner"), "utf8") !== token) return;
  } catch {
    // fallback: the lock is gone, so there is nothing to free
    return;
  }
  rmSync(lock, { recursive: true, force: true });
}

/** The machine-wide state, or null. */
export function readMoveState(releases: string): MoveState | null {
  try {
    const s = JSON.parse(readFileSync(stateOf(releases), "utf8"));
    return s && typeof s.version === "string" ? s : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`machine-move: couldn't read the move state: ${(e as Error).message}`);
    return null;
  }
}

/** Write the state whole (a temp file renamed over it). */
const writeMoveState = (releases: string, state: MoveState) => {
  const file = stateOf(releases);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
};

/** Whether the machine config turns the move off; an unreadable one doesn't. */
const followOff = (env: NodeJS.ProcessEnv) => {
  try {
    return loadMachineConfig({ env })?.followReleases === false;
  } catch (e) {
    console.error(`machine-move: couldn't read the machine config: ${(e as Error).message}`);
    return false;
  }
};

/** PATH resolved, or null. */
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    // fallback: a path that doesn't resolve is no link or folder
    return null;
  }
};

/** The default job: `risa job start --label move-v<x> -- <cmd>` from the main checkout. */
const startDefault = ({
  label,
  cmd,
  env,
  cwd,
}: {
  label: string;
  cmd: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}) => startJob({ label, cmd }, { env, cwd }).id;

/**
 * The dispatcher's move step (see the header). Never throws.
 * Returns the version a job was started for, or null.
 */
export function moveStep(
  p: { main: string },
  {
    env = process.env,
    out = () => {},
    list = listReleases,
    busy = machineBusy,
    start = startDefault,
    signal = signalReport,
    now = Date.now(),
    afterStaleCheck,
  }: {
    env?: NodeJS.ProcessEnv;
    out?: (l: string) => void;
    list?: (opts: { env: NodeJS.ProcessEnv }) => Release[];
    busy?: (opts: { env: NodeJS.ProcessEnv }) => string | null;
    start?: (job: { label: string; cmd: string[]; env: NodeJS.ProcessEnv; cwd: string }) => unknown;
    signal?: typeof signalReport;
    now?: number;
    afterStaleCheck?: () => void;
  } = {},
): string | null {
  try {
    if (env.RISA_MOVE === "off" || followOff(env)) return null;
    if (list === listReleases && !hubConfigured(env)) return null;
    const at = binLink(env);
    const link = at ? real(at) : null;
    if (!link) return null;
    const releases = real(releasesDir(env));
    if (!releases || !inside(link, releases)) return null;
    let newest: string | null;
    try {
      newest = newestRelease("risa", list({ env }))?.version ?? null;
    } catch (e) {
      out(`move skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
    const linked = linkedVersion(link);
    const facts = { newest, link, linked, releases, busy: null, lock: ageOf(lockOf(releases)), now };
    // Busy is read only for a link behind and free to move (its readers spawn).
    const first = moveDue({ ...facts, state: readMoveState(releases) });
    if ("skip" in first) return null;
    if ("skip" in moveDue({ ...facts, busy: busy({ env }), state: null })) return null;
    const token = takeMoveLock(releases, { afterStaleCheck });
    if (!token) return null;
    let started = false;
    try {
      // Decided again under the lock: another dispatcher may have tried since.
      const state = readMoveState(releases);
      const due = moveDue({ ...facts, lock: null, state });
      if ("skip" in due) return null;
      const { version, failed } = due;
      const fresh = state?.version === version ? state : null;
      const failures = (fresh?.failures ?? 0) + (failed ? 1 : 0);
      writeMoveState(releases, { version, attempts: (fresh?.attempts ?? 0) + 1, at: now, failures });
      if (failed)
        out(`move to v${version}: the link is still behind an hour after a try (failure ${failures})`);
      if (failed && failures === SIGNAL_AT)
        signal(
          {
            source: "move",
            key: `move-v${version}`,
            what: `this machine's risa link didn't move to v${version} after ${SIGNAL_AT} tries`,
            evidence: `the link runs ${linked ? `v${linked}` : "no release"}; see the move-v${version} job's log`,
          },
          { env, cwd: p.main, now },
        );
      const jobEnv = { ...env };
      delete jobEnv.RISA_NO_LINK;
      delete jobEnv.RISA_NO_PIN;
      const cmd = [process.execPath, join(HERE, "machine-move.ts"), "run", releases, version, token, link];
      start({ label: `move-v${version}`, cmd, env: jobEnv, cwd: p.main });
      started = true;
      out(`move: installing v${version} (the link runs ${linked ? `v${linked}` : "no release"})`);
      return version;
    } finally {
      if (!started) freeMoveLock(releases, token);
    }
  } catch (e) {
    out(`move skipped: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/**
 * The job's command: RISA's `install VERSION`, then, on its exit 75 (a busy machine), the
 * attempt marked put off (no failure counts; a later tick tries again), and the lock freed.
 * Returns the install's exit.
 */
export function runMove({
  releases,
  version,
  token,
  risa,
  install = runInstall,
}: {
  releases: string;
  version: string;
  token: string;
  risa: string;
  install?: (risa: string, version: string) => number;
}): number {
  try {
    const code = install(risa, version);
    if (code === PUT_OFF_EXIT) {
      const state = readMoveState(releases);
      if (state?.version === version) writeMoveState(releases, { ...state, putOff: true });
    }
    return code;
  } finally {
    freeMoveLock(releases, token);
  }
}

/** The default install: RISA install VERSION, its output passed through. */
const runInstall = (risa: string, version: string) =>
  spawnSync(risa, ["install", version], { stdio: "inherit" }).status ?? 1;

if (isMain(import.meta.url)) {
  const [verb, releases, version, token, risa] = process.argv.slice(2);
  if (verb !== "run" || !risa) {
    console.error("usage: machine-move.ts run <releases> <version> <token> <risa>");
    process.exit(2);
  }
  process.exit(runMove({ releases, version, token, risa }));
}
