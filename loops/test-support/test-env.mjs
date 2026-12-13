// The tests' own environment, built from the one they inherit: the core's test
// setup (test-setup.mjs) runs it before any test. A shell that a risa command or a
// session set up carries that session's config and state (every session has
// RISA_CONFIG); none of it is a test's. This is the only place that knows the list.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { GIT_IDENTITY } from "./git-init.mjs";

/**
 * The Claude state file (.claude.json) every test reads in place of the machine's own
 * (host.mjs claudeState, as RISA_CLAUDE_CONFIG): a path that never exists, so no plan
 * (dispatch/drain-core.mjs planOf: today's 95% line) and no trusted folders, whatever the developer's
 * subscription. A test that reads a temp folder's .claude.json unsets it or sets its own.
 */
export const NO_CLAUDE_STATE = join(dirname(FIXTURE_CONFIG), "no-claude-state", ".claude.json");

/**
 * The tailscale binary every test runs in place of the machine's (config/service-serve.ts, as
 * RISA_TAILSCALE): a path that never exists, so a services status reads no real serve
 * config. A test that needs one sets its own stub.
 */
export const NO_TAILSCALE = join(dirname(FIXTURE_CONFIG), "no-tailscale", "tailscale");

/**
 * The main checkout's folder under a test home (hermeticEnv's `main: true`): a path no real
 * checkout is at (RISA-3656).
 */
export const MAIN_IN_HOME = "no-main";

/** A session's state variables, by name: none reaches a test. */
export const SESSION_VARS = [
  "RISA_SESSION",
  "RISA_SESSION_PID",
  "RISA_SESSION_NAME",
  "RISA_SESSIONS_DIR",
  "RISA_ASKS_DIR",
  "RISA_NOTICES_DIR",
  "RISA_REQUESTS_DIR",
  "RISA_LANDING_DIR",
  "RISA_SKEPTIC_DIR",
  "RISA_CONTEXT_HOOK",
  "RISA_RUN_LOG",
  "RISA_CHECK_LOG",
  // A check's or a tooling job's capped mark (prd.sh, dispatch/job.mjs): a test's over-cap
  // check-hook.sh run would touch the caller's, and its pass would read as capped.
  "RISA_CHECK_CAPPED",
  "RISA_MAIN",
  "RISA_DISPATCH_MAIN",
  "RISA_CONFIG_FOUND",
  "CLAUDECODE",
  // The session's Claude account folder: a test that needs one sets its own (RISA-1076).
  "CLAUDE_CONFIG_DIR",
];
/**
 * Git's repository variables, set by `git bisect run` or a git hook: with any of them, every
 * fixture's git runs against the caller's repository, not its own temp repo (RISA-3564).
 */
export const GIT_REPO_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
];

/**
 * A job's variables (dispatch/job.mjs, set by the job runner for a check run as a job): a
 * test's CLI child would read the caller's job store (RISA-3572).
 */
export const JOB_VARS = ["RISA_JOBS_DIR", "RISA_JOB_ID"];

/**
 * Deletes, in place, the variables no test may inherit whatever its env: GIT_REPO_VARS and
 * JOB_VARS. The global setup (test-global-setup.mjs) runs it before anything spawns.
 * @param {Record<string, string | undefined>} env
 */
export function dropCallerRepoVars(env) {
  for (const name of [...GIT_REPO_VARS, ...JOB_VARS]) delete env[name];
}

/** A session's state variables, by prefix: the usage watch's and Claude Code's own. */
export const SESSION_PREFIXES = ["RISA_USAGE_", "CLAUDE_CODE_"];

/**
 * Git's global config under a test home (hermeticEnv's `home`, as GIT_CONFIG_GLOBAL), never
 * the machine's ~/.gitconfig: `user.useConfigOnly`, so git never guesses an identity from the
 * account's name and host as macOS git does, and no identity but the fixture's
 * (GIT_IDENTITY) with `gitIdentity`, as CI's own global config names one (RISA-2478).
 */
export const GIT_CONFIG_IN_HOME = ".gitconfig";

/**
 * The git global config file under HOME (GIT_CONFIG_IN_HOME), written once if missing.
 * @param {string} home
 * @param {boolean} identity
 */
