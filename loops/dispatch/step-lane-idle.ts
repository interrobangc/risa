// The idle lane as a step of the tick (RISA-5240, RISA-5242): lane-idle.ts decides; this reads each
// live, managed, run-through prd session's idle time, what it has running and what it waits on, and
// acts through the step's door: a message to the session, its end, a report. An end removes nothing: the
// worktree and the branch stay, and the mark on the session's record frees the lane (sessions' idle-end.ts).
// What can't be read (a heartbeat, the jobs, the journal, the plan's status, its mail) counts as work, and so
// does a turn that never ended (turnOpen). It files no question. Not while limited: a topic that comes back opens a claude. At the project's home alone: a lane
// claimed away from it holds its place there by its claim, which no end here gives back.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { JournalDown, journalOf } from "../landing/door.ts";
import { wordsSince } from "../messaging/door.ts";
import { copyStatus } from "../planning/door.ts";
import { openQuestions } from "../scheduling/door.ts";
import type { Drain } from "../scheduling/door.ts";
import {
  downIdle,
  heartbeatDirOf,
  idleBack,
  idleEndOf,
  isHeadless,
  liveState,
  readRecord,
} from "../sessions/door.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { rotationGate } from "./dispatch-context.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { CONTEXT_SESSION } from "./dispatch-context.ts";
import { comeBackGo } from "./dead-lane.ts";
import { idleOf } from "./finish.ts";
import { standingIdleRead } from "./land-idle.ts";
import {
  GRACE_MIN,
  LANE_IDLE_SESSION,
  END_WINDOW_MIN,
  laneIdleDecide,
  laneIdleSettings,
} from "./lane-idle.ts";
import type { IdleLane, LaneIdleAction, LaneIdleState } from "./lane-idle.ts";
import { sliceJob, topicJob, turnOpen } from "./live-work.ts";
import { onlyWaits } from "./only-waits.ts";
import { DISPATCH_SESSION, STUCK_SESSION } from "./names.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import { liveBeats, workOf } from "./step-stuck.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { claimedItemsOf, storeNow, topicItemsNow } from "./topic-items.ts";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The sessions' own asks: a stuck or context question is the coordinator's, never what a lane waits on. */
const OWN = new Set([DISPATCH_SESSION, STUCK_SESSION, LANE_IDLE_SESSION, CONTEXT_SESSION]);

/** Whether every heartbeat of SESSION under FOLDER can be read, one that can't said; none there counts as read. */
function beatsReadable(folder: string, session: string, say: Say): boolean {
  const dir = join(folder, session);
  let at = dir;
  try {
    for (const f of readdirSync(dir).filter((name: string) => name.endsWith(".json"))) {
      at = join(dir, f);
      if (typeof (JSON.parse(readFileSync(at, "utf8")) ?? "") !== "object") throw new Error("not an object");
    }
    return true;
  } catch (e) {
    // No idle time is read from it, so nothing ends its session.
    say(`lane-idle: ${session} is left alone, its heartbeat ${at} can't be read: ${messageOf(e)}`);
    return false;
  }
}

/** A helper agent that shows no stop is at work until it has been silent this long: one that died shows none either. */
const HELPER_SILENT_MS = 60 * 60_000;

/**
 * Whether a helper agent the session of BEATS launched still runs, by the helper's own heartbeat. Its entry on the
 * session's record alone says nothing: it stays there when the end arrives inside a turn, or it was stopped.
 */
