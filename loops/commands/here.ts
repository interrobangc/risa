// here.ts: where a command runs, the facts `lib.sh` works out as it is sourced (RISA-1940's
// front door reads them here): the gone-folder rule, the main checkout and `.loops` folder
// with the variables `find_repo` exports, the project config, the `.loops` worktree a folder
// is in, a worktree's topic, the notice board's session name and the Node `use_node` would
// put first on PATH. Each is held to `lib.sh`'s answer by here.test.mjs; where an existing
// export answers otherwise, the bash wins. A failure `lib.sh` ends on is a HereError with
// its stderr text and exit code (2: the machine config; 1: the project config).
//
// Run as a command (it sets up as sourcing lib.sh does, then prints):
//   node loops/commands/here.ts <fact> [<fact>…]   one fact: its value; several: each
//                                                   after a line `== <fact>`. Facts: dir,
//                                                   main, loops, env (the five variables
//                                                   lib.sh exports, KEY=value), hereName,
//                                                   hereSession, nodeDir, topicOf=<name>
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigError,
  checkoutRoot,
  configPath,
  getValue,
  loadConfig,
  ownConfigElsewhere,
} from "../config/config.ts";
import { nvmNode, onPath } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import { MachineConfigError, configFor, loadMachineConfig, mainOf, repoEntry } from "../config/machine.ts";
import { kindOfName } from "../roles/door.ts";

/** An environment: process.env's shape. */
export type Env = Record<string, string | undefined>;

/** A failure `lib.sh` ends the command on: its stderr text (no final newline) and exit code. */
export class HereError extends Error {
  code: number;
  constructor(text: string, code: number) {
    super(text);
    this.name = "HereError";
    this.code = code;
  }
}

/** The tool's `loops/`, the parent of this module's folder: `lib.sh`'s `loops_lib_dir`. */
export const LOOPS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The line `lib.sh` adds when the project config doesn't load. */
export const CONFIG_LINE = "lib.sh: the project config didn't load";

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    // fallback: a missing path is no folder
    return false;
  }
};

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    // fallback: a missing path is no file
    return false;
  }
};

const realOr = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    // fallback: a missing path has no real one
    return null;
  }
};

/** Bash's `A -ef B`: both exist and are the same file (a missing one: false). */
const sameFile = (a: string, b: string): boolean => {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    // fallback: a missing folder is a different one, as bash's -ef
    return false;
  }
};

/** git's output in DIR, trailing newlines dropped, or null when it fails. */
const git = (dir: string, args: string[]): string | null => {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n+$/, "");
  } catch {
    // fallback: null is the answer outside a repo, which the callers handle
    return null;
  }
};

/** What one git call tells of a folder: its repo's main checkout and its checkout's root (null in a `.git` folder). */
export interface GitFacts {
  main: string | null;
  top: string | null;
  /** The branch, "" on a detached HEAD, as `git branch --show-current`; undefined: not told (no commit yet). */
  branch?: string;
}

/**
 * DIR's main checkout, checkout root and branch from one git child (RISA-4461, RISA-4482): the common git dir
 * (the main checkout's `.git`, so its parent is the main checkout, as `git worktree list`'s
 * first line) and the top level; null outside a repo. In a `.git` folder git prints the
 * common dir before it refuses the top level, so `top` is null there. A common dir not
 * named `.git` (a bare repo's, a submodule's) asks `git worktree list` as before.
 */
export function gitFacts(dir: string): GitFacts | null {
  const asked = ["--git-common-dir", "--show-toplevel", "--symbolic-full-name", "HEAD"];
  let out: string;
  let whole = false;
  try {
    out = execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", ...asked], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    whole = true;
  } catch (e) {
    out = String((e as { stdout?: unknown }).stdout ?? "");
  }
  const [common = "", top = "", head = ""] = out.split("\n");
  if (!common) return null;
  const main = basename(common) === ".git" ? dirname(common) : mainOf(dir);
  const heads = "refs/heads/";
  const branch = !whole ? undefined : head.startsWith(heads) ? head.slice(heads.length) : "";
  return { main, top: top || null, ...(branch === undefined ? {} : { branch }) };
}

