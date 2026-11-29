// The land-idle backstop (RISA-1040): an orchestrator that landed and then sat
// idle without rotating holds its lane. The dispatcher reports it once, then
// runs the rotate the session skipped. Pure decision, thin gather (the
// dispatch-stuck.mjs and finish.mjs pattern); landIdleStep in dispatch.mjs acts.
//
//   - landIdleDecide(facts, state, now): per topic one action or none, and the
//     next state. A topic is watched when its row is standing, or flagged
//     `replan` and not done; its session is the managed live `prd-<topic>`
//     record; its landing is its last `land-end` with `landed: true` for
//     prd/<topic>, after the record's `started`; and no `rotate` event of the
//     topic (by topic, or by the session's name) came after that landing. A
//     refused or failed rotate (run-log.mjs noRotation: its opener failed, or
//     --self saw no start) isn't one: the lane is still held. Then, with no slice
//     worktree of the topic, no open question for it (dispatch-pick.mjs
//     openQuestions, the pick's questionOf), idle by finish.mjs's idleOf (no
//     call running in any heartbeat record, the last event at least the window
//     old) and nothing runnable (a standing row: rotate.mjs standingClose's
//     reason; a `replan` row needs none):
//       nudge           once per landing: one report
//       rotate          once, after the nudge, idle for twice the window:
//                       the dispatcher runs rotate.sh <topic>, whose own close
//                       and guards decide
//       report-refused  once, when that rotate failed (the step writes the
//                       failure's line into the entry)
//       gated           in place of the rotate, while the project's home is
//                       another machine's (facts.gates, dispatch-context.mjs
//                       rotationGate): no rotate here; the reason goes into the
//                       entry, and the rotate comes once the home is back
//     Nothing for a hand-opened session, a busy or ended one, a non-standing
//     unflagged topic, or while paused or draining (the state is kept as it is).
//     State: one entry per topic, { landedAt, nudgedAt?, rotatedAt?, failed?,
//     refusedAt?, gated? }, keyed by the landing's time: a new landing starts a new
//     entry; a later rotate, a session started after the landing, or the
//     session's end drops it.
//   - gatherLandIdle(opts): the facts, from the run log (metrics.mjs parseRunLog;
//     $RISA_RUN_LOG, else the main checkout's .loops/.run-log.jsonl), the session
//     records and their heartbeats, the rows, the worktrees and the asks the
//     tick already has. The standing-close reason is read only for a topic past
//     every other test (it asks the backlog for its claimed items).
// Env: RISA_LAND_IDLE_MIN (10): the window.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { branchKinds } from "./config.mjs";
import { rotationGate } from "./dispatch-context.mjs";
import { openQuestions } from "./dispatch-pick.mjs";
import { idleOf } from "./finish.mjs";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.mjs";
import { parseRunLog } from "./metrics.mjs";
import { noRotation } from "./run-log.mjs";
import { claimedItems, standingClose } from "./rotate.mjs";

/** The window: idle this many minutes after a landing, a nudge; twice it, the rotate. */
export const LAND_IDLE_MIN = 10;

/** The report's session in the asks queue. */
export const LAND_IDLE_SESSION = "land-idle";

/**
 * @typedef {import("./finish.mjs").Heartbeat} Heartbeat
 * @typedef {object} LandIdleTopic
 * @property {string} topic
 * @property {string[]} flags                 its row's flags
 * @property {{ name: string, started?: string | null, managed: boolean, live: boolean,
 *   heartbeats: Heartbeat[] } | null} session   its prd-<topic> record, or null
 * @property {string | null} landedAt         its last landed land-end's time
 * @property {string | null} rotatedAt        its last rotate event's time (refused and failed ones left out)
 * @property {number} [slices]                its slice worktrees
 * @property {boolean} [question]             an open question for it
 * @property {string | null} [standingWhy]    standingClose's reason (null: something runnable)
 * @typedef {{ topics: LandIdleTopic[], paused?: boolean, draining?: boolean, idleMin?: number,
 *   gates?: import("./dispatch-context.mjs").RotationGates }} LandIdleFacts
 * @typedef {{ landedAt: string, nudgedAt?: number, rotatedAt?: number, failed?: string,
 *   refusedAt?: number, gated?: string }} LandIdleEntry
 * @typedef {Record<string, LandIdleEntry>} LandIdleState
 * @typedef {{ type: "nudge" | "rotate" | "report-refused" | "gated", topic: string, session: string,
 *   landedAt: string, minutes: number, why: string, line?: string }} LandIdleAction
 */

const ms = (/** @type {string | null | undefined} */ t) => Date.parse(t ?? "");

/**
 * @param {LandIdleFacts} facts
 * @param {LandIdleState} state
 * @param {number} now
 * @returns {{ actions: LandIdleAction[], state: LandIdleState }}
 */
