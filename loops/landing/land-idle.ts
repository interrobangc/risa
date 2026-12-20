// The land-idle backstop (RISA-1040): an orchestrator that landed and then sat
// idle without rotating holds its lane. The dispatcher reports it once, then
// runs the rotate the session skipped. Pure decision, thin gather (the
// dispatch/dispatch-stuck.ts and landing/finish.ts pattern); landIdleStep in dispatch.mjs acts.
//
//   - landIdleDecide(facts, state, now): per topic one action or none, and the
//     next state. A topic is watched when its row is standing, or flagged
//     `replan` and not done; its session is the managed live `prd-<topic>`
//     record; its landing is its last `land-end` with `landed: true` for
//     prd/<topic>, after the record's `started`; and no `rotate` event of the
//     topic (by topic, or by the session's name) came after that landing. A
//     refused or failed rotate (run-log.ts noRotation: its opener failed, or
//     --self saw no start) isn't one: the lane is still held. Then, with no slice
//     worktree of the topic, no open question for it (dispatch/dispatch-pick.ts
//     openQuestions, the pick's questionOf), idle by finish.ts's idleOf (no
//     call running in any heartbeat record, the last event at least the window
//     old) and nothing runnable (a standing row: sessions/rotate.ts standingClose's
//     reason; a `replan` row needs none):
//       nudge           once per landing: one report
//       rotate          once, after the nudge, idle for twice the window:
//                       the dispatcher runs sessions/rotate.sh <topic>, whose own close
//                       and guards decide
//       report-refused  once, when that rotate failed (the step writes the
//                       failure's line into the entry)
//       gated           in place of the rotate, while the project's home is
//                       another machine's (facts.gates, dispatch/dispatch-context.ts
//                       rotationGate): no rotate here; the reason goes into the
//                       entry, and the rotate comes once the home is back
//     A standing (not replan) topic whose session has landed nothing since it
//     started is watched from that start instead (RISA-1193: a lane opened for
//     one item, or reopened, sat idle with no landing to key on), the same steps
//     and window, when nothing waits on it (none triaged; standingWhy as above);
//     its actions say `since: "start"`, and their landedAt is the start.
//     Nothing for a hand-opened session, a busy or ended one, a non-standing
//     unflagged topic, or while paused or draining (the state is kept as it is).
//     State: one entry per topic, { landedAt, since?, nudgedAt?, rotatedAt?, failed?,
//     refusedAt?, gated? }, keyed by the landing's (or the start's) time: a new
//     landing or session starts a new entry; a later rotate, a session started
//     after the landing, or the session's end drops it.
//   - gatherLandIdle(opts): the facts, from the run log (metrics.ts parseRunLog;
//     $RISA_RUN_LOG, else the main checkout's .loops/.run-log.jsonl), the session
//     records and their heartbeats, the rows, the worktrees and the asks the
//     tick already has. The standing-close reason is read only for a topic past
//     every other test (it asks the backlog for its claimed items).
// Env: RISA_LAND_IDLE_MIN (10): the window.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { rotationGate } from "../dispatch/dispatch-context.ts";
import type { RotationGates } from "../dispatch/dispatch-context.ts";
import { openQuestions } from "../dispatch/dispatch-pick.ts";
import type { PickFacts } from "../dispatch/dispatch-pick.ts";
import { idleOf } from "./finish.ts";
import type { Heartbeat } from "./finish.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { parseRunLog } from "../cost/metrics.ts";
import { noRotation } from "./run-log.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { claimedItems, standingClose } from "../sessions/rotate.ts";
import { tailOf } from "./landed.ts";

/** The window: idle this many minutes after a landing, a nudge; twice it, the rotate. */
export const LAND_IDLE_MIN = 10;

/** The report's session in the asks queue. */
export const LAND_IDLE_SESSION = "land-idle";

export type LandIdleTopic = {
  topic: string;
  /** its row's flags */
  flags: string[];
  /** its prd-<topic> record, or null */
  session: {
    name: string;
    started?: string | null;
    managed: boolean;
    live: boolean;
    heartbeats: Heartbeat[];
  } | null;
  /** its last landed land-end's time */
  landedAt: string | null;
  /** its last rotate event's time (refused and failed ones left out) */
  rotatedAt: string | null;
  /** its slice worktrees */
  slices?: number;
  /** an open question for it */
  question?: boolean;
  /** standingClose's reason (null: something runnable) */
  standingWhy?: string | null;
  /** its row's waiting (triaged) items */
  waiting?: number;
};
export type LandIdleFacts = {
  topics: LandIdleTopic[];
  paused?: boolean;
  draining?: boolean;
  idleMin?: number;
  gates?: RotationGates;
};
export type LandIdleEntry = {
  landedAt: string;
  since?: "start";
  nudgedAt?: number;
  rotatedAt?: number;
  failed?: string;
  refusedAt?: number;
  gated?: string;
};
export type LandIdleState = Record<string, LandIdleEntry>;
export type LandIdleAction = {
  type: "nudge" | "rotate" | "report-refused" | "gated";
  topic: string;
  session: string;
  landedAt: string;
  since: "landing" | "start";
  minutes: number;
  why: string;
  line?: string;
};

