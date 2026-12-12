// The dispatcher pause that lifts itself (chore-automation, US 5, RISA-1501):
// `risa dispatch --pause --until RISA-n [<why>]` stores `paused.until`, and each tick, before
// the pick, a pause whose item is in a shipped release (loops/landing/releases.ts) is lifted.
//
//   holdLifts(paused, releases)   the release carrying paused.until (the lowest-versioned,
//                                 releaseCarrying), or null; null for a pause without `until`
//   untilId(arg, ids)             ARG as an item id (normalized: a former-prefix id reads as
//                                 its current one), or null when it isn't one
//
// Both are pure; the tick in loops/dispatch.mjs reads the releases and acts.
import { backlogIds } from "../config/config.mjs";
import { releaseCarrying } from "../landing/releases.ts";
import type { Release } from "../landing/releases.ts";

/**
 * The release that lifts PAUSED, or null (no pause, no `until`, or no release carries it).
 */
export function holdLifts(
  paused: { until?: string | null } | null | undefined,
  releases: Release[],
): Release | null {
  if (!paused?.until) return null;
  return releaseCarrying(paused.until, releases);
}

/**
 * ARG as a backlog item id, normalized (`b-772` → `RISA-772` where B is the former prefix),
 * or null when it isn't an id's shape (a bare number is refused).
 */
export function untilId(
  arg: string | null | undefined,
  ids: ReturnType<typeof backlogIds> = backlogIds(),
): string | null {
  if (!arg || !ids.is(arg)) return null;
  return ids.normalize(arg);
}
