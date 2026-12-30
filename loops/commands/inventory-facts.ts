#!/usr/bin/env node
// Collects the facts build's inventory classifies: every .loops worktree (git), its
// stack and containers (the stack hooks), its dev server (lsof), the locks and their
// holders, the dispatcher and its restart intent, which sessions it manages,
// a running recover, migrates cut off, the down record and free disk. Read-only: it runs only git, the stack hooks' read-only forms (engine status, ready, test-db facts), `lsof` and
// `df`, and writes nothing (git runs with --no-optional-locks, so not even the
// index is refreshed).
//
//   node inventory-facts.ts [--main DIR] [--facts|--json|--text]
//     --text (default)  the inventory as a table and an action list
//     --json            the inventory as JSON (recover --dry-run --json)
//     --facts           the raw facts as JSON
//
// DIR defaults to the main checkout of the repo this file is in. Env: TRUNK
// (dev), RISA_LEASE_ROOT (the machine's, shared/lease-root.ts), RISA_MIN_FREE_GB (10),
// RISA_FREE_GB (overrides the df reading, for tests), RISA_SESSIONS_DIR
// (DIR/.loops/.sessions), RISA_LANDING_DIR (DIR/.loops/.landing: the
// landing journal).
import { readRecords, sessionsDirFor } from "../sessions/door.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatInventory, inventory, minFreeGb, sliceMerged, slotLeases } from "../build/door.ts";
import { isMain } from "../shared/is-main.mjs";
import type { Facts, LockFacts } from "../build/door.ts";
import { type Journal, JournalDown, isTree, journalOf } from "../landing/door.ts";
import { branchKinds, sharedNames, toolCmd } from "../config/config.ts";
import { fact, hasHook, runHook } from "../config/hooks.ts";
import { LEASE_KINDS } from "../testing/door.ts";
import { listLeases } from "../queueing/door.ts";
import { pathsOf, readDispatchLock, readDownRecord, readIntent, readRecoverLock } from "../dispatch/door.ts";

/** The backlog lock is stale after this long (the next backlog command takes it over then too). */
export const BACKLOG_LOCK_STALE_MS = 30_000;

const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv) =>
  run("git", ["--no-optional-locks", "-C", cwd, ...args], env);
const lines = (s: string) => s.split("\n").filter(Boolean);
const readOr = (p: string, fallback = ""): string => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return fallback;
  }
};
const files = (p: string): string[] => {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((d: { isFile(): boolean }) => d.isFile())
      .map((d: { name: string }) => d.name)
      .sort();
  } catch {
    return [];
  }
};
const dirs = (p: string): string[] => {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((d: { isDirectory(): boolean }) => d.isDirectory())
      .map((d: { name: string }) => d.name)
      .sort();
  } catch {
    return [];
  }
};

/** KEY's value in an env file, as lib.sh's env_get reads it. */
export function envGet(file: string, key: string) {
  const hits = readOr(file)
    .split("\n")
    .filter((l) => l.startsWith(`${key}=`));
  return hits.length ? hits[hits.length - 1].slice(key.length + 1).replaceAll('"', "") : "";
}

/** lib.sh's parent_of: slice/<topic>/<n> → prd/<topic>, anything else → trunk. */
export function parentOf(branch: string, trunk = branchKinds().trunk) {
  const s = branchKinds().sliceOf(branch);
  return s ? branchKinds().branch("prd", s.topic) : trunk;
}

/**
 * A worktree's stack facts from the stack hook (stackReady): its project,
 * container counts and stopped-since. The hook prints ready= on every answer
 * (exit 0 for yes, 1 for no); a call without it failed, so its project comes
 * from stackStatus (env files, no engine) and `failed` says the rest is unknown.
 * No stackReady hook (127) is a project without a stack, not a failure.
 */
function readyFacts(dir: string, env: NodeJS.ProcessEnv) {
  const r = runHook("stackReady", [dir], { env });
  const failed = r.status !== 127 && fact("ready", r.out) === "";
  const out = failed ? runHook("stackStatus", [dir], { env }).out : r.out;
  const [up, all] = failed ? [] : fact("containers", out).split("/").map(Number);
  const secs = failed ? "" : fact("stopped_secs", out);
  return {
    stack: fact("project", out) || null,
    up: up || 0,
    all: all || 0,
    stoppedSecs: secs === "" ? null : Number(secs),
    webPort: Number(fact("web_port", out)) || null,
    failed,
  };
}

const listening = (port: number, env: NodeJS.ProcessEnv) =>
  run("lsof", ["-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"], env).out !== "";

/** Free GB on the volume holding DIR (RISA_FREE_GB overrides it). */
export function freeGb(dir: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.RISA_FREE_GB) {
    const n = Number(env.RISA_FREE_GB);
    return Number.isFinite(n) ? n : null;
  }
  const r = run("df", ["-Pk", dir], env);
  const cols = lines(r.out)[1]?.split(/\s+/);
  const kb = Number(cols?.[3]);
  return r.ok && Number.isFinite(kb) ? Math.round((kb / 1024 / 1024) * 10) / 10 : null;
}

