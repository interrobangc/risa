// The finish of a landed topic as two steps of the tick (RISA-5075). The first, before the resume and the pick, reads
// each landed topic's facts and finish.ts decides, so that a topic git gives no answer on there is unread to both
// (RISA-5617). The second, after the pick, finishes one topic a tick: its sessions are ended and its worktree
// removed, or why not is reported, through the step's door.
import { slotNames } from "../build/door.ts";
import { branchKinds } from "../config/config.ts";
import { doneFlags, landedTopics, landedWithCode } from "../landing/door.ts";
import { kindOfName } from "../roles/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { liveState, readRecord } from "../sessions/door.ts";
import type { LiveState } from "../sessions/door.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { readBacklogOf } from "./facts.ts";
import { GitUnread, gatherFinish, waitUnread } from "./finish-facts.ts";
import { dueUnfiled, fileKept } from "./finish-unfiled.ts";
import { failedKey, finishDecision, finishPick } from "./finish.ts";
import type { FinishDecision } from "./finish.ts";
import { noteUnread } from "./landed-now.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";
import { storeNow, topicItemsNow } from "./topic-items.ts";
import { runLimit, tickBounds, topicLimit } from "./worktrees.ts";

type Row = { topic: string; flags: string[] };
/** A landed topic: its branch's tip, its worktree's name and what is decided for it. */
export type Candidate = {
  topic: string;
  tip?: string | null;
  name: string;
  decision: FinishDecision | null;
};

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
  const items = topicItemsNow(p.main, handed);
  // One git gives no answer on waits, alone; where they all rest on that, one line says so (RISA-5617).
  // One the tick's facts have as unread isn't asked again. What fails here is added, for the pick.
  const seen = (g.facts.landedUnread ??= { topics: {}, asked: [] });
  const unread = seen.topics;
  // The resume and the pick wait for this read: a topic's git calls get its share, and all of them, whichever part
  // of the read they are, the tick's limit (RISA-5694).
  const until = Date.now() + runLimit();
  const left = () => Math.max(0, until - Date.now());
  const boundsOn = (asked: string[]) =>
    tickBounds((why, topic) => noteUnread(seen, why, topic ? [topic] : asked, !topic), left());
  if (seen.all) noteUnread(seen, seen.all, topics, true);
  const asked = topics.filter((t) => !unread[t]);
  seen.asked.push(...asked);
  const plain = landedTopics(p.main, asked, trunk, { rows, items, bounds: boundsOn(asked) });
  const rest = asked.filter((t) => !plain[t] && !unread[t]);
  const code = landedWithCode(p.main, rest, trunk, boundsOn(rest));
  const landed = topics.filter((t) => plain[t] || code[t] || unread[t]);
  const quiet = () => {};
  // A dry run says every wait itself (sayWould).
  const tell = mode.dryRun ? quiet : say;
  const { all } = seen;
  if (all) tell(`finish: which topics have landed can't be read: ${all}`);
  // Only gatherFinish reads the table, so ps runs only when a landed topic needs it (RISA-3677).
  let table: ReturnType<typeof g.processes> | undefined;
  let noTable = "";
  if (landed.some((t) => !unread[t]))
    try {
      table = g.processes();
    } catch (e) {
      // Read again for each topic, a hung ps would take its limit as many times.
      noTable = `the process list couldn't be read: ${messageOf(e).split("\n")[0]}`;
    }
  const read = (topic: string) => {
    const why = unread[topic] ?? noTable;
    if (why) throw new GitUnread(why);
    const limit = Math.min(topicLimit(), left());
    const { main } = p;
    const facts = gatherFinish(topic, { main, env, now: g.facts.now, reported, rows, items, table, limit });
    const name = facts.worktree?.name ?? topic;
    return { topic, tip: facts.tip, name, decision: decisionOn(facts, p.sessions) };
  };
  const note = (topic: string, why: string) => {
    if (!noTable && !unread[topic]) noteUnread(seen, why, [topic], false);
  };
  const found = new Map(
    fromAnywhere(landed).map((topic) => [
      topic,
      readOrWait(topic, read, all && unread[topic] ? quiet : tell, note),
    ]),
  );
  return landed.flatMap((topic) => found.get(topic) ?? []);
}

/** TOPICS from any one of them on (AT: 0 to 1), each once: where those read first use up the time, the next tick starts elsewhere. */
export function fromAnywhere(topics: string[], at = Math.random()): string[] {
  const first = Math.floor(at * topics.length);
  return [...topics.slice(first), ...topics.slice(0, first)];
}

