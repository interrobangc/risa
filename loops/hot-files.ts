// A PRD row's hot files (the registry's Hot files cell, RISA-2806): the paths no topic
// ever holds, and the overlap check every reader runs on what is left.
//
//   - NEVER_HOT: `docs/context-map.json` (the user, ledger p202, 2026-12-07: easy to
//     resolve, and `pnpm check` catches a bad merge). `prd set … hot=` drops it on write.
//   - liveHot(hot): a row's hot files without NEVER_HOT, so a row written before this
//     still holds it and conflicts on it with nothing (`prd list`, the dispatcher, check-plan).
//   - hotCollision(a, b): the first pair of live prefixes that collide (one starts with the
//     other, as plain text), the longer one; null when none does.

/** The paths a row's hot files never hold. */
export const NEVER_HOT: readonly string[] = ["docs/context-map.json"];

/** A row's hot files without the ones no topic holds. */
export function liveHot(hot: readonly string[] = []): string[] {
  return hot.filter((h) => !NEVER_HOT.includes(h));
}

/** The first pair of live hot-file prefixes that collide, the longer one; null when none does. */
export function hotCollision(a: readonly string[] = [], b: readonly string[] = []): string | null {
  for (const x of liveHot(a))
    for (const y of liveHot(b)) {
      if (!x || !y) continue;
      if (x.startsWith(y)) return x;
      if (y.startsWith(x)) return y;
    }
  return null;
}