/** What one collecting reads by. */
type Reading = { main: string; loops: string; env: NodeJS.ProcessEnv; now: number };

/** No stackEngine hook (127): a project with no engine to start, so it never "doesn't answer". */
function engineUp(env: NodeJS.ProcessEnv): boolean {
  const engine = runHook("stackEngine", ["status"], { env });
  return engine.status === 127 || fact("running", engine.out) === "yes";
}

const migrateDir = (loops: string) => join(loops, ".migrate");

/** Migrates recover's stack step started and never finished (.loops/.migrate/<name>, holding when it started): a crash cut them off. */
const migratesCutOff = (loops: string) =>
  new Map(files(migrateDir(loops)).map((n) => [n, readOr(join(migrateDir(loops), n)).trim() || "?"]));

function worktreeFacts(
  { loops, env }: Reading,
  { dockerUp, migrating }: { dockerUp: boolean; migrating: Map<string, string> },
): Facts["worktrees"] {
  const trunk = env.TRUNK || "dev";
  return dirs(loops).flatMap((name) => {
    // A landing's own worktree is no topic's: it goes with the landing.
    if (isTree(name)) return [];
    const dir = join(loops, name);
    // Looked at just before its own reads: a worktree an rm removes during the pass is skipped, never a fact.
    if (!existsSync(join(dir, ".git"))) return [];
    const branch = git(dir, ["branch", "--show-current"], env).out;
    const ready = readyFacts(dir, env);
    const stack = ready.stack;
    const port = ready.webPort;
    const up = stack && dockerUp ? ready.up : 0;
    const all = stack && dockerUp ? ready.all : 0;
    return [
      {
        name,
        branch,
        parent: parentOf(branch, trunk),
        merged: branchKinds().sliceOf(branch) !== null && sliceMerged(dir, parentOf(branch), env),
        dirty: git(dir, ["status", "--porcelain"], env).out !== "",
        stack,
        containersUp: up,
        containersAll: all,
        // With no containers left the hook gives the env file's age; the inventory wants none then.
        stoppedSecs: stack && dockerUp && up === 0 && all > 0 ? ready.stoppedSecs : null,
        webPort: port,
        serverRunning: port ? listening(port, env) : false,
        ...(ready.failed ? { stackFailed: true } : {}),
        ...(migrating.has(name) ? { migrating: migrating.get(name) } : {}),
      },
    ];
  });
}

/** Slot leases: stale when the worktree that holds one is gone. */
const slotLocks = (loops: string, names: Set<string>): LockFacts[] =>
  slotLeases(loops).map(({ slot, dir, name }) => {
    const alive = !!name && names.has(name);
    return {
      kind: "slot",
      path: dir,
      holder: name || "nobody",
      pid: null,
      alive,
      why: alive ? "its worktree exists" : `slot ${slot}: no worktree ${name || "named"}`,
    };
  });

/** The dispatcher, and its lock: stale when its pid is gone (a crash, or a restart with it running), which recover clears and reopens it. */
function dispatcherFacts(main: string) {
  const path = pathsOf(main).lock;
  const { lock, pid } = readDispatchLock(main);
  const alive = lock === "live";
  const why = alive ? `the dispatcher, pid ${pid}, is running` : `the dispatcher's pid ${pid ?? "?"} is gone`;
  const held: LockFacts = { kind: "dispatch", path, holder: `${toolCmd.prd} dispatch`, pid, alive, why };
  return { dispatcher: { running: alive, pid, lock: path }, locks: lock === "none" ? [] : [held] };
}

/** Migrate markers whose worktree is gone: nothing to rerun, so the marker is stale. */
const migrateLocks = (loops: string, migrating: Map<string, string>, names: Set<string>): LockFacts[] =>
  [...migrating]
    .filter(([n]) => !names.has(n))
    .map(([n, at]) => ({
      kind: "migrate",
      path: join(migrateDir(loops), n),
      holder: n,
      pid: null,
      alive: false,
      why: `a migrate of ${n} cut off at ${at}, and ${n} has no worktree now`,
    }));

/** The backlog lock: no pid; the next backlog command takes over one older than 30 s. */
function backlogLocks({ main, env, now }: Reading): LockFacts[] {
  const common = git(main, ["rev-parse", "--git-common-dir"], env);
  if (!common.ok) return [];
  const path = join(resolve(main, common.out), sharedNames().backlogLock);
  if (!existsSync(path)) return [];
  const age = now - statSync(path).mtimeMs;
  const alive = age <= BACKLOG_LOCK_STALE_MS;
  const why = `${Math.round(age / 1000)}s old${alive ? "" : `, over ${BACKLOG_LOCK_STALE_MS / 1000}s`}`;
  return [{ kind: "backlog", path, holder: `${toolCmd.backlog}`, pid: null, alive, why }];
}

/**
 * This project's machine-wide leases (queueing's): reported; a dead holder is taken over by the next taker.
 * The old browser folder's are left out: no taker takes one over, so there is nothing to clear.
 */
