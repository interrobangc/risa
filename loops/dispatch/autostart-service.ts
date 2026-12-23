// The dispatcher's own service unit (dispatcher-service.ts) in `autostart install|remove|status`: what
// fleet's autostart job is handed, with the lines of what stands over the watchdog (`supervision`). install replaces a loose dispatcher through `dispatch --restart`, but
// never restarts one the unit already runs (a relink reruns install on every release); remove stops the
// unit's dispatcher on purpose, then restarts it loose.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { toolCmd } from "../config/config.ts";
import { pinTarget } from "../fleet/door.ts";
import { ownCall } from "../sessions/door.ts";
import * as dispatcherService from "./dispatcher-service.ts";
// lock-holder.ts, not state.ts: state.ts reaches the whole dispatcher and the front door (RISA-4173)
import { lockHolder, pathsOf, readStateFile, stopHolder, updateStateFile } from "./lock-holder.ts";
import { readStayDown, readWatchdogState, stayDownMark } from "./marks.ts";
import type { WatchdogState } from "./watchdog-rules.ts";

/** Whether the dispatcher's state FILE says --stop stopped it. */
const stoppedByStop = (file: string): boolean =>
  readStateFile<{ stopped?: { by?: string } | null }>(file).stopped?.by === "--stop";

/** `dispatch --restart [--every N]` in MAIN (slice 2's path: stops a loose dispatcher, starts the unit, or one loose when there is none). */
function restartDispatcher(main: string, env: NodeJS.ProcessEnv, every: number | null = null) {
  const r = spawnSync(
    "/bin/sh",
    ["-c", `${toolCmd.prd} dispatch --restart${every ? ` --every ${every}` : ""}`],
    {
      cwd: main,
      env: ownCall(env),
      stdio: "inherit",
    },
  );
  if (r.status !== 0)
    throw new Error(`autostart: ${toolCmd.prd} dispatch --restart failed (${r.status ?? r.error?.message})`);
}

/**
 * The pinned release's tag when MAIN's project pins one that can't run `dispatch --service`
 * (no dispatcher-service.ts in it; one not installed yet has none either), else null. The
 * release running is the folder above loops/; pinTarget answers none for it or a checkout.
 */
function pinCantServe(main: string, env: NodeJS.ProcessEnv): string | null {
  const pin = pinTarget({ toolRoot: dirname(dispatcherService.HERE), cwd: main, env });
  if (pin.kind === "none" || existsSync(join(pin.root, "loops", "dispatch", "dispatcher-service.ts")))
    return null;
  return basename(pin.root);
}

/** The stop mark `--stop` leaves (main.ts's markEnd shape), so the service's start stays down for `down --stay`. */
function markStayDown(state: string) {
  updateStateFile<{ stopped?: object | null }>(state, (s) => {
    s.stopped = {
      pid: process.pid,
      stoppedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      why: `stays down: ${toolCmd.prd} down --stay`,
      by: "--stop",
    };
  });
}

/**
 * The dispatcher service's part of install: when the project's pinned release can't run it,
 * remove its unit and stop there; else write its unit, then restart only when a loose
 * dispatcher holds the lock or the unit isn't loaded and a dispatcher is wanted. A loaded unit
 * whose pid holds the lock (or with no holder) is left alone, its file changed or not.
 */
export async function install(main: string, env: NodeJS.ProcessEnv) {
  const cant = pinCantServe(main, env);
  if (cant) {
    dispatcherService.remove(env);
    console.log(
      `The pinned release ${cant} can't run the dispatcher service: no service unit, the dispatcher stays a loose process.`,
    );
    return;
  }
  const every = dispatcherService.unitEvery(env);
  const { changed, file } = dispatcherService.write(main, every ? { every } : {}, env);
  const p = pathsOf(main, env);
  const holder = lockHolder(p.lock);
  const stopped = () => stoppedByStop(p.state);
  // `down --stay` with no stop mark: a loaded unit would start at the next login anyway
  if (holder === null && stayDownMark(main) && !stopped()) markStayDown(p.state);
  const on = dispatcherService.loaded(env);
  const unitPid = on ? dispatcherService.pid(env) : null;
  const what = `${changed ? "Installed" : "Kept"} ${file}`;
  if (on && (holder === null || holder === unitPid)) {
    console.log(
      `${what}: the dispatcher service is loaded; ${changed ? "the new file takes effect at the next dispatch --restart or login" : "nothing to restart"}.`,
    );
    return;
  }
  if (!on && holder === null && stopped()) {
    dispatcherService.reload(env);
    console.log(
      `${what}: loaded; the dispatcher stays down, stopped by --stop (${toolCmd.prd} dispatch --restart starts it).`,
    );
    return;
  }
  console.log(
    `${what}: ${holder === null ? "starting" : "replacing the loose dispatcher with"} the dispatcher service.`,
  );
  restartDispatcher(main, env);
}

/** The dispatcher service's part of remove: stop its dispatcher on purpose first, remove the unit, then start a loose one. */
export async function remove(main: string, env: NodeJS.ProcessEnv) {
  const p = pathsOf(main, env);
  const holder = lockHolder(p.lock);
  const running = holder !== null && dispatcherService.loaded(env) && dispatcherService.pid(env) === holder;
  if (running && !(await stopHolder(p, holder, "autostart remove")))
    throw new Error(
      `autostart: sent TERM to the dispatcher (pid ${holder}); it hasn't exited, so its service stays`,
    );
  const every = dispatcherService.unitEvery(env);
  const had = dispatcherService.remove(env);
  console.log(had ? "Removed the dispatcher service." : "No dispatcher service was installed.");
  if (running) restartDispatcher(main, env, every);
}

/** Prints the service's lines, and the install line when it isn't running; whether it is (a deliberate --stop counts). */
export function status(main: string, env: NodeJS.ProcessEnv): boolean {
  for (const l of dispatcherService.statusLines(env)) console.log(l);
  // systemd's is-active is false after a deliberate dispatch --stop (RISA-4177)
  const service =
    dispatcherService.installed(env) &&
    (dispatcherService.loaded(env) || stoppedByStop(pathsOf(main, env).state));
  if (!service) console.log(`  not running as a service: ${toolCmd.prd} autostart install`);
  return service;
}

const unreadable = (file: string, why: string) => console.error(`autostart: reading ${file} failed: ${why}`);

/**
 * What stands over the watchdog in MAIN, for status: the stay-down mark, its last decision, its last recover,
 * and a spend limit it can't answer for. Each line only when there is something to say.
 */
export async function supervision(main: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const out: string[] = [];
  const stay = readStayDown(main, unreadable);
  if (stay)
    out.push(
      `  stay-down since ${stay.at ?? "?"}${stay.why ? ` (${stay.why})` : ""}: nothing comes back until ${toolCmd.prd} recover`,
    );
  const st = readWatchdogState<WatchdogState>(main, unreadable);
  if (st?.lastLine) out.push(`  last decision: ${st.lastLine}`);
  if (st?.lastAttempt)
    out.push(
      `  last recover: ${new Date(st.lastAttempt).toISOString()}${st.failures ? `, ${st.failures} failed in a row (backing off)` : ", succeeded"}`,
    );
  try {
    const { readUsage, usageFolder } = await import("../usage/door.ts");
    if ((await readUsage(env.RISA_USAGE_DIR || usageFolder(main), { env })).spendLimit)
      out.push(
        "  a spend limit is configured: the watchdog won't recover while limited, but only turning extra usage off in the account fully guarantees no extra spend",
      );
  } catch (e) {
    console.error(`autostart: reading the spend limit failed: ${(e as Error).message}`);
  }
  return out;
}
