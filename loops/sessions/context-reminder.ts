// What the context watch tells a session of its size: whether to speak, why, and the words.
//
// Past soft a reminder comes every further 25k; past urgent (`urgentOverAt`) and past hard (`hardOverAt`) at the crossing and every
// RISA_CONTEXT_REMIND_MIN (10). An orchestrator: past soft, rotate unasked at the next wave
// boundary, never --mid-wave; past urgent, start no new slice and rotate once those in
// flight are merged; past hard, rotate at the next safe point, mid-wave if need be. A
// backlog or inbox session has no hard limit: past soft it tells the user its size and asks
// whether to hand off (no answer: keep going); past urgent, one talking with the user asks
// again at each pause, in plain text, until the user allows the reset (the hand-off), and one
// not talking with the user hands off unasked at the next pause (RISA-1270), unless only a wait is left (RISA-5137). The tender
// (kind `tender`): past soft it hands off unasked once the items in hand are taken, past
// hard at once, by `bye` (the dispatcher opens a fresh one); it has no urgent step.
// An area's lead (a backlog kind of role `lead`, RISA-1427) hands off unasked at every step, by its record note and
// `rotate --self`: it is meant to be left alone, and its notes hold what the next one needs.
// The coordinator (kind `coordinator`, 250k/325k, no hard limit) never rotates and writes no brief:
// its hand-off is its own call (the user, 2026-12-29, RISA-4767). Past soft it is given what to weigh;
// past urgent it hands off at the next safe point, by its notes and `bye --hand-off`. A side agent (kind `side`: a job agent's session, `risa job agent`, in a tab or
// headless; RISA-1928) never rotates and has no urgent step: past soft it heads for its result,
// starting no new exploring; past hard it stops and writes its result at once, its second
// line `Job failed: …` naming the limit, so its runner fails the job (agent-job-result.ts
// failedLine). The dispatcher's follow-up starts at the hard limit (the orchestrator's, for a
// session with none of its own). A planner (kind
// `plan`: `plan <topic> --open`, the dispatcher's), in a planner's words: past soft, head
// for landing the plan; past urgent, hand over at the next commit; past hard, land it if
// that is the next step, else hand over (commit what is written with a _Hand-over_ note,
// for a fresh planner on the same worktree; a store topic's, plan-home.ts planHome, saves
// it with `plans save` instead, read from the store's last fetched copy only when a
// message is due).
//
// A builder's session has no limit and hears nothing of its size (RISA-4686). The watch counts its compactions
// (a size under half of a last reading past 100k), by conversation, so a new process for the
// same one keeps the count; from the second on it is told to hand off at the next point where
// the work is committed and its tests pass (builderDecision). The dispatcher leaves it alone.
//
// A subagent's call (the hook input has `agent_id`) is sized from that agent's
// own transcript, and its state is kept apart, so it never counts as the
// session's. A backlog, inbox, tender or coordinator session's subagents get no reminder: they have no
// orchestrator to hand off to. The inbox session's reminder has it hand off by
// the command its prompt names (the main checkout's path: it runs outside it). Any other subagent has two fixed limits: past
// the soft one a reminder asks it to judge, again every further 25k; past the
// hard one it is told to hand off, on every tool call.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { branchKinds, toolCmd } from "../config/config.ts";
import { LOOP_HARD, LOOP_SOFT, kilo, sameConversation } from "./context-size.ts";

const require = createRequire(import.meta.url);
const LOOP_REPEAT = 25_000;
/** How much further a session grows between two soft reminders. */
const SOFT_REPEAT = 25_000;

export function orchestratorSoftReminder(size: number, soft: number, hard: number) {
  return `Context watch: this session is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(soft)} (the hard limit is ${kilo(hard)}). Rotate unasked between waves only: at the next wave boundary (the wave landed and its docs done, no slice in flight), write _Status_ as the brief for the fresh session, commit it and run \`${toolCmd.prd} rotate\`, without asking. Not mid-wave: \`--mid-wave\` stays for the user's word or past the hard limit.`;
}

