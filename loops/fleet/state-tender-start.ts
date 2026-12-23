// Starting the state tender (state-tender): the watchdog's run makes sure this machine has
// one tender (its front, loops/commands/state-tender.ts), from the newest release a configured project runs.
//
// - ensureTender({ main, env, holder, spawn, kill, release, now, sleep }): what it did, as
//   { did, pid?, message? }: `off` (RISA_STATE_TENDER=off), `no-hub` (no hub URL, as hubEnv
//   resolves it), `not-configured` (MAIN is not a repo's main checkout in the machine config,
//   compared as resolved paths; no machine config too), `running` (the lock's live holder is
//   on this release or a newer one, by versionBelow), `replaced` (a live holder on an older
//   release: SIGTERM, wait up to STOP_WAIT_MS for the lock to go, then start) or `started`.
//   The start is `node <this release>/loops/commands/state-tender.ts run`, detached, its output
//   appended to `~/.risa/state-tender.log`, unref'd. It never throws: an error is `failed`
//   with its message.
import { spawn as spawnChild } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { versionBelow } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { HUB_VAR, MACHINE_DIR, loadMachineConfig, repoEntry } from "../config/machine.ts";
import { lockHolder } from "../shared/pid-lock.ts";
import { releaseOf } from "../shared/this-release.ts";
import { LOCK_FILE, LOG_FILE } from "./state-tender.ts";

/** How long an older tender gets to remove its lock after SIGTERM. */
export const STOP_WAIT_MS = 5000;
/** The tender's front in this release: the one command fleet names. */
export const TENDER_ENTRY = fileURLToPath(new URL("../commands/state-tender.ts", import.meta.url));

export type Ensured = {
  did: "off" | "no-hub" | "not-configured" | "running" | "replaced" | "started" | "failed";
  pid?: number | null;
  message?: string;
};

type EnsureOpts = {
  main: string;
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
    let did: "started" | "replaced" = "started";
    if (h) {
      if (!release || !versionBelow(h.release, release)) return { did: "running", pid: h.pid };
      kill(h.pid, "SIGTERM");
      const until = now() + STOP_WAIT_MS;
      while (held() && now() < until) await sleep(100);
      if (held())
        return {
          did: "failed",
          message: `the older state tender (pid ${h.pid}, ${h.release ?? "unknown release"}) still holds its lock ${STOP_WAIT_MS / 1000} s after SIGTERM`,
        };
      did = "replaced";
    }
    mkdirSync(dir, { recursive: true });
    const out = openSync(join(dir, LOG_FILE), "a");
    try {
      const child = spawn(process.execPath, [TENDER_ENTRY, "run"], {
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
