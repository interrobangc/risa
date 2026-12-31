// The dispatcher's login check (RISA-4269): each tick reads whether every account this
// machine lists, and a program's own when a role runs on it, is logged in (its program's own
// status, kept a few minutes), and
//   - loginsOf's facts pass a logged-out account over: a start or plan opens on another
//     (scheduling's startAccountOf), and the lanes on it, dead or live, move (step-lanes.ts),
//     so a reopen or rotation leaves it. With no other account startHeld holds the kinds whose
//     role opens on it (the pick's loginHeld, the keep-alive's unready); a logged-out program
//     with an account of its own holds its kinds as a drain does;
//   - step-login.ts files one pushed question per account and incident, and closes it;
//   - login-expiry.ts asks for a new login days before one runs out (RISA-5320).
// An account whose login was refused, or whose billing failed, counts as logged out whatever its
// status reads (refusalOf, RISA-4275), until the user answers that they logged in
// or a later turn on it succeeds.
// An unknown login (a failed or slow status call) changes nothing. RISA_LOGIN_CHECK=off: none.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import {
  CONFIG_DIR_VAR,
  accountChoice,
  accountKey,
  accountStatePath,
  accountsProgram,
  adapters,
  followsCurrent,
  recordFirst,
  loginCheckOff,
  refusalOf,
} from "../providers/door.ts";
import type { LoginCache, LoginRun } from "../providers/door.ts";
import { envAccount } from "../usage/door.ts";
import { countsAs } from "../roles/door.ts";

/** One login read: its name, its folder (null: the default) or, for a program's own account, that program's id, when it was read, the line that logs it in and the error that refused it, when one did. */
export type Login = {
  name: string;
  dir?: string | null;
  own?: string;
  loggedIn: boolean | null;
  at: number;
  line: string;
  refused?: string;
  /** What its refusal is noted under (noteLogin), once it has one. */
  noted?: string | null;
  /** When it runs out (ms), where its status says so. */
  expiresAt?: number;
};
/**
 * The account a session of one kind opens on when its record names none (a repo may pin each
 * role's): its name, whether it is logged out, whether it follows the machine's current account (`follows`:
 * a swap moves it, and a start may take another account instead), and whether a record's own account counts
 * over it (`record`: no folder is pinned; under the fleet's lock too, where nothing follows the current one).
 */
export type Opens = { name: string; out: boolean; follows: boolean; record: boolean };
type Opened = Pick<Opens, "name" | "follows" | "record">;
/** A tick's logins. loggedOut: the machine's accounts, by name; of: a session kind's account. */
export type Logins = {
  all: Login[];
  loggedOut: ReadonlySet<string>;
  of: (kind: string) => Opens;
};
/** The kinds the dispatcher opens, each checked on its own role's account. */
const KINDS = ["prd", "plan", "hotfix", "backlog", "inbox", "tender", "coordinator", "helper"];
// The answers, kept for the dispatcher's life.
const caches = new Map<string, LoginCache>();
/** PROGRAM's answers. */
const cacheOf = (program: string): LoginCache => {
  if (!caches.has(program)) caches.set(program, new Map());
  return caches.get(program) as LoginCache;
};

/** The marker of the login NAME's question, one a machine (step-login.ts); null with no state folder. */
export function askMarker(env: NodeJS.ProcessEnv, name: string): string | null {
  const beside = accountStatePath(env);
  return beside && join(dirname(beside), "login-asks", `${encodeURIComponent(name)}.json`);
}
const isAsked = (env: NodeJS.ProcessEnv, name: string) => {
  const marker = askMarker(env, name);
  return marker !== null && existsSync(marker);
};

/** Every login asked again at its next read. */
export function forgetLogins() {
  caches.clear();
}

