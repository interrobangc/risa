// Claude Code's own folder: which one an environment names, the account that is, its state file and
// the folders it trusts. RISA_CLAUDE_BIN is the claude to run (default claude: tests give a stub);
// RISA_CLAUDE_CONFIG (tests) stands in for the folder's .claude.json, trustFolder its one writer.
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { configIn } from "../../config/config.ts";
import { shWord } from "../../config/host.ts";

type Env = Record<string, string | undefined>;

/** Its id, and its command. */
export const CLAUDE = "claude";

/** Claude Code's own variable for its folder. */
export const CLAUDE_DIR = "CLAUDE_CONFIG_DIR";

/** The claude to run: a test's stub, else claude. */
export const claudeBin = (env = process.env) => env.RISA_CLAUDE_BIN || CLAUDE;

/** The name claude's processes show: claudeBin's last part. */
export const claudeName = (env = process.env) => basename(claudeBin(env));

/**
 * The account a config folder value names: null for Claude Code's default folder
 * (~/.claude, with or without a trailing slash, from ENV's HOME) or no folder, else the
 * folder resolved (`~/…` from the home). The one rule every account comparison uses.
 */
export function accountKey(dir: string | null | undefined, env: Env = process.env) {
  if (!dir) return null;
  const home = env.HOME || homedir();
  const p = resolve(dir.startsWith("~/") ? join(home, dir.slice(2)) : dir);
  return p === join(home, ".claude") ? null : p;
}

/** The folder a claude gets: `dir` null is Claude Code's default; `from` is which source decided, in words. */
export interface ClaudeChoice {
  dir: string | null;
  from: string;
}

/** Claude Code's default config folder. */
export const defaultHome = (env = process.env) => join(env.HOME || homedir(), ".claude");

/** The config folder a claude with ENV uses. */
export const claudeHome = (env = process.env) => env[CLAUDE_DIR] || join(homedir(), ".claude");

/** Where a claude with ENV keeps its project transcripts. */
export const claudeProjects = (env: Env = process.env): string =>
  env.RISA_CLAUDE_PROJECTS || join(claudeHome(env), "projects");

/** Claude Code's projects folder name for a working directory. */
export const projectFolder = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, "-");

/**
 * The account a claude with ENV reads and spends: its config folder when it isn't
 * Claude Code's default, else null (the default account).
 */
export const claudeAccount = (env = process.env) => accountKey(env[CLAUDE_DIR], env);

/**
 * The global state file (.claude.json: trusted folders, the login) of a claude with ENV:
 * the config folder's, else the default account's in ENV's HOME (the process's when unset).
 */
export const claudeState = (env = process.env) =>
  env.RISA_CLAUDE_CONFIG ||
  (env[CLAUDE_DIR] ? join(env[CLAUDE_DIR], ".claude.json") : join(env.HOME || homedir(), ".claude.json"));

/**
 * ENV for a claude given CHOICE: CLAUDE_CONFIG_DIR set to its folder, unset for
 * Claude Code's default, and left as it is when nothing names one.
 */
export function claudeEnv(env: Env, choice: ClaudeChoice | null): Env {
  const out = { ...env };
  if (!choice) return out;
  if (choice.dir) out[CLAUDE_DIR] = choice.dir;
  else delete out[CLAUDE_DIR];
  return out;
}

/** The same as the start of a shell command line (`CLAUDE_CONFIG_DIR=… `, `env -u … `, or ""). */
export const claudeEnvPrefix = (choice: ClaudeChoice | null) =>
  !choice ? "" : choice.dir ? `${CLAUDE_DIR}=${shWord(choice.dir)} ` : `env -u ${CLAUDE_DIR} `;

/** Whether STATE (a .claude.json) marks DIR, or a folder above it, trusted. Only read. */
export function folderTrusted(dir: string, state = claudeState()) {
  let known: Record<string, { hasTrustDialogAccepted?: boolean }>;
  try {
    known = JSON.parse(readFileSync(state, "utf8")).projects ?? {};
  } catch {
    // fallback: no readable state: nothing is marked trusted
    return false;
  }
  for (let d = dir; ; d = dirname(d)) {
    if (known[d]?.hasTrustDialogAccepted === true) return true;
    if (dirname(d) === d) return false;
  }
}

/**
 * Records DIR trusted in STATE (the .claude.json of the account the session runs under,
 * RISA-2675) before a launch there: Claude Code asks whether to trust a folder it hasn't
 * seen, and a git worktree isn't covered by a folder above it, so a session opened in a new
 * worktree sat on that dialog for hours. Only for a Risa checkout of a configured project:
 * MAIN itself or a folder in MAIN's .loops, MAIN holding a project config. Sets
 * projects[<dir>].hasTrustDialogAccepted, every other key kept; writes beside STATE and
 * renames it over (atomic, its mode kept); never makes STATE (no file: no account logged in
 * there, nothing to trust in). Returns null when it wrote or had nothing to do, else the
 * failure in words (the file and the cause), for the caller to say aloud.
 */
export function trustFolder(
  dir: string,
  { main, state }: { main: string | null | undefined; state: string },
): string | null {
  if (!main) return null;
  let real, root;
  try {
    real = realpathSync(dir);
    root = realpathSync(main);
    if (!configIn(root)) return null;
  } catch (e) {
    // configIn answers null for an unconfigured repo: only a real fault lands here (two project
    // configs, a folder that can't be resolved), said aloud as a failed write is.
    return `couldn't record ${real ?? dir} trusted in ${state}: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (real !== root && dirname(real) !== join(root, ".loops")) return null;
  if (!existsSync(state)) return null;
  const tmp = `${state}.risa-${process.pid}.tmp`;
  try {
    const mode = statSync(state).mode & 0o777;
    const data = JSON.parse(readFileSync(state, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not a JSON object");
    const projects = data.projects && typeof data.projects === "object" ? data.projects : {};
    if (projects[real]?.hasTrustDialogAccepted === true) return null;
    data.projects = { ...projects, [real]: { ...projects[real], hasTrustDialogAccepted: true } };
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode });
    renameSync(tmp, state);
    return null;
  } catch (e) {
    rmSync(tmp, { force: true });
    return `couldn't record ${real} trusted in ${state}: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * The plan's name in the account's state file (DIR its folder, absolute or `~/…`; null for Claude
 * Code's default): the rate-limit tier, else the organization's type; null when the file or both are
 * missing. A folder that is `~/.claude` is the default account, whose file is in ENV's HOME.
 */
export function planOf(dir: string | null | undefined, env: Env = process.env): string | null {
  const built: Env = { ...env };
  const path = dir?.startsWith("~/") ? join(env.HOME || homedir(), dir.slice(2)) : dir;
  if (path) built[CLAUDE_DIR] = path;
  else delete built[CLAUDE_DIR];
  if (claudeAccount(built) === null) delete built[CLAUDE_DIR];
  let o;
  try {
    o = JSON.parse(readFileSync(claudeState(built), "utf8"))?.oauthAccount;
  } catch {
    // fallback: no state file, or one cut short: the plan is unknown
    return null;
  }
  return [o?.organizationRateLimitTier, o?.organizationType].find((v) => typeof v === "string" && v) ?? null;
}
