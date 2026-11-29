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
//   node account.mjs swap [<name>] [--why <text>]
//                                        make NAME current (no name: the other account with
//                                        the lowest reading, swapTarget); the sessions still
//                                        on the old one are told to hand off by the context
//                                        hook (context.mjs, handOffLine), and a rotation or a
//                                        new start opens on the new one
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { branchKinds, toolCmd } from "./config.mjs";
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
 * How used READING (an account's merged usage, usage.mjs mergeReadings) is: its fullest
 * plan window that hasn't reset by NOW, in percent; null when nothing is known.
 * @param {any} reading @param {number} now
 */
export function readingPercent(reading, now) {
  const windows = [reading?.fiveHour, reading?.sevenDay].filter(
    (w) => typeof w?.percent === "number" && !(w.resetsAt != null && w.resetsAt <= now),
  );
  return windows.length ? Math.max(...windows.map((w) => w.percent)) : null;
}

/**
 * The account a swap moves to. Pure. NAME given: that account, when listed and not the
 * current one. No name: the other account with the lowest reading (readingPercent); an
 * account with none counts as usable, as if unused (0), and a tie keeps the list's order.
 * @param {Account[]} accounts @param {Account | null} current
 * @param {Record<string, any>} readings each account's merged reading, by name
 * @param {{ name?: string | null, now: number }} opts
 * @returns {{ account: Account } | { error: string }}
 */
export function swapTarget(accounts, current, readings, { name = null, now }) {
  if (!accounts.length) return { error: "the machine config names no accounts" };
  if (name) {
    const named = accounts.find((a) => a.name === name);
    if (!named) return { error: `no account named ${name} (${accounts.map((a) => a.name).join(", ")})` };
    if (named.name === current?.name) return { error: `${name} is already the current account` };
    return { account: named };
  }
  const others = accounts
    .filter((a) => a.name !== current?.name)
    .map((a, i) => ({ a, i, p: readingPercent(readings[a.name], now) ?? 0 }))
    .sort((x, y) => x.p - y.p || x.i - y.i);
  return others.length ? { account: others[0].a } : { error: "no other account to swap to" };
}

/**
 * The line that tells a session still on account FROM that the machine moved to TO, and
 * how a session of KIND hands off; null for a kind with no hand-off here (a loop, a
 * hand-opened session). Pure but for the configured names.
 * @param {string} kind the session record's: prd, plan, backlog or inbox
 * @param {string} topic a prd's or planner's topic
 * @param {string} from @param {string} to
 * @param {{ inbox?: string }} [opts] INBOX: the inbox session's own rotate command
 *   (context.mjs inboxRotate), else plain `rotate --self`
 */
export function handOffLine(kind, topic, from, to, { inbox } = {}) {
  const prd = toolCmd.prd;
  const moved = `Account swap: the machine's Claude account moved from ${from} to ${to}, and this session still runs on ${from}. Hand off now, at the next safe point, without asking; the fresh session opens on ${to}.`;
  if (kind === "prd")
    return `${moved} Commit _Status_ as the brief (what is in hand and what's next), then run \`${prd} rotate --mid-wave --reason swap\` (plain \`${prd} rotate\` with no slice in flight). A slice still at work comes back as a --continue agent.`;
  if (kind === "plan") {
    let branch = `plan/${topic}`;
    try {
      branch = branchKinds().branch("plan", topic);
    } catch {
      /* no project config here: the default form */
    }
    return `${moved} Commit the PRD and plan as they stand on ${branch} (\`docs(${topic}): …\`), with a _Hand-over_ section at the top of the plan (what is done, decided and left), push the branch, then run \`${prd} end\` and say nothing after it.`;
  }
  if (kind === "backlog")
    return `${moved} Run \`${prd} rotate --self --brief-path\` for where to write a brief, write what's in hand, what was decided and what's next, then run \`${prd} rotate --self --brief <that file>\`. At the next pause in the talk, never in the middle of a question.`;
  if (kind === "inbox")
    return `${moved} At the next pause in the talk, never in the middle of a request, say in one line that a fresh inbox session takes over, then run \`${inbox || `${prd} rotate --self`}\` and do nothing after it.`;
  return null;
}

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

/**
 * `swap`'s lines: the move, and what follows it. Pure.
 * @param {Account} from @param {Account} to @param {string} why
 * @param {{ graceMin?: number }} [opts] the dispatcher's grace (drain.mjs swapGraceMs), in minutes
 */
export function swapText(from, to, why, { graceMin = 15 } = {}) {
  return [
    `Swapped to ${to.name} (${to.dir}) from ${from.name}: ${why}.`,
    `New sessions, and each rotation, open on ${to.name}'s folder (a repo's own claudeConfigDir still wins).`,
    `Each orchestrator, planner, backlog and inbox session still on ${from.name} is told at its next tool call, once, how to hand off.`,
    `While an orchestrator or planner the dispatcher started is still on ${from.name}, nothing new starts, is planned or reopens; one still there ${graceMin} minutes after the swap (RISA_SWAP_GRACE_MIN) is ended at a safe point (a landing first finishes) and reopened fresh on ${to.name}.`,
    `A backlog, inbox or hand-opened session is never ended: one still on ${from.name} then is named in one report.`,
    "",
  ].join("\n");
}

/** The CLI: `status` (the default), as text or --json; `setup <name>`; `swap [<name>] [--why <text>]`. */
async function main() {
  const args = process.argv.slice(2);
  const verb = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  const usage = () => {
    console.error(
      `usage: ${toolCmd.prd} account [status] [--json] | account setup <name> | account swap [<name>] [--why <text>]`,
    );
    process.exit(2);
  };
  /** @type {{ name: string | null, why: string | null }} */
  const swap = { name: null, why: null };
  if (verb === "swap") {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--why") {
        const why = args[++i]?.trim();
        if (!why) usage();
        swap.why = why ?? null;
      } else if (!args[i].startsWith("--") && !swap.name) swap.name = args[i];
      else usage();
    }
  } else if (verb === "setup") {
    if (args.length !== 2 || args[1].startsWith("--")) usage();
  } else if (verb !== "status" || args.some((a) => !["status", "--json"].includes(a))) usage();
  let machine;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    process.exit(2);
  }
  if (verb === "setup") return setupAccount(machine, args[1]);
  const { readUsage, statusLine, staleMsOf, usageDirOf } = await import("./usage.mjs");
  const now = Date.now();
  const dir = usageDirOf();
  if (verb === "swap") {
    const accounts = accountsOf(machine);
    const file = accountStatePath();
    if (!accounts.length || !file) {
      console.error(
        !file
          ? "account swap: RISA_ACCOUNT_STATE is set empty, so there is no state file to write"
          : `account swap: ${machine?.path ?? "the machine config"} names no accounts (its "accounts" key)`,
      );
      process.exit(1);
    }
    const current = /** @type {Account} */ (currentAccount(accounts, readAccountState(file)));
    const { accountKey } = hostLayer();
    const readings = Object.fromEntries(
      accounts.map((a) => [a.name, readUsage(dir, { now, account: accountKey(a.dir) })]),
    );
    const r = swapTarget(accounts, current, readings, { name: swap.name, now });
    if ("error" in r) {
      console.error(`account swap: ${r.error}`);
      process.exit(1);
    }
    const why = swap.why ?? "by hand";
    writeAccountState(file, {
      account: r.account.name,
      from: current.name,
      at: new Date(now).toISOString(),
      why,
      auto: false,
    });
    const { swapGraceMs } = await import("./drain.mjs");
    process.stdout.write(swapText(current, r.account, why, { graceMin: swapGraceMs() / 60_000 }));
    return;
  }
  const { planOf, drainSettings } = await import("./drain.mjs");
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
