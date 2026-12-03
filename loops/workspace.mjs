#!/usr/bin/env node
// risa workspace: the fleet folder (workspace-steps.mjs's workspaceRoot), where every
// project's checkout lives under its configured name.
//
//   risa workspace migrate --dry-run   the plan: the fleet folder, each project's
//       `from -> to` or `already there`, each step, what would refuse a real run now
//       (the plan's problems and blockers, each ending with the command that clears it)
//       and the other files that name an old path; changes nothing, exit 0
//   risa workspace migrate             not in this release: refused, exit 2
//
// Run it from the home folder: there no project's pin applies, so the release the `risa`
// link points at runs; inside a project pinned to an older release the word is unknown.
//
// - blockers({ plan, env, … }): what would refuse the real run besides the plan's problems,
//   one line each: every live Claude process on the machine (the process table's
//   commands running claude's name, wherever they run), a watchdog run, and for each
//   project to move, at whichever of its paths exists, a `.loops/` folder with no
//   stay-down mark, a running dispatcher and a loaded service; a busy machine (a check or
//   a landing); Risa running from a checkout to move (this command's own folder, or the
//   autostart job's). Every reader is injectable.
// - otherMentions(plan, env): files no step rewrites that name an old path: the JSON
//   files directly under ~/.risa but the machine config and the services file, the user's
//   own Claude doc, each Claude home's settings file, each checkout's local Claude
//   settings.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { folderPath } from "./account-links.mjs";
import { jobToolOf, where } from "./autostart.mjs";
import { lockHolder } from "./dispatch.mjs";
import { claudeName as hostClaudeName, serviceHost } from "./host.mjs";
import { isMain } from "./is-main.mjs";
import { machineBusy } from "./machine-busy.mjs";
import { loadMachineConfig, machineConfigPath, MachineConfigError } from "./machine.mjs";
import { servicesHere } from "./service-cli.mjs";
import { servicesPath } from "./service-config.mjs";
import { stateOf } from "./service-state.mjs";
import { cwdOf as sessionCwdOf, processTable, runs } from "./sessions.mjs";
import { isInside, migratePlan, realish } from "./workspace-steps.mjs";

/** This release's root: the folder the running command comes from. */
const TOOL_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const USAGE = `usage: risa workspace migrate --dry-run
  migrate --dry-run   show every move and rewrite, and what would refuse a real run now; changes nothing
  Run it from the home folder, where no project's pin applies.`;

/** The refusal of a real run until the move lands. */
export const NOT_YET = "risa workspace migrate: not in this release: use --dry-run";

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {import("./workspace-steps.mjs").Plan} Plan */

/** A ps command line running the watchdog: its module, or prd.sh's `watchdog` word. */
const runsWatchdog = (/** @type {string} */ args) =>
  runs(args, "watchdog.mjs") || /(^|[\s/])prd\.sh"?\s+watchdog(\s|$)/.test(args);

/** The real path of P, or P. */
const real = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** The autostart job's tool folder (the prd.sh it runs, its loops/ folder's parent), or null. */
function autostartTool(/** @type {Env} */ env) {
  try {
    const w = where(/** @type {NodeJS.ProcessEnv} */ (env));
    const prd = jobToolOf(w.kind, readFileSync(w.file, "utf8"));
    return prd ? dirname(dirname(prd)) : null;
  } catch {
    return null;
  }
}

/** The loaded services of the project at DIR: { name, pid } for each with a pid. */
function loadedServices(/** @type {string} */ dir, /** @type {Env} */ env) {
  try {
    const own = /** @type {NodeJS.ProcessEnv} */ ({ ...env });
    delete own.RISA_CONFIG;
    const { services } = servicesHere({ env: own, cwd: dir });
    if (!services.length) return [];
    const host = serviceHost(own);
    return services
      .map((svc) => ({
        name: svc.name,
        pid: stateOf(svc, { host: /** @type {any} */ (host), env: own }).pid,
      }))
      .filter((s) => s.pid);
  } catch {
    return [];
  }
}

