// The dispatcher's message watcher (moved from loops/dispatch.mjs): its lock and inbox
// record, the decision, and the real watcher started and stopped.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./base.ts";
import { lockHolder } from "./state.ts";
import type { pathsOf } from "./state.ts";

// ---- the message watcher ---------------------------------------------------------

/** The message watcher's lock in `.loops/` (message-pickup.ts takes it): its pid. */
export const WATCH_LOCK = ".messages-watch.lock";

/** Beside the lock: the inbox store (`{ repo, file }`) the live watcher was started on. */
export const WATCH_INBOX = ".messages-watch.json";

/**
 * Who holds the watcher's lock: the live pid, and whether it runs the watcher. A reader's own
 * pickup pass (message-pickup.ts pickupPass, run by `risa messages` while no watcher is live)
 * and a mailbox move hold it too, and neither is the dispatcher's to stop: it ended live
 * sessions' waits with TERM (RISA-3506, RISA-2592). A holder ps can't read is taken for none.
 */
export function watchHolder(p: ReturnType<typeof pathsOf>): { pid: number; watcher: boolean } | null {
  const pid = lockHolder(join(p.loops, WATCH_LOCK));
  if (!pid) return null;
  const r = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
  if (r.error) console.error(`watcher.ts: ps can't say what pid ${pid} runs: ${r.error.message}`);
  return { pid, watcher: /message-pickup\.(?:mjs|ts) watch(\s|$)/.test(r.stdout ?? "") };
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

/**
 * An inbox store as the record keeps it: `{ repo, file }`, with `away: true` for a watcher
 * in away mode; or null.
 */
export const inboxKey = (s: any, away: boolean = Boolean(s?.away)) =>
  s
    ? JSON.stringify(away ? { repo: s.repo, file: s.file, away: true } : { repo: s.repo, file: s.file })
    : null;

/** The inbox store the live watcher's record names (inboxKey), or null: none recorded or unreadable. */
export function watchedInbox(p: { loops: string }) {
  try {
    return inboxKey(JSON.parse(readFileSync(join(p.loops, WATCH_INBOX), "utf8")));
  } catch (e) {
    // fallback: no record: no watcher was started on an inbox
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(
        `watcher.ts: couldn't read the watched inbox record: ${e instanceof Error ? e.message : String(e)}`,
      );
    return null;
  }
}

/** Records the inbox store a watcher was started on (KEY: inboxKey's), or removes the record (null). */
export function recordWatchedInbox(p: { loops: string }, key: string | null) {
  const file = join(p.loops, WATCH_INBOX);
  if (key !== null) return writeFileSync(file, `${key}\n`);
  try {
    unlinkSync(file);
  } catch (e) {
    // fallback: no record to remove
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(
        `watcher.ts: couldn't remove the watched inbox record: ${e instanceof Error ? e.message : String(e)}`,
      );
  }
}

/** AWAY starts it in away mode (`--away`): only this machine's own live sessions' messages. */
export type Watcher = {
  spawn: (main: string, env: NodeJS.ProcessEnv, opts?: { away?: boolean }) => number | undefined;
  kill: (pid: number) => void;
};

/**
 * The real watcher, for the long-running loop alone: `message-pickup.ts watch` started
 * detached by path (never imported here), without RISA_MESSAGES_DIR (the mailbox is the
 * main checkout's own), with `--away` in away mode; stopped with TERM.
 */
export const realWatcher: Watcher = {
  spawn: (main, env, { away = false } = {}) => {
    const { RISA_MESSAGES_DIR: _dir, ...rest } = env;
    const args = [
      join(HERE, "asks", "message-pickup.ts"),
      "watch",
      "--main",
      main,
      ...(away ? ["--away"] : []),
    ];
    const child = spawn(process.execPath, args, {
      cwd: main,
      detached: true,
      stdio: "ignore",
      env: rest,
    });
    child.on("error", (e: Error) =>
      console.error(`watcher.ts: the message watcher didn't start in ${main}: ${e.message}`),
    );
    child.unref();
    return child.pid;
  },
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
