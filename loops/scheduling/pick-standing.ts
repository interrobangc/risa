// The standing topics in the pick (pick.ts): what the dispatcher remembers of their starts and self-ended
// orchestrators, and when one stays parked or down. Pure: the dispatcher keeps the memory.

import { toldOf } from "../messaging/door.ts";
import { kindOfName } from "../roles/door.ts";
import { worktreeKind } from "./caps.ts";
import { entryOf } from "./pick-facts.ts";
import { hotKeepers, ownQuestions, runningTopics } from "./pick-holds.ts";
import type { JobRecord } from "../jobs/door.ts";
import type { PickFacts, PickRow, SelfEnd, StandingRun } from "./pick-facts.ts";

/**
 * The items the live declared waits name (RISA-1972): item id → `wait <job id> (<condition>)`,
 * for each id-shaped word (B-12, RISA-1552) in a wait's note, condition or label. WAITS: the
 * live waits only (jobs' liveWait); the first wait naming an id wins.
 * NORMALIZE (config.ts backlogIds' normalize) keys each id as the backlog row names it, so a
 * wait naming a former id (B-772) matches its row's RISA-772; none: as written. A `commit:`
 * condition's ids are the work awaited, not the waiting item (RISA-2569): the topic holding that
 * item lands the commit, so they're skipped; its note and label still name items.
 */
export function waitedItems(
  waits: JobRecord[],
  normalize: (id: string) => string = (id) => id,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of waits) {
    const waited = w.watch?.condition ?? "";
    const condition = waited.startsWith("commit:") ? "" : waited;
    for (const [id] of `${toldOf(w).note ?? ""} ${condition} ${w.label ?? ""}`.matchAll(
      /\b[A-Z][A-Z0-9]*-\d+\b/g,
    ))
      out[normalize(id)] ??= `wait ${w.id} (${waited})`;
  }
  return out;
}

/**
 * ROW's waiting items that wait outside it (RISA-1972): those a live declared wait names
 * (WAITED, waitedItems), each `<id> on <wait>`. Its blocked items are in no count already.
 */
export function outsideWaits(row: PickRow, waited: Record<string, string> = {}): string[] {
  return (row.waitingIds ?? []).filter((id) => waited[id]).map((id) => `${id} on ${waited[id]}`);
}

/**
 * What the dispatcher remembers of starting standing TOPIC (RISA-1569): its waiting items' ids
 * and the other running topics with hot files, `by: []` when none runs (RISA-2630: its items may
 * still wait on the user or a CI run no declared wait names). Null when it isn't standing.
 * FACTS: the facts the pick started it on.
 */
export function standingRun(facts: PickFacts, topic: string): StandingRun | null {
  const rows = facts.rows ?? [];
  const row = rows.find((r) => r.topic === topic);
  if (!row?.flags?.includes("standing") || !row.waitingIds) return null;
  return {
    items: [...row.waitingIds],
    by: hotKeepers(facts, topic),
    ...(coordinatorOrdered(facts, topic) ? { coordinator: true } : {}),
  };
}

/**
 * The dispatcher's memory of its standing starts, brought up to FACTS (RISA-1569): RUNS (topic →
 * StandingRun) as they stay, and the parked ones the pick reads. A run whose prd/ worktree is
 * still there stays as it is. One whose worktree is gone is parked when it closed with nothing
 * runnable: the same items waiting, none claimed or new, and every `by` topic still running (none
 * held hot files: `by` empty, RISA-2630). A parked one stays parked while every `by` topic runs
 * and no new item is filed; anything else is forgotten, so the next start is the pick's as before.
 * A wave go starts a parked one with `by` empty (parkedBlock); the start's run replaces it.
 */
