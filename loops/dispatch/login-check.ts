// The dispatcher's login check (RISA-4269): each tick reads whether every Claude account of this
// machine, and Codex when a role runs on it, is logged in (config/login.ts, cached
// LOGIN_TTL_MS), and
//   - loginsOf's facts pass a logged-out account over: a start or plan opens on another
//     (lanes.ts startAccountOf), and the lanes on it, dead or live, move (laneAccountsTick),
//     so a reopen or rotation leaves it. With no other account startHeld makes the drain hold
//     starts, plans and reopens; a logged-out Codex holds its own the same way;
//   - loginAsks files one pushed question per account and incident, never defaulting, with the
//     line that logs it in, and tells the coordinator's mailbox. It closes the question itself
//     once the account is logged in.
//
// One question a machine, however many projects' dispatchers run: the one that writes
// `<account>.json` in `login-asks`, beside the account state file, files it ({ at, asks: its
// asks folder, id }), and whichever next finds the account logged in closes it.
// An unknown login (a failed or slow status call) changes nothing. RISA_LOGIN_CHECK=off: none.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "../config/account.ts";
import { CODEX, CONFIG_DIR_VAR, accountKey, claudeAccount, claudeChoiceFor } from "../config/host.ts";
import { claudeLoginLine, codexLoginLine, codexLoginOf, loginCheckOff, loginOf } from "../config/login.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import { dismissAsk, getAsk } from "../asks/asks.ts";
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

/** One login read: its name, its Claude folder (null: the default; undefined: Codex) and the line that logs it in. */
export type Login = { name: string; dir?: string | null; loggedIn: boolean | null; line: string };
/**
 * A tick's logins. loggedOut: the Claude accounts, by name; current: the account a session with
 * none of its own opens on; follows: a session record's own account counts (no folder is pinned).
 */
export type Logins = {
  all: Login[];
  loggedOut: ReadonlySet<string>;
  current: string;
  currentOut: boolean;
  follows: boolean;
  codexOut: boolean;
};

// The answers, kept for the dispatcher's life.
const claudeCache: NonNullable<Parameters<typeof loginOf>[1]>["cache"] = new Map();
const codexCache: NonNullable<Parameters<typeof codexLoginOf>[0]>["cache"] = new Map();

/** Every login asked again at its next read. */
export function forgetLogins() {
  claudeCache?.clear();
  codexCache?.clear();
}

/** The logins this machine's sessions of MAIN's project may open on, read now; null when the check is off. */
export function loginsOf(
  main: string,
  { env, now, run, runCodex }: { env: NodeJS.ProcessEnv; now: number; run?: ClaudeRun; runCodex?: CodexRun },
): Logins | null {
  if (loginCheckOff(env)) return null;
  const machine = loadMachineConfig({ env });
  const choice = claudeChoiceFor({ main, role: "orchestrator", env });
  const key = choice ? choice.dir : claudeAccount(env);
  const accounts: { name: string; dir: string | null }[] = [...accountsOf(machine)];
  let own = accounts.find((a) => accountKey(a.dir, env) === key);
  if (!own) accounts.push((own = { name: key ?? "default", dir: key }));
  const all = accounts.map((a): Login => {
    const account = { name: a.name, dir: a.dir ?? "~/.claude" };
    const { loggedIn } = loginOf(account, { run, cache: claudeCache, now, env });
    return { name: a.name, dir: accountKey(a.dir, env), loggedIn, line: claudeLoginLine(a.dir, env) };
  });
  const loggedOut = new Set(all.filter((l) => l.loggedIn === false).map((l) => l.name));
  if (Object.values(machine?.agents ?? {}).some((a) => a?.cli === CODEX))
    all.push({
      name: CODEX_NAME,
      loggedIn: codexLoginOf({ run: runCodex, cache: codexCache, now, env }),
      line: codexLoginLine(env),
    });
  return {
    all,
    loggedOut,
    current: own.name,
    currentOut: loggedOut.has(own.name),
    follows: choice?.from.startsWith("the current account") ?? false,
    codexOut: all.some((l) => l.dir === undefined && l.loggedIn === false),
  };
}

/**
 * Why no start, plan or reopen may open, or null: the account they open on is logged out and
 * OTHER (startAccountOf) finds no logged-in one to take instead.
 */
export function startHeld(logins: Logins | null | undefined, other: () => unknown): string | null {
  if (!logins?.currentOut || (logins.follows && other())) return null;
  return `the Claude account ${logins.current} is logged out and no other can take a start (${lineOf(logins, logins.current)})`;
}
const lineOf = (logins: Logins, name: string) => logins.all.find((l) => l.name === name)?.line;

/** ENV for a claude the dispatcher opens itself (the push helper): on a logged-in account when the current one isn't. */
export function loggedInEnv(env: NodeJS.ProcessEnv, logins: Logins | null | undefined): NodeJS.ProcessEnv {
  if (!logins?.currentOut || env[CONFIG_DIR_VAR]) return env;
  const other = logins.all.find((l) => l.dir !== undefined && l.loggedIn === true);
  return other ? { ...env, [CONFIG_DIR_VAR]: other.dir ?? "~/.claude" } : env;
}

type Marker = { at: number; asks?: string; id?: string; rechecked?: boolean };

/** What the question says. SESSIONS: this project's live ones on the account. Pure. */
export function loginText(l: Login, { machine, sessions }: { machine: string; sessions: string[] }) {
  const what = l.dir === undefined ? CODEX_NAME : `the Claude account ${l.name}`;
  const open = sessions.length ? ` Still open on it here, unable to work: ${sessions.join(", ")}.` : "";
  return `${what} is logged out on ${machine}: nothing new starts on it until it is logged in.${open} Run there: ${l.line}. This question closes by itself once it is logged in.`;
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
      const ask = m.asks && m.id ? getAsk(m.asks, m.id) : null;
      if (ask && m.asks && !ask.doneAt && !ask.answeredAt) dismissAsk(m.asks, ask.id, { now });
      unlinkSync(marker);
      out(`login: ${l.name} is logged in again${ask ? `; ask ${ask.id} closed` : ""}`);
      continue;
    }
    if (m?.asks && m.id) {
      // Answered "logged in" but still out: read once more, then asked again.
      if (getAsk(m.asks, m.id)?.answer !== LOGGED_IN) continue;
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
    out(`login: ${l.name} is logged out: asked (${id})`);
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
