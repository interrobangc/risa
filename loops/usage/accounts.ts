// Each account's reading, and the folder the readings are in (RISA-4926): the one merge per account,
// for dispatch, fleet and the notice alike.
//
//   usageFolder(main)            a main checkout's readings: <main>/.loops/.usage
//   usageFolders(own, repos)     every folder of this machine: this repo's OWN, then each configured repo's
//   usageFolderFor(main, env)    the same, unless ENV names another (usageDirOf)
//   accountReading(readings, account, { now, staleMs })
//       ACCOUNT's own readings merged (limits.ts mergeReadings), a program's own account included; null
//       is Claude Code's default, the readings with no account. Pure.
//   readAccounts({ folders, accounts, now, staleMs })
//       that for each of ACCOUNTS over every folder: a folder named twice is read once, an empty one
//       skipped, one that isn't there has none; readings under a program's own account are left out.
//   lastLimits({ folders, asked })
//       every account the readings or ASKED name, a program's own too: each limit's last figure, however old
//       and though its reset has passed (the hub's table of limits; placement asks readAccounts)
//   nextAsked(before, windows, { account, now })
//       what an account's program said of its limits when asked, after what it said before
import { join } from "node:path";
import { isOwnAccount } from "../providers/door.ts";
import type { InputWindow, LimitName, LimitsAnswer } from "../providers/door.ts";
import { finite } from "../shared/finite.ts";
import { timeOf } from "../shared/time-of.ts";
import {
  mergeReadings,
  nextReading,
  readReadings,
  sameReset,
  stallEnd,
  stallHolds,
  usageDirOf,
} from "./limits.ts";
import type { Merged, Reading } from "./limits.ts";

/**
 * What was last known of an account, however old, while it can still hold: use only grows until a window
 * resets. What a session knew of it before moving to another account counts.
 */
export type LastUse = {
  /** Its plan windows whose reset is still ahead. */
  windows: { percent: number; resetsAt: number }[];
  /** When a rate limit met by a session that has since left it ends (one with no reset: five hours on); null with none, or once a figure of the account has changed since. */
  limitedUntil: number | null;
  /** When that limit was met (the newest of them); null with none, or when it isn't known. */
  limitedAt?: number | null;
  /** When a figure of the account last changed, in any reading of it here; null when none says. */
  changedAt?: number | null;
};

/** An account's merged reading; beside it, so never in a stored fact by accident, its two times and its last use. */
export type AccountUsage = {
  usage: Merged;
  /** The newest time in its readings, a stale one's too; null with none. */
  readAt: number | null;
  /** When the last of its stalls that still hold ends (one with no reset: five hours on); null with none. */
  stalledUntil: number | null;
  last: LastUse;
};

/** MAIN's readings folder. */
export const usageFolder = (main: string) => join(main, ".loops", ".usage");

/** The folders this machine's readings are in: this repo's OWN, then each configured repo's; REPOS none with no config. */
export const usageFolders = (own: string, repos: readonly { path: string }[] = []) => [
  own,
  ...repos.map((r) => usageFolder(r.path)),
];

/** The readings folder ENV names, else MAIN's. */
export const usageFolderFor = (main: string, env: NodeJS.ProcessEnv = process.env) =>
  usageDirOf(env) ?? usageFolder(main);

const most = (values: (number | null)[]) => {
  const known = values.filter((t) => t !== null);
  return known.length ? Math.max(...known) : null;
};

/** The newest time in READING: its own `at`, or any window's. */
const newestOf = (reading: Reading | null) =>
  most([reading?.at, ...Object.values(reading?.windows ?? {}).map((w) => w?.at)].map((t) => timeOf(t)));

/** ACCOUNT's reading from every session's READINGS. Pure. */
export function accountReading(
  readings: readonly (Reading | null)[],
  account: string | null,
  { now, staleMs }: { now: number; staleMs: number },
): AccountUsage {
  const mine = readings.filter((r) => (r?.account ?? null) === account);
  const usage = mergeReadings(mine, { now, staleMs });
  const left = readings
    .flatMap((r) => (Array.isArray(r?.left) ? r.left : []))
    .filter((l) => (l?.account ?? null) === account);
  const all = [...mine, ...left];
  const ever = mergeReadings(all, { now, staleMs: Infinity });
  // A figure that changed after the limit came with an answered call: the account works again.
  const changedAt =
    most(all.flatMap((r) => Object.values(r?.windows ?? {}).map((w) => timeOf(w?.changedAt)))) ?? 0;
  // The limits met by sessions that have since left the account, and that still hold.
  const held = left.flatMap(({ stalled: s }) => {
    const at = timeOf(s?.at);
    return stallHolds(s, now) && changedAt <= (at ?? Infinity) ? [{ at, until: stallEnd(s) }] : [];
  });
  return {
    usage,
    readAt: most(mine.map(newestOf)),
    stalledUntil: most(usage.stalled.map(stallEnd)),
    last: {
      windows: [ever.fiveHour, ever.sevenDay].flatMap((w) =>
        w && w.resetsAt !== null ? [{ percent: w.percent, resetsAt: w.resetsAt }] : [],
      ),
      limitedUntil: most(held.map((h) => h.until)),
      limitedAt: most(held.map((h) => h.at)),
      changedAt: changedAt || null,
    },
  };
}

