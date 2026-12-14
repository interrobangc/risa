// A door (ddd-backlog-store-8, RISA-3904): the inbox store's code is in
// backlog/inbox-store-read.ts (reading and fetching) and backlog/inbox-store-write.ts
// (writing, storeFor, finding the store, the CLI); its importers keep this path. No package
// export reaches it, and bin/risa preloads the ts hook under node_modules, so it loads none.
//
// The inbox store: a private git repo holding the inbox files (`<project>.md`), in the
// trunk inbox's format, so format.mjs's parsers and inbox-edit.mjs serve both. These
// modules are the only code that knows the repo's clone and the only code that runs git
// in it; every other file asks them. They never touch a project's checkout.
//
// The clone is bare, one per repo URL (its folder's name carries a short hash of the
// URL, so two URLs never share one), under ~/.risa/inbox-store/ (RISA_INBOX_STORE
// names another folder, made absolute), made on first use: in a temporary folder
// renamed into place, so two processes making it at once both end on one clone. It reads and writes the remote's BRANCH
// through its remote-tracking ref: a read shows the file at that ref; a write builds
// a commit on the ref's tip from a temporary index, changing only its file, and
// pushes it without force. A write can remove a file: its edit gives REMOVE in place of
// text, and a file at the tip is deleted in the commit (one absent is unchanged). A refused push waits a backoff (BACKOFF_MS doubling, plus
// up to as much again at random, capped at BACKOFF_CAP_MS; RISA_INBOX_STORE_BACKOFF_MS
// sets the first wait, 0 none) and is fetched and rebuilt on the new tip, TRIES times
// in all; then it fails, naming git's last push error, and nothing was written. A
// write holds a lock folder in the clone (`write.lock`, backlog/lock.mjs's withLock)
// across its fetch, edit and push, so this machine's writers queue instead of racing
// each other (RISA-1295). Its readers' fetches don't queue, so a fetch that loses a
// race for the tracking ref's lock (git's "cannot lock ref") is tried again, FETCH_TRIES
// times in all, FETCH_BACKOFF_MS apart and doubling, before the read or write gives up
// (RISA-1351); any other failed fetch isn't. No git call reads a pipe or prompts, and a
// local one times out at LOCAL_TIMEOUT_MS; a write that fails once its edit ran saves the
// edited files under storeRoot's `unwritten/` and its error names that folder, the store
// and the git step it stopped at, so a note is never lost (RISA-3110). A remote with no
// branch (emptied, or replaced by an empty repo) clears the ref: nothing to read,
// and the next write starts the branch.
//
// The store-moved wake-up (fleet-state-2-2, RISA-1344): after a write's push, while the
// pushed commit's marker (fleet-live.json, loops/store/live-backend.ts) lists `messages`, the
// write tells the hub (`store.moved`, the store's id: storeIdOf) so a message watcher
// fetches at once. A plain hub call with a 2 s timeout (MOVED_TIMEOUT_MS), skipped while
// this machine's hub state says down (hubQuiet), every error swallowed and the state never
// written: it never fails or holds up a write by more than that, and a missed one is only a
// later fetch. `storeFor`'s `hub` option injects the call.
//
// Run directly, it is the store CLI (the inbox session's entry point; inbox-store-write.ts's
// CLI section). backlog-home.mjs imports this door, so the CLI's main runs unawaited: the
// door finishes loading before the CLI's import of backlog-home.mjs needs it.
import { isMain } from "../loops/shared/is-main.mjs";

const read = await import("./inbox-store-read.ts");
const write = await import("./inbox-store-write.ts");

/**
 * @typedef {import("./inbox-store-read.ts").EditedText} EditedText
 * @typedef {import("./inbox-store-write.ts").WriteOpts} WriteOpts
 * @typedef {import("./inbox-store-write.ts").StoreProject} StoreProject
 */

export const {
  BACKOFF_CAP_MS,
  BACKOFF_MS,
  BRANCH,
  FETCH_BACKOFF_MS,
  FETCH_TRIES,
  LOCAL_TIMEOUT_MS,
  MOVED_TIMEOUT_MS,
  REMOVE,
  StoreError,
  TRACKING,
  TRIES,
  UNWRITTEN,
  WRITE_LOCK,
  backoffMs,
  cloneName,
  refLockLost,
  storeIdOf,
} = read;
export const { findStoreRepo, storeFor, storeProjectList, storeProjects, storeRoot } = write;

if (isMain(import.meta.url)) write.main(process.argv.slice(2));
