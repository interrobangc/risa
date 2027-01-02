// Starting the state tender (state-tender): the watchdog's run makes sure this machine has
// one tender, from the newest release a configured project runs.
//
// - ensureTender({ main, entry, env, holder, spawn, kill, release, now, sleep }): what it did, as
//   { did, pid?, message? }: `off` (RISA_STATE_TENDER=off), `no-hub` (no hub URL, as hubEnv
//   resolves it), `not-configured` (MAIN is not a repo's main checkout in the machine config,
//   compared as resolved paths; no machine config too), `running` (the lock's live holder is
//   on this release or a newer one, by versionBelow), `replaced` (a live holder on an older
//   release: SIGTERM, wait up to STOP_WAIT_MS for the lock to go, then start), `waiting` (the older one
//   still holds the lock then, in a long scan: a detached shell waits up to LATE_WAIT_S more for its process
//   to end and starts this release's, RISA-5047) or `started`.
//   The start is `node ENTRY run` (the tender's front, which the caller names), detached, its output
//   appended to `~/.risa/state-tender.log`, unref'd. It never throws: an error is `failed`
//   with its message.
import { spawn as spawnChild } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { versionBelow } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { HUB_VAR, MACHINE_DIR, loadMachineConfig, repoEntry } from "../config/machine.ts";
import { lockHolder } from "../shared/pid-lock.ts";
import { releaseOf } from "../shared/this-release.ts";
import { LOCK_FILE } from "./seat-beat-mark.ts";
import { LOG_FILE } from "./state-tender.ts";

/** How long an older tender gets to remove its lock after SIGTERM. */
export const STOP_WAIT_MS = 5000;
/** How long the start left behind waits for a slower one: less than the watchdog's 300 s between runs, so two never pile up. */
export const LATE_WAIT_S = 240;
/** Waits for the pid $1 to end, up to $2 s, then becomes the rest of its words; one that never ends starts nothing. */
const LATE_START =
  'for _ in $(seq 1 "$2"); do kill -0 "$1" 2>/dev/null || { shift 2; exec "$@"; }; sleep 1; done; echo "state tender: the older one (pid $1) did not end in $2 s: none started"';

export type Ensured = {
  did: "off" | "no-hub" | "not-configured" | "running" | "replaced" | "waiting" | "started" | "failed";
  pid?: number | null;
  message?: string;
};

type EnsureOpts = {
  main: string;
  /** The file of the tender's front, run as `node ENTRY run`: outside fleet, so its caller names it. */
  entry: string;
  env?: Record<string, string | undefined>;
  /** The lock's live holder (lockHolder of `~/.risa/state-tender.lock`). */
  holder?: () => { pid: number; release: string | null } | null;
  spawn?: typeof spawnChild;
  kill?: (pid: number, signal: NodeJS.Signals) => any;
  release?: string | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<any>;
};

/** Make sure this machine's tender runs. Never throws. */
export async function ensureTender({
  main,
  entry,
  env = process.env,
  holder,
  spawn = spawnChild,
  kill = (pid, signal) => process.kill(pid, signal),
  release = releaseOf(),
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}: EnsureOpts): Promise<Ensured> {
  try {
    if (env.RISA_STATE_TENDER === "off") return { did: "off" };
    if (!hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR]) return { did: "no-hub" };
    if (!repoEntry(loadMachineConfig({ env }), main)) return { did: "not-configured" };
    const dir = join(env.HOME || homedir(), MACHINE_DIR);
    const held = holder ?? (() => lockHolder(join(dir, LOCK_FILE)));
    const h = held();
    let did: "started" | "replaced" | "waiting" = "started";
    let words = [process.execPath, entry, "run"];
    if (h) {
      if (!release || !versionBelow(h.release, release)) return { did: "running", pid: h.pid };
      kill(h.pid, "SIGTERM");
      const until = now() + STOP_WAIT_MS;
      while (held() && now() < until) await sleep(100);
      did = "replaced";
      if (held()) {
        did = "waiting";
        words = ["bash", "-c", LATE_START, "state-tender-late", String(h.pid), String(LATE_WAIT_S), ...words];
      }
    }
    mkdirSync(dir, { recursive: true });
    const out = openSync(join(dir, LOG_FILE), "a");
    try {
      const child = spawn(words[0]!, words.slice(1), {
        detached: true,
        stdio: ["ignore", out, out],
        env: env as NodeJS.ProcessEnv,
      });
      child.on?.("error", () => {});
      child.unref?.();
      return { did, pid: child.pid ?? null };
    } finally {
      closeSync(out);
    }
  } catch (e) {
    return { did: "failed", message: e instanceof Error ? e.message : String(e) };
  }
}
