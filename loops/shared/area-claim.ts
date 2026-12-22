// A hot-list entry that claims a whole area of the repo, `context:<name>` (RISA-1908): its one form, for
// the backlog, which keeps the entries, and the context map, which knows an area's paths. Pure.

const CLAIM = "context:";

/** The area ENTRY claims, or undefined for a path. */
export const claimedArea = (entry: string): string | undefined =>
  entry.startsWith(CLAIM) ? entry.slice(CLAIM.length) : undefined;

/** Whether HOT claims any area, so its reader needs the map. */
export const claimsArea = (hot: string[]): boolean => hot.some((e) => claimedArea(e) !== undefined);

/**
 * HOT as path prefixes, each once: a claimed area as PATHSOF gives it (undefined, an area not known:
 * no paths), the rest kept as written.
 */
export function hotAsPaths(hot: string[], pathsOf: (area: string) => string[] | undefined): string[] {
  return [
    ...new Set(
      hot.flatMap((entry) => {
        const area = claimedArea(entry);
        return area === undefined ? [entry] : (pathsOf(area) ?? []);
      }),
    ),
  ];
}
