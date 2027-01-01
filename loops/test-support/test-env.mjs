// The tests' own environment, built from the one they inherit: the core's test
// setup (test-setup.mjs) runs it before any test. A shell that a risa command or a
// session set up carries that session's config and state (every session has
// RISA_CONFIG); none of it is a test's. This is the only place that knows the list.
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { GIT_IDENTITY } from "./git-init.mjs";

/**
 * The Claude state file (.claude.json) every test reads in place of the machine's own
 * (claudeState, as RISA_CLAUDE_CONFIG): a path that never exists, so no plan
 * (scheduling/drain-facts.ts planOf: today's 95% line) and no trusted folders, whatever the developer's
 * subscription. A test that reads a temp folder's .claude.json unsets it or sets its own.
 */
export const NO_CLAUDE_STATE = join(dirname(FIXTURE_CONFIG), "no-claude-state", ".claude.json");

/**
 * The tailscale binary every test runs in place of the machine's (jobs/service-serve.ts and config/tailnet.ts, as
 * RISA_TAILSCALE): a path that never exists, so a services status reads no real serve
 * config. A test that needs one sets its own stub.
 */
export const NO_TAILSCALE = join(dirname(FIXTURE_CONFIG), "no-tailscale", "tailscale");

/**
 * The main checkout's folder under a test home (hermeticEnv's `main: true`): a path no real
 * checkout is at (RISA-3656).
 */
export const MAIN_IN_HOME = "no-main";

/**
 * The checkout the tests run from (hermeticEnv's and childEnv's RISA_TEST_TOOL_ROOT): config.ts
 * configPath refuses its own config to a child of its tool with no RISA_CONFIG (RISA-4212).
 */
export const TEST_TOOL_ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

/** A session's state variables, by name: none reaches a test. */
export const SESSION_VARS = [
  "RISA_SESSION",
  "RISA_SESSION_PID",
  "RISA_SESSION_ID",
  "RISA_SESSION_NAME",
  "RISA_SESSIONS_DIR",
  "RISA_ASKS_DIR",
  "RISA_NOTICES_DIR",
  "RISA_REQUESTS_DIR",
  "RISA_LANDING_DIR",
  "RISA_LANDING_BRANCH",
  "RISA_LANDING_TREE",
  "RISA_SKEPTIC_DIR",
  "RISA_CONTEXT_HOOK",
  "RISA_RUN_LOG",
  "RISA_CHECK_LOG",
  // A check's or a tooling job's capped mark (prd.sh, jobs/runner.ts): a test's over-cap
  // check-hook.sh run would touch the caller's, and its pass would read as capped.
  "RISA_CHECK_CAPPED",
  "RISA_MAIN",
  "RISA_DISPATCH_MAIN",
  "RISA_CONFIG_FOUND",
  "CLAUDECODE",
  // The session's Claude account folder: a test that needs one sets its own (RISA-1076).
  "CLAUDE_CONFIG_DIR",
  // The session's compile cache (bin/risa): every throwaway repo's copy of a module would
  // add an entry to it; a test file that wants one makes its own (compile-cache.ts) (RISA-3915).
  // RISA_TEST_COMPILE_CACHE names the one the tests share instead (CI's per-run folder, RISA-3997).
  "NODE_COMPILE_CACHE",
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
  // Not a repository's: a machine whose new repositories keep their refs in a table, where the fixtures read files (RISA-5967).
  "GIT_DEFAULT_REF_FORMAT",
];

/**
 * A job's variables (jobs/runner.ts, set by the job runner for a check run as a job): a
 * test's CLI child would read the caller's job store (RISA-3572).
 */
export const JOB_VARS = ["RISA_JOBS_DIR", "RISA_JOB_ID"];

/**
 * A Claude Code background session's variables (its job folder and claude's pid): under them, a
 * test's bare `end` stops the session running the tests through `claude stop` (RISA-4249).
 */
export const CLAUDE_SESSION_VARS = ["CLAUDE_JOB_DIR", "CLAUDE_PID"];

