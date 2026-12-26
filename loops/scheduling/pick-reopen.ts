// The pick's rule 2 (pick.ts): the sessions in the worktrees, which comes back, and why each other one doesn't.
// Pure.

import { toolCmd } from "../config/config.ts";
import { ROTATING_GRACE_MS, downIdle, idleBack } from "../sessions/door.ts";
import {
  MAX_REOPENS,
  REOPEN_OPTIONS,
  SHARE_WHY,
  asTime,
  entryOf,
  fixesShare,
  planning,
} from "./pick-facts.ts";
import { comeback } from "./pick-comeback.ts";
import { selfEndBlock } from "./pick-standing.ts";
import { hotfixLanes } from "./urgent-hotfix.ts";
import type { Pick, PickFacts, PickSession } from "./pick-facts.ts";
import type { PickView } from "./pick-view.ts";

/**
 * The reopen, or the ask for one more, that goes first (null: none); why each worktree's topic is passed over;
 * and the topics that are down.
 */
export function reopenRule(facts: PickFacts, view: PickView) {
  const {
    caps,
    now,
    byTopic,
    sessions,
    reopensOf,
    flags,
    landedWhy,
    whyOfHeld,
    holds,
    reopenAskOf,
    worktrees,
    running,
    lanes,
    workOff,
    runningRows,
    inFlight,
    standing,
    urgent,
    idleStanding,
    cuttable,
    short,
  } = view;
  let reopen: Pick | null = null;
  // Why each worktree's topic is passed over.
  const worktreeWhy = new Map<string, string>();
  // The topics whose orchestrator is gone with no reopen, resume, ask or lander to come (RISA-4392).
  const down = new Set<string>();
  /** Whether S is being rotated: marked, within the grace (an unreadable time: yes). */
  const beingRotated = (s: PickSession | undefined): boolean => {
    const at = asTime(s?.rotatingAt);
    return !!s?.rotating && (Number.isNaN(at) || now - at < ROTATING_GRACE_MS);
  };
  // The lanes at work beside a dead session's own: each other running topic whose orchestrator isn't known
  // gone (a topic with no worktree here counts, as it does for a start), and each urgent hotfix. A dead
  // session's worktree is no lane at work, though a start still counts it; one whose lane is kept for it
  // (its wave the lander's or its closer due, stopped on a usage limit, being rotated) is.
  const urgentHotfixes = hotfixLanes(facts).length;
  const gone = new Set(
    worktrees
      .filter((o) => o.kind === "prd")
      .filter((o) => {
        const os = sessions.get(o.session);
        // The closer of a done lander wave comes back whatever the cap.
        const lander = os?.lander === "running" || os?.lander === "open";
        const kept = lander || os?.resuming || os?.stalled || beingRotated(os);
        return !os?.live && !os?.unknown && !kept;
      })
      .map((o) => o.topic),
  );
  const atWorkBeside = (topic: string): number =>
    [...running].filter((t) => t !== topic && !gone.has(t)).length + urgentHotfixes;
  /**
   * What a topic ended idle waits for though it may come back, or null: it is a start, never over the cap or
   * the fixes' share (rule 5: a lane always stays for other work; the urgent topic aside), and the first in the queue: a lane that frees goes to it before any start (the reopen goes ahead of one).
   */
  const comebackWaits = (topic: string): string | null => {
    const held = lanes.size + urgentHotfixes;
    if (workOff) return workOff;
    if (facts.busy) return "the machine is busy";
    if (held >= caps.prds) return `it waits for a lane, first in the queue (${held} of ${caps.prds} running)`;
    const others = runningRows.filter((r) => r.topic !== topic && lanes.has(r.topic));
    const row = byTopic.get(topic);
    const share = fixesShare(caps.prds);
    const fixesHeld = others.filter(standing).length + urgentHotfixes;
    if (row && standing(row) && !urgent(row) && fixesHeld >= share)
      return `${SHARE_WHY} ${fixesHeld} of the ${share} they may`;
    const alone = others.find((r) => flags(r).includes("alone"));
    if (alone) return `${alone.topic} runs alone`;
    return flags(row).includes("alone") && held ? "it runs alone, and others are running" : null;
  };
  for (const w of worktrees) {
    const s = sessions.get(w.session);
    const what = w.kind === "plan" ? "its planner" : "its orchestrator";
    const row = byTopic.get(w.topic);
    // A plan worktree is a planner at work while its row is `to-write`, `replan` or `draft`.
    const finished = w.kind === "plan" ? row && !planning(row.state) : row?.state === "done";
    let why: string;
    // Ended idle by the dispatcher (RISA-5240): down, and no death.
    const idle = w.kind === "prd" && downIdle(s) ? s.idleEnd : null;
    const back = idle && comeback(w.topic, idle, facts, view);
    // Ended by itself, on a topic that isn't standing, with no work in hand or an open question of its own
    // (RISA-5225): an end on purpose, no death. It rests until something comes for it. With work in hand and
    // no question it is reopened as a death is, and so is one never read with nothing in hand, or whose named
    // wait ran past its hold. A standing topic has its own rule below.
    // A mark with no time that can be read is none.
    const marked = !Number.isNaN(Date.parse(String(s?.selfEnded)));
    const end = w.kind === "prd" && !idle && marked ? facts.selfEnds?.[w.session] : undefined;
    const settled = !!end?.questions?.length || (!!end?.settled && !inFlight(w.topic));
    const waitsUnread = end?.waits && !facts.laneWaits ? "its waits can't be read" : undefined;
    const unread = entryOf(facts.inHand, w.topic)?.unread ?? waitsUnread;
    const over = !!facts.waitHolds?.[w.topic]?.over;
    const rest = end && row && !standing(row) && settled && !over ? end : null;
    const lifted = rest?.held && !flags(row).includes("hold") ? "its hold was lifted" : null;
    const called = rest && (lifted ?? comeback(w.topic, { ...rest, at: String(s?.selfEnded) }, facts, view));
    // A landed planner's worktree is tidy's; the topic speaks for itself.
    if (finished && w.kind === "plan") continue;
    const landed = w.kind === "prd" ? landedWhy(w.topic) : null;
    const waitHold = facts.waitHolds?.[w.topic];
    /** WHY, for an orchestrator that nothing here brings back: its topic is down once it is known gone. */
    const staysDown = (text: string): string => {
      if (w.kind === "prd" && !s?.live && !s?.unknown) down.add(w.topic);
      return text;
    };
    if (finished) why = staysDown("done; its worktree is left over");
    // The user's brake (or the answer "hold the topic"): a dead session stays down, the closer of a
    // done lander wave included (RISA-2571).
    else if (flags(row).includes("hold") && !s?.live) why = `on hold; ${what} isn't live (not reopened)`;
    // Signed off on purpose with `risa bye` (session.sh clears the mark on each start): no death (RISA-2902).
    else if (s?.bye && !s.live)
      why = staysDown(
        `${what} signed off (risa bye): not reopened (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    // The lander's wave (fix-lander): its orchestrator was ended on purpose, and comes back once.
    else if (w.kind === "prd" && s?.lander === "running" && !s.live)
      why = `its wave is run by the lander (\`${toolCmd.prd} lander state ${w.topic}\`): not reopened`;
    else if (w.kind === "prd" && s?.lander === "open" && !s.live) {
      if (s.unknown) why = `${what}'s liveness unknown (ps failed): not reopened`;
      else if (s.resuming) why = `${what} stopped on a usage limit: the resume brings it back (not counted)`;
      else if (s.stalled)
        why = `${what} stopped on a usage limit: not reopened before its reset (the resume brings it back)`;
      else if (holds(w.topic, "prd", s))
        why = `its wave is done; ${what} isn't reopened while ${whyOfHeld("prd", w.topic, s)}`;
      else {
        why = `its wave is done: ${what} comes back to close it`;
        reopen ??= {
          action: "reopen",
          topic: w.topic,
          session: w.session,
          worktree: w.name,
          why: `${w.session}'s wave is done: the closer (not counted)`,
          counted: false,
          reasons: [],
        };
      }
    } else if (landed && !s?.live)
      why = staysDown(`${landed}: not reopened (${toolCmd.prd} rm ${w.name} marks it done)`);
    // Closed on purpose (RISA-1571): rm marked the record before its teardown, so a session that
    // ended before the worktree went (rm's own end of its caller, or rm stopped part way) is no death.
    else if (s?.removing && !s.live)
      why = staysDown(
        `${what} ended through ${toolCmd.prd} rm, its worktree left: not reopened (${toolCmd.prd} rm ${w.name} finishes it)`,
      );
    else if (!s?.managed)
      why = s?.live ? `running, opened by hand` : `opened by hand, ${what} isn't live (left alone)`;
    else if (s.live) why = w.kind === "plan" ? "being planned" : "running";
    else if (s.unknown) why = `${what}'s liveness unknown (ps failed): not reopened`;
    else if (s.resuming) why = `${what} stopped on a usage limit: the resume brings it back (not counted)`;
    else if (s.stalled)
      why = `${what} stopped on a usage limit: not reopened before its reset (the resume brings it back)`;
    else if (beingRotated(s)) why = `${what} is being rotated`;
    else if (idle && !back) why = `down, its session ended idle, its lane free: back once ${idleBack(idle)}`;
    else if (holds(w.topic, w.kind === "plan" ? "plan" : "prd", s))
      why = `${what} ${idle ? "ended idle" : called ? "ended itself" : "died"}; not reopened while ${whyOfHeld(w.kind === "plan" ? "plan" : "prd", w.topic, s)}`;
    else if (idle && comebackWaits(w.topic)) why = `ended idle, and ${back}: ${comebackWaits(w.topic)}`;
    // Ended by itself while it waits by order (RISA-5225): its named wait holds the reopen, at most to its
    // own time. A death (a crash, a kill) with such a wait is reopened as any: the other work was its own.
    else if (!idle && w.kind === "prd" && s.selfEnded && waitHold && !waitHold.over)
      why = `${what} ended itself; not reopened while ${waitHold.line}`;
    else if (rest && !called)
      why = staysDown(
        `${what} ended itself: at rest${unread ? ` (${unread} now, so as last read)` : ""}, neither reopened nor counted until ${idleBack({ ...rest, question: rest.questions?.join(" or ") })}, or a go (${toolCmd.prd} dispatch --wave-go ${w.topic}; ${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (!idle && w.kind === "prd" && idleStanding(row))
      why = staysDown(
        `${what} died with nothing waiting: not reopened (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (
      !idle &&
      w.kind === "prd" &&
      s.selfEnded &&
      row &&
      standing(row) &&
      !inFlight(w.topic) &&
      !entryOf(facts.waveGo, w.topic) &&
      selfEndBlock(row, facts.selfEnds?.[w.session], running, facts.waited)
    )
      why = staysDown(
        `${what} ended itself with nothing sliceable: not reopened or counted until new work appears (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (
      !idle &&
      w.kind === "prd" &&
      s.selfEnded &&
      row &&
      standing(row) &&
      !inFlight(w.topic) &&
      short(row)
    )
      // A self-ended standing orchestrator's reopen is its topic's start (RISA-2759): under the wave
      // minimum with no go it stays down, whatever came or went since its end.
      why = staysDown(
        `${what} ended itself; ${cuttable(row)} waiting, under the wave minimum of ${caps.fixesMin}: not reopened or counted until it is met (a go: ${toolCmd.prd} dispatch --wave-go ${w.topic}; ${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (reopensOf(w) >= MAX_REOPENS && (!(idle || called) || entryOf(facts.codexFailed, w.session))) {
      const open = reopenAskOf(w.topic);
      if (open) why = `${what} died after ${MAX_REOPENS} reopens; waits on ask ${open.id}`;
      else {
        why = `${what} died after ${MAX_REOPENS} reopens`;
        reopen ??= {
          action: "ask",
          topic: w.topic,
          session: w.session,
          worktree: w.name,
          why: `${w.session} died again after ${MAX_REOPENS} reopens`,
          text: `${w.session} (${w.name}) died again after ${MAX_REOPENS} reopens. Reopen it once more, or hold ${w.topic}?`,
          options: REOPEN_OPTIONS,
          reasons: [],
        };
      }
    } else if (idle) {
      why = `ended idle, and ${back}: reopened`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} was ended idle, and ${back} (not counted)`,
        comeback: true,
        reasons: [],
      };
    } else if (w.kind === "prd" && atWorkBeside(w.topic) >= caps.prds)
      // Its lane went to another while it was down (one opened by hand, or a lowered cap): back, it
      // would run over the cap (RISA-5163). It comes back when a lane frees; nothing is counted.
      why = `${what} ${called ? `ended itself, and ${called}` : "died"}; waits for a lane (${atWorkBeside(w.topic)} of ${caps.prds} at work without it): reopened when one frees`;
    else if (called) {
      why = `${what} ended itself, and ${called}: reopened`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} ended itself, and ${called} (not counted)`,
        comeback: true,
        reasons: [],
      };
    } else {
      why = `${what} died`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} died (reopen ${reopensOf(w) + 1} of ${MAX_REOPENS})${s.selfEnded && waitHold?.over ? `; ${waitHold.line}` : ""}`,
        reasons: [],
      };
    }
    worktreeWhy.set(w.topic, worktreeWhy.has(w.topic) ? `${worktreeWhy.get(w.topic)}; ${why}` : why);
  }

  return { reopen, worktreeWhy, down };
}
