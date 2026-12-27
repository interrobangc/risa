// The words for a reading of the limits (limits.ts): `risa usage`'s lines, status' one line, a status
// line's own text and what a session's usage is called. Pure but for the project's command name.
import { toolCmd } from "../config/config.ts";
import { onOwnAccount } from "../providers/door.ts";
import { span } from "../shared/span.ts";
import type { Merged, parseInput } from "./limits.ts";

/** The windows: the reading's name, and the label people read. */
export const WINDOWS = [
  ["fiveHour", "5h"],
  ["sevenDay", "7d"],
  ["spend", "spend"],
] as const;

/**
 * "14:05", or "Fri 09:00" when not on NOW's day, in TIMEZONE (default: local).
 */
export function clock(ms: number, now: number, timeZone?: string) {
  const opts = { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const time = new Intl.DateTimeFormat("en-GB", opts).format(ms);
  const day = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short" }).format(t);
  if (day(ms) === day(now)) return time;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" }).format(ms)} ${time}`;
}

/** "resets 14:05, in 2h" or "reset unknown". */
const resetNote = (ms: number | null, now: number, tz: string | undefined) =>
  ms === null ? "reset unknown" : `resets ${clock(ms, now, tz)}, in ${span(ms - now)}`;

const pct = (p: number) => `${Math.round(p)}%`;

/** STALLED's sessions in a phrase, or "". */
function stalledNote(stalled: Merged["stalled"], what: string, now: number, tz: string | undefined) {
  if (!stalled.length) return "";
  const names = stalled.map((s) => s.session).join(", ");
  const reset = stalled.map((s) => s.resetsAt).filter((t) => t !== null);
  const when = reset.length ? `, ${resetNote(Math.max(...reset), now, tz)}` : "";
  return `stopped on ${what}: ${names}${when}`;
}

/** Each model's own limit that stopped sessions: its name, and those. */
const byModel = (u: Merged) =>
  [...new Set(u.modelStalled.map((s) => s.model))].map(
    (model) => [model, u.modelStalled.filter((s) => s.model === model)] as const,
  );

/**
 * `status`'s line: each window's use and reset, or unknown. Pure.
 */
export function statusLine(
  u: Merged,
  { now, staleMs, timeZone }: { now: number; staleMs: number; timeZone?: string },
) {
  const parts = [];
  if (!u.known) parts.push(`unknown (no reading in the last ${span(staleMs)})`);
  for (const [name, label] of WINDOWS) {
    const w = u[name];
    if (w) parts.push(`${label} ${pct(w.percent)} (${resetNote(w.resetsAt, now, timeZone)})`);
  }
  if (u.known && u.at !== null) parts.push(`read ${span(now - u.at)} ago`);
  let line = `USAGE: ${parts.join(" · ")}`;
  if (u.overage) line += "; over the plan limit (extra usage)";
  const stalled = stalledNote(u.stalled, "a limit", now, timeZone);
  if (stalled) line += `; ${stalled}`;
  for (const [model, of] of byModel(u))
    line += `; ${stalledNote(of, `the ${model} limit alone`, now, timeZone)}`;
  return `${line} (${toolCmd.prd} usage)`;
}

/**
 * `usage`: the merged reading in lines. Pure.
 */
export function report(
  u: Merged,
  { now, staleMs, timeZone }: { now: number; staleMs: number; timeZone?: string },
) {
  const lines = [];
  if (!u.known)
    lines.push(
      `Usage: unknown: no current reading (none in the last ${span(staleMs)}; a status line writes one per session)`,
    );
  else
    lines.push(
      `Usage, read ${u.at === null ? "?" : `${span(now - u.at)} ago`} from ${u.sessions} session${u.sessions === 1 ? "" : "s"}:`,
    );
  const labels = { fiveHour: "5-hour", sevenDay: "weekly", spend: "spend limit" };
  for (const [name] of WINDOWS) {
    const w = u[name];
    if (!w) continue;
    const usd =
      w.usedUsd !== undefined && w.limitUsd !== undefined
        ? ` ($${w.usedUsd.toFixed(2)} of $${w.limitUsd.toFixed(2)}${w.period ? `, ${w.period}` : ""})`
        : "";
    lines.push(
      `  ${labels[name].padEnd(11)} ${pct(w.percent).padStart(4)}${usd}  ${resetNote(w.resetsAt, now, timeZone)}`,
    );
  }
  if (u.overage) lines.push("Over the plan limit: anything more is extra usage, if it's on.");
  for (const s of u.stalled)
    lines.push(
      `Stopped on a limit: ${s.session}${s.at === null ? "" : ` ${span(now - s.at)} ago`} (${s.error}), ${resetNote(s.resetsAt, now, timeZone)}`,
    );
  for (const s of u.modelStalled)
    lines.push(
      `Stopped on the ${s.model} limit alone, the account goes on: ${s.session}${s.at === null ? "" : ` ${span(now - s.at)} ago`}, ${resetNote(s.resetsAt, now, timeZone)}`,
    );
  if (u.spendLimit)
    lines.push(
      "A spend limit is set: only turning extra usage off in the account fully guarantees nothing is spent past the plan.",
    );
  return `${lines.join("\n")}\n`;
}

/** The status line's own text: this input's windows, or "". Pure. */
export function ownLine(parsed: NonNullable<ReturnType<typeof parseInput>>) {
  return WINDOWS.flatMap(([name, label]) => {
    const w = parsed.windows[name];
    return w ? [`${label} ${pct(w.percent)}`] : [];
  }).join(" · ");
}

/** What a line calls the usage a session on CLI is judged by. */
export const usageWord = (cli: string | null | undefined) => {
  const own = onOwnAccount(cli);
  return own ? `${own.label} usage` : "usage";
};
