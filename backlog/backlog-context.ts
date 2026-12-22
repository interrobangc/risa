// The run context of `risa backlog` (RISA-3903): one per run, made by backlog.mjs from the
// config and the environment, and passed first to every function the split modules export.
// It holds the config-derived settings and paths, the git helpers, who writes and the day,
// and what a command reads once (its areas, its branch). What it read of the backlog is no part of
// it: that is a value (storage/homes.ts Copy). The in-process tests
// (test-backlog-inproc.mjs) evaluate backlog.mjs afresh per run while these modules stay
// loaded, so no module here keeps state of its own: a new run starts from a new context.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formOf } from "./form.ts";
import { backlogFiles } from "./storage/amend.ts";
import { queueDir } from "./storage/queue.ts";
import type { Areas } from "./topic-rows.ts";
import type { Form } from "./form.ts";
import * as fmt from "./items.ts";
import { inboxStore, planningStore } from "../loops/config/config.ts";
import type { loadConfigOrExit } from "../loops/config/config.ts";

/** A project config, as loadConfigOrExit gives it. */
export type Config = NonNullable<ReturnType<typeof loadConfigOrExit>>["config"];

/** How the caller sends a line to a role: what it prints of it. */
export type Send = (m: { main: string; project: string; text: string; session: string }) => string;

/**
 * The topics with a plan in CONFIG's private store, asked of the caller, who knows where plans
 * live: FETCH the store first, or its last fetched copy. Asked only when a topic's state is.
 */
export type Planned = (config: Config, opts: { fetch: boolean }) => Iterable<string>;

/** The areas of the repo at MAIN (topic-rows.ts), or null where it has no map. */
export type ReadAreas = (main: string) => Areas | null;

/** What a read or the command is handed of other areas: which topics have a plan, and the repo's areas. */
export interface Handed {
  planned: Planned;
  areas: ReadAreas;
}

/** git's helpers, each on a folder. */
type Git = (cwd: string, ...args: string[]) => string;
type GitRaw = (
  cwd: string,
  args: string[],
  opts?: { input?: string; env?: Record<string, string> },
) => string;

export interface BacklogRun {
  /** Which topics have a plan in the store; null: not handed in, and a state that needs it refuses. */
  planned: Planned | null;
  /** Reads the repo's areas; null: not handed in, and a claim of one refuses where there is a map. */
  areas: ReadAreas | null;
  config: Config;
  /** What the parsers need of it (form.ts). */
  form: Form;
  /** The config file this run loaded. */
  configFile: string;
  TRUNK: string;
  REMOTE: string;
  /** The backlog's, inbox's and archive's paths in the main checkout. */
  REL: string;
  INBOX_REL: string;
  ARCHIVE_REL: string;
  /** The project's inbox store and its file there, or null: the trunk inbox. */
  STORE: { repo: string; file: string } | null;
  /** With `inbox.planning`: the store files the backlog and archive are, or null: the trunk's. */
  PLANNING: { repo: string; folder: string; backlog: string; archive: string } | null;
  /** The backlog's and archive's names in what the commands print: the store's files with the setting. */
  BACKLOG_NAME: string;
  ARCHIVE_NAME: string;
  /** CI's quarantine list, which `ci-file` commits with the backlog (null: the project has none). */
  QUARANTINE_REL: string | null;
  PREFIX: Record<string, string>;
  /** The lock and temporary files in the git dir carry the project's name. */
  NAME: string;
  /** The folder the command runs in. */
  here: string;
  /** `git worktree list --porcelain` there, read once (the registry's facts read it again, RISA-1250). */
  worktreeList: string;
  mainCheckout: string;
  file: string;
  inboxFile: string;
  archiveFile: string;
  gitDir: string;
  lockDir: string;
  /** The filing queue's folder, with the setting; "" without. */
  QUEUE_DIR: string;
  /** Every file a backlog write commits. */
  BACKLOG_FILES: string[];
  git: Git;
  /** git, or null when it fails. */
  tryGit: (cwd: string, ...args: string[]) => string | null;
  /** git with the output untouched (file contents), optional stdin and env. */
  gitRaw: GitRaw;
  /** A file at the main checkout's HEAD, or null. */
  headText: (rel: string) => string | null;
  /** A warning line of a read (the queue's filing, the frozen files): stderr, or where newRun's `warn` says. */
  warn: (line: string) => void;
  /** Now, ms: RISA_CLOCK_FILE's epoch seconds when set (tests), else the clock. */
  nowMs: () => number;
  /** The day, YYYY-MM-DD. */
  today: () => string;
  /** This checkout's branch. */
  myBranch: () => string;
  /** Who writes: BACKLOG_BY, else the branch off the trunk, else git's user.name. */
  who: () => string;
  /** The remote copies of staging and main containment found, each ref's sha; only containment's own fetch drops it. */
  remoteSeen: Map<string, string> | null;
  /** The command's hub calls, in this process on one connection (RISA-4475); undefined: hubCall's child. */
  hub: import("./storage/confirm.ts").Hub | undefined;
  /**
   * Tells the backlog session of a drifted frozen file; only for the commands that fetch the store
   * for a reason of their own (prd, ingest, doctor), else null: nothing is checked.
   */
  tellDrift: Send | null;
  /** frozenDrift's answer, once a command: undefined until asked. */
  drift: import("./storage/frozen.ts").Drift | null | undefined;
  /** The repo's areas, read once when first asked; null with no map (RISA-1908). */
  areasRead: Areas | null | undefined;
  /** This checkout's branch and git user, each read once per command (RISA-3645). */
  own: { branch?: string; user?: string };
}

