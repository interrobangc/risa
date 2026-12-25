// The idle lane (RISA-5240, RISA-5242): a lane that sits idle gets work or gives up its place,
// and a builder idle an hour hands off and closes. It asks nobody: its acts are messages to
// the session and reports. Pure decision; step-lane-idle.ts gathers and acts (the land-idle.ts
// pattern). A standing topic idle with nothing runnable stays land-idle.ts's; the question of
// a session that looks stuck stays dispatch-stuck.ts's.
//
//   - laneIdleDecide(facts, state, now): per lane one action or none, and the next state. A lane
//     is a live, managed, run-through prd session (the step passes only those). Nothing for
//     one that is busy (`busy`: a command or a background command under it, a job of its topic
//     or of a slice that isn't a wait, a helper agent, a slice worktree, a landing under way),
//     one whose idle time is unknown (`idleMs` null: a call or a turn that never ended, too), a held row, land-idle's own
//     (`standingIdle`), or one this machine may not rotate (facts.gate); and nothing at all
//     while paused or draining (the state is kept as it is). Idle is the time since its last
//     heartbeat event with no call running.
//       tell    it will be ended, once per session: idle for the window (15 min) on an open question
//               holding its topic (a card, a question to the user: the question stays filed), with no
//               declared wait beside it; or a builder idle for the builder's window (60 min), whatever
//               it waits on, a declared wait included. The step messages it to bring _Status_ up to
//               date and commit.
//       end     after the tell, idle again for the grace (5 min), inside the end window (30 min from the
//               tell): the step looks once more, marks the session's record and ends the session. Nothing
//               is removed: the worktree, the branch and what is uncommitted stay, the topic is down and
//               its lane free (sessions' idle-end.ts). A question answered since the tell ends nothing, a
//               builder's hour aside.
//       refused once per end that didn't go through (the step writes why into the entry): a report and a
//               message to the session; tried again after the window while the end window lasts.
//       nudge   idle for the window with nothing it waits on (no open question, no declared
//               wait of its topic): the step messages it to carry on or to declare what blocks it.
//               Still idle a window after it, with nothing it waits on: the tell and the end above.
//               A bare wait is a wait here; only the stuck alarm asks for its two names (RISA-5239). One
//               past its hold (24 h) is none.
//     Work resumed (an event, a call or something busy more than the grace after the message it
//     answers) clears the nudge and the tell: the session is watched afresh, a builder's hour whole.
//     A topic ended idle comes back by scheduling's pick-comeback.ts: on its question's answer or its
//     wait's end, on a message sent to it since, or on work it didn't have; never at once.
//     State: one entry per topic, { pid, nudgedAt?, toldAt?, why?, hour?, triedAt?,
//     failed?, refusedAt? }; another pid (a fresh session) or a session gone drops it.
// Env: RISA_LANE_IDLE_MIN (15), RISA_BUILDER_IDLE_MIN (60).

/** Idle this many minutes: a lane with nothing it waits on is nudged, one waiting on a question is told. */
export const LANE_IDLE_MIN = 15;
/** A builder idle this many minutes hands off and closes, whatever it waits on. */
export const BUILDER_IDLE_MIN = 60;
/** After the tell, idle again this many minutes: the end. */
export const GRACE_MIN = 5;
/** The end is tried only this many minutes from the tell. */
export const END_WINDOW_MIN = 30;

/** The report's session in the asks queue. */
export const LANE_IDLE_SESSION = "lane-idle";

