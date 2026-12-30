// The dispatcher's pick: what `dispatch` does this tick, and why it
// passed every other topic over. Pure: the facts in (the dispatcher gathers
// them), one action and its reasons out. No hold: a topic whose plan just
// landed is `planned` like any other and may start once its planner is gone
// (rule 4). "Being planned" is the row's `draft` flag (state `draft`), never a
// folder: a store topic's planner works in a detached checkout `.loops/plan-<topic>`
// (worktreesOf lists it with `detached: true`), a repo topic's on plan/<topic>.
//
// The rules, in order (plans/orchestration-3-prd.md, _The pick_):
//   1. Paused: nothing.
//   2. A prd/ or plan/ worktree whose session record is `managed` with no live
//      session, and not marked `rotating` in the last ROTATING_GRACE_MS:
//      `reopen`. After MAX_REOPENS reopens: an `ask` ("reopen again" or "hold
//      the topic"), and the topic is skipped while that ask is open. A row
//      flagged `hold` (the answer "hold the topic") is never reopened. A
//      worktree with no managed record was opened by hand: only reported, but
//      it still takes a slot and its hot files. A session the resume claimed
//      (dispatch/resume-decision.ts: stalled on a usage limit, its reset passed) is the resume's:
//      never reopened here, so it never counts toward MAX_REOPENS. Nor is one whose stall
//      mark's reset is still ahead (`stalled`: ended on its own account's limit while the
//      dispatcher's is normal): the resume takes it after that reset. A session whose
//      liveness is unknown (`unknown`: ps failed, as in a sandbox) is no death: never
//      reopened. Nor is a standing topic's orchestrator with nothing open (no triaged or
//      in-progress item) and no slice worktree: it would only hold the lane (RISA-1193). Nor
//      one that ended itself (`selfEnded`: `end` from its own session, RISA-3188) with no slice
//      worktree: it found nothing sliceable, so it is neither reopened nor counted until new
//      work appears (selfEndBlock: an item it didn't have, a topic that held hot files at its
//      end no longer running, or an item a declared wait named no longer named). Its reopen is
//      its topic's start (RISA-2759): below rule 5's wave minimum with no go it stays down, new
//      work or not, the urgent topic aside; a go reopens it, new work or not. Any other topic whose session
//      ended itself at rest (its record's idle-end mark, `self`, RISA-5225, RISA-5570), and any topic whose
//      session was ended idle, is down: no death, no lane, and back on what the mark names or on new work
//      (pick-comeback.ts). One that ended itself with no mark had something in hand: reopened as a death.
//      A plan folder (branch or detached) is finished when its row is not `draft`, `to-write`
//      or `replan`: a finished one is tidy's, never reopened. A planner's restarts (this rule's
//      reopens and rule 6's plans of a `draft` row) share one per-topic count, facts.planRestarts,
//      kept in the dispatcher's state and reset when the row's `draft` clears: past MAX_REOPENS,
//      an ask. A lander topic's orchestrator (fix-lander, PRD _The switch_) is read first, ahead of
//      the landed, hold and not-managed cases: marked `running` (its wave is the lander's) and not
//      live, never reopened; marked `open` (its wave landed or was handed back) and not live,
//      reopened on a held row and on an idle standing one too, managed or not, with `counted:
//      false` (no reopen limit, no "died again" ask for that one reopen); a drain or a usage
//      limit passes it over as any reopen. Marked `opened` (that reopen taken) it is an ordinary
//      dead session. A dead prd session whose lane is gone is not reopened (RISA-5163): while
//      the lanes at work without it (the other running topics whose session isn't known gone, and
//      the urgent hotfixes) fill the lane cap, it waits for one, uncounted; the closer and the
//      "died again" ask don't wait.
//   3. Busy (the load gate): no start, but a plan (RISA-5621: a planner mostly reads and writes, and the
//      machine may be busy all night), and reopens. Draining or limited
//      (scheduling's, facts.drain): no start, plan, reopen or reopen ask, except that
//      while draining the allowance's topic (facts.drain.allow: `dispatch --allow`)
//      still may (scheduling's drainHolds).
//   4. A `planned` topic may `start` when a slot is free, every `After` topic
//      is `done` or landed (rule 8's guard: a finished topic whose row stayed planned,
//      RISA-4334), no running topic shares a hot-file prefix with it, no earlier
//      planned topic held back only by a running topic's hot files shares one
//      with it (that topic reserves them against later rows, RISA-2041), no
//      `alone` topic runs (and nothing runs when it is the `alone` one), and
//      it has no open question (one awaiting an answer; a defaulted one
//      doesn't count, nor one marked `blocks: no`, RISA-4676). Never while a planner session for it is live in its
//      checkout (the record plan-<topic>), nor while a plan/<topic> branch worktree exists (a repo topic's,
//      or a planner's from before the draft flag: it delays the start until `rm` or tidy
//      removes it). A detached plan checkout alone blocks nothing. A `draft` row
//      never starts (its state isn't `planned`). A spent row (spentRow: planned, not standing, no prd/
//      worktree, no unfinished items, triaged or claimed (RISA-1166): its work
//      all landed but its row stayed planned, RISA-1040) is never started; its reason says to mark it done
//      or add items. The dispatcher never marks it done itself. A parked row (parkedRow: nothing
//      open or waiting, only blocked items, RISA-1268) is never started, never spent and never
//      offered as done; its reason says it has only blocked items.
//   5. A fixes topic (`standing`) also needs at least caps.fixesMin waiting
//      items: the wave minimum (wave-min.ts, RISA-1658; 3 by default), a gate, not a
//      preference. Its go (facts.waveGo: `dispatch --wave-go`, the user's or the coordinator's)
//      lets it start below the minimum. Two may run at once when rule 4 lets them (RISA-1032),
//      but all fixes topics together hold at most fixesShare lanes: the lane cap - 1, or the one
//      lane at a cap of 1, so a lane always stays for other work (the user, 2026-12-01). A start
//      waits while they hold that many; nothing running ends (a reopen keeps its lane, while it still has one: rule 2).
//      URGENT_TOPIC (`fixes-urgent`, any work the user or the backlog session deems urgent) goes
//      first: it starts before every other start and plan, needs no minimum, and the share never
//      holds it (it counts in it, so the other fixes topics give way). With no lane free it waits
//      for the next fixes hand-over, which closes to give it that lane (close-rules.ts standingClose).
//      A lone urgent item (urgent-hotfix.ts loneUrgent: one waiting, no urgent orchestrator, no
//      go) gets a hotfix in place of that start: `hotfix`, with the item and its hotfix's name
//      (RISA-1659). Each live hotfix-urgent-* worktree whose session opened (urgent-hotfix.ts
//      hotfixLanes) counts as a running urgent session, in the lanes, in the share and against an
//      `alone` topic (RISA-1741); an idle urgent row with a stranded claim waiting counts as planned.
//      A parked standing topic (facts.parked, RISA-1569) doesn't start: one that closed with
//      nothing runnable, its waiting items all left for running topics' hot files. The pick can't
//      know an item's files (the orchestrator reads them), so the dispatcher remembers instead
//      (standingMemory). It does know the running topics holding hot files (hotKeepers): a
//      wave-minimum reason and a go's start name them, though not the items (RISA-2150). A parked one stays
//      parked while every topic that held hot files at its start still runs and no new item is filed; its reason names those topics. One that closed with
//      nothing runnable while no topic held hot files (its items waiting on the user or a CI
//      diagnostic no declared wait names, RISA-2630) stays parked until a new item or a wave go. Nor does one whose waiting
//      items all wait outside it (RISA-1972): each named by a live declared wait (facts.waited, a
//      CI run's or a command's: `job watch --note <id>`); the wave minimum counts only the rest.
//      Nor does one whose waiting items the project files in another topic (its row's `redirect`,
//      from backlog.redirects, RISA-4233): they count for nothing here without a wave go.
//   6. A `to-write` topic with waiting items, a `replan` one (flagged
//      `replan`: sent back to its planner, RISA-998; it needs no waiting
//      items), or a `draft` one with no plan folder and no live planner (its
//      planner stopped: the new one reads the hand-over; it needs no waiting items,
//      and past MAX_REOPENS restarts it is an ask, rule 2's count)
//      may be `plan`ned, in row order, when every
//      `After` topic is `done` or landed (rule 4) and no planner runs, other than ones whose
//      topic has an open question (at most caps.planners + 1 planners, less those whose topic
//      has a `--waits` question open WAITING_PLANNER_MS or more: RISA-4634), and
//      the lookahead has room: the planned topics waiting to start (state
//      `planned`, not `standing`, not `hold`, not running, not spent, not parked, not on a
//      running topic's hot files: RISA-2735) plus the
//      planners running (a plan worktree, branch or detached, whose row is `to-write`,
//      `replan` or `draft`, and whose removal wasn't cut off: RISA-4610) number fewer than the lane cap (caps.prds) + 1. A `hold` topic
//      is never planned here (its state is `hold`, not `to-write`); planning
//      one early stays possible by hand (`plan`).
//   7. Starts before plans; within each, row order, but URGENT_TOPIC starts first (rule 5).
//      `hold`, `done`, `idle` and spent rows are never picked.
//   8. A landed topic (facts.landed, landing/landed-items.ts's landedTopics: its last
//      landing is in dev with only docs past it and no slice left in its
//      plan) is never started or reopened, whatever its row says: the guard
//      beside the `done` flag (B-431: planner-3 landed with its row still
//      planned, and was started nine times). A standing topic is never one. One git gives no
//      answer on (facts.landedUnread, RISA-5617) is neither: not started, not reopened, and what
//      waits on it waits, till it is read.
//   9. The work switch off (machine.ts; facts.work): no start and no plan,
//      each planned, to-write and replan row's reason naming it (reopens still happen).
//  10. Retired: a `design` row once waited on a design review's go; it starts on
//      its landed plan like any row (skeptic-placement, RISA-2207).
//
// Hot files collide when a prefix of one topic starts with a prefix of the
// other, as plain text (`loops/sessions/session` and
// `loops/sessions/session.sh`); a topic with no hot files collides with nothing.

