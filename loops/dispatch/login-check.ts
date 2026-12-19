// The dispatcher's login check (RISA-4269): each tick reads whether every Claude account of this
// machine, and Codex when a role runs on it, is logged in (config/login.ts, cached
// LOGIN_TTL_MS), and
//   - loginsOf's facts pass a logged-out account over: a start or plan opens on another
//     (lanes.ts startAccountOf), and the lanes on it, dead or live, move (laneAccountsTick),
//     so a reopen or rotation leaves it. With no other account startHeld holds the kinds whose
//     role opens on it (the pick's loginHeld, the keep-alive's unready); a logged-out Codex
//     holds its own as a drain does;
//   - loginAsks files one pushed question per account and incident, never defaulting, with the
//     line that logs it in, and tells the coordinator's mailbox. It closes the question itself
//     once the account is logged in.
// An account whose login was refused, or whose billing failed, counts as logged out whatever its
// status reads (cost/login-refusals.ts, RISA-4275), until the user answers that they logged in
// or a later turn on it succeeds.
//
// One question a machine, however many projects' dispatchers run: the one that writes
// `<account>.json` in `login-asks`, beside the account state file, files it ({ at, asks: its
// asks folder, id }), and whichever next finds the account logged in closes it.
// An unknown login (a failed or slow status call) changes nothing. RISA_LOGIN_CHECK=off: none.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "../config/account.ts";
import { codexHome } from "../cost/codex-log.ts";
import {
  CODEX,
  CONFIG_DIR_VAR,
  accountKey,
  claudeAccount,
  claudeChoiceFor,
  roleOfKind,
} from "../config/host.ts";
import { claudeLoginLine, codexLoginLine, codexLoginOf, loginCheckOff, loginOf } from "../config/login.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { dismissAsk, getAsk } from "../asks/asks.ts";
import { noteLogin, refusalOf } from "../cost/login-refusals.ts";
import type { CodexRun, Run as ClaudeRun } from "../config/login.ts";

/** The asker of the login questions (asks.ts DISPATCHER_SESSIONS). */
export const LOGIN_SESSION = "dispatch-login";
/** Codex's name among the logins. */
const CODEX_NAME = "Codex";
/** The question's answers. */
export const LOGGED_IN = "I logged it in";
export const LEAVE_OUT = "Leave it logged out";
/** A marker with no ask after this long is a filing that died. */
const FILING_MS = 10 * 60_000;

/** One login read: its name, its Claude folder (null: the default; undefined: Codex), when it was read, the line that logs it in and the error that refused it, when one did. */
export type Login = {
  name: string;
  dir?: string | null;
  loggedIn: boolean | null;
  at: number;
  line: string;
  refused?: string;
};
/**
 * The account a session of one kind opens on when its record names none (a repo may pin each
 * role's): its name, whether it is logged out, and whether a record's own account counts over
 * it (no folder is pinned).
 */
export type Opens = { name: string; out: boolean; follows: boolean };
/** A tick's logins. loggedOut: the Claude accounts, by name; of: a session kind's account. */
export type Logins = {
  all: Login[];
  loggedOut: ReadonlySet<string>;
  of: (kind: string) => Opens;
  codexOut: boolean;
};
/** The kinds the dispatcher opens, each checked on its own role's account. */
const KINDS = ["prd", "plan", "hotfix", "backlog", "inbox", "tender", "coordinator", "helper"];
/** The role a kind launches as: the tender and the coordinator go as the backlog's (session.sh's host_kind). */
const launchRole = (kind: string) =>
  kind === "tender" || kind === "coordinator" ? "backlog" : roleOfKind(kind);

// The answers, kept for the dispatcher's life.
type CacheOf<T extends { cache?: unknown } | undefined> = NonNullable<NonNullable<T>["cache"]>;
const claudeCache: CacheOf<Parameters<typeof loginOf>[1]> = new Map();
const codexCache: CacheOf<Parameters<typeof codexLoginOf>[0]> = new Map();

