// The finish of a landed topic as a step of the tick (RISA-5075): after the pick, one
// topic a tick. It reads each landed topic's facts, finish.ts decides and picks one, and its sessions are
// ended and its worktree removed, or why not is reported, through the step's door.
import { slotNames } from "../build/door.ts";
import { branchKinds } from "../config/config.ts";
import { doneFlags, landedTopics, landedWithCode } from "../landing/door.ts";
import { kindOfName } from "../roles/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { liveState, readRecord } from "../sessions/door.ts";
import type { LiveState } from "../sessions/door.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { readBacklogOf } from "./facts.ts";
import { gatherFinish, waitUnread } from "./finish-facts.ts";
import { failedKey, finishDecision, finishPick } from "./finish.ts";
import type { FinishDecision } from "./finish.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { storeNow, topicItemsNow } from "./topic-items.ts";

type Row = { topic: string; flags: string[] };
/** A landed topic: its branch's tip, its worktree's name and what is decided for it. */
export type Candidate = {
  topic: string;
  tip?: string | null;
  name: string;
  decision: FinishDecision | null;
};

/** A report of a finish not filed yet. */
type Kept = { topic: string; text: string };
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The topics that may have something left: with a worktree (TREES), a slot or a row not done, never a standing
 * one. Row order first, then the worktrees and slots no row names. Pure.
 */
export function leftTopics(rows: Row[], trees: Set<string>, slots: Set<string>): string[] {
  const standing = new Set(rows.filter((r) => r.flags?.includes("standing")).map((r) => r.topic));
  const open = (t: string) => "flags" in doneFlags(rows, t);
  const named = [...slots].filter((n) => n && kindOfName(n) !== "plan" && !n.includes("/"));
  return [...new Set([...rows.map((r) => r.topic), ...[...trees].sort(), ...named.sort()])].filter(
    (t) => !standing.has(t) && (trees.has(t) || slots.has(t) || open(t)),
  );
}

/** The landed topics with something left, each with its decision. */
function readFinish({ p, g, env, handed, mode }: StepFacts, reported: string[], say: Say): Candidate[] {
  const kinds = branchKinds();
  const rows: Row[] = g.facts.rows;
  const trees = new Set(
    g.facts.worktrees.flatMap((w) => {
      const t = kinds.nameOf(w.branch, "prd");
      return t && !t.includes("/") ? [t] : [];
    }),
  );
  const slots = slotNames(p.loops, (slot, e) =>
    say(`resume: slot ${slot} couldn't be read: ${messageOf(e)}`),
  );
  const topics = leftTopics(rows, trees, slots);
  const trunk = env.TRUNK || kinds.trunk;
  const items = topicItemsNow(p.main, handed.sendNotices);
  const plain = landedTopics(p.main, topics, trunk, { rows, items });
  const rest = topics.filter((t) => !plain[t]);
  const code = landedWithCode(p.main, rest, trunk);
  const landed = topics.filter((t) => plain[t] || code[t]);
  // Only gatherFinish reads the table, so ps runs only when a landed topic needs it (RISA-3677).
  let table: ReturnType<typeof g.processes> | undefined;
  if (landed.length)
    try {
      table = g.processes();
    } catch (e) {
      // gatherFinish reads it itself
      say(`resume: the process list couldn't be read: ${messageOf(e)}`);
    }
  const read = (topic: string) => {
    const facts = gatherFinish(topic, { main: p.main, env, now: g.facts.now, reported, rows, items, table });
    const name = facts.worktree?.name ?? topic;
    return { topic, tip: facts.tip, name, decision: decisionOn(facts, p.sessions) };
  };
  // A dry run says every wait itself (sayWould).
  return landed.map((topic) => readOrWait(topic, read, mode.dryRun ? () => {} : say));
}

/** TOPIC as READ finds it; one git gives no answer on waits, said, and the others go on (RISA-5585). */
export function readOrWait<T extends Candidate | null>(
  topic: string,
  read: (topic: string) => T,
  say: Say = () => {},
): T | Candidate {
  try {
    return read(topic);
  } catch (e) {
    const decision = waitUnread(topic, e);
    say(`finish: ${topic} waits (${decision.why})`);
    return { topic, name: topic, decision };
  }
}

/** What finishing C does, as one value; null: it is no act. */
const actOf = (c: Candidate | null) =>
  c?.decision?.kind === "act" ? JSON.stringify([c.topic, c.name, c.decision.end]) : null;

/**
 * PICKED as AGAIN finds it now, if what is to be done is still the same, else null, said. The tick's reads may be
 * minutes old by the finish, and an act ends sessions and removes a worktree (RISA-5272). What isn't an
 * act stands as it was picked.
 */
export function stillFinishes(picked: Candidate | null, again: () => Candidate | null, say: Say) {
  const was = actOf(picked);
  if (!picked || !was) return picked;
  const now = again();
  if (actOf(now) === was) return now;
  const why = now ? (now.decision?.why ?? "nothing to do now") : "the store couldn't be fetched again";
  say(`finish: ${picked.topic} left as it is, changed or unread since the tick's facts (${why})`);
  return null;
}

/** The first of CANDIDATES to finish that still stands as AGAIN finds it: one that doesn't holds up none behind it (RISA-5585). */
export function firstThatStands(
  candidates: Candidate[],
  { reported }: { reported: string[] },
  again: (topic: string) => Candidate | null,
  say: Say,
): Candidate | null {
  let left = candidates;
  for (;;) {
    const picked = finishPick(left, { reported });
    if (!picked) return null;
    let unread = false;
    const now = () => {
      const c = again(picked.topic);
      unread = c === null;
      return c;
    };
    const still = stillFinishes(picked, now, say);
    // With the store not fetched, the next one's look would find no more.
    if (still || unread) return still;
    left = left.slice(left.indexOf(picked) + 1);
  }
}

