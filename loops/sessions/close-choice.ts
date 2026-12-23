// Whether a topic's hand-over goes on, closes it or closes it for a replan, and whether its removal clears
// its hot files: decided from the registry's rows and the dispatcher's facts. Pure, but for claimedItems.
// The dispatcher's rule, not a session's: rotate.ts's program and the door's callers read it here until it
// moves to loops/commands/close-verdict.ts (RISA-5020's Part 5). Never the program's own reads: they
// reach the dispatcher's state and with it the front door, which every caller of the door would then carry.
//
//   - clearsHot(rows, topic): whether removing TOPIC's worktree clears its row's
//     hot files: a standing topic (a fixes topic's wave sets them) that has some.
//   - standingClose(facts, topic): why a standing topic's hand-over closes it
//     (`rm`) instead of opening a fresh session, or null to rotate as now
//     (RISA-952: fixes-ui idled 4 h holding the one lane with only an item that
//     waited on another topic). Decided by the dispatcher's own pick
//     (dispatch/dispatch-pick.ts) on the facts as they'd be with the topic closed:
//     nothing waiting; or the pick wouldn't start it even with a lane free (an
//     After not done, a hot file a running topic shares, `hold`); or, with the
//     real caps, fixes-urgent waits and would take the lane it frees, or the
//     other fixes topics already hold the fixes share (rule 5: the lane cap - 1);
//     or, not fixes-urgent, it has fewer than caps.fixesMin waiting (the wave
//     minimum, dispatch/wave-min.ts, RISA-1658) and no go (facts.waveGo; the CLI spends
//     the go it rotates on: handOverGo); or, fixes-urgent, it has exactly one item
//     waiting (dispatch/urgent-hotfix.ts urgentWaiting) and no go: the next tick routes that
//     item to a hotfix (RISA-1659). The urgent topic waiting counts whether its pick
//     is a start or a lone item's hotfix (RISA-1740). A non-standing topic: null. Both
//     picks take the facts' `landed` (RISA-1003), so a landed-but-planned row
//     counts as it does in the dispatcher's. A row flagged `replan` is to be
//     planned again, so the pick on the closed facts sees it as it sees a
//     `to-write` one.
//   - replanClose(rows, topic): whether TOPIC's hand-over after a landing
//     closes it for a replan (RISA-998): its row is flagged `replan` and is
//     neither `done` nor `hold`. rotate.sh then checks the trunk and the merge
//     and runs commands/rm.sh --replan; commands/new.sh's refusal of a slice reads the same rows.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds } from "../config/config.ts";
import { DEFAULT_CAPS, SHARE_WHY, URGENT_TOPIC, pick, worktreeKind } from "../dispatch/dispatch-pick.ts";
import { urgentWaiting } from "../dispatch/urgent-hotfix.ts";
import type { Pick, PickFacts, PickRow } from "../dispatch/dispatch-pick.ts";
import type { WaveGo } from "../dispatch/wave-min.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/**
 * @param rows the registry (`list --json`)
 */
export function clearsHot(rows: { topic: string; flags: string[]; hot?: string[] }[], topic: string) {
  const row = rows.find((r) => r.topic === topic);
  return Boolean(row?.flags.includes("standing") && row.hot?.length);
}

/**
 * Why a standing topic's hand-over closes it rather than opening a fresh session, or null to rotate.
 * Call it only after a landing: no slice in flight, not mid-wave, nothing but docs past the
 * branch's last landing (rotate.sh checks those).
 * @param facts the dispatcher's (dispatch.mjs's gather)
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

/** The ids of TOPIC's items in-progress under its prd/ branch (`backlog list`); throws when unreadable. */
export function claimedItems(main: string, topic: string) {
  const out = execFileSync(
    "node",
    [
      ...TS_HOOK_ARGS,
      join(dirname(fileURLToPath(import.meta.url)), "../commands/backlog-front.ts"),
      "list",
      "--all",
      "--prd",
      topic,
      "--json",
    ],
    { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const owner = branchKinds().branch("prd", topic);
  return JSON.parse(out)
    .filter((i: { status: string; owner?: string }) => i.status === "in-progress" && i.owner === owner)
    .map((i: { id: string }) => i.id);
}
