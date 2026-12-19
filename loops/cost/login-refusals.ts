// The refused logins (RISA-4275, RISA-4276): an account whose login the API refused, or whose
// billing failed, while `claude auth status` still reads logged in. The StopFailure hook
// (usage.ts runStopFailure) and the state tender's transcript tail (fleet/state-tender.ts) note
// one; the dispatcher (dispatch/login-check.ts) reads a refused account as logged out.
//
// One file an account and machine, `login-refusals/<account>.json` beside the account state file:
//   refused?: { at, lastAt, error }  the open incident: its first and latest refusal (ms)
//   clearedAt?                       when the last incident was proved over
// Only the user's answer or a good turn, newer than the latest refusal, clears it: never a login
// status, a status line or a cached reading. A refusal no newer than the clear is the old one.
// RISA_LOGIN_CHECK=off: none is noted.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "../config/account.ts";
import { loginCheckOff } from "../config/login.ts";
import { updateRecord } from "../sessions/context.ts";

/** The errors that hold an account until its user acts. */
export const REFUSALS: readonly string[] = ["authentication_failed", "billing_error"];

export type Refusal = { at: number; lastAt: number; error: string };
type Refusals = { refused?: Refusal; clearedAt?: number };
/** What was seen of an account (times in ms): its latest refusal, and when its login was last proved good. */
export type LoginSeen = { refusedAt?: number | null; error?: string; goodAt?: number | null };

/** WAS after SEEN; WAS itself when nothing changed. Pure. */
export function nextRefusals(was: Refusals, { refusedAt, error, goodAt }: LoginSeen): Refusals {
  let next = was;
  if (refusedAt && refusedAt > Math.max(was.clearedAt ?? 0, was.refused?.lastAt ?? 0))
    next = {
      ...was,
      refused: {
        at: was.refused?.at ?? refusedAt,
        lastAt: refusedAt,
        error: was.refused?.error ?? error ?? REFUSALS[0],
      },
    };
  return next.refused && goodAt && goodAt > next.refused.lastAt ? { clearedAt: goodAt } : next;
}

/** ACCOUNT's file (a Claude config folder, null for the default), or null with no state folder. */
function fileOf(env: NodeJS.ProcessEnv, account: string | null) {
  const beside = accountStatePath(env);
  return (
    beside && join(dirname(beside), "login-refusals", `${encodeURIComponent(account ?? "default")}.json`)
  );
}

function read(file: string): Refusals {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch (e) {
    // fallback: none yet, or one cut short: no refusal
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || e instanceof SyntaxError) return {};
    throw e;
  }
}

/** ACCOUNT's open refusal, or null. */
export function refusalOf(env: NodeJS.ProcessEnv, account: string | null): Refusal | null {
  const file = fileOf(env, account);
  return (file && read(file).refused) || null;
}

/** Notes SEEN of ACCOUNT; its open refusal after it, or null. Writes only a change. */
export function noteLogin(env: NodeJS.ProcessEnv, account: string | null, seen: LoginSeen): Refusal | null {
  const file = fileOf(env, account);
  if (!file || loginCheckOff(env)) return null;
  const was = read(file);
  if (nextRefusals(was, seen) === was) return was.refused ?? null;
  return updateRecord(file, (now: Refusals | null) => nextRefusals(now ?? {}, seen)).refused ?? null;
}