import { toolCmd } from "../config/config.ts";
import { MAX_REOPENS, REOPEN_OPTIONS, entryOf, planning } from "./pick-facts.ts";
import { parkedRow } from "./pick-holds.ts";
import { planRule } from "./pick-plan.ts";
import { reopenRule } from "./pick-reopen.ts";
import { startRule } from "./pick-start.ts";
import { pickView } from "./pick-view.ts";
import { hotKeepersNote } from "./pick-words.ts";
import { loneUrgent } from "./urgent-hotfix.ts";
import { URGENT_TOPIC } from "./caps.ts";
import { goText } from "./wave-min.ts";
import type { Pick, PickFacts, PickRow, Reason } from "./pick-facts.ts";

export function pick(facts: PickFacts): Pick {
  const view = pickView(facts);
  const {
    strandedExtra,
    rows,
    caps,
    byTopic,
    planRestarts,
    flags,
    landedWhy,
    unreadWhy,
    whyOfHeld,
    heldKind,
    holds,
    workOff,
    worktrees,
    running,
    urgent,
    startKind,
    startable,
    cuttable,
    short,
  } = view;
  const { reopen, worktreeWhy, down } = reopenRule(facts, view);

  if (facts.paused)
    return {
      action: "none",
      why: "the dispatcher is paused",
      reasons: [{ why: "the dispatcher is paused" }],
    };

  const start = startRule(facts, view);
  const { startBlock, spent } = start;
  // On a busy machine no topic starts, so none goes before a plan.
  const startPick = facts.busy ? null : start.startPick;
  const { leftOut, planBlock, planPick, codexStuck, codexAsk, restartAsk } = planRule(facts, view, {
    ...start,
    startPick,
  });
  const reasons: Reason[] = [];

  // A lone urgent item goes to a hotfix in place of the urgent start, under the same lane test.
  const lone = startPick && urgent(startPick) ? loneUrgent(facts) : null;
  const chosen: { action: "start" | "plan" | "hotfix" | "ask"; row: PickRow } | null = reopen
    ? null
    : workOff
      ? null
      : startPick
        ? { action: codexAsk ? "ask" : lone ? "hotfix" : "start", row: startPick }
        : planPick
          ? { action: restartAsk ? "ask" : "plan", row: planPick }
          : null;
  const firstWhy = (topic: string | undefined): string =>
    lone && topic === startPick?.topic ? `${topic}'s hotfix opens first` : `${topic} starts first`;

  // ---- the reasons, in row order ----
  for (const r of rows) {
    if (chosen?.row === r) continue;
    const wt = worktreeWhy.get(r.topic);
    if (reopen?.topic === r.topic) continue;
    let why: string | null;
    if (wt) why = wt;
    else if (running.has(r.topic)) why = "running";
    else if (r.state === "done") continue;
    else if (r.state === "hold") why = "on hold";
    // Parked before landed: a landed topic with only blocked items left is never offered as done.
    else if (r.state === "planned" && parkedRow(r)) why = "only blocked items";
    else if (r.state === "planned" && landedWhy(r.topic))
      why = `${landedWhy(r.topic)}: never started again (mark it done: ${toolCmd.backlog} prd set ${r.topic} flags=done)`;
    else if (r.state === "planned" && unreadWhy(r.topic) && spent(r))
      why = `no waiting items left, and ${unreadWhy(r.topic)}`;
    else if (r.state === "planned" && spent(r))
      why = `no waiting items left: mark it done (${toolCmd.backlog} prd set ${r.topic} flags+=done) or add items`;
    else if (r.state === "idle") why = "no waiting items";
    else if (workOff && (r.state === "planned" || planning(r.state))) why = workOff;
    else if (r.state === "planned") {
      why = startBlock(r);
      if (!why && holds(r.topic, startKind(r))) why = `no start while ${whyOfHeld(startKind(r), r.topic)}`;
      if (!why && short(r))
        why = `${cuttable(r)} waiting${startable(r) < (r.waiting ?? 0) ? ` (${(r.waiting ?? 0) - startable(r)} more on a declared wait)` : ""}${cuttable(r) < startable(r) ? ` (${startable(r) - cuttable(r)} more a feature)` : ""}, under the wave minimum of ${caps.fixesMin} (a go: ${toolCmd.prd} dispatch --wave-go ${r.topic})${hotKeepersNote(facts, r.topic)}`;
      if (!why && facts.busy) why = "the machine is busy";
      if (!why && reopen) why = `waits a tick: ${reopen.why}`;
      if (!why) why = `waits a tick: ${firstWhy(startPick?.topic)}`;
    } else if (planning(r.state)) {
      why = planBlock(r);
      if (!why && holds(r.topic, "plan")) why = `no plan while ${whyOfHeld("plan", r.topic)}`;
      if (!why && reopen) why = `waits a tick: ${reopen.why}`;
      if (!why)
        why = `waits a tick: ${chosen?.action === "plan" || chosen?.action === "ask" ? `${chosen.row.topic} is planned first` : firstWhy(chosen?.row.topic)}`;
    } else why = `state ${r.state}`;
    reasons.push({ topic: r.topic, why, ...(down.has(r.topic) ? { down: true as const } : {}) });
  }
  for (const w of worktrees)
    if (!byTopic.has(w.topic) && reopen?.topic !== w.topic)
      reasons.push({
        topic: w.topic,
        why: `${worktreeWhy.get(w.topic)} (no registry row)`,
        ...(down.has(w.topic) ? { down: true as const } : {}),
      });

  if (reopen) return { ...reopen, reasons };
  if (chosen?.action === "hotfix" && lone)
    return {
      action: "hotfix",
      topic: chosen.row.topic,
      item: lone.item,
      name: lone.name,
      why: `one urgent item waiting (${lone.item}): a hotfix, hotfix-${lone.name}, not a one-item wave (a wave instead: ${toolCmd.prd} dispatch --wave-go ${URGENT_TOPIC})`,
      reasons,
    };
  if (chosen?.action === "ask") {
    const t = chosen.row.topic;
    const kind = chosen.row === startPick ? "prd" : "plan";
    const failed = codexAsk ? codexStuck(kind, t) : null;
    if (failed !== null)
      return {
        action: "ask",
        topic: t,
        session: `${kind}-${t}`,
        worktree: `${kind}-${t}`,
        why: `${kind}-${t}'s start failed ${MAX_REOPENS} times, not started again: ${failed}`,
        text: `${kind}-${t}'s start failed ${MAX_REOPENS} times (${failed}), so the dispatcher stopped starting it. Start it once more, or hold ${t}?`,
        options: REOPEN_OPTIONS,
        reasons,
      };
    return {
      action: "ask",
      topic: t,
      session: `plan-${t}`,
      worktree: `plan-${t}`,
      why: `plan-${t} stopped again on a draft after ${MAX_REOPENS} restarts`,
      text: `plan-${t} (plan-${t}) stopped again on its draft after ${MAX_REOPENS} restarts. Reopen it once more, or hold ${t}?`,
      options: REOPEN_OPTIONS,
      reasons,
    };
  }
  if (chosen) {
    const r = chosen.row;
    const waveGo = entryOf(facts.waveGo, r.topic);
    const why =
      chosen.action === "plan"
        ? r.state === "replan"
          ? "flagged replan"
          : r.state === "draft"
            ? `a draft with no live planner (restart ${(entryOf(planRestarts, r.topic) ?? 0) + 1} of ${MAX_REOPENS})`
            : `${r.waiting} waiting, no plan yet${leftOut ? ` (the lookahead leaves out ${leftOut} planned on a running topic's hot files)` : ""}`
        : flags(r).includes("standing")
          ? `${r.waiting ?? 0} waiting fixes${urgent(r) ? ", urgent: goes first" : ""}${
              urgent(r) && strandedExtra.length
                ? `, and ${strandedExtra.length} stranded claim${strandedExtra.length === 1 ? "" : "s"} (${strandedExtra.join(", ")})`
                : ""
            }${
              urgent(r) && waveGo && loneUrgent({ ...facts, waveGo: {} })
                ? `, a wave and not a hotfix on ${goText(waveGo)}`
                : ""
            }${
              !urgent(r) && cuttable(r) < caps.fixesMin && waveGo
                ? `, under the wave minimum of ${caps.fixesMin} on ${goText(waveGo)}${hotKeepersNote(facts, r.topic)}`
                : ""
            }`
          : "planned, and nothing stops it";
    return { action: chosen.action, topic: r.topic, why, reasons };
  }
  return {
    action: "none",
    why: workOff ?? (heldKind ? whyOfHeld(heldKind) : facts.busy ? "the machine is busy" : "nothing to do"),
    reasons,
  };
}
