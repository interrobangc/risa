// The lanes a swap unpins (RISA-1508): which records lose their account is said here; sessions reads and
// writes them.
import { existsSync, readdirSync } from "node:fs";
import { readRecord, writeRecord } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";

/**
 * Whether a swap to ACCOUNT at SWAPAT (ms) unpins RECORD's session: it is stamped with another account,
 * and not after the swap (a lane moved since keeps its own). Pure.
 */
export function unpinned(record: SessionRecord | null, account: string, swapAt: number): boolean {
  if (typeof record?.account !== "string" || record.account === account) return false;
  const stamped = typeof record.accountAt === "string" ? Date.parse(record.accountAt) : NaN;
  return !(Number.isFinite(stamped) && Number.isFinite(swapAt) && stamped > swapAt);
}

/**
 * After a swap or `use` made ACCOUNT current at AT (an ISO time): drop `account` and `accountAt` from each
 * session record in DIR (a repo's `.loops/.sessions`) the swap unpins. Without this a record's account
 * outranks the current one, and the lane reopens on the old account. One that can't be read, or whose
 * file's name is no session's, is said and left, the rest still done. The names cleared.
 */
export function clearLaneAccounts(dir: string | null, account: string, at: string): string[] {
  if (!dir || !existsSync(dir)) return [];
  const swapAt = Date.parse(at);
  const recordIn = (name: string) => {
    try {
      return readRecord(dir, name);
    } catch (e) {
      console.error(`scheduling: ${name}.json passed over: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  const cleared: string[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json") || f.startsWith(".")) continue;
    const name = f.slice(0, -5);
    if (!unpinned(recordIn(name), account, swapAt)) continue;
    writeRecord(dir, name, { account: undefined, accountAt: undefined, accountLock: undefined });
    cleared.push(name);
  }
  return cleared;
}
