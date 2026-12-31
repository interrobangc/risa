// The asks as steps of the tick (RISA-5075), before the pick: the defaults that are due, the tidy, the questions
// no go-between relayed, and the answers to the dispatcher's own, each kept question's too.
import {
  ARCHIVE_DAYS,
  RELAY_MIN,
  REPORT_DAYS,
  fallbackPushes,
  getAsk,
  handToDispatcher,
  listAsks,
  settleDue,
  tidyAsks,
} from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import type { SharedBacklog } from "../config/shared-backlog.ts";
import { isLateCard } from "../planning/door.ts";
import { topicOfName } from "../roles/door.ts";
import { fromOrchestrator, isHeadless, whoIsLive } from "../sessions/door.ts";
import { doneTopicsFor } from "./facts.ts";
import { keepAnswerAction } from "./keep-alive.ts";
import { answerAction } from "./reopen-answer.ts";
import { backlog } from "./run.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** They write, and read the asks: not on a dry run, nor with the hub down. */
const onRealTick = ({ dryRun, hubDown }: Pick<Mode, "dryRun" | "hubDown">) => !dryRun && !hubDown;
const openAsks = ({ p }: Pick<StepFacts, "p">) => listAsks(p.asks, { owed: isLateCard });

/** A number knob from the environment: unset, not a number or negative, the default. */
const knob = (v: string | undefined, dflt: number) => {
  const n = Number(v);
  return v && n >= 0 ? n : dflt;
};
/** The relay's clock, the tidy's and the fallback's alike (RISA-3086). */
const relayMinOf = (env: NodeJS.ProcessEnv) => knob(env.RISA_ASK_RELAY_MIN, RELAY_MIN);

/** The due defaults first, so a question whose session died still settles and its reopened session finds the answer. */
export const dueDefaultsStep: Step<object, void> = {
  name: "due defaults",
  runs: onRealTick,
  fails: "ends",
  step(facts, _earlier, say) {
    const { p, g } = facts;
    let settled: Ask[] = [];
    try {
      settled = settleDue(p.asks, { now: g.facts.now });
    } catch (e) {
      say(`couldn't apply the due defaults (${wordsOf(e)})`);
    }
    for (const a of settled) say(`ask ${a.id} (${a.topic}) defaulted to "${a.answer}": no answer came`);
    if (settled.length) g.facts.asks = openAsks(facts);
  },
};

/**
 * The tidy (asks-relay-2): old reports and those on a done topic expire, unlisted asks move to the archive,
 * and a question overdue for its relay is marked needs-you.
 */
export const tidyAsksStep: Step<object, void> = {
  name: "asks",
  runs: onRealTick,
  fails: "said",
  step(facts, _earlier, say) {
    const { p, g, env } = facts;
    try {
      const { expired, archived } = tidyAsks(p.asks, {
        owed: isLateCard,
        fromOrchestrator,
        now: g.facts.now,
        doneTopics: doneTopicsFor(p.main, g.facts.rows, env),
        reportDays: knob(env.RISA_ASK_REPORT_DAYS, REPORT_DAYS),
        archiveDays: knob(env.RISA_ASK_ARCHIVE_DAYS, ARCHIVE_DAYS),
        relayMin: relayMinOf(env),
      });
      if (!expired.length && !archived.length) return;
      say(`asks: ${expired.length} reports expired, ${archived.length} archived`);
      g.facts.asks = openAsks(facts);
    } catch (e) {
      say(`couldn't tidy the asks (${wordsOf(e)})`);
    }
  },
};

/**
 * The go-between's fallback (asks-relay): a question it didn't relay in time, or whose go-between has gone,
 * from an asker that can't push it, goes back to the dispatcher; the push step sends it. In a project that shares
 * the main backlog chat (SHARED) that chat is the go-between: the hub is asked of it only when a question waits on it.
 */
export const fallbackStep: Step<{ shared: SharedBacklog | null }, void> = {
  name: "push",
  runs: onRealTick,
  fails: "said",
  step(facts, { shared }, say) {
    const { p, g, env, handed } = facts;
    const { records } = g;
    try {
      const sessions = records.map(({ name, record: r, live }) => {
        return { name, kind: r.kind, topic: r.topic, live, headless: isHeadless(r) };
      });
      const live = whoIsLive(records.map((r) => ({ name: r.name, kind: r.record.kind, live: r.live })));
      const relayMin = relayMinOf(env);
      const asks = openAsks(facts);
      const due = (goBetween: boolean) =>
        fallbackPushes(asks, { sessions, live: { ...live, goBetween } }, g.facts.now, { relayMin });
      let pushes = due(shared?.on ? false : live.goBetween);
      // Those of a chat that is gone; with it live, only the overdue ones.
      if (shared?.on && pushes.length && handed.mainChatLive(shared.main, { env })) pushes = due(true);
      for (const a of pushes)
        if (handToDispatcher(p.asks, a.id, { now: g.facts.now, lockWaitMs: 500 }).handed)
          say(`push: ${a.id} (${a.topic}) handed to the dispatcher: the backlog session didn't relay it`);
    } catch (e) {
      say(`push: couldn't hand over the unrelayed questions (${wordsOf(e)})`);
    }
  },
};