/**
 * What would refuse the real run now, besides the plan's problems: one line each, ending
 * with the command that clears it.
 * @param {{ plan: Plan, env?: Env,
 *   table?: () => Map<number, { ppid: number, args: string }>,
 *   cwdOf?: (pid: number) => string | null,
 *   claude?: string,
 *   busy?: (env: Env) => string | null,
 *   dispatcher?: (lock: string) => number | null,
 *   services?: (dir: string, env: Env) => { name: string, pid: number | null }[],
 *   toolRoot?: string,
 *   jobTool?: (env: Env) => string | null }} opts
 * @returns {string[]}
 */
export function blockers({
  plan,
  env = process.env,
  table = processTable,
  cwdOf = sessionCwdOf,
  claude = hostClaudeName(/** @type {NodeJS.ProcessEnv} */ (env)),
  busy = (e) => machineBusy({ env: e }),
  dispatcher = lockHolder,
  services = loadedServices,
  toolRoot = TOOL_ROOT,
  jobTool = autostartTool,
}) {
  /** @type {string[]} */
  const out = [];
  let procs;
  try {
    procs = table();
  } catch {
    procs = new Map();
  }
  for (const [pid, p] of procs) {
    if (pid === process.pid) continue;
    if (runs(p.args, claude)) {
      /** @type {string | null} */
      let at;
      try {
        at = cwdOf(pid);
      } catch {
        at = null;
      }
      out.push(
        `a Claude process runs (pid ${pid}, in ${at ?? "a folder that can't be read"}): end its session, or kill ${pid}`,
      );
    } else if (runsWatchdog(p.args))
      out.push(`a watchdog run is in progress (pid ${pid}): let it finish, or kill ${pid}`);
  }
  for (const r of plan.repos.filter((x) => x.state === "move")) {
    const dir = existsSync(r.from) ? r.from : existsSync(r.to) ? r.to : null;
    if (!dir) continue;
    const loops = join(dir, ".loops");
    if (existsSync(loops) && !existsSync(join(loops, ".stay-down.json")))
      out.push(`${r.name} has no stay-down mark (${dir}): cd ${dir} && risa down --stay`);
    const pid = dispatcher(join(loops, ".dispatch.lock"));
    if (pid) out.push(`${r.name}'s dispatcher runs (pid ${pid}): cd ${dir} && risa dispatch --stop`);
    for (const s of services(dir, env))
      out.push(
        `${r.name}'s service ${s.name} is loaded (pid ${s.pid}): cd ${dir} && risa service stop ${s.name}`,
      );
  }
  /** @type {string | null} */
  let why;
  try {
    why = busy(env);
  } catch {
    why = null;
  }
  if (why)
    out.push(`${why.length > 160 ? `${why.slice(0, 157)}...` : why}: let it finish, then run this again`);
  const moving = plan.repos.filter((x) => x.state === "move");
  const insideMove = (/** @type {string} */ dir) => {
    const at = realish(dir);
    return moving.find((r) => isInside(at, realish(r.from)));
  };
  const own = insideMove(real(toolRoot));
  if (own)
    out.push(
      `risa runs from ${real(toolRoot)}, inside ${own.from}: risa install <version> (so the risa link points at a release)`,
    );
  const job = jobTool(env);
  const jobIn = job ? insideMove(real(job)) : null;
  if (job && jobIn)
    out.push(
      `the watchdog's autostart job runs from ${job}, inside ${jobIn.from}: risa install <version> (it reinstalls the job from the release)`,
    );
  return out;
}

/** The Claude homes: ~/.claude, the machine's accounts' folders, the repos' claudeConfigDirs. */
function claudeHomes(/** @type {Env} */ env) {
  const home = env.HOME || homedir();
  const dirs = [join(home, ".claude")];
  if (env.CLAUDE_CONFIG_DIR) dirs.push(resolve(env.CLAUDE_CONFIG_DIR));
  try {
    const m = loadMachineConfig({ env });
    for (const a of m?.accounts ?? []) dirs.push(folderPath(a.dir, /** @type {NodeJS.ProcessEnv} */ (env)));
    for (const r of m?.repos ?? []) {
      const c = r.claudeConfigDir;
      for (const d of typeof c === "string" ? [c] : c ? Object.values(c) : [])
        dirs.push(folderPath(d, /** @type {NodeJS.ProcessEnv} */ (env)));
    }
  } catch {
    // No machine config to read: the default home alone.
  }
  return [...new Set(dirs)];
}

