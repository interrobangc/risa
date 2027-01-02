// A session's hook starts the message watcher when none runs (offload-last-hop-4): the waits'
// own pickups kept mail moving with the dispatcher stopped until now, and a drained dispatcher
// starts no watcher. startWatch starts `message-pickup.ts watch --main <main> --auto` detached
// (with no inbox store it only sweeps),
// without RISA_MESSAGES_DIR (the mailbox is the main checkout's own) or the session's own name
// and socket, when no live pid holds the watcher's lock: at most once a minute for a checkout
// (the stamp `.loops/.messages-watch-start`, its time), and never with RISA_MESSAGES_WATCH=off or
// RISA_WATCH_START=off (hooks start none: the tests' env sets it, test-env.mjs).
// Two hooks that start one at once leave one watcher: the lock's loser exits.
//
// Callers: the sessions' hooks on UserPromptSubmit and PostToolUse (startEvent), never failing the
// hook; mailbox-move.ts moveMail after it frees the lock, past the stamp (FORCE).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dropSeatLaunch } from "../store/seat-launch.ts";
import { liveHolder, watchLockOf } from "./watch-lock.ts";

// Loaded on the call: the hub's child imports this module and stays light (scheduling/page.test.mjs).
const require = createRequire(import.meta.url);

/** How often a checkout's hooks may start a watcher. */
export const START_EVERY_MS = 60_000;

/** The stamp of a checkout's last start, in its `.loops/`. */
export const START_STAMP = ".messages-watch-start";

/** The hook events that start a watcher: a turn's start and each finished call (or no event named). */
export const START_EVENTS = ["UserPromptSubmit", "PostToolUse"];

/** Whether the hook INPUT is one that starts a watcher (START_EVENTS, or no event named). Pure. */
export const startEvent = (input: any): boolean => {
  const event = input?.hook_event_name;
  return event === undefined || event === null || START_EVENTS.includes(event);
};

/** The command that runs a watcher: the one front messaging names, as it starts it by path. */
const PICKUP = fileURLToPath(new URL("../commands/message-pickup.ts", import.meta.url));

/**
 * The watcher MAIN's own pinned release runs, when that release is installed here, else this code's: a
 * session on another release starts no watcher of that one (RISA-5318). The session's own RISA_CONFIG
 * may be another checkout's, so it isn't read. A pin that can't be read or isn't installed is said on stderr.
 */
export function pinnedPickup(main: string, env: NodeJS.ProcessEnv): string {
  const { pinIn, pinnedConfig } =
    require("../config/project-pin.ts") as typeof import("../config/project-pin.ts");
  let pin: string | null;
  const own = (why: string) => {
    console.error(
      `watch-start: ${main}'s ${why}: its message watcher starts from the release this session runs`,
    );
    return PICKUP;
  };
  try {
    const file = pinnedConfig({ ...env, RISA_CONFIG: undefined }, main);
    pin = file ? pinIn(file) : null;
  } catch (e) {
    return own(`pin can't be read (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!pin) return PICKUP;
  const release = join(env.HOME || homedir(), ".risa", "releases", `v${pin}`);
  const pinned = join(release, "loops", "commands", "message-pickup.ts");
  return existsSync(pinned) ? pinned : own(`pinned v${pin} has no message watcher here`);
}

/**
 * The env a started watcher runs under: ENV less the mailbox folder and the starting session's own, its launch
 * too: the watcher outlives the session, and as its launch would be refused once that one's seat is taken. Pure.
 */
export function watcherEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {
    RISA_MESSAGES_DIR: _dir,
    RISA_SESSION_NAME: _name,
    CLAUDE_CODE_MESSAGING_SOCKET: _socket,
    ...rest
  } = env;
  dropSeatLaunch(rest);
  return rest;
}

/**
 * A message watcher's command line, as `ps` gives it: it names no folder, as a release before this
 * one runs it from `loops/review/` and one checkout may hold either's.
 */
export const WATCHER_ARGS = /message-pickup\.(?:mjs|ts) watch(\s|$)/;

/**
 * The one start of a message watcher, the dispatcher's and a hook's: `message-pickup.ts watch --main MAIN` detached by path under watcherEnv(ENV), with
 * `--auto` (AUTO: it records its own inbox store), run from PICKUP; its pid. A start that fails is said on stderr, naming MAIN.
 */
export function spawnWatcher(
  main: string,
  env: NodeJS.ProcessEnv,
  { auto = false, pickup = PICKUP }: { auto?: boolean; pickup?: string } = {},
): number | undefined {
  const args = [pickup, "watch", "--main", main, ...(auto ? ["--auto"] : [])];
  const child = spawn(process.execPath, args, {
    cwd: main,
    detached: true,
    stdio: "ignore",
    env: watcherEnv(env),
  });
  child.on("error", (e: Error) =>
    console.error(`watch-start: the message watcher didn't start in ${main}: ${e.message}`),
  );
  child.unref();
  return child.pid;
}

/** Starts the watcher for MAIN detached under ENV: its pid (undefined: no spawn). */
export type Launch = (main: string, env: NodeJS.ProcessEnv) => number | undefined;

const launchWatcher: Launch = (main, env) =>
  spawnWatcher(main, env, { auto: true, pickup: pinnedPickup(main, env) });

/** Whether MAIN's stamp says a start was made less than START_EVERY_MS before NOW. */
function startedLately(stamp: string, now: number): boolean {
  try {
    const at = statSync(stamp).mtimeMs;
    return at <= now && now - at < START_EVERY_MS;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/**
 * Starts MAIN's message watcher when none runs (the header says when): the started pid, or null
 * when none was started. FORCE (the mailbox move's) starts one past the stamp; LAUNCH is tests'.
 * Throws on an unwritable stamp: a hook's caller says it in one line.
 */
export function startWatch(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
  { force = false, launch = launchWatcher }: { force?: boolean; launch?: Launch } = {},
): number | null {
  if (env.RISA_MESSAGES_WATCH === "off" || env.RISA_WATCH_START === "off") return null;
  if (liveHolder(watchLockOf(main)) !== null) return null;
  const loops = join(main, ".loops");
  const stamp = join(loops, START_STAMP);
  if (!force && startedLately(stamp, now)) return null;
  mkdirSync(loops, { recursive: true });
  writeFileSync(stamp, `${process.pid}\n`);
  utimesSync(stamp, now / 1000, now / 1000);
  return launch(main, env) ?? null;
}

/**
 * startWatch for a hook's INPUT, for the session whose records are in SESSIONS
 * (`<main>/.loops/.sessions`, else none): only on START_EVENTS; a failure is one stderr line, never the hook's.
 */
export function hookStartWatch(input: any, sessions: string, env: NodeJS.ProcessEnv, now: number): void {
  // Only a checkout's own sessions folder: a test's or a tool's elsewhere names no checkout.
  if (!startEvent(input) || basename(sessions) !== ".sessions" || basename(dirname(sessions)) !== ".loops")
    return;
  try {
    startWatch(dirname(dirname(sessions)), env, now);
  } catch (e) {
    process.stderr.write(
      `watch-start: no message watcher was started: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}\n`,
    );
  }
}