/** D, or that it waits: one of the sessions it would end can't be judged by STATEOF, which the facts count as live. */
export function sureEnd(d: FinishDecision | null, stateOf: (session: string) => LiveState) {
  for (const name of d?.kind === "act" ? d.end : []) {
    const s = stateOf(name);
    if (d && s.state === "unknown") {
      const why = `whether ${name} is live can't be told: ${s.cause}`;
      return { kind: "wait" as const, topic: d.topic, why, waits: [why] };
    }
  }
  return d;
}

/**
 * What FACTS decide, on the records in SESSIONS: for the tick's pick and again just before the act. A topic that
 * would wait only the second time is picked every tick, and passed over for those behind it.
 */
const decisionOn = (facts: Parameters<typeof finishDecision>[0], sessions: string) =>
  sureEnd(finishDecision(facts), (name) => liveState(readRecord(sessions, name)));

/** TOPIC decided on facts read now: the store, the topics' rows, its items and the sessions. Null: the store can't be fetched. */
function decideAgain({ p, g, env, handed }: StepFacts, topic: string, reported: string[]): Candidate | null {
  if (!storeNow(p.main)) return null;
  sessionsMayHaveChanged();
  g.processes.stale();
  const { sendNotices } = handed;
  const { rows } = readBacklogOf(p.main, { open: true, sendNotices });
  const items = topicItemsNow(p.main, sendNotices);
  const table = g.processes();
  const facts = gatherFinish(topic, { main: p.main, env, now: g.facts.now, reported, rows, items, table });
  return {
    topic,
    tip: facts.tip,
    name: facts.worktree?.name ?? topic,
    decision: decisionOn(facts, p.sessions),
  };
}

/** Says what each of CANDIDATES waits on, and what the one PICKED would do. */
function sayWould(candidates: Candidate[], picked: Candidate | null, say: Say) {
  for (const x of candidates)
    if (x.decision?.kind === "wait") say(`finish: ${x.topic} waits (${x.decision.why})`);
  const d = picked?.decision;
  if (d?.kind === "act")
    say(`finish: would end ${d.end.length ? d.end.join(", ") : "no session"}, rm ${picked?.name} (${d.why})`);
  else if (d?.kind === "report") say(`finish: would report ${d.topic}: ${d.why}`);
}

/**
 * Finishes the one PICKED through DOOR, and brings the keys REPORTED up to date: a key whose topic is no
 * longer among CANDIDATES is spent, the topic finished or moved on. A report that couldn't be filed is kept for
 * fileKept, so its topic is done with here and holds up none behind it (RISA-5585). Returns whether it acted.
 */
export function actOnFinish(
  picked: Candidate | null,
  { candidates, reported }: { candidates: Candidate[]; reported: string[] },
  door: StepDoor,
  say: Say,
): boolean {
  const live = new Set(candidates.map((c) => c.topic));
  const kept = reported.filter((k) => live.has(k.split("\t")[0]));
  const filed: string[] = [];
  const unfiled: Kept[] = [];
  const d = picked?.decision;
  if (picked && d) {
    const did = door.finish(d, picked.name);
    if (d.kind === "report") filed.push(d.key);
    if (d.kind === "act" && !did.ok) filed.push(failedKey(d.topic, picked.tip));
    if (did.report && !did.filed) unfiled.push({ topic: d.topic, text: did.report });
    const [first, ...rest] = (did.report ?? "").split("\n");
    say(`finish: ${first}${did.filed ? "" : " (its report wasn't filed: the next tick tries again)"}`);
    for (const l of rest) say(`  ${l}`);
  }
  if (filed.length || unfiled.length || kept.length !== reported.length)
    door.update((s) => {
      s.finish = { ...s.finish, reported: [...new Set([...kept, ...filed])] };
      if (unfiled.length) s.finish.unfiled = [...(s.finish.unfiled ?? []), ...unfiled];
    });
  return picked !== null;
}

/**
 * Files through DOOR the reports KEPT that couldn't be filed when their finish was done, whatever became of the
 * topic since; the first that still can't ends it until the next tick (RISA-5585).
 */
export function fileKept(kept: Kept[], door: StepDoor, say: Say) {
  let done = 0;
  while (done < kept.length && door.fileFinish(kept[done]!.topic, kept[done]!.text)) done++;
  if (done === 0) return;
  door.update((s) => void (s.finish = { ...s.finish, unfiled: kept.slice(done) }));
  say(
    `finish: filed the report kept of ${kept
      .slice(0, done)
      .map((k) => k.topic)
      .join(", ")}`,
  );
}

/** Returns whether it acted. Not while paused or draining. */
export const finishStep: Step<{ drain: Drain }> = {
  name: "finish",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { drain }, say) {
    if (drain.state !== "normal") return false;
    const reported = readState(facts.p.state).finish?.reported ?? [];
    const candidates = readFinish(facts, reported, say);
    if (facts.mode.dryRun) {
      sayWould(candidates, finishPick(candidates, { reported }), say);
      return false;
    }
    const again = (topic: string) => readOrWait(topic, (t) => decideAgain(facts, t, reported));
    const still = firstThatStands(candidates, { reported }, again, say);
    const door = stepDoor(facts);
    fileKept(readState(facts.p.state).finish?.unfiled ?? [], door, say);
    return actOnFinish(still, { candidates, reported }, door, say);
  },
};
