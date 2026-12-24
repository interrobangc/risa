// tooling-record.ts: a tooling run's record, by the tree it ran on (RISA-2374,
// RISA-2426). A job (`risa job run`, through checks/tooling-job.ts) whose command is the project's tooling
// tests (commands.toolingTests, else its check, as landing/land.sh's tier-none tooling gate
// picks it), bare or after the project's datastore start (`<commands.datastoreStart> &&`,
// RISA-4624), writes, as it ends, one line to its worktree's git dir
// (`<name>-tooling-run`, lib.sh's tooling_record_file): `<tree> <state> <command>`.
// The tree is the worktree's content when the run started, dirty and untracked files
// included (a copy of the index with every change added, never just HEAD's), so a run on
// an uncommitted tree that is then committed unchanged names the commit's tree. The
// state is `pass` only for a run that exited 0, wasn't capped and left the tree as it
// found it; else `fail`, `capped` (a step narrowed past its cap: RISA_CHECK_CAPPED's
// file, as `check` reads it) or `stale` (the tree changed during the run). landing/land.sh
// reads only a `pass` on its tip's tree. Only a run from the worktree's top is recorded
// (land reads from the top). A config that won't load or a record that won't write
// costs the record, never the run, and says so in one line (RISA-2432).
//   node loops/tooling-record.ts tree [<dir>]   the worktree's tree, as a run records it
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, loadConfig, sharedNames } from "./config/config.ts";
import { isMain } from "./shared/is-main.mjs";

type Env = Record<string, string | undefined>;

/** A started tooling run: its command, the tree it started on, its record and capped files. */
export type ToolingRun = { command: string; tree: string; file: string; dir: string; capped: string };

const git = (dir: string, args: string[], env: Env = process.env) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...env } });

/** One line to stderr. */
const toStderr = (line: string) => void process.stderr.write(`${line}\n`);
/** An error's first line. */
const firstLine = (e: unknown) => String(e instanceof Error ? e.message : e).split("\n")[0];

/**
 * The tree of DIR's worktree as it stands: a temporary index (the real one's copy, for
 * its stat cache) with every change and untracked, unignored file added. Null outside a
 * worktree or on a git failure. Writes blobs to the object store; touches no ref or index.
 */
export function worktreeTree(dir: string): string | null {
  const index = git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (index.status !== 0) return null;
  const tmp = mkdtempSync(join(tmpdir(), "risa-tooling-tree-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };
    if (existsSync(index.stdout.trim())) copyFileSync(index.stdout.trim(), env.GIT_INDEX_FILE);
    if (git(dir, ["add", "-A"], env).status !== 0) return null;
    const tree = git(dir, ["write-tree"], env);
    return tree.status === 0 ? tree.stdout.trim() : null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** RUN's record written with STATE; one that won't write is said through WARN. */
function writeState(run: ToolingRun, state: string, warn: (line: string) => void): void {
  try {
    writeFileSync(run.file, `${run.tree} ${state} ${run.command}\n`);
  } catch (e) {
    warn(`tooling record: not written to ${run.file}: ${firstLine(e)}`);
  }
}

/**
 * The project's tooling command (commands.toolingTests, else commands.check), and the project's
 * NAME, when CMD in CWD is it given whole (`pnpm test:tooling` as its words, or `bash -c
 * '<command>'`, there also as `<commands.datastoreStart> && <command>`, as a check hook starts its
 * test database first: exit 0 is still the command's own; RISA-4624), with a config to read (one
 * there that won't load is said through WARN); else null.
 */
export function toolingCommand(
  cmd: string[],
  cwd: string,
  env: Env,
  warn: (line: string) => void = toStderr,
): { command: string; name: string } | null {
  const path = configPath(env, cwd);
  if (!existsSync(path)) return null;
  let config;
  try {
    config = loadConfig({ path, env }).config;
  } catch (e) {
    warn(`tooling record: none for this run, the config didn't load: ${firstLine(e)}`);
    return null;
  }
  const command = config.commands?.toolingTests ?? config.commands?.check;
  if (typeof command !== "string" || !config.name) return null;
  const shell = /^(ba)?sh$/.test(cmd[0] ?? "") && cmd[1] === "-c" && cmd.length === 3;
  const given = (shell ? cmd[2] : cmd.join(" ")).trim();
  const start = config.commands?.datastoreStart;
  const started = shell && typeof start === "string" && given === `${start.trim()} && ${command.trim()}`;
  return given === command.trim() || started ? { command, name: config.name } : null;
}

/**
 * The tooling run a job's CMD in CWD starts, or null when it isn't one: its tooling command
 * (toolingCommand) from a git worktree's top (a subfolder's run isn't the top's). Its tree is read
 * now, and its record reads `fail` until its end; `capped` is the file a capping step touches, in a temp dir toolingRunEnd removes.
 */
export function toolingRunStart(
  cmd: string[],
  cwd: string,
  env: Env,
  warn: (line: string) => void = toStderr,
): ToolingRun | null {
  const known = toolingCommand(cmd, cwd, env, warn);
  if (!known) return null;
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  if (gitDir.status !== 0 || top.status !== 0 || prefix.status !== 0 || prefix.stdout.trim()) return null;
  const dir = top.stdout.trim();
  const tree = worktreeTree(dir);
  if (!tree) return null;
  const file = join(gitDir.stdout.trim(), sharedNames({ name: known.name }).toolingRun);
  const capped = join(mkdtempSync(join(tmpdir(), "risa-tooling-capped-")), "capped");
  const run = { command: known.command, tree, file, dir, capped };
  // Until its end says otherwise: one killed before it can write leaves no older pass standing.
  writeState(run, "fail", warn);
  return run;
}

/**
 * A tooling run's end: its record written, the state by CODE (null: stopped, so
 * `fail`), its capped mark and the tree now (`stale` when it moved); its capped mark's
 * temp dir removed. A record that won't write is said through WARN.
 * @returns the state written
 */
export function toolingRunEnd(
  run: ToolingRun,
  code: number | null,
  warn: (line: string) => void = toStderr,
): string {
  const capped = existsSync(run.capped);
  rmSync(join(run.capped, ".."), { recursive: true, force: true });
  const state =
    code !== 0 ? "fail" : capped ? "capped" : worktreeTree(run.dir) !== run.tree ? "stale" : "pass";
  writeState(run, state, warn);
  return state;
}

/** `tree [<dir>]`: prints the worktree's tree; exits 2 on usage, 1 with no tree. */
export function main(args: string[]): void {
  const [sub, dir = process.cwd()] = args;
  if (sub !== "tree") {
    console.error("usage: node loops/tooling-record.ts tree [<dir>]");
    process.exit(2);
  }
  const tree = worktreeTree(dir);
  if (!tree) process.exit(1);
  console.log(tree);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
