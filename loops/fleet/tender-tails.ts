// The state tender's `tail` facts: the last turns of each live session's transcript, read through its
// program's adapter, and what the same reads say of each account's login.
//
// The program's `tail` gives the turns at its own limits. CACHE keeps each file's turns by size and
// mtime, so an unchanged transcript isn't reread; a file no row of any project names this pass is
// dropped from it, a removed repo's or a failed scan's too (RISA-3858). The login signs (the program's
// `loginSigns`) are noted each scan (noteLogin): the backstop for a StopFailure hook that never ran
// (RISA-4276).
import { statSync } from "node:fs";
import { accountKey, adapterFor, noteLogin, unknownProgram } from "../providers/door.ts";
import type { LoginSigns, Turn } from "../providers/door.ts";
import type { Fact } from "./state-facts.ts";
import { message } from "./tender-text.ts";

/** CACHE's key for PROJECT's FILE: its own prefix, so no other scan's entry is met. */
const TAIL_PREFIX = "tail\u0000";
const tailKey = (project: string, file: string) => `${TAIL_PREFIX}${project}\u0000${file}`;

/** What row R's transcript says of its account's login, with that account's folder; null for none, and, LOG told, when it can't be read. */
function signsOf(r: any, log: (line: string) => void): Signs | null {
  const file = r.transcript;
  try {
    return adapterFor(r).wrote.loginSigns(file);
  } catch (e) {
    log(`login signs of ${file} failed to read: ${message(e)}`);
    return null;
  }
}

export type Signs = LoginSigns & { home: string };

/** Notes SIGNS, each a transcript's, the latest of each account's together. */
export function noteSigns(signs: Signs[], env: NodeJS.ProcessEnv, log: (line: string) => void) {
  const seen = new Map<string | null, { refusedAt: number; goodAt: number }>();
  for (const { home, refusedAt, goodAt } of signs) {
    const account = accountKey(home, env);
    const was = seen.get(account);
    seen.set(account, {
      refusedAt: Math.max(was?.refusedAt ?? 0, refusedAt ?? 0),
      goodAt: Math.max(was?.goodAt ?? 0, goodAt ?? 0),
    });
  }
  for (const [account, s] of seen)
    try {
      noteLogin(env, account, { ...s, error: "authentication_failed" });
    } catch (e) {
      log(`the login of ${account ?? "the default account"} wasn't noted: ${message(e)}`);
    }
}

/**
 * One `tail` fact per row of PROJECT's ROWS with a transcript, keyed `<project>/<name>`:
 * { project, session, turns }. CACHE keeps each file's turns by its size, mtime and the row's program, so an
 * unchanged file isn't reread (READ, else the row's program's `tail`); each file's key goes into SEEN, and
 * the caller drops the entries not in it (pruneTails). A Claude row's login signs, cached with
 * its turns, go into SIGNS with its account's folder. A file that can't be stat'ed is read
 * anyway (READ gives [] and logs). A row of a program this release doesn't know has no turns, logged.
 */
export function tailFacts(
  rows: any[],
  project: string,
  cache: Map<string, any>,
  log: (line: string) => void,
  read?: (file: string, opts: { log: (line: string) => void }) => Turn[],
  seen: Set<string> = new Set(),
  signs: Signs[] = [],
): Fact[] {
  const facts: Fact[] = [];
  for (const r of rows) {
    if (typeof r?.transcript !== "string" || !r.transcript) continue;
    const key = tailKey(project, r.transcript);
    seen.add(key);
    const cli = r.cli || null;
    let stamp: { size: number; mtimeMs: number; cli: string | null } | null = null;
    try {
      const { size, mtimeMs } = statSync(r.transcript);
      stamp = { size, mtimeMs, cli };
    } catch {
      // fallback: no stat, no cache: the read says why (a missing file is no turns)
    }
    const hit = cache.get(key);
    let turns;
    let login: Signs | null = null;
    if (stamp && hit && hit.size === stamp.size && hit.mtimeMs === stamp.mtimeMs && hit.cli === cli)
      ({ turns, login } = hit);
    else {
      const odd = unknownProgram(r);
      if (odd) log(`${project}/${r.name}'s transcript was not read: ${odd}`);
      turns = odd ? [] : (read ?? adapterFor(r).wrote.tail)(r.transcript, { log });
      if (stamp && !odd) login = signsOf(r, log);
      if (stamp) cache.set(key, { ...stamp, turns, login });
      else cache.delete(key);
    }
    if (login) signs.push(login);
    facts.push({ kind: "tail", key: `${project}/${r.name}`, fact: { project, session: r.name, turns } });
  }
  return facts;
}

/** Drops CACHE's tail entries not in SEEN, whatever their project (RISA-3858). */
export function pruneTails(cache: Map<string, any>, seen: Set<string>) {
  for (const key of [...cache.keys()]) if (key.startsWith(TAIL_PREFIX) && !seen.has(key)) cache.delete(key);
}
