// The brief home: the only code that knows where a session's hand-off brief lives in
// the private store. With an `inbox` group in the config it is
// `<folder>/brief-<session>.md` (`<folder>` the inbox file's stem, as the planning
// folder), its first line a stamp naming the session, the machine and the time it was
// put; with none there is no store home and every call is a no-op (a put throws).
// Modelled on the preferences home (backlog/prefs-home.mjs): reads fetch first, else
// read the last fetched copy; a store it can't fetch and has no fetched copy of throws
// the store module's StoreError. The store module (backlog/inbox-store.mjs) alone runs
// git there, used as it is: a drop writes the file empty, never removes it.
//
// CLI, run from the project's checkout (its config, loops/config.mjs):
//   node loops/brief-home.mjs put <session> --file <f> [--timeout <s>]
//   node loops/brief-home.mjs get <session> --out <f> [--timeout <s>]
//   node loops/brief-home.mjs drop <session> [--timeout <s>]
// Exit 0 (done; `get` wrote --out and prints `machine=<m> at=<iso> age=<s>`), 3 (`get`:
// no brief), 2 (no inbox store), 1 (a store error, a bad call or the time limit).
// `--timeout` (default 20 s) caps the whole run, clone, fetch, push and retries
// together: the work runs in a child process in a process group of its own, which the
// CLI kills at the limit (macOS has no `timeout` command). A write lock left behind
// goes stale under the store's own rule. RISA_BRIEF_HOME_STALL=1 is a test seam: the
// worker starts a `sleep` in its group and never finishes.
import { spawn } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StoreError, storeFor } from "../backlog/inbox-store.mjs";
import { ConfigError, inboxStore, loadConfig } from "./config.mjs";
import { machineName } from "./home.mjs";

/** A brief older than this reads as none and is dropped. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** The CLI's default cap on a whole run, in seconds. */
export const DEFAULT_TIMEOUT_S = 20;
/** The CLI's exit codes. */
export const EXIT = /** @type {const} */ ({ ok: 0, error: 1, noStore: 2, none: 3 });

const SESSION = /^[\w][\w.-]*$/;
const STAMP = /^<!-- brief session=(\S+) machine=(\S+) at=(\S+) -->$/;

/**
 * @typedef {{
 *   env?: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 *   now?: number,
 *   machine?: string,
 * }} Opts
 *   `env` finds the store's clones (RISA_INBOX_STORE) and the machine's name; `log`
 *   takes the store's retry lines; `now` (ms) and `machine` are seams for a test
 */

/** @param {string} session */
const checkSession = (session) => {
  if (!SESSION.test(session)) throw new Error(`${session}: not a session name (backlog, slice-<topic>-<n>)`);
};

/**
 * The brief's file in the store (`<folder>/brief-<session>.md`), or null with no inbox
 * store.
 * @param {Record<string, any>} config a valid config
 * @param {string} session the session's name (backlog, backlog-<name>, slice-<topic>-<n>)
 * @returns {string | null}
 */
export function briefKey(config, session) {
  checkSession(session);
  const s = inboxStore(config);
  return s ? `${s.file.replace(/\.md$/, "")}/brief-${session}.md` : null;
}

/** The stamp line for SESSION put on MACHINE at NOW. */
const stampLine = (session, machine, now) =>
  `<!-- brief session=${session} machine=${machine.replace(/\s+/g, "-") || "unknown"} at=${new Date(now).toISOString()} -->`;

/**
 * Stores TEXT as SESSION's brief in one store commit, a stamp line first. Returns the
 * commit (null: the store already held exactly that). Throws with no inbox store, and
 * a StoreError as the store's write does.
 * @param {Record<string, any>} config a valid config
 * @param {string} session
 * @param {string} text
 * @param {Opts} [opts]
 * @returns {string | null}
 */