const leaseLocks = ({ loops, env }: Reading): LockFacts[] =>
  listLeases({ main: dirname(loops) }, { kinds: LEASE_KINDS, env })
    .filter((l) => l.role === "holder" && !l.old && !l.project)
    .map((l) => ({
      kind: "lease",
      path: l.path,
      holder: [l.worktree, l.label].filter(Boolean).join(": ") || l.kind,
      pid: l.pid,
      alive: l.alive,
      why: `${l.kind} lease, pid ${l.pid ?? "?"} ${l.alive ? "running" : "gone"}`,
    }));

/** No testDb hook is no test database to bring up; `installed=no`: no Postgres here, or none ever set up, and a hook that doesn't say is one there. */
function testDbFacts(env: NodeJS.ProcessEnv, dockerUp: boolean) {
  const testDb = runHook("testDb", ["facts"], { env });
  return {
    running: testDb.status === 127 || (dockerUp && fact("running", testDb.out) === "yes"),
    installed: testDb.status === 127 || fact("installed", testDb.out) !== "no",
  };
}

/** Which session records the dispatcher manages (session.sh --managed). */
function managedSessions(main: string, env: NodeJS.ProcessEnv): string[] {
  try {
    return readRecords(sessionsDirFor(main, env))
      .filter(({ record }) => record?.managed === true)
      .map(({ name }) => name);
  } catch (e) {
    // A missing folder is no records, not this: the list is short, so say so.
    console.error(`inventory: the session records weren't read: ${(e as Error).message}`);
    return [];
  }
}

/**
 * Landings cut off midway (landing/land-journal.ts): one record each. A hub that can't be asked is
 * no "no landings": the facts say so (landingsError).
 */
function landingFacts(
  { loops, env }: Reading,
  journal: Pick<Journal, "list"> | undefined,
): Pick<Facts, "landings" | "landingsError"> {
  try {
    const landings = (journal ?? journalOf({ env, root: loops })).list().map((r) => ({
      branch: String(r.branch ?? ""),
      path: String(r.path ?? ""),
      step: String(r.step ?? ""),
      at: String(r.at ?? ""),
      file: String(r.file ?? `hub:${String(r.branch ?? "")}`),
    }));
    return { landings };
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    return { landings: [], landingsError: e.message };
  }
}

export function collectFacts({
  main,
  env = process.env,
  now = Date.now(),
  journal,
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  /** the landing journal (the tests'); default the project's, through the store */
  journal?: Pick<Journal, "list">;
}): Facts {
  const at: Reading = { main, loops: join(main, ".loops"), env, now };
  const dockerUp = engineUp(env);
  const migrating = migratesCutOff(at.loops);
  const worktrees = worktreeFacts(at, { dockerUp, migrating });
  const names = new Set(worktrees.map((w) => w.name));
  const slots = slotLocks(at.loops, names);
  const { dispatcher, locks: dispatch } = dispatcherFacts(main);
  const markers = migrateLocks(at.loops, migrating, names);
  const dispatchIntent = readIntent(main);
  const recover = readRecoverLock(main);
  const locks = [...slots, ...dispatch, ...markers, ...backlogLocks(at), ...leaseLocks(at)];
  const down = readDownRecord(main);
  const testDb = testDbFacts(env, dockerUp);
  const managed = managedSessions(main, env);
  return {
    ...landingFacts(at, journal),
    worktrees,
    locks,
    dispatcher,
    dispatchIntent,
    recover,
    managed,
    docker: { running: dockerUp },
    stackStart: hasHook("stackStart", env),
    testDb,
    downRecord: down.record,
    downRecordPath: down.path,
    ...(down.error ? { downRecordError: down.error } : {}),
    disk: { freeGb: freeGb(main, env), minGb: minFreeGb(env.RISA_MIN_FREE_GB) },
  };
}

function main() {
  const argv = process.argv.slice(2);
  let mainDir = "";
  let mode = "text";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--main") mainDir = argv[++i] ?? "";
    else if (a === "--json") mode = "json";
    else if (a === "--facts") mode = "facts";
    else if (a === "--text") mode = "text";
    else {
      console.error(`inventory-facts: unknown argument ${a} (--main DIR, --json, --facts, --text)`);
      process.exit(2);
    }
  }
  if (!mainDir) mainDir = process.env.RISA_MAIN ?? "";
  if (!mainDir) {
    const here = dirname(fileURLToPath(import.meta.url));
    mainDir = execFileSync("git", ["-C", here, "worktree", "list", "--porcelain"], { encoding: "utf8" })
      .split("\n")[0]
      .replace(/^worktree /, "");
  }
  const facts = collectFacts({ main: mainDir });
  if (mode === "facts") console.log(JSON.stringify(facts, null, 2));
  else if (mode === "json") console.log(JSON.stringify(inventory(facts), null, 2));
  else console.log(formatInventory(inventory(facts)));
}

if (isMain(import.meta.url)) main();
