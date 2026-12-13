// The inbox store: a private git repo holding the inbox files (`<project>.md`), in the
// trunk inbox's format, so format.mjs's parsers and inbox-edit.mjs serve both. This
// module is the only code that knows the repo's clone and the only one that runs git
// in it; every other file asks it. It never touches a project's checkout.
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
// A store file is a root name (an inbox file, `<project>.md`; `homes.json`) or one
// folder and a name: the research notes are `research/<topic>.md`, listed by `notes`,
// and a project's planning (config.mjs's planningStore, with `inbox.planning`) is
// `<project>/backlog.md` and `<project>/backlog-archive.md`, read through
// backlog-home.mjs. `files` lists the root only, so neither is read as a project's inbox.
//
// The store-moved wake-up (fleet-state-2-2, RISA-1344): after a write's push, while the
// pushed commit's marker (fleet-live.json, loops/store/live-backend.mjs) lists `messages`, the
// write tells the hub (`store.moved`, the store's id: storeIdOf) so a message watcher
// fetches at once. A plain hub call with a 2 s timeout (MOVED_TIMEOUT_MS), skipped while
// this machine's hub state says down (hubQuiet), every error swallowed and the state never
// written: it never fails or holds up a write by more than that, and a missed one is only a
// later fetch. `storeFor`'s `hub` option injects the call. Its modules (loops/store/hub.mjs,
// loops/store/live-backend.mjs) load at the top, optionally: a test's temp repo that copies the
// store's files but not those gets no wake-up, not an import error. Neither reaches this
// file, so the await can't deadlock as backlog-home.mjs's would.
//
// Run directly, it is the store CLI (the inbox session's entry point; see CLI below).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configIn, inboxStore, loadConfig } from "../loops/config/config.mjs";
// A cycle (backlog-home.mjs uses storeFor): neither reads the other as it loads, and a
// dynamic import here would deadlock on this file's top-level await.
import { archiveText, backlogText } from "./backlog-home.mjs";
import { HUB_VAR, MACHINE_DIR, MachineConfigError, loadMachineConfig } from "../loops/config/machine.mjs";
import { withLock } from "./lock.mjs";

/** Pushes tried before a write gives up: about 11 s of backoff, past a busy fleet's burst. */
export const TRIES = 7;
/** The first wait after a refused push; each next one doubles. */
export const BACKOFF_MS = 200;
/** No wait is longer. TRIES' waits stay under the lock's 30 s stale age. */
export const BACKOFF_CAP_MS = 5_000;
/** Fetches tried when each loses the tracking ref's lock to another fetch on the clone. */
export const FETCH_TRIES = 4;
/** The first wait after a fetch lost the ref lock; each next one doubles. */
export const FETCH_BACKOFF_MS = 100;
/** The write lock's folder in the clone. */
export const WRITE_LOCK = "write.lock";
/** A write's edit gives this in place of a file's text to remove the file. */
export const REMOVE = Symbol("inbox-store.remove");
/** @typedef {string | null | typeof REMOVE} EditedText a file's new text, null to leave it, or REMOVE */
/** The store's one branch. */
export const BRANCH = "main";
const REMOTE = "origin";
/** The clone's copy of the store's branch: the last fetched tip. */
export const TRACKING = `refs/remotes/${REMOTE}/${BRANCH}`;
/** A git command that talks to the remote (NETWORK) may take this long. */
const GIT_TIMEOUT_MS = 120_000;
/** A local git command in the clone may take this long: none needs more than a moment. */
export const LOCAL_TIMEOUT_MS = 30_000;
/** The git commands that reach the remote. */
const NETWORK = new Set(["fetch", "push", "ls-remote"]);
/** A failed write's edited files are saved under this folder in storeRoot (RISA-3110). */
export const UNWRITTEN = "unwritten";
/** The store-moved wake-up's hub call may take this long. */
export const MOVED_TIMEOUT_MS = 2_000;

/** A missing module is no wake-up; any other failure to load is thrown. @param {unknown} e */
const absent = (e) => {
  if (/** @type {NodeJS.ErrnoException} */ (e)?.code === "ERR_MODULE_NOT_FOUND") return null;
  throw e;
};
/** The wake-up's modules, or null where they aren't (a test's partial copy). */
const wakeUp = await Promise.all([
  import("../loops/store/live-backend.mjs"),
  import("../loops/store/hub.mjs"),
]).then(([live, hub]) => ({ ...live, hubCall: hub.hubCall }), absent);

/**
 * @typedef {{ log?: (line: string) => void, sleep?: (ms: number) => void, random?: () => number,
 *   input?: string }} WriteOpts
 */

/** A store that can't be cloned, fetched for a write, or pushed to. */
export class StoreError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "StoreError";
  }
}

/**
 * The wait after the TRIES-th refused push (1 first): BASE doubled TRIES - 1 times,
 * plus up to as much again at random, capped at BACKOFF_CAP_MS.
 * @param {number} tries
 * @param {{ base?: number, random?: () => number }} [opts]
 */
export const backoffMs = (tries, { base = BACKOFF_MS, random = Math.random } = {}) => {
  const step = Math.min(BACKOFF_CAP_MS, base * 2 ** (tries - 1));
  return Math.min(BACKOFF_CAP_MS, Math.round(step + random() * step));
};

const sleepSync = (/** @type {number} */ ms) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Clone folders whose write lock this process holds: a write inside a write doesn't wait on itself. */
const writing = new Set();