export function orchestratorUrgentReminder(size: number, urgent: number, hard: number) {
  return `Context watch: this session is at ${kilo(size)} tokens of context, past the urgent limit of ${kilo(urgent)} (the hard limit is ${kilo(hard)}). Start no new slice: once the slices in flight are merged, commit _Status_ as the brief for the fresh session and run \`${toolCmd.prd} rotate\`, without asking. With none in flight, rotate now, before the wave's CI run if need be; but with only a wait left (another topic's landing, an answer, mail), keep waiting and rotate when it brings work: a fresh session would pay its whole start just to go on waiting. Not \`--mid-wave\`: that stays for the user's word or past the hard limit.`;
}

export function orchestratorReminder(size: number, hard: number) {
  return `Context watch: this session is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(hard)}. Finish the step in hand, commit _Status_, then run \`${toolCmd.prd} rotate --mid-wave --reason "context"\` (plain \`${toolCmd.prd} rotate\` with no slice in flight), without asking. Only a step that can't resume from _Status_ may finish first: run \`${toolCmd.prd} context --keep "<why>"\` and write the reason in _Status_.`;
}

/** A builder past its second compaction: hand off at the next point where nothing is lost. */
export function builderReminder(size: number, compactions: number) {
  return `Context watch: this session has been compacted ${compactions} times (it is at ${kilo(size)} tokens). Hand off at the next point where the work is committed and its tests pass, without asking: write _Status_ as the brief for the fresh session, save it, then run \`${toolCmd.prd} rotate --reason context\`. If the step in hand can't resume from _Status_, finish it first: \`${toolCmd.prd} context --keep "<why>"\`.`;
}

export function orchestratorNudge(size: number, hard: number) {
  return `Context watch, second notice: this session is still at ${kilo(size)} tokens, past the hard limit of ${kilo(hard)}, and hasn't rotated. Rotate now: commit _Status_ and run \`${toolCmd.prd} rotate --mid-wave --reason "context"\` (plain \`${toolCmd.prd} rotate\` with no slice in flight). If the step in hand can't resume from _Status_, run \`${toolCmd.prd} context --keep "<why>"\` and write the reason in _Status_. Otherwise the user is asked next, and the session is rotated if they don't answer.`;
}

/**
 * How a backlog or inbox session hands off: a backlog session by a brief and `rotate --self
 * --brief`; the inbox session (`inbox`: its rotate command) by that command, with no brief.
 */
function sessionHandOff(inbox: string) {
  if (inbox)
    return `say in one line that a fresh inbox session takes over, then run \`${inbox}\` and do nothing after it`;
  return `run \`${toolCmd.prd} rotate --self --brief-path\` for where to write a brief, write what's in hand, what was decided and what's next (at most about 40 lines), tell the user in one line that a fresh backlog session takes over, then run \`${toolCmd.prd} rotate --self --brief <that file>\``;
}

/** What a session told to ask the user does when a dialog would sit unanswered (RISA-4949). */
const AWAY =
  "Ask as the skill risa:asking says: in plain text while they talk with you. If they said to open no question dialog, or away mode is on, open none, as it blocks this session until they are back: say the size once in plain text, keep going, and answer the sessions that wait on you before anything else.";

/** What a backlog or inbox session does past urgent: ask at each pause if talking with the user, else hand off unasked. */
function urgentSteps(inbox: string) {
  const steps = sessionHandOff(inbox);
  return `If you are talking with the user: from now on ask them at each pause in the talk, at the end of your message, whether to hand off now or keep going, until they allow the reset; on their word, hand off: ${steps}. ${AWAY} If no one is talking with you: hand off without asking at the next pause, never in the middle of a question: ${steps}. But with only a wait left (no work in hand, just an answer or mail to come), keep waiting and hand off when it brings work: a fresh session would pay its whole start just to go on waiting.`;
}

