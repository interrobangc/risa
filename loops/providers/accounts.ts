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
//
// Under a fleet lock (fleet-mode.ts: every machine on one named account, RISA-2660) the order is
// RISA_CLAUDE_CONFIG_DIR, the account the session's record names, then the locked account: a repo's pin,
// the current account and risa.json's folder are not reached. What starts a claude asks launchChoice,
// which refuses on a machine that doesn't list the locked account; what only reads the choice asks
// accountChoice, which never refuses.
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
import { createRequire } from "node:module";
import { accountKey, claudeEnv } from "./claude/home.ts";
import type { ClaudeChoice } from "./claude/home.ts";

const require = createRequire(import.meta.url);
/** The fleet's mode loads on a call: every hook loads this module. */
const fleetMode = (): typeof import("./fleet-mode.ts") => require("./fleet-mode.ts");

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

/** The files and configs whose failed read was said: once per process. */
const said = new Set<string>();

/**
 * The state file's contents, or null when there is none or it isn't a state.
 */
export function readAccountState(file: string | null): AccountState | null {
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return s && typeof s === "object" && typeof s.account === "string" ? s : null;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(file)) {
      said.add(file);
      console.error(`accounts: reading ${file} failed: ${message}`);
    }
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
 * CLAUDE_CONFIG_DIR set from launchChoice for MAIN's repo, PIN and ACCOUNT (a repo's
 * pin, the account the session's record names, else the current one), never the folder ENV
 * carries from whoever started it: Claude Code runs one daemon per folder, and an inherited
 * folder hands the start a spare from that folder's daemon, on its account. ENV as it is when
 * nothing names a folder (no `accounts`, no pin). No MAIN (a launch whose cwd is outside every
 * repo): ENV's RISA_MAIN, so the repo's pin still holds. Throws on a machine config
 * that doesn't load, and under a fleet lock on an account this machine doesn't list (launchChoice).
 */
export function startEnv<E extends Env>(
  env: E,
  {
    main,
    pin,
    account,
    lock,
  }: { main?: string | null; pin?: string; account?: string | null; lock?: LockRead | false } = {},
): E {
  const repo = main || env.RISA_MAIN || null;
  return claudeEnv(env, launchChoice({ main: repo, pin, account, env, lock })) as E;
}

/** ENV on the account whose folder is DIR; null: the default one, undefined: the one it names. */
export const accountEnv = <E extends Env>(env: E, dir: string | null | undefined): E =>
  claudeEnv(env, dir === undefined ? null : { dir, from: "" }) as E;

/** The variable that names the folder for every claude started here. */
export const CONFIG_DIR_VAR = "RISA_CLAUDE_CONFIG_DIR";

/** A folder value: absolute, or `~/…` from the home; else null. */
export const folderOf = (v: unknown, env: Env = process.env) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const p = v.startsWith("~/") ? join(env.HOME || homedir(), v.slice(2)) : v;
  return isAbsolute(p) && !/[\n\r\t]/.test(p) ? resolve(p) : null;
};

/** How a choice made by the current account, and one made by the fleet's lock, begin their `from`. */
const CURRENT_FROM = "the current account";
const LOCK_FROM = "the fleet's lock";

/** Whether CHOICE follows the machine's current account: a swap moves it. One a pin, a record or the fleet's lock made doesn't. */
export const followsCurrent = (choice: ClaudeChoice | null | undefined): boolean =>
  choice?.from.startsWith(CURRENT_FROM) ?? false;

/**
 * Whether a session record's own account counts over CHOICE: one the current account made, or the fleet's
 * lock (a running session stays on its account under a lock). Never over a pin or RISA_CLAUDE_CONFIG_DIR.
 */
export const recordFirst = (choice: ClaudeChoice | null | undefined): boolean =>
  followsCurrent(choice) || (choice?.from.startsWith(LOCK_FROM) ?? false);

/** What the fleet's lock reads as: the locked account's name, null with none, "unread" when the hub can't serve. */
export type LockRead = string | null | "unread";

let unreadSaid = false;
/** The fleet's lock, read now; one that can't be read is "unread", said once in the process. */
function lockNow(env: Env): LockRead {
  let lock: LockRead;
  let why = "the hub can't serve";
  try {
    lock = fleetMode().fleetLock(env as NodeJS.ProcessEnv);
  } catch (e) {
    lock = "unread";
    why = e instanceof Error ? e.message : String(e);
  }
  if (lock === "unread" && !unreadSaid) {
    unreadSaid = true;
    console.error(
      `accounts: the fleet's account mode couldn't be read (${why}): opening on the usual account`,
    );
  }
  return lock;
}

/**
 * Why nothing may start here under the fleet's LOCK (the locked account's name): MACHINE doesn't list that
 * account. Null with no lock, or when it is listed. Pure.
 */
