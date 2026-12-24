// Whether a standing topic's hand-over closes it or goes on, or closes it for a replan, and what a wave's go is
// spent on (cut from commands/close-verdict.ts, RISA-5020). Pure on the pick's facts.
//
// standingClose (RISA-952: fixes-ui idled 4 h holding the one lane with only an item that waited on another
// topic) is the dispatcher's own pick (pick.ts) on the facts as they'd be with the topic
// closed: nothing waiting; or no start even with a lane free (an After not done, a hot file a running topic
// shares, `hold`); or, with the real caps, fixes-urgent waits (a start, or a lone item's hotfix, RISA-1740)
// or the other fixes topics hold the fixes share (rule 5: the lane cap - 1); or fewer than caps.fixesMin
// waiting (wave-min.ts, RISA-1658) and no go (facts.waveGo; the program spends the go it rotates
// on: handOverGo); or, fixes-urgent, one item waiting and no go: the next tick makes it a hotfix (RISA-1659).
import { DEFAULT_CAPS, worktreeKind } from "./caps.ts";
import { pick } from "./pick.ts";
import { SHARE_WHY } from "./pick-facts.ts";
import type { Pick, PickFacts, PickRow } from "./pick-facts.ts";
import { URGENT_TOPIC, urgentWaiting } from "./urgent-hotfix.ts";
import type { WaveGo } from "./wave-min.ts";

/** Whether removing TOPIC's worktree clears its row's hot files: a standing topic that has some, by the registry's ROWS. */
export function clearsHot(rows: { topic: string; flags: string[]; hot?: string[] }[], topic: string) {
  const row = rows.find((r) => r.topic === topic);
  return Boolean(row?.flags.includes("standing") && row.hot?.length);
}

/**
 * Why a standing topic's hand-over closes it rather than opening a fresh session, or null to rotate.
 * Call it only after a landing: no slice in flight, not mid-wave, nothing but docs past the
 * branch's last landing (rotate.sh checks those).
 * @param facts the dispatcher's (dispatch's gatherHere)
 * @param more `claimed`: the ids of its items in-progress under its prd/ branch;
 *   `paused`: the dispatcher's pause (its state's `paused`), when paused
 */
export function standingClose(
  facts: PickFacts,
  topic: string,
  { claimed = [], paused = null }: { claimed?: string[]; paused?: { why?: string } | null } = {},
): string | null {
  const rows = facts.rows ?? [];
  const row = rows.find((r) => r.topic === topic);
  if (!row?.flags?.includes("standing")) return null;
  // A wave's items are in-progress once claimed (not counted as waiting): until they land, it isn't idle.
  if (claimed.length) return null;
  // Paused, the dispatcher starts nothing: a fresh session would hold the lane idle (RISA-2859).
  if (paused) return `${PAUSED_WHY} (${paused.why || "by hand"})`;
  const waiting = row.waiting ?? 0;
  if (!waiting) return "no waiting items";
  // One urgent item left and no go: a hotfix takes it at the next tick, not a one-item wave.
  if (loneLeft(facts, topic) && !facts.waveGo?.[topic]) return LONE_URGENT_WHY;
  // The facts with this topic closed: its prd/ worktree gone, its row back to what the registry
  // says of a standing topic with no worktree. Sessions are left out (a reopen isn't a start), and
  // so is its own open question (a fresh session would carry it).
  const worktrees = (facts.worktrees ?? []).filter((w) => {
    const k = worktreeKind(w.branch);
    return !(k?.kind === "prd" && k.topic === topic);
  });
  const ours = { ...row, state: row.flags.includes("hold") ? "hold" : "planned" };
  const asks = (facts.asks ?? []).filter((a) => a.topic !== topic);
  const caps = facts.caps ?? {};
  // The landed guard's facts (rule 8; gather's landedTopics): a landed-but-planned row starts in
  // neither pick, as in the dispatcher's own (RISA-1003: left out, the topic closed and restarted).
  const landed = facts.landed ?? {};
  const whyOf = (p: Pick) => p.reasons.find((r) => r.topic === topic)?.why ?? p.why ?? "not started";
  // Alone, with a lane free: what keeps the pick from starting it, whatever else waits. The
  // fixes minimum is left out here (a running lane is no start): the test below weighs it.
  const solo = pick({
    rows: rows.map((r) =>
      r.topic === topic
        ? ours
        : r.state === "planned" || r.state === "to-write" || r.state === "replan"
          ? { ...r, state: "idle" }
          : r,
    ),
    worktrees,
    asks,
    landed,
    caps: { ...caps, prds: Infinity, fixesMin: 0 },
    // Only the urgent topic's own items: another's stranded claim would start first here.
    waveGo: facts.waveGo,
    urgentItems: topic === URGENT_TOPIC ? facts.urgentItems : undefined,
  });
  if (!(solo.action === "start" && solo.topic === topic)) return `nothing it could start: ${whyOf(solo)}`;
  // With the real caps: the urgent topic waiting takes the lane this one frees, and the fixes
  // share (rule 5) closes it when the other fixes topics already hold their lanes.
  const all = pick({
    rows: rows.map((r) => (r.topic === topic ? ours : r)),
    worktrees,
    asks,
    landed,
    caps,
    waveGo: facts.waveGo,
    urgentItems: facts.urgentItems,
  });
  // Its start, or a lone item's hotfix (RISA-1740): either takes the lane.
  if (topic !== URGENT_TOPIC && all.topic === URGENT_TOPIC && all.action === "start")
    return `${URGENT_TOPIC} waits for a lane: it takes this one`;
  if (topic !== URGENT_TOPIC && all.topic === URGENT_TOPIC && all.action === "hotfix")
    return `${URGENT_TOPIC}'s ${all.item} waits for a lane: its hotfix takes this one`;
  const why = whyOf(all);
  if (why.startsWith(SHARE_WHY)) return why;
  // Short of the wave minimum (RISA-1658): no wave below it without a go; the lane goes free.
  return belowWave(facts, topic) && !facts.waveGo?.[topic]
    ? `${cuttableOf(row)} waiting${cuttableOf(row) < waiting ? ` (${waiting - cuttableOf(row)} more a feature)` : ""}, under the wave minimum of ${caps.fixesMin ?? DEFAULT_CAPS.fixesMin}`
    : null;
}

