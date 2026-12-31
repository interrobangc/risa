// The private store's reading half: a private git repo each domain keeps files of its own in,
// their names and formats its own (the config's `inbox.repo` names it). This
// module and private-store-write.ts are the only code that knows the repo's clone and the
// only code that runs git in it; every other file asks them. They never touch a project's
// checkout. This half holds its constants and errors, the clone, git in it, the fetch and
// its retries, the tip and blob caches, and every read: read, readMany, view, files, notes,
// names and head. private-store-write.ts builds the writes on the same clone and joins both
// into storeFor.
//
// The clone is bare, one per repo URL (its folder's name carries a short hash of the
// URL, so two URLs never share one), under ~/.risa/inbox-store/ (RISA_INBOX_STORE
// names another folder, made absolute), made on first use: in a temporary folder
// renamed into place, so two processes making it at once both end on one clone. It reads
// and writes the remote's BRANCH through its remote-tracking ref: a read shows the file at
// that ref. Readers' fetches don't queue, so a fetch that loses a race for the tracking
// ref's lock (git's "cannot lock ref") is tried again, FETCH_TRIES times in all,
// FETCH_BACKOFF_MS apart and doubling, before the read or write gives up (RISA-1351); any
// other failed fetch isn't. No git call reads a pipe or prompts, and a local one times out
// at LOCAL_TIMEOUT_MS. A remote with no branch (emptied, or replaced by an empty repo)
// clears the ref: nothing to read, and the next write starts the branch.
//
// A store file is a root name (`<project>.md`, `fleet-ranks.json`) or one folder and a name
// (`<folder>/<name>.md`). `files` lists the root only; `notes` lists a folder.
//
// The wake-up's modules (loops/store/hub.ts, loops/store/live-backend.ts) load at their first
// use, optionally: a test's temp repo that copies the store's files but not those gets no
// wake-up, not an import error. Never a top-level await: require() loads this module.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitOf, msLeft } from "../shared/deadline.ts";
import { tickRead } from "../shared/tick-memo.ts";
import { endable } from "../shared/ref-writer.ts";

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
export const REMOVE: unique symbol = Symbol("inbox-store.remove");
/** A file's new text, null to leave it, or REMOVE. */
export type EditedText = string | null | typeof REMOVE;
/** The store's one branch. */
export const BRANCH = "main";
export const REMOTE = "origin";
/** The clone's copy of the store's branch: the last fetched tip. */
export const TRACKING = `refs/remotes/${REMOTE}/${BRANCH}`;
/** A git command that talks to the remote (NETWORK) may take this long. */
const GIT_TIMEOUT_MS = 120_000;
/** A local git command in the clone may take this long: none needs more than a moment. */
export const LOCAL_TIMEOUT_MS = 30_000;
/** The git commands that reach the remote. */
const NETWORK = new Set(["fetch", "push", "ls-remote"]);
/** A failed write's edited files are saved under this folder in the clones' folder (storeRoot) (RISA-3110). */
export const UNWRITTEN = "unwritten";
/** The store-moved wake-up's hub call may take this long. */
export const MOVED_TIMEOUT_MS = 2_000;

/** An environment, as the store's options take it. */
export type Env = Record<string, string | undefined>;
/** git's runner: execFileSync, or a test's seam. */
export type Exec = typeof execFileSync;
/** The store-moved wake-up's hub call. */
export type HubFn = (op: string, args?: unknown) => unknown;

const require = createRequire(import.meta.url);
type WakeUp = typeof import("./live-backend.ts") & Pick<typeof import("./hub.ts"), "hubCall">;
let loaded: WakeUp | null | undefined;
/** The wake-up's modules, or null where they aren't (a test's partial copy); any other failure to load is thrown. */
export const wakeUp = (): WakeUp | null => {
  if (loaded !== undefined) return loaded;
  try {
    const live: typeof import("./live-backend.ts") = require("./live-backend.ts");
    const { hubCall }: typeof import("./hub.ts") = require("./hub.ts");
    return (loaded = { ...live, hubCall });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") throw e;
    return (loaded = null);
  }
};

