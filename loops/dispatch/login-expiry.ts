// The warning before a login runs out (RISA-5320): one pushed question a machine for each account whose login has
// a date less than SOON_MS away, naming the account, the machine and the line that logs it in, and once more
// less than LAST_MS before it, so that at least one evening lies between and none runs out unseen overnight. It
// closes by itself once the date moves. A login with no date, or one that can't be read, warns of nothing; one
// logged out has its own question (step-login.ts), and this one closes.
//
// `login-asks/expiring/<account>.json`, beside the account state file, holds what was asked, by whichever
// project's dispatcher wrote it first: { at, expiresAt, stage, asks, id }, or `over` once that date moved, so a
// dispatcher that still keeps the old answer doesn't ask again.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dismissAsk, getAsk } from "../attention/door.ts";
import { accountStatePath, accountsProgram } from "../providers/door.ts";
import type { Login, Logins } from "./login-check.ts";

const HOUR_MS = 3_600_000;
/** How long before a login runs out it is first asked about. */
export const SOON_MS = 96 * HOUR_MS;
/** How long before it is asked about again. */
export const LAST_MS = 36 * HOUR_MS;
/** A marker with no ask after this long is a filing that died; one that is over holds this long, past any kept answer. */
const FILING_MS = 10 * 60_000;
/** The question's answers. */
const OPTIONS = ["I logged it in", "Leave it for now"];

type Stage = "soon" | "last";
type Marker = { at: number; expiresAt: number; stage?: Stage; asks?: string; id?: string; over?: boolean };
type Asking = {
  asks: string;
  env: NodeJS.ProcessEnv;
  now: number;
  machine: string;
  /** Files the question: its ask id, null when that failed. */
  file: (text: string, options: string[]) => string | null;
  tell: (text: string) => void;
  out: (l: string) => void;
};

/** Which warning L's login is due at NOW; null: none. Pure. */
export function expiryStage(l: Pick<Login, "loggedIn" | "expiresAt">, now: number): Stage | null {
  if (l.loggedIn !== true || l.expiresAt === undefined) return null;
  const left = l.expiresAt - now;
  return left < LAST_MS ? "last" : left < SOON_MS ? "soon" : null;
}

/** What the question says of L, whose login runs out at EXPIRESAT. */
function expiryText(l: Login, expiresAt: number, machine: string, now: number) {
  const hours = Math.max(0, Math.round((expiresAt - now) / HOUR_MS));
  const left = hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
  const when = new Date(expiresAt).toLocaleString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `The login of the ${accountsProgram().label} account ${l.name} on ${machine} runs out in ${left}, on ${when}: nothing starts on it after that. Run there before then: ${l.line}. This question closes by itself once the date has moved.`;
}

function readMarker(file: string): Marker | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    // A marker cut short by a crash: one whose filing died.
    if (e instanceof SyntaxError) return { at: 0, expiresAt: 0 };
    throw e;
  }
}

/** Closes the question of M, when it is still open. */
function close(m: Marker, now: number) {
  const ask = m.asks && m.id ? getAsk(m.asks, m.id) : null;
  if (ask && m.asks && !ask.doneAt && !ask.answeredAt) dismissAsk(m.asks, ask.id, { now });
}

/** Files, renews and closes the expiry question of each of LOGINS, one an account, machine and stage. */
export function expiryAsks(logins: Logins, { asks, env, now, machine, file, tell, out }: Asking) {
  const beside = accountStatePath(env);
  if (!beside) return;
  const dir = join(dirname(beside), "login-asks", "expiring");
  for (const l of logins.all) {
    // A program's own account has no date; an unreadable login says nothing of the one asked about.
    if (l.own || l.loggedIn === null) continue;
    const marker = join(dir, `${encodeURIComponent(l.name)}.json`);
    const m = readMarker(marker);
    const stage = expiryStage(l, now);
    // An answer read before the question was filed closes nothing.
    if (m && !m.over && m.expiresAt !== l.expiresAt && l.at > m.at) {
      close(m, now);
      writeFileSync(marker, JSON.stringify({ at: now, expiresAt: m.expiresAt, over: true }));
      if (m.id) out(`login: ${l.name}'s login no longer runs out as asked; ask ${m.id} closed`);
      continue;
    }
    if (!stage || l.expiresAt === undefined) continue;
    if (m) {
      const same = m.expiresAt === l.expiresAt;
      const asked = same && (m.id && !m.over ? m.stage === stage : now - m.at < FILING_MS);
      if (asked || (!same && !m.over)) continue;
      close(m, now);
      rmSync(marker, { force: true });
    }
    mkdirSync(dir, { recursive: true });
    const next: Marker = { at: now, expiresAt: l.expiresAt, stage };
    try {
      writeFileSync(marker, JSON.stringify(next), { flag: "wx" });
    } catch (e) {
      // Another project's dispatcher took it.
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    const text = expiryText(l, l.expiresAt, machine, now);
    let id: string | null = null;
    try {
      id = file(text, OPTIONS);
    } finally {
      if (!id) rmSync(marker, { force: true });
    }
    if (!id) continue;
    writeFileSync(marker, JSON.stringify({ ...next, asks, id }));
    out(`login: ${l.name}'s login runs out soon: asked (${id})`);
    tell(`${text} The user is asked (${id}).`);
  }
}
