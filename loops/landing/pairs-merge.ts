// The context pairs' counts (loops/checks/context-pairs.json) in a merge of two branches that each
// moved some (RISA-4819): each side's change is added up, so the merged number is the merge base's
// plus both. Where one side took the same import away as the other, or the sum is wrong some other
// way, `pnpm contexts` says so on the merged tree. sync-changelog.ts writes it in a sync's merge, and
// codex-review.ts takes a merge that is exactly it for a plain one, so a finished review carries.

/** Risa's allowed context pairs (context-report.ts's PAIRS_PATH, not imported: land's tests stub that check). */
export const PAIRS_FILE = "loops/checks/context-pairs.json";

type Pairs = { allowed: Record<string, number>; rest: string };

/** TEXT's pairs, and all else in it; null when it isn't the list. */
function parsePairs(text: string): Pairs | null {
  try {
    const { allowed, ...rest } = JSON.parse(text);
    if (typeof allowed !== "object" || allowed === null || Array.isArray(allowed)) return null;
    if (!Object.values(allowed).every((n) => Number.isInteger(n) && (n as number) > 0)) return null;
    return { allowed, rest: JSON.stringify(rest) };
  } catch {
    // fallback: a side that doesn't parse leaves the file to git's merge, which reports a conflict
    return null;
  }
}

/**
 * The list a merge of BRANCH and TRUNK (from BASE) should leave: each pair's number in BASE plus what
 * each side changed it by, a pair at none or that both sides took out left out, sorted. Null when a side can't be read, holds
 * more than the pairs that the other hasn't, or a number would go below none.
 */
export function rebuildPairs({
  branch,
  trunk,
  base,
}: {
  branch: string;
  trunk: string;
  base: string;
}): string | null {
  const [b, t, o] = [branch, trunk, base].map(parsePairs);
  if (!b || !t || !o || b.rest !== t.rest) return null;
  const allowed: Record<string, number> = {};
  for (const pair of [...new Set([...Object.keys(b.allowed), ...Object.keys(t.allowed)])].sort()) {
    const n = (b.allowed[pair] ?? 0) + (t.allowed[pair] ?? 0) - (o.allowed[pair] ?? 0);
    if (n < 0) return null;
    if (n) allowed[pair] = n;
  }
  return `${JSON.stringify({ allowed, ...JSON.parse(b.rest) }, null, 2)}\n`;
}

/** Whether MERGED is what rebuildPairs makes of the other three, its pairs in any order. */
export function pairsAddUp(sides: { branch: string; trunk: string; base: string }, merged: string): boolean {
  const want = parsePairs(rebuildPairs(sides) ?? "");
  const got = parsePairs(merged);
  if (!want || !got || want.rest !== got.rest) return false;
  const pairs = Object.keys(want.allowed);
  return (
    pairs.length === Object.keys(got.allowed).length &&
    pairs.every((pair) => want.allowed[pair] === got.allowed[pair])
  );
}
