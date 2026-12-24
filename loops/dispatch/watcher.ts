// The dispatcher's message watcher as a step of the tick (RISA-5075): who holds its lock, the decision, and
// the real watcher started and stopped.
import { spawnSync } from "node:child_process";
import { inboxStore, loadConfig } from "../config/config.ts";
import {
  WATCHER_ARGS,
  inboxKey,
  recordWatchedInbox,
  spawnWatcher,
  watchLockOf,
  watchedInbox,
} from "../messaging/door.ts";
import { lockHolder } from "./lock-holder.ts";
import { pause } from "./lock.ts";
import type { pathsOf } from "./state.ts";
import type { Mode, Step, StepFacts } from "./step.ts";

/**
 * Who holds the watcher's lock: the live pid, and whether it runs the watcher. A reader's own
 * pickup pass (messaging's pickupPass, run by `risa messages` while no watcher is live)
 * and a mailbox move hold it too, and neither is the dispatcher's to stop: it ended live
 * sessions' waits with TERM (RISA-3506, RISA-2592). A holder ps can't read is taken for none.
 */
export function watchHolder(p: ReturnType<typeof pathsOf>): { pid: number; watcher: boolean } | null {
  const pid = lockHolder(watchLockOf(p.main));
  if (!pid) return null;
  const r = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
  if (r.error) console.error(`watcher.ts: ps can't say what pid ${pid} runs: ${r.error.message}`);
  return { pid, watcher: WATCHER_ARGS.test(r.stdout ?? "") };
}

/**
 * What the dispatcher does with the message watcher: start one when it may run here (HOLDS:
 * the home read, the watch on) and none is live, stop the live one only when the watch is
 * switched OFF (offload-last-hop-4: a watcher stays up while any session is live, whatever the
 * home or the inbox), restart the live one when its inbox store or mode changed since its start
 * (RISA-1107) and it may run here, else nothing.
 */
export const watcherAction = ({
  holds,
  alive,
  changed = false,
  off = false,
}: {
  holds: boolean;
  alive: boolean;
  changed?: boolean;
  off?: boolean;
}): "start" | "stop" | "restart" | "none" =>
  !alive ? (holds && !off ? "start" : "none") : off ? "stop" : holds && changed ? "restart" : "none";

/** AWAY starts it in away mode (`--away`): only this machine's own live sessions' messages. */
export type Watcher = {
  spawn: (main: string, env: NodeJS.ProcessEnv, opts?: { away?: boolean }) => number | undefined;
  kill: (pid: number) => void;
};

/**
 * The real watcher, for the long-running loop alone: messaging's spawnWatcher (detached by
 * path, never imported here; without RISA_MESSAGES_DIR: the mailbox is the main checkout's own),
 * with `--away` in away mode; stopped with TERM.
 */
export const realWatcher: Watcher = {
  spawn: (main, env, { away = false } = {}) => spawnWatcher(main, env, { away }),
  kill: (pid) => process.kill(pid, "SIGTERM"),
};

/** Stops a live watcher (the loop's start and each re-exec's): the next tick starts one on the current code. */
export function stopWatcher(p: ReturnType<typeof pathsOf>, kill = realWatcher.kill) {
  const holder = watchHolder(p);
  if (!holder?.watcher) return null;
  const live = holder.pid;
  try {
    kill(live);
  } catch {
    // fallback: gone already
  }
  recordWatchedInbox(p, null);
  return live;
}

type Facts = Pick<StepFacts, "p" | "env"> & { mode: Pick<Mode, "dryRun"> };
/** HOME: whether the project has one; HOLDS: whether it is here, null when it couldn't be read. WATCHER null: a tick alone, which starts none. */
type Earlier = { home: boolean; holds: boolean | null; homeRead: boolean; watcher: Watcher | null };

