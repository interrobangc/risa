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
// - editJsonFile(path, edit): the one way the machine config and the services file are
//   written: parse, EDIT (it changes the object, or returns a new one), write a temp file
//   beside the real path and rename it on, keeping every key EDIT leaves and the file's
//   mode. EDIT throwing leaves the file whole.
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { configIn, loadConfig } from "./config.mjs";
import { machineConfigPath } from "./machine.mjs";
import { servicesPath } from "./service-config.mjs";

/** The fleet folder's place under the home folder when RISA_WORKSPACE is unset. */
export const DEFAULT_ROOT = join("git", "risa-fleet");

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ name: string, from: string, to: string, state: "there" | "move" }} PlanRepo */
/**
 * @typedef {{ id: string, kind: "move", name: string, from: string, to: string, line: string }
 *   | { id: string, kind: "config", file: string, what: "machine" | "services", line: string }} Step
 */
/** @typedef {{ root: string, repos: PlanRepo[], problems: string[], steps: Step[] }} Plan */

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

/**
 * The migrate's plan. MACHINE: the machine config (loadMachineConfig's answer; null: none).
 * @param {{ machine: { repos: { path: string }[] } | null, env?: Env }} opts
 * @returns {Plan}
 */
export function migratePlan({ machine, env = process.env }) {
  const root = workspaceRoot(env);
  /** @type {string[]} */
  const problems = [];
  /** @type {Step[]} */
  const steps = [];
  if (!machine) {
    problems.push(
      `no machine config (${machineConfigPath(env) ?? "RISA_MACHINE_CONFIG is empty"}): nothing names the projects to move`,
    );
    return { root, repos: [], problems, steps };
  }
  const realRoot = realish(root);
  /** @type {PlanRepo[]} */
  const repos = machine.repos.map((r) => {
    const from = resolve(r.path);
    const name = projectName(from, env);
    const to = join(root, name);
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
    if (fromThere && statSync(r.from).dev !== rootDev)
      problems.push(
        `${r.from} is on another filesystem than ${root} (the move is a rename, never a copy): set RISA_WORKSPACE to a folder on its filesystem`,
      );
  }
  const moving = repos.filter((r) => r.state === "move");
  for (const r of moving)
    steps.push({
      id: `move:${r.name}`,
      kind: "move",
      name: r.name,
      from: r.from,
      to: r.to,
      line: `move ${r.from} -> ${r.to}`,
    });
  const machineFile = machineConfigPath(env);
  if (moving.length && machineFile)
    steps.push({
      id: "config:machine",
      kind: "config",
      what: "machine",
      file: machineFile,
      line: `rewrite repos[].path in ${machineFile}`,
    });
  const servicesFile = servicesPath(env);
  const named = servicesRepoPaths(servicesFile).map((p) => resolve(p));
  if (servicesFile && moving.some((r) => named.includes(r.from)))
    steps.push({
      id: "config:services",
      kind: "config",
      what: "services",
      file: servicesFile,
      line: `rewrite repos[].path in ${servicesFile}`,
    });
  return { root, repos, problems, steps };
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