/** standingClose's reason, before the pause's why, when the dispatcher is paused. */
export const PAUSED_WHY = "the dispatcher is paused";

/** standingClose's reason when the urgent topic has one item left. */
export const LONE_URGENT_WHY = "one urgent item left: it goes to a hotfix";

/** Whether TOPIC is the urgent topic with exactly one item waiting. */
export const loneLeft = (facts: PickFacts, topic: string) =>
  topic === URGENT_TOPIC && urgentWaiting(facts).length === 1;

/**
 * The go a hand-over that rotates (standingClose said WHY: null) spends, and the log's words for
 * it, or null: one below the wave minimum (RISA-1658), or the urgent topic's one item, a wave and
 * not a hotfix (RISA-1659).
 */
export function handOverGo(
  facts: PickFacts,
  topic: string,
  why: string | null,
): { go: WaveGo; what: string } | null {
  const go = facts.waveGo?.[topic];
  if (why || !go) return null;
  if (belowWave(facts, topic)) return { go, what: "a wave below the wave minimum" };
  if (loneLeft(facts, topic)) return { go, what: "one urgent item, a wave and not a hotfix" };
  return null;
}

/**
 * Whether TOPIC, a fixes topic other than fixes-urgent, has fewer than the wave minimum waiting.
 */
export function belowWave(facts: PickFacts, topic: string) {
  if (topic === URGENT_TOPIC) return false;
  const row = (facts.rows ?? []).find((r) => r.topic === topic);
  return cuttableOf(row) < (facts.caps?.fixesMin ?? DEFAULT_CAPS.fixesMin);
}

/**
 * A row's waiting items that count toward the wave minimum: less its features, no fix a slice
 * cuts (RISA-2285).
 */
const cuttableOf = (row: PickRow | undefined) =>
  // A redirected topic's waiting items are another's (RISA-4233): a go that starts it is its one wave, spent.
  row?.redirect ? 0 : (row?.waiting ?? 0) - (row?.featureIds?.length ?? 0);

/**
 * Whether TOPIC's hand-over after a landing closes it for a replan: flagged `replan`, not `done` or `hold`.
 * @param rows the registry (`list --json`)
 */
export function replanClose(rows: { topic: string; flags?: string[] }[], topic: string) {
  const flags = rows.find((r) => r.topic === topic)?.flags ?? [];
  return flags.includes("replan") && !flags.includes("done") && !flags.includes("hold");
}
