// The stuck check as a step of the tick (cut from steps.ts, RISA-5075): it reads the watched sessions, their
// heartbeats, commands, jobs and watches, dispatch-stuck.ts decides, and the act goes through the step's
// door. Not while limited: a rotation, or its question's helper, opens a claude.
import { getAsk } from "../attention/door.ts";
import { lastWatch, watchDirOf } from "../build/door.ts";
import { branchKinds } from "../config/config.ts";
import { readRecords as readJobRecords } from "../jobs/door.ts";
import { standingIdleWhy } from "./land-idle.ts";
import { adapterFor } from "../providers/door.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/door.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { reopenedAtOf, stuckClock, stuckDecision, stuckSettings, stuckWatched } from "./dispatch-stuck.ts";
import type { StuckAction, StuckEntry, StuckSession } from "./dispatch-stuck.ts";
import { backgroundSessions, busyUnder, liveJobs } from "./live-work.ts";
import { STUCK_SESSION } from "./names.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { sayAsked, stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { claimedItemsOf, topicItemsNow } from "./topic-items.ts";

type StuckFacts = Parameters<typeof stuckDecision>[0] & {
  entries: Record<string, StuckEntry>;
  clockFrom: number | null;
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A file of the watch's that is there and can't be read: said, and it reads as none. */
const sayUnreadable = (file: string, e: unknown) =>
  console.error(`steps: ${file} unreadable: ${messageOf(e)}`);

/** Every session as the decision reads it, its newest notification left out. */
const sessionsOf = (g: StepFacts["g"]): StuckSession[] =>
  g.records.map((r) => {
    const started = Date.parse(String(r.record.started ?? ""));
    return {
      name: r.name,
      pid: r.record.pid ?? 0,
      kind: r.record.kind,
      topic: r.record.topic,
      managed: r.record.managed === true,
      auto: r.record.auto === true,
      live: r.live,
      rotating: r.record.rotating === true,
      notifiedAt: null,
      // Reopened on its conversation, and when (RISA-1303).
      reopenedAt: reopenedAtOf(r.record),
      // No stamp before its own start is its own (RISA-4122).
      startedAt: Number.isNaN(started) ? null : started,
    };
  });

/** What each watched orchestrator's watch left: its actions, its marks, and the slices with a worktree. */
function watchesOf(watched: StuckSession[], { p, g, env }: StepFacts) {
  const kinds = branchKinds();
  const watch: Record<string, { state: any; marks: { slice: string; at: string }[]; live: string[] }> = {};
  for (const s of watched) {
    if (s.kind === "plan") continue;
    const last = lastWatch(watchDirOf(p.loops, env), s.topic as string, sayUnreadable);
    watch[s.topic as string] = {
      state: { actions: last.actions },
      marks: last.marks,
      // The topic's slices with a worktree: a landed one's action raises no stall (RISA-1581).
      live: g.facts.worktrees.flatMap((w) => {
        const sl = kinds.sliceOf(w.branch);
        return sl && sl.topic === s.topic ? [sl.n] : [];
      }),
    };
  }
  return watch;
}

/**
 * The heartbeats of the live ones of ALL, the sessions in FOLDER: a watched one's, and its slices', which are
 * sessions of their own. An ended session's are never opened: they are thousands (RISA-5559).
 */
export function liveBeats(folder: string, all: Pick<StuckSession, "name" | "live">[]) {
  const live = new Set(all.filter((s) => s.live).map((s) => s.name));
  return readHeartbeats(heartbeatDirOf(folder), undefined, { sessions: (name) => live.has(name) });
}

/** The work under WATCHED: a busy command, a background one, and the jobs. What can't be read is said. */
export function workOf(
  watched: Pick<StuckSession, "name" | "pid" | "topic">[],
  { sessions, heartbeats }: { sessions: Pick<StuckSession, "name" | "pid" | "live">[]; heartbeats: any[] },
  { p, g, env, handed }: StepFacts,
  say: Say,
) {
  const none = {
    running: new Set<string>(),
    background: new Set<string>(),
    jobs: [] as ReturnType<typeof liveJobs>,
    /** whether the jobs could be read */
    read: true,
  };
  // The process table only when a session is watched; unreadable holds every one (busy,
  // and a background command running).
  if (!watched.length) return none;
  let table: ReturnType<typeof g.processes> | null = null;
  try {
    table = g.processes();
  } catch (e) {
    // held below
    say(`steps: the process list couldn't be read: ${messageOf(e)}`);
  }
  const running = new Set(
    watched.filter((s) => !table || busyUnder(s.pid, table, handed.commandLineArgs)).map((s) => s.name),
  );
  // Its background commands, and its live slices' (RISA-1641, RISA-2261, RISA-2643).
  const background = backgroundSessions(watched, sessions, heartbeats, table);
  // The jobs (jobs/door.ts), each one's state read: a running one of a watched session's topic
  // counts as running (RISA-1469); one whose runner is gone reads lost. Unreadable: none.
  try {
    return { running, background, jobs: liveJobs(readJobRecords({ env, main: p.main })), read: true };
  } catch (e) {
    // a missing jobs folder reads empty without throwing
    say(`steps: reading the jobs failed: ${messageOf(e)}`);
    return { ...none, running, background, read: false };
  }
}

/** What the decision is made from. */
function readStuck(facts: StepFacts, gates: RotationGates, say: Say): StuckFacts {
  const { p, g, env, every } = facts;
  const now = g.facts.now;
  const { limitMs, gapMs, notifiedMs } = stuckSettings(env, every);
  const prev = readState(p.state).stuck ?? {};
  const sessions = sessionsOf(g);
  const watched = sessions.filter(stuckWatched);
  const heartbeats = watched.length ? liveBeats(p.sessions, sessions) : [];
  // A watched session's newest notification with no reply after it (RISA-1033).
  // A planner's notifications aren't watched (RISA-2225): its transcript isn't read.
  for (const s of watched) {
    if (s.kind === "plan") continue;
    const own = heartbeats.find((h) => h.session === s.name && h.pid === s.pid && !h.agent);
    const program = adapterFor(g.records.find((r) => r.name === s.name)?.record);
    s.notifiedAt =
      typeof own?.transcript === "string" && own.transcript ? program.wrote.notifiedAt(own.transcript) : null;
  }
  const work = workOf(watched, { sessions, heartbeats }, facts, say);
  const watch = watchesOf(watched, facts);
  // A topic its row holds, with no slice worktree: idle by the user's word (RISA-3144).
  const holds = (t: string) =>
    (g.facts.rows ?? []).some((r: any) => r?.topic === t && (r.flags ?? []).includes("hold"));
  const held = new Set(Object.keys(watch).filter((t) => !watch[t].live.length && holds(t)));
  const entries = prev.sessions ?? {};
  const claimed = claimedItemsOf(topicItemsNow(p.main, facts.handed.sendNotices));
  // The open asks, and each entry's own (an answered or dismissed one isn't listed).
  const asks = [...g.facts.asks];
  for (const e of Object.values(entries))
    if (e.askId && !asks.some((a) => a.id === e.askId)) {
      const a = getAsk(p.asks, e.askId);
      if (a) asks.push(a);
    }
  return {
    sessions,
    heartbeats,
    ...work,
    asks,
    watch,
    entries,
    reported: prev.reported ?? [],
    paused: g.facts.paused,
    clockFrom: stuckClock(prev, now, gapMs),
    limitMs,
    notifiedMs,
    now,
    gates,
    // An idle standing topic's question offers a close, not a mid-wave rotation (RISA-1124).
    idleWhy: (topic) => standingIdleWhy(g.facts, topic, { main: p.main, claimed }),
    held,
  };
}

/** Says what each of ACTIONS would do. */
function sayWould(actions: StuckAction[], say: Say) {
  for (const a of actions)
    if (a.type === "gated") say(`stuck: ${a.session} isn't rotated here: ${a.why}`);
    else if (a.type !== "answered") say(`stuck: would ${a.type} ${a.type === "report" ? a.key : a.session}`);
}

type Stuck = NonNullable<DispatchState["stuck"]> & { sessions: Record<string, StuckEntry> };
/** Changes the stuck check's part of the state. */
type Note = (change: (stuck: Stuck) => void) => void;

/** Files A's question, then notes it and pushes it. It waits, like the reopen question: a rotation burns usage. */
function askOne(a: Extract<StuckAction, { type: "ask" }>, door: StepDoor, say: Say, note: Note) {
  const asked = door.ask({ topic: a.topic, text: a.text, session: STUCK_SESSION, options: a.options });
  if ("failed" in asked) return say(`stuck: filing the question for ${a.session} failed: ${asked.failed}`);
  note((st) => {
    st.sessions[a.session] = {
      pid: a.pid,
      since: a.since,
      askId: asked.id,
      ...(a.idle ? { idle: true } : {}),
    };
  });
  say(`stuck: ${a.session} asked (${asked.id})`);
  sayAsked(asked, door, say);
}

type Facts = Pick<StuckFacts, "entries" | "now" | "paused" | "clockFrom">;

/** Rotates A's session, or closes its idle topic; a refusal is said, and reported once. */
function rotateOne(
  a: Extract<StuckAction, { type: "rotate" | "close" }>,
  { entries, now }: Facts,
  door: StepDoor,
  say: Say,
  note: Note,
) {
  // A close: plain rotate, whose standing close removes the idle topic (commands/rm.sh) and ends it.
  const refused = door.rotate({ topic: a.topic, midWave: a.type === "rotate", reason: "stuck" });
  const reported = entries[a.session]?.reported === true;
  note((st) => {
    const e = st.sessions[a.session];
    if (e) Object.assign(e, { triedAt: now, gated: undefined }, refused === null ? {} : { reported: true });
  });
  if (refused === null) return say(`stuck: ${a.session} ${a.type === "close" ? "closing" : "rotating"}`);
  say(`stuck: rotating ${a.session} was refused: ${refused}`);
  if (!reported)
    door.report({
      topic: a.topic,
      text: `${a.session} looks stuck, and its rotation was refused: ${refused}`,
      session: STUCK_SESSION,
    });
}

/** Files one report of the sessions that went quiet together, and notes its key. */
function reportOne(a: Extract<StuckAction, { type: "report" }>, door: StepDoor, say: Say, note: Note) {
  const failed = door.report({ topic: "dispatch", text: a.text, session: STUCK_SESSION });
  if (failed !== null) return say(`stuck: filing the report failed: ${failed}`);
  note((st) => void (st.reported = [...(st.reported ?? []), a.key].slice(-20)));
  say(`stuck: reported ${a.sessions.join(", ")} quiet together`);
}

/** Writes the clocks, then applies ACTIONS in order through DOOR. Returns whether it did anything. */
export function actOnStuck(actions: StuckAction[], facts: Facts, door: StepDoor, say: Say): boolean {
  const { entries, now, paused, clockFrom } = facts;
  // The clocks: a paused tick writes nothing, so a long pause is a gap too.
  if (!paused)
    door.update((s) => {
      s.stuck = { ...s.stuck, lastTickAt: now, clockFrom };
    });
  const note: Note = (change) =>
    door.update((s) => {
      const stuck: Stuck = { ...s.stuck, sessions: { ...s.stuck?.sessions } };
      s.stuck = stuck;
      change(stuck);
    });
  let acted = false;
  for (const a of actions) {
    // The home is another machine's: no fresh session here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      if (entries[a.session]?.gated === a.why) continue;
      note((st) => {
        const e = st.sessions[a.session];
        if (e) e.gated = a.why;
      });
      say(`stuck: ${a.session} isn't rotated here: ${a.why}`);
    } else if (a.type === "clear") {
      if (a.askId) door.settle(a.askId, now);
      note((st) => void delete st.sessions[a.session]);
      say(`stuck: ${a.session} cleared`);
    } else if (a.type === "answered") {
      note((st) => {
        const e = st.sessions[a.session];
        if (e) e.answer = a.answer;
      });
      say(`stuck: ask ${a.askId} means ${a.answer === "leave" ? "leave it" : a.answer} for ${a.session}`);
    } else if (a.type === "report") reportOne(a, door, say, note);
    else if (a.type === "ask") askOne(a, door, say, note);
    else rotateOne(a, facts, door, say, note);
    acted = true;
  }
  return acted;
}

/** Returns whether it did anything. `gates`: what stops a rotation on this machine (rotationGate). */
export const stuckStep: Step<{ gates: RotationGates }> = {
  name: "stuck",
  runs: (mode) => !mode.limited && !mode.hubDown,
  fails: "said",
  step(facts, { gates }, say) {
    if (facts.env.RISA_STUCK_WATCH === "off") return false;
    const read = readStuck(facts, gates, say);
    const actions = stuckDecision(read);
    if (!facts.mode.dryRun) return actOnStuck(actions, read, stepDoor(facts), say);
    sayWould(actions, say);
    return false;
  },
};
