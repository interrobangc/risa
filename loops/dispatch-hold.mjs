// The dispatcher pause that lifts itself (chore-automation, US 5, RISA-1501):
// `risa dispatch --pause --until RISA-n [<why>]` stores `paused.until`, and each tick, before
// the pick, a pause whose item is in a shipped release (loops/releases.mjs) is lifted.
//
//   holdLifts(paused, releases)   the release carrying paused.until (the lowest-versioned,
//                                 releaseCarrying), or null; null for a pause without `until`
//   untilId(arg, ids)             ARG as an item id (normalized: a former-prefix id reads as
//                                 its current one), or null when it isn't one
//
// Both are pure; the tick in loops/dispatch.mjs reads the releases and acts.
import { backlogIds } from "./config.mjs";
import { releaseCarrying } from "./releases.mjs";

/**
 * The release that lifts PAUSED, or null (no pause, no `until`, or no release carries it).
 * @param {{ until?: string | null } | null | undefined} paused
 * @param {import("./releases.mjs").Release[]} releases
 * @returns {import("./releases.mjs").Release | null}
 */
export function holdLifts(paused, releases) {
  if (!paused?.until) return null;
  return releaseCarrying(paused.until, releases);
}

/**
 * ARG as a backlog item id, normalized (`b-772` → `RISA-772` where B is the former prefix),
 * or null when it isn't an id's shape (a bare number is refused).
 * @param {string | null | undefined} arg
 * @param {ReturnType<typeof backlogIds>} [ids]
 * @returns {string | null}
 */
export function untilId(arg, ids = backlogIds()) {
  if (!arg || !ids.is(arg)) return null;
  return ids.normalize(arg);
}
