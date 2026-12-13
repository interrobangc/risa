// The dispatcher's runs (moved from loops/dispatch.mjs): the end hook, the home and
// fleet loaders, the subprocess wrapper every command a tick runs goes through, the
// backlog call, and ending a session.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { OVERFLOW, PGID_LINE, TIMED_OUT, groupAlive, killGroupNow } from "../shared/run-group.mjs";
import { configPath, inboxStore, loadConfig } from "../config/config.mjs";
import { isMain } from "../shared/is-main.mjs";
import { isHeadless } from "../sessions/headless.mjs";
import { HERE, RUN_TIMEOUT_MS } from "./base.ts";
import type { pathsOf } from "./state.ts";

/** The end hook a running dispatcher sets (RISA-1037): main's own rejection reaches it too. */
let onEnd: ((why: string) => void) | null = null;

/** Sets the end hook (main, once its stop mark is ready). */
export const setOnEnd = (fn: ((why: string) => void) | null) => {
  onEnd = fn;
};

/** The end hook main set, or null before it did. */
export const endHook = () => onEnd;

/** home.mjs, when the project has `inbox` (main loads it); null: no homes. */
export let homeModule: typeof import("../fleet/home.mjs") | null = null;

/** fleet-digest.mjs, loaded with home.mjs; null: no digest. */
export let fleetModule: FleetDigest | null = null;

export type FleetDigest = Pick<
  typeof import("../fleet/fleet-digest.mjs"),
  "digestOf" | "digestStep" | "charterOf" | "targetOf"
> & { answersStep?: typeof import("../fleet/fleet-asks.mjs").answersStep } & Partial<
    Pick<typeof import("../fleet/fleet-digest.mjs"), "digestBuilds">
  > &
  Partial<Pick<typeof import("../fleet/fleet-overlay.mjs"), "applyRanks" | "ranksNow">> &
  Partial<Pick<typeof import("../fleet/fleet-budget.mjs"), "applyBudget" | "budgetsNow" | "digestsNow">> &
  Partial<
    Pick<
      typeof import("../fleet/fleet-machine.mjs"),
      "machineStep" | "machineRecordOf" | "runningLanes" | "machinesNow"
    >
  > &
  Partial<Pick<typeof import("./ready.mjs"), "readyAll" | "readinessOf">> &
  Partial<
    Pick<
      typeof import("../fleet/fleet-claims.mjs"),
      | "applyClaims"
      | "claimsNow"
      | "claimIn"
      | "renewIn"
      | "landIn"
      | "dropIn"
      | "homeStep"
      | "laneStep"
      | "runningHere"
    >
  > &
  Partial<Pick<typeof import("../store/live-backend.mjs"), "liveBackend">> &
  Partial<Pick<typeof import("../fleet/fleet-queue.mjs"), "awayFacts" | "placeTick" | "queueNow" | "hereOf">>;

/** The config file's stat when loadHome last read it ("" before any read, null: none there). */
let homeSeen: string | null = "";

/** The stamp loadHome last told a failed config load at (undefined: none told). */
let homeFailTold: string | null | undefined;

/** The config file's inode, size and mtime: what refreshHome compares (RISA-1083); null: no file. */
export function configStamp(env = process.env) {
  try {
    const st = statSync(configPath(env));
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch (e) {
    // fallback: no config file there
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`run.ts: couldn't stat the config file: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/**
 * Loads home.mjs for a project whose config has `inbox`; else null, loading nothing new
 * and dropping a module an earlier read loaded. A config that doesn't load keeps what
 * was there (a write in progress is no move) and is read again next time.
 */
export async function loadHome(env = process.env) {
  const seen = configStamp(env);
  let gated;
  try {
    gated = Boolean(inboxStore(loadConfig({ env }).config));
  } catch (e) {
    // fallback: keep the last gate; read again next tick, told once per stamp (RISA-3460)
    if (homeFailTold !== seen)
      console.error(
        `run.ts: the config ${configPath(env)} didn't load: ${e instanceof Error ? e.message : String(e)}`,
      );
    homeFailTold = seen;
    homeSeen = "";
    return homeModule;
  }
  homeFailTold = undefined;
  homeSeen = seen;
  homeModule = gated ? await import("../fleet/home.mjs") : null;
  // A copy of loops/ without the digest's module runs without the digest (and without
  // the answers' module, without the answers step).
  fleetModule = gated ? await loadFleet() : null;
  return homeModule;
}