/** The logins this machine's sessions of MAIN's project may open on, read now; null when the check is off. USED: the programs a start runs on that no `agents` entry names by its `cli` (RISA-5425). RUNS: a program's status call, by its id (tests). */
export function loginsOf(
  main: string,
  {
    env,
    now,
    runs = {},
    used = [],
  }: {
    env: NodeJS.ProcessEnv;
    now: number;
    runs?: Record<string, LoginRun>;
    used?: (string | null)[];
  },
): Logins | null {
  if (loginCheckOff(env)) return null;
  const machine = loadMachineConfig({ env });
  const accounts: { name: string; dir: string | null }[] = [...accountsOf(machine)];
  const opens = new Map<string, Opened>();
  for (const kind of KINDS) {
    const choice = accountChoice({ main, pin: countsAs(kind).login, env });
    const key = choice ? choice.dir : envAccount(env);
    let own = accounts.find((a) => accountKey(a.dir, env) === key);
    if (!own) accounts.push((own = { name: key ?? "default", dir: key }));
    opens.set(kind, { name: own.name, follows: followsCurrent(choice), record: recordFirst(choice) });
  }
  const { id, account } = accountsProgram();
  const all = accounts.map((a): Login => {
    const { loggedIn, at, expiresAt } = account.login(a.dir, { run: runs[id], cache: cacheOf(id), now, env });
    const dir = accountKey(a.dir, env);
    const line = account.loginLine(a.dir, env);
    const refused = refusalOf(env, dir)?.error;
    return refused
      ? { name: a.name, dir, loggedIn: false, at, line, refused, noted: dir }
      : { name: a.name, dir, loggedIn, at, line, ...(expiresAt === undefined ? {} : { expiresAt }) };
  });
  const loggedOut = new Set(all.filter((l) => l.loggedIn === false).map((l) => l.name));
  const inUse = [...used, ...Object.values(machine?.agents ?? {}).map((a) => a?.cli)];
  for (const { id: own, label, account: its } of adapters().filter((a) => !a.can.accounts)) {
    const noted = its.key(env);
    const refused = refusalOf(env, noted)?.error;
    // A refusal still open is asked about though nothing here runs on it now: it holds a start by hand too. Its
    // question stays with it until it is closed, once a good turn has cleared the refusal (RISA-6267).
    if (!inUse.includes(own) && !refused && !isAsked(env, label)) continue;
    const { loggedIn, at } = its.login(null, { run: runs[own], cache: cacheOf(own), now, env });
    const line = its.loginLine(null, env);
    all.push(
      refused
        ? { name: label, own, loggedIn: false, at, line, refused, noted }
        : { name: label, own, loggedIn, at, line },
    );
  }
  return {
    all,
    loggedOut,
    of: (kind) => {
      const o = (opens.get(kind) ?? opens.get("prd")) as Opened;
      return { ...o, out: loggedOut.has(o.name) };
    },
  };
}

/**
 * Why no session of KIND may open, or null: the account it opens on is logged out and OTHER
 * (startAccountOf; none for a kind that never takes another) finds no logged-in one instead.
 * ACCOUNT: a session record's own, which its reopen takes first.
 */
export function startHeld(
  logins: Logins | null | undefined,
  kind: string,
  other: () => unknown = () => null,
  account: unknown = null,
): string | null {
  if (!logins) return null;
  const { name: opens, follows, record } = logins.of(kind);
  const own = record ? logins.all.find((l) => !l.own && l.name === account) : undefined;
  const name = own?.name ?? opens;
  if (!logins.loggedOut.has(name) || (follows && other())) return null;
  const l = logins.all.find((x) => x.name === name);
  return `the ${accountsProgram().label} account ${name} ${l ? outWords(l) : "is logged out"} (${l?.line})`;
}

/** ENV for the push helper: on a logged-in account when its own isn't; never under the fleet's lock, where nothing opens on another account. */
export function loggedInEnv(env: NodeJS.ProcessEnv, logins: Logins | null | undefined): NodeJS.ProcessEnv {
  const helper = logins?.of("helper");
  if (!logins || !helper?.out || env[CONFIG_DIR_VAR] || (helper.record && !helper.follows)) return env;
  const other = logins.all.find((l) => !l.own && l.loggedIn === true);
  return other ? { ...env, [CONFIG_DIR_VAR]: other.dir ?? "~/.claude" } : env;
}

/** How L is out, in words: its status reads so, or its login or billing was refused. */
export const outWords = (l: Login) =>
  !l.refused
    ? "is logged out"
    : l.refused === "billing_error"
      ? "had its billing refused"
      : "had its login refused";