function gitConfigIn(home, identity) {
  const file = join(home, GIT_CONFIG_IN_HOME);
  if (!existsSync(file)) {
    const named = identity
      ? `\tname = ${GIT_IDENTITY.GIT_AUTHOR_NAME}\n\temail = ${GIT_IDENTITY.GIT_AUTHOR_EMAIL}\n`
      : "";
    mkdirSync(home, { recursive: true });
    writeFileSync(file, `[user]\n\tuseConfigOnly = true\n${named}`);
  }
  return file;
}

/**
 * The tests' environment from ENV (a new object; ENV is untouched): RISA_CONFIG is the
 * fixture project's unless RISA_TEST_CONFIG names another, never an inherited one; no
 * machine config; no Claude state file (NO_CLAUDE_STATE), so no account's plan; no `risa`
 * link (landing/link-check.mjs's RISA_BIN_LINK empty), never the machine's ~/.local/bin; no
 * services file (config/service-config.ts's RISA_SERVICES_CONFIG empty), never the machine's
 * ~/.risa/services.json, whatever the shell held: a test that needs one passes its own
 * path in its child's env (RISA-1364); no hub (machine.mjs hubUrlOf's RISA_HUB_URL empty:
 * none), never the machine's, so a fixture's ledger rows reach no real hub: a test that needs
 * one sets its own in its child's env (RISA-1617); no tailscale (NO_TAILSCALE); none of a
 * session's state variables. With `inboxStore`, RISA_INBOX_STORE is that folder (a temp one:
 * test-setup.mjs), never an inherited one, so no test clones into the machine's
 * ~/.risa/inbox-store (inbox-store.mjs storeRoot); without it, an inherited value is dropped
 * (RISA-2184). A test that wants its own store sets its own. No git repository variable
 * (GIT_REPO_VARS) and no job's (JOB_VARS). With `home`, RISA_TEST_HOME is that folder (a
 * temp one: test-setup.mjs): with HOME still the account's own, store/live-backend.mjs
 * cacheDir (the outbox, the hub outage state and its marks) is under it, never the machine's
 * ~/.risa; without it, an inherited value is dropped. An inherited RISA_MAIN is dropped too;
 * with `main`, RISA_MAIN is that folder, or with `main: true` MAIN_IN_HOME under `home` (a
 * test home, else the OS temp folder): never a real checkout, so a test that unsets
 * RISA_SESSIONS_DIR reads its own tree's sessions folder (sessions.mjs defaultDir), not the
 * real main checkout's through `git worktree list` (RISA-3656). The core's test setup arms it
 * (RISA-3665): a fixture that copies loops/ into a temp repo names its own main in its child's
 * env. With `home`, git reads no machine config: GIT_CONFIG_GLOBAL is GIT_CONFIG_IN_HOME under
 * it and GIT_CONFIG_NOSYSTEM is 1, so no test's git gets the developer's identity, guessed or
 * set, whatever HOME a test gives its child; the file names no identity (a commit with none of
 * the test's own fails) unless `gitIdentity` asks for the fixture's, as the core's test setup
 * does, mirroring CI's global config. An identity in GIT_AUTHOR_* or GIT_COMMITTER_* passes
 * through (RISA-2478). Everything else passes through.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ inboxStore?: string, home?: string, main?: string | true, gitIdentity?: boolean }} [options]
 */
export function hermeticEnv(env, { inboxStore, home, main, gitIdentity = false } = {}) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if (SESSION_VARS.includes(name)) continue;
    if (SESSION_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (GIT_REPO_VARS.includes(name) || JOB_VARS.includes(name)) continue;
    if (name === "RISA_INBOX_STORE" || name === "RISA_TEST_HOME") continue;
    out[name] = value;
  }
  out.RISA_CONFIG = env.RISA_TEST_CONFIG || FIXTURE_CONFIG;
  out.RISA_MACHINE_CONFIG = "";
  out.RISA_CLAUDE_CONFIG = NO_CLAUDE_STATE;
  out.RISA_BIN_LINK = "";
  out.RISA_SERVICES_CONFIG = "";
  out.RISA_HUB_URL = "";
  out.RISA_TAILSCALE = NO_TAILSCALE;
  if (inboxStore) out.RISA_INBOX_STORE = inboxStore;
  if (home) {
    out.RISA_TEST_HOME = home;
    out.GIT_CONFIG_GLOBAL = gitConfigIn(home, gitIdentity);
    out.GIT_CONFIG_NOSYSTEM = "1";
  }
  if (main === true) out.RISA_MAIN = join(home || tmpdir(), MAIN_IN_HOME);
  else if (main) out.RISA_MAIN = main;
  return out;
}
