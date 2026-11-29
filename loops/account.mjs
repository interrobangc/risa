// The Claude accounts a machine's sessions open on: the machine config's `accounts`
// (machine.mjs: at least two `{ name, dir }`, the first the main one) and which one is
// current. The host layer's folder choice (host.mjs claudeChoiceFor) takes the current
// account's folder after a repo's own pin; with no `accounts` nothing here applies.
//
// The current account: the state file ~/.risa/account.json (RISA_ACCOUNT_STATE; empty:
// none) holds { account, from, at, why, auto }, written atomically (a temp file renamed
// in). Missing, or naming an account no longer listed: the first account.
//
// An account's folder goes through host.mjs accountKey: Claude Code's default folder
// (~/.claude) is the default account (CLAUDE_CONFIG_DIR unset, readings with no
// `account`).
//
// host.mjs requires this module (synchronously) while it may itself be running as the
// CLI, so nothing here imports host.mjs, or a module that does, at load: `hostLayer`
// requires it when first used, and the CLI imports the rest.
//
//   node account.mjs [status] [--json]   each account (the current one marked), its plan
//                                        and drain line, its merged usage reading, and each
//                                        repo pinned by its own claudeConfigDir
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MACHINE_DIR, MachineConfigError, accountsOf, loadMachineConfig } from "./machine.mjs";

const require = createRequire(import.meta.url);
/** @returns {typeof import("./host.mjs")} the host layer, loaded when first used */
const hostLayer = () => require("./host.mjs");

/** The state file's name, beside the machine config. */
export const ACCOUNT_STATE_NAME = "account.json";

/**
 * @typedef {import("./machine.mjs").MachineAccount} Account
 * @typedef {{ account: string, from?: string | null, at?: string, why?: string, auto?: boolean }} AccountState
 */

/**
 * Where the state file is, or null when RISA_ACCOUNT_STATE is set empty (none).
 * @param {Record<string, string | undefined>} [env]
 */
export function accountStatePath(env = process.env) {
  if (env.RISA_ACCOUNT_STATE !== undefined)
    return env.RISA_ACCOUNT_STATE ? resolve(env.RISA_ACCOUNT_STATE) : null;
  return join(env.HOME || homedir(), MACHINE_DIR, ACCOUNT_STATE_NAME);
}

/**
 * The state file's contents, or null when there is none or it isn't a state.
 * @param {string | null} file
 * @returns {AccountState | null}
 */
export function readAccountState(file) {
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return s && typeof s === "object" && typeof s.account === "string" ? s : null;
  } catch {
    return null;
  }
}

/**
 * Write STATE to FILE: a temp file beside it, renamed in.
 * @param {string} file @param {AccountState} state
 */
export function writeAccountState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * The current account: the state's when ACCOUNTS lists it, else the first; null with no
 * accounts. Pure.
 * @param {Account[]} accounts @param {AccountState | null} state
 * @returns {Account | null}
 */
export const currentAccount = (accounts, state) =>
  accounts.find((a) => a.name === state?.account) ?? accounts[0] ?? null;

/**
 * The current account of MACHINE, its state file read now (host.mjs claudeChoiceFor's).
 * @param {import("./machine.mjs").Machine | null} machine
 */
export const currentAccountOf = (machine, env = process.env) =>
  currentAccount(accountsOf(machine), readAccountState(accountStatePath(env)));

/**
 * An account's plan from its .claude.json (host.mjs claudeState), raw
 * (`organizationRateLimitTier`, else `organizationType`), for status while drain.mjs
 * has no planOf; null on any miss.
 * @param {string | null} key accountKey's
 */
function rawPlanOf(key) {
  try {
    const o = JSON.parse(
      readFileSync(hostLayer().claudeState(key ? { CLAUDE_CONFIG_DIR: key } : {}), "utf8"),
    );
    const plan = o?.oauthAccount?.organizationRateLimitTier ?? o?.oauthAccount?.organizationType;
    return typeof plan === "string" ? { key: plan, label: plan } : null;
  } catch {
    return null;
  }
}

