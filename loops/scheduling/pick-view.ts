// What the pick's rules read (pick.ts), worked out once from the facts: the rows by topic, what runs, what a
// drain or a question holds. Pure, and nothing here decides.

import { fromHere } from "../attention/door.ts";
import { branchKinds } from "../config/config.ts";
import { WORK_VAR } from "../config/machine.ts";
import { isLateCard } from "../planning/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { usageWord } from "../usage/door.ts";
import { DEFAULT_CAPS, URGENT_TOPIC } from "./caps.ts";
import { accountDrain, drainHolds, ownProgram } from "./drain-state.ts";
import { entryOf, planning } from "./pick-facts.ts";
import { openQuestions, spentRow, worktreeOf } from "./pick-holds.ts";
import { reopenRule } from "./pick-reopen.ts";
import { outsideWaits } from "./pick-standing.ts";
import { strandedClaims, urgentWaiting } from "./urgent-hotfix.ts";
import type { Ask } from "../attention/door.ts";
import type { PickAsk, PickFacts, PickRow, PickSession } from "./pick-facts.ts";

export type DrainKind = "prd" | "plan";

/** The view of FACTS before it is known which lanes are parked: every running topic counts as holding one. */
function viewOf(facts: PickFacts) {
  // An idle urgent row with a stranded claim waiting (urgent-hotfix.ts) is planned: it has work.
  const urgentStranded = facts.urgentItems ? urgentWaiting(facts).length : 0;
  // A planned urgent row's waiting count has only its triaged items: its stranded claims are
  // startable work too (RISA-2175). An idle row turned planned counts them in `waiting` already.
  const urgentRow = (facts.rows ?? []).find((r) => r.topic === URGENT_TOPIC);
  const strandedExtra = urgentRow && urgentRow.state !== "idle" ? strandedClaims(facts) : [];
  const rows = (facts.rows ?? []).map((r): PickRow =>
    r.topic === URGENT_TOPIC && r.state === "idle" && urgentStranded
      ? { ...r, state: "planned", waiting: urgentStranded }
      : r,
  );
  const caps = { ...DEFAULT_CAPS, ...facts.caps };
  const now = facts.now ?? Date.now();
  const byTopic = new Map(rows.map((r) => [r.topic, r]));
  const order = new Map(rows.map((r, i) => [r.topic, i]));
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  const reopens = facts.reopens ?? {};
  const planRestarts = facts.planRestarts ?? {};
  // A planner's restarts are counted per topic (rules 2 and 6); an orchestrator's per session.
  const reopensOf = (w: { kind: string; topic: string; session: string }): number =>
    (w.kind === "plan" ? entryOf(planRestarts, w.topic) : reopens[w.session]) ?? 0;
  const flags = (r: PickRow | undefined): string[] => r?.flags ?? [];
  /** Why a landed topic stays down (rule 8), or null; never a standing one. */
  const landedWhy = (topic: string): string | null => {
    const l = entryOf(facts.landed, topic);
    if (!l || flags(byTopic.get(topic)).includes("standing")) return null;
    return `landed in dev as ${l.sha.slice(0, 7)} with no slice left`;
  };
  /** Why it isn't known whether TOPIC landed, or null: it is left as it is till git says (RISA-5617). */
  const unreadWhy = (topic: string): string | null => {
    const why = entryOf(facts.landedUnread?.topics, topic);
    return why ? `whether it landed can't be read (${why})` : null;
  };
  // Near or past a usage limit: nothing new opens (scheduling's drain).
  // A start or reopen (`prd`) or a plan (`plan`) is judged by the drain of the program its role runs on:
  // its own account's (none read: unknown, never holds) where ownProgram names one, else the accounts' (the repo's pinned one's, where it pins one).
  const heldOf = (kind: DrainKind, topic?: string, s?: PickSession) => {
    const own = ownProgram(facts, kind, topic, s);
    const d = own ? facts.ownDrains?.[own] : accountDrain(facts, kind);
    const login = own ? undefined : s?.loginHeld !== undefined ? s.loginHeld : facts.loginHeld?.[kind];
    if (login && d?.state !== "limited")
      return { state: "draining" as const, why: login, allow: null, plain: true };
    // A start's own model, under a drain that lets TOPIC past too (an allowance is no word on the model). A session
    // opened again (S) waits on its own stall instead.
    const spent = !s && topic ? entryOf(facts.modelHeld?.[kind], topic) : undefined;
    if (spent && !(d && drainHolds(d, topic)))
      return { state: "draining" as const, why: spent, allow: null, plain: true };
    return d && d.state !== "normal" ? { ...d, plain: false } : null;
  };
  const whyOfHeld = (kind: DrainKind, topic?: string, s?: PickSession) => {
    const h = heldOf(kind, topic, s);
    if (h?.plain) return h.why;
    return h ? `${usageWord(ownProgram(facts, kind, topic, s) ?? undefined)} is ${h.state}: ${h.why}` : "";
  };
  // The drain named when nothing is picked.
  const heldKind = (["prd", "plan"] as const).find((k) => heldOf(k)) ?? null;
  // Whether the drain, a logged-out account or its model's spent limit holds TOPIC's KIND.
  const holds = (topic: string, kind: DrainKind = "prd", s?: PickSession): boolean => {
    const h = heldOf(kind, topic, s);
    return !!h && drainHolds(h, topic);
  };
  // The work switch (rule 9): off, nothing new starts or is planned in this repo.
  const workOff =
    facts.work && !facts.work.on
      ? `the work switch is off (${facts.work.why}; ${WORK_VAR}=1 turns it on for one process)`
      : null;

  // An open question is one that awaits an answer and holds its topic: a defaulted one has its answer.
  const asks = openQuestions(facts.asks ?? []);
  // A late card (asks.ts isLateCard) holds its row from starting until a replan or a dismissal.
  const lateOf = (topic: string): PickAsk | undefined =>
    (facts.asks ?? []).find((a) => a.topic === topic && isLateCard(a as Ask));
  const questionOf = (topic: string): PickAsk | undefined => asks.find((a) => a.topic === topic);
  const reopenAskOf = (topic: string): PickAsk | undefined =>
    asks.find((a) => a.topic === topic && a.session === DISPATCH_SESSION && fromHere(a, facts.machine));

  const worktrees = (facts.worktrees ?? [])
    .flatMap((w) => {
      const k = worktreeOf(w);
      return k ? [{ ...w, ...k, session: `${k.kind}-${k.topic}` }] : [];
    })
    .sort((a, b) => (order.get(a.topic) ?? Infinity) - (order.get(b.topic) ?? Infinity));
  const prdWorktrees = worktrees.filter((w) => w.kind === "prd");
  const planWorktrees = worktrees.filter((w) => w.kind === "plan");
  const running = new Set([
    ...prdWorktrees.map((w) => w.topic),
    ...rows.filter((r) => r.state === "running").map((r) => r.topic),
  ]);
  // Those another machine only plans or keeps at rest, with no worktree here: no machine's lane (RISA-5449).
  const laneless = new Set(
    rows.filter((r) => r.noLane && !prdWorktrees.some((w) => w.topic === r.topic)).map((r) => r.topic),
  );
  const runningRows = [...running].map((t) => byTopic.get(t) ?? { topic: t, state: "running" });

  /** The names of TOPIC's slice worktrees. */
  const slicesOf = (topic: string): string[] =>
    (facts.worktrees ?? [])
      .filter((w) => branchKinds().sliceOf(w.branch)?.topic === topic)
      .map((w) => w.name);
  /** Whether TOPIC has work in flight that its items don't show: a slice worktree, or a builder's unlanded code. */
  const inFlight = (topic: string): boolean =>
    !!facts.unlanded?.includes(topic) || slicesOf(topic).length > 0;
  const standing = (r: PickRow | undefined): boolean => flags(r).includes("standing");
  const urgent = (r: PickRow): boolean => r.topic === URGENT_TOPIC;
  // A standing row's waiting items the project files in another topic, with no go: none is its work (RISA-4233).
  const redirected = (r: PickRow): number =>
    standing(r) && !urgent(r) && r.redirect && !entryOf(facts.waveGo, r.topic) ? (r.waiting ?? 0) : 0;
  // A standing row with no item of its own open (triaged or in-progress) and nothing in flight: nothing to reopen for.
  const idleStanding = (r: PickRow | undefined): boolean =>
    !!r && standing(r) && (r.open ?? r.waiting ?? 0) - redirected(r) <= 0 && !inFlight(r.topic);
  // The waiting items an orchestrator could start now: less those a live declared wait names (RISA-1972).
  // A planned urgent row's stranded claims are startable too (RISA-2175).
  const startable = (r: PickRow): number =>
    (r.waiting ?? 0) -
    (standing(r) ? outsideWaits(r, facts.waited).length : 0) +
    (urgent(r) ? strandedExtra.length : 0);
  // What counts toward the wave minimum: the startable items less the waiting features, no fix a
  // slice cuts (RISA-2285; one on a declared wait is already out of startable).
  const cuttable = (r: PickRow): number =>
    redirected(r) ? 0 : startable(r) - (r.featureIds ?? []).filter((id) => !facts.waited?.[id]).length;
  // Under the wave minimum with no go (rule 5): a standing topic other than the urgent one that no path starts.
  const short = (r: PickRow): boolean =>
    standing(r) && !urgent(r) && cuttable(r) < caps.fixesMin && !entryOf(facts.waveGo, r.topic);

  return {
    strandedExtra,
    rows,
    caps,
    now,
    byTopic,
    sessions,
    reopens,
    planRestarts,
    reopensOf,
    flags,
    landedWhy,
    unreadWhy,
    whyOfHeld,
    heldKind,
    holds,
    workOff,
    asks,
    lateOf,
    questionOf,
    reopenAskOf,
    worktrees,
    planWorktrees,
    running,
    laneless,
    lanes: running,
    runningRows,
    slicesOf,
    inFlight,
    standing,
    urgent,
    redirected,
    idleStanding,
    startable,
    cuttable,
    short,
  };
}
export type RunningView = ReturnType<typeof viewOf>;
export type PickView = RunningView & { parked: Set<string>; unsure: Set<string> };

