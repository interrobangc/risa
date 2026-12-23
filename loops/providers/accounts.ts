// The accounts a machine's sessions open on: the machine config's `accounts` (at least two
// `{ name, dir }`, the first the main one), which one is current, and the folder a session gets.
//
// The current account: the state file ~/.risa/account.json (RISA_ACCOUNT_STATE; empty: none) holds
// { account, from, at, why, auto, resetsAt?, left? }, written atomically. Missing, or naming an
// account no longer listed: the first account. Which account to move to is not decided here.
//
// Which folder a claude gets, first found wins: RISA_CLAUDE_CONFIG_DIR, the machine config's entry
// for the repo (one folder, or one per role with an optional `default`; a pin), the account the
// caller read off the session's record, the current account, risa.json's `claude.configDir`, else
// Claude Code's own default (~/.claude). Any source whose folder is the default one gives dir null.
// A source that names folders only for other roles gives this role the default, so
// CLAUDE_CONFIG_DIR is unset rather than inherited; with no source at all the environment is left as
// it is. The folder holds the account, its logs and its .claude.json, so what is read follows it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { loadConfig } from "../config/config.ts";
import {
  MACHINE_DIR,
  accountsOf,
  claudeConfigDirOf,
  loadMachineConfig,
  repoEntry,
} from "../config/machine.ts";
import type { Machine, MachineAccount } from "../config/machine.ts";
import { accountKey, claudeEnv } from "./claude/home.ts";
import type { ClaudeChoice } from "./claude/home.ts";

/** The state file's name, beside the machine config. */
export const ACCOUNT_STATE_NAME = "account.json";

type Env = Record<string, string | undefined>;
export type Account = MachineAccount;

/** left: each account an automatic swap left, by name, with its reset. */
export type AccountState = {
  account: string;
  from?: string | null;
  at?: string;
  why?: string;
  auto?: boolean;
  resetsAt?: string | number | null;
  left?: Record<string, string | number | null>;
};

/**
 * Where the state file is, or null when RISA_ACCOUNT_STATE is set empty (none).
 */
export function accountStatePath(env: Env = process.env): string | null {
  if (env.RISA_ACCOUNT_STATE !== undefined)
    return env.RISA_ACCOUNT_STATE ? resolve(env.RISA_ACCOUNT_STATE) : null;
  return join(env.HOME || homedir(), MACHINE_DIR, ACCOUNT_STATE_NAME);
}

/**
 * The state file's contents, or null when there is none or it isn't a state.
 */
export function readAccountState(file: string | null): AccountState | null {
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
 */
export function writeAccountState(file: string, state: AccountState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * The current account: the state's when ACCOUNTS lists it, else the first; null with no
 * accounts. Pure.
 */
export const currentAccount = (accounts: Account[], state: AccountState | null): Account | null =>
  accounts.find((a) => a.name === state?.account) ?? accounts[0] ?? null;

/**
 * The current account of MACHINE, its state file read now.
 */
export const currentAccountOf = (machine: Machine | null, env: Env = process.env): Account | null =>
  currentAccount(accountsOf(machine), readAccountState(accountStatePath(env)));

/**
 * The env a fresh background session (`claude --bg`) starts under (RISA-4379): ENV with
 * CLAUDE_CONFIG_DIR set from accountChoice for MAIN's repo, PIN and ACCOUNT (a repo's
 * pin, the account the session's record names, else the current one), never the folder ENV
 * carries from whoever started it: Claude Code runs one daemon per folder, and an inherited
 * folder hands the start a spare from that folder's daemon, on its account. ENV as it is when
 * nothing names a folder (no `accounts`, no pin). No MAIN (a launch whose cwd is outside every
 * repo): ENV's RISA_MAIN, so the repo's pin still holds. Throws on a machine config
 * that doesn't load.
 */
export function startEnv<E extends Env>(
  env: E,
  { main, pin, account }: { main?: string | null; pin?: string; account?: string | null } = {},
): E {
  const repo = main || env.RISA_MAIN || null;
  return claudeEnv(env, accountChoice({ main: repo, pin, account, env })) as E;
}

/** ENV on the account whose folder is DIR; null: the default one, undefined: the one it names. */
export const accountEnv = <E extends Env>(env: E, dir: string | null | undefined): E =>
  claudeEnv(env, dir === undefined ? null : { dir, from: "" }) as E;

/** The variable that names the folder for every claude started here. */
export const CONFIG_DIR_VAR = "RISA_CLAUDE_CONFIG_DIR";

/** A folder value: absolute, or `~/…` from the home; else null. */
const folderOf = (v: unknown, env = process.env) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const p = v.startsWith("~/") ? join(env.HOME || homedir(), v.slice(2)) : v;
  return isAbsolute(p) && !/[\n\r\t]/.test(p) ? resolve(p) : null;
};

/**
 * The config folder from its sources, first found wins. Null when none names one.
 * Pure. Throws on a RISA_CLAUDE_CONFIG_DIR that isn't an absolute path.
 */
export function claudeConfigDir({
  env = process.env,
  machine,
  session,
  account,
  project,
}: {
  env?: Env;
  /** The machine config's folder for this repo and pin (claudeConfigDirOf): null when it names folders only for others, undefined when it names none. */
  machine?: string | null;
  /** The account the session's record names (a listed one). */
  session?: MachineAccount | null;
  /** The current account (none without the machine config's `accounts`). */
  account?: MachineAccount | null;
  /** risa.json's claude.configDir. */
  project?: unknown;
} = {}): ClaudeChoice | null {
  const set = env[CONFIG_DIR_VAR];
  if (set) {
    const dir = folderOf(set, env);
    if (!dir) throw new Error(`${CONFIG_DIR_VAR} must be an absolute path (it is ${set})`);
    // Claude Code's default folder is the default from every source: CLAUDE_CONFIG_DIR unset.
    return { dir: accountKey(dir, env), from: CONFIG_DIR_VAR };
  }
  // A pin naming Claude Code's default folder is the default: CLAUDE_CONFIG_DIR unset.
  if (machine !== undefined) return { dir: accountKey(machine, env), from: "the machine config" };
  if (session) return { dir: accountKey(session.dir, env), from: `the session's account (${session.name})` };
  if (account) return { dir: accountKey(account.dir, env), from: `the current account (${account.name})` };
  const dir = folderOf(project, env);
  return dir ? { dir, from: "risa.json's claude.configDir" } : null;
}

/**
 * The account a session started for MAIN's repo gets, its sources read now: PIN, the name its caller's kind of
 * session may have a folder of its own under in the repo's entry; ACCOUNT, the name a session's record holds, comes after a repo's pin and before the
 * current account, when the machine lists it. Throws on a machine config that doesn't load.
 */
export function accountChoice({
  main,
  pin,
  account,
  env = process.env,
}: { main?: string | null; pin?: string; account?: string | null; env?: Env } = {}): ClaudeChoice | null {
  if (env[CONFIG_DIR_VAR]) return claudeConfigDir({ env });
  const machine = loadMachineConfig({ env });
  const entry = main ? repoEntry(machine, main) : null;
  let project;
  try {
    project = loadConfig({ env }).config.claude?.configDir;
  } catch {
    /* no project config here: it names none */
  }
  return claudeConfigDir({
    env,
    machine: entry?.claudeConfigDir ? claudeConfigDirOf(entry, pin) : undefined,
    session: account ? (accountsOf(machine).find((a) => a.name === account) ?? null) : null,
    account: currentAccountOf(machine, env),
    project,
  });
}
