#!/usr/bin/env node
// autostart install|remove|status: the per-user jobs. The first runs the
// watchdog (`watchdog`, dispatch/watchdog.ts) at login and every five minutes, from the
// main checkout: a LaunchAgent on launchd (a Mac), or a systemd user service and
// timer on systemd (Linux). The second is the dispatcher's own service unit
// (dispatcher-service.ts, RISA-4129), written, loaded, removed and reported beside it:
// install replaces a loose dispatcher through `dispatch --restart`, but never restarts
// one the unit already runs (a relink reruns install on every release); remove stops the
// unit's dispatcher on purpose, then restarts it loose. Nothing else installs them: only
// the user's own `autostart install`.
//
//   node autostart.ts install --main DIR   write the host's files and load them (a
//       job already loaded is unloaded first, so a second install changes nothing
//       but the PATH it found); it runs once now (launchd's RunAtLoad, systemd's
//       start --no-block); on systemd it names `loginctl enable-linger $USER`, which keeps
//       the timer running after logout
//   node autostart.ts remove --main DIR    unload it and delete its files
//   node autostart.ts status --main DIR    installed and loaded, each tool the
//       job needs resolving on its PATH, the stay-down mark, the watchdog's
//       last decision and attempt; exit 1 when something is off
//
// otherRelease (RISA-1436): the installed job when it runs another release's
// watchdog (an old form's), or when its launcher is gone, for `status --short`, `tend`
// and `db state` to flag (otherReleaseLine); jobMainOf (RISA-1463): the job's project
// dir, for `risa ship`'s notify to reinstall a job it finds on another release once it
// relinks `risa`.
//
// The job: <the installing release>/bin/risa watchdog, in DIR (RISA-1785). That bin/risa
// is only the launcher (commands/launch.ts): it runs the project's pinned release's
// watchdog from DIR, installing a missing pin (RISA-1538), so the job follows a pin bump
// or a ship and a relink to a newer release moves nothing, with no reinstall. It has a PATH of
// Node 24's folder first, then the folders of docker, gh, git, claude, the host's
// host tools (hostTools: osascript) and pnpm as this shell finds them, then
// the system's. It keeps its child processes when it exits (launchd's
// AbandonProcessGroup, systemd's KillMode=process: dev servers, tabs) and logs to
// DIR/.loops/.watchdog.log. On launchd it loads only in a login (Aqua) session; on
// systemd the timer fires 30 seconds after the user's manager starts, then five
// minutes after each run.
//
// The readers (runsRelease, jobToolOf) also read the two old forms, each fixed to its
// installing release: <release>/bin/risa --no-pin watchdog and /bin/bash
// <release>/loops/prd.sh watchdog (RISA-2999). A pin-following job runs whichever release
// the project pins, so it is this release's whenever its launcher exists.
//
// The host is the host layer's (../config/host.ts autostartHost: launchd or systemd, by
// RISA_HOST_AUTOSTART or the platform, each folder and program with its variable,
// all required under Vitest). Env: RISA_NODE_BIN (the Node 24 to put first; default
// this one when it is 24, else nvm's newest v24, which the host layer finds).
import { spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { pinIn, pinnedConfig, runningRelease } from "../landing/pin.ts";
import { sharedNames, toolCmd } from "../config/config.ts";
import * as dispatcherService from "./dispatcher-service.ts";
import { CLAUDE, GH, autostartHost, hostTools, nvmNode } from "../config/host.ts";

/** The tool's own loops/ (one up from this file's dispatch/), whose release's bin/risa the job runs. */
export const HERE = dirname(dirname(fileURLToPath(import.meta.url)));

/** The watchdog's job (launchd's label, systemd's unit name), from the project's name (config.ts's sharedNames). */
export const LABEL = sharedNames().launchdLabel;
export const INTERVAL_SECS = 300;
/** The tools the job runs, besides node. */
export const TOOLS = (env = process.env) => ["docker", GH, "git", CLAUDE, ...hostTools(env), "pnpm"];
/** The host's kind of job. */
export type Kind = "launchd" | "systemd";
/** A job's options: tool is the loops/ folder of the release whose bin/risa it runs. */
export type JobOpts = { main: string; path: string; label?: string; tool?: string };
/** otherRelease's answer: GONE when it is a pin-following job whose launcher (RUNS) is gone. */
export type OtherRelease = { file: string; runs: string | null; log: string | null; gone?: boolean };
/** A job's form: pin-following (`pin`), or fixed to its release (`no-pin`, `prd.sh`). */
export type JobForm = "pin" | "no-pin" | "prd.sh";
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * The plist's text. Pure.
 * tool: the loops/ folder of the release whose bin/risa the job runs (default this release's)
 */
export function plist({ main, path, label = LABEL, tool = HERE }: JobOpts): string {
  const s = (v: string) => `<string>${xml(v)}</string>`;
  const log = join(main, ".loops", ".watchdog.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(label)}
  <key>ProgramArguments</key>
  <array>
    ${s(risaBin(tool))}
    ${s("watchdog")}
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
  <key>StartInterval</key>
  <integer>${INTERVAL_SECS}</integer>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  ${s("Aqua")}
  <key>ProcessType</key>
  ${s("Background")}
  <key>StandardOutPath</key>
  ${s(log)}
  <key>StandardErrorPath</key>
  ${s(log)}
</dict>
</plist>
`;
}

/** A word systemd reads as one: quoted, with \\ and " escaped (and $, for a command line). Pure. */
export const unitWord = (s: string, command = false) => {
  const q = s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${command ? q.replaceAll("$", "$$$$") : q}"`;
};
/** systemd's specifiers (%) taken literally. Pure. */
export const unitText = (s: string) => s.replaceAll("%", "%%");
/** A path as one word of an ExecStart line. Pure. */
export const execWord = (path: string) => unitText(unitWord(path, true));
/** The bin/risa of the release whose loops/ folder TOOL is. Pure. */
export const risaBin = (tool: string) => join(dirname(tool), "bin", "risa");
/** The ExecStart line for a tool folder. Pure. */
const execStart = (tool: string, flag = "") => `ExecStart=${execWord(risaBin(tool))}${flag} watchdog`;

/**
 * The systemd service's and timer's text, from plist's options. Pure.
 */
export function units({ main, path, label = LABEL, tool = HERE }: JobOpts): {
  service: string;
  timer: string;
} {
  const log = unitText(join(main, ".loops", ".watchdog.log"));
  const env = /[\s"'\\]/.test(path) ? unitWord(`PATH=${path}`) : `PATH=${path}`;
  const service = `[Unit]
Description=${label}: the watchdog

[Service]
Type=oneshot
WorkingDirectory=${unitText(main)}
Environment=${unitText(env)}
${execStart(tool)}
KillMode=process
StandardOutput=append:${log}
StandardError=append:${log}
`;
  const timer = `[Unit]
Description=${label}: the watchdog, at login and every ${INTERVAL_SECS / 60} minutes

[Timer]
OnStartupSec=30s
OnUnitActiveSec=${INTERVAL_SECS}s

[Install]
WantedBy=timers.target
`;
  return { service, timer };
}

/** The PATH value in a service's text (its Environment=PATH= line), or null. Pure. */
export function unitPathOf(text: string): string | null {
  const m = /^Environment=(?:"PATH=((?:[^"\\]|\\.)*)"|PATH=(\S*))$/m.exec(text);
  if (!m) return null;
  const v = m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2];
  return v.replaceAll("%%", "%");
}

/** The job's PATH: node's folder first, then each tool's, then the system's, no repeats. Pure. */
export function jobPath(nodeDir: string, toolDirs: (string | null)[]): string {
  return [...new Set([nodeDir, ...toolDirs.filter((d) => d !== null), ...SYSTEM_PATH])].join(":");
}

/** The PATH value in a plist's text, or null. Pure. */
export function pathOf(text: string): string | null {
  const m = /<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  return m
    ? m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&")
    : null;
}

/** NAME's full path on PATH (an executable file), or null. */
export function which(name: string, path: string): string | null {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    const p = join(dir, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // fallback: not here, the next folder
    }
  }
  return null;
}

