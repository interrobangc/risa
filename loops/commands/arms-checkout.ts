// arms-checkout.ts: the glue of the checkout commands that were prd.sh's arms
// (ddd-command-router-1-3-2): serve, dev-sync, check and sync, each a function of the command map's
// shape (commands.ts). None copies the bash library: serve and dev-sync start the library's own
// function (serve_stack, dev_sync) in a fresh bash, since landing, the browser checks and
// recovery call the same functions and their locks (the backlog lock, the typegen lock) stay one
// copy; check's and sync's own steps are TypeScript, and the library's helpers they share with
// landing (unsynced_clear, checked_file, check_base, slice_own_changes; trunk_unquarantined,
// unsynced_safe, relink_types) run as children. What the trunk changed is landing/trunk-drift.ts's,
// loaded on sync's call: every command loads this file.
//
// loops/commands/arms-checkout.test.mjs, loops/commands/arms-check.test.mjs and loops/commands/arms-sync.test.mjs hold what
// each starts and does (the hooks and helpers run, the record and served files written, where the
// trunk or the branch went), as data.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { basename, join } from "node:path";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR, hereName } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { CI_LIST_KEYS, DRIFT_SKIP_KEYS, getValue } from "../config/config.ts";
import { onPath } from "../config/host.ts";
import { configText, folder, handedOn, isFile, put, refuse, startNode, useNode } from "./arms-base.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { DEFAULT_MIGRATIONS, isMigration } from "../landing/land-migrations.ts";
import { GitFailed, staleImports } from "./sync-renamed.ts";
import { PLAN_KINDS, planFile } from "../planning/door.ts";

const require = createRequire(import.meta.url);
const trunkDriftModule = (): typeof import("../landing/trunk-drift.ts") =>
  require("../landing/trunk-drift.ts");
const landingDoor = (): typeof import("../landing/door.ts") => require("../landing/door.ts");

/**
 * The library runner's options: the file of landing/ the function sits in (else lib.sh), and whether the
 * arm read its answer (`x=$(fn …)`, or `fn … || die`), where bash runs the function with errexit
 * off: a failing command inside it doesn't end it (slice_own_changes's grep finding nothing).
 */
type LandingFile = "landing-lib" | "unsynced";
interface Lib {
  from?: LandingFile;
  read?: boolean;
}

/**
 * A fresh bash's arguments running the bash library's function FN with ARGS, as prd.sh ran
 * its arms: under the strict options, lib.sh (and LIB.from of landing/) sourced from this
 * release's loops/ folder, the Node on PATH as its setup set it, then the function. The
 * environment handed on already has that Node first and wrote its line: `use_node`'s own
 * line would be a second, so its stderr goes.
 */
function libArgv(fn: string, args: string[], lib: Lib = {}): string[] {
  const q = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
  const sources = [`source ${q(`${LOOPS_DIR}/shared/lib.sh`)}`];
  if (lib.from) sources.push(`source ${q(`${LOOPS_DIR}/landing/${lib.from}.sh`)}`);
  const call = lib.read ? `${fn} "$@" || exit $?` : `${fn} "$@"`;
  const script = ["set -euo pipefail", ...sources, "use_node 2> /dev/null || true", call].join("\n");
  return ["bash", "-c", script, `${LOOPS_DIR}/prd.sh`, ...args];
}

/** Starts the library's function FN with ARGS in this process's place, with ENV; its code. */
export function startLib(start: Start, fn: string, args: string[], env: Env, lib: Lib = {}): number {
  const bash = onPath("bash", env);
  if (!bash) return refuse("risa: bash: command not found", 127);
  return start(bash, libArgv(fn, args, lib), env);
}

/** A child's exit code as bash gives it: its own, 128 + a signal's number, or 127 when it didn't run. */
export function codeOf(r: { error?: Error; status: number | null; signal: NodeJS.Signals | null }): number {
  if (r.error) return 127;
  if (r.status !== null) return r.status;
  return 128 + (r.signal ? (constants.signals[r.signal] ?? 0) : 0);
}

/** How a child runs: its stdin's text (else inherited) and whether its stdout is read or passed on. */
interface Io {
  input?: string;
  stdout?: "pipe" | "inherit";
}

/** Runs FILE ARGS as a child in DIR with ENV, stderr passed on: its code and its stdout (trailing newlines dropped). */
function run(file: string, args: string[], dir: string, env: Env, io: Io = {}) {
  const r = spawnSync(file, args, {
    cwd: dir,
    env,
    input: io.input,
    stdio: [io.input === undefined ? "inherit" : "pipe", io.stdout ?? "pipe", "inherit"],
    encoding: "utf8",
    // No cap on what's read: the bash arm's `$(...)` had none (RISA-2489).
    maxBuffer: Infinity,
  });
  return { status: codeOf(r), out: (r.stdout ?? "").replace(/\n+$/, "") };
}

