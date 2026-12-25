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
//     one whose idle time is unknown (`idleMs` null), a held row, land-idle's own
//     (`standingIdle`), or one this machine may not rotate (facts.gate); and nothing at all
//     while paused or draining (the state is kept as it is). Idle is the time since its last
//     heartbeat event with no call running.
//       tell    it will be parked, once per session: idle for the window (15 min) with an open
//               question holding its topic (a card, a question to the user: the question stays
//               filed, its answer starts the topic again); or a builder idle for the builder's
//               window (60 min), whatever it waits on, a named declared wait included. The
//               step messages it to bring _Status_ up to date and commit.
//       park    after the tell, idle again for the grace (5 min): the step runs
//               `rotate <topic> --park`, whose own guards decide (uncommitted or untracked work,
//               a failed push, a session at work again: nothing is removed). Only inside the park
//               window (30 min from the tell). A question answered since the tell parks nothing, a
//               builder's hour aside.
//       refused once per failed park (the step writes the failure's line into the entry): a
//               report and a message to the session; the park is tried again after the window
//               while the park window lasts.
//       end     a park that was cut off once the worktree was gone: its session, still live, is
//               ended and that is reported.
//       nudge   idle for the window with nothing it waits on (no open question, no declared wait
//               of its topic): the step messages it to carry on or to declare what blocks it.
//               Still idle a window after it, with nothing it waits on: the tell and the park above.
//               A bare declared wait is the stuck alarm's (RISA-5239), never nudged here.
//     Work resumed (an event, a call or something busy more than the grace after the message it
//     answers) clears the nudge and the tell: the session is watched afresh, a builder's hour whole.
//     A parked topic comes back by scheduling's lane-park.ts: on its question's answer or its
//     wait's end, or on work it didn't have; never at once.
//     State: one entry per topic, { pid, nudgedAt?, toldAt?, why?, hour?, triedAt?,
//     failed?, refusedAt? }; another pid (a fresh session) or a session gone drops it.
// Env: RISA_LANE_IDLE_MIN (15), RISA_BUILDER_IDLE_MIN (60).

/** Idle this many minutes: a lane with nothing it waits on is nudged, one waiting on a question is parked. */
export const LANE_IDLE_MIN = 15;
/** A builder idle this many minutes hands off and closes, whatever it waits on. */
export const BUILDER_IDLE_MIN = 60;
/** After the tell, idle again this many minutes: the park. */
export const GRACE_MIN = 5;
/** The park is tried only this many minutes from the tell. */
export const PARK_WINDOW_MIN = 30;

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
  /** ms since its last event with no call running; null: a call runs, or no heartbeat */
  idleMs: number | null;
  /** its row is held */
  held?: boolean;
  /** a standing topic with nothing runnable: land-idle.ts's */
  standingIdle?: boolean;
  /** the open question that holds its topic */
  question?: string | null;
  /** a live declared wait of its topic; `named`: it names the blocked step and the work meanwhile */
  wait?: { id: string; named: boolean } | null;
  /** every live declared wait of its topic, by id: what its park remembers */
  waits?: string[];
  /** its worktree is no longer there */
  gone?: boolean;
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
  /** told because it stayed idle a window after its nudge: parked unless it declares a wait */
  afterNudge?: boolean;
};
export type LaneIdleState = Record<string, LaneIdleEntry>;
export type LaneIdleAction = {
  type: "nudge" | "tell" | "park" | "refused" | "end";
  topic: string;
  session: string;
  minutes: number;
  why: string;
  /** what starts the topic again, for the tell */
  back?: string;
  line?: string;
  /** a park's: the session's last event, epoch ms (anything later stops it), and what the topic waits on */
  since?: number;
  question?: string;
  waits?: string[];
};

const MIN = 60_000;
/** What starts a topic again that was parked with nothing it waited on. */
const NEW_WORK = "when it has work it doesn't have now";

/** What LANE's topic waits on, for its park's memory. */
const onWhat = (lane: IdleLane) => ({
  ...(lane.question ? { question: lane.question } : {}),
  ...(lane.waits?.length ? { waits: lane.waits } : {}),
});

/** Why LANE is parked now, and what brings it back; null: it isn't. */
function parkWhy(
  lane: IdleLane,
  idleMs: number,
  windowMs: number,
  builderMs: number,
  sinceNudgeMs: number | null,
) {
  if (lane.question && idleMs >= windowMs)
    return {
      why: `it waits on ${lane.question}`,
      back: `once ${lane.question} is answered`,
      hour: false,
    };
  if (lane.builder && idleMs >= builderMs)
    return lane.wait
      ? {
          why: `a builder idle on its declared wait ${lane.wait.id}`,
          back: `once wait ${lane.wait.id} ends`,
          hour: true,
        }
      : { why: "a builder idle with nothing it waits on", back: NEW_WORK, hour: true };
  // Nudged, and a window on still idle with nothing it waits on: it gives up its place too.
  if (!lane.question && !lane.wait && sinceNudgeMs !== null && sinceNudgeMs >= windowMs && idleMs >= windowMs)
    return {
      why: "still idle after its nudge, with nothing it waits on",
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
  // A failed park not reported yet is, first.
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
    // A tell whose park window is over: the session went back to work, or its park kept failing.
    if (entry?.toldAt && now - entry.toldAt > PARK_WINDOW_MIN * MIN) {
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
    // Our own park, cut off past the worktree: the session has nowhere left to work.
    if (entry?.triedAt && lane.gone) {
      actions.push({ type: "end", ...base, minutes: 0, why: entry.why ?? "it sat idle", ...onWhat(lane) });
      next[lane.topic] = entry;
      continue;
    }
    if (entry) entry = next[lane.topic] = watchedAfresh(entry, lane, now);
    // A park of ours that failed: said once, whatever the session does now.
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
      if (!lane.question && !entry.hour && !(entry.afterNudge && !lane.wait)) continue;
      if (lane.idleMs < graceMs || now - entry.toldAt < graceMs) continue;
      if (entry.triedAt && now - entry.triedAt < windowMs) continue;
      const since = now - lane.idleMs;
      actions.push({
        type: "park",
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
    const park = parkWhy(lane, lane.idleMs, windowMs, builderMs, sinceNudge);
    if (park) {
      actions.push({ type: "tell", ...base, minutes, why: park.why, back: park.back });
      next[lane.topic] = {
        ...(entry ?? { pid: lane.pid }),
        toldAt: now,
        why: park.why,
        ...(park.hour ? { hour: true } : {}),
        ...("nudged" in park ? { afterNudge: true } : {}),
      };
      continue;
    }
    if (lane.idleMs >= windowMs && !lane.question && !lane.wait && !entry?.nudgedAt) {
      actions.push({ type: "nudge", ...base, minutes, why: "nothing it waits on" });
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
