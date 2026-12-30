// The logins as a step of the tick (RISA-4269, RISA-5075), before the pick: which starts and reopens a
// logged-out account holds, and one pushed question per account and incident, never defaulting, with the line
// that logs it in, told to the coordinator's mailbox too. It closes the question itself once the account is
// logged in. login-check.ts reads the logins.
//
// One question a machine, however many projects' dispatchers run: the one that writes
// `<account>.json` in `login-asks`, beside the account state file, files it ({ at, asks: its
// asks folder, id }), and whichever next finds the account logged in closes it.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dismissAsk, getAsk } from "../attention/door.ts";
import { accountStatePath, accountsProgram, noteLogin, onOwnAccount } from "../providers/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { HELPER_SESSION } from "./names.ts";
import { forgetLogins, outWords, startHeld } from "./login-check.ts";
import { ownProgram } from "../scheduling/door.ts";
import type { Login, Logins } from "./login-check.ts";
import { expiryAsks } from "./login-expiry.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

/** The asker of the login questions (asks.ts DISPATCHER_SESSIONS). */
export const LOGIN_SESSION = "dispatch-login";
/** The question's answers. */
export const LOGGED_IN = "I logged it in";
export const LEAVE_OUT = "Leave it logged out";
/** A marker with no ask after this long is a filing that died. */
const FILING_MS = 10 * 60_000;

type Marker = { at: number; asks?: string; id?: string; rechecked?: boolean };

/** What the question says. SESSIONS: this project's live ones on the account. Pure. */
export function loginText(l: Login, { machine, sessions }: { machine: string; sessions: string[] }) {
  const what = l.own ? l.name : `the ${accountsProgram().label} account ${l.name}`;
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

/** Closes the question of MARKER (M): L is logged in again. */
function closeAsk(l: Login, marker: string, m: Marker, now: number, out: (l: string) => void) {
  // An answer from before the logout (another dispatcher's cache) closes nothing: read again.
  if (l.at <= m.at) return forgetLogins();
  const ask = m.asks && m.id ? getAsk(m.asks, m.id) : null;
  if (ask && m.asks && !ask.doneAt && !ask.answeredAt) dismissAsk(m.asks, ask.id, { now });
  unlinkSync(marker);
  out(`login: ${l.name} is logged in again${ask ? `; ask ${ask.id} closed` : ""}`);
}

/** The question of MARKER (M) answered "logged in", but L still out: read once more, then asked again. */
function recheck(l: Login, marker: string, m: Marker, env: NodeJS.ProcessEnv) {
  const ask = getAsk(m.asks as string, m.id as string);
  if (ask?.answer !== LOGGED_IN) return;
  if (l.refused && l.dir !== undefined) {
    // The answer clears the refusals before it (the marker goes once the login reads good);
    // one since is asked about again.
    if (noteLogin(env, l.dir, { goodAt: Date.parse(ask.answeredAt ?? "") })) unlinkSync(marker);
    else forgetLogins();
    return;
  }
  if (m.rechecked) return unlinkSync(marker);
  writeFileSync(marker, JSON.stringify({ ...m, rechecked: true }));
  forgetLogins();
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
      if (m) closeAsk(l, marker, m, now, out);
      continue;
    }
    if (m?.asks && m.id) {
      recheck(l, marker, m, env);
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

type Facts = Pick<StepFacts, "p" | "g" | "env" | "handed" | "tell"> & {
  mode: Pick<Mode, "dryRun" | "hubDown">;
};
type Gathered = Facts["g"];

/**
 * Marks in the facts what a logged-out account holds: a kind's start (`loginHeld`), and the reopen of a dead
 * orchestrator or planner, judged on its session's own account. OTHER: the account a start takes instead.
 */
export function holdStarts(
  { facts, records }: Pick<Gathered, "facts" | "records">,
  logins: Logins | null | undefined,
  other: () => unknown,
) {
  for (const kind of ["prd", "plan", "hotfix"]) {
    // Kept for a kind on its own program while a topic of it opens on these accounts (RISA-5425).
    const here = Object.entries(facts.ownTopics ?? {}).some(
      ([name, own]) => own === null && name.startsWith(`${kind}-`),
    );
    if (facts.ownKinds[kind] && !here) continue;
    const why = startHeld(logins, kind, kind === "hotfix" ? undefined : other);
    if (why) facts.loginHeld = { ...facts.loginHeld, [kind]: why };
  }
  if (!logins) return;
  for (const s of facts.sessions) {
    const r = records.find((x) => x.name === s.name)?.record;
    const kind = r?.kind;
    if (s.live || (kind !== "prd" && kind !== "plan")) continue;
    // One sure to start afresh (no `own`) is judged by the program its topic starts on now.
    const own = s.own === undefined ? ownProgram(facts, kind, r?.topic) : onOwnAccount(r?.cli);
    s.loginHeld = own ? null : startHeld(logins, kind, other, r?.account);
  }
}

/** The live sessions of RECORDS that are on L's account. Pure. */
export const sessionsOn = (l: Login, records: Gathered["records"], logins: Logins) =>
  records
    .filter(({ name, live, record: r }) => {
      if (!live || onOwnAccount(r.cli)?.id !== l.own) return false;
      if (l.own) return true;
      const opens = logins.of(r.kind ?? name.replace(/-.*$/, ""));
      return ((opens.record && r.account) || opens.name) === l.name;
    })
    .map((r) => r.name);

/**
 * Files a login question that waits for its answer; its ask id, or null. With no go-between to relay it, it
 * is the push step's, which tries each tick until it goes out.
 */
export function fileLoginAsk(
  text: string,
  options: string[],
  door: Pick<StepDoor, "ask" | "queuePush">,
  say: Say,
) {
  const asked = door.ask({ topic: "login", text, session: LOGIN_SESSION, options, pinned: true });
  if ("failed" in asked) {
    say(`login: filing the question failed: ${asked.said}`);
    return null;
  }
  if (asked.push === null) say(`  ${HELPER_SESSION}: ${asked.noPush}`);
  else door.queuePush(asked.id);
  return asked.id;
}

/** Whatever the tick may start: with no logged-in account to open on, nothing does. */
export const loginStep: Step<{ logins: Logins | null | undefined; other: () => unknown }, void, Facts> = {
  name: "login",
  runs: ({ hubDown }) => !hubDown,
  fails: "said",
  step(facts, { logins, other }, say) {
    const { p, g, env, mode } = facts;
    holdStarts(g, logins, other);
    if (!logins || mode.dryRun) return;
    const door = stepDoor(facts);
    const now = g.facts.now;
    const machine = thisMachine(env);
    const file = (text: string, options: string[]) => fileLoginAsk(text, options, door, say);
    const to = { asks: p.asks, env, now, machine, file, tell: door.mail, out: say };
    loginAsks(logins, {
      ...to,
      sessions: (l) => sessionsOn(l, g.records, logins),
    });
    expiryAsks(logins, to);
  },
};
