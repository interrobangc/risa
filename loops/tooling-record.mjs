// tooling-record.mjs: a tooling run's record, by the tree it ran on (RISA-2374,
// RISA-2426). A job (`risa job run`, dispatch/job.mjs) whose command is the project's tooling
// tests (commands.toolingTests, else its check, as landing/land.sh's tier-none tooling gate
// picks it) writes, as it ends, one line to its worktree's git dir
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
//   node loops/tooling-record.mjs tree [<dir>]   the worktree's tree, as a run records it
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, loadConfig } from "./config/config.mjs";
import { isMain } from "./shared/is-main.mjs";

/** @param {string} dir @param {string[]} args @param {Record<string, string | undefined>} [env] */
const git = (dir, args, env = process.env) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...env } });

/** One line to stderr (a job's runner passes its log instead). @param {string} line */
const toStderr = (line) => void process.stderr.write(`${line}\n`);
/** An error's first line. @param {unknown} e */
const firstLine = (e) => String(e instanceof Error ? e.message : e).split("\n")[0];

/**
 * The tree of DIR's worktree as it stands: a temporary index (the real one's copy, for
 * its stat cache) with every change and untracked, unignored file added. Null outside a
 * worktree or on a git failure. Writes blobs to the object store; touches no ref or index.
 * @param {string} dir
 * @returns {string | null}
 */
export function worktreeTree(dir) {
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

/**
 * The tooling run a job's CMD in CWD starts, or null when it isn't one: the project's
 * tooling command (commands.toolingTests, else commands.check) given whole (`pnpm
 * test:tooling` as its words, or `bash -c '<command>'`), from a git worktree's top (a
 * subfolder's run isn't the top's), with a config to read (one there that won't load
 * is said through WARN). Its tree is read now; `capped` is the file a capping step
 * touches, in a temp dir toolingRunEnd removes.
 * @param {string[]} cmd @param {string} cwd @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} [warn]
 * @returns {{ command: string, tree: string, file: string, dir: string, capped: string } | null}
 */
export function toolingRunStart(cmd, cwd, env, warn = toStderr) {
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
  const given =
    /^(ba)?sh$/.test(cmd[0] ?? "") && cmd[1] === "-c" && cmd.length === 3 ? cmd[2] : cmd.join(" ");
  if (given.trim() !== command.trim()) return null;
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const prefix = git(cwd, ["rev-parse", "--show-prefix"]);
  if (gitDir.status !== 0 || top.status !== 0 || prefix.status !== 0 || prefix.stdout.trim()) return null;
  const dir = top.stdout.trim();
  const tree = worktreeTree(dir);
  if (!tree) return null;
  const file = join(gitDir.stdout.trim(), `${config.name}-tooling-run`);
  const capped = join(mkdtempSync(join(tmpdir(), "risa-tooling-capped-")), "capped");
  return { command, tree, file, dir, capped };
}

/**
 * A tooling run's end: its record written, the state by CODE (null: stopped, so
 * `fail`), its capped mark and the tree now (`stale` when it moved); its capped mark's
 * temp dir removed. A record that won't write is said through WARN.
 * @param {{ command: string, tree: string, file: string, dir: string, capped: string }} run
 * @param {number | null} code
 * @param {(line: string) => void} [warn]
 * @returns {string} the state written
 */
export function toolingRunEnd(run, code, warn = toStderr) {
  const capped = existsSync(run.capped);
  rmSync(join(run.capped, ".."), { recursive: true, force: true });
  const state =
    code !== 0 ? "fail" : capped ? "capped" : worktreeTree(run.dir) !== run.tree ? "stale" : "pass";
  try {
    writeFileSync(run.file, `${run.tree} ${state} ${run.command}\n`);
  } catch (e) {
    warn(`tooling record: not written to ${run.file}: ${firstLine(e)}`);
  }
  return state;
}

if (isMain(import.meta.url)) {
  const [sub, dir = process.cwd()] = process.argv.slice(2);
  if (sub !== "tree") {
    console.error("usage: node loops/tooling-record.mjs tree [<dir>]");
    process.exit(2);
  }
  const tree = worktreeTree(dir);
  if (!tree) process.exit(1);
  console.log(tree);
}