/**
 * LOAD's module, or null when the module NAME (its file name) isn't there (ERR_MODULE_NOT_FOUND on it, a copy
 * of loops/ without it); any other failure (a syntax error in it, a missing import of its
 * own) throws (RISA-3460).
 */
export async function optionalImport<T>(load: () => Promise<T>, name: string): Promise<T | null> {
  try {
    return await load();
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { url?: string };
    const missing = err?.url ?? /Cannot find module '([^']+)'/.exec(String(err?.message))?.[1] ?? "";
    if (err?.code === "ERR_MODULE_NOT_FOUND" && missing.endsWith(`/${name}`)) return null;
    throw e;
  }
}

/** The digest's module with the answers step beside it; null without the digest's. */
async function loadFleet() {
  const digest = await optionalImport(() => import("../fleet/fleet-digest.mjs"), "fleet-digest.mjs");
  if (!digest) return null;
  const answers = await optionalImport(() => import("../fleet/fleet-asks.mjs"), "fleet-asks.mjs");
  const overlay = await optionalImport(() => import("../fleet/fleet-overlay.mjs"), "fleet-overlay.mjs");
  const budget = await optionalImport(() => import("../fleet/fleet-budget.mjs"), "fleet-budget.mjs");
  const machine = await optionalImport(() => import("../fleet/fleet-machine.mjs"), "fleet-machine.mjs");
  const ready = machine ? await optionalImport(() => import("./ready.mjs"), "ready.mjs") : null;
  const claims = await optionalImport(() => import("../fleet/fleet-claims.mjs"), "fleet-claims.mjs");
  const live = claims
    ? await optionalImport(() => import("../store/live-backend.mjs"), "live-backend.mjs")
    : null;
  const queue = await optionalImport(() => import("../fleet/fleet-queue.mjs"), "fleet-queue.mjs");
  return {
    ...digest,
    ...(answers ? { answersStep: answers.answersStep } : {}),
    ...(overlay ? { applyRanks: overlay.applyRanks, ranksNow: overlay.ranksNow } : {}),
    ...(budget
      ? { applyBudget: budget.applyBudget, budgetsNow: budget.budgetsNow, digestsNow: budget.digestsNow }
      : {}),
    ...(machine && ready
      ? {
          readyAll: ready.readyAll,
          readinessOf: ready.readinessOf,
          machineStep: machine.machineStep,
          machineRecordOf: machine.machineRecordOf,
          runningLanes: machine.runningLanes,
          machinesNow: machine.machinesNow,
        }
      : {}),
    ...(claims
      ? {
          applyClaims: claims.applyClaims,
          claimsNow: claims.claimsNow,
          claimIn: claims.claimIn,
          renewIn: claims.renewIn,
          landIn: claims.landIn,
          dropIn: claims.dropIn,
          homeStep: claims.homeStep,
          laneStep: claims.laneStep,
          runningHere: claims.runningHere,
        }
      : {}),
    ...(live ? { liveBackend: live.liveBackend } : {}),
    ...(queue
      ? {
          awayFacts: queue.awayFacts,
          placeTick: queue.placeTick,
          queueNow: queue.queueNow,
          hereOf: queue.hereOf,
        }
      : {}),
  };
}

/**
 * Between ticks (RISA-1083): the home module for the config as it is now. A config
 * file whose stat is unchanged since loadHome's read is not read again (one stat, no
 * fetch); a changed one is loaded again (LOAD: loadHome), so a project moved to an
 * inbox store (`backlog inbox to-repo`, then the pickup) is home-gated from the next
 * tick, and one whose `inbox` group went is no longer, with no restart.
 */