/** A usage error: the message on stderr, exit 2. */
export class UsageError extends fmt.BacklogError {}

/** The commands that queue on a moved project. */
export const SIX = new Set(["add", "set", "note", "claim", "release", "done"]);

/**
 * A git child that stalls (seen once: hash-object waiting on stdin under heavy load) fails
 * the write after this long instead of hanging it; the ref update is atomic, so a killed
 * write leaves dev as it was.
 */
export const GIT_TIMEOUT_MS = 120_000;

/** A file's text, or null when it's missing. */
export const readText = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, "utf8") : null;

const git: Git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  }).trim();

const tryGit = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
};

/**
 * The run's context, from CONFIG (loaded from CONFIG_FILE), ENV and the folder the command
 * runs in (HERE): two git reads (the worktrees, the git folders), as the script made at its start.
 */
export function newRun(
  config: Config,
  env: Record<string, string | undefined>,
  {
    configFile,
    tellDrift = null,
    planned = null,
    areas = null,
    here = process.cwd(),
    warn = (line) => console.error(line),
  }: {
    configFile: string;
    tellDrift?: Send | null;
    planned?: Planned | null;
    areas?: ReadAreas | null;
    here?: string;
    warn?: (line: string) => void;
  },
): BacklogRun {
  const REL: string = config.paths.backlog;
  const INBOX_REL: string = config.paths.inbox;
  const ARCHIVE_REL: string = config.paths.archive;
  const PLANNING = planningStore(config);
  const NAME: string = config.name;
  const worktreeList = git(here, "worktree", "list", "--porcelain");
  const mainCheckout = (worktreeList.split("\n")[0] ?? "").replace(/^worktree /, "");
  // Both folders from one git call (RISA-3645).
  const [gitDirRel = "", commonDirRel = ""] = git(
    mainCheckout,
    "rev-parse",
    "--git-dir",
    "--git-common-dir",
  ).split("\n");
  const gitRaw: GitRaw = (cwd, args, { input, env: extra } = {}) =>
    execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      input,
      env: extra ? { ...process.env, ...extra } : process.env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    });
  const run: BacklogRun = {
    planned,
    areas,
    config,
    form: formOf(config),
    configFile,
    TRUNK: env.BACKLOG_BRANCH ?? config.branches.trunk,
    REMOTE: env.BACKLOG_REMOTE ?? "origin",
    REL,
    INBOX_REL,
    ARCHIVE_REL,
    STORE: inboxStore(config),
    PLANNING,
    BACKLOG_NAME: PLANNING ? `${PLANNING.repo} ${PLANNING.backlog}` : REL,
    ARCHIVE_NAME: PLANNING ? `${PLANNING.repo} ${PLANNING.archive}` : ARCHIVE_REL,
    QUARANTINE_REL: config.paths.quarantine ?? null,
    PREFIX: config.branches.prefixes,
    NAME,
    here,
    worktreeList,
    mainCheckout,
    file: join(mainCheckout, REL),
    inboxFile: join(mainCheckout, INBOX_REL),
    archiveFile: join(mainCheckout, ARCHIVE_REL),
    gitDir: resolve(mainCheckout, gitDirRel),
    lockDir: join(resolve(mainCheckout, commonDirRel), `${NAME}-backlog.lock`),
    QUEUE_DIR: PLANNING ? queueDir(mainCheckout) : "",
    BACKLOG_FILES: backlogFiles(config),
    git,
    tryGit,
    gitRaw,
    headText: (rel) => {
      try {
        return gitRaw(mainCheckout, ["show", `HEAD:${rel}`]);
      } catch {
        return null;
      }
    },
    warn,
    nowMs: () => {
      const f = env.RISA_CLOCK_FILE;
      if (f) {
        const n = Number(readText(f)?.trim());
        if (Number.isFinite(n)) return n * 1000;
      }
      return Date.now();
    },
    today: () => {
      const d = new Date(run.nowMs());
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    },
    myBranch: () => (run.own.branch ??= tryGit(here, "branch", "--show-current") || ""),
    who: () => {
      if (env.BACKLOG_BY) return env.BACKLOG_BY;
      const b = run.myBranch();
      return b && b !== run.TRUNK ? b : (run.own.user ??= tryGit(here, "config", "user.name") || "unknown");
    },
    remoteSeen: null,
    hub: undefined,
    tellDrift,
    drift: undefined,
    areasRead: undefined,
    own: {},
  };
  return run;
}