/** TOPIC as READ finds it; one git gives no answer on waits, said and given to NOTE, and the others go on (RISA-5585). */
export function readOrWait<T extends Candidate | null>(
  topic: string,
  read: (topic: string) => T,
  say: Say = () => {},
  note: (topic: string, why: string) => void = () => {},
): T | Candidate {
  try {
    return read(topic);
  } catch (e) {
    const decision = waitUnread(topic, e);
    note(topic, messageOf(e));
    say(`finish: ${topic} waits (${decision.why})`);
    return { topic, name: topic, decision };
  }
}

/** What finishing C does, as one value; null: it is no act. */
const actOf = (c: Candidate | null) =>
  c?.decision?.kind === "act" ? JSON.stringify([c.topic, c.name, c.decision.judged]) : null;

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
  const { rows } = readBacklogOf(p.main, { open: true, ...handed });
  const items = topicItemsNow(p.main, handed);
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
 * longer among CANDIDATES is spent, the topic finished or moved on. Returns whether it acted.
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
  const d = picked?.decision;
  if (picked && d) {
    const did = door.finish(d, picked.name, picked.tip);
    if (d.kind === "report" && did.filed) filed.push(d.key);
    if (d.kind === "act" && !did.ok) filed.push(failedKey(d.topic, picked.tip));
    const [first, ...rest] = (did.report ?? "").split("\n");
    say(
      `finish: ${first}${did.filed || did.kept ? "" : ` (its report wasn't filed${d.kind === "act" ? ", and is kept to try again" : ""})`}`,
    );
    for (const l of rest) say(`  ${l}`);
  }
  if (filed.length || kept.length !== reported.length)
    door.update((s) => {
      s.finish = { ...s.finish, reported: [...new Set([...kept, ...filed])] };
    });
  return picked !== null;
}

/** Finishes the first of CANDIDATES that NEXT gives, and the one after a report that couldn't be filed, or a topic kept for a session that came up there: it is tried again next tick, and holds up none behind it (RISA-5585). Returns whether it acted. */
export function finishFirst(
  next: (left: Candidate[]) => Candidate | null,
  { candidates, reported }: { candidates: Candidate[]; reported: string[] },
  door: StepDoor,
  say: Say,
): boolean {
  let left = candidates;
  for (;;) {
    const picked = next(left);
    let again = false;
    const finish: StepDoor["finish"] = (...of) => {
      const did = door.finish(...of);
      again = did.kept || (of[0].kind === "report" && !did.filed);
      return did;
    };
    const acted = actOnFinish(picked, { candidates, reported }, { ...door, finish }, say);
    if (!picked || !again) return acted || left !== candidates;
    left = left.slice(left.findIndex((c) => c.topic === picked.topic) + 1);
  }
}

/** Before the pick: the landed topics with something left, each decided. None while draining. */
export const finishReadStep: Step<{ drain: Drain }, Candidate[]> = {
  name: "finish",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step: (facts, { drain }, say) =>
    drain.state === "normal" ? readFinish(facts, readState(facts.p.state).finish?.reported ?? [], say) : [],
};

/** Finishes one of CANDIDATES (finishReadStep's). Returns whether it acted. Not while paused or draining. */
export const finishStep: Step<{ drain: Drain; candidates: Candidate[] }> = {
  name: "finish",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { drain, candidates }, say) {
    if (drain.state !== "normal") return false;
    const reported = readState(facts.p.state).finish?.reported ?? [];
    if (facts.mode.dryRun) {
      sayWould(candidates, finishPick(candidates, { reported }), say);
      return false;
    }
    // One this look can't read waits, said, and stays landed to this tick: the facts read that it is, and what the
    // pick made of it stands. The next tick asks again.
    const again = (topic: string) => readOrWait(topic, (t) => decideAgain(facts, t, reported));
    const next = (left: Candidate[]) => firstThatStands(left, { reported }, again, say);
    return finishFirst(next, { candidates, reported }, stepDoor(facts), say);
  },
};

/** Files one report an earlier finish couldn't (finish-unfiled.ts, RISA-5675). */
export const unfiledStep: Step<object, void> = {
  name: "finish",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step({ p, env, mode }, _, say) {
    if (mode.dryRun) {
      for (const file of dueUnfiled(p.loops, Date.now()).slice(0, 1))
        say(`finish: would file a report kept in ${file}`);
      return;
    }
    const did = fileKept(p.loops, { main: p.main, env, asks: p.asks });
    if (did?.failed != null)
      say(`finish: ${did.topic}'s report still can't be filed, kept in ${did.file}: ${did.failed}`);
    else if (did) say(`finish: filed ${did.topic}'s report, kept since it couldn't be`);
  },
};
