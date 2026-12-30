// ci-io.mjs: part of `ci` (ci.mjs has the map). The exit codes, the
// shared types (Io, Run, Board, Cache) and the real Io: git and gh, the status
// cache and the terminal, with the notice board and the
// event writer a caller hands in (loops/landing/ci-ports.ts has the real ones). Tests
// pass their own Io, so nothing else here touches the machine.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";

import { docBudgetHook } from "../loops/config/hooks.ts";
import { gh } from "../loops/config/host.ts";
import { kindOf } from "./verdict-shape.mjs";

/** The workflow's name. Runs are filtered by it: `gh run list --workflow` 404s until ci.yml is on the default branch. */
export const WORKFLOW_NAME = "CI";
/** The artifact a run's verdict is uploaded as, and the file in it (ci/write-verdict.mjs writes it). */
export const VERDICT_ARTIFACT = "verdict";
export const VERDICT_FILE = "verdict.json";
export const EXIT = {
  green: 0,
  brake: 1,
  file: 2,
  flake: 3,
  infra: 4,
  unknown: 5,
  time: 6,
  usage: 64,
  timeout: 75,
};
/** A verdict's exit code, by kindOf; a kind this version doesn't know is unknown, never green. */
export const exitFor = (/** @type {string} */ kind) => {
  const k = kindOf({ kind });
  return k !== "usage" && k !== "timeout" && Object.hasOwn(EXIT, k)
    ? EXIT[/** @type {keyof typeof EXIT} */ (k)]
    : EXIT.unknown;
};
export const DEFAULT_WAIT_MIN = 30;
export const RUN_FIELDS =
  "databaseId,headSha,headBranch,status,conclusion,createdAt,url,workflowName,attempt";
/** The status cache's file for the run list. */
export const RUNS_CACHE = "runs.json";
const STATUS_KEEP_MS = 7 * 24 * 3600_000;

/**
 * @typedef {{ ok: boolean, out: string, err?: string }} Result err: stderr's first line (and its last, errLines)
 * @typedef {{ databaseId: number, headSha: string, headBranch?: string, status: string, conclusion?: string, createdAt: string, url?: string, workflowName?: string, attempt?: number }} Run
 * @typedef {{ list: () => { id: string, text: string }[], post: (text: string) => void, withdraw: (id: string) => void }} Board
 * @typedef {{ read: (name: string) => string | null, write: (name: string, text: string) => void }} Cache
 * @typedef {{ git: (args: string[], input?: string, timeoutMs?: number) => Result, gh: (args: string[], timeoutMs?: number) => Result, sleep: (ms: number) => Promise<void>, now: () => number, log: (line: string) => void, pollMs: number, board?: () => Board, cache?: () => Cache, waits?: () => ReturnType<typeof runWaits>, session?: () => string, terminal?: () => boolean, ask?: (question: string) => Promise<string>, record?: (kind: string, fields: object) => void, docBudget?: (head: string, trunk: string) => { status: number, out: string, err: string } | null }} Io
 *   record: appends one event to the run log (a CI verdict); fakes may leave it out
 *   docBudget: the project's doc budget on HEAD as land checks it (docBudgetHook); null with
 *   no docBudget hook; fakes may leave it out (no budget)
 */

/**
 * ssh's options for git when the operator set no GIT_SSH_COMMAND of their own: a dead
 * connection fails in about a minute and a missing agent at once, with ssh's reason (RISA-1681).
 * landing-lib.sh's git_push_retry sets the same.
 */
export const GIT_SSH_DEFAULT =
  "ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4";

/**
 * stderr's first line, and git's reason when another line holds it (a push's `fatal:` or
 * `[rejected]` line, else the last non-empty one), so a failed push says more than
 * "Connection closed" (RISA-1647).
 */
export const errLines = (/** @type {string} */ stderr) => {
  const lines = stderr
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const reason = lines.find((l) => /^fatal:|\[(remote )?rejected\]/.test(l)) ?? lines.at(-1);
  if (lines.length < 2 || lines[0] === reason) return lines[0] ?? "";
  return `${lines[0]} … ${reason}`;
};

/**
 * The env for `git ARGS`: GIT_SSH_DEFAULT only when the operator chose no ssh of their own
 * (no GIT_SSH_COMMAND, no GIT_SSH, no core.sshCommand in the repo git runs in: `-C DIR`'s,
 * else the cwd's), since the env var would override them and lose a configured identity.
 */
export function gitEnv(/** @type {string[]} */ args, env = process.env) {
  if (env.GIT_SSH_COMMAND || env.GIT_SSH) return env;
  const at = args[0] === "-C" ? ["-C", args[1]] : [];
  const own = spawnSync("git", [...at, "config", "core.sshCommand"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env,
  });
  if ((own.stdout ?? "").trim()) return env;
  return { ...env, GIT_SSH_COMMAND: GIT_SSH_DEFAULT };
}

const command = (
  /** @type {string} */ bin,
  /** @type {string[]} */ args,
  /** @type {string=} */ input,
  timeout = 120_000,
) => {
  const env = bin === "git" ? gitEnv(args) : process.env;
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input,
    timeout,
    env,
  });
  return {
    ok: r.status === 0,
    out: (r.stdout ?? "").trim(),
    err: errLines(r.stderr ?? "") || (r.error?.message ?? ""),
  };
};

