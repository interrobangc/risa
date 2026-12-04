// The fleet folder's migrate (fleet-workspace): where every project's checkout goes, and the
// steps that move it there. `risa workspace` (workspace.mjs) prints and runs what this
// module plans.
//
// - workspaceRoot(env): the fleet folder: RISA_WORKSPACE, else <home>/git/risa-fleet.
// - projectName(path, env): the folder a checkout gets there: its config's `name`, else
//   the folder's base name (a config that won't load counts as none).
// - migratePlan({ machine, env }): { root, repos, problems, steps }, read from the machine
//   config and the disk, changing nothing. Each repo is { name, from, to, state }: `there`
//   when its path is already inside the root (by real path), else `move`. problems: the
//   plan-level refusals (two projects with one name, a destination that exists while its
//   source does, a source on another device than the root's nearest existing parent, no
//   machine config). steps: one `move` per project to move, one `config` for the machine
//   config, and one for the services file when it names a moved path. A step is a value,
//   { id, kind, …, line }, `line` being what the dry run prints.
//   With a journal (below) the plan's repos are the journal's, each judged against the disk
//   again; a journal recording a run that did nothing (every project still at its old
//   path, the autostart job as the journal found it) is dropped and the plan made fresh.
//   Per project to move, in order: `move`, then `worktrees`, then `state`; then `config`.
// - The journal (journalPath(env): ~/.risa/workspace-migrate.json; readJournal,
//   writeJournal, dropJournal): what the disk can't tell after a partial run: each moving
//   project's name, from and to, the autostart job's state at the start, and each
//   project's worktree paths as git listed them before the move.
// - runSteps(plan, { env, stopAfter, log, autostart }): writes the journal (the plan's, or
//   a new one) before the first step, runs each step in order and logs `<id>: done` (the
//   disk already shows it), `<id>: did` or `<id>: failed: …`; a throw stops it, rethrown
//   with the step's id (`.step`), the journal left. stopAfter: stop after that step id.
//   It never deletes the journal. Each step kind's function reads the disk first:
//   - move: make the root, rename from onto to. from gone and to there: done; both: throw.
//   - worktrees: `git worktree repair` in the moved checkout with every recorded worktree
//     (one inside the old checkout at its new place, one outside as it was); a local
//     core.hooksPath under from is set to the same path under to.
//   - state: in the JSON files of the checkout's .loops/.sessions, .jobs, .requests,
//     .heartbeat (two folders deep) and .services/ports.json, from becomes to in every
//     string value and key wherever not followed by a letter, digit, `.`, `_` or `-`; a
//     file that isn't JSON, or holds no such string, is left as it is. No worktree is read.
//   - config: each repos[].path equal to a from becomes its to (editJsonFile).
// - editJsonFile(path, edit): the one way the machine config and the services file are
//   written: parse, EDIT (it changes the object, or returns a new one), write a temp file
//   beside the real path and rename it on, keeping every key EDIT leaves and the file's
//   mode. EDIT throwing leaves the file whole.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { configIn, loadConfig } from "./config.mjs";
import { machineConfigPath } from "./machine.mjs";
import { servicesPath } from "./service-config.mjs";

/** The fleet folder's place under the home folder when RISA_WORKSPACE is unset. */
export const DEFAULT_ROOT = join("git", "risa-fleet");

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ name: string, from: string, to: string, state: "there" | "move" }} PlanRepo */
/**
 * @typedef {{ id: string, kind: "move" | "worktrees" | "state", name: string, from: string, to: string, line: string }
 *   | { id: string, kind: "config", file: string, what: "machine" | "services",
 *       moves: { from: string, to: string }[], line: string }} Step
 */
/**
 * @typedef {{ version: 1, root: string, repos: { name: string, from: string, to: string }[],
 *   autostart: unknown, worktrees: Record<string, string[]> }} Journal
 */
/** @typedef {{ root: string, repos: PlanRepo[], problems: string[], steps: Step[], journal?: Journal }} Plan */

/** The fleet folder. @param {Env} [env] */
export function workspaceRoot(env = process.env) {
  if (env.RISA_WORKSPACE) return resolve(env.RISA_WORKSPACE);
  return join(env.HOME || homedir(), DEFAULT_ROOT);
}