/** Every login asked again at its next read. */
export function forgetLogins() {
  claudeCache.clear();
  codexCache.clear();
}

/** The logins this machine's sessions of MAIN's project may open on, read now; null when the check is off. */
export function loginsOf(
  main: string,
  { env, now, run, runCodex }: { env: NodeJS.ProcessEnv; now: number; run?: ClaudeRun; runCodex?: CodexRun },
): Logins | null {
  if (loginCheckOff(env)) return null;
  const machine = loadMachineConfig({ env });
  const accounts: { name: string; dir: string | null }[] = [...accountsOf(machine)];
  const opens = new Map<string, { name: string; follows: boolean }>();
  for (const kind of KINDS) {
    const choice = claudeChoiceFor({ main, role: launchRole(kind), env });
    const key = choice ? choice.dir : claudeAccount(env);
    let own = accounts.find((a) => accountKey(a.dir, env) === key);
    if (!own) accounts.push((own = { name: key ?? "default", dir: key }));
    opens.set(kind, { name: own.name, follows: choice?.from.startsWith("the current account") ?? false });
  }
  const all = accounts.map((a): Login => {
    const account = { name: a.name, dir: a.dir ?? "~/.claude" };
    const { loggedIn } = loginOf(account, { run, cache: claudeCache, now, env });
    const dir = accountKey(a.dir, env);
    const at = claudeCache.get(dir ?? "~/.claude")?.at ?? now;
    const line = claudeLoginLine(a.dir, env);
    const refused = refusalOf(env, dir)?.error;
    return refused
      ? { name: a.name, dir, loggedIn: false, at, line, refused }
      : { name: a.name, dir, loggedIn, at, line };
  });
  const loggedOut = new Set(all.filter((l) => l.loggedIn === false).map((l) => l.name));
  if (Object.values(machine?.agents ?? {}).some((a) => a?.cli === CODEX)) {
    const loggedIn = codexLoginOf({ run: runCodex, cache: codexCache, now, env });
    all.push({
      name: CODEX_NAME,
      loggedIn,
      at: codexCache.get(codexHome(env))?.at ?? now,
      line: codexLoginLine(env),
    });
  }
  return {
    all,
    loggedOut,
    of: (kind) => {
      const o = (opens.get(kind) ?? opens.get("prd")) as { name: string; follows: boolean };
      return { ...o, out: loggedOut.has(o.name) };
    },
    codexOut: all.some((l) => l.dir === undefined && l.loggedIn === false),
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
  const { name: opens, follows } = logins.of(kind);
  const own = follows ? logins.all.find((l) => l.dir !== undefined && l.name === account) : undefined;
  const name = own?.name ?? opens;
  if (!logins.loggedOut.has(name) || (follows && other())) return null;
  const l = logins.all.find((x) => x.name === name);
  return `the Claude account ${name} ${l ? outWords(l) : "is logged out"} (${l?.line})`;
}

/** ENV for the push helper: on a logged-in account when its own isn't. */
export function loggedInEnv(env: NodeJS.ProcessEnv, logins: Logins | null | undefined): NodeJS.ProcessEnv {
  if (!logins?.of("helper").out || env[CONFIG_DIR_VAR]) return env;
  const other = logins.all.find((l) => l.dir !== undefined && l.loggedIn === true);
  return other ? { ...env, [CONFIG_DIR_VAR]: other.dir ?? "~/.claude" } : env;
}

type Marker = { at: number; asks?: string; id?: string; rechecked?: boolean };

/** How L is out, in words: its status reads so, or its login or billing was refused. */
const outWords = (l: Login) =>
  !l.refused
    ? "is logged out"
    : l.refused === "billing_error"
      ? "had its billing refused"
      : "had its login refused";

/** What the question says. SESSIONS: this project's live ones on the account. Pure. */
export function loginText(l: Login, { machine, sessions }: { machine: string; sessions: string[] }) {
  const what = l.dir === undefined ? CODEX_NAME : `the Claude account ${l.name}`;
  const open = sessions.length ? ` Still open on it here, unable to work: ${sessions.join(", ")}.` : "";
  if (l.refused) {
    const fix =
      l.refused === "billing_error"
        ? `Settle its billing, or log in again there: ${l.line}.`
        : `Log in again there: ${l.line}.`;
    return `${what} ${outWords(l)} on ${machine}, though its login status may still read logged in: nothing new starts on it.${open} ${fix} Then answer "${LOGGED_IN}": its status can't show that it works again, so this closes by itself only when a later turn on it succeeds.`;
  }
  return `${what} is logged out on ${machine}: nothing new starts on it until it is logged in.${open} Run there: ${l.line}. This question closes by itself once it is logged in; if it stays open after that, answer "${LOGGED_IN}".`;
}

/**
 * Files, rechecks and closes the login questions, one per logged-out account and machine.
 * FILE files one and returns its ask id (null: it failed, tried again next tick); TELL tells
 * the coordinator's mailbox. SESSIONS: this project's live sessions, by the account they are on.
 */
export function loginAsks(
  logins: Logins,
  {
    asks,
    env,
    now,
    machine,
    sessions,
    file,
    tell,
    out,
  }: {
    asks: string;
    env: NodeJS.ProcessEnv;
    now: number;
    machine: string;
    sessions: (login: Login) => string[];
    file: (text: string, options: string[]) => string | null;
    tell: (text: string) => void;
    out: (l: string) => void;
  },
) {
  const beside = accountStatePath(env);
  if (!beside) return;
  const dir = join(dirname(beside), "login-asks");
  for (const l of logins.all) {
    if (l.loggedIn === null) continue;
    const marker = join(dir, `${encodeURIComponent(l.name)}.json`);
    const m = readMarker(marker);
    if (l.loggedIn) {
      if (!m) continue;
      // An answer from before the logout (another dispatcher's cache) closes nothing: read again.
      if (l.at <= m.at) {
        forgetLogins();
        continue;
      }
      const ask = m.asks && m.id ? getAsk(m.asks, m.id) : null;
      if (ask && m.asks && !ask.doneAt && !ask.answeredAt) dismissAsk(m.asks, ask.id, { now });
      unlinkSync(marker);
      out(`login: ${l.name} is logged in again${ask ? `; ask ${ask.id} closed` : ""}`);
      continue;
    }
    if (m?.asks && m.id) {
      // Answered "logged in" but still out: read once more, then asked again.
      const ask = getAsk(m.asks, m.id);
      if (ask?.answer !== LOGGED_IN) continue;
      if (l.refused && l.dir !== undefined) {
        // The answer clears the refusals before it (the marker goes once the login reads good);
        // one since is asked about again.
        if (noteLogin(env, l.dir, { goodAt: Date.parse(ask.answeredAt ?? "") })) unlinkSync(marker);
        else forgetLogins();
        continue;
      }
      if (m.rechecked) unlinkSync(marker);
      else {
        writeFileSync(marker, JSON.stringify({ ...m, rechecked: true }));
        forgetLogins();
      }
      continue;
    }
    if (m && now - m.at < FILING_MS) continue;
    if (m) unlinkSync(marker);
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(marker, JSON.stringify({ at: now }), { flag: "wx" });
    } catch (e) {
      // Another project's dispatcher took it.
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    const text = loginText(l, { machine, sessions: sessions(l) });
    let id: string | null = null;
    try {
      id = file(text, [LOGGED_IN, LEAVE_OUT]);
    } finally {
      if (!id) unlinkSync(marker);
    }
    if (!id) continue;
    writeFileSync(marker, JSON.stringify({ at: now, asks, id }));
    out(`login: ${l.name} ${outWords(l)}: asked (${id})`);
    tell(
      `${text} The user is asked (${id}). A session named there needs a rotation once its account is settled.`,
    );
  }
}

function readMarker(file: string): Marker | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    // A marker cut short by a crash: one whose filing died.
    if (e instanceof SyntaxError) return { at: 0 };
    throw e;
  }
}
