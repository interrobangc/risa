// The fleet folder's migrate (fleet-workspace): where every project's checkout goes, and the
// steps that move it there. `risa workspace` (workspace.ts) prints and runs what this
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
//   In order: `unload` when the autostart job was loaded at the start; per project to
//   move, `move`, then `worktrees`, then `state`; then `config`; then one `claude` per
//   Claude home (claudeHomes) and project to move, home by home; `autostart` when the job
//   was installed at the start; `doc` last. Nothing to move: no steps.
// - autostartState(env): the watchdog's autostart job now (dispatch/autostart.ts's where), null
//   when none is installed or the host can't be told, else { installed, loaded, main,
//   tool }: its project dir (jobMainOf) and the loops/ folder of the release it runs.
// - claudeHomes({ machine, env }): the Claude config folders the machine uses: the default
//   (~/.claude), RISA_CLAUDE_CONFIG_DIR's, CLAUDE_CONFIG_DIR's, each account's, each repo's
//   claudeConfigDir value or values; absolute, existing ones only, one per real path.
// - The journal (journalPath(env): ~/.risa/workspace-migrate.json; readJournal,
//   writeJournal, dropJournal): what the disk can't tell after a partial run: each moving
//   project's name, from and to, the autostart job's state at the start, and each
//   project's worktree paths as git listed them before the move.
// - runSteps(plan, { env, stopAfter, log, autostart, writeDoc }): writes the journal (the plan's, or
//   a new one) before the first step, runs each step in order and logs `<id>: done` (the
//   disk already shows it), `<id>: did` or `<id>: failed: …`; a throw stops it, rethrown
//   with the step's id (`.step`), the journal left. stopAfter: stop after that step id.
//   It never deletes the journal. Each step kind's function reads the disk first:
//   - unload: unload the autostart job when it is loaded.
//   - move: make the root, rename from onto to. from gone and to there: done; both: throw.
//   - worktrees: `git worktree repair` in the moved checkout with every recorded worktree
//     (one inside the old checkout at its new place, one outside as it was); a local
//     core.hooksPath under from is set to the same path under to.
//   - state: in the JSON files of the checkout's .loops/.sessions, .jobs, .requests,
//     .heartbeat (two folders deep) and .services/ports.json, from becomes to in every
//     string value and key wherever not followed by a letter, digit, `.`, `_` or `-`; a
//     file that isn't JSON, or holds no such string, is left as it is. No worktree is read.
//     A heartbeat record's `transcript` naming an old projects entry (below) names the new,
//     and so does each `session-claude` event's in the checkout's .loops/.run-log.jsonl.
//   - config: each repos[].path equal to a from becomes its to (editJsonFile).
//   - claude: in the home's projects/, the entry for from (projectFolder) is renamed to
//     to's, and so is from/.loops's and each entry for a path under it (its name, or that
//     name and `-…`). Where the new entry exists, each child it lacks is moved in and the
//     old entry, still holding the clashes, goes on the step's `leftBehind`. Any other
//     entry starting with from's name and `-` is left and goes on `notMoved`, unless it is
//     another configured or moving project's own (`others`: checkout or .loops names).
//     Each projects/*/memory link whose target lies under an old entry of any home is
//     pointed at the same place under the new. In the home's state file (.claude.json in
//     the home; the default home's: claudeState's), each `projects` key equal to from or
//     under from/ is renamed to the same path under to unless that key exists, the keys'
//     order kept (editJsonFile). The real path of from is handled the same way. The new
//     names are to's real path's (Claude keys a folder by it), so a fleet folder under a
//     link gets the entries and keys Claude looks up there.
//   - autostart: with the job's main at the start a moved project's old path, `node <the
//     release's autostart installer in its tool folder> install --main <to>` in to (done when the job's main is
//     to and it is loaded as it was); else, loaded at the start, it is loaded again.
//   - doc: WRITEDOC(root) (workspace.ts's writeFleetDoc): `kept` on the result when the
//     fleet folder's CLAUDE.md is the user's. No WRITEDOC: done.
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
  lstatSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { folderPath } from "../config/account-links.mjs";