/** A backlog or inbox session (`inbox`: its rotate command) past soft: tell the user and let them choose. */
export function backlogReminder(size: number, soft: number, inbox = "") {
  return `Context watch: this session is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(soft)}. This limit is soft: never hand off on your own. At the next pause in the talk with the user, never in the middle of a question, tell them the size and ask whether to hand off or keep going; if they don't answer, keep going. ${AWAY} Only on their word to hand off: ${sessionHandOff(inbox)}. You are reminded again every further ${kilo(SOFT_REPEAT)}.`;
}

/** A backlog or inbox session past urgent (it has no hard limit). */
export function backlogUrgentReminder(size: number, urgent: number, inbox = "") {
  return `Context watch: this session is at ${kilo(size)} tokens of context, past the urgent limit of ${kilo(urgent)} (there is no hard limit). ${urgentSteps(inbox)}`;
}

/** The dispatcher's second notice; past `urgent` (when given) it says what the urgent reminder does. */
export function backlogNudge(size: number, soft: number, urgent: number | undefined = undefined, inbox = "") {
  if (urgent !== undefined && size > urgent)
    return `Context watch, second notice: this session is still at ${kilo(size)} tokens, past the urgent limit of ${kilo(urgent)}, and hasn't handed off. ${urgentSteps(inbox)}`;
  return `Context watch, second notice: this session is still at ${kilo(size)} tokens, well past the soft limit of ${kilo(soft)}. Never hand off on your own: at the next pause in the talk, never in the middle of a question, tell the user the size and ask whether to hand off or keep going; if they don't answer, keep going. ${AWAY} The dispatcher also asks the user, and with no answer it leaves the session running. Only on the user's word to hand off: ${sessionHandOff(inbox)}.`;
}

/** How an area's lead hands off: its notes brought up to date, a brief only for what they don't hold. */
export const leadHandOff = () =>
  `Bring your record note up to date (the skill risa:leading, _The record_), then run \`${toolCmd.prd} rotate --self\` and do nothing after it: a fresh lead of the area reads your charter and your record first. What fits in neither goes in a brief: \`${toolCmd.prd} rotate --self --brief-path\` says where, and \`--brief <that file>\` hands it over.`;

/** An area's lead past soft (`kind`), urgent or hard, or at the dispatcher's notice: hand off without asking, sooner at each. */
export function leadReminder(kind: Reason["kind"], size: number, limit: number, hard: number) {
  const now = "Hand off now, without asking anyone: finish the step in hand and take no other.";
  const [past, when] = {
    soft: [
      `the soft limit of ${kilo(limit)} (the hard limit is ${kilo(hard)})`,
      `Hand off without asking anyone at the next quiet point, never in the middle of a talk with the user. You are reminded again every further ${kilo(SOFT_REPEAT)}.`,
    ],
    urgent: [
      `the urgent limit of ${kilo(limit)} (the hard limit is ${kilo(hard)})`,
      "Hand off without asking anyone at the next pause, starting nothing new. With only a wait left, keep waiting and hand off when it brings work.",
    ],
    hard: [`the hard limit of ${kilo(hard)}`, now],
    nudge: [
      `the hard limit of ${kilo(hard)}, and hasn't handed off`,
      `${now} Otherwise this session is rotated for you.`,
    ],
    compacted: ["", ""],
  }[kind] as [string, string];
  return `Context watch: this lead is at ${kilo(size)} tokens of context, past ${past}. ${when} ${leadHandOff()}`;
}

/** The tender past soft: hand off unasked once the items in hand are taken. */
export function tenderSoftReminder(size: number, soft: number, hard: number) {
  return `Context watch: the tender is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(soft)} (the hard limit is ${kilo(hard)}). Hand off without asking once the items in hand are taken: finish, mark and report each item \`${toolCmd.prd} tend\` lists, start no new reading, then run \`${toolCmd.prd} bye\` and do nothing after it; the dispatcher opens a fresh tender, and your marks are kept. You are reminded again every further ${kilo(SOFT_REPEAT)}.`;
}

