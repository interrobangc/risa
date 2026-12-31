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
import type { RunningView } from "./pick-view.ts";

/**
 * The reopen, or the ask for one more, that goes first (null: none); why each worktree's topic is passed over;
 * the topics that are down; and those parked, which hold no lane (RISA-6014): a prd/ worktree nobody is in and
 * no reopen, resume, rotation, lander or closer is about to fill. UNSURE: those parked at the last tick that count now,
 * as this one can't tell whether somebody is in them or whether they landed, and those with nobody in them here that
 * another machine's claim runs in a lane, whose lane is that one's (RISA-6160); both still come back as parked ones do.
 * Neither ever rests on the view's lanes, as those are counted from PARKED (pick-view.ts).
 */
export function reopenRule(facts: PickFacts, view: RunningView) {
  const {
    caps,
    now,
    byTopic,
    sessions,
    reopensOf,
    flags,
    landedWhy,
    unreadWhy,
    whyOfHeld,
    holds,
    reopenAskOf,
    worktrees,
    running,
    laneless,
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
  const parked = new Set<string>();
  const unsure = new Set<string>();
  /** Nobody is in TOPIC's worktree here, and nothing is about to fill it. */
  const park = (topic: string) => (laneElsewhere(topic) ? unsure : parked).add(topic);
  /** Whether another machine runs TOPIC in a lane: not where it only plans it or keeps it at rest (RISA-5449). */
  const laneElsewhere = (topic: string): boolean => {
    const row = byTopic.get(topic);
    return !!row?.elsewhere && !row.noLane;
  };
  /** Whether S is being rotated: marked, within the grace (an unreadable time: yes). */
  const beingRotated = (s: PickSession | undefined): boolean => {
    const at = asTime(s?.rotatingAt);
    return !!s?.rotating && (Number.isNaN(at) || now - at < ROTATING_GRACE_MS);
  };
  // The lanes at work beside a dead session's own: each other running topic whose orchestrator isn't known
  // gone (a topic with no worktree here, or that another machine runs, counts, as it does for a start), and each urgent hotfix. A dead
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
    [...running].filter((t) => t !== topic && !laneless.has(t) && (!gone.has(t) || laneElsewhere(t))).length +
    urgentHotfixes;
  /**
   * What a topic ended idle, or parked at the last tick, waits for though it may come back, or null: it is a start,
   * never over the cap or the fixes' share, and the first in the queue: a lane that frees goes to it before any start
   * (the reopen goes ahead of one). Its own lane, kept by one whose launch failed, is not counted against it.
   */
  const comebackWaits = (topic: string): string | null => {
    const held = [...lanes].filter((t) => t !== topic).length + urgentHotfixes;
    const refused = entryOf(facts.refused, topic);
    if (refused) return refused;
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
    // Ended idle by the dispatcher (RISA-5240), or by itself with its topic at rest (RISA-5225): down, and no death.
    const idle = w.kind === "prd" && downIdle(s) ? s.idleEnd : null;
    const back = idle && comeback(w.topic, idle, facts, view);
    const howEnded = idle?.self ? "ended itself, at rest" : "ended idle";
    // A landed planner's worktree is tidy's; the topic speaks for itself.
    if (finished && w.kind === "plan") continue;
    const landed = w.kind === "prd" ? landedWhy(w.topic) : null;
    const waitHold = facts.waitHolds?.[w.topic];
    /** WHY, for an orchestrator that nothing here brings back: its topic is down once it is known gone. */
    const staysDown = (text: string): string => {
      if (w.kind === "prd" && !s?.live && !s?.unknown) down.add(w.topic);
      return rests(text);
    };
    /** WHY, for an orchestrator known gone (no lander, resume or rotation fills it) that nothing here brings back: its topic holds no lane. */
    const rests = (text: string): string => {
      if (w.kind === "prd" && gone.has(w.topic) && !unread) park(w.topic);
      return text;
    };
    // Parked at the last tick, or ended idle: its lane may have gone to another since, so once what parked it has
    // passed it comes back as a start does, in its turn, and holds none till it is taken. A death out of a lane keeps
    // that lane, and so does one whose launch failed on its way back (dispatch drops it from facts.parkedLanes then).
    const failed = entryOf(facts.codexFailed, w.session) !== undefined;
    const rested = w.kind === "prd" && !!facts.parkedLanes?.includes(w.topic);
    const returning = w.kind === "prd" && gone.has(w.topic) && (rested || (!!idle && !failed));
    // One whose launch failed has its project's lane, but the machine's went by with nobody in it: asked for again.
    const gated = returning || (failed && w.kind === "prd") ? { returns: true as const } : {};
    const waits = () => (returning || idle ? comebackWaits(w.topic) : null);
    const over = reopensOf(w) >= MAX_REOPENS && (!idle || failed);
    // Neither landed nor not: a reopen, the closer's too, could start a finished topic again, and none is called down.
    // The user's hold keeps its own words, but for a done row.
    const onHold = flags(row).includes("hold") && !finished;
    const unread = w.kind === "prd" && !!unreadWhy(w.topic) && !s?.live && !s?.unknown;
    if (returning && !unread) park(w.topic);
    else if (rested && !s?.live && (unread || s?.unknown)) unsure.add(w.topic);
    if (unread && !onHold) why = `${unreadWhy(w.topic)}: ${what} isn't live, and isn't reopened till it can`;
    else if (finished) why = staysDown("done; its worktree is left over");
    // The user's brake (or the answer "hold the topic"): a dead session stays down, the closer of a
    // done lander wave included (RISA-2571).
    else if (flags(row).includes("hold") && !s?.live)
      why = rests(`on hold; ${what} isn't live (not reopened)`);
    // Its lane is the other machine's: a reopen here, a lander wave's closer too, which claims nothing, would be a second
    // session on it (RISA-6160). The resume waits by the same claim (dispatch's resume-decision.ts).
    else if (row?.elsewhere && !s?.live && !s?.unknown && !beingRotated(s))
      why = rests(`${row.elsewhere} runs it: ${what} isn't reopened here`);
    // Signed off on purpose with `risa bye` (session.sh clears the mark on each start): no death (RISA-2902).
    else if (s?.bye && !s.live)
      why = staysDown(
        `${what} signed off (risa bye): not reopened (${toolCmd.prd} rm ${w.name} frees its hot files)`,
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
    else if (s?.unread && !s.live) why = `${what}'s record can't be read: not reopened`;
    else if (!s?.managed) {
      why = s?.live ? `running, opened by hand` : `opened by hand, ${what} isn't live (left alone)`;
      // With no record at all it may be a start under way or one that failed: only a list of the sessions tells.
      if (s || (facts.sessions && !entryOf(facts.codexFailed, w.session))) rests(why);
    } else if (s.live) why = w.kind === "plan" ? "being planned" : "running";
    else if (s.unknown) why = `${what}'s liveness unknown (ps failed): not reopened`;
    else if (s.resuming) why = `${what} stopped on a usage limit: the resume brings it back (not counted)`;
    else if (s.stalled)
      why = `${what} stopped on a usage limit: not reopened before its reset (the resume brings it back)`;
    else if (beingRotated(s)) why = `${what} is being rotated`;
    else if (idle && !back)
      why = rests(`down, its session ${howEnded}, its lane free: back once ${idleBack(idle)}`);
    // What parks a topic is asked before what only holds its reopen (a drain, a login): a parked one frees its lane
    // whatever holds it.
    // A standing topic's, ended by itself while it waits by order (RISA-5225): its named wait holds the reopen, at
    // most to its own time. Any other topic rests by the mark alone: one without it had something in hand or unread.
    // A death (a crash, a kill) with such a wait is reopened as any: the other work was its own.
    else if (!idle && w.kind === "prd" && s.selfEnded && standing(row) && waitHold && !waitHold.over)
      why = rests(`${what} ended itself; not reopened while ${waitHold.line}`);
    else if (!idle && w.kind === "prd" && idleStanding(row))
      why = staysDown(
        `${what} ${s.selfEnded ? "ended itself" : "died"} with nothing waiting: not reopened (${toolCmd.prd} rm ${w.name} frees its hot files)`,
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
        `${what} ended itself with nothing sliceable: not reopened or counted until new work appears (${toolCmd.prd} rm ${w.name} frees its hot files)`,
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
        `${what} ended itself; ${cuttable(row)} waiting, under the wave minimum of ${caps.fixesMin}: not reopened or counted until it is met (a go: ${toolCmd.prd} dispatch --wave-go ${w.topic}; ${toolCmd.prd} rm ${w.name} frees its hot files)`,
      );
    else if (over && reopenAskOf(w.topic))
      why = rests(`${what} died after ${MAX_REOPENS} reopens; waits on ask ${reopenAskOf(w.topic)?.id}`);
    else if (holds(w.topic, w.kind === "plan" ? "plan" : "prd", s))
      why = `${what} ${idle ? howEnded : "died"}; not reopened while ${whyOfHeld(w.kind === "plan" ? "plan" : "prd", w.topic, s)}`;
    // The question takes no lane, so it waits for none (RISA-6156).
    else if (idle && !over && waits()) why = `${howEnded}, and ${back}: ${waits()}`;
    else if (!over && waits()) why = `${what} isn't live and its lane was given up: ${waits()}`;
    else if (gated.returns && entryOf(facts.refused, w.topic))
      why = `${what} died; ${entryOf(facts.refused, w.topic)}`;
    else if (over) {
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
    } else if (idle) {
      why = `${howEnded}, and ${back}: reopened`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} ${idle.self ? howEnded : `was ${howEnded}`}, and ${back} (not counted)`,
        comeback: true,
        ...gated,
        reasons: [],
      };
    } else if (w.kind === "prd" && atWorkBeside(w.topic) >= caps.prds)
      // Its lane went to another while it was down (one opened by hand, or a lowered cap): back, it
      // would run over the cap (RISA-5163). It comes back when a lane frees; nothing is counted.
      why = `${what} died; waits for a lane (${atWorkBeside(w.topic)} of ${caps.prds} at work without it): reopened when one frees`;
    else {
      why = `${what} died`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} died (reopen ${reopensOf(w) + 1} of ${MAX_REOPENS})${s.selfEnded && standing(row) && waitHold?.over ? `; ${waitHold.line}` : ""}`,
        ...gated,
        reasons: [],
      };
    }
    worktreeWhy.set(w.topic, worktreeWhy.has(w.topic) ? `${worktreeWhy.get(w.topic)}; ${why}` : why);
  }

  return { reopen, worktreeWhy, down, parked, unsure };
}