import { jobMainOf, jobToolOf, LABEL, where } from "../dispatch/autostart.ts";
import { configIn, configPath, loadConfig } from "../config/config.mjs";
import { autostartScript } from "./install.mjs";
import { claudeHome, claudeState, projectFolder } from "../config/host.mjs";
import { accountsOf, machineConfigPath } from "../config/machine.mjs";
import { servicesPath } from "../config/service-config.ts";

/** The fleet folder's place under the home folder when RISA_WORKSPACE is unset. */
export const DEFAULT_ROOT = join("git", "risa-fleet");

export type Env = Record<string, string | undefined>;
export type PlanRepo = { name: string; from: string; to: string; state: "there" | "move" };
export type Step =
  | { id: string; kind: "move" | "worktrees" | "state"; name: string; from: string; to: string; line: string }
  | { id: string; kind: "unload" | "autostart" | "doc"; line: string }
  | {
      id: string;
      kind: "config";
      file: string;
      what: "machine" | "services";
      moves: { from: string; to: string }[];
      line: string;
    }
  | ClaudeStep;
/**
 * HOME: the Claude config folder; STATE: its state file; HOMES: every home (a memory link
 * may point into any); OTHERS: the other projects' paths, old and new; NOTMOVED,
 * LEFTBEHIND: projects/ entries, by name
 */
export type ClaudeStep = {
  id: string;
  kind: "claude";
  name: string;
  from: string;
  to: string;
  home: string;
  state: string;
  homes: string[];
  others: string[];
  notMoved: string[];
  leftBehind: string[];
  line: string;
};
export type PlanMachineRepo = { path: string; claudeConfigDir?: string | Record<string, string> };
export type PlanMachine = { repos: PlanMachineRepo[]; accounts?: { name: string; dir: string }[] };
export type Journal = {
  version: 1;
  root: string;
  repos: { name: string; from: string; to: string }[];
  autostart: unknown;
  worktrees: Record<string, string[]>;
};
export type Plan = {
  root: string;
  repos: PlanRepo[];
  problems: string[];
  steps: Step[];
  journal?: Journal;
};
export type AutostartState = { installed: true; loaded: boolean; main: string | null; tool: string | null };
export type StepResult = {
  id: string;
  result: "done" | "did";
  notMoved?: string[];
  leftBehind?: string[];
  home?: string;
  kept?: boolean;
};

/**
 * The watchdog's autostart job now: null when none is installed or the host can't be told.
 */
