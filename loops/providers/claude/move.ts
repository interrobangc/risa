// How Claude Code's files follow a moved checkout: the folder's name in `projects/`, the links of a
// project's memory, and the trusted folders in the account's state file.
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { projectFolder } from "../../config/host.ts";
import { accountsOf } from "../../config/machine.ts";
import { editJsonFile, isInside, realish } from "../../shared/paths.ts";
import type { CheckoutMove, Follow } from "../transcripts.ts";
import { claudeHome, claudeState } from "./home.ts";
import { folderPath } from "./links.ts";

type Env = Record<string, string | undefined>;

/**
 * The Claude config folders the machine uses: the default one, CLAUDE_CONFIG_DIR's, each
 * account's, each repo's claudeConfigDir value or values; existing ones, one per real path.
 */
function homes({ machine, env }: Parameters<Follow["homes"]>[0]) {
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
      notMoved.push(join(projects, name));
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

/** Rename the checkout's entries in the home's projects/, repoint memory links, rename trust keys. */
function move(step: CheckoutMove) {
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
    if (readdirSync(oldDir).length) leftBehind.push(oldDir);
    else {
      rmdirSync(oldDir);
      changed++;
    }
  }
  changed += repointMemory(projects, step);
  changed += renameTrust(step);
  return { changed, notMoved, leftBehind };
}

/** Point each projects/<entry>/memory link into an old entry of any home at the new one. */
function repointMemory(projects: string, step: CheckoutMove) {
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
function renameTrust(step: CheckoutMove) {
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
    console.error(`claude move: can't read ${step.state}: ${e instanceof Error ? e.message : e}`);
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

/** What gives a log's path after the move: its `projects/` entry renamed. */
function paths({ from, to }: { from: string; to: string }) {
  const map = entryMap(movePairs(from, to));
  return (file: string) => {
    const parts = file.split(sep);
    for (let i = 1; i < parts.length; i++) {
      const next = parts[i - 1] === "projects" ? map(parts[i] as string) : null;
      if (next) {
        parts[i] = next;
        return parts.join(sep);
      }
    }
    return file;
  };
}

export const follow: Follow = {
  homes,
  state: stateFileOf,
  left: (home, at, others) => claudeEntries(join(home, "projects"), at, others).notMoved,
  move,
  paths,
};