/** The name a checkout at PATH goes by in the fleet folder. @param {string} path @param {Env} [env] */
export function projectName(path, env = process.env) {
  try {
    const file = configIn(path);
    if (file) {
      const name = loadConfig({ path: file, env }).config.name;
      if (typeof name === "string" && name) return name;
    }
  } catch {
    // A config that won't load: the folder's name.
  }
  return basename(resolve(path));
}

/** PATH's real path; a path not there yet: its nearest existing parent's real path, plus the rest. */
export function realish(/** @type {string} */ path) {
  const abs = resolve(path);
  let at = abs;
  while (!existsSync(at)) {
    const up = dirname(at);
    if (up === at) return abs;
    at = up;
  }
  const real = realpathSync(at);
  return at === abs ? real : join(real, relative(at, abs));
}

/** Whether PATH is DIR or under it (both real paths). */
export const isInside = (/** @type {string} */ path, /** @type {string} */ dir) =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

/** The nearest folder at or above PATH that exists. */
function nearestExisting(/** @type {string} */ path) {
  let at = resolve(path);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
}

/** The repo paths a services file names, or [] (none, unreadable). */
function servicesRepoPaths(/** @type {string | null} */ file) {
  if (!file) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(raw?.repos)
      ? raw.repos
          .map((/** @type {any} */ r) => r?.path)
          .filter((/** @type {unknown} */ p) => typeof p === "string")
      : [];
  } catch {
    return [];
  }
}

/** The journal's place: workspace-migrate.json in ~/.risa. @param {Env} [env] */
export const journalPath = (env = process.env) =>
  join(env.HOME || homedir(), ".risa", "workspace-migrate.json");

/** The journal, or null (none, or not one). @param {Env} [env] @returns {Journal | null} */
export function readJournal(env = process.env) {
  try {
    const j = JSON.parse(readFileSync(journalPath(env), "utf8"));
    return j && Array.isArray(j.repos) ? { ...j, worktrees: j.worktrees ?? {} } : null;
  } catch {
    return null;
  }
}