export function lockRefusal(machine: Machine | null, lock: string | null | undefined): string | null {
  if (!lock || accountsOf(machine).some((a) => a.name === lock)) return null;
  const where = machine?.path ?? "the machine config";
  return `the fleet is locked to the account ${lock}, which this machine doesn't list (\`accounts\` in ${where}): nothing starts here until it is listed, or the lock is lifted with \`risa fleet account-mode balanced --why "<text>"\``;
}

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
  lock,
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
  /** The account the fleet is locked to (a listed one); none: no lock in force here. */
  lock?: MachineAccount | null;
} = {}): ClaudeChoice | null {
  const set = env[CONFIG_DIR_VAR];
  if (set) {
    const dir = folderOf(set, env);
    if (!dir) throw new Error(`${CONFIG_DIR_VAR} must be an absolute path (it is ${set})`);
    // Claude Code's default folder is the default from every source: CLAUDE_CONFIG_DIR unset.
    return { dir: accountKey(dir, env), from: CONFIG_DIR_VAR };
  }
  // A fleet lock: a session stays on its record's account, and everything else opens on the locked one.
  if (lock) {
    if (session)
      return { dir: accountKey(session.dir, env), from: `the session's account (${session.name})` };
    return { dir: accountKey(lock.dir, env), from: `${LOCK_FROM} (${lock.name})` };
  }
  // A pin naming Claude Code's default folder is the default: CLAUDE_CONFIG_DIR unset.
  if (machine !== undefined) return { dir: accountKey(machine, env), from: "the machine config" };
  if (session) return { dir: accountKey(session.dir, env), from: `the session's account (${session.name})` };
  if (account) return { dir: accountKey(account.dir, env), from: `${CURRENT_FROM} (${account.name})` };
  const dir = folderOf(project, env);
  return dir ? { dir, from: "risa.json's claude.configDir" } : null;
}

type ChoiceArgs = {
  main?: string | null;
  pin?: string;
  account?: string | null;
  env?: Env;
  /** The fleet's lock as its caller read it; false: none is read (a hook); unset: read now. */
  lock?: LockRead | false;
};

/**
 * The account a session started for MAIN's repo gets, its sources read now: PIN, the name its caller's kind of
 * session may have a folder of its own under in the repo's entry; ACCOUNT, the name a session's record holds, comes after a repo's pin and before the
 * current account, when the machine lists it. Under a fleet lock on an account the machine lists, the record's
 * account and then the locked one, whatever the pin and the current account say; a lock on one it doesn't
 * list, or one that can't be read, chooses as with none (launchChoice refuses the first). Throws on a machine
 * config that doesn't load.
 */
export function accountChoice({
  main,
  pin,
  account,
  env = process.env,
  lock,
}: ChoiceArgs = {}): ClaudeChoice | null {
  if (env[CONFIG_DIR_VAR]) return claudeConfigDir({ env });
  const machine = loadMachineConfig({ env });
  const entry = main ? repoEntry(machine, main) : null;
  let project;
  try {
    project = loadConfig({ env }).config.claude?.configDir;
  } catch (e) {
    // No project config here: it names none.
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && !said.has(message)) {
      said.add(message);
      console.error(`accounts: the project config names no folder: ${message.split("\n")[0]}`);
    }
  }
  const accounts = accountsOf(machine);
  const named = lock === false ? null : lock === undefined ? lockNow(env) : lock;
  return claudeConfigDir({
    env,
    machine: entry?.claudeConfigDir ? claudeConfigDirOf(entry, pin) : undefined,
    session: account ? (accounts.find((a) => a.name === account) ?? null) : null,
    account: currentAccountOf(machine, env),
    project,
    lock: named && named !== "unread" ? (accounts.find((a) => a.name === named) ?? null) : null,
  });
}

/**
 * accountChoice for what starts a claude (RISA-2660): under a fleet lock on an account this machine doesn't
 * list it throws lockRefusal's words, so nothing opens on another account. Never for RISA_CLAUDE_CONFIG_DIR
 * (one shell's override by hand) or a session whose record names a listed account (it stays where it runs).
 */
export function launchChoice(args: ChoiceArgs = {}): ClaudeChoice | null {
  const env = args.env ?? process.env;
  if (env[CONFIG_DIR_VAR] || args.lock === false) return accountChoice(args);
  const lock = args.lock === undefined ? lockNow(env) : args.lock;
  if (lock && lock !== "unread") {
    const machine = loadMachineConfig({ env });
    const stays = args.account && accountsOf(machine).some((a) => a.name === args.account);
    const refusal = stays ? null : lockRefusal(machine, lock);
    if (refusal) throw new Error(refusal);
  }
  return accountChoice({ ...args, lock });
}
