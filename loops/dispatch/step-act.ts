// The acts on the pick but a start (step-start.ts), as steps of the tick (RISA-5075): the hotfix of a lone urgent
// item, the reopen of a dead session, and the question about one that keeps dying.
import { MAX_REOPENS } from "../scheduling/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import { topicOfName } from "../roles/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { HELPER_SESSION } from "./names.ts";
import { clearFailed, countFailed, countOpened } from "./start-count.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Choice = { choice: DispatchPick };
/** Its own conditions (a pause, a limit, another machine's home) are the pick's. */
export const actsOnPick = ({ dryRun, hubDown }: Mode) => !dryRun && !hubDown;

/**
 * Why CHOICE isn't acted on, though picked: since the pick the finish's own read of its topic, or of one its start or
 * comeback waits on, got no answer (RISA-5617). Null: go on. A planner's reopen rests on no landing.
 */
export function unreadSince(
  { rows, landedUnread }: Pick<StepFacts["g"]["facts"], "rows" | "landedUnread">,
  { action, topic = "", session = "", comeback }: DispatchPick,
): string | null {
  if (action === "reopen" && topicOfName(session, "plan")) return null;
  const after = action !== "reopen" || comeback ? (rows.find((r) => r.topic === topic)?.after ?? []) : [];
  const unread = landedUnread?.topics ?? {};
  const held = [topic, ...after].find((t) => Object.hasOwn(unread, t));
  return held ? `whether ${held} has landed can't be read (${unread[held]})` : null;
}

/** A lone urgent item (RISA-1659). A failed one changes nothing: the item waits for a later tick. */
export const hotfixStep: Step<Choice, void> = {
  name: "hotfix",
  runs: actsOnPick,
  fails: "throws",
  step(facts, { choice }, say) {
    const name = choice.name as string;
    const item = choice.item as string;
    const what = { name, item, by: "agent" as const, what: item, key: `hotfix:${name}` };
    stepDoor(facts).hotfix(what, facts.g.facts.now, say);
  },
};

/**
 * Reopens CHOICE's session through DOOR, every kind in the background: a dead background record resumes its
 * conversation, any other starts fresh.
 */
export function actOnReopen(
  choice: DispatchPick,
  codexFailed: StepFacts["g"]["facts"]["codexFailed"],
  door: Pick<StepDoor, "supersede" | "writeRecord" | "reopen" | "update">,
  say: Say,
) {
  const session = choice.session as string;
  // A live claude the dead record no longer names is ended first (RISA-1249).
  if (!door.supersede(session, say)) return;
  // A lander topic's closer (counted: false): marked `opened` as it is taken, managed from now
  // on, so a launch that fails or a session that dies after it is an ordinary death.
  const planned = choice.counted === false;
  if (planned) door.writeRecord(session, { lander: "opened", managed: true });
  const r = door.reopen(choice.worktree as string);
  if (planned)
    return say(`  ${session}: ${r.ok ? r.said : `its launch failed (${r.said}); a later tick reopens it`}`);
  // Counted, launched or not (RISA-4117): one that never launched counts as a failed start does, so past
  // MAX_REOPENS the pick asks. A planner's counts against its topic's restarts (shared with rule 6's plan
  // of a draft).
  const planTopic = topicOfName(session, "plan");
  const who = {
    session,
    kind: planTopic ? ("plan" as const) : ("prd" as const),
    topic: planTopic ?? (choice.topic as string),
  };
  if (!r.ok) {
    const count = countFailed(who, `its reopen failed (${r.said})`, door);
    say(`  ${session}: its launch failed (${r.said}), counted as a death (${count} of ${MAX_REOPENS})`);
    return;
  }
  clearFailed(who, codexFailed, door);
  // A topic ended idle comes back: no death, so nothing is counted (RISA-5240).
  if (!choice.comeback) countOpened(who, door);
  say(`  ${session}: ${r.said}`);
}

/** MAYBELIVE: the sessions whose failed start may have left them running: a second one never opens over one. */
export const reopenDeadStep: Step<Choice & { maybeLive: Set<string> }, void> = {
  name: "reopen",
  runs: actsOnPick,
  fails: "throws",
  step(facts, { choice, maybeLive }, say) {
    if (maybeLive.has(choice.session as string)) return;
    const unread = unreadSince(facts.g.facts, choice);
    if (unread) return say(`  ${choice.session}: ${unread}, so it isn't reopened`);
    actOnReopen(choice, facts.g.facts.codexFailed, stepDoor(facts), say);
  },
};

/** Files CHOICE's question. It waits for its answer: a reopen burns usage (money), so it never defaults. */
export function actOnAsk(
  { session = "", topic = "", text = "", options = [] }: DispatchPick,
  door: Pick<StepDoor, "ask" | "update" | "helper">,
  say: Say,
) {
  const asked = door.ask({ topic, text, session: DISPATCH_SESSION, options, pinned: true });
  if ("failed" in asked) return say(`  filing the ask failed: ${asked.said}`);
  const { id, push } = asked;
  door.update((s) => {
    s.asked = { ...s.asked, [session]: { id, topic } };
  });
  say(`  filed ask ${id}`);
  if (push === null) return say(`  ${HELPER_SESSION}: ${asked.noPush}`);
  const r = door.helper(push);
  say(r.ok ? `  ${HELPER_SESSION}: ${r.said}` : `  ${HELPER_SESSION} didn't start (ignored): ${r.said}`);
}

export const askStep: Step<Choice, void> = {
  name: "ask",
  runs: actsOnPick,
  fails: "throws",
  step: (facts, { choice }, say) => actOnAsk(choice, stepDoor(facts), say),
};