/** A store that can't be cloned, fetched for a write, or pushed to. NOCOPY: nothing of it is here to read at all. */
export class StoreError extends Error {
  noCopy: boolean;
  constructor(message: string, { noCopy = false } = {}) {
    super(message);
    this.name = "StoreError";
    this.noCopy = noCopy;
  }
}

/**
 * The wait after the TRIES-th refused push (1 first): BASE doubled TRIES - 1 times,
 * plus up to as much again at random, capped at BACKOFF_CAP_MS.
 */
export const backoffMs = (
  tries: number,
  { base = BACKOFF_MS, random = Math.random }: { base?: number; random?: () => number } = {},
): number => {
  const step = Math.min(BACKOFF_CAP_MS, base * 2 ** (tries - 1));
  return Math.min(BACKOFF_CAP_MS, Math.round(step + random() * step));
};

export const sleepSync = (ms: number): void => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Repeat reads a command makes of one clone, answered without a git child (RISA-3645): a
 * command reads the switch file and the tip many times over. TIPS holds each clone's
 * last `rev-parse` of the tracking ref with the stamp of the files git keeps it in (the loose
 * ref and packed-refs: a ref update renames a new file into place), so any update since is
 * read again; a reftable clone isn't stamped. BLOBS holds `show`'s answers by full commit id,
 * which never change, at most BLOB_CAP of them; null is kept only for a path git says the
 * commit doesn't have. Only the default exec reads them: a test's exec sees every call.
 */
const TIPS = new Map<string, { stamp: string; tip: string | null }>();
const BLOBS = new Map<string, string | null>();
const BLOB_CAP = 256;
/** The paths a commit's own trees don't name, by clone and commit: a STRICT read's proof that one is missing. */
const ABSENT = new Set<string>();
export const refStamp = (dir: string): string | null => {
  if (existsSync(join(dir, "reftable"))) return null;
  return [join(dir, TRACKING), join(dir, "packed-refs")]
    .map((f) => {
      const st = statSync(f, { bigint: true, throwIfNoEntry: false });
      return st ? `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}` : "-";
    })
    .join("|");
};
/** A failed child's fields, as execFileSync's error has them. */
type ChildError =
  | { stderr?: unknown; status?: unknown; message?: string; signal?: unknown; code?: string }
  | null
  | undefined;
/** git's error for a path the commit doesn't hold. */
const noSuchPath = (e: unknown): boolean =>
  !(e as ChildError)?.signal &&
  /does not exist in|exists on disk, but not in/.test(String((e as ChildError)?.stderr ?? ""));
/** The git options that keep a write's own fetch and push from starting auto maintenance. */
const NO_MAINTENANCE = ["-c", "maintenance.auto=false", "-c", "gc.auto=0"];

/**
 * The clone's folder name for a repo URL: its host and path, one safe name, then a
 * short hash of the whole URL, so URLs the safe name folds together (a/b-c, a-b/c)
 * never share a clone (git@github.com:me/ideas.git → github.com-me-ideas-<8 hex>).
 */