/**
 * A running check's variables (check-run.sh's state folder and counts file, lease.sh run's
 * held lease and its queued mark), which a check hands its tests: with them, a test's queued
 * lease take beats into the outer check's lease-wait file, so the check's wait line names
 * the test's lease kinds and its budget and silence limit leave that time out (RISA-3678),
 * and a test's check-hook.sh would give back the outer check's lease. Then its file list,
 * steps and gate (commands/arms-checkout.ts leaseRun, check-run.sh's gate, lease.sh run's short
 * bound, shared/lib.sh's load gate) and the knobs of the same names: a fixture's check-run.sh
 * would hand the outer check's short file list to its load gate as RISA_CHECK_GATE_LIST, and
 * the gate would skip its wait (RISA-3961, RISA-3969).
 */
export const CHECK_VARS = [
  "RISA_CHECK_STATE",
  "RISA_CHECK_COUNTS",
  "RISA_LEASE_HELD",
  "RISA_LEASE_RUN",
  "RISA_LEASE_QUEUED",
  // Where its leases are: a test that names no folder gets its fixture's, not the caller's (RISA-5846).
  "RISA_LEASE_ROOT",
  "RISA_CHECK_STEPS",
  "RISA_CHECK_FILES",
  "RISA_CHECK_FILES_LIST",
  "RISA_CHECK_FILES_RUN",
  "RISA_CHECK_FILES_ALL",
  "RISA_CHECK_FILES_SHOWN",
  "RISA_CHECK_BUDGET_DONE",
  "RISA_CHECK_BUDGET_LOAD",
  "RISA_CHECK_BUDGET_FLOOR",
  "RISA_CHECK_GATE",
  "RISA_CHECK_GATE_LIST",
  "RISA_CHECK_GATE_START",
  "RISA_LOAD_CHECK_EXPECT",
  "RISA_LOAD_CHECK_SHORT",
  "RISA_LOAD_CHECK_LIST",
];

/**
 * Deletes, in place, the variables no test may inherit whatever its env: GIT_REPO_VARS,
 * JOB_VARS, CHECK_VARS and CLAUDE_SESSION_VARS, so a test file that spreads process.env (lease.test.mjs's
 * fixture env) never hands an outer check's state to its lease takes (RISA-3610). The
 * global setup (test-global-setup.mjs) runs it before anything spawns; a test that needs
 * a check's state sets its own.
 * @param {Record<string, string | undefined>} env
 */
export function dropCallerRepoVars(env) {
  for (const name of [...GIT_REPO_VARS, ...JOB_VARS, ...CHECK_VARS, ...CLAUDE_SESSION_VARS]) delete env[name];
}

/**
 * The agent CLIs no test may reach on the machine's own PATH: CI has none, so a test that
 * spawns one with no stub passed locally and failed in CI with `spawnSync claude ENOENT`
 * (RISA-4106). A test that needs one stubs it (RISA_CLAUDE_BIN, or a stub dir it puts on PATH).
 */
export const REAL_CLIS = ["claude", "codex"];

/** Whether FILE is an executable file (a link followed). */
function executable(file) {
  try {
    const s = statSync(file);
    return s.isFile() && (s.mode & 0o111) !== 0;
  } catch {
    // fallback: no such file (or unreadable) is no CLI.
    return false;
  }
}

/**
 * Takes, in place, the real agent CLIs (REAL_CLIS) out of ENV's PATH and drops its
 * RISA_CLAUDE_BIN, so the tests see what CI sees. Each PATH dir holding one is dropped; with
 * SHADOW (a new empty folder), one that holds anything else gives way to a folder under it of
 * links to its other entries, so a codex installed beside node (an nvm global) or git (a
 * Homebrew bin) takes none of them with it. The global setup (test-global-setup.mjs) runs it
 * before the workers start, so a test's own stub dir, put on PATH later, is never dropped.
 * Returns the dirs dropped.
 * @param {Record<string, string | undefined>} env
 * @param {string} [shadow]
 */