/** Write JOURNAL atomically. @param {Journal} journal @param {Env} [env] */
export function writeJournal(journal, env = process.env) {
  const file = journalPath(env);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(journal, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Delete the journal. @param {Env} [env] */
export const dropJournal = (env = process.env) => rmSync(journalPath(env), { force: true });

/** Whether JOURNAL records a run that did nothing: every project at its old path, the job as it found it. */
function didNothing(/** @type {Journal} */ journal, /** @type {unknown} */ autostartNow) {
  return (
    journal.repos.every((r) => existsSync(r.from) && !existsSync(r.to)) &&
    JSON.stringify(journal.autostart ?? null) === JSON.stringify(autostartNow ?? null)
  );
}

/**
 * The migrate's plan. MACHINE: the machine config (loadMachineConfig's answer; null: none).
 * AUTOSTART: the autostart job's state now (slice 4's reader; null by default), compared
 * with a journal's.
 * @param {{ machine: { repos: { path: string }[] } | null, env?: Env, autostart?: () => unknown }} opts
 * @returns {Plan}
 */
export function migratePlan({ machine, env = process.env, autostart = () => null }) {
  const root = workspaceRoot(env);
  /** @type {string[]} */
  const problems = [];
  /** @type {Step[]} */
  const steps = [];
  let journal = readJournal(env);
  if (journal && didNothing(journal, autostart())) {
    dropJournal(env);
    journal = null;
  }
  if (!machine && !journal) {
    problems.push(
      `no machine config (${machineConfigPath(env) ?? "RISA_MACHINE_CONFIG is empty"}): nothing names the projects to move`,
    );
    return { root, repos: [], problems, steps };
  }
  const realRoot = realish(root);
  /** @type {PlanRepo[]} */
  const repos = journal
    ? journal.repos.map((r) => ({
        name: r.name,
        from: r.from,
        to: r.to,
        state: isInside(realish(r.from), realRoot) ? "there" : "move",
      }))
    : (machine?.repos ?? []).map((r) => {
        const from = resolve(r.path);
        const name = projectName(from, env);
        const to = join(root, name);
        /** @type {"there" | "move"} */
        const state = isInside(realish(from), realRoot) ? "there" : "move";
        return { name, from, to, state };
      });
  /** @type {Map<string, string[]>} */
  const byName = new Map();
  for (const r of repos) byName.set(r.name, [...(byName.get(r.name) ?? []), r.from]);
  for (const [name, froms] of byName)
    if (froms.length > 1)
      problems.push(`two projects are named ${name} (${froms.join(", ")}): rename one in its config`);
  const rootDev = statSync(nearestExisting(root)).dev;
  for (const r of repos.filter((x) => x.state === "move")) {
    const fromThere = existsSync(r.from);
    if (fromThere && existsSync(r.to) && realish(r.from) !== realish(r.to))
      problems.push(`${r.to} exists while ${r.from} does too: move it aside, or remove it`);
    if (!fromThere && !existsSync(r.to))
      problems.push(`neither ${r.from} nor ${r.to} exists: put the checkout back at one of them`);
    if (fromThere && statSync(r.from).dev !== rootDev)
      problems.push(
        `${r.from} is on another filesystem than ${root} (the move is a rename, never a copy): set RISA_WORKSPACE to a folder on its filesystem`,
      );
  }
  const moving = repos.filter((r) => r.state === "move");
  const moves = moving.map((r) => ({ from: r.from, to: r.to }));
  for (const r of moving)
    steps.push({
      id: `move:${r.name}`,
      kind: "move",
      name: r.name,
      from: r.from,
      to: r.to,
      line: `move ${r.from} -> ${r.to}`,
    });
  for (const r of moving)
    steps.push({
      id: `worktrees:${r.name}`,
      kind: "worktrees",
      name: r.name,
      from: r.from,
      to: r.to,
      line: `repair ${r.name}'s worktrees and hooks path for ${r.to}`,
    });
  for (const r of moving)
    steps.push({
      id: `state:${r.name}`,
      kind: "state",
      name: r.name,
      from: r.from,
      to: r.to,
      line: `rewrite ${r.from} in ${join(r.to, ".loops")}'s session, job, request, heartbeat and port records`,
    });
  const machineFile = machineConfigPath(env);
  if (moving.length && machineFile)
    steps.push({
      id: "config:machine",
      kind: "config",
      what: "machine",
      file: machineFile,
      moves,
      line: `rewrite repos[].path in ${machineFile}`,
    });
  const servicesFile = servicesPath(env);
  const named = servicesRepoPaths(servicesFile).map((p) => resolve(p));
  if (servicesFile && moving.some((r) => named.includes(r.from) || named.includes(r.to)))
    steps.push({
      id: "config:services",
      kind: "config",
      what: "services",
      file: servicesFile,
      moves,
      line: `rewrite repos[].path in ${servicesFile}`,
    });
  return journal ? { root, repos, problems, steps, journal } : { root, repos, problems, steps };
}

/** process.env with ENV over it, less git's own location variables (a hook's). */
function gitEnv(/** @type {Env} */ env) {
  const e = { ...process.env, ...env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete e[k];
  return /** @type {NodeJS.ProcessEnv} */ (e);
}

/** git ARGS in DIR: { status, out }. */
function git(/** @type {string} */ dir, /** @type {string[]} */ args, /** @type {Env} */ env) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv(env) });
  return { status: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? r.error?.message ?? "" };
}

/** The linked worktrees git lists for the checkout at DIR (not DIR itself), or []. */
export function worktreePaths(/** @type {string} */ dir, /** @type {Env} */ env = process.env) {
  if (!existsSync(dir)) return [];
  const r = git(dir, ["worktree", "list", "--porcelain"], env);
  if (r.status !== 0) return [];
  const paths = r.out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
  return paths.slice(1);
}

/** P with FROM's place in it given at TO (P under FROM, by its own or real path), else P. */
function movedPath(/** @type {string} */ p, /** @type {string} */ from, /** @type {string} */ to) {
  for (const base of [from, realish(from)]) if (isInside(p, base)) return join(to, relative(base, p));
  return p;
}