export const cloneName = (repo: string): string => {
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
 */
export const storeIdOf = (repo: string): string => {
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

/** An error's own text: its message, else itself. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Git's error from a failed run: its first fatal or error line, else its first line. */
export const gitError = (e: unknown): string => {
  const err = e as ChildError;
  const lines = String(err?.stderr || err?.message || e)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? "";
};

/**
 * Whether a failed git command lost a ref's lock to another process: "cannot lock ref",
 * or its "is at X but expected Y" (the ref moved under it).
 */
export const refLockLost = (e: unknown): boolean => {
  const err = e as ChildError;
  return /cannot lock ref|is at [0-9a-f]+ but expected [0-9a-f]+/i.test(
    `${err?.stderr ?? ""}\n${err?.message ?? ""}`,
  );
};

export const NAME = /^[\w][\w.-]*$/;
/**
 * A store file is a name at the store's root (risa.md) or one folder and a name
 * (research/topic.md); never two folders, `..` or a leading slash.
 */
export function checkFile(file: string): void {
  const parts = file.split("/");
  if (parts.length > 2 || !parts.every((p) => NAME.test(p) && !p.includes("..")))
    throw new StoreError(`${file}: not a store file (a name like risa.md, or research/topic.md)`);
}

/** A git call's options: INPUT as its stdin, EXTRAENV over the environment, QUIET: no auto maintenance, WITHINMS: its own bound, at which it ends whatever it does. */
export interface RunOpts {
  input?: string;
  extraEnv?: Record<string, string>;
  quiet?: boolean;
  withinMs?: number;
}

/** BY: when the read under way must have ended, for each git command it runs (ReadOpts). */
/** `undropped`: the last fetch found the remote empty, and the old copy's ref couldn't be dropped. */
export type State = { step: string; fetchError: string; undropped: boolean; by?: number };

/** The clone of one store and git in it: what the reads and the writes share. */
export interface Clone {
  repo: string;
  dir: string;
  env: Env;
  /** Whether the caches serve it (the default exec). */
  cached: boolean;
  /** The git command a failure stops at, and the last fetch's error. */
  state: State;
  run: (args: string[], opts?: RunOpts) => string;
  runRaw: (args: string[], opts?: RunOpts) => InstanceType<typeof Buffer>;
  tryRun: (args: string[], opts?: RunOpts) => string | null;
  /** The StoreError of a git call the clone failed. */
  unreadable: (e: unknown) => Error;
  ensure: () => void;
  fetch: (opts?: { sleep?: (ms: number) => void; quiet?: boolean; withinMs?: number }) => boolean;
  /** The last fetched tip, null for none; one git can't read is null too, or thrown with STRICT. */
  tip: (strict?: boolean) => string | null;
  /** The file at a commit, null for none; one git can't read is null too, or thrown with STRICT. */
  show: (rev: string | null, file: string, strict?: boolean) => string | null;
  /** `show` for many files. */
  showMany: (rev: string | null, files: string[], strict?: boolean) => Record<string, string | null>;
}

/** Input files this process has written (cloneOf's git): one count for every clone, as they share the temp folder. */
let inputs = 0;

/**
 * The clone of REPO in ROOT (private-store-write.ts's storeRoot), made on first use; EXEC runs
 * each git command in it.
 */
export function cloneOf(
  repo: string,
  root: string,
  { env = process.env, exec = execFileSync }: { env?: Env; exec?: Exec } = {},
): Clone {
  const dir = join(root, cloneName(repo));
  const state: State = { step: "", fetchError: "", undropped: false };
  /** LIMIT, or what is left of the read under way, or of its caller's time, when that is less; never 0, which is no limit. */
  const within = (limit: number) =>
    limitOf(state.by === undefined ? limit : Math.min(limit, state.by - Date.now()));
  /** Whether each command must end at its time, whatever it does: by a KILL, or as ref-writer.ts says for the two that write refs. */
  const bounded = () => state.by !== undefined || msLeft() !== undefined;
  const writesRefs = (command: string) => command === "fetch" || command === "update-ref";
  /**
   * git in the clone, its output untouched (a Buffer with RAW). No call reads a pipe:
   * an INPUT is written to a file in the OS temp folder (not the clone: a sandbox that can only
   * read the store still reads it, RISA-4373) and given as stdin, and a call with none
   * gets no stdin, so git never waits on a pipe to close; no prompt (GIT_TERMINAL_PROMPT)
   * either. A local command times out at LOCAL_TIMEOUT_MS, a NETWORK one at
   * GIT_TIMEOUT_MS (RISA-3110). The state's step names the command a failure stops at.
   */
  const git = (
    args: string[],
    { input, extraEnv, quiet = false, withinMs }: RunOpts,
    raw: boolean,
  ): string | InstanceType<typeof Buffer> => {
    state.step = args[0];
    const limit = Math.min(withinMs ?? Infinity, NETWORK.has(args[0]) ? GIT_TIMEOUT_MS : LOCAL_TIMEOUT_MS);
    const inFile =
      input === undefined ? null : join(tmpdir(), `inbox-store-input-${process.pid}-${++inputs}`);
    let fd: number | null = null;
    const sure = withinMs !== undefined || bounded();
    const words = ["-C", dir, ...(quiet ? NO_MAINTENANCE : []), ...args];
    const gently = sure && writesRefs(args[0]);
    try {
      if (inFile) {
        writeFileSync(inFile, input as string);
        fd = openSync(inFile, "r");
      }
      return exec(...(gently ? endable(words) : (["git", words] as const)), {
        encoding: raw ? undefined : "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...extraEnv },
        maxBuffer: 64 * 1024 * 1024,
        stdio: [fd ?? "ignore", "pipe", "pipe"],
        timeout: within(limit),
        killSignal: sure && !gently ? "SIGKILL" : "SIGTERM",
      });
    } finally {
      if (fd !== null) closeSync(fd);
      if (inFile) rmSync(inFile, { force: true });
    }
  };
  const run = (args: string[], opts: RunOpts = {}) => git(args, opts, false) as string;
  const runRaw = (args: string[], opts: RunOpts = {}) => git(args, opts, true) as InstanceType<typeof Buffer>;
  const tryRun = (args: string[], opts?: RunOpts): string | null => {
    try {
      return run(args, opts).trim();
    } catch {
      return null;
    }
  };

  /**
   * Makes the clone when there is none: a bare repo with the URL as its remote, made
   * in a temporary folder and renamed into place. A process that loses the race to
   * rename (another made the clone first) drops its own and uses the winner's.
   */
  const ensure = (): void => {
    if (existsSync(join(dir, "HEAD"))) return;
    const tmp = `${dir}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      mkdirSync(tmp, { recursive: true });
      const make = (args: string[]) =>
        execFileSync("git", args, {
          stdio: "pipe",
          timeout: within(LOCAL_TIMEOUT_MS),
          killSignal: "SIGKILL",
        });
      make(["init", "-q", "--bare", tmp]);
      make(["-C", tmp, "remote", "add", REMOTE, repo]);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      throw new StoreError(
        `couldn't make the inbox store's clone at ${dir}: ${e instanceof Error ? e.message : e}`,
        { noCopy: true },
      );
    }
    try {
      renameSync(tmp, dir);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      if (!existsSync(join(dir, "HEAD")))
        throw new StoreError(
          `couldn't make the inbox store's clone at ${dir}: ${e instanceof Error ? e.message : e}`,
          { noCopy: true },
        );
    }
  };
  /**
   * Fetches the branch; false when the remote can't be reached. A remote that answers
   * with no branch (empty) is reachable, and clears the tracking ref: its old tip is gone.
   * A fetch that lost the tracking ref's lock to another one (refLockLost) is tried
   * again after a short wait (SLEEP: a test's seam), FETCH_TRIES times in all.
   * A fetch that found no branch where ls-remote then finds one (another writer's
   * first push came between them) fetches once more. WITHINMS bounds all of it, the tries,
   * the waits between them and the ls-remote together: past it, the fetch has failed.
   */
  const fetch = ({
    sleep = sleepSync,
    quiet = false,
    withinMs,
  }: { sleep?: (ms: number) => void; quiet?: boolean; withinMs?: number } = {}) => {
    state.fetchError = "";
    state.undropped = false;
    const end = withinMs === undefined ? Infinity : Date.now() + withinMs;
    // Never 0, which execFileSync takes as no timeout.
    const bound = (): RunOpts => (end === Infinity ? {} : { withinMs: Math.max(1, end - Date.now()) });
    for (let tries = 1; tries <= FETCH_TRIES; tries++) {
      try {
        run(["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:${TRACKING}`], { quiet, ...bound() });
        return true;
      } catch (e) {
        state.fetchError = gitError(e);
        if (!refLockLost(e) || tries === FETCH_TRIES || Date.now() >= end) break;
      }
      sleep(FETCH_BACKOFF_MS * 2 ** (tries - 1));
    }
    const heads = tryRun(["ls-remote", "--quiet", REMOTE, `refs/heads/${BRANCH}`], bound());
    if (heads && /couldn't find remote ref/i.test(state.fetchError)) {
      // The branch was born between the fetch and ls-remote: another writer's first
      // push (RISA-1441). Fetch it now.
      try {
        run(["fetch", "--quiet", REMOTE, `+refs/heads/${BRANCH}:${TRACKING}`], { quiet, ...bound() });
        state.fetchError = "";
        return true;
      } catch (e) {
        state.fetchError = gitError(e);
        return false;
      }
    }
    if (heads !== "") return false;
    try {
      run(["update-ref", "-d", TRACKING], bound());
    } catch (e) {
      // The old tip still stands there: no read of the empty remote.
      state.fetchError = gitError(e);
      state.undropped = true;
      return false;
    }
    return true;
  };
  const cached = exec === execFileSync;
  /** What a STRICT read says of a clone git can't read (RISA-4669): never "no such file". */
  const unreadable = (e: unknown) =>
    new StoreError(`couldn't read the store's clone at ${dir} (${repo}): ${gitError(e)}`);
  const tip = (strict = false): string | null => {
    const stamp = cached ? refStamp(dir) : null;
    const was = stamp && TIPS.get(dir);
    if (was && was.stamp === stamp) return was.tip;
    let at: string | null;
    try {
      at = run(["rev-parse", "--verify", "--quiet", TRACKING]).trim() || null;
    } catch (e) {
      // No such ref: exit 1 and not a word. Anything else is a clone git can't read, asked again next time.
      const { status, stderr } = e as { status?: unknown; stderr?: unknown };
      if (status !== 1 || String(stderr ?? "").trim()) {
        if (strict) throw unreadable(e);
        return null;
      }
      at = null;
    }
    // A stamp taken before the read: a ref moved meanwhile is read again next time.
    if (stamp) TIPS.set(dir, { stamp, tip: at });
    return at;
  };
  /** BLOBS' key for FILE at REV: a full commit id only. */
  const blobKey = (rev: string, file: string) =>
    cached && /^[0-9a-f]{40,64}$/.test(rev) ? `${dir}\0${rev}\0${file}` : null;
  const keepBlob = (key: string | null, text: string | null) => {
    if (!key) return;
    if (BLOBS.size >= BLOB_CAP) BLOBS.clear();
    BLOBS.set(key, text);
  };
  /**
   * None of FILES at REV, said of STRICT only once REV's own trees name no such file: git calls a file whose
   * commit, folder or text is lost missing too (RISA-5409).
   */
  const absent = (rev: string, files: string[], strict: boolean): null => {
    const keyOf = (file: string) => `${dir}\0${rev}\0${file}`;
    const todo = strict ? files.filter((f) => !ABSENT.has(keyOf(f))) : [];
    if (!todo.length) return null;
    let listed: string;
    try {
      listed = run(["ls-tree", "--full-tree", rev, "--", ...todo]);
    } catch (e) {
      throw unreadable(e);
    }
    const lost = /^\d+ blob \S+\t(.*)$/m.exec(listed)?.[1];
    if (lost) throw unreadable(new Error(`the text of ${lost} is lost at ${rev}`));
    if (cached) {
      if (ABSENT.size >= BLOB_CAP) ABSENT.clear();
      for (const f of todo) ABSENT.add(keyOf(f));
    }
    return null;
  };
  const show = (rev: string | null, file: string, strict = false): string | null => {
    if (!rev) return null;
    const key = blobKey(rev, file);
    if (key && BLOBS.has(key)) return BLOBS.get(key) ?? absent(rev, [file], strict);
    try {
      const text = run(["show", `${rev}:${file}`]);
      keepBlob(key, text);
      return text;
    } catch (e) {
      if (noSuchPath(e)) {
        keepBlob(key, null);
        return absent(rev, [file], strict);
      }
      if (strict) throw unreadable(e);
      return null;
    }
  };
  /**
   * FILES at a commit in one `git cat-file --batch`: `{ [file]: text | null }`, null
   * for a file that isn't there (or isn't a file).
   */
  const showMany = (rev: string | null, files: string[], strict = false): Record<string, string | null> => {
    const texts = batchOf(rev, files);
    if (rev)
      absent(
        rev,
        files.filter((f) => texts[f] === null),
        strict,
      );
    return texts;
  };
  const batchOf = (rev: string | null, files: string[]): Record<string, string | null> => {
    const texts: Record<string, string | null> = Object.fromEntries(files.map((f) => [f, null]));
    if (!rev) return texts;
    // Files read before at this commit come from BLOBS; the rest from one cat-file.
    const todo = files.filter((f) => {
      const key = blobKey(rev, f);
      if (key && BLOBS.has(key)) texts[f] = BLOBS.get(key) ?? null;
      else return true;
      return false;
    });
    if (!todo.length) return texts;
    const out = runRaw(["cat-file", "--batch"], { input: todo.map((f) => `${rev}:${f}\n`).join("") });
    let at = 0;
    for (const file of todo) {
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
        texts[file] = text;
        keepBlob(blobKey(rev, file), text);
      }
      at = end + 1;
    }
    return texts;
  };
  return {
    repo,
    dir,
    env,
    cached,
    state,
    run,
    runRaw,
    tryRun,
    unreadable,
    ensure,
    fetch,
    tip,
    show,
    showMany,
  };
}

