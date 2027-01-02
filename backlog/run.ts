// One run of the backlog: made once per command or read from the config, the environment and the
// folder its caller hands in, and passed first to what acts on it. It holds the settings and paths
// the config gives, the git helpers, who writes and the day. What it read of the backlog is no part
// of it: that is a value (storage/homes.ts Copy). What a run asks of git or its caller once, it
// keeps in `once`, which a copy of the run shares.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { formOf } from "./form.ts";
import { backlogFiles } from "./storage/amend.ts";
import { queueDir } from "./storage/queue.ts";
import type { Notice } from "./notices.ts";
import type { Areas } from "./topic-rows.ts";
import type { Form } from "./form.ts";
import * as fmt from "./items.ts";
import { inboxStore, planningStore } from "../loops/config/config.ts";
import type { loadConfig } from "../loops/config/config.ts";
import { limitOf } from "../loops/shared/deadline.ts";
import { gitMissingPath } from "../loops/shared/is-main.mjs";

/** A project's config and the file it is from, as loadConfig gives them. */
export type LoadedConfig = Pick<ReturnType<typeof loadConfig>, "config" | "path">;
type Config = LoadedConfig["config"];

/**
 * The topics with a plan in CONFIG's private store, asked of the caller, who knows where plans
 * live: FETCH the store first, or its last fetched copy. Asked only when a topic's state is.
 */
export type Planned = (config: Config, opts: { fetch: boolean }) => Iterable<string>;

/** The areas of the repo at MAIN (topic-rows.ts), or null where it has no map. */
export type ReadAreas = (main: string) => Areas | null;

/** Why an item of the project at MAIN can't wait on WAITS, another area's id, or null: it may, or can't be told. */
export type WaitRefusal = (main: string, waits: string) => string | null;

/** An order of the user's that an item carries: the project whose preferences hold it, and its opening words. */
export type OrderItem = { project: string; lead: string };

/**
 * The items that carry an order of the user's, by id, for the project of CONFIG, and what couldn't be read
 * to tell (with any, an item not named may carry one too): asked only where an item meets a hold.
 */
export type OrderItems = (at: { config: Config; env: BacklogRun["env"] }) => {
  items: ReadonlyMap<string, OrderItem[]>;
  unread: string[];
  /** Its caller can never tell, where another command can: what it queued before is left for that one. */
  elsewhere?: boolean;
};

/**
 * What the machines working on CONFIG's project offer: who offers a need (a tag), or why that can't be told, and
 * whether a machine works on it. Asked only where a row that is shown is marked with one.
 */
export type Offering = (at: { config: Config; env: BacklogRun["env"] }) => {
  offers: (need: string) => { machines: string[]; unread: string | null };
  works: (machine: string) => boolean | { unread: string };
};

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
  /** Says what can't be waited on; null: not handed in, and any well-formed wait is taken. */
  waitRefusal: WaitRefusal | null;
  /** Which items carry an order: read through `once`. Every run is given it, as any may file the queue. */
  orderItems: OrderItems;
  /** Says what the machines offer; null: not handed in, and a marked row says it can't be told. */
  offering: Offering | null;
  config: Config;
  /** The environment its caller runs in: it finds the store's clones and the hub, and says who writes. */
  env: Record<string, string | undefined>;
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
  /** READ's answer, asked once a run by its name; `again`: asked anew. */
  once: <T>(name: string, read: () => T, opts?: { again?: boolean }) => T;
  /** The run's hub calls, in this process on one connection (RISA-4475), as LAUNCH's acts (the env's own unless given); undefined: hubCall's child. */
  hub: ((op: string, args?: any, launch?: string) => any) | undefined;
  /** Whether a fetch checks the frozen files: only for the commands that fetch the store for a reason of their own (prd, ingest, doctor). */
  checkDrift: boolean;
  /** What this run found that its caller must tell (notices.ts). */
  notices: Notice[];
}

/** A usage error: the message on stderr, exit 2. */
export class UsageError extends fmt.BacklogError {}

/**
 * A git child that stalls (seen once: hash-object waiting on stdin under heavy load) fails
 * the write after this long instead of hanging it; the ref update is atomic, so a killed
 * write leaves dev as it was.
 */
export const GIT_TIMEOUT_MS = 120_000;

/** Who writes, and the day. */
export const by = (run: BacklogRun): { by: string; date: string } => ({ by: run.who(), date: run.today() });

/** A file's text, or null when it's missing. */
export const readText = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, "utf8") : null;

const git: Git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: limitOf(GIT_TIMEOUT_MS),
  }).trim();

const tryGit = (cwd: string, ...args: string[]): string | null => {
  try {
    return git(cwd, ...args);
  } catch {
    // fallback: null is this call's contract: each caller handles a git that failed
    return null;
  }
};

/** What a run is made with. */
export interface RunOpts extends Partial<Handed> {
  env: Record<string, string | undefined>;
  /** The folder it runs in: the project's main checkout is found from there, and a write's branch. */
  here: string;
  waitRefusal?: WaitRefusal;
  orderItems: OrderItems;
  offering?: Offering;
  checkDrift?: boolean;
  hub?: BacklogRun["hub"];
  warn?: (line: string) => void;
}

/** A run on CONFIG: two git reads (the worktrees, the git folders). */
export function newRun(
  { config, path: configFile }: LoadedConfig,
  {
    env,
    here,
    checkDrift = false,
    planned,
    areas,
    waitRefusal,
    orderItems,
    offering,
    hub,
    warn = (line) => console.error(line),
  }: RunOpts,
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
  const seen = new Map<string, unknown>();
  const once: BacklogRun["once"] = (name, read, { again = false } = {}) => {
    if (again || !seen.has(name)) seen.set(name, read());
    return seen.get(name) as ReturnType<typeof read>;
  };
  const gitRaw: GitRaw = (cwd, args, { input, env: extra } = {}) =>
    execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      input,
      env: extra ? { ...process.env, ...extra } : process.env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: limitOf(GIT_TIMEOUT_MS),
    });
  const run: BacklogRun = {
    planned: planned ?? null,
    areas: areas ?? null,
    waitRefusal: waitRefusal ?? null,
    orderItems,
    offering: offering ?? null,
    config,
    env,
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
        return gitRaw(mainCheckout, ["show", `HEAD:${rel}`], { env: { LC_ALL: "C" } });
      } catch (e) {
        const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
        // A repo with no commit yet holds no file either.
        if (!gitMissingPath(why) && !/^fatal: invalid object name '/m.test(why))
          warn(`backlog: reading ${rel} at HEAD failed: ${why.split("\n").at(-1)}`);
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
    myBranch: () => once("branch", () => tryGit(here, "branch", "--show-current") || ""),
    who: () => {
      if (env.BACKLOG_BY) return env.BACKLOG_BY;
      const b = run.myBranch();
      return b && b !== run.TRUNK ? b : once("user", () => tryGit(here, "config", "user.name") || "unknown");
    },
    once,
    hub,
    checkDrift,
    notices: [],
  };
  return run;
}
