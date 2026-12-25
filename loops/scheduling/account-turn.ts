// The round-robin pick (RISA-2660): which account a start opens on when lanes alternate. Pure. No pointer
// is kept: the turn is read off what runs, so every machine reaches the same answer from the claims.
import { readingText, usableAccounts } from "./account-choice.ts";
import type { HeadroomFacts } from "./account-choice.ts";
import type { Account } from "../providers/door.ts";

/** A time (an ISO string or ms) in ms; none, or one that doesn't read: 0, the oldest. */
const msOf = (t: unknown): number => {
  const n = typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;
  return Number.isFinite(n) ? n : 0;
};

/**
 * The account a start opens on in turn: of the usable accounts (usableAccounts, the test every mode
 * shares), the one with the fewest lanes in LANESBYACCOUNT (the fleet's count); a tie goes to the account
 * started on longest ago (STARTEDAT: each account's newest start, by name; none counts as oldest), then
 * the config's order. Null with no accounts, or when every one is passed over.
 */
export function turnAccount(
  facts: HeadroomFacts & { startedAt?: Record<string, string | number | undefined> },
): { account: Account; why: string } | null {
  if (!facts.accounts?.length) return null;
  const { usable, passed } = usableAccounts(facts);
  if (!usable.length) return null;
  const lanes = (name: string) => facts.lanesByAccount?.[name] ?? 0;
  const started = (name: string) => msOf(facts.startedAt?.[name]);
  const [first] = [...usable].sort(
    (x, y) => lanes(x.a.name) - lanes(y.a.name) || started(x.a.name) - started(y.a.name) || x.i - y.i,
  );
  const counts = usable.map((u) => `${u.a.name} ${lanes(u.a.name)}`).join(", ");
  const head =
    usable.length > 1
      ? `round robin: the fewest lanes across the fleet (${counts}), ${readingText(first)}`
      : `round robin: the one usable, ${readingText(first)}`;
  return { account: first.a, why: `${head}${passed.length ? `; passed over ${passed.join(", ")}` : ""}` };
}