/** The path a gitdir-style file at FILE names (`gitdir: X` or X), resolved from its folder. */
function pointer(/** @type {string} */ file) {
  try {
    const text = readFileSync(file, "utf8")
      .trim()
      .replace(/^gitdir:\s*/, "");
    return text ? resolve(dirname(file), text) : null;
  } catch {
    return null;
  }
}

/** Whether the worktree at P and the checkout at TO point at each other. */
function linked(/** @type {string} */ p, /** @type {string} */ to) {
  const admin = pointer(join(p, ".git"));
  if (!admin || !existsSync(admin)) return false;
  if (!isInside(realish(admin), realish(join(to, ".git", "worktrees")))) return false;
  const back = pointer(join(admin, "gitdir"));
  return !!back && realish(back) === realish(join(p, ".git"));
}

/** move: make the root, rename from onto to. */
function doMove(/** @type {{ from: string, to: string }} */ { from, to }) {
  const fromThere = existsSync(from);
  const toThere = existsSync(to);
  if (!fromThere && toThere) return "done";
  if (fromThere && toThere)
    throw new Error(`${to} exists while ${from} does too: move it aside, or remove it`);
  if (!fromThere) throw new Error(`neither ${from} nor ${to} exists`);
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  return "did";
}

/** worktrees: repair the recorded worktrees both ways, and a hooks path under from. */
function doWorktrees(
  /** @type {{ name: string, from: string, to: string }} */ { name, from, to },
  /** @type {Journal} */ journal,
  /** @type {Env} */ env,
) {
  if (!existsSync(to)) throw new Error(`${to} is not there: its move has not run`);
  const paths = (journal.worktrees[name] ?? [])
    .map((p) => movedPath(p, from, to))
    .filter((p) => existsSync(p));
  const hooks = git(to, ["config", "--local", "--get", "core.hooksPath"], env).out.trim();
  const hooksTo =
    hooks && isAbsolute(hooks) && movedPath(hooks, from, to) !== hooks ? movedPath(hooks, from, to) : null;
  const broken = paths.filter((p) => !linked(p, to));
  if (!broken.length && !hooksTo) return "done";
  if (broken.length) {
    const r = git(to, ["worktree", "repair", ...broken], env);
    if (r.status !== 0) throw new Error(`git worktree repair in ${to}: ${r.err.trim()}`);
  }
  if (hooksTo) {
    const r = git(to, ["config", "--local", "core.hooksPath", hooksTo], env);
    if (r.status !== 0) throw new Error(`git config core.hooksPath in ${to}: ${r.err.trim()}`);
  }
  return "did";
}

/** The state folders' JSON files under the checkout at DIR: two folders deep, no link followed. */
function stateFiles(/** @type {string} */ dir) {
  const loops = join(dir, ".loops");
  /** @type {string[]} */
  const files = [];
  const scan = (/** @type {string} */ at, /** @type {number} */ depth) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(at, e.name);
      if (e.isFile() && e.name.endsWith(".json")) files.push(p);
      else if (e.isDirectory() && depth > 1) scan(p, depth - 1);
    }
  };
  for (const d of [".sessions", ".jobs", ".requests", ".heartbeat"]) scan(join(loops, d), 2);
  const ports = join(loops, ".services", "ports.json");
  if (existsSync(ports)) files.push(ports);
  return files;
}

