#!/usr/bin/env node
// risa workspace: the fleet folder (landing/workspace-steps.ts's workspaceRoot), where every
// project's checkout lives under its configured name.
//
//   risa workspace migrate --dry-run   the plan: the fleet folder, each project's
//       `from -> to` or `already there`, each step, what would refuse a real run now
//       (the plan's problems and blockers, each ending with the command that clears it)
//       and the other files that name an old path; changes nothing, exit 0
//   risa workspace migrate             the move: with any problem or blocker (with a
//       journal, the plan is the journal's and each project is checked at whichever of its
//       paths exists) each is printed and nothing changes, exit 1; else every step runs (a
//       failure names the step and its error, the journal stays, exit 1), then what is left
//       for the user: per moved project `risa recover` and `risa service restart <name>`
//       per service, the Claude folders left behind or not moved, the files still naming an
//       old path, the fleet folder's one trust prompt; the journal goes, exit 0. Nothing to
//       move: the fleet folder's CLAUDE.md alone is written, exit 0.
//       RISA_WORKSPACE_STOP_AFTER=<step id> (tests): exit 3 after that step, journal kept.
//   risa workspace add <git url> [--name <name>] [--yes]
//       clone a project into a holding folder of its own (~/.risa/incoming/, on the fleet folder's
//       filesystem), show its Claude hooks, and on a yes (typed at a terminal, or
//       --yes, never --yes inside a Claude session) rename it into the fleet folder,
//       register it in the machine config ({ path, work: true }) and rewrite the fleet
//       folder's CLAUDE.md; a refusal or a no removes the holding folder, exit 1
//
// - fleetDoc(projects) / writeFleetDoc(root, { machine, env }): the fleet folder's
//   CLAUDE.md, listing the machine config's repos inside the root. A CLAUDE.md whose
//   first line isn't FLEET_DOC_MARKER is the user's: never overwritten (`kept`).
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
//   files directly under ~/.risa but the machine config, the services file and the
//   journal, the user's own Claude doc, each Claude home's settings file, each
//   checkout's local Claude settings.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { jobToolOf, where } from "../dispatch/autostart.ts";
import { lockHolder } from "../dispatch.mjs";
import { claudeName as hostClaudeName, serviceHost } from "../config/host.mjs";
import { isMain } from "../shared/is-main.mjs";
import { machineBusy } from "./machine-busy.mjs";
import { loadMachineConfig, machineConfigPath, MachineConfigError } from "../config/machine.mjs";
import { servicesHere } from "../config/service-cli.ts";
import { servicesPath } from "../config/service-config.ts";
import { stateOf } from "../config/service-state.ts";
import { cwdOf as sessionCwdOf, processTable, runs } from "../sessions/sessions.mjs";
import type { Plan, StepResult } from "./workspace-steps.ts";
import {
  autostartState,
  claudeHomes,
  dropJournal,
  isInside,
  journalPath,
  migratePlan,
  readJournal,
  realish,
  runSteps,
} from "./workspace-steps.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { configIn } from "../config/config.mjs";
import { editJsonFile, projectName, workspaceRoot } from "./workspace-steps.ts";

/** This release's root: the folder the running command comes from. */
const TOOL_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

export const USAGE = `usage: risa workspace migrate [--dry-run]
       risa workspace add <git url> [--name <name>] [--yes]
  migrate --dry-run   show every move and rewrite, and what would refuse a real run now; changes nothing
  migrate             move every project into the fleet folder (refused while anything runs)
  add                 clone a project, show its Claude hooks, and on your yes put it in the fleet folder and register it
  Run it from the home folder, where no project's pin applies.`;

type Env = Record<string, string | undefined>;

/**
 * A ps command line running the watchdog: its module, or prd.sh's `watchdog` word. The module is
 * known by either file: the flat one of a release before the move, the folder's after it.
 */
const runsWatchdog = (args: string) =>
  runs(args, "watchdog.mjs") || runs(args, "watchdog.ts") || /(^|[\s/])prd\.sh"?\s+watchdog(\s|$)/.test(args);