/** The tender past hard: hand off now, unasked. */
export function tenderReminder(size: number, hard: number) {
  return `Context watch: the tender is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(hard)}. Hand off now, without asking: finish and mark the step in hand and file its report, take no other item, then run \`${toolCmd.prd} bye\` and do nothing after it; the dispatcher opens a fresh tender, and your marks are kept.`;
}

/** A side agent's job: its id, and the result's line that fails it (agent-job-result.ts failedLine). */
export type SideJob = { id: string; failedLine: (why: string) => string };

/** A side agent (job ID) past soft: head for the result; it never rotates. */
export function sideSoftReminder(size: number, soft: number, hard: number, id: string) {
  return `Context watch: this side agent is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(soft)} (the hard limit is ${kilo(hard)}). A side job never rotates: head for its result, starting no new exploring, and write your final message (its first line \`Job result: ${id}\`) once the work in hand is done. If the rest won't fit before the hard limit, end at the next natural boundary with what is done and what is left. You are reminded again every further ${kilo(SOFT_REPEAT)}.`;
}

/** A side agent past hard: stop and fail the job with a line saying so. */
export function sideReminder(size: number, hard: number, { id, failedLine }: SideJob) {
  return `Context watch: this side agent is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(hard)}. A side job never rotates: stop now, starting no new step, and write your final message: its first line \`Job result: ${id}\`, its second line \`${failedLine(`past the context hard limit of ${kilo(hard)}`)}\`, then what is done, what is left and anything changed but not committed. That line fails the job; its starter decides what follows.`;
}

/** What a coordinator weighs: when to hand off, when to carry on. */
const WEIGH =
  "Hand off when a big piece has just finished, or the next one needs little of what you hold; when you re-read things you already knew, or miss or mix up details; when your context is mostly finished work. Carry on when you are mid-release, mid-landing or mid-incident, or juggling threads a note would lose.";
/** How it hands off: a fresh one reads its notes; no brief. */
const coordinatorHandOff = () =>
  `To hand off: note each open thread with \`${toolCmd.prd} coordinator note "<text>"\`, then run \`${toolCmd.prd} bye --hand-off\` and do nothing after it; a fresh coordinator opens and reads the notes, so write no brief.`;

/** The coordinator past soft: the hand-off is its own call, weighed at each quiet point. */
export function coordinatorSoftReminder(size: number, soft: number) {
  return `Context watch: the coordinator is at ${kilo(size)} tokens of context, past ${kilo(soft)}. This is no order: from here on, weigh a hand-off at each quiet point. ${WEIGH} Keep your notes current, so it is cheap at any time. ${coordinatorHandOff()} You are reminded again every further ${kilo(SOFT_REPEAT)}.`;
}

/** The coordinator past urgent: hand off at the next safe point, before its context is compacted. There is no hard step. */
export function coordinatorUrgentReminder(size: number, urgent: number) {
  return `Context watch: the coordinator is at ${kilo(size)} tokens of context, past ${kilo(urgent)}. Hand off at the next safe point, before this session is compacted: finish the release, landing or incident in hand first, and start nothing else. ${coordinatorHandOff()}`;
}

/** A planner's rotate: a brief at the path `rotate --self --brief-path` names, then `rotate --self --brief`. */
function plannerRotate() {
  return `run \`${toolCmd.prd} rotate --self --brief-path\` for where to write a brief, write it there (what's in hand and what's next; it points at the _Hand-over_ section), then run \`${toolCmd.prd} rotate --self --brief <that file>\`: a fresh planner opens on this worktree under the same name and model and this one ends, so say nothing after it`;
}

/**
 * How a planner keeps the PRD and plan as they stand, with a _Hand-over_ section (WHAT:
 * its words for what the section says): a store topic's (STORE) by `plans save`, with no
 * plan branch; a repo topic's by a commit on its plan branch.
 */
