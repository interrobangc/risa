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
import { STALL_NO_RESET_MS, mergeReadings, readReadings, usageDirOf } from "./limits.ts";
import type { Merged, Reading } from "./limits.ts";

/** An account's merged reading; beside it, so never in a stored fact by accident, its two times and its last figure. */
export type AccountUsage = {
  usage: Merged;
  /** The newest time in its readings, a stale one's too; null with none. */
  readAt: number | null;
  /** When the last of its stalls that still hold ends (one with no reset: five hours on); null with none. */
  stalledUntil: number | null;
  /** Its fullest plan window whose reset is still ahead, in percent, however old the reading: use only grows until a reset. Null with none. */
  lastPercent: number | null;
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
  const ever = mergeReadings(mine, { now, staleMs: Infinity });
  return {
    usage,
    readAt: most(mine.map(newestOf)),
    stalledUntil: most(
      usage.stalled.map((s) => s.resetsAt ?? (s.at === null ? null : s.at + STALL_NO_RESET_MS)),
    ),
    lastPercent: most(
      [ever.fiveHour, ever.sevenDay].map((w) => (w && w.resetsAt !== null ? w.percent : null)),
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
  const all = [...new Set(folders)]
    .flatMap((dir) => (dir ? read(dir) : []))
    .filter((r) => !isOwnAccount(r.account));
  return new Map(accounts.map((key) => [key, accountReading(all, key, { now, staleMs })]));
}