/**
 * Repeat reads a command makes of one clone, answered without a git child (RISA-3645): a
 * backlog command reads the switch file and the tip many times over. TIPS holds each clone's
 * last `rev-parse` of the tracking ref with the stamp of the files git keeps it in (the loose
 * ref and packed-refs: a ref update renames a new file into place), so any update since is
 * read again; a reftable clone isn't stamped. BLOBS holds `show`'s answers by full commit id,
 * which never change, at most BLOB_CAP of them; null is kept only for a path git says the
 * commit doesn't have. Only the default exec reads them: a test's exec sees every call.
 */
const TIPS = new Map();
const BLOBS = new Map();
const BLOB_CAP = 256;
/** @param {string} dir @returns {string | null} */
const refStamp = (dir) => {
  if (existsSync(join(dir, "reftable"))) return null;
  return [join(dir, TRACKING), join(dir, "packed-refs")]
    .map((f) => {
      const st = statSync(f, { bigint: true, throwIfNoEntry: false });
      return st ? `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}` : "-";
    })
    .join("|");
};
/** git's error for a path the commit doesn't hold. @param {unknown} e */
const noSuchPath = (e) =>
  !(/** @type {any} */ (e)?.signal) &&
  /does not exist in|exists on disk, but not in/.test(String(/** @type {any} */ (e)?.stderr ?? ""));
/** The git options that keep a write's own fetch and push from starting auto maintenance. */
const NO_MAINTENANCE = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

/**
 * The folder the clones are in: RISA_INBOX_STORE, else ~/.risa/inbox-store.
 * @param {Record<string, string | undefined>} [env]
 */
export const storeRoot = (env = process.env) =>
  resolve(env.RISA_INBOX_STORE || join(env.HOME || homedir(), MACHINE_DIR, "inbox-store"));

/**
 * The clone's folder name for a repo URL: its host and path, one safe name, then a
 * short hash of the whole URL, so URLs the safe name folds together (a/b-c, a-b/c)
 * never share a clone (git@github.com:me/ideas.git → github.com-me-ideas-<8 hex>).
 * @param {string} repo
 */
export const cloneName = (repo) => {
  const readable =
    repo
      .replace(/^[a-z+]+:\/\//i, "")
      .replace(/^[^@/]+@/, "")
      .replace(/\.git\/?$/, "")
      .replace(/[^\w.-]+/g, "-")
      .replace(/^[-.]+|-+$/g, "") || "store";
  return `${readable}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`;
};

/**
 * The store's identity on the hub: a short hash of its remote in a normalised form (no
 * scheme, user or port; an scp-style `host:path` as `host/path`; the host lower-cased; no
 * `.git` or trailing slash), so an ssh and an https spelling of one store give one id.
 * @param {string} repo
 */
export const storeIdOf = (repo) => {
  let s = String(repo).trim();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]+@/, "");
  if (scheme) s = s.replace(/^([^/:]+):\d*(?=\/|$)/, "$1");
  else s = s.replace(/^([^/:]+):(?!\/)/, "$1/");
  s = s
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  s = s.replace(/^[^/]+/, (host) => host.toLowerCase());
  return createHash("sha256").update(s).digest("hex").slice(0, 12);
};

/**
 * The store for a git URL. HUB is the store-moved wake-up's hub call (default: hubCall
 * with this machine's hub URL and a 2 s timeout, none with no URL). EXEC runs each git
 * command in the clone (default execFileSync; a test's seam, counting them).
 * @param {string} repo the store repo's URL (a config's `inbox.repo`)
 * @param {{ env?: Record<string, string | undefined>, hub?: (op: string, args?: any) => any,
 *   exec?: typeof execFileSync }} [opts]
 */