/**
 * Runs the library's function FN with ARGS as a child in DIR with ENV: its stdout read (or
 * passed on), its stderr passed on. With no bash on PATH: startLib's line, and 127.
 */
export function libChild(fn: string, args: string[], dir: string, env: Env, lib: Lib = {}, io: Io = {}) {
  const bash = onPath("bash", env);
  if (!bash) return { status: refuse("risa: bash: command not found", 127), out: "" };
  const [, ...rest] = libArgv(fn, args, lib);
  return run(bash, rest, dir, env, io);
}

/** serve: the library's serve_stack with the arguments as typed. */
const serve: Command = (_word, args, h, start) => startLib(start, "serve_stack", args, handedOn(h));

/** dev-sync: at most one branch name; the library's dev_sync with it, or an empty one. */
const devSync: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  if (args.length > 1) return refuse("dev-sync: at most one branch name");
  return startLib(start, "dev_sync", [args[0] ?? ""], env, { from: "landing-lib" });
};

/** check --times [--since D]: the start of the times module on the check log, from any checkout. */
function checkTimes(args: string[], h: Here, env: Env, start: Start): number {
  let since = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--times") continue;
    if (args[i] !== "--since") return refuse("check --times takes only --since <date>");
    since = args[i + 1] ?? "";
    if (!since) return refuse("check --since needs a date");
    i++;
  }
  const log = folder(env, "RISA_CHECK_LOG", ".check-times.log", h);
  return startNode(
    start,
    "testing/check-times.ts",
    ["--log", log, ...(since ? ["--since", since] : [])],
    env,
  );
}

/** A temp file's name as mktemp makes it, the file itself gone (the capped mark); "" when none could be made. */
function cappedMark(env: Env): string {
  try {
    const mark = mkdtempSync(`${env.TMPDIR || "/tmp"}/risa-check-capped.`);
    rmdirSync(mark);
    return mark;
  } catch (e) {
    process.stderr.write(`arms-checkout: no capped mark: ${(e as Error).message}\n`);
    return "";
  }
}

/**
 * RUN with a temp folder for the check's file list (RISA_CHECK_FILES_LIST in SUB, RISA-2688), the
 * folder removed however RUN ends; a folder that can't be made (an unwritable TMPDIR) runs RUN
 * without the list, saying so on stderr (RISA-2718).
 */
export function withFilesList<T>(env: Env, sub: Env, run: () => T): T {
  let listDir = "";
  try {
    listDir = mkdtempSync(`${env.TMPDIR || "/tmp"}/risa-check-files.`);
  } catch (e) {
    process.stderr.write(
      `risa check: no test-file list (${(e as Error).message}); the check runs without it\n`,
    );
  }
  if (listDir) sub.RISA_CHECK_FILES_LIST = join(listDir, "list");
  else delete sub.RISA_CHECK_FILES_LIST;
  try {
    return run();
  } finally {
    if (listDir) rmSync(listDir, { recursive: true, force: true });
  }
}

/**
 * The check's run in the worktree DIR, as the bash arm's subshell: `use_node` there; a `slice
 * hand-off` check then runs build/check-failures.ts before-check first (stdio inherited): a
 * Sonnet slice told to hand off for its rerun (its rerun-due file, no rerun recorded) gets no
 * third check, exiting 3 before the budget, the hook's helpers or the lease, so it never queues
 * for a lease only to refuse (RISA-3285, RISA-3718). Then the
 * doc budget (check-hook.sh --budget, a quiet child) before the lease (RISA-3445): a breach or
 * a budget hook that didn't run runs the check without the lease, where it fails at its first
 * step and logs its line, never after a lease queue; a pass skips the step inside the lease
 * (RISA_CHECK_BUDGET_DONE), so a passing run's lines, its warnings, are printed here (RISA-3690).
 * Then the check hook's steps and test files and the budget's
 * expected time as quiet children, then the lease script's `run check` with stdio inherited;
 * its exit code.
 */
