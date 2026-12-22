// The topics as `prd list` gives them, worked out from what the commands gathered: a row's counts
// and state, its hot files as paths, where its waiting items are filed. Pure, as topics.ts is.
import { liveHot } from "../loops/config/config.ts";
import { BacklogError } from "./items.ts";
import { WAITING, stateOf } from "./topics.ts";
import type { Form } from "./form.ts";
import type { Item } from "./items.ts";
import type { Facts, Position, Row } from "./topics.ts";

// ---- the repo's areas -------------------------------------------------------

/**
 * The repo's areas, as its map names them: a hot file may claim one whole (`context:<name>`,
 * RISA-1908). The caller reads the map and hands this in.
 */
export interface Areas {
  names: string[];
  /** HOT with each claimed area as its paths. */
  paths: (hot: string[]) => string[];
}

const AREA = "context:";
const claims = (hot: string[]) => hot.filter((h) => h.startsWith(AREA));
/** Whether HOT claims an area, so its reader needs the map. */
export const claimsArea = (hot: string[]): boolean => claims(hot).length > 0;

/** HOT's claims that AREAS doesn't name: all of them with no map. */
export const unknownAreas = (hot: string[], areas: Areas | null): string[] =>
  claims(hot).filter((h) => !areas?.names.includes(h.slice(AREA.length)));

/** HOT as paths, each once: a claimed area as its own, a claim with no map as none. */
export const hotPaths = (hot: string[], areas: Areas | null): string[] =>
  areas && claimsArea(hot) ? areas.paths(hot) : [...new Set(hot.filter((h) => !h.startsWith(AREA)))];

// ---- redirects --------------------------------------------------------------

/**
 * The topic a waiting item filed into TOPIC lands in: the project's `backlog.redirects` followed
 * (RISA-4346), TOPIC itself when none names it. A loop of redirects stops where it would repeat.
 */
export function redirectedTopic(config: Record<string, any>, topic: string): string {
  const redirects = (config.backlog?.redirects ?? {}) as Record<string, string | undefined>;
  const seen = new Set([topic]);
  let at = topic;
  for (let next = redirects[at]; next && !seen.has(next); next = redirects[at]) {
    seen.add(next);
    at = next;
  }
  return at;
}

/** A waiting ITEM filed into a redirected topic moved to its target; the target, or null when it stays. */
export function followRedirect(config: Record<string, any>, item: Item): string | null {
  if (!item.prd || !WAITING.includes(item.status)) return null;
  const to = redirectedTopic(config, item.prd);
  if (to === item.prd) return null;
  item.prd = to;
  return to;
}

// ---- a topic's items --------------------------------------------------------

/** How many of ITEMS are in one of STATUSES, by topic. */
export function countByTopic(items: Item[], ...statuses: string[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const i of items) if (i.prd && statuses.includes(i.status)) n.set(i.prd, (n.get(i.prd) ?? 0) + 1);
  return n;
}

/** ROWS as `prd list --json` has them: each with its worked-out state, its hot files as paths and its items' counts. */
export function listed(
  { form, config, areas }: { form: Form; config: Record<string, any>; areas: () => Areas | null },
  rows: Row[],
  items: Item[],
  facts: Facts,
) {
  // Unfinished items: the pick's spent-row rule reads them (RISA-1166).
  const open = countByTopic(items, "triaged", "in-progress");
  return rows.map((r) => {
    const triaged = items.filter((i) => i.prd === r.topic && i.status === "triaged");
    const redirect = redirectedTopic(config, r.topic);
    return {
      ...r,
      // A row written before RISA-2806 may still hold a path no topic holds: left out (the
      // project's own `hot.never` too, RISA-3325).
      hot: liveHot(r.hot, form.never),
      hotPaths: liveHot(hotPaths(r.hot, claimsArea(r.hot) ? areas() : null), form.never),
      state: stateOf(r, facts),
      waiting: facts.waiting.get(r.topic) ?? 0,
      // The waiting items' ids: the dispatcher's memory of a parked standing topic reads them (RISA-1569).
      waitingIds: triaged.map((i) => i.id),
      // The waiting features: no fix a slice cuts, so the wave minimum leaves them out (RISA-2285).
      featureIds: triaged.filter((i) => i.type === "feature").map((i) => i.id),
      open: open.get(r.topic) ?? 0,
      blocked: facts.blocked?.get(r.topic) ?? 0,
      // Where the project files this topic's waiting items (backlog.redirects): the dispatcher
      // doesn't count the ones still here (RISA-4233).
      ...(redirect === r.topic ? {} : { redirect }),
    };
  });
}

// ---- where a row goes -------------------------------------------------------

/** "--first", "--last", "--before T", "--after T" as a position (or `fallback`). */
export function position(
  opts: Record<string, string | true | undefined>,
  fallback: Position | null,
): Position {
  const given = [
    opts.first && { first: true as const },
    opts.last && { last: true as const },
    opts.before !== undefined && { before: opts.before as string },
    opts.after !== undefined && { after: opts.after as string },
  ].flatMap((p) => (p ? [p] : []));
  if (given.length > 1) throw new BacklogError("give one of --first, --last, --before, --after");
  if (!given.length && !fallback)
    throw new BacklogError("where to? --first, --last, --before T or --after T");
  return given[0] ?? (fallback as Position);
}