/** The Node 24 binary to put first, or null. */
export function nodeBin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.RISA_NODE_BIN) return env.RISA_NODE_BIN;
  if (process.versions.node.split(".")[0] === "24") return process.execPath;
  const dir = nvmNode("24", env);
  return dir ? join(dir, "node") : null;
}

/** Where things go (the host layer's autostartHost): under Vitest the host, its folder and program must be given. */
export function where(env: NodeJS.ProcessEnv = process.env) {
  const host = autostartHost(env);
  const files = host.filesOf(LABEL);
  const what = host.kind === "launchd" ? "LaunchAgent" : "systemd units";
  return { ...host, files, file: files[0], what };
}

/** The host's files' text for the job, in where's files order. Pure. */
export function render(kind: Kind, o: JobOpts): string[] {
  if (kind === "launchd") return [plist(o)];
  const { service, timer } = units(o);
  return [service, timer];
}

/** Whether a launcher (a bin/risa) is an installed release's, under HOME/.risa/releases: only that one follows the pin (pin.ts's pinTarget). */
const followsPin = (entry: string, home: string) => runningRelease(dirname(dirname(entry)), home) !== null;

/** Whether the project at MAIN (the job's WorkingDirectory) pins a release: with none, the launcher runs its own (pinTarget's none). */
function pinsRelease(main: string | null): boolean {
  if (!main) return false;
  try {
    const file = pinnedConfig({}, main);
    return Boolean(file && pinIn(file));
  } catch {
    // fallback: no config, or one that doesn't parse: no pin to follow
    return false;
  }
}

