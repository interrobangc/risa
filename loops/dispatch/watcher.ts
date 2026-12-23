// The dispatcher's message watcher (moved from loops/dispatch.mjs): its lock and inbox
// record, the decision, and the real watcher started and stopped.
import { spawnSync } from "node:child_process";
import { lockHolder } from "./state.ts";
import type { pathsOf } from "./state.ts";
import { WATCHER_ARGS, recordWatchedInbox, spawnWatcher, watchLockOf } from "../messaging/door.ts";

// ---- the message watcher ---------------------------------------------------------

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