export function storeFor(repo, { env = process.env, hub, exec = execFileSync } = {}) {
  const dir = join(storeRoot(env), cloneName(repo));
  let inputs = 0;
  /**
   * git in the clone, its output untouched (a Buffer with `raw`). No call reads a pipe:
   * an INPUT is written to a file in the clone and given as stdin, and a call with none
   * gets no stdin, so git never waits on a pipe to close; no prompt (GIT_TERMINAL_PROMPT)
   * either. A local command times out at LOCAL_TIMEOUT_MS, a NETWORK one at
   * GIT_TIMEOUT_MS (RISA-3110). STEP names the command a failure stops at.
   */
  let step = "";
  const run = (
    args,
    {
      input,
      extraEnv,
      raw = false,
      quiet = false,
    } = /** @type {{ input?: string, extraEnv?: Record<string, string>, raw?: boolean, quiet?: boolean }} */ ({}),
  ) => {
    step = args[0];
    const inFile = input === undefined ? null : join(dir, `inbox-store-input-${process.pid}-${++inputs}`);
    let fd = null;
    try {
      if (inFile) {
        writeFileSync(inFile, /** @type {string} */ (input));
        fd = openSync(inFile, "r");
      }
      return exec("git", ["-C", dir, ...(quiet ? NO_MAINTENANCE : []), ...args], {
        encoding: raw ? undefined : "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...extraEnv },
        maxBuffer: 64 * 1024 * 1024,
        stdio: [fd ?? "ignore", "pipe", "pipe"],
        timeout: NETWORK.has(args[0]) ? GIT_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
      });
    } finally {
      if (fd !== null) closeSync(fd);
      if (inFile) rmSync(inFile, { force: true });
    }
  };
  const tryRun = (args) => {
    try {
      return run(args).trim();
    } catch {
      return null;
    }
  };

  /**
   * Makes the clone when there is none: a bare repo with the URL as its remote, made
   * in a temporary folder and renamed into place. A process that loses the race to
   * rename (another made the clone first) drops its own and uses the winner's.
   */
  const ensure = () => {
    if (existsSync(join(dir, "HEAD"))) return;
    const tmp = `${dir}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      mkdirSync(tmp, { recursive: true });
      execFileSync("git", ["init", "-q", "--bare", tmp], { stdio: "pipe" });
      execFileSync("git", ["-C", tmp, "remote", "add", REMOTE, repo], { stdio: "pipe" });
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      throw new StoreError(
        `couldn't make the inbox store's clone at ${dir}: ${e instanceof Error ? e.message : e}`,
      );
    }
    try {
      renameSync(tmp, dir);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      if (!existsSync(join(dir, "HEAD")))
        throw new StoreError(
          `couldn't make the inbox store's clone at ${dir}: ${e instanceof Error ? e.message : e}`,
        );
    }
  };
  /**
   * Fetches the branch; false when the remote can't be reached. A remote that answers
   * with no branch (empty) is reachable, and clears the tracking ref: its old tip is gone.
   * A fetch that lost the tracking ref's lock to another one (refLockLost) is tried
   * again after a short wait (SLEEP: a test's seam), FETCH_TRIES times in all.
   * A fetch that found no branch where ls-remote then finds one (another writer's
   * first push came between them) fetches once more.
   */
  let fetchError = "";
  const fetch = (
    {
      sleep = sleepSync,
      quiet = false,
    } = /** @type {{ sleep?: (ms: number) => void, quiet?: boolean }} */ ({}),
  ) => {
    fetchError = "";
    for (let tries = 1; tries <= FETCH_TRIES; tries++) {
      try {
        run(["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:${TRACKING}`], { quiet });
        return true;
      } catch (e) {
        fetchError = gitError(e);
        if (!refLockLost(e) || tries === FETCH_TRIES) break;
      }
      sleep(FETCH_BACKOFF_MS * 2 ** (tries - 1));
    }
    const heads = tryRun(["ls-remote", "--quiet", REMOTE, `refs/heads/${BRANCH}`]);
    if (heads && /couldn't find remote ref/i.test(fetchError)) {
      // The branch was born between the fetch and ls-remote: another writer's first
      // push (RISA-1441). Fetch it now.
      try {
        run(["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:${TRACKING}`], { quiet });
        fetchError = "";
        return true;
      } catch (e) {
        fetchError = gitError(e);
        return false;
      }
    }
    if (heads !== "") return false;
    tryRun(["update-ref", "-d", TRACKING]);
    return true;
  };
  const cached = exec === execFileSync;
  const tip = () => {
    const stamp = cached ? refStamp(dir) : null;
    const was = stamp && TIPS.get(dir);
    if (was && was.stamp === stamp) return was.tip;
    const at = tryRun(["rev-parse", "--verify", "--quiet", TRACKING]) || null;
    // A stamp taken before the read: a ref moved meanwhile is read again next time.
    if (stamp) TIPS.set(dir, { stamp, tip: at });
    return at;
  };
  /**
   * The inbox files at AT (a tip, or null for none): each `.md` but the readme, sorted, in
   * one ls-tree (`files` and `view` list by it).
   * @param {string | null} at @returns {string[]}
   */
  const inboxFiles = (at) => {
    const names = at ? tryRun(["ls-tree", "--name-only", at]) : null;
    return (names ? names.split("\n") : [])
      .filter((n) => /\.md$/.test(n) && n.toLowerCase() !== "readme.md")
      .sort();
  };
  /**
   * Fetches when DOFETCH; with STRICT, a failed fetch with no fetched tip to fall back
   * on throws (the store couldn't be read), where a plain read sees no file.
   */
  const refresh = (/** @type {boolean} */ doFetch, /** @type {boolean} */ strict) => {
    if (doFetch && !fetch() && strict && !tip())
      throw new StoreError(`couldn't read the store (${repo}): ${fetchError || "the fetch failed"}`);
  };
  /** BLOBS' key for FILE at REV: a full commit id only. @param {string} rev @param {string} file */
  const blobKey = (rev, file) => (cached && /^[0-9a-f]{40,64}$/.test(rev) ? `${dir}\0${rev}\0${file}` : null);
  const keepBlob = (/** @type {string | null} */ key, /** @type {string | null} */ text) => {
    if (!key) return;
    if (BLOBS.size >= BLOB_CAP) BLOBS.clear();
    BLOBS.set(key, text);
  };
  /** The file at a commit, or null. */
  const show = (rev, file) => {
    if (!rev) return null;
    const key = blobKey(rev, file);
    if (key && BLOBS.has(key)) return BLOBS.get(key);
    try {
      const text = run(["show", `${rev}:${file}`]);
      keepBlob(key, text);
      return text;
    } catch (e) {
      if (noSuchPath(e)) keepBlob(key, null);
      return null;
    }
  };
  /**
   * FILES at a commit in one `git cat-file --batch`: `{ [file]: text | null }`, null
   * for a file that isn't there (or isn't a file).
   * @param {string | null} rev @param {string[]} files @returns {Record<string, string | null>}
   */
  const showMany = (rev, files) => {
    /** @type {Record<string, string | null>} */
    const texts = Object.fromEntries(files.map((f) => [f, null]));
    if (!rev) return texts;
    // Files read before at this commit come from BLOBS; the rest from one cat-file.
    const todo = files.filter((f) => {
      const key = blobKey(rev, f);
      if (key && BLOBS.has(key)) texts[f] = BLOBS.get(key);
      else return true;
      return false;
    });
    if (!todo.length) return texts;
    // The wake-up's marker rides along, unasked, for a write's wake-up to find (moved).
    const marker = wakeUp?.MARKER_FILE;
    const markerKey = marker && !files.includes(marker) ? blobKey(rev, marker) : null;
    const batch = markerKey && !BLOBS.has(markerKey) ? [...todo, /** @type {string} */ (marker)] : todo;
    const out = /** @type {InstanceType<typeof Buffer>} */ (
      /** @type {unknown} */ (
        run(["cat-file", "--batch"], {
          input: batch.map((f) => `${rev}:${f}\n`).join(""),
          raw: true,
        })
      )
    );
    let at = 0;
    for (const file of batch) {
      const eol = out.indexOf(10, at);
      if (eol < 0) break;
      const line = out.toString("utf8", at, eol);
      at = eol + 1;
      // `<name> missing` (or ambiguous) has no body; the name may hold spaces, so a
      // found object is told by its whole `<oid> <type> <size>` shape (RISA-2801).
      const header = /^[0-9a-f]+ (\S+) (\d+)$/.exec(line);
      if (!header) {
        if (line === `${rev}:${file} missing`) keepBlob(blobKey(rev, file), null);
        continue;
      }
      const end = at + Number(header[2]);
      if (header[1] === "blob") {
        const text = out.toString("utf8", at, end);
        if (file in texts) texts[file] = text;
        keepBlob(blobKey(rev, file), text);
      }
      at = end + 1;
    }
    return texts;
  };

  /**
   * `write` for several files at once: EDIT gets the tip's copy of each of FILES
   * (`{ [file]: text | null }`, null: no file yet) and returns the same keys' new
   * texts (null, or the same text: unchanged; REMOVE: delete the file, unchanged when it
   * is already absent). One commit, built on the tip, changes
   * every file that changed; a refused push is fetched and EDIT run again on the new
   * tip, TRIES times in all, as `write` does. Returns the commit, or null when nothing
   * changed. A MESSAGE function is called after each EDIT, so it can name what that
   * run of the edit did. A refused push waits `backoffMs` first (SLEEP and RANDOM
   * are seams for a test); the whole loop runs under the clone's write lock.
   * @param {string[]} files
   * @param {(texts: Record<string, string | null>) => Record<string, EditedText>} edit
   * @param {string | (() => string)} message the commit message
   * @param {WriteOpts} [opts] `input`: the caller's own input (a note's text), printed whole
   *   when a failed write has no edit of its own to keep
   * @returns {string | null}
   */
  const writeFiles = (files, edit, message, opts = {}) => {
    for (const file of files) checkFile(file);
    ensure();
    if (writing.has(dir)) return writeLocked(files, edit, message, opts);
    return withLock(
      join(dir, WRITE_LOCK),
      () => {
        writing.add(dir);
        try {
          return writeLocked(files, edit, message, opts);
        } finally {
          writing.delete(dir);
        }
      },
      { Error: StoreError },
    );
  };
  /**
   * The store-moved wake-up after a push of COMMIT: only while its marker lists `messages`
   * and the hub state doesn't say down; every error swallowed, no state written.
   * @param {string} commit
   * @param {string | null} markerAt a commit with COMMIT's marker (its parent, when the
   *   write left the marker alone), whose copy may be read already
   */
  const moved = (commit, markerAt = commit) => {
    const w = wakeUp;
    if (!w) return;
    try {
      if (!w.parseMarker(show(markerAt, w.MARKER_FILE)).kinds.includes("messages")) return;
      const procEnv = /** @type {NodeJS.ProcessEnv} */ (env);
      if (w.hubQuiet({ dir: w.cacheDir(procEnv) })) return;
      let call = hub;
      if (!call) {
        const withUrl = w.hubEnv(procEnv);
        if (!withUrl[HUB_VAR]) return;
        call = (op, args) => w.hubCall(op, args, { env: withUrl, timeoutMs: MOVED_TIMEOUT_MS });
      }
      const r = call("store.moved", { store: storeIdOf(repo) });
      if (typeof r?.then === "function") r.then(undefined, () => {});
    } catch {
      // Only a wake-up: the watcher's next listen or the home's refetch sees the store.
    }
  };
  /**
   * Saves a failed write's edit where it can be recovered: each changed file whole, at its
   * store path, in a new folder under storeRoot's UNWRITTEN, with the commit message (and
   * the files it removes) in commit-message.txt. Returns the folder, or null when it
   * couldn't be saved: then LOG prints why (the fs error) and each file whole.
   * @param {{ next: Record<string, EditedText>, changed: string[], text: string }} edit
   * @param {(line: string) => void} log
   */
  const saveUnwritten = ({ next, changed, text }, log) => {
    const at = join(
      storeRoot(env),
      UNWRITTEN,
      `${cloneName(repo)}-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`,
    );
    const removed = changed.filter((f) => next[f] === REMOVE);
    try {
      for (const file of changed) {
        if (next[file] === REMOVE) continue;
        mkdirSync(dirname(join(at, file)), { recursive: true });
        writeFileSync(join(at, file), /** @type {string} */ (next[file]));
      }
      mkdirSync(at, { recursive: true });
      writeFileSync(
        join(at, "commit-message.txt"),
        `${text.replace(/\n*$/, "\n")}${removed.map((f) => `\nremoves ${f}`).join("")}`,
      );
      return at;
    } catch (e) {
      // fallback: a save that fails prints each file whole instead, so the edit is still kept.
      log(`couldn't save the unwritten edit in ${at}: ${errorText(e)}`);
      for (const file of changed)
        log(next[file] === REMOVE ? `--- ${file}: removed` : `--- ${file}:\n${String(next[file])}`);
      return null;
    }
  };
  /** writeFiles' fetch-edit-push loop, under the write lock. */
  const writeLocked = (
    /** @type {string[]} */ files,
    /** @type {(texts: Record<string, string | null>) => Record<string, EditedText>} */ edit,
    /** @type {string | (() => string)} */ message,
    {
      log = (line) => console.error(line),
      sleep = sleepSync,
      random = Math.random,
      input,
    } = /** @type {WriteOpts} */ ({}),
  ) => {
    const firstWait = Number(env.RISA_INBOX_STORE_BACKOFF_MS);
    const backoff = env.RISA_INBOX_STORE_BACKOFF_MS && Number.isFinite(firstWait) ? firstWait : BACKOFF_MS;
    const tmpIndex = join(dir, `inbox-store-index-${process.pid}`);
    let pushError = "";
    /** The last edit, for a failed write to save. @type {{ next: Record<string, EditedText>, changed: string[], text: string } | null} */
    let pending = null;
    /** EDIT on BASE's files: what it changes, or null when nothing. */
    const editOn = (/** @type {string | null} */ base) => {
      const texts = showMany(base, files);
      const next = edit({ ...texts }) ?? {};
      const changed = files.filter((file) => {
        const text = next[file];
        if (text === REMOVE) return texts[file] !== null;
        return typeof text === "string" && text !== texts[file];
      });
      if (!changed.length) return null;
      return { next, changed, text: typeof message === "function" ? message() : message };
    };
    /**
     * The StoreError of a write that failed (WHAT) at git STEP: the edit saved, or printed
     * whole. With no edit to keep (EDITERROR: it failed on the last fetched copy), the
     * error says why and the caller's INPUT, when it gave one, is printed whole.
     */
    const failed = (/** @type {string} */ what, /** @type {unknown} */ editError = undefined) => {
      const saved = pending && saveUnwritten(pending, log);
      if (!pending && input !== undefined) log(`--- the unwritten input:\n${input}`);
      const kept = pending
        ? saved
          ? `; the edit is saved in ${saved} (${pending.changed.join(", ")})`
          : "; the edit couldn't be saved, so it is printed above"
        : editError === undefined
          ? ""
          : `; the edit failed on the last fetched copy too (${errorText(editError)})${
              input === undefined ? "" : ", so the input is printed above"
            }`;
      return new StoreError(`${what} (at git ${step}, in ${dir}); nothing was written${kept}`);
    };
    try {
      for (let tries = 1; tries <= TRIES; tries++) {
        if (!fetch({ sleep, quiet: true })) {
          // Offline before any edit: the edit on the last fetched copy is what to keep.
          /** @type {unknown} */
          let editError;
          if (!pending)
            try {
              pending = editOn(tip());
            } catch (e) {
              // fallback: the edit's error goes into the StoreError, and the caller's input is printed.
              editError = e;
            }
          step = "fetch";
          throw failed(
            `couldn't fetch the inbox store (${repo}): ${fetchError || "the fetch failed"}`,
            editError,
          );
        }
        const base = tip();
        const made = editOn(base);
        if (!made) return null;
        pending = made;
        const { next, changed, text } = made;
        let commit;
        try {
          const extraEnv = { GIT_INDEX_FILE: tmpIndex };
          rmSync(tmpIndex, { force: true });
          if (base) run(["read-tree", base], { extraEnv });
          for (const file of changed) {
            if (next[file] === REMOVE) {
              // Mode 0 drops the entry; --force-remove would want a work tree, and the clone is bare.
              run(["update-index", "--index-info"], { extraEnv, input: `0 ${"0".repeat(40)}\t${file}\n` });
              continue;
            }
            const blob = run(["hash-object", "-w", "--stdin"], {
              input: /** @type {string} */ (next[file]),
            }).trim();
            run(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], { extraEnv });
          }
          const tree = run(["write-tree"], { extraEnv }).trim();
          commit = run(["commit-tree", tree, ...(base ? ["-p", base] : []), "-F", "-"], {
            input: text.endsWith("\n") ? text : `${text}\n`,
          }).trim();
        } catch (e) {
          throw failed(`the inbox store (${repo}) failed: ${timedOut(e) ?? gitError(e)}`);
        }
        try {
          const before = cached ? refStamp(dir) : null;
          run(["push", "--quiet", REMOTE, `${commit}:refs/heads/${BRANCH}`], { quiet: true });
          // The push moves the tracking ref itself (the remote's fetch refspec); only a ref it
          // left alone is set here.
          if (!before || refStamp(dir) === before) tryRun(["update-ref", TRACKING, commit]);
          moved(commit, wakeUp && changed.includes(wakeUp.MARKER_FILE) ? commit : base);
          return commit;
        } catch (e) {
          pushError = timedOut(e) ?? refusal(e);
        }
        if (tries < TRIES) {
          log(`the inbox store moved; building the edit on its new tip`);
          sleep(backoffMs(tries, { base: backoff, random }));
        }
      }
    } finally {
      rmSync(tmpIndex, { force: true });
    }
    step = "push";
    throw failed(
      `the inbox store (${repo}) refused ${TRIES} pushes (it kept moving, or the push fails): ${pushError || "no error from git"}`,
    );
  };

  return {
    repo,
    /** The clone's folder. */
    dir,
    /**
     * The file's text at the store's tip, or null when there is no such file. Fetches
     * first, best effort (offline: the last fetched copy); `fetch: false` reads that
     * copy with no network. `strict` (the plan's home) throws a StoreError, naming the
     * repo and git's error, when the fetch fails and there is no fetched copy to read.
     * @param {string} file a store file (risa.md, research/topic.md)
     * @param {{ fetch?: boolean, strict?: boolean }} [opts]
     * @returns {string | null}
     */
    read(file, { fetch: doFetch = true, strict = false } = {}) {
      checkFile(file);
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return null;
        ensure();
      }
      refresh(doFetch, strict);
      return show(tip(), file);
    },
    /**
     * `read` for many files in one git call: `{ [file]: text | null }`, each as `read`
     * gives it, from one fetch (as `read`'s) and one tip.
     * @param {string[]} files store files
     * @param {{ fetch?: boolean, strict?: boolean }} [opts]
     * @returns {Record<string, string | null>}
     */
    readMany(files, { fetch: doFetch = true, strict = false } = {}) {
      files.forEach(checkFile);
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return showMany(null, files);
        ensure();
      }
      refresh(doFetch, strict);
      return showMany(tip(), files);
    },
    /**
     * `readMany` and `files` from one fetch (as `read`'s) and one tip, in three git calls
     * (the tip, the texts, the listing): a send's facts (message.mjs gather, RISA-2598).
     * @param {string[]} files store files
     * @param {{ fetch?: boolean }} [opts]
     * @returns {{ texts: Record<string, string | null>, files: string[] }}
     */
    view(files, { fetch: doFetch = true } = {}) {
      files.forEach(checkFile);
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return { texts: showMany(null, files), files: [] };
        ensure();
      }
      refresh(doFetch, false);
      const at = tip();
      return { texts: showMany(at, files), files: inboxFiles(at) };
    },
    /**
     * The store's files at its tip (a project's inbox each: `<project>.md`), sorted; none
     * when there is no clone or branch. Fetches as `read` does; `fetch: false` lists
     * the last fetched copy with no network.
     * @param {{ fetch?: boolean }} [opts]
     * @returns {string[]}
     */
    files({ fetch: doFetch = true } = {}) {
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return [];
        ensure();
      }
      if (doFetch) fetch();
      return inboxFiles(tip());
    },
    /**
     * The `.md` files in FOLDER at the store's tip (the research notes), sorted, each
     * with the date (YYYY-MM-DD) of the last commit that changed it; none when there is
     * no clone, branch or folder. Fetches as `files` does; `fetch: false` lists the last
     * fetched copy with no network; `strict` throws as `read`'s does; `dates: false`
     * leaves each date "" (the dates take one git walk for the folder, not one per file).
     * @param {string} folder a folder at the store's root (research)
     * @param {{ fetch?: boolean, strict?: boolean, dates?: boolean }} [opts]
     * @returns {{ name: string, changed: string }[]}
     */
    notes(folder, { fetch: doFetch = true, strict = false, dates = true } = {}) {
      checkFile(`${folder}/x.md`);
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return [];
        ensure();
      }
      refresh(doFetch, strict);
      const at = tip();
      const paths = at ? tryRun(["ls-tree", "--name-only", at, "--", `${folder}/`]) : null;
      const notes = (paths ? paths.split("\n") : []).filter((p) => /\.md$/.test(p)).sort();
      /** Each path's last change: the first commit naming it in one newest-first walk. */
      const changed = new Map();
      if (dates && notes.length)
        for (const entry of (
          tryRun([
            "log",
            "--format=%x00%cs",
            "--name-only",
            /** @type {string} */ (at),
            "--",
            `${folder}/`,
          ]) ?? ""
        ).split("\0")) {
          const [day, ...files] = entry.split("\n");
          for (const f of files) if (f && !changed.has(f)) changed.set(f, day);
        }
      return notes.map((path) => ({ name: path.slice(folder.length + 1), changed: changed.get(path) ?? "" }));
    },
    /**
     * Every file name at the store's tip (the inbox files and every other store file,
     * `<project>.status.json` among them), sorted; none when there is no clone or
     * branch. Fetches as `files` does; `fetch: false` lists the last fetched copy.
     * @param {{ fetch?: boolean }} [opts]
     * @returns {string[]}
     */
    names({ fetch: doFetch = true } = {}) {
      if (!existsSync(join(dir, "HEAD"))) {
        if (!doFetch) return [];
        ensure();
      }
      if (doFetch) fetch();
      const at = tip();
      const names = at ? tryRun(["ls-tree", "--name-only", at]) : null;
      return (names ? names.split("\n") : []).filter(Boolean).sort();
    },
    /**
     * The remote branch's head as the remote has it now (`git ls-remote`: no fetch, no
     * objects), making the clone when there is none: its sha, "" for a remote with no
     * branch, null when the remote can't be reached (or the clone can't be made). The message watcher polls it.
     * @returns {string | null}
     */
    head() {
      try {
        ensure();
      } catch {
        return null;
      }
      const heads = tryRun(["ls-remote", "--quiet", REMOTE, `refs/heads/${BRANCH}`]);
      if (heads === null) return null;
      return heads.split(/\s+/)[0] ?? "";
    },
    /**
     * Applies EDIT to the tip's copy of FILE (null: no file yet) and pushes the result
     * as one commit changing only that file (REMOVE from EDIT deletes it). Returns the
     * commit, or null when the edit changed nothing. Throws a StoreError, naming git's error, when the store can't
     * be fetched or after TRIES refused pushes; nothing was written then. A throw from
     * EDIT stops it.
     * @param {string} file
     * @param {(text: string | null) => EditedText} edit
     * @param {string} message the commit message
     * @param {{ log?: (line: string) => void, sleep?: (ms: number) => void, random?: () => number }} [opts]
     * @returns {string | null}
     */
    write(file, edit, message, opts = {}) {
      return writeFiles([file], (texts) => ({ [file]: edit(texts[file] ?? null) }), message, opts);
    },
    writeFiles,
  };
}