/**
 * Whether a job's text (where's first file) runs TOOL's release, this one by default.
 * A pin-following job whose launcher is an installed release's (under HOME/.risa/releases)
 * and whose project (its WorkingDirectory's config) pins a release runs that pin whatever
 * release it names: true while that launcher exists (it reads the disk for that and the
 * config alone). A launcher in a checkout, or a project with no pin, runs the launcher's
 * own release, so it runs TOOL's only when it is TOOL's bin/risa. The old forms are fixed to their release:
 * TOOL's bin/risa --no-pin, or TOOL's prd.sh.
 */
export function runsRelease(kind: Kind, text: string, tool = HERE, home = homedir()): boolean {
  const job = jobOf(kind, text);
  if (job?.form === "pin")
    return (
      existsSync(job.entry) &&
      ((followsPin(job.entry, home) && pinsRelease(jobMainOf(kind, text))) || job.entry === risaBin(tool))
    );
  if (kind === "systemd") {
    const lines = text.split("\n");
    return (
      lines.includes(execStart(tool, " --no-pin")) ||
      lines.includes(`ExecStart=/bin/bash ${execWord(join(tool, "prd.sh"))} watchdog`)
    );
  }
  return (
    text.includes(`<string>${xml(join(tool, "prd.sh"))}</string>`) ||
    (job?.form === "no-pin" && job.entry === risaBin(tool))
  );
}

const unxml = (s: string) =>
  s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");

/** The entry a job's text runs (a release's loops/prd.sh or bin/risa) and its form, or null. Pure. */
export function jobOf(kind: Kind, text: string): { entry: string; form: JobForm } | null {
  if (kind === "systemd") {
    const unit = (s: string) => s.replaceAll("%%", "%").replaceAll("$$", "$").replace(/\\(.)/g, "$1");
    const word = String.raw`"((?:[^"\\]|\\.)*)"`;
    const risa = String.raw`"((?:[^"\\]|\\.)*\/bin\/risa)"`;
    for (const [re, form] of [
      [new RegExp(String.raw`^ExecStart=\/bin\/bash ${word} watchdog$`, "m"), "prd.sh"],
      [new RegExp(String.raw`^ExecStart=${risa} --no-pin watchdog$`, "m"), "no-pin"],
      [new RegExp(String.raw`^ExecStart=${risa} watchdog$`, "m"), "pin"],
    ] as const) {
      const m = re.exec(text);
      if (m) return { entry: unit(m[1]), form };
    }
    return null;
  }
  for (const [re, form] of [
    [/<string>\/bin\/bash<\/string>\s*<string>([^<]*)<\/string>/, "prd.sh"],
    [
      /<array>\s*<string>([^<]*\/bin\/risa)<\/string>\s*<string>--no-pin<\/string>\s*<string>watchdog<\/string>/,
      "no-pin",
    ],
    [/<array>\s*<string>([^<]*\/bin\/risa)<\/string>\s*<string>watchdog<\/string>/, "pin"],
  ] as const) {
    const m = re.exec(text);
    if (m) return { entry: unxml(m[1]), form };
  }
  return null;
}

