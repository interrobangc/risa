// Which account swap a session goes by (RISA-5636): the one its launch had seen, which the launch leaves in the
// session's environment, and the one in force now. The context hook tells a session of a later swap alone: its
// launch chose its account knowing the one before, with what no hook can ask (the fleet's lock), and a fresh
// session would open on that account again.
import { accountStatePath, readAccountState, type Account } from "../providers/door.ts";

/** The variable a launch leaves the marks in (swapsSeen); a session from an older release has none. */
export const SWAP_SEEN = "RISA_SWAP_SEEN";

/**
 * The swap the session recorded as RECORD goes by now: its LANE, the account of ACCOUNTS its record names, moved at
 * the record's `accountAt`; with none, the machine's own swap, at the state file's. `mark` tells one from any other.
 */
export function swapNow(
  record: Record<string, unknown> | null,
  accounts: Account[],
  env: NodeJS.ProcessEnv,
): { lane: Account | null; at: string; mark: string } {
  const lane = accounts.find((a) => a.name === record?.account) ?? null;
  const at = lane ? String(record?.accountAt ?? "") : (readAccountState(accountStatePath(env))?.at ?? "");
  return { lane, at, mark: `${lane ? "lane" : "machine"}:${at}` };
}

/**
 * What a launch leaves in SWAP_SEEN: the marks of its record's own move and of the machine's swap both, as a record may
 * name an account for its launch alone (a planner's claim, step-start.ts).
 */
export const swapsSeen = (
  record: Record<string, unknown> | null,
  accounts: Account[],
  env: NodeJS.ProcessEnv,
) => [...new Set([swapNow(record, accounts, env).mark, swapNow(null, accounts, env).mark])].join(" ");

/** Whether the launch that left ENV had seen the swap of MARK. */
export const sawSwap = (env: NodeJS.ProcessEnv, mark: string) =>
  (env[SWAP_SEEN] ?? "").split(" ").includes(mark);
