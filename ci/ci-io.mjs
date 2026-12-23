// ci-io.mjs: part of `ci` (ci.mjs has the map). The exit codes, the
// shared types (Io, Run, Board, Cache) and the real Io: git and gh, the status
// cache, the backlog's locked write and the terminal, with the notice board and the
// event writer a caller hands in (loops/landing/ci-ports.ts has the real ones). Tests
// pass their own Io, so nothing else here touches the machine.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../loops/config/config.ts";
import { docBudgetHook } from "../loops/config/hooks.ts";
import { gh } from "../loops/config/host.ts";
import { flakeTopicFor } from "./blame.mjs";
import { TS_HOOK_ARGS } from "../loops/shared/ts-hook-args.ts";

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
/**
 * A stored verdict's kind as every reader takes it, the one place a kind reads as green:
 * a `time` verdict (a green run with a tier over its seconds ceiling, from before
 * RISA-2888) is green; its breaches only warn (RISA-2926).
 * @param {any} v
 */
export const kindOf = (v) => (v?.kind === "time" ? "green" : v?.kind);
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
 * @typedef {{ id: string, commit?: string }} BacklogRow an item as `backlog list --json` prints it
 * @typedef {{ read: (name: string) => string | null, write: (name: string, text: string) => void }} Cache
 * @typedef {{ git: (args: string[], input?: string, timeoutMs?: number) => Result, gh: (args: string[], timeoutMs?: number) => Result, sleep: (ms: number) => Promise<void>, now: () => number, log: (line: string) => void, pollMs: number, flakeTopic?: () => string, fileFindings?: (findings: any[], push: boolean) => { filed: { key: string, id: string, created: boolean }[], removed: string[], pushed: boolean | null, missed?: string[], refused?: { id: string, file: string, name: string, detail: string }[], failed?: { id: string, file: string, name: string, detail: string }[], stale?: string | null, unchecked?: boolean } | null, board?: () => Board, backlogItems?: () => BacklogRow[] | null, cache?: () => Cache, session?: () => string, terminal?: () => boolean, ask?: (question: string) => Promise<string>, record?: (kind: string, fields: object) => void, docBudget?: (head: string, trunk: string) => { status: number, out: string, err: string } | null }} Io
 *   record: appends one event to the run log (a CI verdict); fakes may leave it out
 *   docBudget: the project's doc budget on HEAD as land checks it (docBudgetHook); null with
 *   no docBudget hook; fakes may leave it out (no budget)
 */

/**
 * ssh's options for git when the operator set no GIT_SSH_COMMAND of their own: a dead
 * connection fails in about a minute and a missing agent at once, with ssh's reason (RISA-1681).
 * lib.sh's git_push_retry sets the same.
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

/** The main checkout: the backlog, the board and the status cache live there, for every worktree. */
const mainCheckout = () =>
  dirname(command("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).out);

/** The status cache: small files under the main checkout's .loops/, old ones pruned on write. */
function statusCache() {
  const dir = join(mainCheckout(), ".loops", ".ci-status");
  return {
    read: (/** @type {string} */ name) => {
      try {
        return readFileSync(join(dir, name), "utf8");
      } catch {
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
      } catch {
        // A status line is never worth failing over.
      }
    },
  };
}

/** The status cache's run list (ci status), dropped: this machine has just asked GitHub for a run. */
export const forgetRuns = (/** @type {Io} */ io) => io.cache?.().write(RUNS_CACHE, "null");

/** The backlog's locked write (`backlog ci-file`). */
function fileFindings(/** @type {any[]} */ findings, /** @type {boolean} */ push) {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "loops/commands/backlog-front.ts");
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, cli, "ci-file", ...(push ? ["--push"] : [])], {
    encoding: "utf8",
    input: JSON.stringify({ findings }),
    // A new quarantine entry runs the project's stale-entry check on a scratch tree first.
    timeout: 300_000,
  });
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
  } catch {
    return null;
  }
}

/**
 * The topic CI flakes are filed under (flakeTopicFor): the config's backlog.flakeTopic,
 * else read from the registry's topics (`backlog prd list --json`); none read, none found.
 */
function flakeTopic() {
  const key = loadConfig().config.backlog?.flakeTopic;
  if (key) return key;
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "loops/commands/backlog-front.ts");
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, cli, "prd", "list", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  /** @type {string[]} */ let topics = [];
  try {
    const rows = r.status === 0 ? JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "") : [];
    if (Array.isArray(rows)) topics = rows.map((/** @type {any} */ x) => String(x?.topic ?? ""));
  } catch {
    // unread: the default
  }
  return flakeTopicFor(undefined, topics);
}

/** Every item, archived ones too, as the backlog lists them (`backlog list --all --json`); null when it can't be read. */
function backlogItems() {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "loops/commands/backlog-front.ts");
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, cli, "list", "--all", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.status !== 0) return null;
  try {
    const rows = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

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
  fileFindings,
  flakeTopic,
  ...(board && { board: () => board(mainCheckout()) }),
  backlogItems,
  cache: statusCache,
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