function planSaveStep(topic: string, store: boolean, what: string) {
  if (store)
    return `save the PRD and plan with \`${toolCmd.backlog} plans save ${topic} -m "docs(${topic}): …"\`, with a _Hand-over_ section at the top of the plan${what}`;
  let branch = `plan/${topic}`;
  try {
    branch = branchKinds().branch("plan", topic);
  } catch {
    // fallback: no project config here: the default form
  }
  return `commit the PRD and plan as they stand on ${branch} (\`docs(${topic}): …\`), with a _Hand-over_ section at the top of the plan${what}`;
}

/** How a planner hands over: by what it saves and a brief, for a fresh planner on the same worktree. */
function plannerHandOver(topic: string, store = false) {
  return `To hand over: ${planSaveStep(topic, store, ": what is done, what was decided and what is left")}; then ${plannerRotate()}.`;
}

export function plannerSoftReminder(size: number, soft: number, hard: number, topic: string, store = false) {
  return `Context watch: this planning session is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(soft)} (the hard limit is ${kilo(hard)}). Head for landing: explore only what the plan still needs, finish the PRD and plan, run the skeptic pass and land ${store ? `the plan with \`${toolCmd.prd} land ${branchKinds().branch("plan", topic)}\`` : branchKinds().branch("plan", topic)} as your prompt says. If that won't fit before the hard limit, hand over at the next natural boundary instead. ${plannerHandOver(topic, store)} You are reminded again every further ${kilo(SOFT_REPEAT)}.`;
}

export function plannerUrgentReminder(
  size: number,
  urgent: number,
  hard: number,
  topic: string,
  store = false,
) {
  return `Context watch: this planning session is at ${kilo(size)} tokens of context, past the urgent limit of ${kilo(urgent)} (the hard limit is ${kilo(hard)}). Hand over at your next commit, without asking, starting no new exploring. ${plannerHandOver(topic, store)}`;
}

export function plannerReminder(size: number, hard: number, topic: string, store = false) {
  return `Context watch: this planning session is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(hard)}. Land the plan only if landing is the next step (the skeptic's go is in and only \`${toolCmd.prd} land\` is left); otherwise hand over now, without asking, starting no new exploring. ${plannerHandOver(topic, store)}`;
}

/**
 * The inbox session's hand-off: the configured command's `rotate --self`. The session
 * runs outside the repository and the command may need the main checkout as its cwd (a
 * package script does), so the hint changes there first.
 */
export const inboxRotate = (main: string, prd = toolCmd.prd) => `cd ${main} && ${prd} rotate --self`;

export function loopSoftReminder(size: number) {
  return `Context watch: this agent is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(LOOP_SOFT)} (the hard limit is ${kilo(LOOP_HARD)}; \`${toolCmd.prd} context\` shows your orchestrator's size, not yours). Judge whether to go on: continue if you are mid-change or hold understanding a fresh agent would pay to rebuild; otherwise hand off at the next natural boundary. Say which you chose and why in your hand-off. To hand off, commit any changes you were asked to make and write your hand-off as your final message; if this is a slice, tell your orchestrator to continue it with a fresh \`--continue\` agent.`;
}

export function loopHardReminder(size: number) {
  return `Context watch: this agent is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(LOOP_HARD)} (\`${toolCmd.prd} context\` shows your orchestrator's size, not yours). Hand off now: commit any changes you were asked to make, start no check, and write your hand-off as your final message, with your size, which checks did not run and any unfinished fix. If this is a slice, tell your orchestrator to continue it with a fresh \`--continue\` agent.`;
}

/**
 * Why the hook speaks: `kind` the step (`soft`, `urgent`, `hard`, or `nudge`, the
 * dispatcher's second notice), `to` whose words, `size` the size, `limit` the limit passed
 * (a backlog or inbox nudge's: the urgent one when past it, else the soft one) and `hard` the
 * hard limit its words name (none for a backlog, inbox or coordinator session). A builder's is
 * `compacted`, with no limit and its `compactions`.
 */
export type Reason = {
  kind: "soft" | "urgent" | "hard" | "nudge" | "compacted";
  to:
    | "loop"
    | "orchestrator"
    | "builder"
    | "planner"
    | "backlog"
    | "lead"
    | "inbox"
    | "tender"
    | "side"
    | "coordinator";
  size: number;
  limit: number | null;
  hard: number | null;
  compactions?: number;
};

