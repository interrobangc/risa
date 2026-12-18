// The dead lanes (RISA-4392): a topic's worktree whose orchestrator is gone and that nothing brings
// back by itself (the pick's `down` reasons: signed off, landed, ended in its rm, nothing to do)
// still holds its lane, and the lane step still renews its fleet claim, so the next topic never
// starts. finish.ts closes most of them within a few ticks; one that outlives DEAD_LANE_MIN is told
// to the coordinator's mailbox once, and again only after its lane was freed or ran in between.
import { toolCmd } from "../config/config.ts";
import type { Reason } from "./dispatch-pick.ts";
import { readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import { tellOnce } from "./steps.ts";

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

/** The dead-lane step: the marks and the told keys kept in the state, each due lane told once. */
export function deadLaneStep(
  p: ReturnType<typeof pathsOf>,
  reasons: Reason[],
  {
    dryRun,
    tell,
    out,
    now,
  }: { dryRun: boolean; tell: (text: string) => void; out: (l: string) => void; now: number },
): void {
  const state = readState(p.state);
  const { since, due } = deadLanes(state.deadLanes, reasons, now);
  if (dryRun) {
    for (const d of due) out(`dead lane: ${d.topic}, ${d.minutes} min (${d.why})`);
    return;
  }
  const spent = Object.keys(state.coordinatorTold ?? {}).filter(
    (k) => k.startsWith("dead:") && !(k.slice("dead:".length) in since),
  );
  if (spent.length || JSON.stringify(since) !== JSON.stringify(state.deadLanes ?? {}))
    updateState(p.state, (s) => {
      s.deadLanes = since;
      if (!Object.keys(since).length) delete s.deadLanes;
      for (const k of spent) delete s.coordinatorTold?.[k];
    });
  for (const d of due)
    tellOnce(
      p,
      `dead:${d.topic}`,
      [
        `${d.topic}'s lane is dead: no orchestrator for ${d.minutes} min, and none is coming: ${d.why}.`,
        `It still holds its lane and its fleet claim, so topics behind it wait. Clears: \`${toolCmd.prd} finish ${d.topic} --dry-run\` says what is left; \`${toolCmd.prd} rm ${d.topic}\` frees it.`,
      ].join("\n"),
      { tell, out, now },
    );
}