const ms = (t: string | null | undefined) => Date.parse(t ?? "");

export function landIdleDecide(
  facts: LandIdleFacts,
  state: LandIdleState,
  now: number,
): { actions: LandIdleAction[]; state: LandIdleState } {
  if (facts.paused || facts.draining) return { actions: [], state };
  const windowMs = (facts.idleMin ?? LAND_IDLE_MIN) * 60_000;
  const actions: LandIdleAction[] = [];
  const next: LandIdleState = {};
  for (const t of facts.topics) {
    const s = t.session;
    const name = s?.name ?? `prd-${t.topic}`;
    const prev = state[t.topic];
    // Our own rotate failed: said once, whatever the session does now.
    if (prev?.failed && !prev.refusedAt && (prev.landedAt === t.landedAt || prev.since === "start")) {
      actions.push({
        type: "report-refused",
        topic: t.topic,
        session: name,
        landedAt: prev.landedAt,
        since: prev.since ?? "landing",
        minutes: 0,
        why: "the rotate failed",
        line: prev.failed,
      });
      next[t.topic] = { ...prev, refusedAt: now };
      continue;
    }
    const anchor = anchorOf(t);
    if (!anchor || !s) continue;
    const since = anchor.since;
    let entry: LandIdleEntry | null =
      prev && prev.landedAt === anchor.at && (prev.since ?? "landing") === since ? { ...prev } : null;
    const base = { topic: t.topic, session: name, landedAt: anchor.at, since };
    const replan = since === "landing" && t.flags.includes("replan") && !t.flags.includes("done");
    // Past here the landing still stands: the entry is kept, acted on or not.
    if (entry) next[t.topic] = entry;
    if (entry?.rotatedAt) continue;
    if ((t.slices ?? 0) > 0 || t.question) continue;
    if (!s.heartbeats.length) continue;
    const r = idleOf(s.heartbeats, now, windowMs);
    if (!r.idle) continue;
    if (!replan && !t.standingWhy) continue;
    // Watched from its start: only with nothing waiting at all.
    if (since === "start" && (t.waiting ?? 0) > 0) continue;
    const why = replan
      ? "it is flagged replan"
      : `nothing runnable${since === "start" ? ", no landing since it started" : ""}: ${t.standingWhy}`;
    if (!entry?.nudgedAt) {
      actions.push({ type: "nudge", ...base, minutes: r.minutes, why });
      next[t.topic] = { landedAt: anchor.at, ...(since === "start" ? { since } : {}), nudgedAt: now };
    } else if (r.ago >= 2 * windowMs) {
      // The home is another machine's: no fresh orchestrator here (RISA-1084).
      const gated = rotationGate("prd", facts.gates, t.topic);
      if (gated) {
        actions.push({ type: "gated", ...base, minutes: r.minutes, why: gated });
        next[t.topic] = { ...entry, gated };
        continue;
      }
      actions.push({ type: "rotate", ...base, minutes: r.minutes, why });
      const { gated: _held, ...rest } = entry;
      next[t.topic] = { ...rest, rotatedAt: now };
    }
  }
  return { actions, state: next };
}

/**
 * What a topic's idle is timed from, or null when it isn't watched: its landing, when a
 * managed live session started at or before it and no rotate came after it; else, for a
 * standing topic not flagged replan, the session's start when it has landed nothing since.
 */
function anchorOf(t: LandIdleTopic): { at: string; since: "landing" | "start" } | null {
  const s = t.session;
  const replan = t.flags.includes("replan") && !t.flags.includes("done");
  const standing = t.flags.includes("standing");
  if (!replan && !standing) return null;
  if (!s || !s.managed || !s.live || !s.started) return null;
  const started = ms(s.started);
  if (Number.isNaN(started)) return null;
  const landed = ms(t.landedAt);
  if (t.landedAt && !Number.isNaN(landed) && started <= landed) {
    if (t.rotatedAt && ms(t.rotatedAt) > landed) return null;
    return { at: t.landedAt, since: "landing" };
  }
  return standing && !replan ? { at: s.started, since: "start" } : null;
}

/** The window from RISA_LAND_IDLE_MIN, else LAND_IDLE_MIN. */
export function landIdleMin(env = process.env) {
  const n = Number(env.RISA_LAND_IDLE_MIN);
  return env.RISA_LAND_IDLE_MIN && Number.isFinite(n) && n > 0 ? n : LAND_IDLE_MIN;
}