function leaseRun(dir: string, h: Here, env: Env, p: Plan): number {
  const sub: Env = { ...env };
  if (!useNode(dir, h.main, sub)) return 1;
  if (p.why === "slice hand-off") {
    const due = spawnSync("node", [join(LOOPS_DIR, "build", "check-failures.ts"), "before-check", dir], {
      cwd: dir,
      env: sub,
      stdio: "inherit",
    });
    if (due.status === 3) return 3;
  }
  sub.RISA_CHECK_CAPPED = p.capped;
  // The commit the check named: check-run.sh logs a run whose tree moved as refused, never failed (RISA-4490).
  sub.RISA_CHECK_HEAD = p.head;
  const hook = join(LOOPS_DIR, "check-hook.sh");
  const hookArgs = [p.mode, p.base, p.tooling, ...p.own.split(/[ \t\n]+/).filter(Boolean)];
  const quiet = (file: string, args: string[]): string =>
    (
      spawnSync(file, args, {
        cwd: dir,
        env: sub,
        stdio: ["inherit", "pipe", "ignore"],
        encoding: "utf8",
        maxBuffer: Infinity,
      }).stdout ?? ""
    ).replace(/\n+$/, "");
  const runner = [join(LOOPS_DIR, "check-run.sh"), p.mode, p.why, "--", hook, ...hookArgs];
  // No check state yet: the step it runs is no running check's (a check run inside one, a test's).
  const { RISA_CHECK_STATE: _state, ...unstated } = sub;
  const budget = spawnSync(hook, ["--budget", ...hookArgs], {
    cwd: dir,
    env: unstated,
    stdio: ["inherit", "pipe", "ignore"],
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  if (budget.status !== 0) {
    const bare: Env = { ...sub };
    delete bare.RISA_CHECK_FILES_LIST;
    delete bare.RISA_CHECK_BUDGET_DONE;
    const [file, ...args] = runner;
    return codeOf(spawnSync(file, args, { cwd: dir, env: bare, stdio: "inherit" }));
  }
  process.stdout.write(budget.stdout);
  const steps = quiet(hook, ["--steps", ...hookArgs]);
  // The counted test files' paths, for check-run.sh to print after the count (RISA-2688).
  return withFilesList(env, sub, () => {
    const files = quiet(hook, ["--files", ...hookArgs]);
    const branch = run("git", ["branch", "--show-current"], dir, sub).out;
    const expect = quiet("node", [
      join(LOOPS_DIR, "check-budget.ts"),
      "--expect",
      "1",
      "--mode",
      p.mode,
      "--branch",
      branch,
      "--worktree",
      basename(dir),
      "--log",
      folder(sub, "RISA_CHECK_LOG", ".check-times.log", h),
      "--steps",
      steps,
      "--files",
      files,
    ]);
    const lease = join(LOOPS_DIR, "lease.sh");
    const label = `pnpm check${p.mode ? ` (${p.mode})` : ""}`;
    const r = spawnSync(lease, ["run", "check", "--label", label, "--", ...runner], {
      cwd: dir,
      env: {
        ...sub,
        RISA_CHECK_STEPS: steps,
        RISA_CHECK_FILES: files,
        RISA_LEASE_EXPECT: expect,
        // The load gate's too: lease.sh drops the take's before the check runs (RISA-3322).
        RISA_LOAD_CHECK_EXPECT: expect,
        RISA_LEASE_PRIORITY: p.priority,
        // No test files to run: no check lease to queue for (RISA-2939).
        RISA_LEASE_NO_TESTS: files === "0" ? "1" : "",
        // The doc budget passed before the lease: not again inside it (RISA-3445).
        RISA_CHECK_BUDGET_DONE: "1",
      },
      stdio: "inherit",
    });
    return codeOf(r);
  });
}

/** What the check runs on: the plan's mode, tooling flag and own-tests words, the base, the why, the lease priority, the capped mark, the commit it names. */
interface Plan {
  mode: string;
  tooling: string;
  own: string;
  base: string;
  why: string;
  priority: string;
  capped: string;
  head: string;
}

/**
 * Whether a full check in DIR is a builder's, whose full suite runs on GitHub at the landing
 * (landing-call-0): its branch is a builder topic's and the project has a CI workflow. A topic that
 * can't be told is taken as none, so its check runs.
 */
function buildersSuite(dir: string, h: Here, env: Env): boolean {
  const branch = run("git", ["-C", dir, "branch", "--show-current"], h.dir, env).out;
  if (!branch.startsWith(h.prefixes.prd)) return false;
  const topic = branch.slice(h.prefixes.prd.length);
  const asked = run("node", [join(LOOPS_DIR, "planning", "builder-topic.ts"), topic, h.main], h.dir, env);
  if (asked.out !== "true") return false;
  const trunk = env.TRUNK || configText(h, "branches.trunk");
  return (
    libChild("no_ci_workflow", [h.main, trunk, branch], h.dir, env, { from: "landing-lib", read: true })
      .status !== 0
  );
}

/**
 * Whether GitHub's copy of BRANCH, a topic's or a hotfix's in DIR, has commits this one lacks (landing/pushed-copy.ts,
 * which says them): a landing refuses on them, and the merge it asks for moves the tip a full check just passed on
 * (RISA-6273). One that can't be read, or a look that fails, is no: the check runs.
 */
function pushedAhead(dir: string, branch: string, h: Here, env: Env): boolean {
  const hotfix = String(getValue(h.config, "branches.prefixes.hotfix").value ?? "");
  if (![h.prefixes.prd, hotfix].some((prefix) => prefix && branch.startsWith(prefix))) return false;
  if (!run("git", ["-C", dir, "remote"], h.dir, env).out.split("\n").includes("origin")) return false;
  const looked = run("node", [join(LOOPS_DIR, "landing", "pushed-copy.ts"), dir, branch], dir, env, {
    stdout: "inherit",
  });
  if (looked.status !== 0 && looked.status !== 3)
    put(
      2,
      `check: GitHub's copy of ${branch} couldn't be looked at (exit ${looked.status}): the check runs\n`,
    );
  if (looked.status === 3 && landingDoor().landingLive(h.main, dir))
    put(
      2,
      `check: a landing of ${branch} runs: where those commits are its own sync, don't merge them; wait for its end, then \`${configText(h, "tool.prd")} sync\` brings them\n`,
    );
  return looked.status === 3;
}

/**
 * check: the bash arm's steps in its order. `--times` prints the check log's summary; else,
 * in a `.loops` worktree with a clean tree (a builder's full suite refused first, unless
 * `--by-user` gives the user's words for it: buildersSuite; then one whose pushed copy is ahead: pushedAhead), the mode (full; quick; slice on a slice branch),
 * the plan's three lines, the header, the lease run, then the failure line and code, or the
 * passing record and its line.
 */
const check: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  if (` ${args.join(" ")} `.includes(" --times ")) return checkTimes(args, h, env, start);
  const name = hereName(h.dir, h.loops, h.top);
  if (!name) return refuse(`run ${configText(h, "tool.prd")} check inside a .loops worktree`);
  const dir = `${h.loops}/${name}`;
  let quick = false;
  let why = "";
  let byUser = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--by-user") {
      byUser = args[++i] ?? "";
      if (!byUser || byUser.startsWith("-"))
        return refuse(`check --by-user needs the user's words: --by-user "<their words>"`);
      continue;
    }
    if (args[i] !== "--quick")
      return refuse(
        `check: unknown argument ${args[i]} (--quick "<why>"; --by-user "<their words>"; --times [--since <date>])`,
      );
    quick = true;
    why = args[i + 1] ?? "";
    if (!why || why.startsWith("-")) return refuse(`check --quick needs a reason: --quick "<why>"`);
    i++;
  }
  if (byUser) put(1, `The full suite here on the user's word: "${byUser}"\n`);
  else if (!quick && buildersSuite(dir, h, env))
    return refuse(
      `check: a builder's full suite runs on GitHub, at the landing (${configText(h, "tool.prd")} check-and-land). Here, run your part's own test files. Only on the user's word: check --by-user "<their words>"`,
    );
  const clear = libChild("unsynced_clear", [dir], h.dir, env, { from: "unsynced" }, { stdout: "inherit" });
  if (clear.status !== 0) return clear.status;
  const git = (gitArgs: string[], io: Io = {}) => run("git", ["-C", dir, ...gitArgs], h.dir, env, io);
  if (git(["status", "--porcelain"]).out !== "")
    return refuse("commit your changes first: the check is recorded against a commit");
  // The commit the check names, pinned as it starts: the lint and tests read the working tree,
  // so a tree that moves while the check runs (an edit made while it waits for its lease) gets no
  // verdict on it, pass or fail (RISA-4452).
  const named = git(["rev-parse", "HEAD"]).out;
  const record = libChild("checked_file", [dir], h.dir, env, { read: true });
  if (record.status !== 0) return record.status;
  const branch = () => git(["branch", "--show-current"]).out;
  if (!quick && pushedAhead(dir, branch(), h, env)) return 1;
  let asked = "full";
  if (quick) asked = branch().startsWith(h.prefixes.slice) ? "slice" : "quick";
  const based = libChild("check_base", [dir, asked], h.dir, env, { read: true });
  if (based.status !== 0) return based.status;
  const base = based.out;
  const diff = git(["diff", "--name-only", base, "HEAD"]);
  if (diff.status !== 0) return refuse(`check: git couldn't list the changes since ${base}, so no check ran`);
  let changed = diff.out;
  if (asked === "slice") {
    const own = libChild(
      "slice_own_changes",
      [dir, base],
      h.dir,
      env,
      { read: true },
      { input: `${changed}\n` },
    );
    if (own.status !== 0)
      return refuse(`check: git couldn't list the slice's own changes since ${base}, so no check ran`);
    changed = own.out;
  }
  const planArgs = ["--mode", asked, "--repo", dir, "--base", base, "--head", "HEAD"];
  const plan = run("node", [join(LOOPS_DIR, "check-plan.mjs"), ...planArgs], h.dir, env, {
    input: `${changed}\n`,
  });
  if (plan.status !== 0) return refuse("check: the check plan (check-plan.mjs) failed, so no check ran");
  const [mode = "", tooling = "", own = ""] = plan.out.split("\n").map((l: string) => l.trim());
  if (!mode) return refuse("check: the check plan (check-plan.mjs) gave no mode, so no check ran");
  rmSync(record.out, { force: true });
  put(1, `The ${mode} check of the diff since ${base.slice(0, 7)}${why ? ` (${why})` : ""}.\n`);
  if (tooling !== "0")
    put(1, "The diff touches the tooling: the tooling tests join after the project's check.\n");
  const hotfix = String(getValue(h.config, "branches.prefixes.hotfix").value ?? "");
  const on = branch();
  const priority = on.startsWith(h.prefixes.prd) || on.startsWith(hotfix) ? "1" : "";
  const capped = cappedMark(env);
  const rc = leaseRun(dir, h, env, { mode, tooling, own, base, why, priority, capped, head: named });
  const cappedText = capped && existsSync(capped) ? " --capped" : "";
  if (capped) rmSync(capped, { force: true });
  const short = named.slice(0, 7);
  const moved = treeMoved(git, named);
  if (moved)
    return refuse(
      `${mode} check refused on ${short}: ${moved} while it ran, so it checked no commit (exit ${rc} on that tree); no record written. Commit any formatting the check fixed, edit nothing while a check runs, then check again`,
    );
  if (rc) {
    put(2, `${mode} check failed (exit ${rc}) on ${short}: no passing record written\n`);
    return rc;
  }
  if (mode === "quick" || mode === "slice") {
    writeFileSync(record.out, `${named} quick ${base}${cappedText} ${why}\n`);
    put(1, `quick check passed on ${short} (${branch()}): ${why}\n`);
  } else {
    writeFileSync(record.out, `${named} full${cappedText}\n`);
    put(1, `pnpm check passed on ${short} (${branch()})\n`);
  }
  return 0;
};