/** A read's options: FETCH first (else the last fetched copy, no network); STRICT: a failed fetch with no copy, and a clone git can't read, throw; CURRENT: a failed fetch throws, copy or none; FETCHMS bounds the whole fetch, BY (epoch ms) each git command of the read, a local one too. */
export interface ReadOpts {
  fetch?: boolean;
  strict?: boolean;
  current?: boolean;
  fetchMs?: number;
  by?: number;
}

/** Each clone's last fetch that worked, as this process has seen it (lastFetch). */
const LAST_FETCH = new Map<string, number>();

/** The clones a tick has fetched; outside one, none. */
const fetchedNow = () => tickRead("stores fetched", () => new Set<string>());

/** The store's reads, on CLONE. */
export function readsOf(clone: Clone) {
  const { repo, dir, state, run, tryRun, unreadable, ensure, fetch, tip, show, showMany } = clone;
  /**
   * The inbox files at AT (a tip, or null for none): each `.md` but the readme, sorted, in
   * one ls-tree (`files` and `view` list by it).
   */
  const inboxFiles = (at: string | null): string[] => {
    const names = at ? tryRun(["ls-tree", "--name-only", at]) : null;
    return (names ? names.split("\n") : [])
      .filter((n) => /\.md$/.test(n) && n.toLowerCase() !== "readme.md")
      .sort();
  };
  /** The names at the root of AT; null, or with STRICT a StoreError, when git can't list them. */
  const listing = (at: string, strict: boolean): string | null => {
    try {
      return run(["ls-tree", "--name-only", at]);
    } catch (e) {
      if (strict) throw unreadable(e);
      console.error(
        `store: ${repo}'s files at ${at} couldn't be listed, read as none: ${e instanceof Error ? e.message : e}`,
      );
      return null;
    }
  };
  /**
   * Fetches when DOFETCH; with STRICT, a failed fetch with no fetched tip to fall back
   * on throws (the store couldn't be read), where a plain read sees no file; with CURRENT, any failed one does. A dispatcher's tick
   * fetches once: a fetch that worked serves its later reads, a failed one is made again.
   */
  const refresh = (doFetch: boolean, strict: boolean, withinMs?: number, current = false) => {
    if (!doFetch) return;
    const fetched = fetchedNow();
    if (fetched.has(dir)) return;
    if (fetch({ withinMs })) fetched.add(dir);
    else if (current || (strict && !tip()))
      throw new StoreError(`couldn't read the store (${repo}): ${state.fetchError || "the fetch failed"}`, {
        noCopy: !tip(),
      });
    // Not a remote out of reach, whose last copy is the best there is: it answered, and has no branch (RISA-6033).
    else if (state.undropped)
      console.error(
        `store: ${repo} is empty now, but its old copy couldn't be dropped and is read still: ${state.fetchError}`,
      );
  };
  /** Whether there is a clone to read; makes one when DOFETCH. */
  const present = (doFetch: boolean, strict = false): boolean => {
    if (existsSync(join(dir, "HEAD"))) return true;
    if (!doFetch && strict && existsSync(dir))
      throw new StoreError(`couldn't read the store's clone at ${dir} (${repo}): it has no HEAD`);
    if (!doFetch) return false;
    ensure();
    return true;
  };
  /** The last fetched commit; null with no clone or no branch. A clone git can't read throws. */
  const commit = (): string | null => (present(false, true) ? tip(true) : null);
  return {
    /**
     * When AT (commit's) was last known to be the store's tip, by any process or release; null when never seen. No
     * git call beside AT's: the later time of two files, each counted only while it names AT. FETCH_HEAD is written
     * by each fetch, one that couldn't move the branch included, which then names another commit; git empties it as
     * a fetch starts, and leaves it so when that fails. The branch's own file is written only as a fetch or a push
     * from here moves it. With neither, the last good time this process saw stands.
     */
    lastFetch(at: string | null = commit()): number | null {
      const times = ["FETCH_HEAD", TRACKING].flatMap((name) => {
        const file = join(dir, name);
        // The time first: a file replaced meanwhile only makes it older than it is.
        const seen = statSync(file, { throwIfNoEntry: false });
        return at && seen?.size && readFileSync(file, "utf8").startsWith(at) ? [seen.mtimeMs] : [];
      });
      if (times.length) LAST_FETCH.set(dir, Math.max(...times));
      return LAST_FETCH.get(dir) ?? null;
    },
    commit,
    /** `readMany` at the commit AT (commit's), strictly and with no fetch: one state, whatever is fetched meanwhile. */
    readAt(at: string, files: string[]): Record<string, string | null> {
      files.forEach(checkFile);
      present(false, true);
      return showMany(at, files, true);
    },
    /**
     * Fetches, whatever the tick has fetched already: for a caller about to act on what the store says now
     * (RISA-5272). False when it couldn't: what is read next is an older copy.
     */
    renew(): boolean {
      ensure();
      fetchedNow().delete(dir);
      if (!fetch()) return false;
      fetchedNow().add(dir);
      return true;
    },
    /**
     * The file's text at the store's tip, or null when there is no such file. Fetches
     * first, best effort (offline: the last fetched copy); `fetch: false` reads that
     * copy with no network. `strict` (the plan's home) throws a StoreError, naming the
     * repo and git's error, when the fetch fails and there is no fetched copy to read, or when
     * git can't read the clone; a machine with no clone at all has no file, as ever. `current` throws on any fetch
     * that fails: for a caller that must not act on an older copy.
     * `fetchMs` bounds the fetch, retries and all: past it, it has failed. `by` ends every git command of the read
     * then, so that a caller with little time isn't held by a local one that hangs (RISA-5617).
     * FILE is a store file (risa.md, research/topic.md).
     */
    read(
      file: string,
      { fetch: doFetch = true, strict = false, current, fetchMs, by }: ReadOpts = {},
    ): string | null {
      checkFile(file);
      state.by = by;
      try {
        if (!present(doFetch, strict)) return null;
        refresh(doFetch, strict, fetchMs, current);
        return show(tip(strict), file, strict);
      } finally {
        state.by = undefined;
      }
    },
    /**
     * `read` for many files in one git call: `{ [file]: text | null }`, each as `read`
     * gives it, from one fetch (as `read`'s) and one tip.
     */
    readMany(
      files: string[],
      { fetch: doFetch = true, strict = false }: Omit<ReadOpts, "fetchMs" | "by"> = {},
    ): Record<string, string | null> {
      files.forEach(checkFile);
      if (!present(doFetch, strict)) return showMany(null, files);
      refresh(doFetch, strict);
      return showMany(tip(strict), files, strict);
    },
    /**
     * `readMany` and `files` from one fetch (as `read`'s) and one tip, in three git calls
     * (the tip, the texts, the listing): a send's facts (commands/message-facts.ts, RISA-2598).
     */
    view(
      files: string[],
      { fetch: doFetch = true }: { fetch?: boolean } = {},
    ): { texts: Record<string, string | null>; files: string[] } {
      files.forEach(checkFile);
      if (!present(doFetch)) return { texts: showMany(null, files), files: [] };
      refresh(doFetch, false);
      const at = tip();
      return { texts: showMany(at, files), files: inboxFiles(at) };
    },
    /**
     * The store's files at its tip (a project's inbox each: `<project>.md`), sorted; none
     * when there is no clone or branch. Fetches as `read` does; `fetch: false` lists
     * the last fetched copy with no network.
     */
    files({ fetch: doFetch = true }: { fetch?: boolean } = {}): string[] {
      if (!present(doFetch)) return [];
      refresh(doFetch, false);
      return inboxFiles(tip());
    },
    /**
     * The `.md` files in FOLDER (a folder at the store's root: research) at the store's tip,
     * sorted, each with the date (YYYY-MM-DD) of the last commit that changed it; none when
     * there is no clone, branch or folder. Fetches as `files` does; `fetch: false` lists the
     * last fetched copy with no network; `strict` throws as `read`'s does; `dates: false`
     * leaves each date "" (the dates take one git walk for the folder, not one per file).
     */
    notes(
      folder: string,
      {
        fetch: doFetch = true,
        strict = false,
        dates = true,
      }: Omit<ReadOpts, "fetchMs" | "by"> & { dates?: boolean } = {},
    ): { name: string; changed: string }[] {
      checkFile(`${folder}/x.md`);
      if (!present(doFetch)) return [];
      refresh(doFetch, strict);
      const at = tip();
      const paths = at ? tryRun(["ls-tree", "--name-only", at, "--", `${folder}/`]) : null;
      const notes = (paths ? paths.split("\n") : []).filter((p) => /\.md$/.test(p)).sort();
      /** Each path's last change: the first commit naming it in one newest-first walk. */
      const changed = new Map<string, string>();
      if (dates && notes.length)
        for (const entry of (
          tryRun(["log", "--format=%x00%cs", "--name-only", at as string, "--", `${folder}/`]) ?? ""
        ).split("\0")) {
          const [day, ...files] = entry.split("\n");
          for (const f of files) if (f && !changed.has(f)) changed.set(f, day);
        }
      return notes.map((path) => ({ name: path.slice(folder.length + 1), changed: changed.get(path) ?? "" }));
    },
    /**
     * Every file name at the store's tip (the inbox files and every other store file,
     * `<project>.status.json` among them), sorted; none when there is no clone or
     * branch. Fetches as `files` does; `fetch: false` lists the last fetched copy; `strict`
     * throws as `read`'s does, a listing git can't make too.
     */
    names({ fetch: doFetch = true, strict = false }: Omit<ReadOpts, "fetchMs" | "by"> = {}): string[] {
      if (!present(doFetch, strict)) return [];
      refresh(doFetch, strict);
      const at = tip(strict);
      const names = at ? listing(at, strict) : null;
      return (names ? names.split("\n") : []).filter(Boolean).sort();
    },
    /**
     * The remote branch's head as the remote has it now (`git ls-remote`: no fetch, no
     * objects), making the clone when there is none: its sha, "" for a remote with no
     * branch, null when the remote can't be reached (or the clone can't be made). The message watcher polls it.
     */
    head(): string | null {
      try {
        ensure();
      } catch {
        return null;
      }
      const heads = tryRun(["ls-remote", "--quiet", REMOTE, `refs/heads/${BRANCH}`]);
      if (heads === null) return null;
      return heads.split(/\s+/)[0] ?? "";
    },
  };
}
