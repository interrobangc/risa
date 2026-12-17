// The message watcher's record beside its lock (`.loops/.messages-watch.json`): the inbox store
// and mode it was started on. The dispatcher writes it at a start (dispatch/watcher.ts, which
// re-exports these) and a watcher started with `--auto` (message-pickup.ts watch) writes its own,
// so a dispatcher that starts later sees no change and leaves it. Here, in asks, so the watcher
// reads it without the dispatcher's modules.
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Beside the lock: the inbox store (`{ repo, file }`) the live watcher was started on. */
export const WATCH_INBOX = ".messages-watch.json";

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
        `watch-record.ts: couldn't read the watched inbox record: ${e instanceof Error ? e.message : String(e)}`,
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
        `watch-record.ts: couldn't remove the watched inbox record: ${e instanceof Error ? e.message : String(e)}`,
      );
  }
}
