// The hold on a report message, and the limit on one left undone: what a message means, so not
// messaging's (loops/messaging/PAGE.md). It imports nothing of message.ts, which imports it.
//
// A report message (isReport: its text opens `Report (<kind>) from `, as report.ts
// reportMessage writes it) is left to the tender (agent-roles-tender) while both a
// coordinator and a tender are live and it is under REPORT_MIN minutes old (leftToTender):
// the mailbox's listing and `messages --wait` (message.ts) leave it out, marking it
// neither delivered nor done; past the window it is the coordinator's. Its age is from
// `sentAt`, the time createMessage stamps or, for a report from another machine, the
// sender's clock: one picked up late may so be the coordinator's at once. One owner at a
// time: while leftToTender holds the report is the tender's, after it the coordinator's.
//
// Any message left undone past UNDONE_MIN minutes (staleUndone, RISA_UNDONE_MIN) while a
// coordinator is live is one the coordinator isn't reading: the tender nudges it once
// per message (sessions/tend.ts).
//
import { join } from "node:path";
import { coordinatorLiveIn } from "../sessions/coordinator-live.ts";
import { readRecord, recordLive } from "../sessions/sessions.ts";
import { tenderLive } from "./asks.ts";

/** The records folder the hold reads: RISA_SESSIONS_DIR, else the main checkout's. */
const sessionsDirOf = (main: string, env: NodeJS.ProcessEnv): string =>
  env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
const idOf = (m: { id: string }): number => Number(String(m.id).slice(1));

// ---- reports left to the tender ----

/** How long a report message is left to a live tender, in minutes (RISA_REPORT_MIN). */
export const REPORT_MIN = 30;

const REPORT_OPENING = /^Report \([^)\n]+\) from /;

/** Whether TEXT is a report message: it opens `Report (<kind>) from ` (report.ts reportMessage). Pure. */
export const isReport = (text: unknown): boolean => typeof text === "string" && REPORT_OPENING.test(text);

/**
 * When a report's window ends, in ms: its `sentAt` plus reportMin minutes. Pure.
 */
export const reportWindowEnd = (message: { sentAt: string }, reportMin: number = REPORT_MIN): number =>
  Date.parse(message.sentAt) + reportMin * 60_000;

/**
 * Whether a message is left to the tender: an undone report (isReport), a tender and a
 * coordinator both live, and under reportMin minutes since its `sentAt`. Pure.
 */
export const leftToTender = (
  message: { text: string; sentAt: string; doneAt?: string | null },
  { tender, coordinator }: { tender: boolean; coordinator: boolean },
  now: number = Date.now(),
  reportMin: number = REPORT_MIN,
): boolean =>
  !message.doneAt &&
  isReport(message.text) &&
  !!tender &&
  !!coordinator &&
  now < reportWindowEnd(message, reportMin);

// ---- messages left undone too long ----

/** How long a message may wait undone before the tender nudges a live coordinator, in minutes (RISA_UNDONE_MIN). */
export const UNDONE_MIN = 30;

/** The undone limit, in minutes: RISA_UNDONE_MIN (0 or more), else UNDONE_MIN. */
export function undoneMinOf(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.RISA_UNDONE_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : UNDONE_MIN;
}

/**
 * The undone messages older than min minutes since their `sentAt`, oldest first
 * (RISA-1493: a live coordinator not reading its mailbox). Pure.
 */
export const staleUndone = <M extends { id: string; sentAt: string; doneAt?: string | null }>(
  messages: M[],
  now: number = Date.now(),
  min: number = UNDONE_MIN,
): M[] =>
  messages
    .filter(
      (m) => !m.doneAt && Number.isFinite(Date.parse(m.sentAt)) && now - Date.parse(m.sentAt) > min * 60_000,
    )
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));

/**
 * Whether a tender is live in the records folder DIR: asks.ts tenderLive over its
 * `tender` record alone (one process lookup); unreadable: none.
 */
function tenderLiveIn(dir: string, now: number = Date.now()): boolean {
  try {
    const record = readRecord(dir, "tender");
    if (!record) return false;
    return tenderLive({
      sessions: [{ name: "tender", kind: record.kind, live: recordLive(record, { now }) }],
    });
  } catch {
    return false;
  }
}

/** The report window, in minutes: RISA_REPORT_MIN (0 or more), else REPORT_MIN. */
export function reportMinOf(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.RISA_REPORT_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : REPORT_MIN;
}

/**
 * The messages LIST leaves to the tender now (leftToTender) and those it
 * doesn't. The records are read only when LIST holds an undone report.
 */
export function heldReports(
  list: any[],
  main: string,
  env: NodeJS.ProcessEnv,
  now: number = Date.now(),
): { shown: any[]; held: any[] } {
  const min = reportMinOf(env);
  if (!list.some((m: any) => !m.doneAt && isReport(m.text))) return { shown: list, held: [] };
  const sessions = sessionsDirOf(main, env);
  const coordinator = coordinatorLiveIn(sessions, now);
  const live = { coordinator, tender: coordinator && tenderLiveIn(sessions, now) };
  const shown: any[] = [];
  const held: any[] = [];
  for (const m of list) (leftToTender(m, live, now, min) ? held : shown).push(m);
  return { shown, held };
}

/**
 * The console's rows for the HELD reports (heldReports' `held`, RISA-2903): each one's id,
 * sender (`from`), `sentAt`, age in seconds, holder (the tender) and hand-over time
 * (reportWindowEnd, ISO), when it becomes the coordinator's. Pure.
 */
export const heldRows = (held: any[], reportMin: number, now: number) =>
  held.map((m: any) => ({
    id: m.id,
    from: m.from,
    sentAt: m.sentAt,
    ageSec: Math.max(0, Math.floor((now - Date.parse(m.sentAt)) / 1000)),
    holder: "tender",
    handOverAt: new Date(reportWindowEnd(m, reportMin)).toISOString(),
  }));

/** The plain listing's closing line for N held reports. */
export const heldLine = (n: number): string => `${n} reports with the tender`;
