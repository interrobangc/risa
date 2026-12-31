// A service unit there is one of on a machine, on launchd or systemd: it runs a command of this release's bin/risa and
// is started again whatever its exit. Each project's watchdog makes sure of it from its own release, and the newest
// wins. Turned off, it is removed and a mark keeps it away until it is turned on. The courier's (courier-unit.ts) and
// the preview server's (preview-unit.ts) are such units.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serviceHost } from "../config/host.ts";
import { type Machine, loadMachineConfig, machineHome, repoEntry } from "../config/machine.ts";
import { withLock } from "../shared/lock.ts";
import { releaseOf } from "../shared/this-release.ts";
import { versionBelow } from "../store/hub-db.ts";
import { watchdogJobPath } from "./autostart.ts";
import type { Kind } from "./autostart.ts";
import { PROCESS_TYPE, execWord, risaBin, unitText, unitWord, xml } from "./unit-words.ts";

/** The running release's loops/, whose bin/risa a unit runs. */
const HERE = dirname(import.meta.dirname);
/** Seconds between an exit and the next start. */
const RESTART_SECS = 5;
/** How long one release waits for another's change of the unit. */
const LOCK_WAIT_MS = 60_000;

export type UnitSpec = {
  /** One name for the machine: a project's own would start one for each project. */
  label: string;
  /** What bin/risa runs. */
  command: string[];
  /** What it is, as systemd shows it. */
  description: string;
  /** What a wait for its lock calls it. */
  what: string;
  /** The variable in the unit that says which release wrote it. */
  releaseVar: string;
  /** Its files in Risa's home: the lock on a change of it, the mark that keeps it off, its log. */
  lock: string;
  offMark: string;
  log: string;
  /** Seconds a stop may take. */
  stopSecs: number;
};

/** VARS: more variables for its process. */
export type UnitText = {
  home: string;
  path: string;
  release: string;
  tool?: string;
  vars?: Record<string, string>;
};

export type UnitState = {
  /** The unit's file; null: none is installed. */
  file: string | null;
  release: string | null;
  loaded: boolean;
  pid: number | null;
  off: boolean;
};

export type UnitAsk = { main?: string; env?: NodeJS.ProcessEnv; release?: string | null; tool?: string };

export type UnitEnsured<Refusal extends string = never> = {
  did: "off" | "not-configured" | "running" | "started" | "replaced" | "failed" | Refusal;
  message?: string;
};

