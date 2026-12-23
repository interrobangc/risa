// What fleet asks of a rank (RISA-794), past what the backlog refuses itself: its lanes against the
// highest cap, its cites against the ledger, and which are closed or decided for the user, by the digests.
// Apart from fleet-records.ts, which programs load where no backlog/ is beside loops/. Pure.
import { closedRanks, placeOf } from "../../backlog/door.ts";
import type { MarkedRank, NewRank, Ranks } from "../../backlog/door.ts";
import { MAX_ROW_LANES } from "../scheduling/door.ts";
import { FleetError } from "./fleet-records.ts";
import type { Digests, Ledger, Pref } from "./fleet-records.ts";

/** Refuses ROW's lanes outside 0 to MAX_ROW_LANES, on a project row (the backlog refuses the rest). Pure. */
export function checkLanes({ project, topic = null, order = null, lanes = null }: NewRank) {
  if (topic !== null || order !== null || lanes === null) return;
  if (!(Number.isInteger(lanes) && lanes >= 0 && lanes <= MAX_ROW_LANES))
    throw new FleetError(
      `${placeOf({ project, topic })}: lanes is a whole number from 0 to ${MAX_ROW_LANES}, not ${lanes}`,
    );
}

/** Refuses a cite of ROW's that names no live entry of LEDGER. Pure. */
export function checkCites(ledger: Ledger, { project, topic = null, cites = [] }: NewRank) {
  const place = placeOf({ project, topic });
  for (const id of cites) {
    const p = ledger.prefs.find((e) => e.id === id);
    if (!p)
      throw new FleetError(
        `${place}: cites ${id}, and the ledger has no such entry${ledger.prefs.length ? ` (it has ${ledger.prefs.map((e) => e.id).join(", ")})` : ""}`,
      );
    if (p.droppedAt) throw new FleetError(`${place}: cites ${id}, dropped at ${p.droppedAt}`);
  }
}

/** Every rank, marked `closed` when its project's digest is there and lists no open row for its topic. Pure. */
export const closedIn = (ranks: Ranks, digests: Digests): MarkedRank[] =>
  closedRanks(
    ranks,
    Object.fromEntries(
      Object.entries(digests)
        .filter(([, d]) => Boolean(d))
        .map(([project, d]) => [project, ((d.rows ?? []) as { topic: string }[]).map((r) => r.topic)]),
    ),
  );

/**
 * **Decided for you:** every live rank a model set, newest first, each with the ledger
 * entries it cites (an entry no longer there is left out). Pure.
 */
export function decidedForYou(
  ranks: Ranks,
  ledger: Ledger,
  digests: Digests,
): { rank: MarkedRank; cites: Pref[] }[] {
  return closedIn(ranks, digests)
    .filter((r) => !r.closed && r.source !== "user")
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((rank) => ({
      rank,
      cites: (rank.cites ?? [])
        .map((id) => ledger.prefs.find((p) => p.id === id))
        .filter((p): p is Pref => p !== undefined),
    }));
}