export function dropRealClis(env, shadow) {
  delete env.RISA_CLAUDE_BIN;
  const dropped = [];
  const kept = [];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir || !REAL_CLIS.some((name) => executable(join(dir, name)))) {
      kept.push(dir);
      continue;
    }
    dropped.push(dir);
    if (!shadow) continue;
    let names = [];
    try {
      names = readdirSync(dir).filter((name) => !REAL_CLIS.includes(name));
    } catch {
      // fallback: an unreadable dir is dropped whole.
    }
    if (!names.length) continue;
    const stand = join(shadow, String(dropped.length));
    mkdirSync(stand);
    for (const name of names) symlinkSync(join(dir, name), join(stand, name));
    kept.push(stand);
  }
  env.PATH = kept.join(delimiter);
  return dropped;
}

/** A session's state variables, by prefix: the usage watch's and Claude Code's own. */
export const SESSION_PREFIXES = ["RISA_USAGE_", "CLAUDE_CODE_"];

/**
 * Git's global config under a test home (hermeticEnv's `home`, as GIT_CONFIG_GLOBAL), never
 * the machine's ~/.gitconfig: `user.useConfigOnly`, so git never guesses an identity from the
 * account's name and host as macOS git does, no upkeep (NO_UPKEEP), and no identity but the fixture's
 * (GIT_IDENTITY) with `gitIdentity`, as CI's own global config names one (RISA-2478).
 */
export const GIT_CONFIG_IN_HOME = ".gitconfig";

/**
 * No auto gc or maintenance in a throwaway repo: git starts one after every commit, merge, fetch and
 * push, about a third of a commit's CPU, and a detached one can outlive its test.
 */
const NO_UPKEEP = "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautoGC = false\n";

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
    writeFileSync(file, `[user]\n\tuseConfigOnly = true\n${named}${NO_UPKEEP}`);
  }
  return file;
}

/**
 * The tests' environment from ENV (a new object; ENV is untouched): RISA_CONFIG is the
 * fixture project's unless RISA_TEST_CONFIG names another, never an inherited one; no
 * machine config; no Claude state file (NO_CLAUDE_STATE), so no account's plan; no `risa`
 * link (fleet/link-check.ts's RISA_BIN_LINK empty), never the machine's ~/.local/bin; no
 * services file (jobs/service-config.ts's RISA_SERVICES_CONFIG empty), never the machine's
 * ~/.risa/services.json, whatever the shell held: a test that needs one passes its own
 * path in its child's env (RISA-1364); no hub (machine.ts hubUrlOf's RISA_HUB_URL empty:
 * none), never the machine's, so a fixture's ledger rows reach no real hub: a test that needs
 * one sets its own in its child's env (RISA-1617); no login check (RISA_LOGIN_CHECK off: never the
 * machine's claude or codex, RISA-4269); no message watcher a session hook starts (RISA_WATCH_START
 * off, watch-start.ts: a test's live record would keep one up past the test); nothing looked for of what
 * the machine offers (RISA_MACHINE_PROBE off: config/machine-needs.ts); no tailscale (NO_TAILSCALE); RISA_TEST_TOOL_ROOT
 * the checkout's root (TEST_TOOL_ROOT), so a child of its tool with no RISA_CONFIG throws rather
 * than read the checkout's own config (config.ts configPath, RISA-4212); none of a
 * session's state variables, nor a running check's (CHECK_VARS). With `inboxStore`, RISA_INBOX_STORE is that folder (a temp one:
 * test-setup.mjs), never an inherited one, so no test clones into the machine's
 * ~/.risa/inbox-store (private-store-write.ts storeRoot); without it, an inherited value is dropped
 * (RISA-2184). A test that wants its own store sets its own. No git repository variable
 * (GIT_REPO_VARS), no job's (JOB_VARS) and no background session's (CLAUDE_SESSION_VARS). With `home`, RISA_TEST_HOME is that folder (a
 * temp one: test-setup.mjs): with HOME still the account's own, store/live-backend.ts
 * cacheDir (the outbox, the hub outage state and its marks) is under it, never the machine's
 * ~/.risa; without it, an inherited value is dropped. An inherited RISA_MAIN is dropped too;
 * with `main`, RISA_MAIN is that folder, or with `main: true` MAIN_IN_HOME under `home` (a
 * test home, else the OS temp folder): never a real checkout, so a test that unsets
 * RISA_SESSIONS_DIR reads its own tree's sessions folder (record.ts defaultDir), not the
 * real main checkout's through `git worktree list` (RISA-3656). The core's test setup arms it
 * (RISA-3665): a fixture that copies loops/ into a temp repo names its own main in its child's
 * env. With `home`, git reads no machine config: GIT_CONFIG_GLOBAL is GIT_CONFIG_IN_HOME under
 * it and GIT_CONFIG_NOSYSTEM is 1, so no test's git gets the developer's identity, guessed or
 * set, whatever HOME a test gives its child; the file names no identity (a commit with none of
 * the test's own fails) unless `gitIdentity` asks for the fixture's, as the core's test setup
 * does, mirroring CI's global config. An identity in GIT_AUTHOR_* or GIT_COMMITTER_* passes
 * through (RISA-2478). No inherited NODE_COMPILE_CACHE (a session's own, RISA-3915): with
 * RISA_TEST_COMPILE_CACHE, NODE_COMPILE_CACHE is that folder, the one cache the tests' node
 * starts share (CI's per-run folder, RISA-3997). Everything else passes through.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ inboxStore?: string, home?: string, main?: string | true, gitIdentity?: boolean }} [options]
 */