/** Each of ACCOUNTS' reading (by its key) over FOLDERS. READ: a folder's readings (tests). */
export function readAccounts({
  folders,
  accounts,
  now,
  staleMs,
  read = readReadings,
}: {
  folders: readonly (string | null | undefined)[];
  accounts: readonly (string | null)[];
  now: number;
  staleMs: number;
  read?: (dir: string) => Reading[];
}): Map<string | null, AccountUsage> {
  // A program's own readings stay in: one may hold what its session knew of a Claude account it left.
  const all = [...new Set(folders)].flatMap((dir) => (dir ? read(dir) : []));
  return new Map(
    accounts.map((key) => [key, accountReading(isOwnAccount(key) ? [] : all, key, { now, staleMs })]),
  );
}

/** What an account's program said of its limits, asked with no session: as readings, the one of Fable's own weekly limit apart, which no session reports. */
export type Asked = { own: Reading; fable: Reading };

/** BEFORE, then WINDOWS as ACCOUNT's program answered at NOW: one it didn't give keeps its last figure, and one restated the time it changed. Pure. */
export function nextAsked(
  before: Asked | null | undefined,
  windows: LimitsAnswer["windows"],
  { account, now }: { account: string | null; now: number },
): Asked {
  const { five_hour: fiveHour, weekly: sevenDay, "weekly:fable": fable } = windows;
  const next = (was: Reading | undefined, given: Partial<Record<"fiveHour" | "sevenDay", InputWindow>>) =>
    nextReading(was, { windows: given }, { session: "asked", pid: null, now, account });
  return {
    own: next(before?.own, { ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) }),
    fable: next(before?.fable, fable ? { sevenDay: fable } : {}),
  };
}

/** A limit's last figure, its times in ms: when it was read, and when it last changed. */
export type LastFigure = { percent: number; resetsAt: number | null; at: number; changedAt: number };

/**
 * The window NAME's last figure in READINGS: the one that changed last, whatever its reset (after a change of
 * login the former one's may be later), then the higher percent, then the later read. One with no time of its
 * change counts as changed first. Read when any reading last held that figure: another may have confirmed it since.
 */
function lastFigure(readings: readonly Reading[], name: "fiveHour" | "sevenDay"): LastFigure | null {
  const all = readings.flatMap((r) => {
    const w = r?.windows?.[name];
    const [percent, at] = [finite(w?.percent), timeOf(w?.at)];
    if (!w || percent === null || at === null) return [];
    const resetsAt = w.resetsAt == null ? null : timeOf(w.resetsAt);
    return [{ percent, resetsAt, at, changedAt: timeOf(w.changedAt) }];
  });
  const [last] = all.sort(
    (a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0) || b.percent - a.percent || b.at - a.at,
  );
  if (!last) return null;
  const same = all.filter((f) => f.percent === last.percent && sameReset(f.resetsAt, last.resetsAt));
  return { ...last, at: Math.max(...same.map((f) => f.at)), changedAt: last.changedAt ?? last.at };
}

/**
 * Each account's last figures by limit, over FOLDERS and ASKED (by account key): of a session's figure and an
 * asked one, that which changed last (not mergeReadings, whose order by reset is placement's). READ: a folder's readings (tests).
 */
export function lastLimits({
  folders,
  asked,
  read = readReadings,
}: {
  folders: readonly (string | null | undefined)[];
  asked: ReadonlyMap<string | null, Asked>;
  read?: (dir: string) => Reading[];
}): Map<string | null, Partial<Record<LimitName, LastFigure>>> {
  const byAccount = new Map<string | null, Reading[]>([...asked].map(([key, { own }]) => [key, [own]]));
  for (const r of [...new Set(folders)].flatMap((dir) => (dir ? read(dir) : [])))
    for (const one of [r, ...(Array.isArray(r.left) ? r.left : [])]) {
      const key = one?.account ?? null;
      const mine = byAccount.get(key);
      if (mine) mine.push(one);
      else byAccount.set(key, [one]);
    }
  return new Map(
    [...byAccount].map(([key, readings]) => {
      const fable = asked.get(key)?.fable;
      const figures = {
        five_hour: lastFigure(readings, "fiveHour"),
        weekly: lastFigure(readings, "sevenDay"),
        "weekly:fable": fable ? lastFigure([fable], "sevenDay") : null,
      };
      return [key, Object.fromEntries(Object.entries(figures).filter(([, f]) => f))];
    }),
  );
}
