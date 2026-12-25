// The idle lane as a step of the tick (RISA-5240, RISA-5242): lane-idle.ts decides; this reads each
// live, managed, run-through prd session's idle time, what it has running and what it waits on, and
// acts through the step's door: a message to the session, the park (rotate.sh --park), a report.
// It files no question. Not while limited: a parked topic's next start opens a claude.
import { branchKinds, toolCmd } from "../config/config.ts";
import { JournalDown, journalOf } from "../landing/door.ts";
import { openQuestions } from "../scheduling/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/door.ts";
import { rotationGate } from "./dispatch-context.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { idleOf } from "./finish.ts";
import { standingIdleWhy } from "./land-idle.ts";
import {
  GRACE_MIN,
  LANE_IDLE_SESSION,
  PARK_WINDOW_MIN,
  laneIdleDecide,
  laneIdleSettings,
} from "./lane-idle.ts";
import type { IdleLane, LaneIdleAction, LaneIdleState } from "./lane-idle.ts";
import { onlyWaits, sliceJob, topicJob } from "./live-work.ts";
import { DISPATCH_SESSION, STUCK_SESSION } from "./names.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import { workOf } from "./step-stuck.ts";
import type { Say, Step, StepFacts } from "./step.ts";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The sessions' own asks: a stuck or context question is the coordinator's, never what a lane waits on. */
const OWN = new Set([DISPATCH_SESSION, STUCK_SESSION, LANE_IDLE_SESSION]);

/** Whether a landing of BRANCH is under way in the journal; one that can't be read counts, and is said. */
function landing(branch: string, { p, env }: StepFacts, say: Say) {
  try {
    return journalOf({ env, root: p.loops })
      .list()
      .some((r) => r.branch === branch);
  } catch (e) {
    if (e instanceof JournalDown) {
      say(`lane-idle: ${branch} is left alone, the landing journal can't be read: ${messageOf(e)}`);
      return true;
    }
    throw e;
  }
}

/**
 * The lanes as the decision reads them. IDLEMS: the shortest window, under which nothing more is
 * read. LANDS: whether a landing of a branch is under way (tests' stand-in for the journal).
 */
export function readLanes(
  facts: StepFacts,
  idleMs: number,
  say: Say,
  lands: (branch: string) => boolean = (branch) => landing(branch, facts, say),
): IdleLane[] {
  const { p, g } = facts;
  const now = g.facts.now;
  const kinds = branchKinds();
  const sessions = g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    topic: r.record.topic,
    live: r.live,
    record: r.record,
  }));
  const watched = sessions.filter(
    ({ record: r, live, topic }) =>
      live && topic && r.kind === "prd" && r.managed === true && r.auto === true && r.rotating !== true,
  );
  if (!watched.length) return [];
  const heartbeats = readHeartbeats(heartbeatDirOf(p.sessions));
  const work = workOf(watched, { sessions, heartbeats }, facts, say);
  const jobs = work.jobs.filter((j) => j.state === "running");
  const asks = openQuestions(g.facts.asks ?? []).filter((a: any) => !OWN.has(a.session ?? ""));
  const rows = g.facts.rows ?? [];
  return watched.map((s) => {
    const topic = s.topic as string;
    const flags: string[] = rows.find((r: any) => r?.topic === topic)?.flags ?? [];
    const beats = heartbeats.filter((h: any) => h.session === s.name && h.pid === s.pid);
    // A call that only waits (`wait any`, `ask --wait`) is no work; a helper agent's call is.
    const calls = beats
      .flatMap((h: any) => Object.values<any>(h.running ?? {}))
      .filter((c) => !onlyWaits(c?.command));
    const idle = beats.length && !calls.length ? idleOf(beats, now, 0).ago : null;
    const wait = jobs.find((j) => j.watch && j.topic === topic);
    const lane: IdleLane = {
      topic,
      session: s.name,
      pid: s.pid,
      builder: s.record.builder === true,
      busy: null,
      idleMs: idle,
      held: flags.includes("hold"),
      question: (asks.find((a: any) => a.topic === topic) as any)?.id ?? null,
      wait: wait ? { id: wait.id, named: (wait.watch as { named?: boolean }).named === true } : null,
    };
    // Under the shortest window nothing acts: the rest (the journal, the backlog) isn't read.
    if (idle === null || idle < idleMs || lane.held) return lane;
    const slices = (g.facts.worktrees ?? []).some((w: any) => kinds.sliceOf(w.branch)?.topic === topic);
    const own = jobs.filter((j) => !j.watch);
    lane.busy = work.running.has(s.name)
      ? "a command under it"
      : work.background.has(s.name)
        ? "a background command"
        : topicJob(s, own) || sliceJob(topic, own)
          ? "a job of its topic"
          : slices
            ? "a slice worktree"
            : lands(kinds.branch("prd", topic))
              ? "a landing under way"
              : null;
    if (!lane.busy && flags.includes("standing"))
      lane.standingIdle = standingIdleWhy(g.facts, topic, { main: p.main }) !== null;
    return lane;
  });
}

/** What the session is told before its park. */
const tellText = (a: LaneIdleAction) =>
  `The dispatcher: ${a.session} has sat idle ${a.minutes} min (${a.why}), so its lane is given up in ${GRACE_MIN} minutes. Now: bring the plan's _Status_ up to date and save it (\`${toolCmd.backlog} plans save ${a.topic}\`, or commit it), commit your work, and stop. The dispatcher then pushes the branch, removes the worktree and ends this session; the branch and every commit are kept, and ${a.topic} starts again on it ${a.back ?? "when its wait ends"}. Uncommitted or untracked files stop the parking: nothing is ever dropped. Work you can do meanwhile keeps the lane: just carry on.`;