/** The view of FACTS each rule reads. */
export function pickView(facts: PickFacts): PickView {
  const view = viewOf(facts);
  // The running topics that hold a lane: a parked one, nobody in its worktree and nothing about to be, holds none
  // (RISA-5240, RISA-6014). The rule that says which is the reopen's, asked here before the lanes are known.
  const { parked: found, unsure } = reopenRule(facts, view);
  // A caller that hands no sessions says which are parked, and its word is all: the rule, seeing nobody anywhere, would
  // find one that holds its lane parked again (RISA-6186).
  const parked = facts.parkedNow ? new Set(facts.parkedNow) : found;
  const lanes = [...view.running].filter((t) => !parked.has(t) && !view.laneless.has(t));
  return { ...view, parked, unsure, lanes: new Set(lanes) };
}

/**
 * The standing topics parked here with nothing in hand that the facts know of: no item claimed, no slice, planner or
 * code not landed, no live wait. Such a topic may run on any machine, so its claim is given up (RISA-6336). One whose
 * waits couldn't be read isn't named.
 */
export function emptyLanes(facts: PickFacts): Set<string> {
  const { parked, byTopic, standing, inFlight, planWorktrees } = pickView(facts);
  const { laneWaits } = facts;
  const isEmpty = (topic: string) => {
    const row = byTopic.get(topic);
    return (
      !!row &&
      standing(row) &&
      (row.open ?? row.waiting ?? 0) <= (row.waiting ?? 0) &&
      !inFlight(topic) &&
      !planWorktrees.some((w) => w.topic === topic) &&
      !!laneWaits &&
      !laneWaits.some((w) => w.topic === topic && !w.timed)
    );
  };
  return new Set([...parked].filter(isEmpty));
}

