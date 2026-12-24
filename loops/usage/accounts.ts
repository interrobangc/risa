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
import { join } from "node:path";
import { isOwnAccount } from "../providers/door.ts";
import { timeOf } from "../shared/time-of.ts";
import { STALL_NO_RESET_MS, mergeReadings, readReadings, stallHolds, usageDirOf } from "./limits.ts";
import type { Merged, Reading } from "./limits.ts";

/** An account's merged reading; beside it, so never in a stored fact by accident, its two times and its last figure. */
export type AccountUsage = {
  usage: Merged;
  /** The newest time in its readings, a stale one's too; null with none. */
  readAt: number | null;
  /** When the last of its stalls that still hold ends (one with no reset: five hours on); null with none. */
  stalledUntil: number | null;
  /** Its fullest plan window whose reset is still ahead, in percent, however old the reading: use only grows until a reset. What a session knew of it before moving to another account counts. Null with none. */
  lastPercent: number | null;
  /** When that window resets; null with none. */
  lastResetsAt: number | null;
  /** Whether a rate limit met by a session that has since left it still holds: its reset is ahead, and no figure of the account has changed since. */
  leftLimited: boolean;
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
  const fullest = [ever.fiveHour, ever.sevenDay]
    .filter((w) => w !== null && w.resetsAt !== null)
    .sort((a, b) => (b?.percent ?? 0) - (a?.percent ?? 0) || (b?.resetsAt ?? 0) - (a?.resetsAt ?? 0))[0];
  // A figure that changed after the limit came with an answered call: the account works again.
  const changedAt =
    most(all.flatMap((r) => Object.values(r?.windows ?? {}).map((w) => timeOf(w?.changedAt)))) ?? 0;
  return {
    usage,
    readAt: most(mine.map(newestOf)),
    stalledUntil: most(
      usage.stalled.map((s) => s.resetsAt ?? (s.at === null ? null : s.at + STALL_NO_RESET_MS)),
    ),
    lastPercent: fullest?.percent ?? null,
    lastResetsAt: fullest?.resetsAt ?? null,
    leftLimited: left.some(
      (l) => stallHolds(l?.stalled, now) && changedAt <= (timeOf(l?.stalled?.at) ?? Infinity),
    ),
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