export function machineUnit(spec: UnitSpec) {
  const { label, command, releaseVar } = spec;
  const markOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), spec.offMark);
  /** Whether the user turned it off here. */
  const isOff = (env: NodeJS.ProcessEnv = process.env) => existsSync(markOf(env));
  const locked = <T>(env: NodeJS.ProcessEnv, change: () => T): T =>
    withLock(join(machineHome(env), spec.lock), change, { what: spec.what, waitMs: LOCK_WAIT_MS });

  /** The unit's text for a host kind. Pure. */
  function render(kind: Kind, { home, path, release, tool = HERE, vars = {} }: UnitText): string {
    const log = join(home, spec.log);
    const bin = risaBin(tool);
    if (kind === "launchd") {
      const s = (v: string) => `<string>${xml(v)}</string>`;
      const env = Object.entries({ PATH: path, [releaseVar]: release, ...vars });
      return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(label)}
  <key>ProgramArguments</key>
  <array>
    ${[bin, ...command].map(s).join("\n    ")}
  </array>
  <key>WorkingDirectory</key>
  ${s(home)}
  <key>EnvironmentVariables</key>
  <dict>
    ${env.map(([name, value]) => `<key>${name}</key>\n    ${s(value)}`).join("\n    ")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>${RESTART_SECS}</integer>
  <key>ExitTimeOut</key>
  <integer>${spec.stopSecs}</integer>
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
    const more = Object.entries(vars).map(
      ([name, value]) => `Environment=${unitText(unitWord(`${name}=${value}`))}\n`,
    );
    return `[Unit]
Description=${label}: ${spec.description}
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${unitText(home)}
Environment=${unitText(unitWord(`PATH=${path}`))}
Environment=${releaseVar}=${release}
${more.join("")}ExecStart=${execWord(bin)} ${command.join(" ")}
Restart=always
RestartSec=${RESTART_SECS}
TimeoutStopSec=${spec.stopSecs}
StandardOutput=append:${logText}
StandardError=append:${logText}

[Install]
WantedBy=default.target
`;
  }

  /** The release a unit's TEXT was written by, or null. Pure. */
  const releaseIn = (text: string): string | null =>
    new RegExp(`${releaseVar}(?:=|</key>\\s*<string>)([\\w.+-]+)`).exec(text)?.[1] ?? null;

  /** The unit as it is on this machine. Throws where the platform has no service host. */
  function state(env: NodeJS.ProcessEnv = process.env): UnitState {
    const host = serviceHost(env);
    const file = host.fileOf(label, true);
    const text = existsSync(file) ? readFileSync(file, "utf8") : null;
    const loaded = host.loaded(label);
    return {
      file: text === null ? null : file,
      release: text === null ? null : releaseIn(text),
      loaded,
      pid: loaded ? host.pidOf(label) : null,
      off: isOff(env),
    };
  }

  /**
   * Makes sure it runs on this machine, from this release or a newer one. MAIN: the project whose watchdog asks, which
   * must be the machine config's; none: the user or a command asks. REFUSE: why this unit isn't for this machine, else
   * null. Never throws: a fault is `failed`.
   */
  function ensure<Refusal extends string = never>(
    { main, env = process.env, release = releaseOf(), tool = HERE }: UnitAsk,
    {
      refuse = () => null,
      vars,
    }: { refuse?: (config: Machine | null) => Refusal | null; vars?: Record<string, string> } = {},
  ): UnitEnsured<Refusal> {
    try {
      if (isOff(env)) return { did: "off" };
      const config = loadMachineConfig({ env });
      const refusal = refuse(config);
      if (refusal !== null) return { did: refusal };
      if (main !== undefined && !repoEntry(config, main)) return { did: "not-configured" };
      if (!release) return { did: "failed", message: "this copy's package.json names no version" };
      const home = machineHome(env);
      mkdirSync(home, { recursive: true });
      return locked(env, () => install({ home, release, tool, vars }, env));
    } catch (e) {
      return { did: "failed", message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Under the lock: the unit written where it is missing or older, and loaded. */
  function install(unit: Omit<UnitText, "path">, env: NodeJS.ProcessEnv): UnitEnsured {
    if (isOff(env)) return { did: "off" };
    const host = serviceHost(env);
    const now = state(env);
    const older = now.release === null || versionBelow(now.release, unit.release);
    if (now.loaded && !older) return { did: "running" };
    if (older) {
      const file = host.fileOf(label, true);
      const text = render(host.kind, { ...unit, path: watchdogJobPath(env).path });
      // Its process ends before the new one starts: it settles what it has under way.
      if (now.loaded) host.unload(label);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    }
    const r = host.load(label, true);
    if (!r.ok) return { did: "failed", message: r.out };
    return { did: now.file && older ? "replaced" : "started" };
  }

  /** Stops it, removes it and keeps it away until `on`. */
  function off(env: NodeJS.ProcessEnv = process.env): void {
    mkdirSync(machineHome(env), { recursive: true });
    // The mark first: a watchdog's run beside this one then brings nothing back.
    writeFileSync(markOf(env), "");
    locked(env, () => {
      const host = serviceHost(env);
      const file = host.fileOf(label, true);
      if (!existsSync(file) && !host.loaded(label)) return;
      host.unload(label);
      rmSync(file, { force: true });
      const r = host.forget(label);
      if (!r.ok) throw new Error(r.out);
    });
  }

  /** Drops the mark: its owner then makes sure of it. */
  const on = (env: NodeJS.ProcessEnv = process.env): void => rmSync(markOf(env), { force: true });

  return { render, isOff, state, ensure, off, on };
}