export function landIdleDecide(facts, state, now) {
  if (facts.paused || facts.draining) return { actions: [], state };
  const windowMs = (facts.idleMin ?? LAND_IDLE_MIN) * 60_000;
  /** @type {LandIdleAction[]} */ const actions = [];
  /** @type {LandIdleState} */ const next = {};
  for (const t of facts.topics) {
    const landed = ms(t.landedAt);
    if (!t.landedAt || Number.isNaN(landed)) continue;
    const prev = state[t.topic];
    /** @type {LandIdleEntry | null} */
    let entry = prev && prev.landedAt === t.landedAt ? { ...prev } : null;
    const s = t.session;
    const name = s?.name ?? `prd-${t.topic}`;
    const base = { topic: t.topic, session: name, landedAt: t.landedAt };
    // Our own rotate failed: said once, whatever the session does now.
    if (entry?.failed && !entry.refusedAt) {
      actions.push({
        type: "report-refused",
        ...base,
        minutes: 0,
        why: "the rotate failed",
        line: entry.failed,
      });
      next[t.topic] = { ...entry, refusedAt: now };
      continue;
    }
    const replan = t.flags.includes("replan") && !t.flags.includes("done");
    if (!replan && !t.flags.includes("standing")) continue;
    if (!s || !s.managed || !s.live) continue;
    const started = ms(s.started);
    if (Number.isNaN(started) || started > landed) continue;
    if (t.rotatedAt && ms(t.rotatedAt) > landed) continue;
    // Past here the landing still stands: the entry is kept, acted on or not.
    if (entry) next[t.topic] = entry;
    if (entry?.rotatedAt) continue;
    if ((t.slices ?? 0) > 0 || t.question) continue;
    if (!s.heartbeats.length) continue;
    const r = idleOf(s.heartbeats, now, windowMs);
    if (!r.idle) continue;
    if (!replan && !t.standingWhy) continue;
    const why = replan ? "it is flagged replan" : `nothing runnable: ${t.standingWhy}`;
    if (!entry?.nudgedAt) {
      actions.push({ type: "nudge", ...base, minutes: r.minutes, why });
      next[t.topic] = { landedAt: t.landedAt, nudgedAt: now };
    } else if (r.ago >= 2 * windowMs) {
      // The home is another machine's: no fresh orchestrator here (RISA-1084).
      const gated = rotationGate("prd", facts.gates);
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

/** The window from RISA_LAND_IDLE_MIN, else LAND_IDLE_MIN. */
export function landIdleMin(env = process.env) {
  const n = Number(env.RISA_LAND_IDLE_MIN);
  return env.RISA_LAND_IDLE_MIN && Number.isFinite(n) && n > 0 ? n : LAND_IDLE_MIN;
}

/**
 * The facts landIdleDecide reads. Never throws on a missing run log or heartbeat folder.
 * @param {{ main: string, env?: NodeJS.ProcessEnv, sessionsDir: string,
 *   records: { name: string, record: import("./sessions.mjs").SessionRecord, live: boolean }[],
 *   pickFacts: import("./dispatch-pick.mjs").PickFacts & { rows: any[], asks?: any[], worktrees?: { branch: string }[] },
 *   paused?: boolean, draining?: boolean, runLog?: string,
 *   claimed?: (topic: string) => string[] }} opts
 * @returns {LandIdleFacts}
 */
export function gatherLandIdle(opts) {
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
    /* no log yet */
  }
  const { events } = parseRunLog(text);
  const asks = openQuestions(pickFacts.asks ?? []);
  const heartbeatDir = heartbeatDirOf(sessionsDir);
  const claimed = opts.claimed ?? ((/** @type {string} */ t) => claimedItems(main, t));
  /** @type {LandIdleTopic[]} */
  const topics = [];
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
    /** @type {LandIdleTopic} */
    const t = {
      topic,
      flags: row.flags ?? [],
      session,
      landedAt: landing?.time ?? null,
      rotatedAt: rotate?.time ?? null,
      slices,
      question: asks.some((a) => a.topic === topic),
      standingWhy: null,
    };
    // The standing-close reason only once nothing else rules the topic out (it reads the backlog).
    const replan = t.flags.includes("replan");
    if (
      !replan &&
      t.landedAt &&
      session?.managed &&
      session.live &&
      ms(session.started) <= ms(t.landedAt) &&
      !(t.rotatedAt && ms(t.rotatedAt) > ms(t.landedAt)) &&
      !slices &&
      !t.question
    )
      t.standingWhy = standingIdleWhy(pickFacts, topic, { claimed });
    topics.push(t);
  }
  return { ...base, topics };
}

/**
 * Why a standing topic sits idle, holding its lane, or null: no slice worktree of it,
 * none of its items claimed, and standingClose's reason (nothing runnable). The test
 * the land-idle backstop runs, shared with the stuck watch's ask (RISA-1124). Reads the
 * backlog through CLAIMED; never throws (unreadable: something may be runnable).
 * @param {import("./dispatch-pick.mjs").PickFacts & { rows?: any[], worktrees?: { branch: string }[] }} pickFacts
 * @param {string} topic
 * @param {{ claimed?: (topic: string) => string[], main?: string }} opts
 * @returns {string | null}
 */
export function standingIdleWhy(pickFacts, topic, { claimed, main = "." } = {}) {
  try {
    if (!(pickFacts.rows ?? []).find((r) => r.topic === topic)?.flags?.includes("standing")) return null;
    const kinds = branchKinds();
    if ((pickFacts.worktrees ?? []).some((w) => kinds.sliceOf(w.branch)?.topic === topic)) return null;
    const ids = claimed ? claimed(topic) : claimedItems(main, topic);
    return ids.length ? null : standingClose(pickFacts, topic, { claimed: ids });
  } catch {
    return null;
  }
}