/** The facts hookDecision's size part reads (hookDecision says what each is). */
type SizeFacts = {
  pid: number;
  size: number;
  now: number;
  limit: number;
  urgent?: number;
  hard?: number;
  remindMs: number;
  loop?: boolean;
  backlog?: boolean;
  lead?: boolean;
  inbox?: string;
  tender?: boolean;
  coordinator?: boolean;
  side?: SideJob | null;
  plan?: { topic: string; store?: () => boolean } | null;
  builder?: { conversation: string | null } | null;
};

/**
 * What the hook does with a new size. Pure. `limit` is the soft limit, `urgent` the urgent
 * one (unset: none) and `hard` the hard one (a backlog or inbox session's own is none: it
 * is given the orchestrator's, where the dispatcher's follow-up starts).
 * CURRENT: the record, or null. FACTS:
 *   `inbox`: the inbox session's hand-off command; it is treated as a backlog session is.
 *   `lead`: an area's lead, which hands off without asking.
 *   `tender`: the tender, which has no urgent step and hands off by `bye`.
 *   `coordinator`: the coordinator, which has no hard step: past soft it weighs a hand-off, past urgent it makes one.
 *   `side`: a side agent's job (null: not one); it has no urgent step and never rotates.
 *   `plan`: a planner's topic and whether it is a store topic (called only for a message); its reminders are a planner's
 *   `builder`: a builder's session, and its Claude conversation's id (null: none known); it has no
 *   limit, and hears only that it was compacted a second time (builderDecision)
 *   `swap`: the account swap this session must hear of (its `at`, the hand-off line), or
 *   null; its line leads the message once, until another swap's `at`
 */
export function hookDecision(
  current: any,
  facts: SizeFacts & { swap?: { at: string; line: string | (() => string) } | null },
): { record: Record<string, any>; reason: Reason | null; message: string | null } {
  const { record, reason } = facts.builder ? builderDecision(current, facts) : sizeDecision(current, facts);
  const message = reasonMessage(reason, facts);
  const swap = facts.loop ? null : facts.swap;
  if (!swap || record.swapToldAt === swap.at) return { record, reason, message };
  record.swapToldAt = swap.at;
  const line = typeof swap.line === "function" ? swap.line() : swap.line;
  return { record, reason, message: [line, message].filter(Boolean).join("\n\n") };
}

/**
 * A reason's words, or null for none. A planner's store flag is read only here.
 */
function reasonMessage(
  reason: Reason | null,
  { limit: soft, urgent, inbox = "", side = null, plan = null }: SizeFacts,
): string | null {
  if (!reason) return null;
  const { kind, to, size } = reason;
  const limit = reason.limit as number;
  const hard = reason.hard as number;
  if (to === "builder") return builderReminder(size, reason.compactions as number);
  if (to === "loop") return kind === "hard" ? loopHardReminder(size) : loopSoftReminder(size);
  if (to === "backlog" || to === "inbox") {
    if (kind === "nudge") return backlogNudge(size, soft, urgent, inbox);
    return kind === "urgent"
      ? backlogUrgentReminder(size, limit, inbox)
      : backlogReminder(size, limit, inbox);
  }
  if (to === "lead") return leadReminder(kind, size, limit, hard);
  if (to === "tender")
    return kind === "soft" ? tenderSoftReminder(size, limit, hard) : tenderReminder(size, hard);
  if (to === "side" && side)
    return kind === "soft" ? sideSoftReminder(size, limit, hard, side.id) : sideReminder(size, hard, side);
  if (to === "coordinator")
    return kind === "soft" ? coordinatorSoftReminder(size, limit) : coordinatorUrgentReminder(size, limit);
  if (to === "planner" && plan) {
    const store = plan.store?.() ?? false;
    if (kind === "soft") return plannerSoftReminder(size, limit, hard, plan.topic, store);
    if (kind === "urgent") return plannerUrgentReminder(size, limit, hard, plan.topic, store);
    return plannerReminder(size, hard, plan.topic, store);
  }
  if (kind === "soft") return orchestratorSoftReminder(size, limit, hard);
  if (kind === "urgent") return orchestratorUrgentReminder(size, limit, hard);
  return kind === "nudge" ? orchestratorNudge(size, hard) : orchestratorReminder(size, hard);
}

