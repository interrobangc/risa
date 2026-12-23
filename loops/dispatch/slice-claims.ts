// A start's claim on a slice slot (RISA-2779, RISA-2913), its file and the lock it is taken under; which
// claim counts is scheduling/slot-reading.ts's to say.
//
// A claim holds a slot for a slice that isn't live yet: from the poll that found the slot free
// until the slice is live (its session record or its subagent's first heartbeat counts it) or
// its start fails. Its bound runs from its last sign of progress (`at`), not from when it was
// taken: commands/new.sh refreshes it at each slow step of its start (the worktree, the install, the
// load wait), so a slow start keeps its slot. When commands/new.sh ends well it hands the claim on
// (`untilLive`): the claim holds past commands/new.sh's exit, so a slice whose agent an orchestrator
// spawns after commands/new.sh returns keeps its slot in between. A claim is spent once its slice has
// started since the claim was first taken (its session record or its subagent's first heartbeat
// is newer, live or ended, RISA-2987): the slice holds its slot itself while live, and an ended
// one frees it at once, on whichever count reads next. A start that fails gives it back; one
// abandoned (its agent never spawned) frees the slot once the bound passes.
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { machineConfigPath } from "../config/machine.ts";
import { claimState, spent } from "../scheduling/slot-reading.ts";
import type { Claim, Starts } from "../scheduling/slot-reading.ts";

/** How long a claim holds a slot past its last sign of progress (RISA-2779, RISA-2913). */
export const CLAIM_MS = 15 * 60_000;

/**
 * The claims' folder: RISA_SLICE_QUEUE, else beside the machine config, else in the project's LOOPS
 * folder. commands/new.sh and sessions/rotate-into.sh work out the same one.
 */
export const sliceQueue = (env: NodeJS.ProcessEnv, loops: string) =>
  env.RISA_SLICE_QUEUE || join(dirname(machineConfigPath(env) ?? join(loops, "x")), ".slice-queue");

/** P with its links resolved, or as given when it does not exist. */
export const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** A slice worktree's path with its folder resolved, as the holders name it (it may not exist yet). */
export const slicePath = (p: string) => join(real(dirname(p)), basename(p));

const claimsDir = (dir: string) => join(dir, ".claims");
const claimFile = (dir: string, slice: string) =>
  join(
    claimsDir(dir),
    `${basename(slice)}-${createHash("sha1").update(slice).digest("hex").slice(0, 12)}.json`,
  );

/** A claim written whole (a temp file renamed over it), so a reader never sees half of one. */
function writeClaim(dir: string, c: Claim) {
  mkdirSync(claimsDir(dir), { recursive: true });
  const file = claimFile(dir, c.path);
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(c));
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** The claims under DIR, an expired or unreadable one removed. */
export function readClaims(dir: string, now = Date.now()): Claim[] {
  const out: Claim[] = [];
  let names: string[];
  try {
    names = readdirSync(claimsDir(dir));
  } catch (e) {
    // No claims folder yet: no claims. Any other failure is raised: read as none, the budget
    // would under-count and a start go past it.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw e;
  }
  for (const name of names) {
    // A write in progress (writeClaim's temp file) is no claim yet.
    if (name.endsWith(".tmp")) continue;
    const file = join(claimsDir(dir), name);
    try {
      const c = JSON.parse(readFileSync(file, "utf8"));
      if (typeof c.path === "string" && Number.isFinite(c.at) && Number.isFinite(c.ms) && now - c.at < c.ms) {
        out.push({
          path: c.path,
          at: c.at,
          ms: c.ms,
          ...(Number.isFinite(c.since) ? { since: c.since } : {}),
          ...(c.untilLive === true ? { untilLive: true } : {}),
        });
        continue;
      }
      // An expired claim is routine (its start ended without giving it back): removed quietly.
      if (!(typeof c.path === "string" && Number.isFinite(c.at) && Number.isFinite(c.ms)))
        console.error(`slice-claims.ts: removed the malformed claim ${file}`);
    } catch (e) {
      console.error(`slice-claims.ts: removed the unreadable claim ${file}: ${(e as Error).message}`);
    }
    rmSync(file, { force: true });
  }
  return out;
}

