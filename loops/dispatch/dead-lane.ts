// The dead lanes (RISA-4392): a topic's worktree whose orchestrator is gone and that nothing brings
// back by itself (the pick's `down` reasons: signed off, landed, ended in its rm, nothing to do)
// holds no lane (RISA-6014), but its hot files, and the lane step still renews its fleet claim, so a
// topic that shares a file with it never starts. finish.ts closes most of them within a few ticks; one
// that outlives DEAD_LANE_MIN is told to the coordinator's mailbox once, and again only after its
// worktree went or somebody was in it in between.
//
// And the topics at rest on nothing (RISA-5225): one whose session ended itself and named nothing it waits for
// holds no lane, and stays down until something comes for it. The session may have stopped too early, so the
// coordinator is told once an end, with what is left of the topic, read for that one message.
import { branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { gitWithin, itemsLeft, planLeft, planOn } from "../landing/door.ts";
import { downTopics, lanesNow } from "../scheduling/door.ts";
import type { PickFacts, Reason } from "../scheduling/door.ts";
import { launchOut, mayBeStarting, namesNothing, readRecord } from "../sessions/door.ts";
import { adoptLaunched } from "./launch-left.ts";
import { clearFailed } from "./start-count.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { topicItemsNow } from "./topic-items.ts";
import { tellUnread } from "./unread-landing.ts";
import { topicLimit } from "./worktrees.ts";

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
  { was, now }: { was: Pick<DispatchState, "deadLanes" | "coordinatorTold">; now: number },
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
    const text = [
      `${d.topic}'s lane is dead: no orchestrator for ${d.minutes} min, and none is coming: ${d.why}.`,
      `Its lane is free, but its worktree keeps its hot files and its fleet claim, so topics that share a file with it wait. Clears: \`${toolCmd.prd} finish ${d.topic} --dry-run\` says what is left; \`${toolCmd.prd} rm ${d.topic}\` frees it.`,
    ].join("\n");
    door.tellOnce(`dead:${d.topic}`, text, now, say);
  }
}

/** The command that brings a topic that is down back now, whole: `dispatch` refuses a go without who and why. */
export const comeBackGo = (topic: string) =>
  `\`${toolCmd.prd} dispatch --wave-go ${topic} --by coordinator --why "<text>"\``;

/**
 * The topics at rest whose end named nothing they wait for, each with its mark's time: down, not held, done or
 * landed (nor unread: it may have), and not on their way back this tick (then REASONS has no line for them). Pure.
 */
export function restsOnNothing(
  facts: Pick<StepFacts["g"]["facts"], "sessions" | "worktrees" | "rows" | "landed" | "landedUnread">,
  reasons: Reason[],
): { topic: string; at: string }[] {
  const waiting = new Set(reasons.map((r) => r.topic));
  return [...downTopics(facts)].flatMap((topic) => {
    const end = facts.sessions?.find((s) => s.name === `prd-${topic}`)?.idleEnd;
    const row = facts.rows?.find((r: { topic: string }) => r.topic === topic);
    const flags: string[] = row?.flags ?? [];
    const over = flags.some((f) => f === "hold" || f === "done") || row?.state === "done";
    if (!end || !namesNothing(end) || over || !waiting.has(topic)) return [];
    const landed = { ...facts.landed, ...facts.landedUnread?.topics };
    return Object.hasOwn(landed, topic) ? [] : [{ topic, at: end.at }];
  });
}

/** What is left of TOPIC, in words: its open items and its plan's parts not built; what can't be read is said. */
export function leftOf(topic: string, { p, handed }: Pick<StepFacts, "p" | "handed">): string {
  const items = topicItemsNow(p.main, handed)(topic);
  const open = items && itemsLeft(items);
  let parts = "its plan's parts can't be read";
  try {
    const kinds = branchKinds();
    const branch = kinds.branch("prd", topic);
    const { config } = loadConfig({ path: configPath(process.env, p.main) });
    const left = gitWithin(topicLimit(), () => {
      const plan = planOn(config, p.main, branch, topic);
      return plan ? planLeft(p.main, branch, kinds.trunk, plan) : null;
    });
    if (left)
      parts = left.length ? `its plan's parts not built: ${left.join(", ")}` : "no part left to build";
  } catch (e) {
    parts += ` (${e instanceof Error ? e.message : e})`;
  }
  return `${open ? (open.length ? `open items: ${open.join(", ")}` : "no open item") : "its items can't be read"}; ${parts}`;
}