/**
 * The gone-folder rule at the top of `lib.sh`: a `RISA_GONE_CWD` naming a folder that
 * exists is stale and dropped; a PWD that is gone is marked and the nearest existing
 * folder up taken (`/` at worst). Returns the folder to run in and the mark (undefined: unset).
 */
export function goneCwd(pwd: string, env: Env): { dir: string; mark: string | undefined } {
  let mark = env.RISA_GONE_CWD;
  if (mark && isDir(mark)) mark = undefined;
  if (isDir(pwd)) return { dir: pwd, mark };
  let at = pwd;
  while (at && !isDir(at)) at = at.slice(0, Math.max(at.lastIndexOf("/"), 0));
  return { dir: at || "/", mark: pwd };
}

/**
 * Whether LOOPS (a `loops/` folder) is an installed copy: under node_modules, or a release (a folder in
 * HOME's .risa/releases, or in any: a test's own HOME isn't the one that holds it, RISA-5408).
 */
export function installed(loops: string, env: Env): boolean {
  if (`/${loops}/`.includes("/node_modules/")) return true;
  const tool = realOr(join(loops, ".."));
  if (tool === null) return false;
  if (dirname(tool).endsWith("/.risa/releases")) return true;
  return dirname(tool) === realOr(`${env.HOME ?? ""}/.risa/releases`);
}

/**
 * `machine_repo`: the main checkout and its config when the machine config lists the repo
 * CWD is in, else null. HERE is the folder the command runs in (a relative machine config
 * path starts there).
 */
function machineRepo(
  cwd: string,
  here: string,
  file: string,
  facts: (dir: string) => GitFacts | null,
): { main: string; config: string } | null {
  let machine;
  try {
    machine = loadMachineConfig({ path: resolve(here, file) });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    throw new HereError(`machine config: ${e.problems.join("; ")}`, 2);
  }
  const at = facts(cwd);
  const main = at?.main;
  if (!main || !repoEntry(machine, main)) return null;
  try {
    return { main, config: configFor({ top: at.top || main, main }) };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new HereError(`machine.mjs: ${e.problems.join("; ")}`, 2);
  }
}

/** What `find_repo` finds: the main checkout (empty outside a repo), `.loops`, and the environment after its exports. */
export interface Repo {
  main: string;
  loops: string;
  env: Env;
  /** The root of HERE's checkout when findRepo asked git (null: none), else undefined. */
  top?: string | null;
  /** HERE's branch ("": detached) when findRepo's git call told it, else undefined. */
  branch?: string;
}

/**
 * The project folder OWNER when KEY is a `RISA_*_DIR` whose VALUE is `<owner>/.loops/.<name>`
 * (a project's own folder: sessions, landing journals, asks), else null (RISA-4213).
 */
export function foreignOwner(key: string, value: string | undefined): string | null {
  if (!/^RISA_\w+_DIR$/.test(key) || !value) return null;
  const m = /^(.+)\/\.loops\/\.[^/]+$/.exec(value);
  return m ? m[1] : null;
}

/**
 * `find_repo` with no folder: from HERE (the folder the command runs in) and ENV, the
 * repo's main checkout and `.loops` folder, with `RISA_MAIN`, and `RISA_CONFIG` with its
 * mark `RISA_CONFIG_FOUND`, set in a copy of ENV as `lib.sh` exports them. LOOPS is the
 * tool's `loops/` folder (`loops_lib_dir`). Throws a HereError (code 2) on a machine
 * config that doesn't load.
 */