/** SLICE's claim under DIR given back (its start failed, or it is live). */
export function releaseClaim(dir: string, slice: string) {
  rmSync(claimFile(dir, slicePath(slice)), { force: true });
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether a lock file's taker is gone (its pid dead) or it is older than STALE ms. */
function staleLock(lock: string, staleMs: number) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    if (Date.now() - statSync(lock).mtimeMs > staleMs) return true;
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * FN run under DIR's slot lock (`.claim.lock`, made with O_EXCL, so of racing takers exactly
 * one has it; RISA-2779). A lock whose taker died, or older than two minutes, is taken over.
 * Throws when the lock stays taken past WAIT ms.
 */
export function withSlotLock<T>(dir: string, fn: () => T, { waitMs = 60_000, staleMs = 120_000 } = {}): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".claim.lock");
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (staleLock(lock, staleMs)) rmSync(lock, { force: true });
    else if (Date.now() - t0 > waitMs) throw new Error(`the slot lock ${lock} stayed taken past ${waitMs}ms`);
    else pause(25 + Math.floor((process.pid % 7) * 5));
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * SLICE's claim on a slot, atomic among racing starts (RISA-2779): under DIR's lock, READ the
 * budget (state and holders' paths), then take a claim when the slice holds one already or a
 * slot is free. A full budget takes none: the start keeps waiting. An off or unread budget
 * (never full) takes none either. `holdMs`: how long the claim holds past its last progress.
 * A spent claim (its slice started since it was taken, READ's `starts`: live, it holds the
 * slot itself; ended, the slot is free; RISA-2987), or a handed-on one (`untilLive`) whose slice
 * is now a holder (RISA-2913), is removed first.
 */
export function claimSlot(
  dir: string,
  slice: string,
  read: () => { state: string; budget: number; held: string[]; starts?: Starts },
  { now = () => Date.now(), holdMs = CLAIM_MS }: { now?: () => number; holdMs?: number } = {},
) {
  const path = slicePath(slice);
  return withSlotLock(dir, () => {
    const r = read();
    const held = r.held.map(slicePath);
    const starts: Starts = {};
    for (const [p, t] of Object.entries(r.starts ?? {})) starts[slicePath(p)] = t;
    const live = new Set(held);
    const claims = readClaims(dir, now()).filter((c) => {
      if (!spent(c, starts) && !(c.untilLive && live.has(c.path))) return true;
      rmSync(claimFile(dir, c.path), { force: true });
      return false;
    });
    if (r.state !== "ok" && r.state !== "full")
      return { state: r.state, count: null, budget: r.budget, claims };
    const c = claimState({ held, claims, slice: path, budget: r.budget, starts, now: now() });
    // A claim taken again (each poll of a waiting start) keeps when it was first taken.
    const prior = claims.find((x) => x.path === path);
    const since = prior ? (prior.since ?? prior.at) : now();
    if (c.state !== "full") writeClaim(dir, { path, at: now(), ms: holdMs, since });
    return { ...c, budget: r.budget, claims };
  });
}

/**
 * SLICE's claim under DIR, if it has one in force, marked as progress now (RISA-2913): its bound
 * runs from NOW. `untilLive`: its start has ended well, so the claim is handed on to hold until
 * the slice is live. A slice with no claim in force takes none: returns false.
 */
export function refreshClaim(
  dir: string,
  slice: string,
  { now = () => Date.now(), untilLive = false }: { now?: () => number; untilLive?: boolean } = {},
) {
  const path = slicePath(slice);
  return withSlotLock(dir, () => {
    const c = readClaims(dir, now()).find((x) => x.path === path);
    if (!c) return false;
    writeClaim(dir, { ...c, at: now(), ...(untilLive ? { untilLive: true } : {}) });
    return true;
  });
}