/** An error's own text: its message, else itself. */
const errorText = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));

/** A run killed at its timeout: says so, with the wait; else null. */
const timedOut = (/** @type {unknown} */ e) => {
  const err = /** @type {{ code?: string, signal?: string }} */ (e);
  return err?.code === "ETIMEDOUT" ? `it timed out (${gitError(e)})` : null;
};

/** Git's error from a failed run: its first fatal or error line, else its first line. */
const gitError = (/** @type {unknown} */ e) => {
  const err = /** @type {{ stderr?: unknown, message?: string }} */ (e);
  const lines = String(err?.stderr || err?.message || e)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? "";
};

/**
 * Whether a failed git command lost a ref's lock to another process: "cannot lock ref",
 * or its "is at X but expected Y" (the ref moved under it).
 * @param {unknown} e
 */
export const refLockLost = (e) => {
  const err = /** @type {{ stderr?: unknown, message?: string }} */ (e);
  return /cannot lock ref|is at [0-9a-f]+ but expected [0-9a-f]+/i.test(
    `${err?.stderr ?? ""}\n${err?.message ?? ""}`,
  );
};

/**
 * Why a push was refused: git's `!` line (the ref and its reason: fetch first, a
 * hook declined), else its error line.
 */
const refusal = (/** @type {unknown} */ e) => {
  const err = /** @type {{ stderr?: unknown }} */ (e);
  const bang = String(err?.stderr ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("! "));
  return bang ? bang.replace(/\s+/g, " ") : gitError(e);
};