// ---- the answers to the dispatcher's own questions ------------------------------------

type Read = StepFacts["g"]["facts"];
/** A question about SESSION, answered, dismissed or gone (ASK null). */
type Settled = { session: string; id: string; topic: string; ask: Ask | null };

/** What an answered reopen question does, and its line: A null, it is gone. Pure. */
export function settledWords({ session, id, ask: a }: Settled): { reset: boolean; line: string } {
  if (a?.answeredAt && answerAction(a.answer) === "reset")
    return { reset: true, line: `ask ${id} answered "${a.answer}": ${session} may be reopened again` };
  const how = a?.answeredAt ? `answered "${a.answer}" (unclear)` : "dismissed";
  return { reset: false, line: a ? `ask ${id} ${how}: asking again` : `ask ${id} is gone: asking again` };
}

/**
 * Flags the topic hold on its answer, by HOLD (why it failed, or what the command said beside: the items waiting there that carry an order). A failure is retried next tick: the
 * answer and the count stay, and this tick's pick sees the ask as still open, so the topic is skipped.
 */
export function holdTopic(
  { id, topic, ask: a }: Settled & { ask: Ask },
  read: Pick<Read, "rows" | "asks">,
  hold: (topic: string) => { failed: string } | { lines: string[] },
  say: Say,
): boolean {
  const held = hold(topic);
  if ("failed" in held) {
    const { failed } = held;
    say(`ask ${id} answered "${a.answer}", but flagging ${topic} hold failed (retried next tick): ${failed}`);
    const open = { ...a, answeredAt: null, doneAt: null, defaulted: false };
    read.asks = [...read.asks.filter((x) => x.id !== id), open];
    return false;
  }
  say(`ask ${id} answered "${a.answer}": ${topic} flagged hold`);
  for (const line of held.lines) say(line);
  const row = read.rows.find((r) => r.topic === topic);
  if (row) row.flags = [...new Set([...(row.flags ?? []), "hold"])];
  return true;
}

/** Forgets the question about SESSION, and with a clear answer (COUNTS) what was counted against it. */
export function forgetAsked(session: string, counts: boolean, read: Read, door: Pick<StepDoor, "update">) {
  // A planner's count is its topic's (rules 2 and 6): the answer resets that too.
  const planTopic = topicOfName(session, "plan");
  door.update((s) => {
    delete s.asked?.[session];
    if (!counts) return;
    delete s.reopens?.[session];
    if (planTopic) delete s.planRestarts?.[planTopic];
    delete s.codexFailed?.[session];
  });
  if (!counts) return;
  delete read.reopens[session];
  if (read.codexFailed) delete read.codexFailed[session];
  if (planTopic && read.planRestarts) delete read.planRestarts[planTopic];
}

/** The answers to the dispatcher's own asks, from earlier ticks. */
export const answeredStep: Step<object, void> = {
  name: "answers",
  runs: onRealTick,
  fails: "ends",
  step(facts, _earlier, say) {
    const { p, g } = facts;
    const door = stepDoor(facts);
    const hold = (topic: string) => {
      const r = backlog(p.main, ["prd", "set", topic, "flags+=hold"]);
      return r.ok ? { lines: r.err.split("\n").filter((l) => l.trim()) } : { failed: r.err || r.out };
    };
    for (const [session, { id, topic }] of Object.entries(g.state.asked ?? {})) {
      const ask = getAsk(p.asks, id);
      if (ask && !ask.answeredAt && !ask.doneAt) continue;
      const one = { session, id, topic, ask };
      if (ask?.answeredAt && answerAction(ask.answer) === "hold") {
        if (holdTopic({ ...one, ask }, g.facts, hold, say)) forgetAsked(session, true, g.facts, door);
        continue;
      }
      const { reset, line } = settledWords(one);
      say(line);
      forgetAsked(session, reset, g.facts, door);
    }
  },
};

/** The answers to the keep-alive's own questions. */
export const keptAnswersStep: Step<object, void> = {
  name: "keep-alive answers",
  runs: onRealTick,
  fails: "ends",
  step(facts, _earlier, say) {
    const door = stepDoor(facts);
    for (const [kind, entry] of Object.entries(readState(facts.p.state).keepAlive ?? {})) {
      if (!entry.asked) continue;
      const { id } = entry.asked;
      const a = getAsk(facts.p.asks, id);
      if (a && !a.answeredAt && !a.doneAt) continue;
      const what = a?.answeredAt ? keepAnswerAction(a.answer) : null;
      door.update((s) => {
        const keep = (s.keepAlive ??= {});
        if (what === "open") delete keep[kind];
        else if (what === "stop")
          keep[kind] = { stopped: true, ...(entry.request ? { request: entry.request } : {}) };
        else if (keep[kind]) delete keep[kind].asked;
      });
      say(
        what === "open"
          ? `ask ${id} answered "${a?.answer}": ${kind} may be opened again`
          : what === "stop"
            ? `ask ${id} answered "${a?.answer}": ${kind} isn't kept alive until the dispatcher next starts`
            : `ask ${id} ${a?.answeredAt ? `answered "${a.answer}" (unclear)` : a ? "dismissed" : "is gone"}: asking again`,
      );
    }
  },
};