export function putBrief(config, session, text, { env = process.env, now = Date.now(), machine, log } = {}) {
  const key = briefKey(config, session);
  const s = inboxStore(config);
  if (!key || !s) throw new Error(`${config.name}: no inbox store to keep a brief in`);
  const from = machine ?? machineName(env);
  const body = `${stampLine(session, from, now)}\n${text.endsWith("\n") || !text ? text : `${text}\n`}`;
  return storeFor(s.repo, { env }).write(
    key,
    () => body,
    `brief: put ${session} (${from})`,
    log ? { log } : {},
  );
}

/**
 * The stored text's parts: the stamp's fields (null without a stamp) and the text after it.
 * @param {string} stored
 */
const parse = (stored) => {
  const nl = stored.indexOf("\n");
  const first = nl < 0 ? stored : stored.slice(0, nl);
  const m = STAMP.exec(first);
  if (!m) return { stamp: null, text: stored };
  const at = Date.parse(m[3]);
  return {
    stamp: { session: m[1], machine: m[2], at: Number.isNaN(at) ? null : m[3] },
    text: nl < 0 ? "" : stored.slice(nl + 1),
  };
};

/**
 * SESSION's brief: its text without the stamp, its age in ms (null with no readable
 * stamp), and the machine and time the stamp names; null with no inbox store, no file
 * or an empty one. A brief older than MAX_AGE_MS reads as null and is dropped (with
 * `fetch`; a failed drop is left for the next read). Reads fetch first, else the last
 * fetched copy; `fetch: false` reads that copy with no network. Throws a StoreError
 * when the store can't be fetched and has no fetched copy.
 * @param {Record<string, any>} config a valid config
 * @param {string} session
 * @param {Opts & { fetch?: boolean }} [opts]
 * @returns {{ text: string, age: number | null, machine: string | null, at: string | null } | null}
 */
export function getBrief(config, session, { env = process.env, fetch = true, now = Date.now(), log } = {}) {
  const key = briefKey(config, session);
  const s = inboxStore(config);
  if (!key || !s) return null;
  const store = storeFor(s.repo, { env });
  const stored = store.read(key, { fetch, strict: true });
  if (stored === null || !stored.trim()) return null;
  const { stamp, text } = parse(stored);
  const age = stamp?.at ? Math.max(0, now - Date.parse(stamp.at)) : null;
  if (age !== null && age > MAX_AGE_MS) {
    if (fetch) {
      try {
        // Only the stale copy read: a fresh put since then stays.
        store.write(key, (t) => (t === stored ? "" : null), `brief: drop ${session} (over 24 hours old)`, {
          log: log ?? (() => {}),
        });
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
      }
    }
    return null;
  }
  return { text, age, machine: stamp?.machine ?? null, at: stamp?.at ?? null };
}

/**
 * Empties SESSION's brief in one store commit. Returns the commit, or null with no
 * inbox store or when the file is absent or already empty (no commit). Throws a
 * StoreError as the store's write does.
 * @param {Record<string, any>} config a valid config
 * @param {string} session
 * @param {Opts} [opts]
 * @returns {string | null}
 */
export function dropBrief(config, session, { env = process.env, log } = {}) {
  const key = briefKey(config, session);
  const s = inboxStore(config);
  if (!key || !s) return null;
  return storeFor(s.repo, { env }).write(
    key,
    (t) => (t ? "" : null),
    `brief: drop ${session}`,
    log ? { log } : {},
  );
}

// ---- CLI ----

const USAGE =
  "usage: brief-home.mjs put <session> --file <f> | get <session> --out <f> | drop <session> [--timeout <s>]";
const WORKER = "__worker";

class UsageError extends Error {}

