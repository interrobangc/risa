// The usage notice (chore-automation, RISA-1503): the watchdog tells the user once when an
// account's 5-hour or weekly window reaches the line the machine config sets
// (`usage.notice`, machine.ts noticeLinesOf; off when unset), so no session keeps a usage
// watch of its own.
//
//   accountReadings(readings, { now, staleMs, nameOf })
//       each Claude account's merged reading (limits.ts mergeReadings over that account's
//       readings only; a Codex run's, under a `codex:` account, skipped): [{ account,
//       fiveHour, weekly }], each window { percent, resetsAt } or null. Pure.
//   noticeDue(readings, notice, told)
//       the notices due: { account, window, percent, line, resetsAt } for each account and
//       window at or over its line whose key (noticeKey: `<account>:<window>:<resetsAt>`)
//       isn't in TOLD; a reset within a minute of a told one is the same window (a
//       reading's rounding). None with no NOTICE, for a window it leaves out, or a window
//       with no reset time (it can't be told once). Pure.
//   tellUsage(due, { file, put })
//       files each notice (FILE: the ask system's pushed notice, asks.ts `notice`) and then
//       marks it told (PUT: the hub's `usage-notice` record, loops/store/hub-kinds.ts putHubRecord).
//       Throws what either throws (a down hub: HubDown); the rest of DUE waits for the next
//       tick. Returns the notices told.
//
// The hub record is the told set: two machines reading the same account tell it once, and a
// new reset time (the window rolled over) is a new key, so the next window tells again.
import { isOwnAccount } from "../providers/door.ts";
import { mergeReadings } from "./limits.ts";

/** The notice's windows: the machine config's name, the reading's, and the label people read. */
export const NOTICE_WINDOWS = [
  ["fiveHour", "fiveHour", "5-hour"],
  ["weekly", "sevenDay", "weekly"],
] as const;

/** The hub record kind the told notices live in. */
export const NOTICE_KIND = "usage-notice";

/** The ask topic a notice is filed under. */
export const NOTICE_TOPIC = "usage";

/** Two resets this close are one window (limits.ts's rule). */
const SAME_RESET_MS = 60_000;

export type NoticeWindow = { percent: number; resetsAt: number | null };
export type AccountReading = { account: string; fiveHour: NoticeWindow | null; weekly: NoticeWindow | null };
export type Notice = {
  account: string;
  window: "fiveHour" | "weekly";
  percent: number;
  line: number;
  resetsAt: string;
};

/**
 * Each Claude account's merged reading (a `codex:` one skipped). NAMEOF names an account by its reading's `account` (the
 * Claude config folder, null for Claude Code's default). Pure.
 * READINGS: every session's (limits.ts readReadings).
 */
export function accountReadings(
  readings: any[],
  {
    now,
    staleMs,
    nameOf = (a) => a ?? "default",
  }: { now: number; staleMs: number; nameOf?: (account: string | null) => string },
): AccountReading[] {
  const by = new Map<string | null, any[]>();
  for (const r of readings) {
    if (!r || typeof r !== "object" || isOwnAccount(r.account)) continue;
    const a = r.account ?? null;
    by.set(a, [...(by.get(a) ?? []), r]);
  }
  const out: AccountReading[] = [];
  for (const [account, mine] of by) {
    const m = mergeReadings(mine, { now, staleMs });
    const win = (w: any) => (w ? { percent: w.percent, resetsAt: w.resetsAt } : null);
    out.push({ account: nameOf(account), fiveHour: win(m.fiveHour), weekly: win(m.sevenDay) });
  }
  return out.sort((x, y) => x.account.localeCompare(y.account));
}

/** A notice's hub key: `<account>:<window>:<resetsAt>`. */
export const noticeKey = (n: Pick<Notice, "account" | "window" | "resetsAt">) =>
  `${n.account}:${n.window}:${n.resetsAt}`;

const KEY = /^(.*):(fiveHour|weekly):([^:]*T.*)$/;

/**
 * The notices due. Pure.
 * READINGS: each account's (accountReadings). NOTICE: the lines (usage.notice). TOLD: the keys
 * already told (noticeKey).
 */
export function noticeDue(
  readings: AccountReading[],
  notice: Partial<Record<"fiveHour" | "weekly", number>> | null | undefined,
  told: Iterable<string>,
): Notice[] {
  if (!notice) return [];
  const toldList = [...told].flatMap((k) => {
    const m = KEY.exec(k);
    const at = m ? Date.parse(m[3]) : NaN;
    return m && Number.isFinite(at) ? [{ account: m[1], window: m[2], at }] : [];
  });
  const due: Notice[] = [];
  for (const r of readings)
    for (const [window] of NOTICE_WINDOWS) {
      const line = notice[window];
      const w = r[window];
      if (typeof line !== "number" || !w || w.resetsAt == null || w.percent < line) continue;
      const at = w.resetsAt;
      if (
        toldList.some(
          (t) => t.account === r.account && t.window === window && Math.abs(t.at - at) <= SAME_RESET_MS,
        )
      )
        continue;
      due.push({
        account: r.account,
        window,
        percent: w.percent,
        line,
        resetsAt: new Date(at).toISOString(),
      });
    }
  return due;
}

/**
 * The notice's text, as the user reads it on the phone.
 * WHEN: the reset time as read (default: ISO minutes, UTC).
 */
export function noticeText(
  n: Notice,
  when: (ms: number) => string = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + "Z",
) {
  const label = NOTICE_WINDOWS.find(([w]) => w === n.window)?.[2] ?? n.window;
  return `Usage: ${n.account} is at ${Math.round(n.percent)}% of its ${label} window (your notice line ${n.line}%); it resets ${when(Date.parse(n.resetsAt))}.`;
}

/**
 * File each notice, then mark it told. Throws what FILE or PUT throws.
 * Returns the notices told.
 */
export function tellUsage(
  due: Notice[],
  { file, put }: { file: (n: Notice) => unknown; put: (n: Notice) => unknown },
): Notice[] {
  const told: Notice[] = [];
  for (const n of due) {
    file(n);
    put(n);
    told.push(n);
  }
  return told;
}