export function autostartState(env: Env = process.env): AutostartState | null {
  let w: ReturnType<typeof where>;
  try {
    w = where(env as NodeJS.ProcessEnv);
  } catch {
    // fallback: the host can't be told: no autostart job
    return null;
  }
  let text;
  try {
    text = readFileSync(w.file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace-steps: can't read the autostart job: ${e instanceof Error ? e.message : e}`);
    return null;
  }
  const entry = jobToolOf(w.kind, text);
  return {
    installed: true,
    loaded: w.loaded(LABEL),
    main: jobMainOf(w.kind, text),
    tool: entry ? join(dirname(dirname(entry)), "loops") : null,
  };
}

/** STATE (a reader's answer, or a journal's value) as an AutostartState, else null. */
const jobState = (state: unknown) =>
  (state && typeof state === "object" && (state as any).installed === true
    ? state
    : null) as AutostartState | null;

/** The fleet folder. */
export function workspaceRoot(env: Env = process.env) {
  if (env.RISA_WORKSPACE) return resolve(env.RISA_WORKSPACE);
  return join(env.HOME || homedir(), DEFAULT_ROOT);
}

/** The name a checkout at PATH goes by in the fleet folder. */
export function projectName(path: string, env: Env = process.env) {
  try {
    const file = configIn(path);
    if (file) {
      const name = loadConfig({ path: file, env }).config.name;
      if (typeof name === "string" && name) return name;
    }
  } catch {
    // fallback: a config that won't load: the folder's name
  }
  return basename(resolve(path));
}

/** PATH's real path; a path not there yet: its nearest existing parent's real path, plus the rest. */
export function realish(path: string) {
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
export const isInside = (path: string, dir: string) =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);

/** The nearest folder at or above PATH that exists. */
function nearestExisting(path: string) {
  let at = resolve(path);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
}

/** The repo paths a services file names, or [] (none, unreadable). */
function servicesRepoPaths(file: string | null): string[] {
  if (!file) return [];
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(raw?.repos)
      ? raw.repos.map((r: any) => r?.path).filter((p: unknown) => typeof p === "string")
      : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace-steps: can't read ${file}: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/** The journal's place: workspace-migrate.json in ~/.risa. */
export const journalPath = (env: Env = process.env) =>
  join(env.HOME || homedir(), ".risa", "workspace-migrate.json");

/** The journal, or null (none, or not one). */
export function readJournal(env: Env = process.env): Journal | null {
  try {
    const j = JSON.parse(readFileSync(journalPath(env), "utf8"));
    return j && Array.isArray(j.repos) ? { ...j, worktrees: j.worktrees ?? {} } : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace-steps: can't read the journal: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** Write JOURNAL atomically. */
export function writeJournal(journal: Journal, env: Env = process.env) {
  const file = journalPath(env);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(journal, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Delete the journal. */
export const dropJournal = (env: Env = process.env) => rmSync(journalPath(env), { force: true });

/** Whether JOURNAL records a run that did nothing: every project at its old path, the job as it found it. */
function didNothing(journal: Journal, autostartNow: unknown) {
  return (
    journal.repos.every((r) => existsSync(r.from) && !existsSync(r.to)) &&
    JSON.stringify(journal.autostart ?? null) === JSON.stringify(autostartNow ?? null)
  );
}

/**
 * The migrate's plan. MACHINE: the machine config (loadMachineConfig's answer; null: none).
 * AUTOSTART: the autostart job's state now (slice 4's reader; null by default), compared
 * with a journal's.
 */
export function migratePlan({
  machine,
  env = process.env,
  autostart = () => null,
}: {
  machine: PlanMachine | null;
  env?: Env;
  autostart?: () => unknown;
}): Plan {
  const root = workspaceRoot(env);
  const problems: string[] = [];
  const steps: Step[] = [];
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
  const repos: PlanRepo[] = journal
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
        const state: "there" | "move" = isInside(realish(from), realRoot) ? "there" : "move";
        return { name, from, to, state };
      });
  const byName: Map<string, string[]> = new Map();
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
  const job = moving.length ? jobState(journal ? journal.autostart : autostart()) : null;
  if (job?.loaded) steps.push({ id: "unload", kind: "unload", line: "unload the watchdog's autostart job" });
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
  const homes = claudeHomes({ machine, env });
  const others = [
    ...new Set([
      ...(machine?.repos ?? []).map((r) => resolve(r.path)),
      ...repos.flatMap((r) => [r.from, r.to]),
    ]),
  ];
  for (const home of homes)
    for (const r of moving) {
      const state = stateFileOf(home, env);
      const notMoved = claudeEntries(join(home, "projects"), r, others).notMoved;
      steps.push({
        id: `claude:${r.name}:${home}`,
        kind: "claude",
        name: r.name,
        from: r.from,
        to: r.to,
        home,
        state,
        homes,
        others,
        notMoved,
        leftBehind: [],
        line:
          `rename ${r.name}'s Claude folders in ${join(home, "projects")} and its trusted folders in ${state}` +
          (notMoved.length ? ` (left: ${notMoved.join(", ")})` : ""),
      });
    }
  if (job) {
    const main = job.main;
    const at = main ? moving.find((r) => sameDir(r.from, main)) : null;
    steps.push({
      id: "autostart",
      kind: "autostart",
      line: at
        ? `install the watchdog's autostart job again for ${at.to}`
        : `leave the watchdog's autostart job${main ? ` for ${main}` : ""} as it was${job.loaded ? ", loaded again" : ""}`,
    });
  }
  if (moving.length)
    steps.push({ id: "doc", kind: "doc", line: `write ${join(root, "CLAUDE.md")} (unless it is yours)` });
  return journal ? { root, repos, problems, steps, journal } : { root, repos, problems, steps };
}

/**
 * The Claude config folders the machine uses: the default one, CLAUDE_CONFIG_DIR's, each
 * account's, each repo's claudeConfigDir value or values; existing ones, one per real path.
 */
export function claudeHomes({ machine, env = process.env }: { machine: PlanMachine | null; env?: Env }) {
  const penv = env as NodeJS.ProcessEnv;
  const dirs = [join(env.HOME || homedir(), ".claude")];
  if (env.RISA_CLAUDE_CONFIG_DIR) dirs.push(folderPath(env.RISA_CLAUDE_CONFIG_DIR, penv));
  if (env.CLAUDE_CONFIG_DIR) dirs.push(resolve(claudeHome(penv)));
  for (const a of accountsOf(machine as any)) dirs.push(folderPath(a.dir, penv));
  for (const r of machine?.repos ?? []) {
    const c = r.claudeConfigDir;
    for (const d of typeof c === "string" ? [c] : c ? Object.values(c) : []) dirs.push(folderPath(d, penv));
  }
  const seen = new Set();
  const out: string[] = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    const real = realpathSync(d);
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(d);
  }
  return out;
}

/** HOME's state file: the default home's is claudeState's, any other's .claude.json in it. */
function stateFileOf(home: string, env: Env) {
  const def = join(env.HOME || homedir(), ".claude");
  if (existsSync(def) && realpathSync(def) === realpathSync(home))
    return claudeState({ ...env, CLAUDE_CONFIG_DIR: undefined } as NodeJS.ProcessEnv);
  return join(home, ".claude.json");
}

/**
 * The [old, new] path pairs a move renames: from's own, and its real path's when that
 * differs; the new is to's real path, where Claude looks once the checkout is there.
 */
function movePairs(from: string, to: string) {
  const realTo = realish(to);
  const pairs: [string, string][] = [[from, realTo]];
  const realFrom = realish(from);
  if (realFrom !== from) pairs.push([realFrom, realTo]);
  return pairs;
}

/** Whether A and B name one folder (as given, or by real path). */
const sameDir = (a: string, b: string) => resolve(a) === resolve(b) || realish(a) === realish(b);

/** NAME's new projects entry name under PAIRS (the checkout's, or its .loops' and under), else null. */
function entryMap(pairs: [string, string][]) {
  const rules = pairs.map(([f, t]) => ({
    F: projectFolder(f),
    FL: projectFolder(join(f, ".loops")),
    T: projectFolder(t),
    TL: projectFolder(join(t, ".loops")),
  }));
  return (name: string) => {
    for (const r of rules) {
      if (name === r.F) return r.T;
      if (name === r.FL || name.startsWith(`${r.FL}-`)) return r.TL + name.slice(r.FL.length);
    }
    return null;
  };
}

/** Whether NAME is the projects entry of a checkout in PATHS, of its .loops, or under it. */
function ownedBy(name: string, paths: string[]) {
  return paths.some((p) => {
    const loops = projectFolder(join(p, ".loops"));
    return name === projectFolder(p) || name === loops || name.startsWith(`${loops}-`);
  });
}

/** The entries of PROJECTS (a folder, read now) the move renames, and those it leaves. */
function claudeEntries(projects: string, { from, to }: { from: string; to: string }, others: string[]) {
  let names;
  try {
    names = readdirSync(projects).sort();
  } catch {
    // fallback: no projects folder in this Claude home: no entries
    names = [];
  }
  const pairs = movePairs(from, to);
  const map = entryMap(pairs);
  const moves: { old: string; new: string }[] = [];
  const notMoved: string[] = [];
  for (const name of names) {
    const next = map(name);
    if (next) moves.push({ old: name, new: next });
    else if (
      pairs.some(([f]) => name.startsWith(`${projectFolder(f)}-`)) &&
      !ownedBy(name, [...others, ...pairs.flat()])
    )
      notMoved.push(name);
  }
  return { moves, notMoved };
}

/** Whether P is there, a link counting (dangling or not). */
function present(p: string) {
  try {
    lstatSync(p);
    return true;
  } catch {
    // fallback: nothing at the path
    return false;
  }
}

/** claude: rename the project's entries in the home's projects/, repoint memory links, rename trust keys. */
function doClaude(step: ClaudeStep) {
  const projects = join(step.home, "projects");
  let changed = 0;
  const { moves, notMoved } = claudeEntries(projects, step, step.others);
  const leftBehind: string[] = [];
  for (const m of moves) {
    const oldDir = join(projects, m.old);
    const newDir = join(projects, m.new);
    if (!present(newDir)) {
      renameSync(oldDir, newDir);
      changed++;
      continue;
    }
    for (const child of readdirSync(oldDir)) {
      if (present(join(newDir, child))) continue;
      renameSync(join(oldDir, child), join(newDir, child));
      changed++;
    }
    if (readdirSync(oldDir).length) leftBehind.push(m.old);
    else {
      rmdirSync(oldDir);
      changed++;
    }
  }
  step.notMoved = notMoved;
  step.leftBehind = leftBehind;
  changed += repointMemory(projects, step);
  changed += renameTrust(step);
  return changed ? "did" : "done";
}

/** Point each projects/<entry>/memory link into an old entry of any home at the new one. */
function repointMemory(projects: string, step: ClaudeStep) {
  const map = entryMap(movePairs(step.from, step.to));
  const bases = [...new Set(step.homes.flatMap((h) => [join(h, "projects"), join(realish(h), "projects")]))];
  let changed = 0;
  let names;
  try {
    names = readdirSync(projects);
  } catch {
    // fallback: no projects folder in this Claude home: no links
    return 0;
  }
  for (const name of names) {
    const link = join(projects, name, "memory");
    let target;
    try {
      if (!lstatSync(link).isSymbolicLink()) continue;
      target = resolve(dirname(link), readlinkSync(link));
    } catch {
      // fallback: an entry with no memory link
      continue;
    }
    for (const base of bases) {
      if (!isInside(target, base) || target === base) continue;
      const [first, ...rest] = relative(base, target).split(sep);
      const next = map(first);
      if (!next) continue;
      unlinkSync(link);
      symlinkSync(join(base, next, ...rest), link);
      changed++;
      break;
    }
  }
  return changed;
}

/** The trust keys of the step's state file renamed; 1 when it changed, else 0. */
function renameTrust(step: ClaudeStep) {
  const pairs = movePairs(step.from, step.to);
  const renamed = (known: Record<string, unknown>): Record<string, unknown> | null => {
    let any = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(known)) {
      const pair = pairs.find(([f]) => k === f || k.startsWith(`${f}/`));
      const nk = pair ? pair[1] + k.slice(pair[0].length) : null;
      if (nk && !(nk in known) && !(nk in out)) {
        out[nk] = v;
        any = true;
      } else out[k] = v;
    }
    return any ? out : null;
  };
  const projectsOf = (v: any) =>
    v && typeof v.projects === "object" && v.projects && !Array.isArray(v.projects) ? v.projects : null;
  if (!existsSync(step.state)) return 0;
  let value;
  try {
    value = JSON.parse(readFileSync(step.state, "utf8"));
  } catch (e) {
    console.error(`workspace-steps: can't read ${step.state}: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
  const known = projectsOf(value);
  if (!known || !renamed(known)) return 0;
  editJsonFile(step.state, (v) => {
    const k = projectsOf(v);
    const next = k && renamed(k);
    if (next) v.projects = next;
  });
  return 1;
}

/** process.env with ENV over it, less git's own location variables (a hook's). */
function gitEnv(env: Env) {
  const e = { ...process.env, ...env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete e[k];
  return e as NodeJS.ProcessEnv;
}

/** git ARGS in DIR: { status, out }. */
function git(dir: string, args: string[], env: Env) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv(env) });
  return { status: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? r.error?.message ?? "" };
}

/** The linked worktrees git lists for the checkout at DIR (not DIR itself), or []. */
export function worktreePaths(dir: string, env: Env = process.env) {
  if (!existsSync(dir)) return [];
  const r = git(dir, ["worktree", "list", "--porcelain"], env);
  if (r.status !== 0) return [];
  const paths = r.out
    .split("\n")
    .filter((l: string) => l.startsWith("worktree "))
    .map((l: string) => l.slice("worktree ".length));
  return paths.slice(1);
}

/** P with FROM's place in it given at TO (P under FROM, by its own or real path), else P. */
function movedPath(p: string, from: string, to: string) {
  for (const base of [from, realish(from)]) if (isInside(p, base)) return join(to, relative(base, p));
  return p;
}

/** The path a gitdir-style file at FILE names (`gitdir: X` or X), resolved from its folder. */
function pointer(file: string) {
  try {
    const text = readFileSync(file, "utf8")
      .trim()
      .replace(/^gitdir:\s*/, "");
    return text ? resolve(dirname(file), text) : null;
  } catch (e) {
    console.error(`workspace-steps: can't read ${file}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** Whether the worktree at P and the checkout at TO point at each other. */
function linked(p: string, to: string) {
  const admin = pointer(join(p, ".git"));
  if (!admin || !existsSync(admin)) return false;
  if (!isInside(realish(admin), realish(join(to, ".git", "worktrees")))) return false;
  const back = pointer(join(admin, "gitdir"));
  return !!back && realish(back) === realish(join(p, ".git"));
}

/** move: make the root, rename from onto to. */
function doMove({ from, to }: { from: string; to: string }) {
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
  { name, from, to }: { name: string; from: string; to: string },
  journal: Journal,
  env: Env,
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
function stateFiles(dir: string) {
  const loops = join(dir, ".loops");
  const files: string[] = [];
  const scan = (at: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`workspace-steps: can't list ${at}: ${e instanceof Error ? e.message : e}`);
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
const pathPattern = (from: string) =>
  new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`, "g");

/** VALUE with each [pattern, to] applied to every string and key. */
function rewrite(value: unknown, subs: [RegExp, string][]) {
  const str = (s: string) => subs.reduce((acc, [re, to]) => acc.replace(re, () => to), s);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return str(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), walk(x)]));
    return v;
  };
  return walk(value);
}

/** state: from becomes to in the checkout's own state records. */
function doState({ from, to }: { from: string; to: string }) {
  if (!existsSync(to)) throw new Error(`${to} is not there: its move has not run`);
  const subs: [RegExp, string][] = [[pathPattern(from), to]];
  const realFrom = realish(from);
  if (realFrom !== from) subs.push([pathPattern(realFrom), realish(to)]);
  const map = entryMap(movePairs(from, to));
  let changed = 0;
  for (const file of stateFiles(to)) {
    let text;
    let value;
    try {
      text = readFileSync(file, "utf8");
      value = JSON.parse(text);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`workspace-steps: can't read ${file}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    const next = rewrite(value, subs);
    if (isInside(file, join(to, ".loops", ".heartbeat"))) renameTranscript(next, map);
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
  changed += renameRunLogTranscripts(join(to, ".loops", ".run-log.jsonl"), map);
  return changed ? "did" : "done";
}

/** In the run log FILE, each `session-claude` event's transcript renamed by MAP; 1 when it changed. */
function renameRunLogTranscripts(file: string, map: (name: string) => string | null) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`workspace-steps: can't read ${file}: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
  let any = false;
  const lines = text.split("\n").map((line: string) => {
    if (!line.includes('"session-claude"')) return line;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // fallback: a torn line stays as it is
      return line;
    }
    if (event?.kind !== "session-claude" || typeof event.transcript !== "string") return line;
    const was = event.transcript;
    renameTranscript(event, map);
    if (event.transcript === was) return line;
    any = true;
    return JSON.stringify(event);
  });
  if (!any) return 0;
  const mode = statSync(file).mode & 0o7777;
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join("\n"), { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
  return 1;
}

/** A heartbeat RECORD's transcript, its projects entry renamed by MAP (in place). */
function renameTranscript(record: unknown, map: (name: string) => string | null) {
  const r = (record && typeof record === "object" ? record : null) as Record<string, unknown> | null;
  if (!r || typeof r.transcript !== "string") return;
  const parts = r.transcript.split(sep);
  for (let i = 1; i < parts.length; i++) {
    const next = parts[i - 1] === "projects" ? map(parts[i]) : null;
    if (next) {
      parts[i] = next;
      r.transcript = parts.join(sep);
      return;
    }
  }
}

/** config: each repos[].path equal to a from becomes its to. */
function doConfig({ file, moves }: { file: string; moves: { from: string; to: string }[] }) {
  const target = (p: unknown) =>
    typeof p === "string" ? moves.find((m) => resolve(p) === m.from)?.to : undefined;
  const repoList = (v: any) => (Array.isArray(v?.repos) ? v.repos : []);
  if (!existsSync(file)) return "done";
  if (!repoList(JSON.parse(readFileSync(file, "utf8"))).some((r: any) => target(r?.path))) return "done";
  editJsonFile(file, (v) => {
    for (const r of repoList(v)) {
      const to = target(r?.path);
      if (to) r.path = to;
    }
  });
  return "did";
}

/** unload: the autostart job unloaded when it is loaded. */
function doUnload(env: Env) {
  const w = where(env as NodeJS.ProcessEnv);
  if (!w.loaded(LABEL)) return "done";
  w.unload(LABEL);
  if (w.loaded(LABEL)) throw new Error(`the watchdog's autostart job (${LABEL}) is still loaded`);
  return "did";
}

/** autostart: the job installed again for its moved main, else loaded again as it was. */
function doAutostart(journal: Journal, env: Env) {
  const start = jobState(journal.autostart);
  if (!start) return "done";
  const main = start.main;
  const moved = main ? journal.repos.find((r) => sameDir(r.from, main)) : null;
  const now = autostartState(env);
  const w = where(env as NodeJS.ProcessEnv);
  if (!moved) {
    if (!start.loaded || now?.loaded) return "done";
    const r = w.load(LABEL);
    if (!r.ok) throw new Error(r.out);
    return "did";
  }
  if (now?.main === moved.to && now.loaded === start.loaded) return "done";
  if (!start.tool)
    throw new Error(`the job's file names no prd.sh to find its release by: risa autostart install`);
  const script = autostartScript(start.tool);
  if (!script)
    throw new Error(
      `${join(start.tool, "dispatch", "autostart.ts")} is gone: risa install <version>, then risa autostart install`,
    );
  // The child's job label comes from its config, as LABEL here did from this process's.
  const own = { ...process.env, ...env, RISA_CONFIG: configPath() } as NodeJS.ProcessEnv;
  delete own.RISA_CONFIG_FOUND;
  const r = spawnSync(process.execPath, [script, "install", "--main", moved.to], {
    cwd: moved.to,
    env: own,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status !== 0)
    throw new Error(
      `autostart install --main ${moved.to}: ${(r.stderr || r.stdout || String(r.error ?? "")).trim()}`,
    );
  if (!start.loaded && w.loaded(LABEL)) w.unload(LABEL);
  return "did";
}

/**
 * Run PLAN's steps in order. Writes the journal first (PLAN's, or a new one recording
 * each moving project, AUTOSTART's answer and each project's worktrees).
 */
export function runSteps(
  plan: Plan,
  {
    env = process.env,
    stopAfter,
    log = () => {},
    autostart = () => null,
    writeDoc = null,
  }: {
    env?: Env;
    stopAfter?: string;
    log?: (line: string) => void;
    autostart?: () => unknown;
    writeDoc?: ((root: string) => "written" | "kept") | null;
  } = {},
): StepResult[] {
  const moving = plan.repos.filter((r) => r.state === "move");
  const journal: Journal = plan.journal ?? {
    version: 1,
    root: plan.root,
    repos: moving.map(({ name, from, to }) => ({ name, from, to })),
    autostart: autostart() ?? null,
    worktrees: Object.fromEntries(moving.map((r) => [r.name, worktreePaths(r.from, env)])),
  };
  writeJournal(journal, env);
  const results: StepResult[] = [];
  for (const step of plan.steps) {
    let result: "done" | "did";
    let kept = false;
    try {
      if (step.kind === "unload") result = doUnload(env);
      else if (step.kind === "autostart") result = doAutostart(journal, env);
      else if (step.kind === "doc") {
        kept = writeDoc ? writeDoc(plan.root) === "kept" : false;
        result = writeDoc && !kept ? "did" : "done";
      } else if (step.kind === "move") result = doMove(step);
      else if (step.kind === "worktrees") result = doWorktrees(step, journal, env);
      else if (step.kind === "state") result = doState(step);
      else if (step.kind === "config") result = doConfig(step);
      else if (step.kind === "claude") result = doClaude(step);
      else throw new Error(`unknown step kind`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      log(`${step.id}: failed: ${message}`);
      throw Object.assign(new Error(`${step.id}: ${message}`), { step: step.id });
    }
    log(`${step.id}: ${result}`);
    results.push(
      step.kind === "claude"
        ? { id: step.id, result, home: step.home, notMoved: step.notMoved, leftBehind: step.leftBehind }
        : step.kind === "doc"
          ? { id: step.id, result, kept }
          : { id: step.id, result },
    );
    if (step.id === stopAfter) break;
  }
  return results;
}

/**
 * Edit the JSON file at PATH in place, atomically: the temp file is renamed onto the
 * real path (a link stays a link), with the file's mode. Returns the written value.
 * EDIT changes VALUE, or returns the value to write.
 */
export function editJsonFile(path: string, edit: (value: any) => any) {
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