/** The main checkout: the board and the status cache live there, for every worktree. */
const mainCheckout = () =>
  dirname(command("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).out);

/** Whether a failed write of the status cache was said: once per process. */
let cacheSaid = false;

/** The status cache: small files under the main checkout's .loops/, old ones pruned on write. */
function statusCache() {
  const dir = join(mainCheckout(), ".loops", ".ci-status");
  return {
    read: (/** @type {string} */ name) => {
      try {
        return readFileSync(join(dir, name), "utf8");
      } catch (e) {
        const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
        if (code !== "ENOENT" && code !== "ENOTDIR")
          console.error(`ci-io: reading the status cache's ${name} failed: ${message}`);
        return null;
      }
    },
    write: (/** @type {string} */ name, /** @type {string} */ text) => {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, name), text);
        for (const f of readdirSync(dir))
          if (Date.now() - statSync(join(dir, f)).mtimeMs > STATUS_KEEP_MS)
            rmSync(join(dir, f), { force: true });
      } catch (e) {
        const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
        // ENOENT: another process pruned the old file first. A status line is never worth failing over.
        if (code !== "ENOENT" && !cacheSaid) {
          cacheSaid = true;
          console.error(`ci-io: writing the status cache in ${dir} failed: ${message}`);
        }
      }
    },
  };
}

/**
 * What this machine's processes wait for, a run by its id or a commit's CI by its sha: a file each, named by
 * that and the pid, under the main checkout's .loops/. One whose process is gone counts for nothing, and goes.
 */
export function runWaits(main = mainCheckout()) {
  const dir = join(main, ".loops", ".ci-waits");
  /** Drops the file of a wait that is over. One that can't go is said, and changes no answer (RISA-5797). */
  const drop = (/** @type {string} */ file) => {
    try {
      rmSync(file, { force: true });
    } catch (e) {
      console.error(`warning: could not remove ${file}: ${/** @type {Error} */ (e).message}`);
    }
  };
  return {
    /** Names the process PID as waiting for WHAT; the call returned ends that. */
    hold: (/** @type {number | string} */ what, pid = process.pid) => {
      const file = join(dir, `${what}-${pid}`);
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, "");
      } catch (e) {
        console.error(`warning: could not note the wait for ${what}: ${/** @type {Error} */ (e).message}`);
        return () => {};
      }
      return () => drop(file);
    },
    /** Whether another live process waits for one of WHAT; yes where the notes can't be read, so that no run it may wait for is cancelled. */
    others: (/** @type {(number | string)[]} */ ...what) => {
      /** @type {string[]} */ let names;
      try {
        names = readdirSync(dir);
      } catch (e) {
        const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
        if (code === "ENOENT") return false;
        console.error(`warning: who waits for ${what.join(", ")} can't be read: ${message}`);
        return true;
      }
      const live = names.filter((name) => {
        try {
          process.kill(Number(name.split("-")[1]), 0);
          return true;
        } catch (e) {
          if (/** @type {NodeJS.ErrnoException} */ (e).code === "EPERM") return true;
          drop(join(dir, name));
          return false;
        }
      });
      const own = String(process.pid);
      return live.some((name) => {
        const [of = "", pid] = name.split("-");
        return pid !== own && what.map(String).includes(of);
      });
    },
  };
}

/** The status cache's run list (ci status), dropped: this machine has just asked GitHub for a run. */
export const forgetRuns = (/** @type {Io} */ io) => io.cache?.().write(RUNS_CACHE, "null");

/**
 * One event through the writer handed in, for the main checkout wherever the run started; a
 * failed write logs one line.
 */
const recorder =
  (/** @type {NonNullable<Ports["record"]>} */ write) =>
  (/** @type {string} */ kind, /** @type {object} */ fields) => {
    let ok;
    try {
      ok = write(mainCheckout(), kind, /** @type {Record<string, unknown>} */ (fields));
    } catch {
      // fallback: the warning below says it
      ok = false;
    }
    if (!ok) console.log(`warning: could not record the ${kind} event in the run log`);
  };

/** One line from the terminal. */
async function askTerminal(/** @type {string} */ question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * The real Io. PORTS: what the client may not know the inside of, each given the main checkout: the
 * notice BOARD and the RECORD of an event (whether it was written). One not handed in is absent from
 * the Io: with no board nothing is posted or swept, with no writer nothing is recorded.
 * @typedef {{ board?: (main: string) => Board, record?: (main: string, kind: string, fields: Record<string, unknown>) => boolean }} Ports
 * @param {Ports} [ports]
 * @returns {Io}
 */
export const realIo = ({ board, record } = {}) => ({
  git: (args, input, timeoutMs) => command("git", args, input, timeoutMs),
  gh: (args, timeoutMs) => gh(args, { timeout: timeoutMs }),
  ...(board && { board: () => board(mainCheckout()) }),
  cache: statusCache,
  waits: () => runWaits(),
  session: () => process.env.RISA_SESSION_NAME ?? "",
  terminal: () => !!process.stdin.isTTY && !!process.stdout.isTTY,
  ask: askTerminal,
  ...(record && { record: recorder(record) }),
  docBudget: (head, trunk) => docBudgetHook(head, { trunk, repo: mainCheckout() }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  log: (line) => console.log(line),
  pollMs: Number(process.env.RISA_CI_POLL || 15) * 1000,
});