/** The entry a job's text runs (a release's loops/prd.sh or bin/risa, the launcher of a pin-following job), or null. Pure. */
export function jobToolOf(kind: Kind, text: string): string | null {
  return jobOf(kind, text)?.entry ?? null;
}

/**
 * The project dir a job's text runs in (plist's WorkingDirectory, the service's
 * WorkingDirectory=), or null: what `autostart install --main` was given (RISA-1463). Pure.
 */
export function jobMainOf(kind: Kind, text: string): string | null {
  if (kind === "systemd") {
    const m = /^WorkingDirectory=(.+)$/m.exec(text);
    return m ? m[1].replaceAll("%%", "%") : null;
  }
  const m = /<key>WorkingDirectory<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
  return m ? unxml(m[1]) : null;
}

/** The log a job's text writes to, or null. Pure. */
function jobLogOf(kind: Kind, text: string): string | null {
  if (kind === "systemd") {
    const m = /^StandardOutput=append:(.*)$/m.exec(text);
    return m ? m[1].replaceAll("%%", "%") : null;
  }
  const m = /<key>StandardOutPath<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  return m ? unxml(m[1]) : null;
}

/** The last non-empty line of FILE's last 4 KB when it is an unknown-key error, else null. */
function unknownKeyTail(file: string | null): string | null {
  if (!file) return null;
  try {
    const size = statSync(file).size;
    const fd = openSync(file, "r");
    try {
      const n = Math.min(size, 4096);
      const buf = Buffer.alloc(n);
      readSync(fd, buf, 0, n, size - n);
      const last = buf.toString("utf8").trimEnd().split("\n").pop()?.trim() ?? "";
      return /unknown key/i.test(last) ? last.slice(0, 160) : null;
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    // fallback: no log yet
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`autostart: reading ${file} failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The installed watchdog job when it runs another release's watchdog than TOOL's (this
 * release's by default; RISA-1436): such a job exits on each machine-config key its
 * release doesn't know, so recovery and the state tender stop with nothing said. Its
 * file, the entry it runs, and its log's last line when that is an unknown-key error.
 * A pin-following job (RISA-1785) on an installed release runs the pin, so it is named
 * only when its launcher is gone (GONE set); one on a checkout compares as the old forms. Null when none is installed, it runs this release's (or the pin),
 * or the host can't be told
 * (no autostart host; under a test, one not named). Reads files only: no launchctl or
 * systemctl.
 */
export function otherRelease({
  env = process.env,
  tool = HERE,
}: { env?: NodeJS.ProcessEnv; tool?: string } = {}): OtherRelease | null {
  let w;
  try {
    w = where(env);
  } catch {
    // fallback: no autostart host here (under a test, none named)
    return null;
  }
  let text;
  try {
    text = readFileSync(w.file, "utf8");
  } catch (e) {
    // fallback: none installed
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`autostart: reading ${w.file} failed: ${(e as Error).message}`);
    return null;
  }
  if (runsRelease(w.kind, text, tool, env.HOME || homedir())) return null;
  const job = jobOf(w.kind, text);
  return {
    file: w.file,
    runs: job?.entry ?? null,
    log: unknownKeyTail(jobLogOf(w.kind, text)),
    ...(launcherGone(w.kind, text) ? { gone: true } : {}),
  };
}

/**
 * Whether a job's TEXT names a launcher that is gone: a pin-following job (`bin/risa
 * watchdog`) whose `bin/risa` no longer exists. Other forms are never gone here. Reads
 * the one file; otherRelease and the machine sweep both read it through this.
 */
export function launcherGone(kind: Kind, text: string): boolean {
  const job = jobOf(kind, text);
  return job?.form === "pin" && !existsSync(job.entry);
}

/** The one warning line for otherRelease's answer, with the fix. Pure. */
export function otherReleaseLine(r: OtherRelease, cmd: string = toolCmd.prd): string {
  if (r.gone)
    return `watchdog: the autostart job's launcher ${r.runs ?? r.file} is gone, so recovery has stopped: ${cmd} autostart install`;
  return `watchdog: the autostart job runs another release's watchdog (${r.runs ?? r.file})${
    r.log ? `, its log ends "${r.log}"` : ""
  }, so recovery may have stopped: ${cmd} autostart install`;
}

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

/**
 * The PATH the watchdog's job gets, from ENV's PATH (Node 24's folder first, then each
 * tool's), and the tools this PATH lacks. Throws when no Node 24 is found.
 */
export function watchdogJobPath(env: NodeJS.ProcessEnv = process.env): { path: string; missing: string[] } {
  const node = nodeBin(env);
  if (!node) throw new Error("autostart: no Node 24 found (nvm install 24, or RISA_NODE_BIN)");
  const found = TOOLS(env).map((t) => [t, which(t, env.PATH ?? "")] as const);
  const path = jobPath(
    dirname(node),
    found.map(([, p]) => (p ? dirname(p) : null)),
  );
  return { path, missing: found.filter(([, p]) => !p).map(([t]) => t) };
}

/** `dispatch --restart` in MAIN (slice 2's path: stops a loose dispatcher, starts the unit, or one loose when there is none). */
function restartDispatcher(main: string, env: NodeJS.ProcessEnv) {
  const r = spawnSync("/bin/sh", ["-c", `${toolCmd.prd} dispatch --restart`], {
    cwd: main,
    env,
    stdio: "inherit",
  });
  if (r.status !== 0)
    throw new Error(`autostart: ${toolCmd.prd} dispatch --restart failed (${r.status ?? r.error?.message})`);
}

/**
 * The dispatcher service's part of install: write its unit, then restart only when a loose
 * dispatcher holds the lock or the unit isn't loaded and a dispatcher is wanted. A loaded unit
 * whose pid holds the lock (or with no holder) is left alone, its file changed or not.
 */
async function installService(main: string, env: NodeJS.ProcessEnv) {
  // state.ts reaches the whole dispatcher: read when needed, so the commands that only read this file stay light
  const { lockHolder, pathsOf, readState } = await import("./state.ts");
  const every = dispatcherService.unitEvery(env);
  const { changed, file } = dispatcherService.write(main, every ? { every } : {}, env);
  const p = pathsOf(main, env);
  const holder = lockHolder(p.lock);
  const on = dispatcherService.loaded(env);
  const unitPid = on ? dispatcherService.pid(env) : null;
  const what = `${changed ? "Installed" : "Kept"} ${file}`;
  if (on && (holder === null || holder === unitPid)) {
    console.log(
      `${what}: the dispatcher service is loaded; ${changed ? "the new file takes effect at the next dispatch --restart or login" : "nothing to restart"}.`,
    );
    return;
  }
  if (!on && holder === null && readState(p.state).stopped?.by === "--stop") {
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

async function install(main: string, env: NodeJS.ProcessEnv = process.env) {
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

async function remove(main: string, env: NodeJS.ProcessEnv = process.env) {
  const w = where(env);
  const was = w.loaded(LABEL);
  if (was) w.unload(LABEL);
  const had = w.files.some((f) => existsSync(f));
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
  const { lockHolder, pathsOf, stopHolder } = await import("./state.ts");
  const p = pathsOf(main, env);
  const holder = lockHolder(p.lock);
  const running = holder !== null && dispatcherService.loaded(env) && dispatcherService.pid(env) === holder;
  if (running && !(await stopHolder(p, holder, "autostart remove")))
    throw new Error(
      `autostart: sent TERM to the dispatcher (pid ${holder}); it hasn't exited, so its service stays`,
    );
  const had = dispatcherService.remove(env);
  console.log(had ? "Removed the dispatcher service." : "No dispatcher service was installed.");
  if (running) restartDispatcher(main, env);
}

const readObject = (p: string) => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    // fallback: no such file
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`autostart: reading ${p} failed: ${(e as Error).message}`);
    return null;
  }
};

async function status(main: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const watchdog = await watchdogStatus(main, env);
  const lines = dispatcherService.statusLines(env);
  for (const l of lines) console.log(l);
  const service = dispatcherService.installed(env) && dispatcherService.loaded(env);
  if (!service) console.log(`  not running as a service: ${toolCmd.prd} autostart install`);
  return watchdog && service;
}

async function watchdogStatus(main: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const w = where(env);
  let ok = true;
  const files = w.files.join(", ");
  if (!w.files.every((f) => existsSync(f))) {
    console.log(`autostart: not installed (${files}); ${toolCmd.prd} autostart install`);
    return false;
  }
  const isLoaded = w.loaded(LABEL);
  ok &&= isLoaded;
  const up = w.kind === "launchd" ? "loaded" : "active";
  console.log(
    `autostart: installed (${files}), ${isLoaded ? up : `NOT ${up}: ${toolCmd.prd} autostart install`}`,
  );
  const text = readFileSync(w.file, "utf8");
  const systemd = w.kind === "systemd";
  const path = (systemd ? unitPathOf(text) : pathOf(text)) ?? "";
  if (!runsRelease(w.kind, text, HERE, env.HOME || homedir())) {
    ok = false;
    const job = jobOf(w.kind, text);
    console.log(
      job?.form === "pin" && !existsSync(job.entry)
        ? `  its launcher ${job.entry} is gone: ${toolCmd.prd} autostart install`
        : `  it runs another release's watchdog, not ${HERE}'s: ${toolCmd.prd} autostart install`,
    );
  }
  const node = which("node", path);
  const version = node ? spawnSync(node, ["-v"], { encoding: "utf8" }).stdout.trim() : "";
  if (!node || !/^v24\./.test(version)) {
    ok = false;
    console.log(
      `  node: ${node ? `${node} is ${version || "unknown"}, not Node 24` : "doesn't resolve on the job's PATH"}`,
    );
  } else console.log(`  node: ${node} (${version})`);
  for (const t of TOOLS(env)) {
    const p = which(t, path);
    if (!p) ok = false;
    console.log(
      `  ${t}: ${p ?? `doesn't resolve on the job's PATH (install it, then ${toolCmd.prd} autostart install)`}`,
    );
  }
  const loops = join(main, ".loops");
  const stay = readObject(join(loops, ".stay-down.json"));
  if (stay)
    console.log(
      `  stay-down since ${stay.at ?? "?"}${stay.why ? ` (${stay.why})` : ""}: nothing comes back until ${toolCmd.prd} recover`,
    );
  const st = readObject(join(loops, ".watchdog.json"));
  if (st?.lastLine) console.log(`  last decision: ${st.lastLine}`);
  if (st?.lastAttempt)
    console.log(
      `  last recover: ${new Date(st.lastAttempt).toISOString()}${st.failures ? `, ${st.failures} failed in a row (backing off)` : ", succeeded"}`,
    );
  try {
    const { readUsage } = await import("../cost/usage.ts");
    if (readUsage(env.RISA_USAGE_DIR || join(loops, ".usage"), { env }).spendLimit)
      console.log(
        "  a spend limit is configured: the watchdog won't recover while limited, but only turning extra usage off in the account fully guarantees no extra spend",
      );
  } catch (e) {
    console.error(`autostart: reading the spend limit failed: ${(e as Error).message}`);
  }
  return ok;
}

export async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  let mainDir = "";
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--main") mainDir = argv[++i] ?? "";
    else throw new Error(`autostart: unknown argument ${argv[i]}`);
  }
  if (!mainDir) throw new Error(`autostart: --main DIR (${toolCmd.prd} autostart passes it)`);
  if (cmd === "install") await install(mainDir);
  else if (cmd === "remove") await remove(mainDir);
  else if (cmd === "status") process.exit((await status(mainDir)) ? 0 : 1);
  else {
    console.error(`usage: ${toolCmd.prd} autostart install|remove|status`);
    process.exit(2);
  }
}

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