const helperAtWork = (beats: any[], now: number) =>
  beats
    .filter((h) => !h.agent)
    .flatMap((h) => Object.values<any>(h.subagents ?? {}))
    .some((entry) => {
      const helper = beats.find((h) => h.agent && h.agent === entry.taskId);
      if (helper?.stoppedAt) return false;
      const last = Math.max(
        ...[entry.at, helper?.lastStart, helper?.lastEnd].map((at) => Date.parse(at ?? "") || 0),
      );
      return now - last < HELPER_SILENT_MS;
    });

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
      live &&
      topic &&
      r.kind === "prd" &&
      r.managed === true &&
      r.auto === true &&
      r.rotating !== true &&
      // Being ended idle: its mark is there, its process not gone yet.
      !idleEndOf(r),
  );
  if (!watched.length) return [];
  const heartbeats = liveBeats(p.sessions, sessions);
  const work = workOf(watched, { sessions, heartbeats }, facts, say);
  // One waiting for its time to start is work of the lane too.
  const jobs = work.jobs.flatMap((j) =>
    j.state === "running" || j.state === "waiting" ? [{ ...j, state: "running" }] : [],
  );
  const asks = openQuestions(g.facts.asks ?? []).filter((a: any) => !OWN.has(a.session ?? ""));
  const rows = g.facts.rows ?? [];
  const claimed = claimedItemsOf(topicItemsNow(p.main, facts.handed.sendNotices));
  return watched.map((s) => {
    const topic = s.topic as string;
    const flags: string[] = rows.find((r: any) => r?.topic === topic)?.flags ?? [];
    const beats = heartbeats.filter((h: any) => h.session === s.name && h.pid === s.pid);
    // A call that only waits (`wait any`, `ask --wait`) is no work; a helper agent's call is.
    const calls = beats
      .flatMap((h: any) => Object.values<any>(h.running ?? {}))
      .filter((c) => !onlyWaits(c?.command));
    // One that can't be read may hold a call: its idle time is unknown.
    const over = !calls.length && !beats.some((h: any) => !h.agent && turnOpen(h));
    const known = beats.length && over && beatsReadable(heartbeatDirOf(p.sessions), s.name, say);
    const idle = known ? idleOf(beats, now, 0).ago : null;
    const waits = (g.facts.laneWaits ?? []).filter((w) => w.topic === topic);
    // One whose own time passed has ended: nothing waits on it.
    const live = waits.filter((w) => !w.timed);
    const lane: IdleLane = {
      topic,
      session: s.name,
      pid: s.pid,
      builder: s.record.builder === true,
      busy: null,
      idleMs: idle,
      held: flags.includes("hold"),
      question: (asks.find((a: any) => a.topic === topic) as any)?.id ?? null,
      wait: live.find((w) => !w.over)?.line ?? null,
      ranOut: live.find((w) => w.over)?.line ?? null,
      waits: live.map((w) => w.id),
    };
    // Under the shortest window nothing acts: the rest (the journal, the backlog) isn't read.
    if (idle === null || idle < idleMs || lane.held) return lane;
    const slices = (g.facts.worktrees ?? []).some((w: any) => kinds.sliceOf(w.branch)?.topic === topic);
    const own = jobs.filter((j) => !j.watch);
    lane.busy =
      !work.read || !g.facts.laneWaits
        ? "jobs that can't be read"
        : work.running.has(s.name)
          ? "a command under it"
          : work.background.has(s.name)
            ? "a background command"
            : helperAtWork(beats, now)
              ? "a helper agent"
              : topicJob(s, own) || sliceJob(topic, own)
                ? "a job of its topic"
                : slices
                  ? "a slice worktree"
                  : lands(kinds.branch("prd", topic))
                    ? "a landing under way"
                    : null;
    if (!lane.busy && flags.includes("standing"))
      try {
        lane.standingIdle = standingIdleRead(g.facts, topic, { main: p.main, claimed }) !== null;
      } catch (e) {
        // Perhaps nothing is left, and then it is closed, not ended: left till it can be read.
        lane.busy = `work that can't be read (${messageOf(e)})`;
        say(`lane-idle: ${s.name} is left: ${lane.busy}`);
      }
    return lane;
  });
}

/**
 * What stops the end of A's session, looked at just before it: work begun since the decision (WORKS), or a plan
 * whose edits aren't saved (UNSAVED). Null: nothing does.
 */