/**
 * How the worktree moved from the clean commit NAMED since the check started: HEAD now another
 * commit, or the files `git status` lists (the first three), or "" when it stands as it did (RISA-4452).
 */
function treeMoved(git: (args: string[]) => { out: string; status: number | null }, named: string): string {
  const head = git(["rev-parse", "HEAD"]).out;
  if (head !== named) return `HEAD moved to ${head.slice(0, 7) || "an unreadable commit"}`;
  const st = git(["status", "--porcelain"]);
  if (st.status !== 0) return "git couldn't read the tree's status";
  const files = st.out.split("\n").filter(Boolean);
  if (!files.length) return "";
  const shown = files
    .slice(0, 3)
    .map((l) => l.slice(3))
    .join(", ");
  return `the tree changed (${shown}${files.length > 3 ? `, and ${files.length - 3} more` : ""})`;
}

/** A bash exit under errexit (`set -e`, or `die`): the code the command ends with. */
class Exit {
  code: number;
  constructor(code: number) {
    this.code = code;
  }
}

/** A step's code, as errexit takes it: a failure ends the command with it. */
function must(code: number): void {
  if (code !== 0) throw new Exit(code);
}

/** `die`: TEXT on stderr, and the command ends with 1. */
function die(text: string): never {
  throw new Exit(refuse(text));
}