/** What an idle session with nothing it waits on is told. */
const nudgeText = (a: LaneIdleAction) =>
  `The dispatcher: ${a.session} has run nothing for ${a.minutes} min and waits on nothing it declared. Carry on with the plan's next part. If a step is blocked, declare it (\`${toolCmd.prd} job watch\`, naming the blocked step and the work you do meanwhile) and do that work; a wait that stops the whole lane is the stuck alarm's.`;

const WOULD = { nudge: "nudge", tell: "tell", park: "park", refused: "report the failed park of" };

/** PREV and NEXT: the entries before and after the decision; an act that failed corrects NEXT's own. */
type Facts = { prev: LaneIdleState; next: LaneIdleState };

/** Messages A's session; one that wasn't sent is tried again next tick. */
function tellOne(a: LaneIdleAction, { prev, next }: Facts, door: StepDoor, say: Say) {
  try {
    door.mail(a.type === "tell" ? tellText(a) : nudgeText(a), a.session);
    say(`lane-idle: ${a.type === "tell" ? "told" : "nudged"} ${a.session}, idle ${a.minutes} min (${a.why})`);
  } catch (e) {
    if (prev[a.topic]) next[a.topic] = prev[a.topic];
    else delete next[a.topic];
    say(`lane-idle: telling ${a.session} failed: ${messageOf(e)}`);
  }
}

/** Parks A's lane and reports it; a refused park is noted, and reported next tick. */
function parkOne(a: LaneIdleAction, { next }: Facts, door: StepDoor, say: Say) {
  const { ok, said } = door.park(a.topic, a.why);
  if (!ok) {
    const e = next[a.topic];
    if (e) e.failed = said;
    return say(`lane-idle: ${toolCmd.prd} rotate ${a.topic} --park failed: ${said}`);
  }
  delete next[a.topic];
  const text = `${a.session} sat idle ${a.minutes} min (${a.why}): the dispatcher parked ${a.topic}, freeing its lane. Its branch and commits are kept and pushed; it starts again when nothing holds it. ${said}`;
  const failed = door.report({ topic: a.topic, text, session: LANE_IDLE_SESSION });
  say(`lane-idle: parked ${a.topic} (${a.why})${failed === null ? "" : " (its report wasn't filed)"}`);
}

/** Reports A's refused park and tells its session why; a report that wasn't filed is tried again next tick. */
function refusedOne(a: LaneIdleAction, { next }: Facts, door: StepDoor, say: Say) {
  const text = `${toolCmd.prd} rotate ${a.topic} --park, run by the dispatcher for ${a.session} (${a.why}), was refused: ${a.line ?? "no output"}. Nothing was removed and the session runs on; it is tried again in a while, for ${PARK_WINDOW_MIN} minutes from its tell.`;
  const failed = door.report({ topic: a.topic, text, session: LANE_IDLE_SESSION });
  if (failed !== null) {
    delete next[a.topic]?.refusedAt;
    return say(`lane-idle: filing the report for ${a.topic} failed: ${failed}`);
  }
  try {
    door.mail(
      `The dispatcher: parking ${a.topic} was refused: ${a.line ?? "no output"}. Fix that (commit or save what is left), then stop.`,
      a.session,
    );
  } catch (e) {
    say(`lane-idle: telling ${a.session} failed: ${messageOf(e)}`);
  }
  say(`lane-idle: reported ${a.topic} (the park was refused)`);
}

/** Applies ACTIONS in order through DOOR, then writes the entries that changed. Returns whether it acted. */
export function actOnLaneIdle(actions: LaneIdleAction[], facts: Facts, door: StepDoor, say: Say): boolean {
  for (const a of actions) {
    if (a.type === "park") parkOne(a, facts, door, say);
    else if (a.type === "refused") refusedOne(a, facts, door, say);
    else tellOne(a, facts, door, say);
  }
  const { prev, next } = facts;
  if (JSON.stringify(next) !== JSON.stringify(prev)) door.update((s) => void (s.laneIdle = next));
  return actions.length > 0;
}

/** Returns whether it acted. Not while paused, draining or limited. `gates`: what stops a rotation on this machine. */
export const laneIdleStep: Step<{ drain: Drain; gates: RotationGates }> = {
  name: "lane-idle",
  runs: (mode) => !mode.paused && !mode.hubDown && !mode.limited,
  fails: "said",
  step(facts, { drain, gates }, say) {
    if (drain.state !== "normal" || facts.env.RISA_LANE_IDLE === "off") return false;
    const { p, g, env, mode } = facts;
    const settings = laneIdleSettings(env);
    const shortest = Math.min(settings.idleMin, settings.builderMin, GRACE_MIN) * 60_000;
    const lanes = readLanes(facts, shortest, say);
    const prev = readState(p.state).laneIdle ?? {};
    const { actions, state } = laneIdleDecide(
      { lanes, ...settings, paused: g.facts.paused, gate: (topic) => rotationGate("prd", gates, topic) },
      prev,
      g.facts.now,
    );
    if (!mode.dryRun) return actOnLaneIdle(actions, { prev, next: state }, stepDoor(facts), say);
    for (const a of actions) say(`lane-idle: would ${WOULD[a.type]} ${a.session} (${a.why})`);
    return false;
  },
};