export async function refreshHome(env = process.env, load = loadHome) {
  if (homeSeen !== "" && configStamp(env) === homeSeen) return homeModule;
  return load(env);
}

export const nowOf = (env = process.env) => {
  if (env.RISA_CLOCK_FILE) {
    const s = Number(readFileSync(env.RISA_CLOCK_FILE, "utf8").trim());
    if (Number.isFinite(s)) return s * 1000;
  }
  return Date.now();
};

/** A tick's limit for a command: RISA_DISPATCH_RUN_SECS, else RUN_TIMEOUT_MS. */
export const runLimit = (env = process.env) =>
  Number(env.RISA_DISPATCH_RUN_SECS) > 0 ? Number(env.RISA_DISPATCH_RUN_SECS) * 1000 : RUN_TIMEOUT_MS;

/** The wrapper run() starts each command under: its own process group, its limit kept. */
const RUN_GROUP = join(HERE, "shared/run-group.mjs");
/** How long past a command's limit the wrapper itself may take before it is killed too. */
const RUN_GROUP_GRACE_MS = 10_000;
/** The most a command may print on stdout or on stderr (spawnSync's old default buffer). */
export const RUN_OUTPUT_CAP = 1024 * 1024;

/** Kills group PGID and waits (at most 2 s) until none of it is left. */
const killGroupSync = (pgid: number) => {
  killGroupNow(pgid);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + 2000; groupAlive(pgid) && Date.now() < until;) Atomics.wait(nap, 0, 0, 10);
};

/**
 * CMD ARGS, bounded (RISA-1094): one past its limit (opts.timeout, else runLimit) is killed
 * (SIGKILL, so one that ignores TERM goes too) and reads as failed, code null, its err the
 * limit; a caller's failure path handles it as any other failure, never as empty output.
 * It runs under shared/run-group.mjs (RISA-1098), in a process group of its own, so the kill takes
 * the shells and installs under it too, and they are gone before this returns; one that ends
 * in time comes back as before, its output and exit code (or signal) its own. Output past
 * RUN_OUTPUT_CAP on either stream is killed the same way and reads as failed, never as
 * complete. A wrapper that died without ending the group (killed from outside, or past the
 * grace) has the group killed here, by the pgid its first stderr line names.
 */
export const run = (cmd: string, args: string[], opts: Record<string, any> = {}) => {
  const timeout = opts.timeout ?? runLimit();
  const r = spawnSync(process.execPath, [RUN_GROUP, String(timeout), String(RUN_OUTPUT_CAP), cmd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    killSignal: "SIGKILL",
    // Room past the cap for the wrapper's own lines: the wrapper's cap is always reached first.
    maxBuffer: RUN_OUTPUT_CAP + 64 * 1024,
    ...opts,
    timeout: timeout + RUN_GROUP_GRACE_MS,
  });
  const out = String(r.stdout ?? "").trim();
  const raw = String(r.stderr ?? "");
  const pgid = Number(PGID_LINE.exec(raw)?.[1] ?? 0);
  const err = raw.replace(PGID_LINE, "").trim();
  // The wrapper didn't end on its own terms: whatever is left of the group goes now.
  if (pgid && r.status === null) killGroupSync(pgid);
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT" || (r.status === 124 && err.endsWith(TIMED_OUT)))
    return { ok: false, code: null, out, err: `timed out after ${timeout / 1000}s (killed)`, timedOut: true };
  if (code === "ENOBUFS" || (r.status === 125 && err.endsWith(OVERFLOW)))
    return {
      ok: false,
      code: null,
      out,
      err: `output passed ${RUN_OUTPUT_CAP / 1024 / 1024} MiB (killed)`,
      timedOut: false,
    };
  if (r.error) return { ok: false, code: null, out, err: `${r.error.message} (killed)`, timedOut: false };
  return { ok: r.status === 0, code: r.status, out, err, timedOut: false };
};

export const backlog = (main: string, args: string[]) =>
  run("node", [join(HERE, "../backlog/backlog.mjs"), ...args], { cwd: main });