export function findRepo(here: string, env: Env, loops: string = LOOPS_DIR): Repo {
  const out: Env = { ...env };
  // One git child per folder (RISA-4461): each folder's facts asked once, kept for the call.
  const asked = new Map<string, GitFacts | null>();
  const facts = (dir: string): GitFacts | null => {
    if (!asked.has(dir)) asked.set(dir, gitFacts(dir));
    return asked.get(dir)!;
  };
  let from = "";
  let listedConfig = "";
  let cwd = here;
  let pinned = "";
  let listedMain = "";
  if (out.RISA_MAIN && isDir(out.RISA_MAIN) && facts(here) === null) {
    cwd = out.RISA_MAIN;
    pinned = out.RISA_MAIN;
  }
  const machineFile = out.RISA_MACHINE_CONFIG ?? `${out.HOME ?? ""}/.risa/machine.json`;
  if (machineFile && isFile(resolve(here, machineFile))) {
    const listed = machineRepo(cwd, here, machineFile, facts);
    if (listed) ({ main: from, config: listedConfig } = listed);
    listedMain = from;
  }
  if (!from && installed(loops, out)) {
    const at = checkoutRoot(cwd);
    if (at && (isFile(join(at, "risa.json")) || isFile(join(at, ".risa", "config.json")))) from = at;
  }
  if (pinned) {
    from ||= pinned;
    for (const c of [join(from, ".risa", "config.json"), join(from, "risa.json")])
      if (!listedConfig && isFile(c)) listedConfig = c;
  }
  // A main checkout is its own main: no second `git worktree list` (RISA-2585).
  const main = (from && from === listedMain ? from : mainOf(from || loops)) ?? "";
  if (main) out.RISA_MAIN = main;
  if (
    listedConfig &&
    isFile(listedConfig) &&
    (!out.RISA_CONFIG || out.RISA_CONFIG === (out.RISA_CONFIG_FOUND ?? ""))
  ) {
    out.RISA_CONFIG = listedConfig;
    out.RISA_CONFIG_FOUND = listedConfig;
  }
  if (out.RISA_CONFIG && out.RISA_CONFIG === (out.RISA_CONFIG_FOUND ?? "")) {
    const own = ownConfigElsewhere(out.RISA_CONFIG, here);
    if (own) {
      out.RISA_CONFIG = own;
      out.RISA_CONFIG_FOUND = own;
    }
  }
  // lib.sh's rule (RISA-1910, every RISA_*_DIR since RISA-4213): with the repo found from
  // here, another project's `.loops/.<name>` (its owner holds a project config) gives way
  // to this repo's.
  if (from && main)
    for (const [key, value] of Object.entries(out)) {
      const owner = foreignOwner(key, value);
      if (!owner || sameFile(owner, main)) continue;
      if (isFile(join(owner, "risa.json")) || isFile(join(owner, ".risa", "config.json")))
        out[key] = `${main}/.loops/${basename(value!)}`;
    }
  return {
    main,
    loops: `${main}/.loops`,
    env: out,
    ...(asked.has(here) ? { top: asked.get(here)?.top ?? null, branch: asked.get(here)?.branch } : {}),
  };
}

/**
 * The project config `lib.sh` loads (config.ts's loader, from HERE with ENV after
 * findRepo). Throws a HereError (code 1) with the loader's lines and `lib.sh`'s.
 */
export function hereConfig(here: string, env: Env, loops: string = LOOPS_DIR): Record<string, any> {
  try {
    return loadConfig({ path: configPath(env, here, join(loops, "..")), env }).config;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new HereError(`${e.message}\n${CONFIG_LINE}`, 1);
  }
}

/** The branch prefixes `topic_of` reads, from a loaded config. */
export interface Prefixes {
  prd: string;
  slice: string;
}

/** The `prd` and `slice` branch prefixes of CONFIG. */
export function prefixesOf(config: Record<string, any>): Prefixes {
  const one = (kind: string): string => {
    const v = getValue(config, `branches.prefixes.${kind}`).value;
    return typeof v === "string" ? v : "";
  };
  return { prd: one("prd"), slice: one("slice") };
}

/**
 * `here_name`: the name of the `.loops` worktree DIR is in (LOOPS: the repo's `.loops`), or null.
 * TOP: DIR's checkout root when already known (here()'s `top`; null: none), so no git starts.
 */
