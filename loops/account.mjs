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
// requires it when first used, and the CLI imports the rest (drain.mjs's planOf and
// drainSettings among them, injected into accountStatus).
//
//   node account.mjs [status] [--json]   each account (the current one marked), its plan
//                                        and drain line, its merged usage reading, and each
//                                        repo pinned by its own claudeConfigDir
//   node account.mjs setup <name>        link backup account NAME's folder to the main
//                                        one's shared entries (account-links.mjs); prints
//                                        every row that isn't already linked
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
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
 * `status`'s facts: each account, the current one, and the repos pinned to a folder. An
 * account's drain line is the one the gates enforce (DRAINSETTINGS with ENV and its plan:
 * RISA_USAGE_DRAIN over the plan's, capped at the stop line), and `drainWhy` names it.
 * @param {{ machine: import("./machine.mjs").Machine | null, env?: Record<string, string | undefined>,
 *   usage: (account: string | null) => any,
 *   planOf: (account: string | null) => { key: string, label: string } | null,
 *   drainSettings: (env: Record<string, string | undefined>, plan: { key: string, label: string } | null) =>
 *     { drain: number, line: string | null } }} facts USAGE: an account's merged reading
 *   (usage.mjs readUsage); PLANOF and DRAINSETTINGS: drain.mjs's (the CLI loads them)
 */
export function accountStatus({ machine, env = process.env, usage, planOf, drainSettings }) {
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
      const plan = planOf(key);
      const { drain, line } = drainSettings(env, plan);
      return {
        name: a.name,
        dir: a.dir,
        account: key,
        current: a.name === current?.name,
        plan,
        drainLine: drain,
        drainWhy: line,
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
    // "Max 5x: drain line 95%"; an override or an unknown plan after the plan's name.
    const label = a.plan?.label ?? "plan unknown";
    const why = a.drainWhy ?? `drain line ${a.drainLine}%`;
    const plan = why.startsWith(`${label}:`) ? why : `${label}, ${why}`;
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

/**
 * `setup <name>`: link the backup's missing shared entries and print every row that
 * isn't already linked; exit 2 on a refusal (no accounts, an unknown name, the main
 * account, a backup folder that isn't there).
 * @param {import("./machine.mjs").Machine | null} machine @param {string} name
 */
async function setupAccount(machine, name) {
  const { applyLinks, backupPlan, rowLine } = await import("./account-links.mjs");
  const p = backupPlan(machine, name);
  if ("error" in p) {
    console.error(`account setup: ${p.error}`);
    process.exit(2);
  }
  if (!existsSync(p.backup)) {
    console.error(
      `account setup: ${name}'s folder ${p.backup} isn't there; sign in on it first (CLAUDE_CONFIG_DIR=${p.backup} claude)`,
    );
    process.exit(2);
  }
  applyLinks(p.plan);
  const shown = p.plan.filter((r) => r.action !== "linked");
  const linked = p.plan.length - shown.length;
  const lines = [`${name}: ${p.backup}, shared with the main account's ${p.main}`, ...shown.map(rowLine)];
  if (linked) lines.push(`(${linked} already linked)`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

/** The CLI: `status` (the default), as text or --json; `setup <name>`. */
async function main() {
  const args = process.argv.slice(2);
  const verb = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  const { toolCmd } = await import("./config.mjs");
  const setup = verb === "setup" && args.length === 2 && !args[1].startsWith("--");
  if (!setup && (verb !== "status" || args.some((a) => !["status", "--json"].includes(a)))) {
    console.error(`usage: ${toolCmd.prd} account [status] [--json] | account setup <name>`);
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
  if (setup) return setupAccount(machine, args[1]);
  const { readUsage, statusLine, staleMsOf, usageDirOf } = await import("./usage.mjs");
  const { planOf, drainSettings } = await import("./drain.mjs");
  const now = Date.now();
  const dir = usageDirOf();
  const s = accountStatus({
    machine,
    usage: (account) => readUsage(dir, { now, account }),
    planOf: (account) => planOf(account, process.env),
    drainSettings,
  });
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  else process.stdout.write(statusText(s, (u) => statusLine(u, { now, staleMs: staleMsOf() })));
}

// No top-level await: host.mjs loads this module with require.
if (isMain(import.meta.url)) void main();