/**
 * `status`'s facts: each account, the current one, and the repos pinned to a folder.
 * @param {{ machine: import("./machine.mjs").Machine | null, env?: Record<string, string | undefined>,
 *   usage: (account: string | null) => any, planOf?: (account: string | null) => any,
 *   drainLineFor?: (plan: any) => number | null }} facts USAGE: an account's merged reading
 *   (usage.mjs readUsage); PLANOF and DRAINLINEFOR: drain.mjs's, when it has them
 */
export function accountStatus({ machine, env = process.env, usage, planOf, drainLineFor }) {
  const accounts = accountsOf(machine);
  const file = accountStatePath(env);
  const state = readAccountState(file);
  const current = currentAccount(accounts, state);
  return {
    machine: machine?.path ?? null,
    stateFile: file,
    state,
    current: current?.name ?? null,
    accounts: accounts.map((a) => {
      const key = hostLayer().accountKey(a.dir, env);
      const plan = planOf ? planOf(key) : rawPlanOf(key);
      return {
        name: a.name,
        dir: a.dir,
        account: key,
        current: a.name === current?.name,
        plan,
        drainLine: plan && drainLineFor ? drainLineFor(plan) : null,
        usage: usage(key),
      };
    }),
    pinned: (machine?.repos ?? [])
      .filter((r) => r.claudeConfigDir)
      .map((r) => ({ path: r.path, claudeConfigDir: r.claudeConfigDir })),
  };
}

/**
 * `status`'s lines. Pure.
 * @param {ReturnType<typeof accountStatus>} s
 * @param {(u: any) => string} usageLine an account's merged reading in words
 */
export function statusText(s, usageLine) {
  if (!s.accounts.length)
    return `No accounts: ${s.machine ?? "the machine config"} names none (its "accounts" key), so sessions open on the folder each repo or risa.json names.\n`;
  const lines = [`Accounts (current: ${s.current}; ${s.stateFile ?? "no state file"}):`];
  for (const a of s.accounts) {
    const plan = a.plan
      ? `${a.plan.label}${a.drainLine == null ? "" : `: drain line ${a.drainLine}%`}`
      : "plan unknown";
    lines.push(`${a.current ? "*" : " "} ${a.name}  ${a.dir}  ${plan}`, `    ${usageLine(a.usage)}`);
  }
  if (s.pinned.length) {
    lines.push("Pinned repos (their own claudeConfigDir, above the current account):");
    for (const p of s.pinned) {
      const c = p.claudeConfigDir;
      const dirs =
        typeof c === "string"
          ? c
          : Object.entries(c ?? {})
              .map(([r, d]) => `${r}: ${d}`)
              .join(", ");
      lines.push(`  ${p.path}  ${dirs}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The CLI: `status` (the default), as text or --json. */
async function main() {
  const args = process.argv.slice(2);
  const verb = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  const { toolCmd } = await import("./config.mjs");
  if (verb !== "status" || args.some((a) => !["status", "--json"].includes(a))) {
    console.error(`usage: ${toolCmd.prd} account [status] [--json]`);
    process.exit(2);
  }
  let machine;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    process.exit(2);
  }
  const { readUsage, statusLine, staleMsOf, usageDirOf } = await import("./usage.mjs");
  const drain = /** @type {any} */ (await import("./drain.mjs"));
  const now = Date.now();
  const dir = usageDirOf();
  const s = accountStatus({
    machine,
    usage: (account) => readUsage(dir, { now, account }),
    planOf: typeof drain.planOf === "function" ? (account) => drain.planOf(account, process.env) : undefined,
    drainLineFor: typeof drain.drainLineFor === "function" ? drain.drainLineFor : undefined,
  });
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  else process.stdout.write(statusText(s, (u) => statusLine(u, { now, staleMs: staleMsOf() })));
}

// No top-level await: host.mjs loads this module with require.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) void main();
