// The dead lanes (RISA-4392): a topic's worktree whose orchestrator is gone and that nothing brings
// back by itself (the pick's `down` reasons: signed off, landed, ended in its rm, nothing to do)
// still holds its lane, and the lane step still renews its fleet claim, so the next topic never
// starts. finish.ts closes most of them within a few ticks; one that outlives DEAD_LANE_MIN is told
// to the coordinator's mailbox once, and again only after its lane was freed or ran in between.
import { toolCmd } from "../config/config.ts";
import type { Reason } from "../scheduling/door.ts";
import { leftIn } from "./finish-facts.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step } from "./step.ts";

/** How long a lane may be dead before the coordinator is told. */
export const DEAD_LANE_MIN = 30;

/**
 * SINCE (topic → when its lane was first seen dead) brought up to REASONS, and the lanes dead for
 * DEAD_LANE_MIN at NOW. Pure.
 */
export function deadLanes(
  since: Record<string, string> | undefined,
  reasons: Reason[],
  now: number,
): { since: Record<string, string>; due: { topic: string; why: string; minutes: number }[] } {
  const next: Record<string, string> = {};
  const due: { topic: string; why: string; minutes: number }[] = [];
  for (const { topic, why, down } of reasons) {
    if (!topic || !down) continue;
    const at = Date.parse(since?.[topic] ?? "");
    const first = Number.isFinite(at) ? at : now;
    next[topic] = new Date(first).toISOString();
    const minutes = Math.floor((now - first) / 60_000);
    if (minutes >= DEAD_LANE_MIN) due.push({ topic, why, minutes });
  }
  return { since: next, due };
}

type Lanes = ReturnType<typeof deadLanes>;

/** Keeps the marks and the told keys in the state, WAS what it held, and tells of each due lane once. */
export function actOnDeadLanes(
  { since, due }: Lanes,
  {
    was,
    now,
    left,
  }: {
    was: Pick<DispatchState, "deadLanes" | "coordinatorTold">;
    now: number;
    left: (topic: string) => string;
  },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
) {
  const spent = Object.keys(was.coordinatorTold ?? {}).filter(
    (k) => k.startsWith("dead:") && !(k.slice("dead:".length) in since),
  );
  if (spent.length || JSON.stringify(since) !== JSON.stringify(was.deadLanes ?? {}))
    door.update((s) => {
      s.deadLanes = since;
      if (!Object.keys(since).length) delete s.deadLanes;
      for (const k of spent) delete s.coordinatorTold?.[k];
    });
  for (const d of due) {
    // Told once: the lane is read for the first tell alone.
    if (was.coordinatorTold?.[`dead:${d.topic}`]) continue;
    const text = [
      `${d.topic}'s lane is dead: no orchestrator for ${d.minutes} min, and none is coming: ${d.why}.`,
      `Left in it: ${left(d.topic)}.`,
      `It still holds its lane and its fleet claim, so topics behind it wait. Clears: \`${toolCmd.prd} finish ${d.topic} --dry-run\` says what is left; \`${toolCmd.prd} rm ${d.topic}\` frees it.`,
    ].join("\n");
    door.tellOnce(`dead:${d.topic}`, text, now, say);
  }
}

/** Not while paused: the pick then gives no reasons, and the marks stay as they are. It never counts as acting. */
export const deadLaneStep: Step<{ reasons: Reason[] }> = {
  name: "dead lane",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { reasons }, say) {
    const { now } = facts.g.facts;
    const was = readState(facts.p.state);
    const lanes = deadLanes(was.deadLanes, reasons, now);
    if (!facts.mode.dryRun)
      actOnDeadLanes(
        lanes,
        { was, now, left: (t) => leftIn(t, facts.p, facts.g.facts.rows) },
        stepDoor(facts),
        say,
      );
    else for (const d of lanes.due) say(`dead lane: ${d.topic}, ${d.minutes} min (${d.why})`);
    return false;
  },
};
