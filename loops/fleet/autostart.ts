// autostart install|remove|status: the per-user jobs. The first runs the
// watchdog (`watchdog`, dispatch's) at login and every five minutes, from the
// main checkout: a LaunchAgent on launchd (a Mac), or a systemd user service and
// timer on systemd (Linux). The second is the dispatcher's own service unit
// (RISA-4129; dispatch's, handed in), written, loaded, removed and reported beside it:
// install replaces a loose dispatcher through `dispatch --restart`, but never restarts
// one the unit already runs (a relink reruns install on every release); remove stops the
// unit's dispatcher on purpose, then restarts it loose. Nothing else installs them: only
// the user's own `autostart install`. This module keeps the job's text, its readers and
// the command's words; install and remove are autostart-install.ts's, status
// autostart-status.ts's, each loaded on demand. The command is its front's, which hands in
// the dispatcher's unit and the watchdog's own lines (main's Handed).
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
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runningRelease } from "./pin.ts";
import { pinIn, pinnedConfig } from "../config/project-pin.ts";
import { sharedNames, toolCmd } from "../config/config.ts";
import { autostartHost } from "../config/host.ts";
import { TOOLS, jobPath, nodeBin, which } from "../config/unit-path.ts";
import { compareVersions, versionParts } from "../shared/versions.ts";
import { INTERVAL_SECS, PROCESS_TYPE, execWord, risaBin, unitText, unitWord, xml } from "./unit-words.ts";

/** The tool's own loops/ (one up from this file's dispatch/), whose release's bin/risa the job runs. */
export const HERE = dirname(dirname(fileURLToPath(import.meta.url)));

let label: string | undefined;
/**
 * The watchdog's job (launchd's label, systemd's unit name), from the project's name (config.ts's
 * sharedNames). Read on the first use and kept for the process: a workspace move takes it before its
 * first step, since the config's folder moves under it.
 */
export const jobLabel = (): string => (label ??= sharedNames().launchdLabel);
/** The host's kind of job. */
export type Kind = "launchd" | "systemd";
/** A job's options: tool is the loops/ folder of the release whose bin/risa it runs. */
export type JobOpts = { main: string; path: string; label?: string; tool?: string };
/** otherRelease's answer: GONE when it is a pin-following job whose launcher (RUNS) is gone. */
export type OtherRelease = { file: string; runs: string | null; log: string | null; gone?: boolean };
/** A job's form: pin-following (`pin`), or fixed to its release (`no-pin`, `prd.sh`). */
export type JobForm = "pin" | "no-pin" | "prd.sh";

/**
 * The plist's text. Pure.
 * tool: the loops/ folder of the release whose bin/risa the job runs (default this release's)
 */
export function plist({ main, path, label = jobLabel(), tool = HERE }: JobOpts): string {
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
  ${s(PROCESS_TYPE)}
  <key>StandardOutPath</key>
  ${s(log)}
  <key>StandardErrorPath</key>
  ${s(log)}
</dict>
</plist>
`;
}

/** The ExecStart line for a tool folder. Pure. */
const execStart = (tool: string, flag = "") => `ExecStart=${execWord(risaBin(tool))}${flag} watchdog`;

/**
 * The systemd service's and timer's text, from plist's options. Pure.
 */
export function units({ main, path, label = jobLabel(), tool = HERE }: JobOpts): {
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

/** The PATH value in a plist's text, or null. Pure. */
export function pathOf(text: string): string | null {
  const m = /<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  return m
    ? m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&")
    : null;
}

/** Where things go (the host layer's autostartHost): under Vitest the host, its folder and program must be given. */
export function where(env: NodeJS.ProcessEnv = process.env) {
  const host = autostartHost(env);
  const files = host.filesOf(jobLabel());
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

/** The version of the installed release PATH lies in (`…/risa-v1.2.3/…`), or null. */
const releaseIn = (path: string): string | null =>
  /\/\.risa\/releases\/[^/]*?v?(\d+\.\d+\.\d+[^/]*)(?=\/|$)/.exec(path)?.[1] ?? null;

/** Whether ENTRY is a newer installed release's than TOOL, both told by their folders. */
function newerRelease(entry: string, tool: string): boolean {
  const [theirs, ours] = [releaseIn(entry), releaseIn(tool)];
  if (!theirs || !ours || !versionParts(theirs) || !versionParts(ours)) return false;
  return compareVersions(theirs, ours) > 0;
}

/**
 * The installed watchdog job when it runs another release's watchdog than TOOL's (this
 * release's by default; RISA-1436): such a job exits on each machine-config key its
 * release doesn't know, so recovery and the state tender stop with nothing said. Its
 * file, the entry it runs, and its log's last line when that is an unknown-key error.
 * A pin-following job (RISA-1785) on an installed release runs the pin, so it is named
 * only when its launcher is gone (GONE set); one on a checkout compares as the old forms. Null when none is installed, it runs this release's (or the pin),
 * or a newer installed one's (this process is the old one),
 * or the host can't be told
 * (no autostart host; under a test, one not named). Reads files only: no launchctl or
 * systemctl.
 */
export function otherRelease({
  env = process.env,
  tool = HERE,
}: { env?: NodeJS.ProcessEnv; tool?: string } = {}): OtherRelease | null {
  // Outside the try: a config that doesn't load is its own error, not a host without a job.
  jobLabel();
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
  // A newer one's: this process outlived a ship, or is an older pin's, and the job is right (RISA-5458).
  if (job && existsSync(job.entry) && newerRelease(job.entry, tool)) return null;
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

/** What the job's commands take from their front. */
export type Handed = {
  /** The dispatcher's own unit: installed after the job, removed after it, its lines printed under it. */
  service: {
    install: (main: string, env: NodeJS.ProcessEnv) => Promise<void> | void;
    remove: (main: string, env: NodeJS.ProcessEnv) => Promise<void> | void;
    /** Prints its lines; whether it is as it should be. */
    status: (main: string, env: NodeJS.ProcessEnv) => boolean;
  };
  /** What stands over the watchdog in the project at MAIN: status's last lines of the job, as printed. */
  supervision: (main: string, env: NodeJS.ProcessEnv) => Promise<string[]>;
};

/** `autostart install|remove|status --main DIR` (ARGV, the words after autostart); prints, and exits as the header says. */
export async function main(argv: string[], { service, supervision }: Handed): Promise<void> {
  const cmd = argv[0];
  let mainDir = "";
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--main") mainDir = argv[++i] ?? "";
    else throw new Error(`autostart: unknown argument ${argv[i]}`);
  }
  if (!mainDir) throw new Error(`autostart: --main DIR (${toolCmd.prd} autostart passes it)`);
  if (cmd === "install") await (await import("./autostart-install.ts")).install(mainDir, service);
  else if (cmd === "remove") await (await import("./autostart-install.ts")).remove(mainDir, service);
  else if (cmd === "status")
    process.exit(
      (await (await import("./autostart-status.ts")).status(mainDir, { service, supervision })) ? 0 : 1,
    );
  else {
    console.error(`usage: ${toolCmd.prd} autostart install|remove|status`);
    process.exit(2);
  }
}