export function hermeticEnv(env, { inboxStore, home, main, gitIdentity = false } = {}) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if (SESSION_VARS.includes(name)) continue;
    if (SESSION_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (
      GIT_REPO_VARS.includes(name) ||
      JOB_VARS.includes(name) ||
      CHECK_VARS.includes(name) ||
      CLAUDE_SESSION_VARS.includes(name)
    )
      continue;
    if (name === "RISA_INBOX_STORE" || name === "RISA_TEST_HOME") continue;
    out[name] = value;
  }
  out.RISA_CONFIG = env.RISA_TEST_CONFIG || FIXTURE_CONFIG;
  out.RISA_MACHINE_CONFIG = "";
  out.RISA_CLAUDE_CONFIG = NO_CLAUDE_STATE;
  out.RISA_BIN_LINK = "";
  out.RISA_SERVICES_CONFIG = "";
  out.RISA_HUB_URL = "";
  out.RISA_LOGIN_CHECK = "off";
  out.RISA_WATCH_START = "off";
  out.RISA_MACHINE_PROBE = "off";
  out.RISA_TAILSCALE = NO_TAILSCALE;
  out.RISA_TEST_TOOL_ROOT = TEST_TOOL_ROOT;
  if (inboxStore) out.RISA_INBOX_STORE = inboxStore;
  if (home) {
    out.RISA_TEST_HOME = home;
    out.GIT_CONFIG_GLOBAL = gitConfigIn(home, gitIdentity);
    out.GIT_CONFIG_NOSYSTEM = "1";
  }
  if (main === true) out.RISA_MAIN = join(home || tmpdir(), MAIN_IN_HOME);
  else if (main) out.RISA_MAIN = main;
  if (env.RISA_TEST_COMPILE_CACHE) out.NODE_COMPILE_CACHE = env.RISA_TEST_COMPILE_CACHE;
  return out;
}

/**
 * The keys a child env built from scratch takes from the tests' own (hermeticEnv's `home`):
 * without them the child's git reads HOME's gitconfig (on macOS a guessed identity, so a
 * test passes locally and fails on CI) and a send from it reaches the real ~/.risa
 * (RISA-3696, RISA-3607).
 */
export const CHILD_KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "RISA_TEST_HOME"];

