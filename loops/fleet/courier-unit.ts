// The courier's service unit (realtime-chat-courier-1): one a machine, on launchd or systemd, which runs
// `<this release's bin/risa> courier run` and is started again whatever its exit. The watchdog makes sure of it from
// each project's release, and the newest wins. `risa courier off` removes it and leaves a mark, which keeps
// it away until `on`.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { serviceHost } from "../config/host.ts";
import { HUB_VAR, MACHINE_DIR, loadMachineConfig, repoEntry } from "../config/machine.ts";
import { withLock } from "../shared/lock.ts";
import { releaseOf } from "../shared/this-release.ts";
import { versionBelow } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { watchdogJobPath } from "./autostart.ts";
import type { Kind } from "./autostart.ts";
import { PROCESS_TYPE, execWord, risaBin, unitText, unitWord, xml } from "./unit-words.ts";

/** One name for the machine: a project's own would start a courier for each project. */
export const COURIER_LABEL = "com.risa.courier";
/** The variable in the unit that says which release wrote it. */
const RELEASE_VAR = "RISA_COURIER_RELEASE";
/** The running release's loops/, whose bin/risa the unit runs. */
const HERE = dirname(import.meta.dirname);
/** Seconds between an exit and the next start, and those a stop may take: more than a take's own limit. */
const RESTART_SECS = 5;
const STOP_SECS = 30;
/** How long one release waits for another's change of the unit. */
const LOCK_WAIT_MS = 60_000;

const homeOf = (env: NodeJS.ProcessEnv) => join(env.HOME || homedir(), MACHINE_DIR);
export const courierLog = (env: NodeJS.ProcessEnv = process.env) => join(homeOf(env), "courier.log");
const offMark = (env: NodeJS.ProcessEnv) => join(homeOf(env), "courier.off");
/** Whether the user turned the courier off here. */
export const courierOff = (env: NodeJS.ProcessEnv = process.env) => existsSync(offMark(env));

export type CourierUnit = { home: string; path: string; release: string; tool?: string };

/** The unit's text for a host kind. Pure. */
export function render(kind: Kind, { home, path, release, tool = HERE }: CourierUnit): string {
  const log = join(home, "courier.log");
  const bin = risaBin(tool);
  if (kind === "launchd") {
    const s = (v: string) => `<string>${xml(v)}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(COURIER_LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[bin, "courier", "run"].map(s).join("\n    ")}
  </array>
  <key>WorkingDirectory</key>
  ${s(home)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${s(path)}
    <key>${RELEASE_VAR}</key>
    ${s(release)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>${RESTART_SECS}</integer>
  <key>ExitTimeOut</key>
  <integer>${STOP_SECS}</integer>
  <key>LimitLoadToSessionType</key>
  ${s("Aqua")}
  <key>ProcessType</key>
  ${s(PROCESS_TYPE)}
  <key>StandardOutPath</key>
  ${s(log)}
  <key>StandardErrorPath</key>
  ${s(log)}
</dict>
</plist>
`;
  }
  const logText = unitText(log);
  return `[Unit]
Description=${COURIER_LABEL}: phone chat's courier
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${unitText(home)}
Environment=${unitText(unitWord(`PATH=${path}`))}
Environment=${RELEASE_VAR}=${release}
ExecStart=${execWord(bin)} courier run
Restart=always
RestartSec=${RESTART_SECS}
TimeoutStopSec=${STOP_SECS}
StandardOutput=append:${logText}
StandardError=append:${logText}

[Install]
WantedBy=default.target
`;
}

/** The release a unit's TEXT was written by, or null. Pure. */
const releaseIn = (text: string): string | null =>
  new RegExp(`${RELEASE_VAR}(?:=|</key>\\s*<string>)([\\w.+-]+)`).exec(text)?.[1] ?? null;

export type CourierState = {
  /** The unit's file; null: none is installed. */
  file: string | null;
  release: string | null;
  loaded: boolean;
  pid: number | null;
  off: boolean;
};