export function standingMemory(
  runs: Record<string, StandingRun> = {},
  facts: PickFacts,
): { runs: Record<string, StandingRun>; parked: Record<string, StandingRun> } {
  const running = runningTopics(facts);
  const hasWorktree = new Set(
    (facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
  );
  const kept: Record<string, StandingRun> = {};
  const parked: Record<string, StandingRun> = {};
  for (const [topic, run] of Object.entries(runs)) {
    const order = run.coordinator ? { coordinator: true } : {};
    if (hasWorktree.has(topic)) {
      kept[topic] = { items: run.items, by: run.by, ...order };
      continue;
    }
    const row = (facts.rows ?? []).find((r) => r.topic === topic);
    const ids = row?.waitingIds;
    if (!row || !ids?.length || !run.by.every((t) => running.has(t))) continue;
    const had = new Set(run.items);
    if (!ids.every((id) => had.has(id))) continue;
    if (!run.parked && ids.length !== had.size) continue;
    kept[topic] = parked[topic] = { items: run.items, by: run.by, parked: true, ...order };
  }
  return { runs: kept, parked };
}

/**
 * The topics PARKED standing ROW waits on (RISA-1569), or null when it may start: none recorded,
 * a `by` topic no longer running, or a waiting item it didn't have (a new one; with no ids, more
 * waiting than it had). An empty list: it closed with nothing runnable and no topic held hot
 * files (RISA-2630), so only a new item or a wave go (GO: the row's facts.waveGo[topic]) starts it.
 */
export function parkedBlock(
  row: PickRow,
  run: StandingRun | undefined,
  running: Set<string>,
  go?: unknown,
): string[] | null {
  if (!run?.parked || !(row.flags ?? []).includes("standing")) return null;
  if (!run.by.length && go) return null;
  if (!run.by.every((t) => running.has(t))) return null;
  const had = new Set(run.items);
  const fresh = row.waitingIds ? row.waitingIds.some((id) => !had.has(id)) : (row.waiting ?? 0) > had.size;
  return fresh ? null : run.by;
}

/**
 * The dispatcher's snapshots of self-ended orchestrators (RISA-3188), brought up to FACTS: ENDS
 * (session → SelfEnd) kept for each prd session still marked selfEnded on a standing row by the
 * same end (its mark's time: a reopened session that ended itself again before any tick saw it
 * restarted is a new end, with the item that reopened it), a new one taken from the end's own
 * record of its waiting ids (selfEndItems, RISA-3324: an item filed between the end and this
 * gather is new to it) or, from a mark with none (an older release's), FACTS as it is now, and
 * the rest (reopened, gone) forgotten. A topic that isn't standing is kept with what it waited on at the
 * end (RISA-5225): what was answered or ended between the end and this gather counts as waited on, so it
 * brings the topic back. It is taken once the session is known gone (one marked ending may still be there), and
 * not with its items at the end, its waits or the questions unread; what is unread later changes nothing in it.
 */
export function selfEndMemory(ends: Record<string, SelfEnd> = {}, facts: PickFacts): Record<string, SelfEnd> {
  const rows = facts.rows ?? [];
  const waited = facts.waited ?? {};
  const out: Record<string, SelfEnd> = {};
  for (const s of facts.sessions ?? []) {
    if (!s.selfEnded || kindOfName(s.name) !== "prd") continue;
    const topic = s.name.slice(4);
    const row = rows.find((r) => r.topic === topic);
    if (!row) continue;
    const kept = ends[s.name];
    const items = [...(s.selfEndItems ?? row.waitingIds ?? [])];
    if (!row.flags?.includes("standing")) {
      const held = row.flags?.includes("hold") ? { held: true } : {};
      const same = kept && kept.at === s.selfEnded ? kept : null;
      // What can't be read now keeps what was last known.
      const hands = entryOf(facts.inHand, topic);
      const settled = !!hands && !hands.left && (!hands.unread || !!same?.settled);
      if (same) out[s.name] = { ...same, ...held, settled };
      else if (!s.live && !s.unknown && s.selfEndItems && facts.laneWaits && facts.asks)
        out[s.name] = {
          at: s.selfEnded,
          items,
          by: [],
          waited: [],
          ...waitedOn(s.name, topic, s.selfEnded, facts),
          ...held,
          settled,
        };
      continue;
    }
    out[s.name] =
      kept && kept.at === s.selfEnded
        ? kept
        : {
            at: s.selfEnded,
            items,
            by: hotKeepers(facts, topic),
            waited: items.filter((id) => waited[id]),
          };
  }
  return out;
}

/** What NAME, TOPIC's session, waited on when it ended itself AT: its own open questions and the topic's declared waits. */
function waitedOn(
  name: string,
  topic: string,
  at: string | boolean,
  facts: PickFacts,
): Pick<SelfEnd, "questions" | "waits"> {
  const end = typeof at === "string" ? Date.parse(at) : Number.NaN;
  const since = (when: string | null | undefined) => Date.parse(when ?? "") >= end;
  const questions = ownQuestions(facts.asks ?? [], name, end).map((a) => a.id);
  const waits = [...(facts.laneWaits ?? []), ...(facts.endedWaits ?? []).filter((w) => since(w.at))]
    .filter((w) => w.topic === topic)
    .map((w) => w.id);
  return { ...(questions.length ? { questions } : {}), ...(waits.length ? { waits } : {}) };
}

/**
 * Whether a self-ended orchestrator of ROW stays down (RISA-3188): no snapshot yet (END
 * missing), or nothing new since it: no waiting item it didn't have (with no ids, no more than
 * it had), every topic that held hot files at its end still running, and every item a declared
 * wait named then still named (WAITED).
 */
export function selfEndBlock(
  row: PickRow,
  end: SelfEnd | undefined,
  running: Set<string>,
  waited: Record<string, string> = {},
): boolean {
  if (!end) return true;
  const had = new Set(end.items);
  const fresh = row.waitingIds ? row.waitingIds.some((id) => !had.has(id)) : (row.waiting ?? 0) > had.size;
  return !fresh && end.by.every((t) => running.has(t)) && end.waited.every((id) => waited[id]);
}

/**
 * Whether TOPIC's wave go is what starts it (RISA-2630): parked with nothing runnable and no
 * topic holding hot files, no new item since. Its start spends the go, or each close would
 * start it again.
 */
export function goUnparks(facts: PickFacts, topic: string): boolean {
  const row = (facts.rows ?? []).find((r) => r.topic === topic);
  const by = row ? parkedBlock(row, entryOf(facts.parked, topic), runningTopics(facts)) : null;
  return !!by && !by.length && !!entryOf(facts.waveGo, topic);
}

/**
 * Whether TOPIC's start is the coordinator's order (RISA-2257): its wave go (`dispatch
 * --wave-go <topic> --by coordinator`) is the coordinator's.
 */
export const coordinatorOrdered = (facts: PickFacts, topic: string): boolean =>
  entryOf(facts.waveGo, topic)?.by === "coordinator";
