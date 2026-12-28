// The dead lanes (RISA-4392): a topic's worktree whose orchestrator is gone and that nothing brings
// back by itself (the pick's `down` reasons: signed off, landed, ended in its rm, nothing to do)
// still holds its lane, and the lane step still renews its fleet claim, so the next topic never
// starts. finish.ts closes most of them within a few ticks; one that outlives DEAD_LANE_MIN is told
// to the coordinator's mailbox once, and again only after its lane was freed or ran in between.
//
// And the topics at rest on nothing (RISA-5225): one whose session ended itself and named nothing it waits for
// holds no lane, and stays down until something comes for it. The session may have stopped too early, so the
// coordinator is told once an end, with what is left of the topic, read for that one message.
//
// And the topics git gives no answer on, landed or not (RISA-5617): each waits, and one that still does after
// DEAD_LANE_MIN is told the same way, once.
import { branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { gitWithin, itemsLeft, planLeft, planOn } from "../landing/door.ts";
import { downTopics } from "../scheduling/door.ts";
import type { LandedUnread, Reason } from "../scheduling/door.ts";
import { namesNothing } from "../sessions/door.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { topicItemsNow } from "./topic-items.ts";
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
  { was, now }: { was: Pick<DispatchState, Kept | "coordinatorTold">; now: number },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
  { kept, key, textOf }: Telling = DEAD,
) {
  const spent = Object.keys(was.coordinatorTold ?? {}).filter(
    (k) => k.startsWith(key) && !(k.slice(key.length) in since),
  );
  if (spent.length || JSON.stringify(since) !== JSON.stringify(was[kept] ?? {}))
    door.update((s) => {
      s[kept] = since;
      if (!Object.keys(since).length) delete s[kept];
      for (const k of spent) delete s.coordinatorTold?.[k];
    });
  for (const d of due) door.tellOnce(`${key}${d.topic}`, textOf(d), now, say);
}

type Due = Lanes["due"][number];
/** Where the marks of a hold are kept, the key of what is told of it, and its words. */
type Kept = "deadLanes" | "landedUnread";
type Telling = { kept: Kept; key: string; textOf: (d: Due) => string };
const DEAD: Telling = {
  kept: "deadLanes",
  key: "dead:",
  textOf: (d) =>
    [
      `${d.topic}'s lane is dead: no orchestrator for ${d.minutes} min, and none is coming: ${d.why}.`,
      `It still holds its lane and its fleet claim, so topics behind it wait. Clears: \`${toolCmd.prd} finish ${d.topic} --dry-run\` says what is left; \`${toolCmd.prd} rm ${d.topic}\` frees it.`,
    ].join("\n"),
};

/** The mark of what every topic's reading rests on. */
const ALL = "*";
/** A topic git gives no answer on (RISA-5617): told as a dead lane is, by its own marks. */
const UNREAD: Telling = {
  kept: "landedUnread",
  key: "landed:",
  textOf: ({ topic, why, minutes }) =>
    topic === ALL
      ? `Which topics have landed can't be read here, for ${minutes} min now: ${why}. Till then none that may have landed is started, reopened or finished, and what waits on one waits. They go on by themselves once git answers.`
      : `Whether ${topic} has landed can't be read here, for ${minutes} min now: ${why}. Till then it isn't started, reopened or finished, and what waits on it waits. It goes on by itself once git answers.`,
};
/** What git gave no answer on, as deadLanes takes it: one for them all where they rest on the same read. */
export const unreadOf = ({ topics, all }: LandedUnread): Reason[] =>
  all
    ? [{ topic: ALL, why: all, down: true }]
    : Object.entries(topics).map(([topic, why]) => ({ topic, why, down: true }));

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
  const items = topicItemsNow(p.main, handed.sendNotices)(topic);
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

/** Not while paused: the pick then gives no reasons, and the marks stay as they are. It never counts as acting. */
export const deadLaneStep: Step<{ reasons: Reason[] }> = {
  name: "dead lane",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { reasons }, say) {
    const { now } = facts.g.facts;
    const was = readState(facts.p.state);
    const lanes = deadLanes(was.deadLanes, reasons, now);
    const unread = deadLanes(was.landedUnread, unreadOf(facts.g.facts.landedUnread ?? { topics: {} }), now);
    const rests = restsOnNothing(facts.g.facts, reasons);
    if (!facts.mode.dryRun) {
      const door = stepDoor(facts);
      actOnDeadLanes(lanes, { was, now }, door, say);
      actOnDeadLanes(unread, { was, now }, door, say, UNREAD);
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
