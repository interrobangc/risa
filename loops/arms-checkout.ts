// arms-checkout.ts: the glue of the checkout commands that were prd.sh's arms
// (ddd-command-router-1-3-2): serve, dev-sync and check, each a function of the command map's
// shape (commands.ts). None copies the bash library: serve and dev-sync start the library's own
// function (serve_stack, dev_sync) in a fresh bash, since landing, the browser checks and
// recovery call the same functions and their locks (the backlog lock, the typegen lock) stay one
// copy; check's own steps are TypeScript, and the library's helpers it shares with landing
// (unsynced_clear, checked_file, check_base, slice_own_changes) run as children.
//
// The records (loops/arms-checkout.test.mjs and loops/arms-check.test.mjs, their golden files
// under sample-project/) hold what each starts and prints to what the bash arm did.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { basename, join } from "node:path";
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR, hereName } from "./here.ts";
import type { Env, Here } from "./here.ts";
import { getValue } from "./config.mjs";
import { onPath } from "./host.mjs";
import { configText, folder, handedOn, put, refuse, startNode, useNode } from "./arms-base.ts";

/**
 * The library runner's options: whether the function sits in unsynced.sh too, and whether the
 * arm read its answer (`x=$(fn …)`, or `fn … || die`), where bash runs the function with errexit
 * off: a failing command inside it doesn't end it (slice_own_changes's grep finding nothing).
 */
interface Lib {
  unsynced?: boolean;
  read?: boolean;
}

/**
 * A fresh bash's arguments running the bash library's function FN with ARGS, as prd.sh ran
 * its arms: under the strict options, lib.sh (and unsynced.sh when asked) sourced from this
 * release's loops/ folder, the Node on PATH as its setup set it, then the function. The
 * environment handed on already has that Node first and wrote its line: `use_node`'s own
 * line would be a second, so its stderr goes.
 */