/** A subagent's reason for its size, or null; updates its record. */
function loopReason(record: Record<string, any>, size: number, at: string): Reason | null {
  if (size <= LOOP_SOFT) {
    for (const k of ["firstOverAt", "remindedAt", "remindedSize"]) delete record[k];
    return null;
  }
  record.firstOverAt ??= at;
  if (size <= LOOP_HARD && record.remindedSize !== undefined && size < record.remindedSize + LOOP_REPEAT) {
    // Shrunk between the limits: the next reminder counts from here.
    record.remindedSize = Math.min(record.remindedSize, size);
    return null;
  }
  record.remindedAt = at;
  record.remindedSize = size;
  const over = size > LOOP_HARD;
  return {
    kind: over ? "hard" : "soft",
    to: "loop",
    size,
    limit: over ? LOOP_HARD : LOOP_SOFT,
    hard: LOOP_HARD,
  };
}

/** A soft reminder for SIZE, or null inside the repeat; updates the record's size mark. */
function softMessage(record: Record<string, any>, size: number, at: string) {
  if (record.remindedSize !== undefined && size < record.remindedSize + SOFT_REPEAT) {
    // Shrunk since the last reminder: the next one counts from here.
    record.remindedSize = Math.min(record.remindedSize, size);
    return false;
  }
  record.remindedAt = at;
  record.remindedSize = size;
  return true;
}

/** A last reading past this, then one under half of it, is a compaction. */
const COMPACTED_FROM = 100_000;
/** A builder hands off after this many compactions. */
const BUILDER_COMPACTIONS = 2;

/**
 * A builder's size: recorded, with how often its conversation was compacted (`compactions`,
 * kept under a new pid, from zero for a new conversation), and never held to a limit. From
 * the second compaction on it speaks: at once, then every `remindMs`, unless kept. Pure.
 */
function builderDecision(
  current: any,
  { pid, size, now, remindMs, builder }: SizeFacts,
): { record: Record<string, any>; reason: Reason | null } {
  const at = new Date(now).toISOString();
  const last = sameConversation(current, pid, builder?.conversation) ? current : null;
  const compacted = (last?.size ?? 0) > COMPACTED_FROM && size < last.size / 2;
  const compactions: number = (last?.compactions ?? 0) + (compacted ? 1 : 0);
  const record: Record<string, any> = { pid, size, readAt: at, compactions };
  if (builder?.conversation) record.conversation = builder.conversation;
  for (const k of ["remindedAt", "swapToldAt", "keep"]) if (last?.[k]) record[k] = last[k];
  if (record.keep && !(Date.parse(record.keep.until) > now)) delete record.keep;
  if (compactions < BUILDER_COMPACTIONS || record.keep) return { record, reason: null };
  if (!compacted && record.remindedAt && now - Date.parse(record.remindedAt) < remindMs)
    return { record, reason: null };
  record.remindedAt = at;
  return { record, reason: { kind: "compacted", to: "builder", size, limit: null, hard: null, compactions } };
}

/**
 * hookDecision's size part. Pure.
 */