const NAME = /^[\w][\w.-]*$/;
/**
 * A store file is a name at the store's root (risa.md) or one folder and a name
 * (research/topic.md); never two folders, `..` or a leading slash.
 * @param {string} file
 */
function checkFile(file) {
  const parts = file.split("/");
  if (parts.length > 2 || !parts.every((p) => NAME.test(p) && !p.includes("..")))
    throw new StoreError(`${file}: not a store file (a name like risa.md, or research/topic.md)`);
}

// ---- finding the store -----------------------------------------------------

/**
 * @typedef {{ name: string, file: string, repo: string, main: string, configPath: string,
 *   config: Record<string, any> }} StoreProject a machine config repo with an `inbox` group
 */

/**
 * The machine config's repos that have an `inbox` group, each config in either form
 * (configIn, RISA-1108). A repo with none, with both, or whose config doesn't load is
 * left out. None without a machine config.
 * @param {{ env?: Record<string, string | undefined> }} [opts]
 * @returns {StoreProject[]}
 */
export function storeProjects({ env = process.env } = {}) {
  const machine = loadMachineConfig({ env });
  /** @type {StoreProject[]} */
  const out = [];
  for (const r of machine?.repos ?? []) {
    let configPath;
    let config;
    try {
      configPath = configIn(r.path);
      if (!configPath) continue;
      config = loadConfig({ path: configPath, env }).config;
    } catch {
      continue;
    }
    const s = inboxStore(config);
    if (s) out.push({ name: config.name, file: s.file, repo: s.repo, main: r.path, configPath, config });
  }
  return out;
}