/**
 * The message watcher (messaging's), after the home step and paused or not: a
 * message is not work. Only the long-running loop passes a real one; a dry run prints.
 * Home mode where this machine holds the home, away mode where the home is elsewhere or
 * unknown. A live one is stopped only for RISA_MESSAGES_WATCH=off: one whose project has no
 * inbox any more (no home step), or whose home couldn't be read, is left running (it stays up
 * while any session is live, offload-last-hop-4); one whose inbox store or mode changed since its
 * start (its record beside the lock) is restarted.
 * A failure of its own reads ends the tick, as thrown; one of the start or the stop is a line.
 */
export const watcherStep: Step<Earlier, void, Facts> = {
  name: "messages",
  runs: () => true,
  fails: "throws",
  step({ p, env, mode: { dryRun } }, { home, holds, homeRead, watcher }, say) {
    const lockFile = watchLockOf(p.main);
    const holder = watchHolder(p);
    const live = holder?.watcher ? holder.pid : null;
    if (!((home && holds !== null) || (holds === null && live && (watcher || dryRun)))) return;
    /** The inbox store as the config is now (inboxKey); undefined: the config didn't load. */
    let inbox: ReturnType<typeof inboxKey> | undefined;
    const awayMode = holds === false;
    if (holds !== null)
      try {
        inbox = inboxKey(inboxStore(loadConfig({ env }).config), awayMode);
      } catch (e) {
        say(`tick-steps: the config failed to load: ${e instanceof Error ? e.message : String(e)}`);
        inbox = undefined;
      }
    const off = env.RISA_MESSAGES_WATCH === "off";
    const on = holds !== null && !off && (holds === true || homeRead);
    const was = live !== null ? watchedInbox(p) : null;
    const changed = live !== null && inbox !== undefined && inbox !== was;
    const a = watcherAction({ holds: on, alive: live !== null, changed, off });
    const why = "RISA_MESSAGES_WATCH is off";
    /** Why a restart: the mode moved, or the store. */
    const moved =
      was !== null && inbox != null && inboxKey(JSON.parse(was), false) === inboxKey(JSON.parse(inbox), false)
        ? `it moves to ${awayMode ? "away" : "home"} mode`
        : "its inbox store changed";
    const mode = awayMode ? " in away mode" : "";
    /** Starts one and records its inbox store and mode; its pid. */
    const start = () => {
      const pid = watcher?.spawn(p.main, env, { away: awayMode });
      recordWatchedInbox(p, inbox ?? null);
      return pid;
    };
    /** Waits a little for the lock to be freed; whether it was. */
    const freed = () => {
      for (const until = Date.now() + 2000; lockHolder(lockFile) && Date.now() < until;) pause(50);
      return !lockHolder(lockFile);
    };
    try {
      if (a !== "none" && dryRun)
        say(`messages: would ${a} the watcher${a === "stop" ? "" : mode}${live ? ` (pid ${live})` : ""}`);
      else if (a === "start" && watcher && holder && !freed())
        say(
          `messages: no watcher started: pid ${holder.pid} holds its lock and isn't one (a reader's pickup pass, or a mailbox move); the next tick starts one`,
        );
      else if (a === "start" && watcher) {
        const pid = start();
        say(`messages: started the watcher${mode}${pid ? ` (pid ${pid})` : ""}`);
      } else if (a === "stop" && watcher && live) {
        watcher.kill(live);
        recordWatchedInbox(p, null);
        say(`messages: stopped the watcher (pid ${live}): ${why}`);
      } else if (a === "restart" && watcher && live) {
        watcher.kill(live);
        recordWatchedInbox(p, null);
        // The new one takes the lock only once the old one's exit frees it: wait a little.
        if (!freed()) say(`messages: stopped the watcher (pid ${live}): ${moved}; the next tick starts one`);
        else {
          const pid = start();
          say(`messages: restarted the watcher${mode} (pid ${live} -> ${pid ?? "?"}): ${moved}`);
        }
      }
    } catch (e) {
      say(`messages: couldn't ${a} the watcher (${e instanceof Error ? e.message : String(e)})`);
    }
  },
};