/** The names of G's headless records (session.sh --headless writes `headless`, RISA-438). */
export const headlessNames = (g: { records: { name: string; record: Record<string, any> }[] }) =>
  new Set(g.records.filter((r) => isHeadless(r.record)).map((r) => r.name));

/**
 * Ends session NAME and says how, for the log line: a headless one (RISA-438) through
 * `headless.mjs stop <name>` (its daemon's `claude stop <bgId>`; it writes `ended`), never
 * a signal to its pid; any other one's PID gets SIGNAL.
 */
export function endSession(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  s: { name: string; pid: number; headless: boolean; signal: "SIGTERM" | "SIGKILL" },
) {
  if (s.headless) {
    const r = run("node", [join(HERE, "sessions", "headless.mjs"), "stop", s.name], {
      cwd: p.main,
      env: { ...env, RISA_SESSIONS_DIR: p.sessions },
    });
    return r.ok
      ? "headless stop"
      : `headless stop failed (${(r.err || r.out).split("\n").pop() || `exit ${r.code ?? "timeout"}`})`;
  }
  const word = s.signal === "SIGTERM" ? "TERM" : "KILL";
  try {
    process.kill(s.pid, s.signal);
    return word;
  } catch (e) {
    return `${word} failed (${(e as NodeJS.ErrnoException).code ?? e})`;
  }
}

/**
 * `node run.ts --tab -- CMD [ARGS...]`: a tab opener run under the dispatcher's own limit
 * (runLimit, RISA-2142), for the openers outside a tick (rotate.sh). Its output is passed on;
 * one past the limit (a hung osascript: an iTerm dialog) is killed, a line says so, and it
 * exits 124, so the caller gives up rather than wait with the old session alive.
 */
export function tabCli(args: string[], env = process.env) {
  const at = args.indexOf("--");
  if (args[0] !== "--tab" || at < 0 || !args[at + 1]) {
    console.error("run.ts: usage: run.ts --tab -- <command> [args...]");
    return 2;
  }
  const limit = runLimit(env);
  const r = run(args[at + 1], args.slice(at + 2), { env, timeout: limit });
  if (r.out) console.log(r.out);
  if (r.timedOut) {
    console.error(
      `the tab opener hung past ${limit / 1000}s and was killed; no tab opened (dismiss any iTerm dialog or restart iTerm2)`,
    );
    return 124;
  }
  if (r.err) console.error(r.err);
  return r.code ?? 1;
}

/**
 * `node run.ts --tabs-hung <main> <why>`: an opener outside a tick whose tab iTerm2 didn't answer
 * (exit 124: rotate.sh, prd.sh hotfix --open; RISA-2298) marks the host hung in MAIN's
 * `.loops`, posting the one notice (tick-steps.ts markTabsHung, RISA-2142's mark): the
 * dispatcher's tab opens then wait for its probe. Already marked: nothing. Its line goes to
 * stderr; it never fails its caller over the mark (exit 0).
 */
export async function tabsHungCli(args: string[], env = process.env) {
  const [main, why] = args;
  if (!main || !why) {
    console.error("run.ts: usage: run.ts --tabs-hung <main> <why>");
    return 2;
  }
  try {
    // Loaded here, not at the top: tick-steps.ts imports this file.
    const [{ markTabsHung }, { pathsOf: paths }] = await Promise.all([
      import("./tick-steps.ts"),
      import("./state.ts"),
    ]);
    markTabsHung(paths(main, env), { now: Date.now(), why, session: env.RISA_SESSION || "risa" }, (l) =>
      console.error(l),
    );
  } catch (e) {
    console.error(`tabs: couldn't mark iTerm hung (${e instanceof Error ? e.message : String(e)})`);
  }
  return 0;
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  // Not a top-level await: tick-steps.ts imports this module, which must finish first.
  if (args[0] === "--tabs-hung") void tabsHungCli(args.slice(1)).then((c) => (process.exitCode = c));
  else process.exit(tabCli(args));
}
