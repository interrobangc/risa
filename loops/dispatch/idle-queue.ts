// The queue with nobody at work (RISA-5999): lanes are free, nothing may start, and what is left sits in topics that
// are parked (a worktree with nobody in it), on hold, landed with items open, or closed with nothing they could start.
// No step has anything to do then and nothing fails, so without a word it can stand like that all night. The coordinator
// is told once it has lasted IDLE_QUEUE_MIN, and again only after somebody was seen at work in between.
import { MAX_TEXT } from "../messaging/door.ts";
import type { Pick as Choice, PickFacts } from "../scheduling/door.ts";
import { MAYBE_ELSEWHERE, lanesNow } from "../scheduling/door.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step } from "./step.ts";

/** How long nobody may be at work before the coordinator is told. */
export const IDLE_QUEUE_MIN = 30;
/** The most characters of a topic's own reason the message has. */
const WHY_MAX = 200;

/** A topic with work nobody does: where it stands, in words, and why. */
export type Left = { topic: string; what: string; why?: string };

const has = (o: object | undefined, topic: string) => Object.hasOwn(o ?? {}, topic);

/** The topics with work left that nothing starts or brings back, PARKED those whose worktree nobody is in. Pure. */
function leftOver(facts: PickFacts, choice: Choice, parked: Set<string>): Left[] {
  const why = (topic: string) => choice.reasons.find((r) => r.topic === topic)?.why;
  const left: Left[] = [];
  const held: Left[] = [];
  for (const r of facts.rows) {
    const { topic, state, flags = [] } = r;
    if (state === "done") continue;
    const standing = flags.includes("standing");
    const open = r.open ?? r.waiting ?? 0;
    const landed = !standing && has(facts.landed, topic);
    // A landed topic's items in progress are its landing's to close; one never built out has its plan's parts too.
    const unbuilt = standing ? open > 0 || !!facts.unlanded?.includes(topic) : !landed;
    if (landed && r.waiting) left.push({ topic, what: "landed, with items waiting", why: why(topic) });
    else if (parked.has(topic) && unbuilt)
      left.push({ topic, what: "parked, its worktree kept", why: why(topic) });
    else if (state === "hold" && open) held.push({ topic, what: `on hold, ${open} open` });
    else if (has(facts.parked, topic) && open)
      left.push({ topic, what: "closed with nothing it could start", why: why(topic) });
  }
  const rows = new Set(facts.rows.map((r) => r.topic));
  for (const topic of parked)
    if (!rows.has(topic) && !has(facts.landed, topic)) left.push({ topic, what: "a worktree with no row" });
  return [...left, ...held];
}

/**
 * What sits there while nobody is at work and nothing may start by CHOICE; or null: somebody is seen at work, here or
 * on another machine. "unclear": this tick shows neither (something is only being started or asked, a session's state
 * is unknown), it finds no such work, or what holds the queue is said elsewhere (a pause, a drain, a login, a busy
 * machine, the work switch). It ends nothing, so one standstill is told once, and one still untold is kept. Pure.
 */
export function leftIdle(facts: PickFacts, choice: Choice): Left[] | "unclear" | null {
  const { paused, busy, work, sessions = [], rows } = facts;
  const lanes = sessions.filter((s) => /^(prd|plan|slice|hotfix)-/.test(s.name));
  const ran = rows.some((r) => r.elsewhere && r.elsewhere !== MAYBE_ELSEWHERE);
  if (ran || lanes.some((s) => s.live && !s.starting)) return null;
  const { held, parked, drained } = lanesNow(facts);
  const unknown = held.size > 0 || lanes.some((s) => s.live || s.unknown);
  if (choice.action !== "none" || unknown || paused || busy || work?.on === false || drained)
    return "unclear";
  const left = leftOver(facts, choice, parked);
  return left.length ? left : "unclear";
}

/** The message on LEFT, nobody at work since SINCE: as many topics as a message takes, the rest counted. */
export function idleQueueText(left: Left[], since: number): string {
  let text = `Nobody has been at work since ${new Date(since).toISOString()}: every lane is free and nothing may start. Work is left in:`;
  for (const [i, { topic, what, why = "" }] of left.entries()) {
    const cut = why.length > WHY_MAX ? `${why.slice(0, WHY_MAX)}…` : why;
    const line = `\n- ${topic}: ${what}${cut ? ` (${cut})` : ""}`;
    const rest = `\n- and ${left.length - i} more`;
    if (text.length + line.length + rest.length > MAX_TEXT) return text + rest;
    text += line;
  }
  return text;
}

/**
 * Keeps since when in the state, WAS what it held, and tells of LEFT once it is due. It is told only once it went: one
 * that failed, or was cut off, goes again next tick under the same id, which the mailbox takes once.
 */
export function actOnIdleQueue(
  left: ReturnType<typeof leftIdle>,
  { was, now }: { was: DispatchState["idleQueue"]; now: number },
  door: Pick<StepDoor, "update" | "mail">,
  say: Say,
) {
  if (left === "unclear") return;
  if (!left) {
    if (was) door.update((s) => void delete s.idleQueue);
    return;
  }
  const since = was?.since ?? now;
  if (!was) door.update((s) => void (s.idleQueue = { since }));
  if (was?.told || now - since < IDLE_QUEUE_MIN * 60_000) return;
  try {
    door.mail(idleQueueText(left, since), undefined, `idle-queue-${since}`);
  } catch (e) {
    say(`idle queue: the coordinator wasn't told, and is next tick: ${e instanceof Error ? e.message : e}`);
    return;
  }
  door.update((s) => void (s.idleQueue = { since, told: true }));
  say(`idle queue: told the coordinator that nobody is at work, with ${left.length} topics left`);
}

/** On the machine that leads the project, so it is told once. Not while paused: the pick gives no reasons then. */
export const idleQueueStep: Step<{ read: PickFacts; choice: Choice }> = {
  name: "idle queue",
  runs: (mode) => !mode.paused && !mode.hubDown && !mode.dryRun && !mode.notLead,
  fails: "said",
  step(facts, { read, choice }, say) {
    const was = readState(facts.p.state).idleQueue;
    actOnIdleQueue(leftIdle(read, choice), { was, now: read.now ?? Date.now() }, stepDoor(facts), say);
    return false;
  },
};