/**
 * The running topics of FACTS by lane: HELD, those that hold one, and PARKED, those of a prd/ worktree that hold none,
 * their session gone and nothing about to bring one back. A parked one keeps its hot files and, unless it is
 * empty (emptyLanes), its claim: the worktree
 * still has the edits. UNSURE: those of HELD parked at the last tick, of which this one can't tell, and those parked
 * here that another machine runs in a lane. DRAINED: a usage limit or a login holds the starts or the plans, or a topic with work on
 * a program or an account of its own (RISA-6187).
 */
export function lanesNow(
  facts: PickFacts,
): Record<"held" | "parked" | "unsure", Set<string>> & { drained: boolean } {
  const {
    lanes: held,
    parked,
    unsure,
    heldKind,
    rows,
    flags,
    idleStanding,
    landedWhy,
    holds,
    sessions,
  } = pickView(facts);
  const heldTopic = rows.some((r) => {
    if (r.state === "done" || r.state === "hold" || flags(r).includes("hold") || landedWhy(r.topic))
      return false;
    if (idleStanding(r) || spentRow(r, facts.worktrees)) return false;
    const kind = planning(r.state) ? "plan" : "prd";
    return holds(r.topic, kind, sessions.get(`${kind}-${r.topic}`));
  });
  return { held, parked, unsure, drained: heldKind !== null || heldTopic };
}