export function hereName(dir: string, loops: string, known?: string | null): string | null {
  const top = known !== undefined ? known : git(dir, ["rev-parse", "--show-toplevel"]);
  return top !== null && top.startsWith(`${loops}/`) ? basename(top) : null;
}

/** The branch of the folder H stands for: here()'s, else asked of git; null outside a repo. */
export const branchOf = (h: Pick<Here, "dir" | "branch">): string | null =>
  h.branch ?? git(h.dir, ["branch", "--show-current"]);

/**
 * `topic_of`: the PRD topic of a worktree name or a branch (prd/x, slice/x/3, x → x). BRANCH:
 * the worktree's branch when already known, so no git starts.
 */
export function topicOf(name: string, loops: string, prefixes: Prefixes, branch?: string | null): string {
  const b = branch ?? git(`${loops}/${name}`, ["branch", "--show-current"]) ?? name;
  const { prd, slice } = prefixes;
  if (b.startsWith(slice) && b.slice(slice.length).includes("/")) {
    const rest = b.slice(slice.length);
    return rest.slice(0, rest.lastIndexOf("/"));
  }
  if (b.startsWith(prd)) return b.slice(prd.length);
  return name;
}

/**
 * `here_session` (prd.sh's, for the notice board): `RISA_SESSION`, else a plan
 * worktree's name, else `prd-<topic>` in a worktree; null outside one. TOP and BRANCH: DIR's
 * checkout root and branch when already known (here()'s), so no git starts.
 */
export function hereSession(
  dir: string,
  env: Env,
  loops: string,
  prefixes: Prefixes,
  top?: string | null,
  branch?: string | null,
): string | null {
  if (env.RISA_SESSION) return env.RISA_SESSION;
  const h = hereName(dir, loops, top);
  if (!h) return null;
  if (kindOfName(h) === "plan") return h;
  // A worktree nested deeper is not the folder topicOf reads: its branch isn't that one's.
  return `prd-${topicOf(h, loops, prefixes, top === `${loops}/${h}` ? branch : undefined)}`;
}

/** A file's text with its trailing newlines dropped (as `$(cat …)`), or null when it can't be read. */
const catText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8").replace(/\n+$/, "");
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR") console.error(`here: reading ${path} failed: ${message}`);
    return null;
  }
};

/** The `node -v` answers this process has, by the wanted version and the path asked. */
const nodeAnswers = new Map<string, string>();

/**
 * The version of the `node` on ENV's PATH, null when it doesn't run. This process's own (bin/risa's
 * front door, RISA-2585) is known; another is asked once a process, or not at all when
 * RISA_NODE_SEEN carries the answer for that path and that WANT (a pinned shim may answer by
 * the folder's `.nvmrc`): nodeSeen's text, from the process before in one rotation (RISA-4573).
 */
export function nodeVersion(env: Env, want: string): string | null {
  const path = onPath("node", env);
  if (path !== null && realOr(path) === realOr(process.execPath)) return process.version;
  const key = `${want} ${path ?? ""}`;
  const known = nodeAnswers.get(key);
  if (known !== undefined) return known;
  const seen = /^(v\S+) (.*)$/s.exec(env.RISA_NODE_SEEN ?? "");
  const told = path !== null && seen?.[2] === key ? seen[1] : undefined;
  try {
    const have =
      told ??
      execFileSync("node", ["-v"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "ignore"],
      }).replace(/\n+$/, "");
    nodeAnswers.set(key, have);
    return have;
  } catch {
    // fallback: no node on the PATH: null says so
    return null;
  }
}

/** RISA_NODE_SEEN's text for a process started with ENV: this one's answer for DIR's Node, "" with none. */
export function nodeSeen(dir: string, main: string, env: Env): string {
  const key = `${wantedNode(dir, main)} ${onPath("node", env) ?? ""}`;
  const have = nodeAnswers.get(key);
  return have === undefined ? "" : `${have} ${key}`;
}

/** The Node version DIR's `.nvmrc` asks for (else MAIN's, else 24), no leading v. */
export function wantedNode(dir: string, main: string): string {
  return (catText(join(dir, ".nvmrc")) ?? catText(`${main}/.nvmrc`) ?? "24").replace(/^v/, "");
}

