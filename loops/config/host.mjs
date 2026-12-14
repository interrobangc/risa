#!/usr/bin/env node
// The host layer: the core's one door to the machine it runs on (a Mac with
// iTerm2, or any machine with tmux; launchd or systemd; nvm, and the claude, codex
// and gh CLIs). No other core file calls osascript, tmux, notify-send, launchctl or
// systemctl, or runs claude,
// codex or gh (the boundary lint's host-call rule), so another host is this one file.
//
//   tabs           tabsHost, itermApp, canOpenTabs, openTab: a command in a new
//                  iTerm2 tab (osascript), else a new window of a detached tmux
//                  session (tmux), the session opener's and the dispatcher's
//   notifications  notify: a desktop notification (osascript, else notify-send),
//                  the asks'
//   autostart      autostartHost: a per-user job's files, loaded, unloaded,
//                  forgotten once its files are gone or asked about by label, autostart's: a LaunchAgent (launchd,
//                  launchctl) or a systemd user service and timer (systemctl --user)
//   services       serviceHost: a long-running service's unit by label, where it
//                  lives (at login or not), loaded, unloaded, forgotten and its pid,
//                  config/service.ts's
//   the CLIs       CLAUDE, CODEX, GH (their names), claudeBin and claudeName (the
//                  claude to run, and the name its processes show), gh: one gh
//                  command's { ok, out }
//   Node           nvmNode: the bin folder of nvm's newest Node of a version
//   Claude Code's files  where it keeps its own: the config folder (which one a
//                  claude gets: claudeChoiceFor, claudeEnv), the project
//                  transcripts and the trusted folders (hasConversation,
//                  folderTrusted), the session settings (settingsFor, sessionSettings: with
//                  what a managed session drops, dropsFor, and auto memory off for a
//                  project that retired it, memoryOff), and
//                  the shape it hands a hook or status line (claudeInput)
//   hostTools      the host's own commands a background job needs on its PATH
//                  (the tab tool of tabsHost's kind: osascript or tmux)
//
// A tab: the command goes to a tab it made (never "the current session"), in
// the current window, else (iTerm2 hidden, minimised, no key window) the first
// window, else a new window. In the background it neither activates iTerm2 nor
// leaves the new tab selected: the tab selected before stays selected.
//
// A tmux window: in the session RISA_TMUX_SESSION (default risa), made detached
// with the first window when it isn't there; the window is named TITLE, its PATH
// is ours, and LINE is its command (so it closes when the line ends). In the
// background it is made with -d: the window selected before stays selected.
// `tmux attach -t risa` watches them. tmux 3.0 or newer (-e).
//
// CLI (the shell callers'):
//   node host.mjs tab <line> <title> <0|1>   LINE in a new tab titled TITLE (1: in the
//       background). Exit 0 once opened, printing the kind (iterm or tmux); NO_TABS
//       (3) when no tab can open here, printing where it looked (tabsHost's where);
//       TAB_HUNG (124) when iTerm2 doesn't answer an AppleEvent within TAB_EVENT_SECS
//       (a dialog open in it: osascript's line kept, and one saying so); else
//       osascript's or tmux's failure (stderr kept).
//   node host.mjs claude|codex|gh <arg>…    runs that CLI (claude: claudeBin) with
//       this process's stdin, stdout and stderr; exits with its exit (127: not found).
//   node host.mjs node-dir <version>        prints the bin folder of nvm's newest
//       Node <version> (24, 24.22 or 24.22.3); exit 1 when nvm has none.
//   node host.mjs claude-session <kind> <main> [<session> [<dir>]]   for session.sh: three lines, the
//       variable that gives the session's claude its config folder (`NAME=<dir>`:
//       export it; a bare `NAME`: unset it, for Claude Code's default; empty:
//       nothing names one, leave it as it is), then the settings its kind runs with
//       as one line of JSON (sessionSettings, a side's with its job result Stop hook and
//       the context settings' hooks and status line, `autoMemoryEnabled: false` when
//       MAIN's project retired its memory: memoryOff;
//       empty: none), then `hooks` when they
//       carry Risa's hooks (settingsFor; empty: not). SESSION: the session's name, whose record's `account`
//       (a listed one) comes before the current account. DIR: where the session runs, which
//       it first records trusted in that account's .claude.json (trustFolder, RISA-2675), a
//       failure one stderr line and the lines still printed. Exit 2 on a machine config
//       that doesn't load or a bad RISA_CLAUDE_CONFIG_DIR.
//
// Env: RISA_CLAUDE_BIN (the claude to run; default claude: tests give a
// stub); NVM_DIR (default ~/.nvm); RISA_ITERM_APP (default /Applications/iTerm.app: where iTerm2 is
// looked for); RISA_HOST_TABS (iterm or tmux: that backend only, when it is there;
// default iTerm2, else tmux); RISA_TMUX (the tmux to run; default tmux on the PATH)
// and RISA_TMUX_SESSION (default risa); RISA_NOTIFY_SEND (the notify-send to run;
// default notify-send on the PATH). Under Vitest tmux and notify-send are only ever
// the variables' (a test's stubs), never one on the PATH; RISA_CLAUDE_CONFIG_DIR (the Claude config folder every claude
// started here gets, above the machine config's and risa.json's);
// RISA_CLAUDE_PROJECTS and RISA_CLAUDE_CONFIG (tests: in place of the
// folder's projects and its .claude.json; trustFolder its one writer, and never to a file
// that isn't there); RISA_LAUNCH_AGENTS_DIR (~/Library/LaunchAgents) and
// RISA_LAUNCHCTL (launchctl), both required under Vitest, so no test
// reaches the real folder or launchd; RISA_LAUNCHD_SETTLE_MS (tests: in place of
// LAUNCHD_SETTLE_MS, so a busy bootstrap's window ends at once); RISA_HOST_AUTOSTART (launchd or systemd;
// default by the platform: darwin launchd, linux systemd; required under Vitest);
// RISA_SYSTEMD_USER_DIR (default $XDG_CONFIG_HOME/systemd/user, else
// ~/.config/systemd/user) and RISA_SYSTEMCTL (systemctl), both required under Vitest;
// RISA_SERVICES_DIR (default ~/.risa/services: a launchd service's plist when it
// doesn't start at login; required under Vitest on launchd).
import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { constants as osConstants, homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";

/** The CLI's exit when no tab can open here. */
export const NO_TABS = 3;

/** CMD's full path on ENV's PATH (an executable file), or null. */
export function onPath(/** @type {string} */ cmd, env = process.env) {
  for (const d of (env.PATH ?? "").split(delimiter)) {
    if (!d) continue;
    try {
      accessSync(join(d, cmd), constants.X_OK);
      return join(d, cmd);
    } catch {
      /* not here */
    }
  }
  return null;
}

/**
 * CMD ARGS in its own process group, bounded: "ok", "exit <n>", "timed out" or
 * "failed: <why>". At the limit the group is killed (a hook that hangs, and
 * anything it started).
 * @param {string} cmd
 * @param {string[]} args
 * @param {number} seconds
 * @returns {Promise<string>}
 */
export const runBounded = (cmd, args, seconds) =>
  new Promise((resolve) => {
    /** @type {import("node:child_process").ChildProcess} */
    let child;
    try {
      child = spawn(cmd, args, { detached: true, stdio: ["ignore", "ignore", "inherit"] });
    } catch (e) {
      resolve(`failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-(/** @type {number} */ (child.pid)), "SIGKILL");
      } catch {
        /* gone */
      }
      resolve("timed out");
    }, seconds * 1000);
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve(`failed: ${e.message}`);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve(code === 0 ? "ok" : `exit ${code ?? signal}`);
    });
  });

// ---- the CLIs --------------------------------------------------------------------

/** The CLIs' names, as a PATH lookup or a process list sees them. */
export const CLAUDE = "claude";
export const CODEX = "codex";
export const GH = "gh";
const CLIS = [CLAUDE, CODEX, GH];

/** The claude to run: a test's stub (Env, above), else claude. */
export const claudeBin = (env = process.env) => env.RISA_CLAUDE_BIN || CLAUDE;
/** The name claude's processes show: claudeBin's last part. */
export const claudeName = (env = process.env) => basename(claudeBin(env));

/**
 * One gh command, its stdin INPUT (else none), bounded by TIMEOUT ms: ok (exit
 * 0) and its stdout, trimmed.
 * @param {string[]} args
 * @param {{ cwd?: string, input?: string, timeout?: number }} [opts]
 * @returns {{ ok: boolean, out: string }}
 */
export function gh(args, { cwd, input, timeout = 120_000 } = {}) {
  const r = spawnSync(GH, args, {
    encoding: "utf8",
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input,
    timeout,
    cwd,
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

// ---- Node ------------------------------------------------------------------------

/** Version parts as numbers: "v24.22.3" → [24, 22, 3]. */
const versionOf = (/** @type {string} */ name) => name.slice(1).split(".").map(Number);
const byVersion = (/** @type {string} */ a, /** @type {string} */ b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

/**
 * The bin folder of nvm's newest installed Node WANT (24, 24.22 or 24.22.3), or null.
 * @param {string} want
 */
export function nvmNode(want, env = process.env) {
  const versions = join(env.NVM_DIR || join(homedir(), ".nvm"), "versions/node");
  const v = `v${String(want).replace(/^v/, "")}`;
  let names;
  try {
    names = readdirSync(versions);
  } catch {
    return null;
  }
  const newest = names
    .filter((n) => n === v || n.startsWith(`${v}.`))
    .filter((n) => existsSync(join(versions, n, "bin")))
    .sort(byVersion)
    .at(-1);
  return newest ? join(versions, newest, "bin") : null;
}

// ---- tabs ------------------------------------------------------------------------

/** Where iTerm2 is looked for. */
export const itermApp = (env = process.env) => env.RISA_ITERM_APP || "/Applications/iTerm.app";

/** A host program: VAR's value, else CMD on the PATH; under Vitest only the variable. */
const hostBin = (/** @type {string} */ cmd, /** @type {string} */ v, env = process.env) =>
  env[v] || (env.VITEST ? null : onPath(cmd, env));

/** The tmux to run (RISA_TMUX, else tmux on the PATH), or null. */
const tmuxBin = (env = process.env) => hostBin("tmux", "RISA_TMUX", env);

/** The tmux session the tabs open in. */
const tmuxSession = (env = process.env) => env.RISA_TMUX_SESSION || "risa";

/**
 * Where a tab opens here: iTerm2 when it is there and osascript on the PATH, else
 * tmux (RISA_TMUX, else on the PATH), else none; RISA_HOST_TABS (iterm or tmux)
 * takes only that one. WHERE names where it looked: iTerm2's folder, and
 * ", and no tmux on the PATH" when there is no tmux.
 * @returns {{ kind: "iterm" | "tmux" | null, where: string }}
 */
export function tabsHost(env = process.env) {
  const app = itermApp(env);
  const iterm = existsSync(app) && onPath("osascript", env) !== null;
  const tmux = tmuxBin(env) !== null;
  const where = tmux ? app : `${app}, and no tmux on the PATH`;
  const only = env.RISA_HOST_TABS;
  /** @type {"iterm" | "tmux" | null} */
  let kind = null;
  if (iterm && only !== "tmux") kind = "iterm";
  else if (tmux && only !== "iterm") kind = "tmux";
  return { kind, where };
}

/** Whether a tab can open here (tabsHost finds one). */
export const canOpenTabs = (env = process.env) => tabsHost(env).kind !== null;

/** The host's own commands, for a job that runs without a login shell's PATH: the tab tool of tabsHost's kind. */
export function hostTools(env = process.env) {
  const { kind } = tabsHost(env);
  return kind === "iterm" ? ["osascript"] : kind === "tmux" ? ["tmux"] : [];
}

/** The most seconds iTerm2 gets to answer one of the tab's AppleEvents (RISA-2298); AppleScript's own default is 120. */
export const TAB_EVENT_SECS = 20;
/** The exit of a tab iTerm2 didn't answer in time: no tab confirmed (one may still open late). */
export const TAB_HUNG = 124;

// argv: the command, the tab's title, "1" for the background. Each AppleEvent is bounded
// (with timeout), and a timed-out one (-1712: iTerm2 busy, or a dialog open in it) is
// passed on by every try, never taken as "no window" and tried again as a new window.
const TAB_SCRIPT = `on run argv
  set cmd to item 1 of argv
  set tabTitle to item 2 of argv
  set quiet to (item 3 of argv is "1")
  with timeout of ${TAB_EVENT_SECS} seconds
  tell application "iTerm2"
    if not quiet then activate
    -- current window is missing value when iTerm2 is hidden, minimised or has
    -- no key window (B-468): then the first window, else a new window.
    set theWindow to missing value
    try
      set theWindow to current window
    on error m number n
      if n is -1712 then error m number n
    end try
    if theWindow is missing value then
      try
        set theWindow to first window
      on error m number n
        if n is -1712 then error m number n
      end try
    end if
    set newSession to missing value
    if theWindow is not missing value then
      set previousTab to missing value
      try
        set previousTab to current tab of theWindow
      on error m number n
        if n is -1712 then error m number n
      end try
      try
        tell theWindow
          set newTab to (create tab with default profile)
        end tell
        set newSession to current session of newTab
      on error m number n
        if n is -1712 then error m number n
      end try
      if quiet and previousTab is not missing value then
        try
          tell previousTab to select
        on error m number n
          if n is -1712 then error m number n
        end try
      end if
    end if
    if newSession is missing value then
      set newWindow to (create window with default profile)
      set newSession to current session of newWindow
    end if
    tell newSession
      set name to tabTitle
      write text cmd
    end tell
  end tell
  end timeout
end run
`;

/**
 * LINE in a new tab titled TITLE, of tabsHost's kind. The caller checks canOpenTabs
 * first (with none here: code 1, nothing run).
 * @param {{ line: string, title: string, background?: boolean }} tab
 * @returns {{ ok: boolean, code: number }} osascript's or tmux's exit (stderr goes to ours)
 */
export function openTab({ line, title, background = false }, env = process.env) {
  const { kind } = tabsHost(env);
  if (kind === "tmux") return tmuxTab({ line, title, background }, env);
  if (kind === null) return { ok: false, code: 1 };
  // Bounded past the script's own event limit, so a hung osascript is killed, not waited on.
  const r = spawnSync("osascript", ["-", line, title, background ? "1" : "0"], {
    input: TAB_SCRIPT,
    stdio: ["pipe", "ignore", "pipe"],
    encoding: "utf8",
    timeout: (TAB_EVENT_SECS + 10) * 1000,
    killSignal: "SIGKILL",
    env,
  });
  if (r.stderr) process.stderr.write(r.stderr);
  const hung = r.error?.code === "ETIMEDOUT" || /\(-1712\)/.test(r.stderr ?? "");
  if (hung) {
    process.stderr.write(
      `iTerm2 didn't answer within ${TAB_EVENT_SECS}s (AppleEvent timed out); no tab confirmed; one may still open late: check before retrying; dismiss any iTerm2 dialog, or restart iTerm2\n`,
    );
    return { ok: false, code: TAB_HUNG };
  }
  const code = r.status ?? 1;
  return { ok: code === 0, code };
}

/**
 * LINE as the command of a new window titled TITLE in the tmux session: made
 * detached with it when the session isn't there.
 * @param {{ line: string, title: string, background: boolean }} tab
 */
function tmuxTab({ line, title, background }, env = process.env) {
  const bin = /** @type {string} */ (tmuxBin(env));
  const session = tmuxSession(env);
  const run = (/** @type {string[]} */ args, /** @type {"ignore" | "inherit"} */ err) =>
    spawnSync(bin, args, { stdio: ["ignore", "ignore", err], env });
  const window = ["-n", title, "-e", `PATH=${env.PATH ?? ""}`, line];
  // "=" names the session exactly: a bare -t matches by prefix (risa finds risa-x).
  const has = run(["has-session", "-t", `=${session}`], "ignore").status === 0;
  const r = has
    ? run(["new-window", ...(background ? ["-d"] : []), "-t", `=${session}:`, ...window], "inherit")
    : run(["new-session", "-d", "-s", session, ...window], "inherit");
  const code = r.status ?? 1;
  return { ok: code === 0, code };
}

// ---- notifications ---------------------------------------------------------------

/**
 * A desktop notification, bounded by SECONDS: through osascript when it is on the
 * PATH, else notify-send (RISA_NOTIFY_SEND, else on the PATH); null when neither is
 * (nothing shown), else runBounded's result.
 * @param {string} title
 * @param {string} text
 */
export async function notify(title, text, seconds = 5, env = process.env) {
  const osascript = onPath("osascript", env);
  if (!osascript) {
    const send = hostBin("notify-send", "RISA_NOTIFY_SEND", env);
    return send ? runBounded(send, [title, text], seconds) : null;
  }
  return runBounded(
    osascript,
    [
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      title,
      text,
    ],
    seconds,
  );
}

// ---- autostart -------------------------------------------------------------------

/** Milliseconds a bootout may take to finish, and a busy bootstrap to keep retrying. */
export const LAUNCHD_SETTLE_MS = 10_000;
/** Milliseconds between looks while a bootout finishes or a bootstrap retries. */
export const LAUNCHD_POLL_MS = 200;

/** Block this thread for MS milliseconds (launchd's calls are synchronous). */
const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Whether a failed bootstrap is launchd still busy with the job: error 5
 * (Input/output error), which it gives while a bootout of the same label is still
 * finishing (RISA-2018, RISA-3299). Pure.
 */
export const bootstrapBusy = (/** @type {{ status: number | null, stderr?: string, stdout?: string }} */ r) =>
  r.status === 5 || /\b5: Input\/output error/.test(`${r.stderr ?? ""}${r.stdout ?? ""}`);

/**
 * The user's LaunchAgents: where a job's plist goes, and launchd's view of it.
 * `bootout` returns before launchd has torn the job down, and a bootstrap in that
 * window fails with error 5, leaving nothing loaded (RISA-2018, RISA-3299): so
 * unload waits until the job is gone (up to LAUNCHD_SETTLE_MS), and load retries a
 * busy bootstrap (bootstrapBusy) for up to LAUNCHD_SETTLE_MS before it fails.
 */
export function launchd(env = process.env) {
  if (env.VITEST && (!env.RISA_LAUNCH_AGENTS_DIR || !env.RISA_LAUNCHCTL))
    throw new Error("host: a test must set RISA_LAUNCH_AGENTS_DIR and RISA_LAUNCHCTL");
  const dir = env.RISA_LAUNCH_AGENTS_DIR || join(homedir(), "Library/LaunchAgents");
  const bin = env.RISA_LAUNCHCTL || "launchctl";
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const domain = `gui/${uid}`;
  const call = (/** @type {string[]} */ args) =>
    spawnSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const loaded = (/** @type {string} */ label) => call(["print", `${domain}/${label}`]).status === 0;
  const asked = Number(env.RISA_LAUNCHD_SETTLE_MS);
  const settle = env.RISA_LAUNCHD_SETTLE_MS && asked >= 0 ? asked : LAUNCHD_SETTLE_MS;
  return {
    dir,
    domain,
    /** The plist's path for LABEL. */
    fileOf: (/** @type {string} */ label) => join(dir, `${label}.plist`),
    /** Whether LABEL's job is loaded. */
    loaded: (/** @type {string} */ label) => loaded(label),
    /**
     * Load the job in FILE: { ok, out } (on a failure, what failed and launchctl's
     * message). A missing FILE fails at once; a busy bootstrap is retried.
     */
    load: (/** @type {string} */ file) => {
      if (!existsSync(file)) return { ok: false, out: `launchctl bootstrap failed: no such file: ${file}` };
      const until = Date.now() + settle;
      let r = call(["bootstrap", domain, file]);
      while (r.status !== 0 && bootstrapBusy(r) && Date.now() < until) {
        pause(LAUNCHD_POLL_MS);
        r = call(["bootstrap", domain, file]);
      }
      const ok = r.status === 0;
      return { ok, out: ok ? "" : `launchctl bootstrap failed: ${(r.stderr || r.stdout || "").trim()}` };
    },
    /** Unload LABEL's job and wait until launchd has let it go (nothing loaded is no error). */
    unload: (/** @type {string} */ label) => {
      call(["bootout", `${domain}/${label}`]);
      const until = Date.now() + settle;
      while (loaded(label) && Date.now() < until) pause(LAUNCHD_POLL_MS);
    },
  };
}

/** The user's systemd units: where a job's service and timer go, and systemd's view of them. */
export function systemd(env = process.env) {
  if (env.VITEST && (!env.RISA_SYSTEMD_USER_DIR || !env.RISA_SYSTEMCTL))
    throw new Error("host: a test must set RISA_SYSTEMD_USER_DIR and RISA_SYSTEMCTL");
  const dir =
    env.RISA_SYSTEMD_USER_DIR ||
    join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "systemd/user");
  const bin = env.RISA_SYSTEMCTL || "systemctl";
  const call = (/** @type {string[]} */ args) =>
    spawnSync(bin, ["--user", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    dir,
    /** The service's and the timer's paths for LABEL. */
    filesOf: (/** @type {string} */ label) => [join(dir, `${label}.service`), join(dir, `${label}.timer`)],
    /** Whether LABEL's timer is active. */
    loaded: (/** @type {string} */ label) => call(["is-active", `${label}.timer`]).status === 0,
    /** Reload, enable and start LABEL's timer, and run its service once now: { ok, out }. */
    load: (/** @type {string} */ label) => {
      for (const args of [
        ["daemon-reload"],
        ["enable", "--now", `${label}.timer`],
        ["start", "--no-block", `${label}.service`],
      ]) {
        const r = call(args);
        if (r.status !== 0)
          return {
            ok: false,
            out: `systemctl --user ${args.join(" ")} failed: ${(r.stderr || r.stdout || "").trim()}`,
          };
      }
      return { ok: true, out: "" };
    },
    /** Disable LABEL's timer and stop its service (nothing there is no error). */
    unload: (/** @type {string} */ label) => {
      call(["disable", "--now", `${label}.timer`]);
      call(["stop", `${label}.service`]);
    },
    /** Forget LABEL's deleted units: a daemon-reload, { ok, out } (RISA-1468). */
    forget: () => reload(call),
  };
}

/** systemctl --user daemon-reload through CALL: { ok, out } (on a failure, what failed and systemctl's message). */
const reload = (
  /** @type {(args: string[]) => import("node:child_process").SpawnSyncReturns<string>} */ call,
) => {
  const r = call(["daemon-reload"]);
  return r.status === 0
    ? { ok: true, out: "" }
    : { ok: false, out: `systemctl --user daemon-reload failed: ${(r.stderr || r.stdout || "").trim()}` };
};

/** launchd keeps nothing once a job is booted out: forgetting is a no-op. */
const FORGOTTEN = () => ({ ok: true, out: "" });

/**
 * The autostart host: RISA_HOST_AUTOSTART (launchd or systemd), else the platform's
 * (darwin launchd, linux systemd); under Vitest it must be named. By label: the
 * job's files (filesOf; fileOf the first: the plist, or the service), whether it is
 * loaded, load ({ ok, out }), unload and forget ({ ok, out }: once its files are
 * deleted, systemd's daemon-reload; nothing on launchd).
 * @returns {{ kind: "launchd" | "systemd", dir: string, fileOf: (label: string) => string,
 *   filesOf: (label: string) => string[], loaded: (label: string) => boolean,
 *   load: (label: string) => { ok: boolean, out: string }, unload: (label: string) => void,
 *   forget: (label: string) => { ok: boolean, out: string } }}
 */
export function autostartHost(env = process.env, platform = process.platform) {
  const named = env.RISA_HOST_AUTOSTART;
  if (!named && env.VITEST) throw new Error("host: a test must set RISA_HOST_AUTOSTART (launchd or systemd)");
  const kind = named || { darwin: "launchd", linux: "systemd" }[/** @type {string} */ (platform)];
  if (!kind)
    throw new Error(`host: no autostart host on ${platform} (RISA_HOST_AUTOSTART: launchd or systemd)`);
  if (kind === "launchd") {
    const l = launchd(env);
    return {
      kind,
      dir: l.dir,
      fileOf: l.fileOf,
      filesOf: (label) => [l.fileOf(label)],
      loaded: l.loaded,
      load: (label) => l.load(l.fileOf(label)),
      unload: l.unload,
      forget: FORGOTTEN,
    };
  }
  if (kind === "systemd") {
    const s = systemd(env);
    return { kind, ...s, fileOf: (label) => s.filesOf(label)[0] };
  }
  throw new Error(`host: RISA_HOST_AUTOSTART is ${kind}, not launchd or systemd`);
}

/**
 * The services host: a long-running service's unit, chosen as autostartHost is
 * (RISA_HOST_AUTOSTART, else the platform's). By label: its file (fileOf: on launchd
 * ~/Library/LaunchAgents when it starts at login, else RISA_SERVICES_DIR or
 * ~/.risa/services; on systemd always the user unit folder), whether it is loaded,
 * load ({ ok, out }; systemd enables it only at login), unload, forget ({ ok, out }:
 * once its file is deleted, systemd's daemon-reload; nothing on launchd), and its pid
 * or null (launchctl print's `pid = `, systemctl's MainPID).
 * @returns {{ kind: "launchd" | "systemd", fileOf: (label: string, atLogin?: boolean) => string,
 *   loaded: (label: string) => boolean,
 *   load: (label: string, atLogin?: boolean) => { ok: boolean, out: string },
 *   unload: (label: string) => void, forget: (label: string) => { ok: boolean, out: string },
 *   pidOf: (label: string) => number | null }}
 */
export function serviceHost(env = process.env, platform = process.platform) {
  const { kind } = autostartHost(env, platform);
  const call = (/** @type {string} */ bin, /** @type {string[]} */ args) =>
    spawnSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (kind === "launchd") {
    if (env.VITEST && !env.RISA_SERVICES_DIR) throw new Error("host: a test must set RISA_SERVICES_DIR");
    const l = launchd(env);
    const dir = env.RISA_SERVICES_DIR || join(env.HOME || homedir(), ".risa/services");
    const fileOf = (/** @type {string} */ label, atLogin = false) =>
      atLogin ? l.fileOf(label) : join(dir, `${label}.plist`);
    return {
      kind,
      fileOf,
      loaded: l.loaded,
      load: (label, atLogin = false) => l.load(fileOf(label, atLogin)),
      unload: l.unload,
      forget: FORGOTTEN,
      pidOf: (label) => {
        const r = call(env.RISA_LAUNCHCTL || "launchctl", ["print", `${l.domain}/${label}`]);
        const m = r.status === 0 ? /^\s*pid = (\d+)\s*$/m.exec(r.stdout) : null;
        return m ? Number(m[1]) : null;
      },
    };
  }
  const s = systemd(env);
  const ctl = (/** @type {string[]} */ args) => call(env.RISA_SYSTEMCTL || "systemctl", ["--user", ...args]);
  const unit = (/** @type {string} */ label) => `${label}.service`;
  return {
    kind,
    fileOf: (label) => join(s.dir, unit(label)),
    loaded: (label) => ctl(["is-active", unit(label)]).status === 0,
    load: (label, atLogin = false) => {
      for (const args of [
        ["daemon-reload"],
        atLogin ? ["enable", "--now", unit(label)] : ["start", unit(label)],
      ]) {
        const r = ctl(args);
        if (r.status !== 0)
          return {
            ok: false,
            out: `systemctl --user ${args.join(" ")} failed: ${(r.stderr || r.stdout || "").trim()}`,
          };
      }
      return { ok: true, out: "" };
    },
    unload: (label) => {
      ctl(["stop", unit(label)]);
      ctl(["disable", unit(label)]);
    },
    forget: () => reload(ctl),
    pidOf: (label) => {
      const r = ctl(["show", "-p", "MainPID", "--value", unit(label)]);
      const pid = r.status === 0 ? Number(r.stdout.trim()) : 0;
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    },
  };
}

// ---- Claude Code's files ---------------------------------------------------------
//
// Which config folder a claude gets, first found wins: RISA_CLAUDE_CONFIG_DIR, the
// machine config's entry for the repo (machine.mjs: one folder, or one per role with
// an optional `default`; a pin), the current account's folder (the machine config's
// `accounts`, account.mjs), risa.json's `claude.configDir`, else Claude Code's own
// default (~/.claude). Any source whose folder is the default one gives dir null. A source that names folders only for other roles gives this
// role the default, so CLAUDE_CONFIG_DIR is unset rather than inherited; with no
// source at all the environment is left as it is. The folder holds the account, its
// transcripts and its .claude.json, so the usage and context readings follow it.

/** The variable that names the folder for every claude started here. */
export const CONFIG_DIR_VAR = "RISA_CLAUDE_CONFIG_DIR";
/** Claude Code's own variable for it. */
const CLAUDE_DIR = "CLAUDE_CONFIG_DIR";

/** The role a session kind runs as (the machine config's per-role keys). */
export const roleOfKind = (/** @type {string} */ kind) =>
  kind === "prd" ? "orchestrator" : kind === "plan" ? "planner" : kind;

/** A folder value: absolute, or `~/…` from the home; else null. */
const folderOf = (/** @type {unknown} */ v, env = process.env) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const p = v.startsWith("~/") ? join(env.HOME || homedir(), v.slice(2)) : v;
  return isAbsolute(p) && !/[\n\r\t]/.test(p) ? resolve(p) : null;
};

/**
 * The account a config folder value names: null for Claude Code's default folder
 * (~/.claude, with or without a trailing slash, from ENV's HOME) or no folder, else the
 * folder resolved (`~/…` from the home). The one rule every account comparison uses.
 * @param {string | null | undefined} dir
 */
export function accountKey(dir, env = process.env) {
  if (!dir) return null;
  const home = env.HOME || homedir();
  const p = resolve(dir.startsWith("~/") ? join(home, dir.slice(2)) : dir);
  return p === join(home, ".claude") ? null : p;
}

/**
 * @typedef {{ dir: string | null, from: string }} ClaudeChoice dir null: Claude
 *   Code's default; from: which source decided, in words
 */

/**
 * The config folder from its sources, first found wins. Null when none names one.
 * Pure. Throws on a RISA_CLAUDE_CONFIG_DIR that isn't an absolute path.
 * @param {{ env?: Record<string, string | undefined>, machine?: string | null,
 *   session?: { name: string, dir: string } | null,
 *   account?: { name: string, dir: string } | null, project?: unknown }} sources
 *   machine: the machine config's folder for this repo and role (claudeConfigDirOf),
 *   null when it names folders only for other roles, undefined when it names none;
 *   session: the account the session's record names (a listed one);
 *   account: the current account (none without the machine config's `accounts`);
 *   project: risa.json's claude.configDir
 * @returns {ClaudeChoice | null}
 */
export function claudeConfigDir({ env = process.env, machine, session, account, project } = {}) {
  const set = env[CONFIG_DIR_VAR];
  if (set) {
    const dir = folderOf(set, env);
    if (!dir) throw new Error(`${CONFIG_DIR_VAR} must be an absolute path (it is ${set})`);
    // Claude Code's default folder is the default from every source: CLAUDE_CONFIG_DIR unset.
    return { dir: accountKey(dir, env), from: CONFIG_DIR_VAR };
  }
  // A pin naming Claude Code's default folder is the default: CLAUDE_CONFIG_DIR unset.
  if (machine !== undefined) return { dir: accountKey(machine, env), from: "the machine config" };
  if (session) return { dir: accountKey(session.dir, env), from: `the session's account (${session.name})` };
  if (account) return { dir: accountKey(account.dir, env), from: `the current account (${account.name})` };
  const dir = folderOf(project, env);
  return dir ? { dir, from: "risa.json's claude.configDir" } : null;
}

const require = createRequire(import.meta.url);
/** A sibling module, synchronously; null when this copy of the host layer has none beside it. */
const sibling = (/** @type {string} */ name) => {
  try {
    return require(name);
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    if (code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND") return null;
    throw e;
  }
};

/**
 * The account NAME's session record (in MAIN's `.loops/.sessions`, RISA_SESSIONS_DIR's when
 * set) names in its `account`, when ACCOUNTS lists it; else null.
 * @param {string | null | undefined} main @param {string | null | undefined} name
 * @param {{ name: string, dir: string }[]} accounts
 */
function sessionAccount(main, name, accounts, env = process.env) {
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !accounts.length) return null;
  const dir = env.RISA_SESSIONS_DIR || (main ? join(main, ".loops", ".sessions") : null);
  if (!dir) return null;
  let account;
  try {
    account = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"))?.account;
  } catch {
    return null;
  }
  return typeof account === "string" ? (accounts.find((a) => a.name === account) ?? null) : null;
}

/**
 * The config folder for a claude started for MAIN's repo as ROLE, its sources read
 * now: SESSION (a session's name) puts its record's `account` after a repo's pin and
 * before the current account. Throws on a machine config that doesn't load.
 * @param {{ main?: string | null, role?: string, session?: string | null,
 *   env?: Record<string, string | undefined> }} at
 * @returns {ClaudeChoice | null}
 */
export function claudeChoiceFor({ main, role, session, env = process.env } = {}) {
  if (env[CONFIG_DIR_VAR]) return claudeConfigDir({ env });
  const machineMod = sibling("./machine.mjs");
  const machine = machineMod ? machineMod.loadMachineConfig({ env }) : null;
  const entry = main && machineMod ? machineMod.repoEntry(machine, main) : null;
  const account = machine ? sibling("./account.mjs")?.currentAccountOf(machine, env) : null;
  const own = machine && session ? sessionAccount(main, session, machineMod.accountsOf(machine), env) : null;
  let project;
  try {
    project = sibling("./config.mjs")?.loadConfig({ env }).config.claude?.configDir;
  } catch {
    /* no project config here: it names none */
  }
  return claudeConfigDir({
    env,
    machine: entry?.claudeConfigDir ? machineMod.claudeConfigDirOf(entry, role) : undefined,
    session: own,
    account,
    project,
  });
}

/**
 * ENV for a claude given CHOICE: CLAUDE_CONFIG_DIR set to its folder, unset for
 * Claude Code's default, and left as it is when nothing names one.
 * @param {Record<string, string | undefined>} env @param {ClaudeChoice | null} choice
 */
export function claudeEnv(env, choice) {
  const out = { ...env };
  if (!choice) return out;
  if (choice.dir) out[CLAUDE_DIR] = choice.dir;
  else delete out[CLAUDE_DIR];
  return out;
}

/** The same as the start of a shell command line (`CLAUDE_CONFIG_DIR=… `, `env -u … `, or ""). */
export const claudeEnvPrefix = (/** @type {ClaudeChoice | null} */ choice) =>
  !choice ? "" : choice.dir ? `${CLAUDE_DIR}=${shWord(choice.dir)} ` : `env -u ${CLAUDE_DIR} `;

/** A word safe in a shell line as is, else single-quoted. */
const shWord = (/** @type {string} */ s) =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The config folder a claude with ENV uses. */
export const claudeHome = (env = process.env) => env[CLAUDE_DIR] || join(homedir(), ".claude");

/**
 * The account a claude with ENV reads and spends: its config folder when it isn't
 * Claude Code's default, else null (the default account).
 */
export const claudeAccount = (env = process.env) => accountKey(env[CLAUDE_DIR], env);

/** Where a claude with ENV keeps its project transcripts. */
export const claudeProjects = (env = process.env) =>
  env.RISA_CLAUDE_PROJECTS || join(claudeHome(env), "projects");

/**
 * The global state file (.claude.json: trusted folders, the login) of a claude with ENV:
 * the config folder's, else the default account's in ENV's HOME (the process's when unset).
 */
export const claudeState = (env = process.env) =>
  env.RISA_CLAUDE_CONFIG ||
  (env[CLAUDE_DIR] ? join(env[CLAUDE_DIR], ".claude.json") : join(env.HOME || homedir(), ".claude.json"));

/** Claude Code's projects folder name for a working directory. */
export const projectFolder = (/** @type {string} */ dir) => dir.replace(/[^A-Za-z0-9]/g, "-");

/** Whether DIR has a saved Claude conversation under PROJECTS. */
export function hasConversation(/** @type {string} */ dir, projects = claudeProjects()) {
  const folder = join(projects, projectFolder(dir));
  if (!existsSync(folder)) return false;
  return readdirSync(folder).some((f) => f.endsWith(".jsonl"));
}

/** Whether STATE (a .claude.json) marks DIR, or a folder above it, trusted. Only read. */
export function folderTrusted(/** @type {string} */ dir, state = claudeState()) {
  /** @type {Record<string, { hasTrustDialogAccepted?: boolean }>} */
  let known;
  try {
    known = JSON.parse(readFileSync(state, "utf8")).projects ?? {};
  } catch {
    return false;
  }
  for (let d = dir; ; d = dirname(d)) {
    if (known[d]?.hasTrustDialogAccepted === true) return true;
    if (dirname(d) === d) return false;
  }
}

/**
 * Records DIR trusted in STATE (the .claude.json of the account the session runs under,
 * RISA-2675) before a launch there: Claude Code asks whether to trust a folder it hasn't
 * seen, and a git worktree isn't covered by a folder above it, so a session opened in a new
 * worktree sat on that dialog for hours. Only for a Risa checkout of a configured project:
 * MAIN itself or a folder in MAIN's .loops, MAIN holding a project config. Sets
 * projects[<dir>].hasTrustDialogAccepted, every other key kept; writes beside STATE and
 * renames it over (atomic, its mode kept); never makes STATE (no file: no account logged in
 * there, nothing to trust in). Returns null when it wrote or had nothing to do, else the
 * failure in words (the file and the cause), for the caller to say aloud.
 * @param {string} dir @param {{ main: string | null | undefined, state: string }} at
 * @returns {string | null}
 */
export function trustFolder(dir, { main, state }) {
  if (!main) return null;
  let real, root;
  try {
    real = realpathSync(dir);
    root = realpathSync(main);
    if (!sibling("./config.mjs")?.configIn(root)) return null;
  } catch (e) {
    // configIn answers null for an unconfigured repo: only a real fault lands here (two project
    // configs, a folder that can't be resolved), said aloud as a failed write is.
    return `couldn't record ${real ?? dir} trusted in ${state}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (real !== root && dirname(real) !== join(root, ".loops")) return null;
  if (!existsSync(state)) return null;
  const tmp = `${state}.risa-${process.pid}.tmp`;
  try {
    const mode = statSync(state).mode & 0o777;
    const data = JSON.parse(readFileSync(state, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not a JSON object");
    const projects = data.projects && typeof data.projects === "object" ? data.projects : {};
    if (projects[real]?.hasTrustDialogAccepted === true) return null;
    data.projects = { ...projects, [real]: { ...projects[real], hasTrustDialogAccepted: true } };
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
    renameSync(tmp, state);
    return null;
  } catch (e) {
    rmSync(tmp, { force: true });
    return `couldn't record ${real} trusted in ${state}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
/**
 * The settings file a session of KIND runs with (claude --settings), or null: the
 * context hook and the usage status line for orchestrators, planners and backlog sessions,
 * and the inbox session's own (one --settings: its effort and fast mode as well).
 */
export function settingsFor(/** @type {string} */ kind) {
  if (kind === "prd" || kind === "plan" || kind === "backlog") return join(HERE, "../context-settings.json");
  if (kind === "inbox") return join(HERE, "../inbox-settings.json");
  return null;
}

// ---- Claude Code's unused load (RISA-1323) ------------------------------------------
//
// A managed session (orchestrator, planner, slice, side, backlog, inbox, tender, coordinator) starts
// without Claude Code's fixed load it never uses, about 39k tokens a session:
//   connectors  the claude.ai connectors (disableClaudeAiConnectors and
//               ENABLE_CLAUDEAI_MCP_SERVERS=false) and the Artifact tool that comes
//               with them (enableArtifact false, CLAUDE_CODE_DISABLE_ARTIFACT)
//   plugins     the built-in plugins that add tools or skills (easel's chart tool,
//               plugin-authoring, mermaid) and every plugin the account's own
//               settings.json turns on, each `false` in enabledPlugins
//   skills      Claude Code's bundled skills (disableBundledSkills,
//               CLAUDE_CODE_DISABLE_BUNDLED_SKILLS) and the account's own and
//               claude.ai-synced skills (<config folder>/skills), each "off" in
//               skillOverrides
// The project's own MCP servers (.mcp.json), plugins and skills (.claude/) and the
// built-in tools stay. risa.json's `roles.<role>.session.keep` lists the ones a role keeps.

/** What a managed session drops. */
export const SESSION_DROPS = /** @type {const} */ (["connectors", "plugins", "skills"]);
/** The roles that drop it (roleOfKind's names). */
const DROPPING_ROLES = new Set([
  "orchestrator",
  "planner",
  "slice",
  "side",
  "backlog",
  "inbox",
  "tender",
  "coordinator",
]);
/** The built-in plugins with a tool or skill of their own (`<name>@builtin`). */
const LOADED_BUILTINS = ["cc-plugin-easel", "cc-plugin-plugin-authoring", "cc-plugin-mermaid"];

/** FILE's JSON, or null. */
const jsonOr = (/** @type {string} */ file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/**
 * The plugins and skills a config folder HOME brings every session: the plugin ids its
 * settings.json turns on, and the names of its own skills (skills/<name>/SKILL.md) and
 * its claude.ai-synced ones (skills/synced/<bucket>/manifest.json). Only read.
 * @param {string} home
 * @returns {{ plugins: string[], skills: string[] }}
 */
export function accountLoad(home) {
  const on = jsonOr(join(home, "settings.json"))?.enabledPlugins;
  const plugins =
    on && typeof on === "object" ? Object.keys(on).filter((id) => on[id] === true && id !== "__proto__") : [];
  /** @type {Set<string>} */
  const skills = new Set();
  const dirs = (/** @type {string} */ dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter(
        (d) => d.isDirectory() && !d.name.startsWith("."),
      );
    } catch {
      return [];
    }
  };
  const own = join(home, "skills");
  for (const d of dirs(own))
    if (d.name !== "synced" && existsSync(join(own, d.name, "SKILL.md"))) skills.add(d.name);
  for (const b of dirs(join(own, "synced"))) {
    const listed = jsonOr(join(own, "synced", b.name, "manifest.json"))?.skills;
    if (Array.isArray(listed))
      for (const s of listed) if (s && typeof s.name === "string" && s.name) skills.add(s.name);
  }
  return { plugins, skills: [...skills].sort() };
}

/**
 * The settings that drop DROPS (some of SESSION_DROPS), LOAD the account's own plugins
 * and skills (accountLoad); null when DROPS is empty. Pure.
 * @param {readonly string[]} drops
 * @param {{ plugins: string[], skills: string[] }} load
 * @returns {Record<string, any> | null}
 */
export function dropSettings(drops, load = { plugins: [], skills: [] }) {
  if (!drops.length) return null;
  /** @type {Record<string, any>} */
  const out = {};
  /** @type {Record<string, string>} */
  const env = {};
  if (drops.includes("connectors")) {
    out.disableClaudeAiConnectors = true;
    out.enableArtifact = false;
    env.ENABLE_CLAUDEAI_MCP_SERVERS = "false";
    env.CLAUDE_CODE_DISABLE_ARTIFACT = "1";
  }
  if (drops.includes("plugins"))
    out.enabledPlugins = Object.fromEntries(
      [...LOADED_BUILTINS.map((p) => `${p}@builtin`), ...load.plugins].map((id) => [id, false]),
    );
  if (drops.includes("skills")) {
    out.disableBundledSkills = true;
    env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS = "1";
    if (load.skills.length) out.skillOverrides = Object.fromEntries(load.skills.map((s) => [s, "off"]));
  }
  out.env = env;
  return out;
}

/** BASE (a settings object, or null) with EXTRA's keys over it, the env blocks merged. Pure. */
export function withSettings(
  /** @type {Record<string, any> | null} */ base,
  /** @type {Record<string, any> | null} */ extra,
) {
  if (!extra) return base;
  if (!base) return extra;
  return { ...base, ...extra, env: { ...(base.env ?? {}), ...(extra.env ?? {}) } };
}

/** The role a session KIND named SESSION drops for: the tender and the coordinator run as the kind backlog. */
export const dropRoleOf = (/** @type {string} */ kind, /** @type {string | null} */ session = null) =>
  kind === "backlog" && session === "tender"
    ? "tender"
    : kind === "backlog" && session === "coordinator"
      ? "coordinator"
      : roleOfKind(kind);

/** risa.json's `roles.<ROLE>.session.keep`, or none (no config here: none). */
function keepOf(/** @type {string} */ role, env = process.env) {
  try {
    const keep = sibling("./config.mjs")?.loadConfig({ env }).config.roles?.[role]?.session?.keep;
    return Array.isArray(keep) ? keep : [];
  } catch {
    return [];
  }
}

/**
 * The settings a ROLE's claude with ENV (its config folder set) drops its unused load
 * with; null for a role that drops none, or one that keeps it all. KEEP: what it keeps
 * (default: risa.json's `roles.<role>.session.keep`).
 * @param {string} role
 * @param {{ env?: Record<string, string | undefined>, keep?: readonly string[] }} [opts]
 */
export function dropsFor(role, { env = process.env, keep } = {}) {
  if (!DROPPING_ROLES.has(role)) return null;
  const kept = keep ?? keepOf(role, env);
  return dropSettings(
    SESSION_DROPS.filter((d) => !kept.includes(d)),
    accountLoad(claudeHome(env)),
  );
}

/** The status line's windows: Claude Code's key, and ours. */
const RATE_WINDOWS = /** @type {const} */ ([
  ["five_hour", "fiveHour"],
  ["seven_day", "sevenDay"],
  ["spend_limit", "spend"],
]);

/**
 * A hook's or status line's input as Claude Code hands it, in our words; null for
 * anything that isn't a JSON object. Fields it lacks are null (windows: those it has,
 * their values as given). Pure. The shapes, confirmed against Claude Code 2.1.331:
 *   every hook   session_id, transcript_path, cwd, hook_event_name; a subagent's call
 *                agent_id, agent_type, agent_transcript_path?
 *   tool hooks   tool_name, tool_input, tool_use_id
 *   UserPromptSubmit  prompt (its text only: nothing marks a task notification or
 *                another session's message apart from a typed prompt), permission_mode
 *   Notification  notification_type (permission_prompt, idle_prompt, auth_success,
 *                elicitation_dialog, …), message
 *   StopFailure  error (authentication_failed, billing_error, rate_limit, overloaded,
 *                server_error, unknown, …), error_details?: no reset time of its own
 *   status line  session_id, transcript_path, cwd, model, …, rate_limits?: { five_hour?:
 *                { used_percentage, resets_at }, seven_day?, spend_limit?: { …, used_usd?,
 *                limit_usd?, period? } }, resets_at in Unix seconds; only for a subscriber
 *                (or a gateway with a spend limit), after the first API response
 * @param {unknown} input the raw text or the parsed value
 */
export function claudeInput(input) {
  let v = input;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = /** @type {any} */ (v);
  const str = (/** @type {unknown} */ x) => (typeof x === "string" ? x : null);
  const rl = o.rate_limits && typeof o.rate_limits === "object" ? o.rate_limits : null;
  /** @type {Record<string, { percent: unknown, resetsAt: unknown, usedUsd: unknown, limitUsd: unknown, period: unknown }>} */
  const windows = {};
  for (const [key, name] of RATE_WINDOWS) {
    const w = rl?.[key];
    if (w && typeof w === "object")
      windows[name] = {
        percent: w.used_percentage,
        resetsAt: w.resets_at,
        usedUsd: w.used_usd,
        limitUsd: w.limit_usd,
        period: w.period,
      };
  }
  return {
    event: str(o.hook_event_name),
    sessionId: str(o.session_id),
    cwd: str(o.cwd),
    transcript: str(o.transcript_path),
    /** The subagent's id, its `agent-` cut off; "" for the session itself. */
    agent: o.agent_id == null ? "" : String(o.agent_id).replace(/^agent-/, ""),
    agentType: str(o.agent_type) || null,
    agentTranscript: str(o.agent_transcript_path),
    tool: str(o.tool_name),
    toolInput: o.tool_input,
    toolUseId: str(o.tool_use_id) || null,
    /** A UserPromptSubmit's prompt text. */
    prompt: str(o.prompt),
    /** A Notification's kind (`notification_type`) and its message. */
    notificationType: str(o.notification_type),
    message: str(o.message),
    error: str(o.error),
    errorDetails: str(o.error_details),
    /** Reset times a StopFailure may carry, as given (no documented one). */
    resets: [o.resets_at, rl?.resets_at],
    windows,
  };
}

// ---- the command line ------------------------------------------------------------

/** A line of gh's stderr that is only noise, dropped on its way to ours (RISA-1451). */
export function ghNoiseLine(/** @type {string} */ line) {
  return /Event subscriptions are in preview/i.test(line);
}

/** The exit of a child that ended with CODE or SIGNAL, as runCli gives it. */
const exitOf = (/** @type {number | null} */ code, /** @type {string | null} */ signal) =>
  signal ? 128 + (osConstants.signals[/** @type {NodeJS.Signals} */ (signal)] ?? 0) : (code ?? 1);

/**
 * CLI ARGS run with this process's stdio: its exit, 127 when it can't start,
 * 128 + the signal's number when one ended it. gh's stderr is relayed line by line
 * as it comes, its noise (ghNoiseLine) dropped, so its exit comes as a promise.
 * @param {string} cli claude, codex or gh
 * @param {string[]} args
 * @returns {number | Promise<number>}
 */
function runCli(cli, args, env = process.env) {
  let run = env;
  try {
    if (cli === CLAUDE) run = claudeEnv(env, claudeChoiceFor({ main: mainOf(process.cwd()), env }));
  } catch (e) {
    console.error(`host: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  if (cli === GH) return relayGh(args, run);
  const r = spawnSync(cli === CLAUDE ? claudeBin(env) : cli, args, { stdio: "inherit", env: run });
  if (r.error) {
    console.error(`host: ${cli}: ${r.error.message}`);
    return 127;
  }
  return exitOf(r.status, r.signal);
}

/** gh ARGS with stdin and stdout inherited and its stderr relayed whole lines at a time, its noise dropped. */
function relayGh(/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ env) {
  return new Promise((resolve) => {
    let rest = "";
    let done = false;
    const pass = (/** @type {string} */ line) => {
      if (!ghNoiseLine(line)) process.stderr.write(line);
    };
    const end = (/** @type {number} */ code) => {
      if (done) return;
      done = true;
      if (rest) pass(rest);
      rest = "";
      resolve(code);
    };
    const child = spawn(GH, args, { stdio: ["inherit", "inherit", "pipe"], env });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (/** @type {string} */ chunk) => {
      rest += chunk;
      for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
        pass(rest.slice(0, i + 1));
        rest = rest.slice(i + 1);
      }
    });
    child.on("error", (e) => {
      console.error(`host: ${GH}: ${e.message}`);
      end(127);
    });
    child.on("close", (code, signal) => end(exitOf(code, signal)));
  });
}

/** The settings that turn Claude Code's auto memory off when OFF, else null. Pure. */
export const memoryOffSettings = (/** @type {boolean} */ off) => (off ? { autoMemoryEnabled: false } : null);

/** The memory reader (backlog/memory-retired.mjs), two folders above this module's own. */
const RETIRED_SCRIPT = join(HERE, "../../backlog/memory-retired.mjs");
/** How long the reader may take before the launch counts memory as on. */
export const MEMORY_OFF_MS = 5_000;

/**
 * Whether MAIN's project retired its Claude auto memory (RISA-1957): the reader asked as
 * a child process (its store module's top-level await keeps it from `sibling`), true only
 * on its exit 0. No MAIN, a missing script (a host layer with no backlog/ beside it), a
 * timeout, a signal or any other exit: false, and the launch goes on as before.
 * @param {string | null | undefined} main
 * @param {Record<string, string | undefined>} [env]
 * @param {{ script?: string, timeoutMs?: number }} [opts] the reader and its wait (tests)
 */
export function memoryOff(
  main,
  env = process.env,
  { script = RETIRED_SCRIPT, timeoutMs = MEMORY_OFF_MS } = {},
) {
  if (!main || !existsSync(script)) return false;
  const r = spawnSync(process.execPath, [script, main], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
    timeout: timeoutMs,
  });
  // The reader answers by exit code: 0 retired, 2 not retired whatever stderr holds (its
  // config load may warn). 3 is a failure it caught and 1 an uncaught one (Node's own
  // exit): those and any other status are a broken reader (RISA-3626).
  const said = lastLine(r.stderr);
  if (!r.error && r.signal === null && (r.status === 0 || r.status === 2)) return r.status === 0;
  // A reader that broke reads as "not retired", said in one line: never silently.
  const err = /** @type {NodeJS.ErrnoException | undefined} */ (r.error);
  const cause =
    err?.code === "ETIMEDOUT"
      ? `no answer in ${timeoutMs} ms`
      : err
        ? err.message
        : r.signal
          ? `killed by ${r.signal}`
          : `exit ${r.status}${said ? `: ${said}` : ""}`;
  console.error(`host: the memory reader ${script} failed (${cause}); auto memory stays on`);
  return false;
}

/** TEXT's last line that says something, or "". */
const lastLine = (/** @type {string | null | undefined} */ text) =>
  (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? "";

/** The main checkout of DIR's repo (its first worktree), or null outside one. */
export function mainOf(/** @type {string} */ dir) {
  const r = spawnSync("git", ["-C", dir, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return r.status === 0 ? r.stdout.split("\n")[0]?.replace(/^worktree /, "") || null : null;
}

/**
 * The settings a session of KIND named SESSION runs with, as one line of JSON (claude
 * --settings takes it as is), or "": its kind's settings file (settingsFor) with what its
 * role drops (dropsFor) on its claude's ENV, and auto memory off when MEMORYOFF.
 */
export function sessionSettings(
  /** @type {string} */ kind,
  env = process.env,
  /** @type {string | null} */ session = null,
  /** @type {{ memoryOff?: boolean }} */ { memoryOff: off = false } = {},
) {
  const file = settingsFor(kind);
  let settings = withSettings(file ? jsonOr(file) : null, dropsFor(dropRoleOf(kind, session), { env }));
  // A side agent in a tab (RISA-1926) carries its job's result writer, as a headless one
  // does, and the context settings' hooks and status line: the context watch (context.mjs,
  // with a side's limits, RISA-1928) and the usage readers, so the drain reads its own
  // account's usage. Not their permissions: a side agent lands, rotates and ends nothing.
  if (kind === "side") {
    const watch = jsonOr(join(HERE, "../context-settings.json")) ?? {};
    /** @type {Record<string, any[]>} */
    const hooks = { ...settings?.hooks };
    for (const [event, list] of Object.entries(watch.hooks ?? {}))
      if (Array.isArray(list)) hooks[event] = [...(hooks[event] ?? []), ...list];
    settings = {
      ...settings,
      ...(watch.statusLine ? { statusLine: watch.statusLine } : {}),
      hooks: { ...hooks, Stop: [...(hooks.Stop ?? []), JOB_RESULT_HOOK] },
    };
  }
  settings = withSettings(settings, memoryOffSettings(off));
  return settings ? JSON.stringify(settings) : "";
}

/** A side session's Stop hook (RISA-1202): the job's result writer, which never fails the hook. */
export const JOB_RESULT_HOOK = Object.freeze({
  hooks: [
    {
      type: "command",
      command: `node ${JSON.stringify(join(HERE, "../dispatch/job-agent.mjs"))} stop-hook 2>/dev/null || true`,
      timeout: 10,
    },
  ],
});

/**
 * session.sh's three lines for a session of KIND in MAIN's repo, named SESSION (the CLI's
 * claude-session); DIR, where it runs, recorded trusted first (trustFolder).
 */
export function sessionLines(
  /** @type {string} */ kind,
  /** @type {string} */ main,
  env = process.env,
  /** @type {string | null} */ session = null,
  /** @type {string | null} */ dir = null,
) {
  const choice = claudeChoiceFor({ main, role: roleOfKind(kind), session, env });
  // Trusted under the account the session runs under (the choice), not the caller's (RISA-2675).
  const failed = dir ? trustFolder(dir, { main, state: claudeState(claudeEnv(env, choice)) }) : null;
  if (failed)
    console.error(`host: ${failed}; the session starts, and may stop on Claude Code's trust dialog`);
  const set = !choice ? "" : choice.dir ? `${CLAUDE_DIR}=${choice.dir}` : CLAUDE_DIR;
  // Auto memory off for a project that retired it (RISA-1957): the settings key, never the variable.
  const settings = sessionSettings(kind, claudeEnv(env, choice), session, {
    memoryOff: memoryOff(main, env),
  });
  return `${set}\n${settings}\n${settingsFor(kind) ? "hooks" : ""}\n`;
}

if (isMain(import.meta.url)) {
  const [cmd, line, title, background, ...rest] = process.argv.slice(2);
  const usage = () => {
    console.error(
      "usage: host.mjs tab <line> <title> <0|1> | claude|codex|gh <arg>… | node-dir <version> | claude-session <kind> <main> [<session> [<dir>]]",
    );
    process.exit(2);
  };
  if (cmd && CLIS.includes(cmd)) {
    const code = runCli(cmd, process.argv.slice(3));
    // exitCode, not exit, for gh: its relayed stderr reaches a pipe before the process ends.
    if (typeof code === "number") process.exit(code);
    code.then((c) => (process.exitCode = c));
  } else if (cmd === "claude-session") {
    if (!line || !title || rest.length > 1) usage();
    try {
      // exitCode, not exit: the lines reach a pipe before the process ends.
      process.stdout.write(
        sessionLines(
          /** @type {string} */ (line),
          /** @type {string} */ (title),
          process.env,
          background || null,
          rest[0] || null,
        ),
      );
    } catch (e) {
      console.error(`host: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 2;
    }
  } else if (cmd === "node-dir") {
    if (!line || title !== undefined) usage();
    const dir = nvmNode(/** @type {string} */ (line));
    // exitCode, not exit: the line reaches a pipe before the process ends.
    if (dir) console.log(dir);
    process.exitCode = dir ? 0 : 1;
  } else {
    if (
      cmd !== "tab" ||
      line == null ||
      title == null ||
      !["0", "1"].includes(background ?? "") ||
      rest.length
    )
      usage();
    // exitCode, not exit: the line reaches a pipe before the process ends.
    const host = tabsHost();
    if (!host.kind) {
      console.log(host.where);
      process.exitCode = NO_TABS;
    } else {
      const r = openTab({
        line: /** @type {string} */ (line),
        title: /** @type {string} */ (title),
        background: background === "1",
      });
      if (r.ok) console.log(host.kind);
      // osascript's or tmux's own NO_TABS is still a failure, never "no tabs here".
      process.exitCode = r.ok ? 0 : r.code === NO_TABS ? 1 : r.code;
    }
  }
}