/** Tells of each of RESTS once an end, LEFT saying what is left of its topic, and drops the keys of the ends gone by. */
export function actOnRests(
  rests: { topic: string; at: string }[],
  { was, ends, now }: { was: Pick<DispatchState, "coordinatorTold">; ends: Set<string>; now: number },
  left: (topic: string) => string,
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
) {
  const told = Object.keys(was.coordinatorTold ?? {}).filter((k) => k.startsWith("rest:"));
  const spent = told.filter((k) => !ends.has(k));
  if (spent.length) door.update((s) => spent.forEach((k) => delete s.coordinatorTold?.[k]));
  for (const { topic, at } of rests.filter((r) => !told.includes(restKey(r)))) {
    const text = [
      `${topic}'s session ended itself with nothing in hand and named nothing it waits for, so ${topic} is at rest, its lane free. Left of it: ${left(topic)}.`,
      `If it stopped too early, bring it back: ${comeBackGo(topic)}. Else it comes back on a message or a new item.`,
    ].join("\n");
    door.tellOnce(restKey({ topic, at }), text, now, say);
  }
}
/** The told key of one end: a later end of the same topic is another. */
const restKey = ({ topic, at }: { topic: string; at: string }) => `rest:${topic}@${at}`;

/** Keeps the parked topics of LANES in the state for the next tick's pick and a start by hand, WAS what it held. */
function keepParked(
  lanes: ReturnType<typeof lanesNow>,
  was: Pick<DispatchState, "parkedLanes" | "parkedUnsure">,
  door: Pick<StepDoor, "update">,
) {
  const unsure = [...lanes.unsure];
  const parked = [...lanes.parked, ...unsure];
  if (JSON.stringify([parked, unsure]) === JSON.stringify([was.parkedLanes ?? [], was.parkedUnsure ?? []]))
    return;
  door.update((s) => {
    s.parkedLanes = parked;
    if (unsure.length) s.parkedUnsure = unsure;
    else delete s.parkedUnsure;
  });
}

/**
 * Gives back the machine's place of each of PARKED whose last launch is still marked out: no retry is due (its
 * question is asked, or a hold came). BACK, on its way back this tick, keeps the one it was just given, and so does one
 * whose launch, cut off, is still coming up or can't be told of; one that came up is put in its record, and is a lane
 * by that (RISA-6156).
 */
function placesBack(
  parked: Set<string>,
  back: string | null,
  { p, g }: Pick<StepFacts, "p" | "g">,
  door: Pick<StepDoor, "writeRecord" | "update">,
  say: Say,
) {
  for (const topic of parked) {
    const session = `prd-${topic}`;
    if (topic === back || !launchOut(readRecord(p.sessions, session) ?? {}, Date.now())) continue;
    // No longer than its mark counts as a launch: past that it holds no lane anyway.
    if (mayBeStarting(p.sessions, session)) continue;
    const left = adoptLaunched(p, session, topic, say);
    if (left === "none") door.writeRecord(session, { launchingAt: undefined });
    if (left === "live") clearFailed({ session, kind: "prd", topic }, g.facts.codexFailed, door);
  }
}

/** Not while paused: the pick then gives no reasons, and the marks stay as they are. It never counts as acting. */
export const deadLaneStep: Step<{ reasons: Reason[]; read: PickFacts; claimed: string | null }> = {
  name: "dead lane",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { reasons, read, claimed }, say) {
    const { now, landedUnread } = facts.g.facts;
    const was = readState(facts.p.state);
    const lanes = deadLanes(was.deadLanes, reasons, now);
    const rests = restsOnNothing(facts.g.facts, reasons);
    if (!facts.mode.dryRun) {
      const door = stepDoor(facts);
      const here = lanesNow(read);
      keepParked(here, was, door);
      placesBack(here.parked, claimed, facts, door, say);
      actOnDeadLanes(lanes, { was, now }, door, say);
      if (landedUnread) tellUnread(facts, landedUnread, say);
      // Every mark still on a record keeps its key, one passed over this tick too.
      const ends = new Set(
        (facts.g.facts.sessions ?? []).flatMap((s) =>
          s.idleEnd ? [restKey({ topic: s.name.replace(/^prd-/, ""), at: s.idleEnd.at })] : [],
        ),
      );
      actOnRests(rests, { was, ends, now }, (topic) => leftOf(topic, facts), door, say);
    } else for (const d of lanes.due) say(`dead lane: ${d.topic}, ${d.minutes} min (${d.why})`);
    return false;
  },
};