/**
 * A minimal child env: NAMED's keys over the hermetic ones, CHILD_KEYS from FROM (the tests'
 * env, test-setup.mjs), no hub (RISA_HUB_URL empty), no login check (RISA_LOGIN_CHECK off), no watcher a hook starts (RISA_WATCH_START off), nothing looked for of what the machine offers (RISA_MACHINE_PROBE off)
 * and no tailscale (NO_TAILSCALE: a watchdog it runs would else load a preview unit into the machine's launchd) unless NAMED sets its own. With no HOME
 * of its own in NAMED it takes FROM's inbox store too, so the child never lists or clones into
 * the account's ~/.risa/inbox-store (RISA-2184); a HOME of its own already holds one. It
 * carries the temp root the test made its dirs under (FROM's RISA_TEST_TEMP, else the OS temp
 * folder test-temp.mjs's tempDir uses) as RISA_TEST_TEMP: the child's TMPDIR is unset, so
 * without it session.sh's stand-in claude guard (RISA-2310) measures against /tmp and refuses
 * a temp repo's records folder under a session's own TMPDIR (RISA-3983). With FROM's
 * RISA_TEST_COMPILE_CACHE, NODE_COMPILE_CACHE is that folder, as in hermeticEnv (RISA-3997); with
 * FROM's RISA_TEST_TOOL_ROOT, the child carries it, so it refuses the checkout's own config (RISA-4212); with
 * FROM's RISA_HUB_CONNECT_SECS, the hub connect's wait the setup step stretched for the load (RISA-4997). Throws
 * when FROM lacks a CHILD_KEYS key: the test setup never ran.
 * @param {Record<string, string | undefined>} named
 * @param {Record<string, string | undefined>} [from]
 * @returns {Record<string, string | undefined>}
 */
export function childEnv(named, from = process.env) {
  const missing = CHILD_KEYS.filter((name) => !from[name]);
  if (missing.length)
    throw new Error(`childEnv: the tests' env has no ${missing.join(", ")} (test-setup.mjs)`);
  /** @type {Record<string, string | undefined>} */
  const out = {
    RISA_HUB_URL: "",
    RISA_LOGIN_CHECK: "off",
    RISA_MACHINE_PROBE: "off",
    RISA_WATCH_START: "off",
    RISA_TAILSCALE: NO_TAILSCALE,
    RISA_TEST_TEMP: from.RISA_TEST_TEMP || tmpdir(),
  };
  for (const name of CHILD_KEYS) out[name] = from[name];
  if (from.RISA_TEST_COMPILE_CACHE) out.NODE_COMPILE_CACHE = from.RISA_TEST_COMPILE_CACHE;
  if (from.RISA_TEST_TOOL_ROOT) out.RISA_TEST_TOOL_ROOT = from.RISA_TEST_TOOL_ROOT;
  if (from.RISA_HUB_CONNECT_SECS) out.RISA_HUB_CONNECT_SECS = from.RISA_HUB_CONNECT_SECS;
  if (!named.HOME || named.HOME === from.HOME) out.RISA_INBOX_STORE = from.RISA_INBOX_STORE;
  return { ...out, ...named };
}

/**
 * childEnv for a child of the checkout's own tool: RISA_CONFIG is NAMED's, else FROM's (the
 * fixture project's: hermeticEnv), else FIXTURE_CONFIG, never empty, so the child reads a
 * fictional project's config, never the checkout's own risa.json, which a child with no
 * RISA_CONFIG falls back to (config.ts configPath, RISA-4212). A test whose child must find a
 * temp repo's own config passes that file as NAMED's RISA_CONFIG.
 * @param {Record<string, string | undefined>} named
 * @param {Record<string, string | undefined>} [from]
 * @returns {Record<string, string | undefined>}
 */
export function toolChildEnv(named, from = process.env) {
  const config = named.RISA_CONFIG || from.RISA_CONFIG || FIXTURE_CONFIG;
  return childEnv({ ...named, RISA_CONFIG: config }, from);
}

/**
 * The config keys for a child that finds its cwd's checkout's config: the fixture project's,
 * marked found (RISA_CONFIG_FOUND), so config.ts configPath gives way to the cwd checkout's own
 * (ownConfigElsewhere) and falls back to the fixture's, never the checkout's own risa.json, which
 * an empty RISA_CONFIG reaches from a child of the checkout's tool (RISA-4212).
 */
export const FOUND_FIXTURE = Object.freeze({
  RISA_CONFIG: FIXTURE_CONFIG,
  RISA_CONFIG_FOUND: FIXTURE_CONFIG,
});