export function lookAgain(
  a: Pick<LaneIdleAction, "topic" | "session" | "since">,
  facts: StepFacts,
  say: Say,
  {
    up = () => {
      sessionsMayHaveChanged();
      return liveState(readRecord(facts.p.sessions, a.session));
    },
    fetched = () => storeNow(facts.p.main),
    lanes = () => readLanes(facts, 0, say),
    plan = () => planEdits(a.topic, facts),
    words = () => wordsSince(facts.p.main, a.session, a.since ?? 0, facts.env),
  } = {},
): { works: string } | { unsaved: string } | null {
  facts.g.processes.stale();
  // Not recordLive: one that can't be judged is never ended as a live one.
  const session = up();
  if (session.state === "dead") return { works: "its session is gone" };
  if (session.state === "unknown") return { works: `whether it is live can't be told (${session.cause})` };
  // A standing topic with nothing left is closed, not ended: its claims are read from the store as it is now.
  const row = facts.g.facts.rows?.find((r: any) => r?.topic === a.topic);
  if (row?.flags?.includes("standing") && !fetched()) return { works: "the store couldn't be fetched again" };
  const lane = lanes().find((l) => l.topic === a.topic);
  if (!lane) return { works: "its session changed" };
  if (lane.idleMs === null) return { works: "a turn or a call under way" };
  if (facts.g.facts.now - lane.idleMs > (a.since ?? 0)) return { works: "at work again" };
  if (lane.busy) return { works: lane.busy };
  if (lane.standingIdle) return { works: "nothing is left for its standing topic, so it is closed instead" };
  // Sent since its last event: it hasn't had its turn on it yet, and sent before the end it would bring nothing back.
  try {
    const [word] = words();
    if (word) return { works: `it was sent ${word}` };
  } catch (e) {
    return { works: `its mailbox can't be read (${messageOf(e)})` };
  }
  try {
    const unsaved = plan();
    return unsaved ? { unsaved } : null;
  } catch (e) {
    return { works: `its plan's status can't be read (${messageOf(e)})` };
  }
}

/** The unsaved edits of TOPIC's plan copy, or null; throws when they can't be told. */
function planEdits(topic: string, { p, env }: StepFacts): string | null {
  const { config } = loadConfig({ path: configPath(env, p.main) });
  const { lines } = copyStatus(config, topic, join(p.loops, topic), { env });
  return lines[0]?.startsWith("unsaved:") ? lines[0] : null;
}

/** What the session is told before its end. */
const tellText = (a: LaneIdleAction) =>
  `The dispatcher: ${a.session} has sat idle ${a.minutes} min (${a.why}), so its lane is given up in ${GRACE_MIN} minutes. Now: bring the plan's _Status_ up to date and save it (\`${toolCmd.backlog} plans save ${a.topic}\`, or commit it), commit your work, and stop, without \`${toolCmd.prd} bye\`: a session that signs off isn't brought back. The dispatcher then ends this session; the worktree, the branch and everything in them stay as they are, and a fresh session goes on with ${a.topic} ${a.back ?? "when its wait ends"}. Work you can do meanwhile keeps the lane: just carry on.`;

/** What an idle session with nothing it waits on is told. */
const nudgeText = (a: LaneIdleAction) =>
  `The dispatcher: ${a.session} has run nothing for ${a.minutes} min and waits on nothing it declared. Carry on with the plan's next part. If a step is blocked, declare it (\`${toolCmd.prd} job watch\` with --blocked and --meanwhile) and do the work it leaves.`;

const WOULD = {
  nudge: "nudge",
  tell: "tell",
  end: "end",
  refused: "report the failed end of",
};

