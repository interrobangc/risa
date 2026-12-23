// The dispatcher's own service unit (RISA-4129): a LaunchAgent on launchd or a systemd
// user service, which runs `<tool's bin/risa> dispatch --every N --service` from the
// main checkout, restarted by the system when it fails (throttled 30 s), with the
// PATH the watchdog's job gets and its output appended to main/.loops/.dispatch.log.
// Only `autostart install` writes it. `write` never loads: loading starts the unit
// (RunAtLoad; enable --now), so loading is the caller's choice (`reload`).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sharedNames } from "../config/config.ts";
import { serviceHost } from "../config/host.ts";
import {
  type Kind,
  PROCESS_TYPE,
  execWord,
  risaBin,
  unitText,
  unitWord,
  watchdogJobPath,
  xml,
} from "../fleet/door.ts";

/** The running release's loops/, whose bin/risa the unit runs. */
export const HERE = dirname(import.meta.dirname);

/** The dispatcher's job (launchd's label, systemd's unit name). */
export const label = (): string => sharedNames().dispatcherLabel;

export type UnitOpts = { main: string; path: string; tool?: string; every: number };

const args = (every: number) => ["dispatch", "--every", String(every), "--service"];

/** The unit's text for a host kind. Pure. */
export function render(kind: Kind, { main, path, tool = HERE, every }: UnitOpts, name = label()): string {
  const log = join(main, ".loops", ".dispatch.log");
  const bin = risaBin(tool);
  if (kind === "launchd") {
    const s = (v: string) => `<string>${xml(v)}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(name)}
  <key>ProgramArguments</key>
  <array>
    ${[bin, ...args(every)].map(s).join("\n    ")}
  </array>
  <key>WorkingDirectory</key>
  ${s(main)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${s(path)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>AbandonProcessGroup</key>
  <true/>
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
  const env = /[\s"'\\]/.test(path) ? unitWord(`PATH=${path}`) : `PATH=${path}`;
  const logText = unitText(log);
  return `[Unit]
Description=${name}: the dispatcher

[Service]
WorkingDirectory=${unitText(main)}
Environment=${unitText(env)}
ExecStart=${execWord(bin)} ${args(every).join(" ")}
Restart=on-failure
RestartSec=30
KillMode=process
StandardOutput=append:${logText}
StandardError=append:${logText}

[Install]
WantedBy=default.target
`;
}

const host = (env: NodeJS.ProcessEnv) => serviceHost(env);
const file = (env: NodeJS.ProcessEnv) => host(env).fileOf(label(), true);

/** Write the unit's file (tmp, then rename); { changed } is false when the text was the same. Never loads. */
export function write(
  main: string,
  { every = 60 }: { every?: number } = {},
  env: NodeJS.ProcessEnv = process.env,
): { changed: boolean; file: string } {
  const f = file(env);
  const text = render(host(env).kind, { main, path: watchdogJobPath(env).path, every });
  if (existsSync(f) && readFileSync(f, "utf8") === text) return { changed: false, file: f };
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, text);
  renameSync(`${f}.tmp`, f);
  return { changed: true, file: f };
}

export const installed = (env: NodeJS.ProcessEnv = process.env): boolean => existsSync(file(env));
/** The host's refusals that mean no service host here: none on this platform, or a test that names none. */
const NO_HOST = /^host: (no autostart host on |a test must set )/;

/**
 * Whether the service is installed. A machine with no service host (NO_HOST) has none; any
 * other host error throws, so a restart never falls back to a loose dispatcher without a trace.
 */
export function serviceInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return installed(env);
  } catch (e) {
    if (e instanceof Error && NO_HOST.test(e.message)) return false;
    throw e;
  }
}
export const loaded = (env: NodeJS.ProcessEnv = process.env): boolean => host(env).loaded(label());
export const pid = (env: NodeJS.ProcessEnv = process.env): number | null => host(env).pidOf(label());

/**
 * Unload when loaded (that TERMs a running unit's process: callers stop the holder
 * first), then load, which starts it.
 */
export function reload(env: NodeJS.ProcessEnv = process.env): void {
  const h = host(env);
  if (h.loaded(label())) h.unload(label());
  const r = h.load(label(), true);
  if (!r.ok) throw new Error(`dispatcher service: ${r.out}`);
}

/**
 * Unload, delete the file and forget the unit; false when nothing was installed or loaded.
 * An installed unit is unloaded even when not loaded: on systemd a crashed unit waiting to
 * restart isn't active (RISA-4160).
 */
export function remove(env: NodeJS.ProcessEnv = process.env): boolean {
  const h = host(env);
  const f = file(env);
  const was = h.loaded(label());
  const had = existsSync(f);
  if (had || was) h.unload(label());
  rmSync(f, { force: true });
  rmSync(`${f}.tmp`, { force: true });
  if (had || was) {
    const r = h.forget(label());
    if (!r.ok) console.error(`dispatcher service: ${r.out}`);
  }
  return had || was;
}

/** The --every a unit's text runs with, or null. Pure. */
export function everyOf(text: string): number | null {
  const m = /<string>--every<\/string>\s*<string>(\d+)<\/string>|dispatch --every (\d+) --service/.exec(text);
  return m ? Number(m[1] ?? m[2]) : null;
}

/** The installed unit's --every, or null (none installed, or unreadable). */
export function unitEvery(env: NodeJS.ProcessEnv = process.env): number | null {
  const f = file(env);
  return existsSync(f) ? everyOf(readFileSync(f, "utf8")) : null;
}

/** The status lines: installed, loaded, pid, the --every read back from the file. */
export function statusLines(env: NodeJS.ProcessEnv = process.env): string[] {
  const f = file(env);
  if (!existsSync(f)) return [`dispatcher service: not installed (${f})`];
  const every = everyOf(readFileSync(f, "utf8"));
  const on = loaded(env);
  const p = on ? pid(env) : null;
  return [
    `dispatcher service: installed (${f})`,
    `  loaded: ${on ? "yes" : "no"}`,
    `  pid: ${p ?? "none"}`,
    `  every: ${every ?? "?"}s`,
  ];
}