/**
 * The store's projects: the machine config's repos with an inbox file at REPO (in the
 * machine config's order), then the store's other files (sorted). Each by the name
 * `--project` takes (its file's stem), with its config's name and main checkout when
 * this machine has it.
 * @param {string} repo the store's URL
 * @param {{ env?: Record<string, string | undefined>, fetch?: boolean }} [opts]
 * @returns {{ project: string, name: string | null, main: string | null }[]}
 */
export function storeProjectList(repo, { env = process.env, fetch = true } = {}) {
  const stem = (/** @type {string} */ file) => file.replace(/\.md$/, "");
  const here = storeProjects({ env }).filter((p) => p.repo === repo);
  const out = here.map((p) => ({ project: stem(p.file), name: p.config.name, main: p.main }));
  for (const file of storeFor(repo, { env }).files({ fetch }))
    if (!out.some((p) => p.project === stem(file))) out.push({ project: stem(file), name: null, main: null });
  return out;
}

/**
 * The store this machine uses: the machine config's repos' `inbox.repo` (all the same;
 * two differing refuse, naming both), else the one existing clone under storeRoot.
 * Throws a StoreError when there is none, or more than one to choose from.
 * @param {{ env?: Record<string, string | undefined> }} [opts]
 * @returns {string} the store repo's URL
 */