/**
 * The index just past the bracket that closes the one at OPEN in SOURCE (its end when none does).
 * @param {string} source
 * @param {number} open
 */
function pastClose(source, open) {
  const [up, down] = source[open] === "(" ? "()" : "{}";
  let i = open + 1;
  for (let depth = 1; i < source.length && depth; i++)
    if (source[i] === up) depth++;
    else if (source[i] === down) depth--;
  return i;
}

/**
 * Where the object literals start that the expression at AT in SOURCE gives: the literal
 * itself, or what an arrow function there returns. Any other expression gives none.
 * @param {string} source
 * @param {number} at
 * @returns {number[]}
 */
function literalsAt(source, at) {
  const skip = (/** @type {number} */ i, /** @type {RegExp} */ re) =>
    i + (re.exec(source.slice(i, i + 300))?.[0].length ?? 0);
  let i = skip(at, /^\s*(async\b\s*)?/);
  if (source[i] === "{") return [i];
  const params = source[i] === "(" ? pastClose(source, i) : skip(i, /^\w+/);
  const arrow = /^\s*(:[^={;]*)?=>\s*/.exec(source.slice(params, params + 300));
  if (!arrow) {
    i = skip(i, /^[\s(]*/);
    return source[i] === "{" ? [i] : [];
  }
  i = params + arrow[0].length;
  return source[i] === "{" ? returnsIn(source, i) : literalsAt(source, i);
}

/**
 * Where the object literals start that the function body opening at OPEN in SOURCE returns.
 * @param {string} source
 * @param {number} open
 */
function returnsIn(source, open) {
  const body = source.slice(open, pastClose(source, open));
  return [...body.matchAll(/\breturn\s*\(*\s*\{/g)].map((m) => open + m.index + m[0].length - 1);
}

/**
 * The lines of SOURCE (a test file's or fixture's text) where an object literal builds a
 * child env from scratch: it names PATH and starts with no spread of another env. Such an
 * env skips the hermetic keys (CHILD_KEYS); childEnv or hermeticEnv carries them. A literal
 * is a child env when the file uses it as one: the value of an `env:` key, of a variable
 * named `env`, or of a variable or function (what it returns) that an `env` takes whole or
 * spreads first (`env: base`, `env: { ...baseEnv(), … }`, `env: f.envFor(url)`). Extras a helper merges over a full
 * env are none of these, so name such a variable `extra`, not `env` (RISA-3799).
 * @param {string} source
 * @returns {number[]}
 */
export function scratchEnvLines(source) {
  // Block comments (JSDoc casts among them) blanked, their lines kept.
  const text = source.replace(/\/\*\*?\s[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const names = new Set(["env"]);
  const takes = /\benv\s*(?::\s*[\w<>,| ]+=|[:=])\s*\(*(?:\{\s*\.\.\.)?(?:\w+\.)*([A-Za-z_]\w*)/g;
  for (const m of text.matchAll(takes)) names.add(m[1]);
  const name = `(?:${[...names].join("|")})`;
  const starts = [];
  for (const m of text.matchAll(/\benv:/g)) starts.push(...literalsAt(text, m.index + m[0].length));
  for (const m of text.matchAll(new RegExp(`\\b${name}\\s*(?::[^=;(){}]*)?=(?![=>])`, "g")))
    starts.push(...literalsAt(text, m.index + m[0].length));
  for (const m of text.matchAll(new RegExp(`\\bfunction\\s+${name}\\s*\\(`, "g"))) {
    const open = text.indexOf("{", pastClose(text, m.index + m[0].length - 1));
    if (open >= 0) starts.push(...returnsIn(text, open));
  }
  const lines = new Set();
  for (const start of starts) {
    const body = text.slice(start + 1, pastClose(text, start) - 1);
    if (/^\s*\.\.\./.test(body) || !/(^|[\s,{])PATH\s*([:,]|$)/.test(body)) continue;
    lines.add(text.slice(0, start).split("\n").length);
  }
  return [...lines].sort((a, b) => a - b);
}
