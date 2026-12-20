// autostart install|remove (autostart.ts's main loads this on demand): write the
// watchdog's job and the dispatcher's service unit and load them, or unload and delete
// them. install replaces a loose dispatcher through `dispatch --restart`, but never
// restarts one the unit already runs (a relink reruns install on every release); remove
// stops the unit's dispatcher on purpose, then restarts it loose.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { toolCmd } from "../config/config.ts";
import { pinTarget } from "../landing/pin.ts";
import { ownCall } from "../sessions/hand-over.ts";
import * as dispatcherService from "./dispatcher-service.ts";
// lock-holder.ts, not state.ts: state.ts reaches the whole dispatcher and the front door (RISA-4173)
import { lockHolder, pathsOf, readStateFile, stopHolder, updateStateFile } from "./lock-holder.ts";
import { HERE, INTERVAL_SECS, LABEL, render, watchdogJobPath, where } from "./autostart.ts";

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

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
  const pin = pinTarget({ toolRoot: dirname(HERE), cwd: main, env });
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
async function installService(main: string, env: NodeJS.ProcessEnv) {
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
  const stopped = () => readStateFile<{ stopped?: { by?: string } | null }>(p.state).stopped?.by === "--stop";
  // `down --stay` with no stop mark: a loaded unit would start at the next login anyway
  if (holder === null && existsSync(join(p.loops, ".stay-down.json")) && !stopped()) markStayDown(p.state);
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

export async function install(main: string, env: NodeJS.ProcessEnv = process.env) {
  const w = where(env);
  const { path, missing } = watchdogJobPath(env);
  const texts = render(w.kind, { main, path });
  mkdirSync(w.dir, { recursive: true });
  const unchanged = w.files.every((f, i) => same(f, texts[i]));
  w.files.forEach((f, i) => {
    if (same(f, texts[i])) return;
    writeFileSync(`${f}.tmp`, texts[i]);
    renameSync(`${f}.tmp`, f);
  });
  if (w.loaded(LABEL)) w.unload(LABEL);
  const r = w.load(LABEL);
  if (!r.ok) throw new Error(`autostart: ${r.out}`);
  console.log(
    `${unchanged ? "Reloaded" : "Installed"} ${w.files.join(" and ")}: the watchdog runs at login and every ${INTERVAL_SECS / 60} minutes, from ${main}.`,
  );
  if (w.kind === "systemd")
    console.log(
      "The timer stops when you log out: loginctl enable-linger $USER keeps it running after logout (and starts it at boot).",
    );
  if (missing.length)
    console.log(
      `Not found on this PATH, so not on the job's: ${missing.join(", ")} (${toolCmd.prd} autostart status)`,
    );
  console.log(
    `${toolCmd.prd} down --stay keeps everything down; ${toolCmd.prd} autostart remove uninstalls it.`,
  );
  await installService(main, env);
}

export async function remove(main: string, env: NodeJS.ProcessEnv = process.env) {
  const w = where(env);
  const was = w.loaded(LABEL);
  const had = w.files.some((f) => existsSync(f));
  // installed but not loaded still unloads, to drop what enable left (RISA-4160)
  if (had || was) w.unload(LABEL);
  for (const f of w.files) {
    rmSync(f, { force: true });
    rmSync(`${f}.tmp`, { force: true });
  }
  // systemd keeps a deleted unit loaded until a daemon-reload (RISA-1468); not fatal.
  const forgot = had || was ? w.forget(LABEL) : { ok: true, out: "" };
  console.log(
    had || was
      ? `Removed the watchdog's ${w.what} (${w.files.join(", ")}).`
      : `No watchdog ${w.what} ${w.kind === "launchd" ? "was" : "were"} installed.`,
  );
  if (!forgot.ok) console.log(`  ${forgot.out}`);
  await removeService(main, env);
}

/** The dispatcher service's part of remove: stop its dispatcher on purpose first, remove the unit, then start a loose one. */
async function removeService(main: string, env: NodeJS.ProcessEnv) {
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