export function findStoreRepo({ env = process.env } = {}) {
  const projects = storeProjects({ env });
  const repos = [...new Set(projects.map((p) => p.repo))];
  if (repos.length > 1) {
    const [a, b] = repos.map((repo) => projects.find((p) => p.repo === repo));
    throw new StoreError(
      `the machine config's repos name different inbox stores: ${a?.repo} (${a?.main}) and ${b?.repo} (${b?.main}); give them one inbox.repo`,
    );
  }
  if (repos.length) return repos[0];
  const root = storeRoot(env);
  const clones = existsSync(root)
    ? readdirSync(root).filter((n) => !n.includes(".tmp-") && existsSync(join(root, n, "HEAD")))
    : [];
  // Two clones of one URL (an older clone's name, a copy) are one store.
  const urls = [
    ...new Set(
      clones.map((n) => {
        try {
          return execFileSync("git", ["-C", join(root, n), "config", "--get", `remote.${REMOTE}.url`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          }).trim();
        } catch {
          return "";
        }
      }),
    ),
  ].filter(Boolean);
  if (urls.length === 1) return urls[0];
  if (urls.length > 1)
    throw new StoreError(
      `no repo in the machine config has an inbox store, and ${root} holds ${urls.length} clones (${urls.join(", ")}): set one inbox.repo`,
    );
  throw new StoreError(
    `no inbox store: no repo in the machine config has an inbox group, and ${root} holds no clone`,
  );
}