export type IdleLane = {
  topic: string;
  /** its session's name and pid */
  session: string;
  pid: number;
  /** one session builds the whole topic */
  builder: boolean;
  /** what it has running, or null */
  busy: string | null;
  /** ms since its last event with no call running; null: a call runs, its last turn never ended, or no heartbeat */
  idleMs: number | null;
  /** its row is held */
  held?: boolean;
  /** a standing topic with nothing runnable: land-idle.ts's */
  standingIdle?: boolean;
  /** the open question that holds its topic */
  question?: string | null;
  /** the declared wait it is on, as the waits' reader says it (live-work.ts laneWaits); one past its hold is none */
  wait?: string | null;
  /** a wait of its topic past its hold and still live, in words */
  ranOut?: string | null;
  /** its topic's live waits, by job id, one past its hold too: any one's end brings the topic back */
  waits?: string[];
};
export type LaneIdleFacts = {
  lanes: IdleLane[];
  paused?: boolean;
  draining?: boolean;
  idleMin?: number;
  builderMin?: number;
  /** why TOPIC's session isn't rotated on this machine, or null */
  gate?: (topic: string) => string | null;
};
export type LaneIdleEntry = {
  pid: number;
  nudgedAt?: number;
  toldAt?: number;
  why?: string;
  /** told for a builder's hour, not for a question */
  hour?: boolean;
  triedAt?: number;
  failed?: string;
  refusedAt?: number;
  /** told because it stayed idle a window after its nudge: ended unless it declares a wait */
  afterNudge?: boolean;
};
export type LaneIdleState = Record<string, LaneIdleEntry>;
export type LaneIdleAction = {
  type: "nudge" | "tell" | "end" | "refused";
  topic: string;
  session: string;
  minutes: number;
  why: string;
  /** what starts the topic again, for the tell */
  back?: string;
  line?: string;
  /** an end's: the session's last event, epoch ms (anything later stops it), and what the topic waits on */
  since?: number;
  question?: string;
  waits?: string[];
};

const MIN = 60_000;
/** What starts a topic again that was ended with nothing it waited on. */
const NEW_WORK = "when it has work it doesn't have now or is sent a message";

/** What LANE's topic waits on, for its mark. */
const onWhat = (lane: IdleLane) => ({
  ...(lane.question ? { question: lane.question } : {}),
  ...(lane.waits?.length ? { waits: lane.waits } : {}),
});

/** Why LANE is given up now, and what brings it back; null: it isn't. */
function endWhy(
  lane: IdleLane,
  idleMs: number,
  windowMs: number,
  builderMs: number,
  sinceNudgeMs: number | null,
) {
  if (lane.question && !lane.wait && idleMs >= windowMs)
    return {
      why: `it waits on ${lane.question}`,
      back: `once ${lane.question} is answered`,
      hour: false,
    };
  if (lane.builder && idleMs >= builderMs)
    return lane.wait
      ? {
          why: `a builder idle, and ${lane.wait}`,
          back: "once that wait ends",
          hour: true,
        }
      : { why: "a builder idle with nothing it waits on", back: NEW_WORK, hour: true };
  // Nudged, and a window on still idle with nothing it waits on: it gives up its place too.
  if (!lane.question && !lane.wait && sinceNudgeMs !== null && sinceNudgeMs >= windowMs && idleMs >= windowMs)
    return {
      why: `still idle after its nudge, with nothing it waits on${lane.ranOut ? ` (${lane.ranOut} ran past its hold)` : ""}`,
      back: NEW_WORK,
      hour: false,
      nudged: true,
    };
  return null;
}

/**
 * ENTRY without the messages LANE's session has worked on from: a call, something busy or an event more than
 * the grace after the last message is work resumed, not the message being answered.
 */
function watchedAfresh(entry: LaneIdleEntry, lane: IdleLane, now: number): LaneIdleEntry {
  const last = Math.max(entry.nudgedAt ?? 0, entry.toldAt ?? 0, entry.refusedAt ?? 0);
  const at = lane.busy || lane.idleMs === null ? now : now - lane.idleMs;
  // A failed end not reported yet is, first.
  if (!last || at <= last + GRACE_MIN * MIN || (entry.failed && !entry.refusedAt)) return entry;
  return { pid: entry.pid };
}