/** The unit as it is on this machine. Throws where the platform has no service host. */
export function courierState(env: NodeJS.ProcessEnv = process.env): CourierState {
  const host = serviceHost(env);
  const file = host.fileOf(COURIER_LABEL, true);
  const text = existsSync(file) ? readFileSync(file, "utf8") : null;
  const loaded = host.loaded(COURIER_LABEL);
  return {
    file: text === null ? null : file,
    release: text === null ? null : releaseIn(text),
    loaded,
    pid: loaded ? host.pidOf(COURIER_LABEL) : null,
    off: courierOff(env),
  };
}

export type CourierEnsured = {
  did: "off" | "no-hub" | "not-configured" | "running" | "started" | "replaced" | "failed";
  message?: string;
};

/**
 * Makes sure this machine's courier runs, from this release or a newer one. MAIN: the project whose watchdog asks,
 * which must be the machine config's; none: the user asks. Never throws: a fault is `failed`.
 */
export function ensureCourier({
  main,
  env = process.env,
  release = releaseOf(),
  tool = HERE,
}: {
  main?: string;
  env?: NodeJS.ProcessEnv;
  release?: string | null;
  tool?: string;
}): CourierEnsured {
  try {
    if (env.RISA_COURIER === "off" || courierOff(env)) return { did: "off" };
    if (!hubEnv(env)[HUB_VAR]) return { did: "no-hub" };
    if (main !== undefined && !repoEntry(loadMachineConfig({ env }), main)) return { did: "not-configured" };
    if (!release) return { did: "failed", message: "this copy's package.json names no version" };
    const home = homeOf(env);
    mkdirSync(home, { recursive: true });
    return withLock(join(home, "courier-unit.lock"), () => install({ home, release, tool }, env), {
      what: "the courier's unit",
      waitMs: LOCK_WAIT_MS,
    });
  } catch (e) {
    return { did: "failed", message: e instanceof Error ? e.message : String(e) };
  }
}

/** Under the lock: the unit written where it is missing or older, and loaded. */
function install({ home, release, tool }: Omit<CourierUnit, "path">, env: NodeJS.ProcessEnv): CourierEnsured {
  if (courierOff(env)) return { did: "off" };
  const host = serviceHost(env);
  const now = courierState(env);
  const older = now.release === null || versionBelow(now.release, release);
  if (now.loaded && !older) return { did: "running" };
  if (older) {
    const file = host.fileOf(COURIER_LABEL, true);
    const text = render(host.kind, { home, path: watchdogJobPath(env).path, release, tool });
    // Its process ends before the new one starts: it settles the takes under way.
    if (now.loaded) host.unload(COURIER_LABEL);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
  }
  const r = host.load(COURIER_LABEL, true);
  if (!r.ok) return { did: "failed", message: r.out };
  return { did: now.file && older ? "replaced" : "started" };
}

/** Stops the courier, removes its unit and keeps it away until courierOn. */
export function turnCourierOff(env: NodeJS.ProcessEnv = process.env): void {
  const home = homeOf(env);
  mkdirSync(home, { recursive: true });
  // The mark first: a watchdog's run beside this one then brings nothing back.
  writeFileSync(offMark(env), "");
  withLock(
    join(home, "courier-unit.lock"),
    () => {
      const host = serviceHost(env);
      const file = host.fileOf(COURIER_LABEL, true);
      if (!existsSync(file) && !host.loaded(COURIER_LABEL)) return;
      host.unload(COURIER_LABEL);
      rmSync(file, { force: true });
      const r = host.forget(COURIER_LABEL);
      if (!r.ok) throw new Error(r.out);
    },
    { what: "the courier's unit", waitMs: LOCK_WAIT_MS },
  );
}

/** Drops the mark and starts the courier. */
export function turnCourierOn(env: NodeJS.ProcessEnv = process.env): CourierEnsured {
  rmSync(offMark(env), { force: true });
  return ensureCourier({ env });
}