/** The facts landIdleDecide reads. Never throws on a missing run log or heartbeat folder. */
export function gatherLandIdle(opts: {
  main: string;
  env?: NodeJS.ProcessEnv;
  sessionsDir: string;
  records: { name: string; record: SessionRecord; live: boolean }[];
  pickFacts: PickFacts & { rows: any[]; asks?: any[]; worktrees?: { branch: string }[] };
  paused?: boolean;
  draining?: boolean;
  runLog?: string;
  claimed?: (topic: string) => string[];
  unlanded?: (topic: string) => boolean;
}): LandIdleFacts {
  const { main, env = process.env, sessionsDir, records, pickFacts } = opts;
  const kinds = branchKinds();
  const rows = (pickFacts.rows ?? []).filter(
    (r) => r.flags?.includes("standing") || (r.flags?.includes("replan") && !r.flags?.includes("done")),
  );
  const base = { paused: !!opts.paused, draining: !!opts.draining, idleMin: landIdleMin(env) };
  if (!rows.length) return { ...base, topics: [] };
  let text = "";
  try {
    text = readFileSync(opts.runLog ?? (env.RISA_RUN_LOG || join(main, ".loops", ".run-log.jsonl")), "utf8");
  } catch {
    // fallback: no log yet
  }
  const { events } = parseRunLog(text) as { events: Record<string, any>[]; skipped: number };
  const asks = openQuestions(pickFacts.asks ?? []);
  const heartbeatDir = heartbeatDirOf(sessionsDir);
  const claimed = opts.claimed ?? ((t: string) => claimedItems(main, t));
  const topics: LandIdleTopic[] = [];
  for (const row of rows) {
    const topic = row.topic;
    const branch = kinds.branch("prd", topic);
    const name = `prd-${topic}`;
    const landing = events.findLast((e) => e.kind === "land-end" && e.landed === true && e.branch === branch);
    const rotate = events.findLast(
      (e) => e.kind === "rotate" && !noRotation.has(e.outcome) && (e.topic === topic || e.name === name),
    );
    const rec = records.find((r) => r.name === name);
    const session = rec
      ? {
          name,
          started: rec.record.started ?? null,
          managed: rec.record.managed === true,
          live: rec.live,
          heartbeats: rec.live
            ? readHeartbeats(heartbeatDir, (s, pid) => s === name && pid === rec.record.pid)
            : [],
        }
      : null;
    const slices = (pickFacts.worktrees ?? []).filter((w) => kinds.sliceOf(w.branch)?.topic === topic).length;
    const t: LandIdleTopic = {
      topic,
      flags: row.flags ?? [],
      session,
      landedAt: landing?.time ?? null,
      rotatedAt: rotate?.time ?? null,
      slices,
      question: asks.some((a) => a.topic === topic),
      standingWhy: null,
      waiting: row.waiting ?? 0,
    };
    // The standing-close reason only once nothing else rules the topic out (it reads the backlog).
    if (!t.flags.includes("replan") && anchorOf(t) && !slices && !t.question)
      t.standingWhy = standingIdleWhy(pickFacts, topic, { claimed, main, unlanded: opts.unlanded });
    topics.push(t);
  }
  return { ...base, topics };
}

/** Whether TOPIC's prd branch in MAIN holds code the trunk lacks (landed.ts tailOf: `code`, or nothing landed yet). */
const holdsCode = (main: string, topic: string) => {
  const kinds = branchKinds();
  const { kind } = tailOf(main, kinds.branch("prd", topic), kinds.trunk, topic);
  return kind === "code" || kind === "unlanded";
};

/**
 * Why a standing topic sits idle, holding its lane, or null: no slice worktree of it,
 * none of its items claimed, for a `builder` row no code its branch has yet to land
 * (its fixes are marked done before their landing, RISA-4689), and standingClose's reason
 * (nothing runnable). The test the land-idle backstop runs, shared with the stuck watch's
 * ask (RISA-1124). Reads the backlog through CLAIMED and the branch, in MAIN, through
 * UNLANDED; never throws (unreadable: something may be runnable).
 */
export function standingIdleWhy(
  pickFacts: PickFacts & { rows?: any[]; worktrees?: { branch: string }[] },
  topic: string,
  {
    claimed,
    main = ".",
    unlanded = (t) => holdsCode(main, t),
  }: { claimed?: (topic: string) => string[]; main?: string; unlanded?: (topic: string) => boolean } = {},
): string | null {
  try {
    const flags: string[] = (pickFacts.rows ?? []).find((r) => r.topic === topic)?.flags ?? [];
    if (!flags.includes("standing")) return null;
    const kinds = branchKinds();
    if ((pickFacts.worktrees ?? []).some((w) => kinds.sliceOf(w.branch)?.topic === topic)) return null;
    const ids = claimed ? claimed(topic) : claimedItems(main, topic);
    if (!ids.length && flags.includes("builder") && unlanded(topic)) return null;
    return ids.length ? null : standingClose(pickFacts, topic, { claimed: ids });
  } catch {
    // fallback: unreadable, so something may be runnable; the tick's gather reports a backlog that won't list
    return null;
  }
}
