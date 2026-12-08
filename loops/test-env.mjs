// The tests' own environment, built from the one they inherit: the core's test
// setup (test-setup.mjs) runs it before any test. A shell that a risa command or a
// session set up carries that session's config and state (every session has
// RISA_CONFIG); none of it is a test's. This is the only place that knows the list.
import { dirname, join } from "node:path";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";

/**
 * The Claude state file (.claude.json) every test reads in place of the machine's own
 * (host.mjs claudeState, as RISA_CLAUDE_CONFIG): a path that never exists, so no plan
 * (drain.mjs planOf: today's 95% line) and no trusted folders, whatever the developer's
 * subscription. A test that reads a temp folder's .claude.json unsets it or sets its own.
 */
export const NO_CLAUDE_STATE = join(dirname(FIXTURE_CONFIG), "no-claude-state", ".claude.json");

/**
 * The tailscale binary every test runs in place of the machine's (service-serve.mjs, as
 * RISA_TAILSCALE): a path that never exists, so a services status reads no real serve
 * config. A test that needs one sets its own stub.
 */
export const NO_TAILSCALE = join(dirname(FIXTURE_CONFIG), "no-tailscale", "tailscale");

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
  // A check's or a tooling job's capped mark (prd.sh, job.mjs): a test's over-cap
  // check-hook.sh run would touch the caller's, and its pass would read as capped.
  "RISA_CHECK_CAPPED",
  // The check's list of test files to run (check-hook.sh --files): a test's run would overwrite it.
  "RISA_CHECK_FILES_LIST",
  "RISA_MAIN",
  "RISA_DISPATCH_MAIN",
  "RISA_CONFIG_FOUND",
  "CLAUDECODE",
  // The session's Claude account folder: a test that needs one sets its own (RISA-1076).
  "CLAUDE_CONFIG_DIR",
];
/** A session's state variables, by prefix: the usage watch's and Claude Code's own. */
export const SESSION_PREFIXES = ["RISA_USAGE_", "CLAUDE_CODE_"];

/**
 * The tests' environment from ENV (a new object; ENV is untouched): RISA_CONFIG is the
 * fixture project's unless RISA_TEST_CONFIG names another, never an inherited one; no
 * machine config; no Claude state file (NO_CLAUDE_STATE), so no account's plan; no `risa`
 * link (link-check.mjs's RISA_BIN_LINK empty), never the machine's ~/.local/bin; no
 * services file (service-config.mjs's RISA_SERVICES_CONFIG empty), never the machine's
 * ~/.risa/services.json, whatever the shell held: a test that needs one passes its own
 * path in its child's env (RISA-1364); no hub (machine.mjs hubUrlOf's RISA_HUB_URL empty:
 * none), never the machine's, so a fixture's ledger rows reach no real hub: a test that needs
 * one sets its own in its child's env (RISA-1617); no tailscale (NO_TAILSCALE); none of a
 * session's state variables. With `inboxStore`, RISA_INBOX_STORE is that folder (a temp one:
 * test-setup.mjs), never an inherited one, so no test clones into the machine's
 * ~/.risa/inbox-store (inbox-store.mjs storeRoot); without it, an inherited value is dropped
 * (RISA-2184). A test that wants its own store sets its own. Everything else passes through.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ inboxStore?: string }} [options]
 */
export function hermeticEnv(env, { inboxStore } = {}) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if (SESSION_VARS.includes(name)) continue;
    if (SESSION_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (name === "RISA_INBOX_STORE") continue;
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
  return out;
}