// ---- CLI ---------------------------------------------------------------------
//
//   node <tool>/backlog/inbox-store.mjs <add|edit|move|remove|list> --project <name> …
//   node <tool>/backlog/inbox-store.mjs projects [--no-fetch]
//
// `projects` prints storeProjectList's, one a line: the name `--project` takes, its
// config's name and its main checkout, tab-separated (the last two empty for a store
// file with no repo on this machine): the inbox session's prompt lists them, and
// `prd inbox` opens the session from home.mjs's inbox keeper's checkout. `--no-fetch` reads the
// clone's last copy.
// The inbox commands (backlog/inbox-commands.mjs) on the store file `<name>.md`, from
// any folder, inside a repo or not: it needs no project config. The store is
// findStoreRepo's. When a machine config repo's inbox file is that one, its config is
// the one read (the ids' form) and its backlog (backlog-home.mjs: the store's copy
// with inbox.planning, else its main checkout's) joins the look-alikes;
// else the tool's own config is read and only the store's lines are compared.
// Arguments after the verb are `backlog inbox`'s; exit 3 on a look-alike, 1 on a refusal.

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/** @param {string[]} argv */
async function cli(argv) {
  const [verb, ...rest] = argv;
  if (verb === "projects") {
    const bad = rest.find((a) => a !== "--no-fetch");
    if (bad) throw new StoreError(`${bad}: unknown option (projects [--no-fetch])`);
    for (const p of storeProjectList(findStoreRepo(), { fetch: !rest.includes("--no-fetch") }))
      console.log([p.project, p.name ?? "", p.main ?? ""].join("\t"));
    return;
  }
  /** @type {string[]} */
  const pos = [];
  /** @type {Record<string, string | boolean | undefined>} */
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    if (key === "anyway") opts.anyway = true;
    else if (["project", "details", "to"].includes(key) && rest[i + 1] !== undefined) opts[key] = rest[++i];
    else
      throw new StoreError(
        `${a}: ${["project", "details", "to"].includes(key) ? "needs a value" : "unknown option"}`,
      );
  }
  const verbs = ["add", "edit", "move", "remove", "list"];
  if (!verbs.includes(verb) || typeof opts.project !== "string")
    throw new StoreError(
      `usage: inbox-store.mjs <${verbs.join("|")}> --project <name> [arguments…] | projects [--no-fetch]`,
    );
  const file = `${opts.project}.md`;
  if (!NAME.test(file)) throw new StoreError(`${file}: not an inbox file (a name like risa.md)`);
  const repo = findStoreRepo();
  const project = storeProjects().find((p) => p.repo === repo && p.file === file) ?? null;
  // format.mjs reads a project config as it loads: the project's own when it is here.
  if (project) process.env.RISA_CONFIG = project.configPath;
  const fmt = await import("./format.mjs");
  const { storeInbox } = await import("./inbox-commands.mjs");
  const { LookAlikeStop, lookAlikeLine } = await import("./inbox-edit.mjs");
  /** The project's backlog and archive items, from where its backlog lives (backlog-home.mjs). */
  const pool = () => {
    if (!project) return [];
    const items = (/** @type {string | null} */ text) =>
      text === null ? [] : fmt.parse(text, { lenient: true }).items;
    return [
      ...items(backlogText(project.config, project.main)),
      ...items(archiveText(project.config, project.main)).map((i) => ({ ...i, archived: true })),
    ];
  };
  const by = process.env.BACKLOG_BY || userInfo().username || "unknown";
  try {
    for (const line of storeInbox(
      { store: storeFor(repo), file, by, pool },
      verb === "list" ? undefined : verb,
      pos,
      opts,
    ))
      console.log(line);
  } catch (e) {
    if (e instanceof LookAlikeStop) {
      console.error("inbox-store: this looks like what's already filed or in the inbox; nothing was added:");
      for (const m of e.matches) console.error(`  ${lookAlikeLine(m)}`);
      console.error("Rerun with --anyway to add it all the same.");
      process.exit(3);
    }
    if (e instanceof fmt.BacklogError) {
      console.error(`inbox-store: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

if (isMain()) {
  try {
    await cli(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof StoreError || e instanceof MachineConfigError)) throw e;
    console.error(`inbox-store: ${e.message.replace(/\n/g, "; ")}`);
    process.exit(1);
  }
}