function libArgv(fn: string, args: string[], lib: Lib = {}): string[] {
  const q = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
  const sources = [`source ${q(`${LOOPS_DIR}/lib.sh`)}`];
  if (lib.unsynced) sources.push(`source ${q(`${LOOPS_DIR}/unsynced.sh`)}`);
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
function codeOf(r: { error?: Error; status: number | null; signal: NodeJS.Signals | null }): number {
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
  return startLib(start, "dev_sync", [args[0] ?? ""], env);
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
  return startNode(start, "check-times.mjs", ["--log", log, ...(since ? ["--since", since] : [])], env);
}

/** A temp file's name as mktemp makes it, the file itself gone (the capped mark); "" when none could be made. */
function cappedMark(env: Env): string {
  try {
    const mark = mkdtempSync(`${env.TMPDIR || "/tmp"}/risa-check-capped.`);
    rmdirSync(mark);
    return mark;
  } catch {
    return "";
  }
}

/**
 * The check's run in the worktree DIR, as the bash arm's subshell: `use_node` there, then the
 * check hook's steps and test files and the budget's expected time as quiet children, then the
 * lease script's `run check` with stdio inherited; its exit code.
 */
function leaseRun(dir: string, h: Here, env: Env, p: Plan): number {
  const sub: Env = { ...env };
  if (!useNode(dir, h.main, sub)) return 1;
  sub.RISA_CHECK_CAPPED = p.capped;
  const hook = join(LOOPS_DIR, "check-hook.sh");
  const hookArgs = [p.mode, p.base, p.tooling, ...p.own.split(/[ \t\n]+/).filter(Boolean)];
  const quiet = (file: string, args: string[]): string =>
    (
      spawnSync(file, args, { cwd: dir, env: sub, stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" })
        .stdout ?? ""
    ).replace(/\n+$/, "");
  const steps = quiet(hook, ["--steps", ...hookArgs]);
  const files = quiet(hook, ["--files", ...hookArgs]);
  const branch = run("git", ["branch", "--show-current"], dir, sub).out;
  const expect = quiet("node", [
    join(LOOPS_DIR, "check-budget.mjs"),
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
  const runner = [join(LOOPS_DIR, "check-run.sh"), p.mode, p.why, "--", hook, ...hookArgs];
  const r = spawnSync(lease, ["run", "check", "--label", label, "--", ...runner], {
    cwd: dir,
    env: {
      ...sub,
      RISA_CHECK_STEPS: steps,
      RISA_CHECK_FILES: files,
      RISA_LEASE_EXPECT: expect,
      RISA_LEASE_PRIORITY: p.priority,
    },
    stdio: "inherit",
  });
  return codeOf(r);
}

/** What the check runs on: the plan's mode, tooling flag and own-tests words, the base, the why, the lease priority, the capped mark. */
interface Plan {
  mode: string;
  tooling: string;
  own: string;
  base: string;
  why: string;
  priority: string;
  capped: string;
}

/**
 * check: the bash arm's steps in its order. `--times` prints the check log's summary; else,
 * in a `.loops` worktree with a clean tree, the mode (full; quick; slice on a slice branch),
 * the plan's three lines, the header, the lease run, then the failure line and code, or the
 * passing record and its line.
 */
const check: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  if (` ${args.join(" ")} `.includes(" --times ")) return checkTimes(args, h, env, start);
  const name = hereName(h.dir, h.loops);
  if (!name) return refuse(`run ${configText(h, "tool.prd")} check inside a .loops worktree`);
  const dir = `${h.loops}/${name}`;
  let quick = false;
  let why = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--quick")
      return refuse(`check: unknown argument ${args[i]} (--quick "<why>"; --times [--since <date>])`);
    quick = true;
    why = args[i + 1] ?? "";
    if (!why || why.startsWith("-")) return refuse(`check --quick needs a reason: --quick "<why>"`);
    i++;
  }
  const clear = libChild("unsynced_clear", [dir], h.dir, env, { unsynced: true }, { stdout: "inherit" });
  if (clear.status !== 0) return clear.status;
  const git = (gitArgs: string[], io: Io = {}) => run("git", ["-C", dir, ...gitArgs], h.dir, env, io);
  if (git(["status", "--porcelain"]).out !== "")
    return refuse("commit your changes first: the check is recorded against a commit");
  const record = libChild("checked_file", [dir], h.dir, env, { read: true });
  if (record.status !== 0) return record.status;
  const branch = () => git(["branch", "--show-current"]).out;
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
  const [mode = "", tooling = "", own = ""] = plan.out.split("\n").map((l) => l.trim());
  if (!mode) return refuse("check: the check plan (check-plan.mjs) gave no mode, so no check ran");
  rmSync(record.out, { force: true });
  put(1, `The ${mode} check of the diff since ${base.slice(0, 7)}${why ? ` (${why})` : ""}.\n`);
  if (tooling !== "0")
    put(1, "The diff touches the tooling: the tooling tests join after the project's check.\n");
  const hotfix = String(getValue(h.config, "branches.prefixes.hotfix").value ?? "");
  const on = branch();
  const priority = on.startsWith(h.prefixes.prd) || on.startsWith(hotfix) ? "1" : "";
  const capped = cappedMark(env);
  const rc = leaseRun(dir, h, env, { mode, tooling, own, base, why, priority, capped });
  const cappedText = capped && existsSync(capped) ? " --capped" : "";
  if (capped) rmSync(capped, { force: true });
  if (rc) {
    put(
      2,
      `${mode} check failed (exit ${rc}) on ${git(["rev-parse", "--short", "HEAD"]).out}: no passing record written\n`,
    );
    return rc;
  }
  const head = git(["rev-parse", "HEAD"]).out;
  if (mode === "quick" || mode === "slice") {
    writeFileSync(record.out, `${head} quick ${base}${cappedText} ${why}\n`);
    put(1, `quick check passed on ${git(["rev-parse", "--short", "HEAD"]).out} (${branch()}): ${why}\n`);
  } else {
    writeFileSync(record.out, `${head} full${cappedText}\n`);
    put(1, `pnpm check passed on ${git(["rev-parse", "--short", "HEAD"]).out} (${branch()})\n`);
  }
  return 0;
};

/** Each command's name (its route entry's) to its function. */
export const checkoutArms: [string, Command][] = [
  ["serve", serve],
  ["dev-sync", devSync],
  ["check", check],
];
