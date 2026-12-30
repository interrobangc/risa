// The asks as a listing: which are shown, in what order and why, and the batch last shown.
//
// rankAsks orders them over facts handed in: a question's urgency is its `blocks`, raised to `now` when
// its asker is a live PRD session (`holds a slot`; a `no` one keeps `no`, the reason shown as context),
// waits on it (`its session waits on it`), or a registry row is `after` its topic (`<topic> waits on
// it`); an asker no longer live adds `its session has ended`.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { thisMachine } from "../store/live-backend.ts";
import {
  BLOCKS,
  DISPATCHER_SESSIONS,
  awaitsAnswer,
  blocksOf,
  decidedForYou,
  fromHere,
  nowIso,
} from "./ask-record.ts";
import type { Ask, Owed } from "./ask-record.ts";
import { asRead } from "./asks.ts";
import { storeFor } from "./asks-store.ts";
import type { AsksAt } from "./asks-store.ts";

/** A session record as the ranking reads it. */
export type SessionFact = {
  name: string;
  kind?: string;
  topic?: string;
  live: boolean;
  headless?: boolean;
};

/**
 * The ranking's facts: the sessions, the registry's rows, and whether a process of SESSION's waits on ask
 * ID (asked only of a live session).
 */
export type AskFacts = {
  sessions?: SessionFact[];
  rows?: { topic: string; after?: string[] }[];
  waitedOn?: (session: string, id: string) => boolean;
};

/**
 * Still shown to the user: an awaiting question, an undismissed report or defaulted question, or an
 * answered one still OWED a look, so it is listed, reaches the dispatcher and is not archived.
 */
export const isListed = (ask: Ask, owed: Owed): boolean =>
  (!ask.doneAt && (ask.kind === "report" || !ask.answeredAt || decidedForYou(ask))) || owed(ask);

/**
 * The listed asks, ranked, each with { urgency, reasons } (a report's and a decided
 * question's: null and none). Pure. Questions first, by urgency (BLOCKS' order), then by
 * how many reasons raised them, then oldest first; then reports, oldest first; then the
 * ones decided for you. Another machine's ask (fromHere) reads no session record here: its
 * asker counts as live and attended.
 */
export function rankAsks(
  asks: Ask[],
  facts: AskFacts = {},
  { machine = thisMachine() }: { machine?: string } = {},
): Ask[] {
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  const rows = facts.rows ?? [];
  const ranked: Ask[] = asks.map((a) => {
    if (!awaitsAnswer(a)) return { ...a, urgency: null, reasons: [], raised: 0 };
    const s = a.session && fromHere(a, machine) ? sessions.get(a.session) : undefined;
    const raising: string[] = [];
    const context: string[] = [];
    // An asker that said `--blocks no` carries on either way: its slot is context, not a raise.
    if (s?.live && s.kind === "prd") (blocksOf(a) === "no" ? context : raising).push("holds a slot");
    if (s?.live && facts.waitedOn?.(s.name, a.id)) raising.push("its session waits on it");
    for (const r of rows)
      if (r.topic !== a.topic && (r.after ?? []).includes(a.topic)) raising.push(`${r.topic} waits on it`);
    const reasons = [...raising, ...context];
    if (s && !s.live && !DISPATCHER_SESSIONS.includes(a.session)) reasons.push("its session has ended");
    return { ...a, urgency: raising.length ? "now" : blocksOf(a), reasons, raised: raising.length };
  });
  const group = (a: Ask) => (a.urgency ? 0 : a.kind === "report" ? 1 : 2);
  const order = (a: Ask) => (a.urgency ? BLOCKS.indexOf(a.urgency) : 0);
  return ranked
    .sort(
      (x, y) =>
        group(x) - group(y) ||
        order(x) - order(y) ||
        y.raised - x.raised ||
        Date.parse(x.askedAt) - Date.parse(y.askedAt) ||
        Number(x.id.slice(1)) - Number(y.id.slice(1)),
    )
    .map(({ raised: _raised, ...a }) => a);
}

/**
 * The asks at AT, oldest first: the listed ones (isListed, by OWED), or with ALL every one, the archive's too.
 * HUB: the hub call, the store's own by default.
 */
export function listAsks(
  at: AsksAt,
  which: { all: true } | { owed: Owed },
  { hub }: { hub?: (op: string, args?: any) => any } = {},
): Ask[] {
  const asks = storeFor(at, { hub })
    .list({ archived: "all" in which })
    .map(asRead);
  return "all" in which ? asks : asks.filter((a) => isListed(a, which.owed));
}

/** Every report SESSIONS filed in DIR, by their names, oldest first: open, done and archived. */
export const reportsOf = (dir: string, sessions: string[]): Ask[] =>
  storeFor(dir)
    .list({ archived: true, sessions })
    .map(asRead)
    // Again here: a hub call that doesn't know `sessions` gives every ask.
    .filter((a) => a.kind === "report" && sessions.includes(a.session));

/** Where `asks --full` records the ids it showed (`asks --done --shown` reads it). */
const shownFile = (dir: string) => join(dir, ".shown.json");

const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

/** Record IDS as the batch last shown. */
export function recordShown(dir: string, ids: string[], { now }: { now?: number } = {}): void {
  mkdirSync(dir, { recursive: true });
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify({ at: nowIso(now), ids }, null, 2) + "\n");
  renameSync(tmp, shownFile(dir));
}

/** The ids of the batch last shown, or null when none is recorded. */
export function lastShown(dir: string): string[] | null {
  try {
    const ids = JSON.parse(readFileSync(shownFile(dir), "utf8")).ids;
    return Array.isArray(ids) ? ids : null;
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Forget the batch last shown. */
export const clearShown = (dir: string): void => rmSync(shownFile(dir), { force: true });