/** PREV and NEXT: the entries before and after the decision; an act that failed corrects NEXT's own. */
type Facts = {
  prev: LaneIdleState;
  next: LaneIdleState;
  now: number;
  /** a topic's waiting items now */
  itemsOf: (topic: string) => string[];
  /** what stops an end, looked at right before it (lookAgain) */
  look: (a: LaneIdleAction) => ReturnType<typeof lookAgain>;
};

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

/**
 * Ends A's session and reports it. The mark is on its record before the end, and off again when the end fails,
 * which is noted and reported next tick; work found by the last look leaves the session as it was.
 */
function endOne(a: LaneIdleAction, facts: Facts, door: StepDoor, say: Say) {
  const { prev, next, now } = facts;
  const entry = next[a.topic];
  const failed = (why: string) => {
    if (entry) entry.failed = why;
    say(`lane-idle: ending ${a.session} failed: ${why}`);
  };
  const stops = facts.look(a);
  if (stops && "works" in stops) {
    next[a.topic] = prev[a.topic];
    return say(`lane-idle: ${a.session} is left: ${stops.works}`);
  }
  if (stops && "unsaved" in stops) return failed(`its plan has edits that aren't saved (${stops.unsaved})`);
  const record = door.recordOf(a.session);
  const pid = entry?.pid;
  if (!record || !pid || record.pid !== pid) return void delete next[a.topic];
  const { question, waits } = a;
  const idleEnd = {
    at: new Date(now).toISOString(),
    items: facts.itemsOf(a.topic),
    ...(question ? { question } : {}),
    ...(waits ? { waits } : {}),
  };
  door.writeRecord(a.session, { idleEnd });
  const how = door.end({ name: a.session, pid, headless: isHeadless(record), signal: "SIGTERM" });
  if (/ failed \(/.test(how)) {
    door.writeRecord(a.session, { idleEnd: undefined });
    return failed(how);
  }
  delete next[a.topic];
  const text = `${a.session} sat idle ${a.minutes} min (${a.why}): the dispatcher ended it, and ${a.topic} is down, its lane free. Its worktree and branch are kept as they are; a fresh session goes on with it once ${idleBack(idleEnd)}, or on ${comeBackGo(a.topic)}.`;
  const unfiled = door.report({ topic: a.topic, text, session: LANE_IDLE_SESSION });
  say(`lane-idle: ended ${a.session} (${a.why})${unfiled === null ? "" : " (its report wasn't filed)"}`);
}

/** Reports A's failed end and tells its session why; a report that wasn't filed is tried again next tick. */
function refusedOne(a: LaneIdleAction, { next }: Facts, door: StepDoor, say: Say) {
  const text = `${a.session} sits idle (${a.why}), and the dispatcher couldn't end it: ${a.line ?? "no output"}. It is left as it is, its lane held; the end is tried again in a while, for ${END_WINDOW_MIN} minutes from its tell.`;
  const failed = door.report({ topic: a.topic, text, session: LANE_IDLE_SESSION });
  if (failed !== null) {
    delete next[a.topic]?.refusedAt;
    return say(`lane-idle: filing the report for ${a.topic} failed: ${failed}`);
  }
  try {
    door.mail(
      `The dispatcher: ${a.session} couldn't be ended: ${a.line ?? "no output"}. Save the plan if it has edits, then stop, without \`${toolCmd.prd} bye\`.`,
      a.session,
    );
  } catch (e) {
    say(`lane-idle: telling ${a.session} failed: ${messageOf(e)}`);
  }
  say(`lane-idle: reported ${a.topic} (its end failed)`);
}

/** Applies ACTIONS in order through DOOR, then writes the entries that changed. Returns whether it acted. */
export function actOnLaneIdle(actions: LaneIdleAction[], facts: Facts, door: StepDoor, say: Say): boolean {
  for (const a of actions) {
    if (a.type === "end") endOne(a, facts, door, say);
    else if (a.type === "refused") refusedOne(a, facts, door, say);
    else tellOne(a, facts, door, say);
  }
  const { prev, next } = facts;
  if (JSON.stringify(next) !== JSON.stringify(prev)) door.update((s) => void (s.laneIdle = next));
  return actions.length > 0;
}

/** The mark on a session still live GRACE_MIN after it, whose end never came through, taken off. */
export function clearMarks({ g }: Pick<StepFacts, "g">, door: Pick<StepDoor, "clearIdleEnd">, say: Say) {
  const { now } = g.facts;
  for (const r of g.records) {
    const end = idleEndOf(r.record);
    if (!end || !r.live || now - Date.parse(end.at) < GRACE_MIN * 60_000) continue;
    // That mark alone: the session may have ended for good since the tick read it.
    if (door.clearIdleEnd(r.name, end.at))
      say(`lane-idle: ${r.name} is still live after its end: its mark is taken off`);
  }
}

/** A wait past its hold that a topic down idle still waits on, told once; it reopens nothing. */
export function tellOverdue({ g }: Pick<StepFacts, "g">, door: Pick<StepDoor, "tellOnce">, say: Say) {
  const { now, sessions = [], laneWaits = [] } = g.facts;
  for (const s of sessions.filter(downIdle))
    for (const w of laneWaits.filter((x) => x.over && !x.timed && s.idleEnd?.waits?.includes(x.id)))
      door.tellOnce(
        `idle-wait:${w.id}`,
        `${w.topic} is down on a wait, and ${w.id} has now run past its 24 h without ending. It stays down: ${comeBackGo(w.topic)} brings it back, or the wait's end or a new item.`,
        now,
        say,
      );
}

/**
 * Keeps the marks apart from the idle ends: a session's own end writes them too (RISA-5225), so a pause, a usage limit
 * or the idle ends off holds this up as little. With the hub down nothing is told: a message is tried once.
 */
export const idleMarksStep: Step<unknown> = {
  name: "idle marks",
  runs: () => true,
  fails: "said",
  step(facts, _earlier, say) {
    if (facts.mode.dryRun) return false;
    const door = stepDoor(facts);
    clearMarks(facts, door, say);
    if (!facts.mode.hubDown) tellOverdue(facts, door, say);
    return false;
  },
};

/** Returns whether it acted. Not while paused, draining or limited, or with the work switch off. `gates`: what stops a rotation on this machine. */
export const laneIdleStep: Step<{ drain: Drain; gates: RotationGates }> = {
  name: "lane-idle",
  runs: (mode) => !mode.paused && !mode.hubDown && !mode.limited,
  fails: "said",
  step(facts, { drain, gates }, say) {
    if (drain.state !== "normal" || facts.env.RISA_LANE_IDLE === "off") return false;
    // The work switch off: a topic ended now has no way back until it is on (the pick's comebackWaits).
    if (facts.g.facts.work?.on === false) return false;
    const { p, g, env, mode } = facts;
    const settings = laneIdleSettings(env);
    const shortest = Math.min(settings.idleMin, settings.builderMin, GRACE_MIN) * 60_000;
    const home: RotationGates = gates;
    const lanes = readLanes(facts, shortest, say);
    const prev = readState(p.state).laneIdle ?? {};
    const { actions, state } = laneIdleDecide(
      { lanes, ...settings, paused: g.facts.paused, gate: (topic) => rotationGate("prd", home, topic) },
      prev,
      g.facts.now,
    );
    const itemsOf = (topic: string) =>
      (g.facts.rows ?? []).find((r: { topic: string }) => r.topic === topic)?.waitingIds ?? [];
    const { now } = g.facts;
    const look = (a: LaneIdleAction) => lookAgain(a, facts, say);
    if (!mode.dryRun)
      return actOnLaneIdle(actions, { prev, next: state, now, itemsOf, look }, stepDoor(facts), say);
    for (const a of actions) say(`lane-idle: would ${WOULD[a.type]} ${a.session} (${a.why})`);
    return false;
  },
};