const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The files no step rewrites that name an old path (a moved project's `from`, matched
 * whole: `/x/acme` doesn't match `/x/acme-console`).
 * @param {Plan} plan @param {Env} [env]
 * @returns {string[]}
 */
export function otherMentions(plan, env = process.env) {
  const moving = plan.repos.filter((r) => r.state === "move");
  if (!moving.length) return [];
  const pattern = new RegExp(moving.map((r) => `${escape(r.from)}(?![A-Za-z0-9._-])`).join("|"));
  const home = env.HOME || homedir();
  const risaDir = join(home, ".risa");
  const skip = new Set(
    [machineConfigPath(env), servicesPath(env)].filter(Boolean).map((p) => real(String(p))),
  );
  /** @type {string[]} */
  const files = [];
  try {
    for (const n of readdirSync(risaDir).sort())
      if (n.endsWith(".json") && !skip.has(real(join(risaDir, n)))) files.push(join(risaDir, n));
  } catch {
    // No ~/.risa.
  }
  files.push(join(home, ".claude", "CLAUDE.md"));
  for (const d of claudeHomes(env)) files.push(join(d, "settings.json"));
  for (const r of moving)
    for (const dir of [r.from, r.to]) files.push(join(dir, ".claude", "settings.local.json"));
  return [...new Set(files)].filter((f) => {
    try {
      return pattern.test(readFileSync(f, "utf8"));
    } catch {
      return false;
    }
  });
}

/**
 * The dry run's lines.
 * @param {{ plan: Plan, blocked: string[], mentions: string[] }} o
 */
export function dryRunLines({ plan, blocked, mentions }) {
  const lines = [`fleet folder: ${plan.root}`];
  for (const r of plan.repos)
    lines.push(
      r.state === "there" ? `  ${r.name}: already there (${r.from})` : `  ${r.name}: ${r.from} -> ${r.to}`,
    );
  const moving = plan.repos.some((r) => r.state === "move");
  if (!moving && !plan.problems.length) {
    lines.push("Nothing to move: every project is in the fleet folder.");
    return lines;
  }
  if (plan.steps.length) lines.push("steps:", ...plan.steps.map((s) => `  ${s.line}`));
  const refusals = [...plan.problems, ...blocked];
  if (refusals.length) lines.push("would refuse now:", ...refusals.map((l) => `  ${l}`));
  if (mentions.length)
    lines.push("also names an old path (yours to edit):", ...mentions.map((f) => `  ${f}`));
  return lines;
}

/**
 * The command. Returns its exit code.
 * @param {string[]} argv the words after `workspace`
 * @param {{ env?: Env, out?: (s: string) => void, err?: (s: string) => void }} [io]
 */
export function main(
  argv,
  { env = process.env, out = (s) => console.log(s), err = (s) => console.error(s) } = {},
) {
  const [verb, ...rest] = argv;
  if (verb === "help" || verb === "--help" || verb === "-h") {
    out(USAGE);
    return 0;
  }
  if (verb !== "migrate" || rest.some((a) => a !== "--dry-run")) {
    err(USAGE);
    return 2;
  }
  if (!rest.includes("--dry-run")) {
    err(NOT_YET);
    return 2;
  }
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    err(`risa workspace: the machine config doesn't load: ${e.message}`);
    return 2;
  }
  const plan = migratePlan({ machine, env });
  const moving = plan.repos.some((r) => r.state === "move");
  const blocked = moving ? blockers({ plan, env }) : [];
  const mentions = otherMentions(plan, env);
  for (const l of dryRunLines({ plan, blocked, mentions })) out(l);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