/** Words as bash's unquoted expansion splits them. */
const words = (text: string): string[] => text.split(/[ \t\n]+/).filter(Boolean);

/** A config value as `config_get` prints it; its "no value" line and exit 1 when it has none (errexit). */
function need(h: Here, key: string): string {
  if (getValue(h.config, key).value === undefined) throw new Exit(refuse(`risa.json: no value for ${key}`));
  return configText(h, key);
}

/**
 * `out=$(git ARGS 2>&1)`: git run in DIR with ENV, its stdout and stderr read as one, in their
 * order, through a temp file removed however the read ends; with no temp folder to be had (an
 * unwritable TMPDIR), through sh's `2>&1` on one pipe instead (RISA-2506).
 */
export function merged(args: string[], dir: string, env: Env): string {
  let tmp: string;
  try {
    tmp = mkdtempSync(`${env.TMPDIR || "/tmp"}/risa-sync.`);
  } catch {
    const r = spawnSync("sh", ["-c", 'exec git "$@" 2>&1', "sh", ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
      maxBuffer: Infinity,
    });
    return (r.stdout ?? "").replace(/\n+$/, "");
  }
  try {
    const path = join(tmp, "out");
    const fd = openSync(path, "w");
    try {
      spawnSync("git", args, { cwd: dir, env, stdio: ["inherit", fd, fd] });
    } finally {
      closeSync(fd);
    }
    return readFileSync(path, "utf8").replace(/\n+$/, "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const PLAN_SYNC = join(LOOPS_DIR, "planning/plan-sync.ts");
const shown: Io = { stdout: "inherit" };

/**
 * sync: the bash arm's steps in its order. In a prd, plan or hotfix branch's worktree, after
 * the unsynced-merge clear and the plan files' retry, one of four outcomes from the library's
 * helpers: up to date; the trunk's CI lists merged; no merge needed (a fast-forward, or the
 * lists' own commit); a full merge, the moved plan files set aside and restored. Then the
 * types relink.
 */
const sync: Command = (_word, args, h) => {
  const env = handedOn(h);
  try {
    return syncIn(args, h, env);
  } catch (e) {
    if (e instanceof Exit) return e.code;
    throw e;
  }
};

/**
 * The migrations a sync brought into DIR: the files between BEFORE and HEAD directly in the
 * project's migrations folder (`paths.migrations`, else the default; never a subfolder's, as
 * drizzle's meta/) whose names are migrations by migrationClash's rule, by name (RISA-1622).
 */
function migrationsBrought(h: Here, dir: string, before: string, env: Env): string[] {
  const folder = String(getValue(h.config, "paths.migrations").value || DEFAULT_MIGRATIONS).replace(
    /\/+$/,
    "",
  );
  const r = run(
    "git",
    ["-C", dir, "diff", "--name-only", "--diff-filter=d", before, "HEAD", "--", folder],
    h.dir,
    env,
  );
  must(r.status);
  return r.out
    .split("\n")
    .filter((f: string) => f.startsWith(`${folder}/`) && !f.slice(folder.length + 1).includes("/"))
    .map((f: string) => f.slice(folder.length + 1))
    .filter(isMigration);
}

/**
 * The line a sync that brought migrations NAMES prints: the stack trails until the datastore
 * reset, and serve and browser won't refuse it when the project sets no hooks.migrationsBehind.
 */
function trailingLine(h: Here, what: string, names: string[]): string {
  const guard =
    getValue(h.config, "hooks.migrationsBehind").value === undefined
      ? " (the project sets no hooks.migrationsBehind, so serve and browser will not refuse a trailing stack)"
      : "";
  return `${what}, which brought migration(s) ${names.join(", ")}: this worktree's stack trails until you run ${configText(h, "commands.datastoreReset")}${guard}; a check run before it fails on the database, not the code. Then: ${configText(h, "tool.prd")} check`;
}

function syncIn(args: string[], h: Here, env: Env): number {
  const name = hereName(h.dir, h.loops, h.top);
  if (!name) return refuse(`run ${configText(h, "tool.prd")} sync inside a PRD's worktree`);
  const dir = `${h.loops}/${name}`;
  const git = (gitArgs: string[], io: Io = {}) => run("git", ["-C", dir, ...gitArgs], h.dir, env, io);
  const read = (r: { status: number; out: string }): string => {
    must(r.status);
    return r.out;
  };
  const node = (file: string, nodeArgs: string[], io: Io = shown) =>
    run("node", [...TS_HOOK_ARGS, file, ...nodeArgs], h.dir, env, io);
  const lib = (from: LandingFile, fn: string, libArgs: string[], io: Io = {}) =>
    libChild(fn, libArgs, h.dir, env, { from, read: true }, io);
  // In a landing's own worktree the branch checked out is `landing/<branch>`: `ref`, what git is given.
  const { dropHeldRef, landedLine, landingLeft, landingLive, landingOfRef, landingRef } = landingDoor();
  const ref = read(git(["branch", "--show-current"]));
  const landing = landingOfRef(ref) !== null;
  const branch = landingOfRef(ref) ?? ref;
  const prefix = (kind: string) => String(getValue(h.config, `branches.prefixes.${kind}`).value ?? "");
  const [prd, plan, hotfix] = [prefix("prd"), prefix("plan"), prefix("hotfix")];
  if (![prd, plan, hotfix].some((p) => branch.startsWith(p)))
    return refuse(`${branch} isn't a ${prd}, ${plan} or ${hotfix} branch`);
  must(libChild("unsynced_clear", [dir], h.dir, env, { from: "unsynced" }, shown).status);
  const before = read(git(["rev-parse", "HEAD"]));
  const say = (text: string) => put(1, `${text}\n`);
  let force = false;
  if (args[0] === "--force") force = true;
  else if (args[0])
    return refuse(`sync: unknown option ${args[0]} (--force merges even when dev's changes don't need it)`);
  const topic = branch.slice(branch.indexOf("/") + 1);
  const trunk = env.TRUNK || configText(h, "branches.trunk");
  const stored = git(["rev-parse", "--path-format=absolute", "--git-path", `risa-plans/${topic}.base`]);
  // A landing's worktree holds no plan copy: they are the builder's.
  if (!landing && isFile(stored.out)) node(PLAN_SYNC, ["retry", topic, dir]);
  const unquarantined = read(lib("landing-lib", "trunk_unquarantined", [ref]));
  const files = (keys: readonly string[]) =>
    keys.flatMap((key) => {
      const v = getValue(h.config, key).value;
      return v === undefined ? [] : [Array.isArray(v) ? v.join("\n") : String(v)];
    });
  const ciLists = files(CI_LIST_KEYS);
  const inMain = (...gitArgs: string[]): string | null => {
    const r = run("git", ["-C", h.main, ...gitArgs], h.dir, env);
    return r.status === 0 ? r.out : null;
  };
  // Read once: the trunk may move meanwhile (a landing of this very branch), and what is judged is what is merged.
  const from = inMain("rev-parse", "--verify", "--quiet", `${trunk}^{commit}`);
  if (from === null) die(`sync: the commit ${trunk} is at can't be read in ${h.main}: run it again`);
  /** What a landing of this branch added and couldn't hand back, merged in first, and its branch gone. */
  function landed(): void {
    const theirs = landingRef(branch);
    if (!inMain("rev-parse", "--verify", "--quiet", `refs/heads/${theirs}`)) return;
    const live = landingLive(h.main, dir);
    if (live) {
      say(`A landing of ${branch} runs (pid ${live.pid}): what it adds comes in when it ends`);
      return;
    }
    const { commit: at, withdrawn } = landingLeft(h.main, branch, ref);
    if (withdrawn) die(`sync: ${withdrawn}`);
    if (at && inMain("merge-base", "--is-ancestor", at, ref) === null) {
      const message = `chore(${topic}): merge what a landing of ${branch} added`;
      const level = inMain("merge-base", "--is-ancestor", ref, at) !== null;
      const how = level
        ? ["--ff-only"]
        : ["--no-ff", "--no-commit", "-m", message, "-m", landedLine(branch, at)];
      const out = merged(["-C", dir, "merge", ...how, at], h.dir, env);
      const begun = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status === 0;
      if (!begun && inMain("merge-base", "--is-ancestor", at, ref) === null) {
        say(out);
        die(`the merge of ${theirs} into ${branch} didn't start`);
      }
      if (begun) {
        if (isFile(join(dir, "CHANGELOG.md")))
          must(node(join(LOOPS_DIR, "landing/sync-changelog.ts"), ["apply", dir]).status);
        if (git(["diff", "--name-only", "--diff-filter=U"]).out) {
          say(out);
          die(`the merge of ${theirs} into ${branch} stopped on conflicts: resolve them and commit`);
        }
        must(git(["commit", "-q", "--no-edit"], shown).status);
      }
      say(`Merged what a landing of ${branch} added (${theirs})`);
    }
    const left = dropHeldRef({ main: h.main, home: dir, branch });
    if (left) say(left);
  }
  const { listTaken, listsToSync, trunkDrift } = trunkDriftModule();
  if (!landing) landed();
  const lists = listsToSync(inMain, ref, from, ciLists).join("\n");
  const planSync = (verb: string) => must(node(PLAN_SYNC, [verb, topic, dir]).status);

  /** What names a landing whose commits landed and come in with the trunk while it still runs, as landed() does. */
  const besideWords = (): string[] => {
    const own = landing
      ? null
      : inMain("rev-parse", "--verify", "--quiet", `refs/heads/${landingRef(branch)}`);
    const has = (into: string) => inMain("merge-base", "--is-ancestor", own ?? "", into) !== null;
    return own && !has(ref) && has(from) ? ["-m", landedLine(branch, own)] : [];
  };
  const beside = besideWords();

  /** sync_merge: the trunk merged into the branch; a CI list taken earlier takes the trunk's side. */
  const merge = (message: string, moved = ""): void => {
    const how = ["--no-ff", "--no-commit", "-m", message, ...beside];
    const out = merged(["-C", dir, "merge", ...how, from], h.dir, env);
    if (git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status !== 0) {
      say(out);
      if (moved) planSync("drop");
      die(`the merge of ${trunk} into ${branch} didn't start`);
    }
    if (moved) {
      must(git(["rm", "-q", "--cached", "--ignore-unmatch", "--", ...words(moved)], shown).status);
      planSync("restore");
    }
    const base = inMain("merge-base", ref, from);
    for (const f of ciLists)
      if (base !== null && listTaken(inMain, ref, f, from, base))
        must(git(["checkout", from, "--", f], shown).status);
    if (isFile(join(dir, "CHANGELOG.md")))
      must(node(join(LOOPS_DIR, "landing/sync-changelog.ts"), ["apply", dir]).status);
    if (git(["diff", "--name-only", "--diff-filter=U"]).out) {
      say(out);
      die(`the merge of ${trunk} into ${branch} stopped on conflicts: resolve them and commit`);
    }
    must(git(["commit", "-q", "--no-edit"], shown).status);
  };

  /** sync_aside: the plan files the trunk moved to the store and the branch still tracks, set aside. */
  const aside = (): string => {
    if (landing) return "";
    const plans = need(h, "paths.plans");
    const files = PLAN_KINDS.map((kind) => planFile({ paths: { plans } }, topic, kind));
    if (!git(["diff", "--name-only", "--diff-filter=D", `HEAD...${from}`, "--", ...files]).out) return "";
    return read(node(PLAN_SYNC, ["aside", topic, dir, from], {}));
  };

  const relink = (): number =>
    libChild("relink_types", [dir, before], h.dir, env, { from: "landing-lib" }, shown).status;
  // A read git refuses has its words on stderr and counts as no drift.
  const drift = trunkDrift((...a) => inMain(...a) ?? "", ref, from, files(DRIFT_SKIP_KEYS)).join("\n");
  if (!drift && !lists) {
    say(`${branch} is up to date with ${trunk} (only backlog commits are newer, if any)`);
  } else if (!drift) {
    merge(`chore(${topic}): merge ${trunk} into ${branch} (CI lists)`);
    say(`Merged ${trunk}'s CI lists into ${branch} (nothing else but backlog commits). No recheck needed`);
  } else if (
    // A landing named on a merge is still found as the branch's: a fast-forward has nowhere to name it.
    !beside.length &&
    !force &&
    !unquarantined &&
    lib("unsynced", "unsynced_safe", [ref, from], shown).status === 0
  ) {
    // A branch whose own commits have all landed is fast-forwarded level (RISA-1592).
    if (git(["merge-base", "--is-ancestor", ref, from]).status === 0) {
      const moved = aside();
      if (git(["merge", "-q", "--ff-only", from], shown).status !== 0) {
        if (moved) planSync("drop");
        die(`the fast-forward of ${branch} to ${trunk} failed`);
      }
      if (moved) planSync("restore");
      const brought = migrationsBrought(h, dir, before, env);
      if (brought.length)
        say(trailingLine(h, `${branch} had nothing unlanded: fast-forwarded it to ${trunk}`, brought));
      else say(`${branch} had nothing unlanded: fast-forwarded it to ${trunk}. No recheck needed`);
      return relink();
    }
    if (lists) {
      must(git(["checkout", from, "--", ...words(lists)], shown).status);
      const commit = [
        "commit",
        "-q",
        "-m",
        `chore(${topic}): take ${trunk}'s CI lists`,
        "--",
        ...words(lists),
      ];
      must(git(commit, shown).status);
      say(`Took ${trunk}'s CI lists (${words(lists).join(",")}) into ${branch}`);
    }
    say(
      `${branch} needs no merge: ${trunk}'s changes share no file with it and bring nothing risky. No recheck needed (${configText(h, "tool.prd")} sync --force merges anyway, when you need that code)`,
    );
  } else {
    if (!force && unquarantined)
      say(
        `${trunk} took ${words(unquarantined).join(",")} out of quarantine and changed it since ${branch} last merged: merging`,
      );
    const moved = aside();
    merge(`chore(${topic}): merge ${trunk} into ${branch}`, moved);
    const brought = migrationsBrought(h, dir, before, env);
    if (brought.length) say(trailingLine(h, `Merged ${trunk} into ${branch}`, brought));
    else
      say(
        `Merged ${trunk} into ${branch}. If seeds or migrations changed: ${configText(h, "commands.datastoreReset")}. Then: ${configText(h, "tool.prd")} check`,
      );
    // A clean merge can leave an import pointing at a file the trunk renamed or removed (RISA-3944).
    let stale: string[];
    try {
      stale = staleImports(dir, before, from, env);
    } catch (e) {
      if (e instanceof GitFailed)
        die(`sync: the merge is committed, but its imports couldn't be read: ${e.message}`);
      throw e;
    }
    if (stale.length) {
      say(
        `The merge is committed, but these imports now point at a file ${trunk} renamed or removed: fix them before ${configText(h, "tool.prd")} check`,
      );
      for (const line of stale) say(`  ${line}`);
    }
  }
  return relink();
}

/** Each command's name (its route entry's) to its function. */
export const checkoutArms: [string, Command][] = [
  ["serve", serve],
  ["dev-sync", devSync],
  ["check", check],
  ["sync", sync],
];
