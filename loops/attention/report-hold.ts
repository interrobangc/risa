// The hold on a report message, and the limit on a message left undone: what a message means to its
// reader, so not messaging's (loops/messaging/PAGE.md).
//
// A report message is left to the tender while both a coordinator and a tender are live, for reportMin
// minutes from its `sentAt` (the sender's clock, for one from another machine: picked up late, it may
// be the coordinator's at once). Till then the coordinator's listing leaves it out, neither delivered nor
// done; after it the report is the coordinator's. One owner at a time.
//
// Any other message undone past UNDONE_MIN minutes while a coordinator is live is one the coordinator
// isn't reading: the tender nudges it, once a message (staleUndone).
import { idOf } from "../shared/folder-seq.ts";
import type { Live } from "./reach.ts";

/** How long a report message is left to a live tender, in minutes (RISA_REPORT_MIN). */
export const REPORT_MIN = 30;
/** How long a message may wait undone before the tender nudges a live coordinator, in minutes (RISA_UNDONE_MIN). */
export const UNDONE_MIN = 30;

const REPORT_OPENING = /^Report \([^)\n]+\) from /;
type Env = Record<string, string | undefined>;
/** Who a report is left to, and past whom. */
export type Holders = Pick<Live, "tender" | "coordinator">;

/** A minutes setting of ENV (0 or more), else FALLBACK. */
const minutesOf = (value: string | undefined, fallback: number): number => {
  const n = value == null || value === "" ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
/** The report window, in minutes. */
export const reportMinOf = (env: Env = process.env): number => minutesOf(env.RISA_REPORT_MIN, REPORT_MIN);
/** The undone limit, in minutes. */
export const undoneMinOf = (env: Env = process.env): number => minutesOf(env.RISA_UNDONE_MIN, UNDONE_MIN);

/** Whether TEXT is a report message, by how one opens. */
export const isReport = (text: unknown): boolean => typeof text === "string" && REPORT_OPENING.test(text);

/** When a report's window ends, in ms. */
export const reportWindowEnd = (message: { sentAt: string }, reportMin: number = REPORT_MIN): number =>
  Date.parse(message.sentAt) + reportMin * 60_000;

/** Whether a message is left to the tender now. */
export const leftToTender = (
  message: { text: string; sentAt: string; doneAt?: string | null },
  { tender, coordinator }: Holders,
  now: number = Date.now(),
  reportMin: number = REPORT_MIN,
): boolean =>
  !message.doneAt &&
  isReport(message.text) &&
  tender &&
  coordinator &&
  now < reportWindowEnd(message, reportMin);

/** LIST's messages left to the tender, and the others. LIVE is asked only when LIST has an undone report. */
export function heldReports<M extends { text: string; sentAt: string; doneAt?: string | null }>(
  list: M[],
  {
    live,
    reportMin = REPORT_MIN,
    now = Date.now(),
  }: { live: () => Holders; reportMin?: number; now?: number },
): { shown: M[]; held: M[] } {
  if (!list.some((m) => !m.doneAt && isReport(m.text))) return { shown: list, held: [] };
  const holders = live();
  const isHeld = (m: M) => leftToTender(m, holders, now, reportMin);
  return { shown: list.filter((m) => !isHeld(m)), held: list.filter(isHeld) };
}

/** The console's rows for the HELD reports: each with its age in seconds, its holder and when it is handed over. */
export const heldRows = (
  held: { id: string; from: unknown; sentAt: string }[],
  reportMin: number,
  now: number,
) =>
  held.map((m) => ({
    id: m.id,
    from: m.from,
    sentAt: m.sentAt,
    ageSec: Math.max(0, Math.floor((now - Date.parse(m.sentAt)) / 1000)),
    holder: "tender",
    handOverAt: new Date(reportWindowEnd(m, reportMin)).toISOString(),
  }));

/** The plain listing's closing line for N held reports. */
export const heldLine = (n: number): string => `${n} reports with the tender`;

/** The messages undone for over MIN minutes, oldest first (RISA-1493). */
export const staleUndone = <M extends { id: string; sentAt: string; doneAt?: string | null }>(
  messages: M[],
  now: number = Date.now(),
  min: number = UNDONE_MIN,
): M[] =>
  messages
    .filter((m) => !m.doneAt && now - Date.parse(m.sentAt) > min * 60_000)
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));