export function laneIdleDecide(
  facts: LaneIdleFacts,
  state: LaneIdleState,
  now: number,
): { actions: LaneIdleAction[]; state: LaneIdleState } {
  if (facts.paused || facts.draining) return { actions: [], state };
  const windowMs = (facts.idleMin ?? LANE_IDLE_MIN) * MIN;
  const builderMs = (facts.builderMin ?? BUILDER_IDLE_MIN) * MIN;
  const graceMs = GRACE_MIN * MIN;
  const actions: LaneIdleAction[] = [];
  const next: LaneIdleState = {};
  for (const lane of facts.lanes) {
    const prev = state[lane.topic];
    let entry: LaneIdleEntry | null = prev && prev.pid === lane.pid ? { ...prev } : null;
    // A tell whose end window is over: the session went back to work, or its end kept failing.
    if (entry?.toldAt && now - entry.toldAt > END_WINDOW_MIN * MIN) {
      const {
        toldAt: _t,
        why: _w,
        hour: _h,
        afterNudge: _n,
        triedAt: _a,
        failed: _f,
        refusedAt: _r,
        ...rest
      } = entry;
      entry = rest;
    }
    const base = { topic: lane.topic, session: lane.session };
    if (entry) entry = next[lane.topic] = watchedAfresh(entry, lane, now);
    // An end of ours that failed: said once, whatever the session does now.
    if (entry?.failed && !entry.refusedAt) {
      actions.push({ type: "refused", ...base, minutes: 0, why: entry.why ?? "", line: entry.failed });
      entry.refusedAt = now;
      continue;
    }
    if (lane.busy || lane.idleMs === null || lane.held || lane.standingIdle) continue;
    if (facts.gate?.(lane.topic)) continue;
    const minutes = Math.floor(lane.idleMs / MIN);
    if (entry?.toldAt) {
      // Still what it was told for: the question open, or a builder's hour.
      if ((!lane.question || lane.wait) && !entry.hour && !(entry.afterNudge && !lane.wait)) continue;
      if (lane.idleMs < graceMs || now - entry.toldAt < graceMs) continue;
      if (entry.triedAt && now - entry.triedAt < windowMs) continue;
      const since = now - lane.idleMs;
      actions.push({
        type: "end",
        ...base,
        minutes,
        why: entry.why ?? "it sat idle",
        since,
        ...onWhat(lane),
      });
      const { failed: _f, refusedAt: _r, ...rest } = entry;
      next[lane.topic] = { ...rest, triedAt: now };
      continue;
    }
    const sinceNudge = entry?.nudgedAt ? now - entry.nudgedAt : null;
    const end = endWhy(lane, lane.idleMs, windowMs, builderMs, sinceNudge);
    if (end) {
      actions.push({ type: "tell", ...base, minutes, why: end.why, back: end.back });
      next[lane.topic] = {
        ...(entry ?? { pid: lane.pid }),
        toldAt: now,
        why: end.why,
        ...(end.hour ? { hour: true } : {}),
        ...("nudged" in end ? { afterNudge: true } : {}),
      };
      continue;
    }
    if (lane.idleMs >= windowMs && !lane.question && !lane.wait && !entry?.nudgedAt) {
      actions.push({
        type: "nudge",
        ...base,
        minutes,
        why: lane.ranOut ? `nothing it waits on: ${lane.ranOut} ran past its hold` : "nothing it waits on",
      });
      next[lane.topic] = { ...(entry ?? { pid: lane.pid }), nudgedAt: now };
    }
  }
  return { actions, state: next };
}

/** A window from ENV's KEY, else D. */
const minutesOf = (env: NodeJS.ProcessEnv, key: string, d: number) => {
  const n = Number(env[key]);
  return env[key] && Number.isFinite(n) && n > 0 ? n : d;
};

/** The windows from RISA_LANE_IDLE_MIN and RISA_BUILDER_IDLE_MIN. */
export const laneIdleSettings = (env: NodeJS.ProcessEnv = process.env) => ({
  idleMin: minutesOf(env, "RISA_LANE_IDLE_MIN", LANE_IDLE_MIN),
  builderMin: minutesOf(env, "RISA_BUILDER_IDLE_MIN", BUILDER_IDLE_MIN),
});