/**
 * The CLI's arguments, checked.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const [verb, session, ...rest] = argv;
  if (!["put", "get", "drop"].includes(verb) || !session || session.startsWith("--"))
    throw new UsageError(USAGE);
  /** @type {{ verb: string, session: string, file?: string, out?: string, timeout: number }} */
  const args = { verb, session, timeout: DEFAULT_TIMEOUT_S };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const value = rest[i + 1];
    const allowed = { put: ["--file"], get: ["--out"], drop: [] }[verb] ?? [];
    if (a !== "--timeout" && !allowed.includes(a)) throw new UsageError(`${a}: unknown option (${USAGE})`);
    if (value === undefined) throw new UsageError(`${a}: needs a value`);
    i++;
    if (a === "--timeout") {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new UsageError(`--timeout ${value}: not a number of seconds`);
      args.timeout = n;
    } else if (a === "--file") args.file = value;
    else args.out = value;
  }
  if (verb === "put" && !args.file) throw new UsageError(`put needs --file (${USAGE})`);
  if (verb === "get" && !args.out) throw new UsageError(`get needs --out (${USAGE})`);
  checkSession(session);
  return args;
}

/** The checkout's config, or exit 1 when it doesn't load. */
const configOrExit = () => {
  try {
    return loadConfig().config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    process.stderr.write(`brief-home: ${e.problems.join("; ")}\n`);
    process.exit(EXIT.error);
  }
};

/**
 * The worker: does the verb's store work and exits with its code.
 * @param {ReturnType<typeof parseArgs>} args
 */
async function work(args) {
  if (process.env.RISA_BRIEF_HOME_STALL === "1") {
    spawn("sleep", ["600"], { stdio: "ignore" });
    await new Promise(() => {});
  }
  const config = configOrExit();
  const log = (/** @type {string} */ line) => process.stderr.write(`brief-home: ${line}\n`);
  if (args.verb === "put") {
    putBrief(config, args.session, readFileSync(/** @type {string} */ (args.file), "utf8"), { log });
    return EXIT.ok;
  }
  if (args.verb === "drop") {
    dropBrief(config, args.session, { log });
    return EXIT.ok;
  }
  const brief = getBrief(config, args.session, { log });
  if (!brief) return EXIT.none;
  writeFileSync(/** @type {string} */ (args.out), brief.text);
  const age = brief.age === null ? "" : String(Math.round(brief.age / 1000));
  process.stdout.write(`machine=${brief.machine ?? ""} at=${brief.at ?? ""} age=${age}\n`);
  return EXIT.ok;
}

/**
 * The CLI: checks the call and the config, then runs the work in a child process in a
 * process group of its own, killing the group at the limit.
 * @param {string[]} argv
 * @returns {Promise<number>} the exit code
 */
async function cli(argv) {
  const args = parseArgs(argv);
  if (!inboxStore(configOrExit())) {
    process.stderr.write(`brief-home: no inbox store in the config; a brief stays local\n`);
    return EXIT.noStore;
  }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), WORKER, ...argv], {
    stdio: "inherit",
    detached: true,
  });
  const pgid = /** @type {number} */ (child.pid);
  const killGroup = () => {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
  }, args.timeout * 1000);
  const onSignal = () => {
    killGroup();
    process.exit(EXIT.error);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  /** @type {number | null} */
  const code = await new Promise((done) => {
    child.on("error", () => done(null));
    child.on("exit", (c) => done(c));
  });
  clearTimeout(timer);
  // Whatever the worker left in its group goes with it.
  killGroup();
  if (timedOut) {
    process.stderr.write(
      `brief-home: ${args.verb} ${args.session} took over ${args.timeout}s; stopped it (process group ${pgid})\n`,
    );
    return EXIT.error;
  }
  return code ?? EXIT.error;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const argv = process.argv.slice(2);
  const worker = argv[0] === WORKER;
  try {
    process.exit(worker ? await work(parseArgs(argv.slice(1))) : await cli(argv));
  } catch (e) {
    // A StoreError, a UsageError or any other failure: one line, exit 1.
    if (!(e instanceof Error)) throw e;
    process.stderr.write(`brief-home: ${e.message.replace(/\n/g, "; ")}\n`);
    process.exit(EXIT.error);
  }
}