/** A RegExp matching FROM where no letter, digit, `.`, `_` or `-` follows. */
const pathPattern = (/** @type {string} */ from) =>
  new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`, "g");

/** VALUE with each [pattern, to] applied to every string and key. */
function rewrite(/** @type {unknown} */ value, /** @type {[RegExp, string][]} */ subs) {
  const str = (/** @type {string} */ s) => subs.reduce((acc, [re, to]) => acc.replace(re, () => to), s);
  /** @returns {unknown} */
  const walk = (/** @type {unknown} */ v) => {
    if (typeof v === "string") return str(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), walk(x)]));
    return v;
  };
  return walk(value);
}

/** state: from becomes to in the checkout's own state records. */
function doState(/** @type {{ from: string, to: string }} */ { from, to }) {
  if (!existsSync(to)) throw new Error(`${to} is not there: its move has not run`);
  /** @type {[RegExp, string][]} */
  const subs = [[pathPattern(from), to]];
  const realFrom = realish(from);
  if (realFrom !== from) subs.push([pathPattern(realFrom), realish(to)]);
  let changed = 0;
  for (const file of stateFiles(to)) {
    let text;
    let value;
    try {
      text = readFileSync(file, "utf8");
      value = JSON.parse(text);
    } catch {
      continue;
    }
    const next = rewrite(value, subs);
    if (JSON.stringify(next) === JSON.stringify(value)) continue;
    const indent = /^[[{]\r?\n([ \t]+)/.exec(text)?.[1];
    const out = JSON.stringify(next, null, indent) + (text.endsWith("\n") ? "\n" : "");
    const mode = statSync(file).mode & 0o7777;
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, out, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
    changed++;
  }
  return changed ? "did" : "done";
}

/** config: each repos[].path equal to a from becomes its to. */
function doConfig(/** @type {{ file: string, moves: { from: string, to: string }[] }} */ { file, moves }) {
  /** @param {unknown} p */
  const target = (p) => (typeof p === "string" ? moves.find((m) => resolve(p) === m.from)?.to : undefined);
  const repoList = (/** @type {any} */ v) => (Array.isArray(v?.repos) ? v.repos : []);
  if (!existsSync(file)) return "done";
  if (!repoList(JSON.parse(readFileSync(file, "utf8"))).some((/** @type {any} */ r) => target(r?.path)))
    return "done";
  editJsonFile(file, (v) => {
    for (const r of repoList(v)) {
      const to = target(r?.path);
      if (to) r.path = to;
    }
  });
  return "did";
}

/**
 * Run PLAN's steps in order. Writes the journal first (PLAN's, or a new one recording
 * each moving project, AUTOSTART's answer and each project's worktrees).
 * @param {Plan} plan
 * @param {{ env?: Env, stopAfter?: string, log?: (line: string) => void, autostart?: () => unknown }} [opts]
 * @returns {{ id: string, result: "done" | "did" }[]}
 */
export function runSteps(
  plan,
  { env = process.env, stopAfter, log = () => {}, autostart = () => null } = {},
) {
  const moving = plan.repos.filter((r) => r.state === "move");
  /** @type {Journal} */
  const journal = plan.journal ?? {
    version: 1,
    root: plan.root,
    repos: moving.map(({ name, from, to }) => ({ name, from, to })),
    autostart: autostart() ?? null,
    worktrees: Object.fromEntries(moving.map((r) => [r.name, worktreePaths(r.from, env)])),
  };
  writeJournal(journal, env);
  /** @type {{ id: string, result: "done" | "did" }[]} */
  const results = [];
  for (const step of plan.steps) {
    /** @type {"done" | "did"} */
    let result;
    try {
      if (step.kind === "move") result = doMove(step);
      else if (step.kind === "worktrees") result = doWorktrees(step, journal, env);
      else if (step.kind === "state") result = doState(step);
      else if (step.kind === "config") result = doConfig(step);
      else throw new Error(`unknown step kind`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      log(`${step.id}: failed: ${message}`);
      throw Object.assign(new Error(`${step.id}: ${message}`), { step: step.id });
    }
    log(`${step.id}: ${result}`);
    results.push({ id: step.id, result });
    if (step.id === stopAfter) break;
  }
  return results;
}

/**
 * Edit the JSON file at PATH in place, atomically: the temp file is renamed onto the
 * real path (a link stays a link), with the file's mode. Returns the written value.
 * @param {string} path
 * @param {(value: any) => any} edit changes VALUE, or returns the value to write
 */
export function editJsonFile(path, edit) {
  const real = realpathSync(path);
  const mode = statSync(real).mode & 0o7777;
  const value = JSON.parse(readFileSync(real, "utf8"));
  const returned = edit(value);
  const next = returned === undefined ? value : returned;
  const tmp = `${real}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, real);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return next;
}