function sizeDecision(
  current: any,
  {
    pid,
    size,
    now,
    limit,
    urgent,
    hard = Math.max(limit, 225_000),
    remindMs,
    loop = false,
    backlog = false,
    lead = false,
    inbox = "",
    tender = false,
    coordinator = false,
    side = null,
    plan = null,
  }: SizeFacts,
): { record: Record<string, any>; reason: Reason | null } {
  const at = new Date(now).toISOString();
  const record: Record<string, any> = { ...(current?.pid === pid ? current : {}), pid, size, readAt: at };
  if (record.keep && !(Date.parse(record.keep.until) > now)) delete record.keep;
  if (loop) return { record, reason: loopReason(record, size, at) };
  const quiet = { record, reason: null as Reason | null };
  if (size <= limit) {
    for (const k of [
      "firstOverAt",
      "remindedAt",
      "remindedSize",
      "urgentOverAt",
      "hardOverAt",
      "nudgeAt",
      "nudgeDeliveredAt",
    ])
      delete record[k];
    return quiet;
  }
  // A backlog or inbox session: no hard limit of its own; it asks the user.
  const asks = backlog || Boolean(inbox);
  const to: Reason["to"] = asks
    ? inbox
      ? "inbox"
      : "backlog"
    : lead
      ? "lead"
      : tender
        ? "tender"
        : side
          ? "side"
          : coordinator
            ? "coordinator"
            : plan
              ? "planner"
              : "orchestrator";
  // Nor has a coordinator: its hand-off is its own call.
  const noHard = asks || coordinator;
  const say = (kind: Reason["kind"], passed: number) => ({
    record,
    reason: { kind, to, size, limit: passed, hard: noHard ? null : hard } satisfies Reason as Reason | null,
  });
  record.firstOverAt ??= at;
  // The dispatcher's follow-up watches the hard limit, for a backlog or inbox session too.
  // It leaves a coordinator alone.
  const overHard = !coordinator && size > Math.max(hard, limit);
  if (overHard) record.hardOverAt ??= at;
  else for (const k of ["hardOverAt", "nudgeAt", "nudgeDeliveredAt"]) delete record[k];
  // The tender and a side agent have no urgent step: soft, then hard.
  const overUrgent = !tender && !side && urgent !== undefined && size > urgent;
  if (overUrgent) record.urgentOverAt ??= at;
  else delete record.urgentOverAt;
  if (record.keep) return quiet;
  if (record.nudgeAt && !record.nudgeDeliveredAt) {
    record.nudgeDeliveredAt = at;
    record.remindedAt = at;
    return say("nudge", asks ? (overUrgent ? (urgent as number) : limit) : hard);
  }
  // Past urgent and not past hard (which some kinds have none of): at the crossing, then every remindMs.
  if (overUrgent && (asks || !overHard)) {
    const crossed = record.urgentOverAt === at;
    if (!crossed && record.remindedAt && now - Date.parse(record.remindedAt) < remindMs) return quiet;
    record.remindedAt = at;
    return say("urgent", urgent as number);
  }
  if (asks || !overHard) return softMessage(record, size, at) ? say("soft", limit) : quiet;
  // Past hard: at the crossing, then every remindMs.
  const crossed = record.hardOverAt === at;
  if (!crossed && record.remindedAt && now - Date.parse(record.remindedAt) < remindMs) return quiet;
  record.remindedAt = at;
  return say("hard", hard);
}

/** A hand-opened planner's swap line: it carries on here, or reopens on the new account. STORE: a store topic's. */
export function planCarryOnLine(topic: string, from: string, to: string, store = false) {
  // Loaded only now, by URL: a literal import of a .ts fails the node_modules guard.
  if (import.meta.url.includes("/node_modules/")) require("../commands/ts-hook.mjs");
  const {
    fragmentText,
    wordsAt,
  }: {
    fragmentText: (
      name: string,
      shared: { file: string; text: string },
      filling: { values: Map<string, string>; on: Set<string> },
    ) => string;
    wordsAt: (at: URL) => { file: string; text: string };
  } = require(
    fileURLToPath(new URL("../shared/prompt-text.ts", import.meta.url)), // hooked above: ts-hook.mjs
  );
  const values = new Map([
    ["from", from],
    ["to", to],
    ["save", planSaveStep(topic, store, "")],
    ["rotate", plannerRotate()],
  ]);
  return fragmentText("plan-carry-on", wordsAt(new URL("./words.md", import.meta.url)), {
    values,
    on: new Set(),
  });
}