/**
 * `use_node`'s folder: the bin folder it would put first on PATH for the Node DIR's
 * `.nvmrc` asks for (else MAIN's, else 24), or null when the `node` on ENV's PATH is
 * already that one, there is none, or nvm has no such Node.
 */
export function nodeDir(dir: string, main: string, env: Env): string | null {
  const want = wantedNode(dir, main);
  const have = nodeVersion(env, want);
  if (have === null) return null;
  if (have === `v${want}` || have.startsWith(`v${want}.`)) return null;
  return nvmNode(want, env);
}

/** Everything `lib.sh` works out as it is sourced, from PWD and ENV. */
export interface Here extends Repo {
  dir: string;
  config: Record<string, any>;
  prefixes: Prefixes;
}

/**
 * The setup `lib.sh` runs as it is sourced: the gone-folder rule, `find_repo`, the
 * config. PWD is the shell's folder (gone or not). Throws a HereError where `lib.sh` exits.
 */
export function here(pwd: string, env: Env, loops: string = LOOPS_DIR): Here {
  const gone = goneCwd(pwd, env);
  const start: Env = { ...env };
  if (gone.mark === undefined) delete start.RISA_GONE_CWD;
  else start.RISA_GONE_CWD = gone.mark;
  const repo = findRepo(gone.dir, start, loops);
  const config = hereConfig(gone.dir, repo.env, loops);
  return { ...repo, dir: gone.dir, config, prefixes: prefixesOf(config) };
}

/** The variables `lib.sh` exports, in order (the folders: two of every RISA_*_DIR it sets). */
export const EXPORTS = [
  "RISA_MAIN",
  "RISA_CONFIG",
  "RISA_CONFIG_FOUND",
  "RISA_GONE_CWD",
  "RISA_SESSIONS_DIR",
  "RISA_LANDING_DIR",
  "RISA_ASKS_DIR",
] as const;

/** One fact's printed lines for the command (none: empty). */
export function factText(fact: string, h: Here): string {
  const line = (v: string | null): string => (v ? `${v}\n` : "");
  if (fact === "dir") return line(h.dir);
  if (fact === "main") return line(h.main);
  if (fact === "loops") return line(h.loops);
  if (fact === "env")
    return EXPORTS.filter((k) => h.env[k] !== undefined)
      .map((k) => `${k}=${h.env[k]}\n`)
      .join("");
  if (fact === "hereName") return line(hereName(h.dir, h.loops, h.top));
  if (fact === "hereSession") return line(hereSession(h.dir, h.env, h.loops, h.prefixes, h.top, h.branch));
  if (fact === "nodeDir") return line(nodeDir(h.dir, h.main, h.env));
  if (fact.startsWith("topicOf=")) return line(topicOf(fact.slice("topicOf=".length), h.loops, h.prefixes));
  throw new Error(`here.ts: unknown fact ${fact}`);
}

/** The shell's folder: PWD when it names the folder Node runs in (or Node's is gone), else Node's. */
function shellDir(): string {
  const pwd = process.env.PWD;
  let cwd: string;
  try {
    cwd = process.cwd();
  } catch {
    return pwd ?? "/";
  }
  return pwd && realOr(pwd) === cwd ? pwd : cwd;
}

if (isMain(import.meta.url)) {
  const facts = process.argv.slice(2);
  if (!facts.length) {
    process.stderr.write("usage: node loops/commands/here.ts <fact>…\n");
    process.exit(2);
  }
  try {
    const pwd = shellDir();
    const gone = goneCwd(pwd, process.env);
    if (gone.dir !== pwd) process.chdir(gone.dir);
    const h = here(pwd, process.env);
    let out = "";
    for (const f of facts) out += (facts.length > 1 ? `== ${f}\n` : "") + factText(f, h);
    process.stdout.write(out);
  } catch (e) {
    if (!(e instanceof HereError)) throw e;
    process.stderr.write(`${e.message}\n`);
    process.exit(e.code);
  }
}