/** The real path of P, or P. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that doesn't resolve stands as given
    return p;
  }
};

/** The autostart job's tool folder (the prd.sh it runs, its loops/ folder's parent), or null. */
function autostartTool(env: Env): string | null {
  try {
    const w = where(env as NodeJS.ProcessEnv);
    const prd = jobToolOf(w.kind, readFileSync(w.file, "utf8"));
    return prd ? dirname(dirname(prd)) : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace: can't read the autostart job: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** The loaded services of the project at DIR: { name, pid } for each with a pid. */
function loadedServices(dir: string, env: Env): { name: string; pid: number | null }[] {
  try {
    const own = { ...env } as NodeJS.ProcessEnv;
    delete own.RISA_CONFIG;
    const { services } = servicesHere({ env: own, cwd: dir });
    if (!services.length) return [];
    const host = serviceHost(own);
    return services
      .map((svc) => ({
        name: svc.name,
        pid: stateOf(svc, { host: host as any, env: own }).pid,
      }))
      .filter((s) => s.pid);
  } catch (e) {
    console.error(`workspace: can't list the services of ${dir}: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/**
 * What would refuse the real run now, besides the plan's problems: one line each, ending
 * with the command that clears it.

 */
export function blockers({
  plan,
  env = process.env,
  table = processTable,
  cwdOf = sessionCwdOf,
  claude = hostClaudeName(env as NodeJS.ProcessEnv),
  busy = (e) => machineBusy({ env: e }),
  dispatcher = lockHolder,
  services = loadedServices,
  toolRoot = TOOL_ROOT,
  jobTool = autostartTool,
}: {
  plan: Plan;
  env?: Env;
  table?: () => Map<number, { ppid: number; args: string }>;
  cwdOf?: (pid: number) => string | null;
  claude?: string;
  busy?: (env: Env) => string | null;
  dispatcher?: (lock: string) => number | null;
  services?: (dir: string, env: Env) => { name: string; pid: number | null }[];
  toolRoot?: string;
  jobTool?: (env: Env) => string | null;
}): string[] {
  const out: string[] = [];
  let procs;
  try {
    procs = table();
  } catch (e) {
    console.error(`workspace: can't read the process table: ${e instanceof Error ? e.message : e}`);
    procs = new Map();
  }
  for (const [pid, p] of procs) {
    if (pid === process.pid) continue;
    if (runs(p.args, claude)) {
      let at: string | null;
      try {
        at = cwdOf(pid);
      } catch {
        // fallback: the process is gone or its folder is hidden: reported as unreadable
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
  let why: string | null;
  try {
    why = busy(env);
  } catch (e) {
    console.error(`workspace: can't tell whether the machine is busy: ${e instanceof Error ? e.message : e}`);
    why = null;
  }
  if (why)
    out.push(`${why.length > 160 ? `${why.slice(0, 157)}...` : why}: let it finish, then run this again`);
  const moving = plan.repos.filter((x) => x.state === "move");
  const insideMove = (dir: string) => {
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

/** The Claude homes (landing/workspace-steps.ts's claudeHomes), with the machine config when it loads. */
function claudeHomesOf(env: Env) {
  let machine: any = null;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    // fallback: no machine config to read: the homes the environment names
  }
  return claudeHomes({ machine, env });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The files no step rewrites that name an old path (a moved project's `from`, matched
 * whole: `/x/acme` doesn't match `/x/acme-console`).
 */
export function otherMentions(plan: Plan, env: Env = process.env): string[] {
  const moving = plan.repos.filter((r) => r.state === "move");
  if (!moving.length) return [];
  const pattern = new RegExp(moving.map((r) => `${escape(r.from)}(?![A-Za-z0-9._-])`).join("|"));
  const home = env.HOME || homedir();
  const risaDir = join(home, ".risa");
  const skip = new Set(
    [machineConfigPath(env), servicesPath(env), journalPath(env)].filter(Boolean).map((p) => real(String(p))),
  );
  const files: string[] = [];
  try {
    for (const n of readdirSync(risaDir).sort())
      if (n.endsWith(".json") && !skip.has(real(join(risaDir, n)))) files.push(join(risaDir, n));
  } catch {
    // fallback: no ~/.risa: no files of it to search
  }
  files.push(join(home, ".claude", "CLAUDE.md"));
  for (const d of claudeHomesOf(env)) files.push(join(d, "settings.json"));
  for (const r of moving)
    for (const dir of [r.from, r.to]) files.push(join(dir, ".claude", "settings.local.json"));
  return [...new Set(files)].filter((f) => {
    try {
      return pattern.test(readFileSync(f, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`workspace: can't read ${f}: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  });
}

/**
 * The dry run's lines.
 */
export function dryRunLines({
  plan,
  blocked,
  mentions,
}: {
  plan: Plan;
  blocked: string[];
  mentions: string[];
}) {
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

/** The fleet folder's CLAUDE.md's first line: Risa wrote it, so Risa may rewrite it. */
export const FLEET_DOC_MARKER = "<!-- Written by Risa (risa workspace): edits here are lost. -->";

/**
 * The fleet folder's CLAUDE.md: 9 lines, plus one per project.
 */
export function fleetDoc(projects: { name: string; folder: string }[]) {
  return [
    FLEET_DOC_MARKER,
    "# The fleet folder",
    "",
    "Risa writes this file when a project moves here or is added (`risa workspace`); edits are lost.",
    "",
    projects.length ? "Projects here:" : "No projects here yet.",
    ...projects.map((p) => `- ${p.name}: \`${p.folder}/\``),
    "",
    "Inside a project, its own docs (its CLAUDE.md, AGENTS.md) govern.",
    "",
  ].join("\n");
}

/**
 * Write the fleet folder's CLAUDE.md for the machine config's repos inside ROOT, unless a
 * CLAUDE.md there is the user's (its first line isn't the marker): then `kept`.
 */
export function writeFleetDoc(
  root: string,
  { machine, env = process.env }: { machine: { repos: { path: string }[] } | null; env?: Env },
): "written" | "kept" {
  const file = join(root, "CLAUDE.md");
  try {
    if (readFileSync(file, "utf8").split("\n", 1)[0] !== FLEET_DOC_MARKER) return "kept";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const realRoot = realish(root);
  const projects = (machine?.repos ?? [])
    .map((r) => resolve(r.path))
    .filter((p) => {
      const at = realish(p);
      return at !== realRoot && isInside(at, realRoot);
    })
    .map((p) => ({ name: projectName(p, env), folder: relative(realRoot, realish(p)) }))
    .sort((a, b) => a.folder.localeCompare(b.folder));
  mkdirSync(root, { recursive: true });
  writeFileSync(file, fleetDoc(projects));
  return "written";
}

type Ask = ((prompt: string) => string) | null;

/** The terminal's question: the prompt on stdout, one line read from stdin; null with no terminal. */
function terminalAsk() {
  if (!process.stdin.isTTY) return null;
  return (prompt: string) => {
    process.stdout.write(prompt);
    const byte = Buffer.alloc(1);
    const line: number[] = [];
    for (;;) {
      let n;
      try {
        n = readSync(0, byte, 0, 1, null);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EAGAIN") continue;
        throw e;
      }
      if (n === 0 || byte[0] === 10) break;
      line.push(byte[0] as number);
    }
    return Buffer.from(line).toString("utf8");
  };
}

/** A git URL's last part, without `.git` (`git@host:o/acme.git` -> acme), or "". */
export function urlName(url: string) {
  const last =
    url
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .pop() ?? "";
  return last.replace(/\.git$/, "");
}

/** A name that is one plain folder name. */
const plainName = (n: string) => !!n && n !== "." && n !== ".." && !/[/\\\0]/.test(n);

/** The hooks a clone's Claude settings declare: one block per file that has them. */
function hookLines(dir: string) {
  const lines: string[] = [];
  for (const n of ["settings.json", "settings.local.json"]) {
    const file = join(dir, ".claude", n);
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`workspace: can't read ${file}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    let hooks;
    try {
      hooks = JSON.parse(text)?.hooks;
    } catch {
      lines.push(`.claude/${n} is not JSON; its text:`, ...text.split("\n").map((l: string) => `  ${l}`));
      continue;
    }
    if (hooks === undefined) continue;
    lines.push(
      `.claude/${n} hooks:`,
      ...JSON.stringify(hooks, null, 2)
        .split("\n")
        .map((l) => `  ${l}`),
    );
  }
  return lines;
}

/**
 * `risa workspace add`. Returns its exit code.
 */
function addMain(
  args: string[],
  { env, out, err, ask }: { env: Env; out: (s: string) => void; err: (s: string) => void; ask: Ask },
) {
  let url: string | undefined;
  let name: string | undefined;
  let yes = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--yes") yes = true;
    else if (a === "--name" && args[i + 1] !== undefined) name = args[++i];
    else if (!a?.startsWith("-") && url === undefined) url = a;
    else {
      err(USAGE);
      return 2;
    }
  }
  if (!url) {
    err(USAGE);
    return 2;
  }
  const fail = (why: string) => (err(`risa workspace add: ${why}`), 1);
  if (name !== undefined && !plainName(name)) return fail(`--name ${name} is not a folder name`);
  const held = urlName(url);
  if (!plainName(held)) return fail(`${url} has no last part to name a folder by: pass --name`);
  const machineFile = machineConfigPath(env);
  if (!machineFile) return fail("RISA_MACHINE_CONFIG is empty: there is no machine config to register in");
  try {
    loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    return fail(`the machine config doesn't load: ${e.message}`);
  }
  const root = workspaceRoot(env);
  const incoming = join(env.HOME || homedir(), ".risa", "incoming");
  mkdirSync(incoming, { recursive: true });
  let up = root;
  while (!existsSync(up) && dirname(up) !== up) up = dirname(up);
  if (statSync(incoming).dev !== statSync(up).dev)
    return fail(
      `${incoming} is on another filesystem than ${root} (the project goes in by a rename): set RISA_WORKSPACE to a folder on its filesystem`,
    );
  // This run's own holding folder: two adds whose URLs end alike never share one (RISA-2006).
  const own = mkdtempSync(join(incoming, `${held}-`));
  const hold = join(own, held);
  const drop = () => rmSync(own, { recursive: true, force: true });
  const clone = spawnSync("git", ["clone", url, hold], {
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (clone.stdout?.trim()) out(clone.stdout.trimEnd());
  if (clone.status !== 0) {
    drop();
    return fail(`git clone ${url} failed: ${(clone.stderr || String(clone.error ?? "")).trim()}`);
  }
  if (clone.stderr?.trim()) out(clone.stderr.trimEnd());
  const project = name ?? projectName(hold, env);
  if (!plainName(project)) {
    drop();
    return fail(`the project's configured name ${project} is not a folder name: pass --name`);
  }
  const dest = join(root, project);
  if (existsSync(dest)) {
    drop();
    return fail(`${dest} exists: the clone is removed; pass --name for another folder`);
  }
  const hooks = hookLines(hold);
  out(`${project}: its Claude hooks run in every session in it once it is in ${root}.`);
  for (const l of hooks.length ? hooks : ["no Claude hooks"]) out(l);
  if (yes && env.CLAUDECODE) {
    drop();
    return fail(
      "--yes inside a Claude session: the yes to a project's hooks is the user's; run it in a terminal",
    );
  }
  if (!yes) {
    if (!ask) {
      drop();
      return fail("no terminal to ask: run it in a terminal, or pass --yes");
    }
    if (!/^\s*y(es)?\s*$/i.test(ask(`Put ${project} in ${dest} and register it? [y/N] `))) {
      drop();
      err(`risa workspace add: not added; the clone is removed`);
      return 1;
    }
  }
  mkdirSync(root, { recursive: true });
  renameSync(hold, dest);
  drop();
  if (!existsSync(machineFile)) {
    mkdirSync(dirname(machineFile), { recursive: true });
    writeFileSync(machineFile, `${JSON.stringify({ repos: [] }, null, 2)}\n`);
  }
  editJsonFile(machineFile, (m) => {
    if (!Array.isArray(m.repos)) m.repos = [];
    if (!m.repos.some((r: any) => typeof r?.path === "string" && resolve(r.path) === dest))
      m.repos.push({ path: dest, work: true });
  });
  out(`${project}: in ${dest}, registered in ${machineFile}`);
  if (writeFleetDoc(root, { machine: loadMachineConfig({ env }), env }) === "kept")
    out(`${join(root, "CLAUDE.md")} is not Risa's (no marker line): left as it is`);
  out("next:");
  let config;
  try {
    config = configIn(dest);
  } catch (e) {
    console.error(`workspace: can't tell the config of ${dest}: ${e instanceof Error ? e.message : e}`);
    config = "both forms";
  }
  if (!config) out(`  cd ${dest} && risa init   (it has no Risa config)`);
  out(`  open Claude once in ${root} to trust the fleet folder`);
  return 0;
}

/**
 * The command. Returns its exit code.
 * ARGV: the words after `workspace`.
 *   ASK: `add`'s question at the terminal (null: no terminal); READERS: blockers' readers
 */
export function main(
  argv: string[],
  {
    env = process.env,
    out = (s) => console.log(s),
    err = (s) => console.error(s),
    ask = terminalAsk(),
    readers = {},
  }: {
    env?: Env;
    out?: (s: string) => void;
    err?: (s: string) => void;
    ask?: Ask;
    readers?: Partial<Parameters<typeof blockers>[0]>;
  } = {},
) {
  const [verb, ...rest] = argv;
  if (verb === "help" || verb === "--help" || verb === "-h") {
    out(USAGE);
    return 0;
  }
  if (verb === "add") return addMain(rest, { env, out, err, ask });
  if (verb !== "migrate" || rest.some((a) => a !== "--dry-run")) {
    err(USAGE);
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
  const autostart = () => autostartState(env);
  if (rest.includes("--dry-run")) {
    const plan = migratePlan({ machine, env, autostart });
    const moving = plan.repos.some((r) => r.state === "move");
    const blocked = moving ? blockers({ ...readers, plan, env }) : [];
    const mentions = otherMentions(plan, env);
    for (const l of dryRunLines({ plan, blocked, mentions })) out(l);
    return 0;
  }
  return migrateMain({ machine, env, out, err, readers, autostart });
}

/** The fleet folder's CLAUDE.md written, with the line for one that is the user's. */
function writeDocFor(root: string, env: Env, out: (s: string) => void) {
  let machine = null;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    // fallback: read as none: the doc lists no project
  }
  const result = writeFleetDoc(root, { machine, env });
  if (result === "kept") out(`${join(root, "CLAUDE.md")} is not Risa's (no marker line): left as it is`);
  return result;
}

/** The services the services file opts the project at DIR into, by name, or []. */
function serviceNames(dir: string, env: Env): string[] {
  try {
    const file = servicesPath(env);
    const repos = file ? JSON.parse(readFileSync(file, "utf8"))?.repos : null;
    const entry = Array.isArray(repos)
      ? repos.find((r: any) => typeof r?.path === "string" && resolve(r.path) === dir)
      : null;
    return entry?.services && typeof entry.services === "object" ? Object.keys(entry.services) : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace: can't read the services file: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/** `risa workspace migrate`, the real run. Returns its exit code. */
function migrateMain({
  machine,
  env,
  out,
  err,
  readers,
  autostart,
}: {
  machine: any;
  env: Env;
  out: (s: string) => void;
  err: (s: string) => void;
  readers: Partial<Parameters<typeof blockers>[0]>;
  autostart: () => unknown;
}) {
  const hadJournal = !!readJournal(env);
  const plan = migratePlan({ machine, env, autostart });
  const moving = plan.repos.filter((r) => r.state === "move");
  if (!moving.length && !plan.problems.length) {
    out("Nothing to move: every project is in the fleet folder.");
    writeDocFor(plan.root, env, out);
    if (hadJournal) dropJournal(env);
    return 0;
  }
  const refusals = [...plan.problems, ...(moving.length ? blockers({ ...readers, plan, env }) : [])];
  if (refusals.length) {
    err(
      `risa workspace migrate: refused${plan.journal ? " (a run stopped part way: its journal stays)" : ""}:`,
    );
    for (const l of refusals) err(`  ${l}`);
    return 1;
  }
  if (plan.journal) out("Finishing the move a run stopped part way (its journal).");
  const stopAfter = env.RISA_WORKSPACE_STOP_AFTER || undefined;
  let results: StepResult[];
  try {
    results = runSteps(plan, {
      env,
      stopAfter,
      autostart,
      log: (l) => out(`  ${l}`),
      writeDoc: (root) => writeDocFor(root, env, out),
    });
  } catch (e) {
    const step = (e as any)?.step ?? "a step";
    const message = e instanceof Error ? e.message : String(e);
    err(
      `risa workspace migrate: ${step} failed: ${message.startsWith(`${step}: `) ? message.slice(step.length + 2) : message}`,
    );
    err("Run it again once that is fixed: it carries on from where it stopped.");
    return 1;
  }
  if (stopAfter && results.at(-1)?.id === stopAfter && results.length < plan.steps.length) {
    out(`stopped after ${stopAfter} (RISA_WORKSPACE_STOP_AFTER): the journal stays`);
    return 3;
  }
  out(`Moved into ${plan.root}. Left for you:`);
  for (const r of moving) {
    out(`  cd ${r.to} && risa recover`);
    for (const name of serviceNames(r.to, env)) out(`  cd ${r.to} && risa service restart ${name}`);
  }
  for (const r of results) {
    if (!r.home) continue;
    const projects = join(r.home, "projects");
    for (const n of r.leftBehind ?? [])
      out(`  ${join(projects, n)}: left behind (the new folder already had these files); merge or remove it`);
    for (const n of r.notMoved ?? [])
      out(`  ${join(projects, n)}: not moved (another folder of the checkout); yours to keep or remove`);
  }
  for (const f of otherMentions(plan, env)) out(`  ${f} still names an old path: yours to edit`);
  out(`  Claude asks once to trust ${plan.root} the first time you open it there.`);
  dropJournal(env);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
