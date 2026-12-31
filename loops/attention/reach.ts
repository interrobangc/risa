// How an ask reaches the user: from who is there now, handed in (RelayFacts), which questions ring the phone,
// which asks are relayed and by whom, which are held first, and what is overdue. Pure: the marks each leaves
// on the ask are reach-marks.ts's, the words reach-text.ts's.
//
// A question rings (`push`) once the backlog session judged it `now`, whoever asked it and whether or not it was
// relayed, while nobody holds it and the user isn't typing to that session. One judged `later`, and one nobody
// judged, never rings. A console sends it, after its claim, whose SQL holds the same rule (hub-asks.ts).
//
// An ask's own field `push` says who tells the user of it: "go-between", a live go-between (or, first, its holder);
// null, nobody was live to, so the console shows it at once. An older release's "dispatcher" reads as one nobody
// relayed.
//
// An ask's `for` names who gets it before the user: "coordinator" (filed so for the dispatcher's stuck and
// context questions while a coordinator is live, or handed on by the tender) for coordinatorMin minutes from
// its filing or its hand-over, "tender" (filed so for a stall question while only a tender is live) for
// tenderMin minutes from its filing. A held one (heldFor) is in no relay and rings nothing,
// and its relay's clock starts as its window ends (relayFrom). Dropping `for` sends it on at once.
import { thisMachine } from "../store/live-backend.ts";
import { rankAsks } from "./ask-list.ts";
import type { AskFacts } from "./ask-list.ts";
import {
  BLOCKS,
  awaitsAnswer,
  needsUser,
  VERDICT_MIN,
  VERDICT_NOW_MIN,
  blocksOf,
  nowIso,
  openNotice,
  toldAt,
  verdictOf,
} from "./ask-record.ts";
import type { Ask } from "./ask-record.ts";

/** How long a go-between has to relay a question before it is overdue, in minutes. */
export const RELAY_MIN = 10;
/** How recently the user typed to the go-between to count as there, in minutes. */
export const IDLE_MIN = 10;
/** How long a stall question is held for a live tender, in minutes. */
export const TENDER_MIN = 30;
/**
 * How long a question is held for a live coordinator, in minutes: past its longest turns, as these questions are its
 * own and not the user's (RISA-5243); one that dies lets go at once.
 */
export const COORDINATOR_MIN = 60;
/** The session whose questions a live tender takes first: the dispatcher's stall session. */
export const TENDER_ASKER = "dispatch-stuck";
/** The sessions whose questions are a live coordinator's before anyone's: the stall and the context one. */
const COORDINATOR_ASKERS = [TENDER_ASKER, "dispatch-context"];
/** How old a report is when it is to be checked again before it is passed on, in ms. */
export const STALE_MS = 86_400_000;

/** Who is there to take an ask before the user. */
export type Live = { goBetween: boolean; tender: boolean; coordinator: boolean };

/** Who is there, as handed in: the ranking's facts, who takes an ask, and when the user last typed to the go-between. */
export type RelayFacts = AskFacts & { live: Live; promptAt?: string | null };

/** What filedReach asks of the asker and of who is there, each only when its answer decides. */
export type FilingFacts = {
  /** Whether a coordinator is live. */
  coordinator: () => boolean;
  /** Whether a tender is live. */
  tender: () => boolean;
  /** Whether a go-between is live, its wait running or between two. */
  attending: () => boolean;
};

/** How long each holder has a question, and the go-between's time to relay it, in minutes. */
export type Windows = { relayMin?: number; tenderMin?: number; coordinatorMin?: number };

/** The go-between's list (relayPlan): each question with what to do of it, each report maybe `stale`. */
export type RelayPlan = { questions: Ask[]; reports: Ask[] };

const MIN = 60_000;

/**
 * Whether a question is a coordinator's to settle (RISA-5231): the dispatcher's stuck or context one, never a
 * card, and never one about the coordinator's own session, whose name is then its topic.
 */
export const coordinatorsOwn = ({
  session = null,
  topic,
  card,
}: {
  session?: string | null;
  topic: string;
  card?: boolean;
}): boolean => COORDINATOR_ASKERS.includes(session ?? "") && topic !== "coordinator" && card !== true;

/**
 * An ask's `push` and `for` as SESSION files it on TOPIC; OPEN: a question the user is still to answer (no
 * report, none the skeptic decided). A live coordinator takes the dispatcher's stuck and context questions
 * first (coordinatorsOwn), else a live tender its stall ones, filed for the go-between, live or not, for when
 * the holder hands one over or its window ends. A live go-between takes every other
 * question; with none it is nobody's.
 */
export function filedReach(
  { open, session, topic }: { open: boolean; session: string | null; topic: string },
  { coordinator, tender, attending }: FilingFacts,
): { push: "go-between" | null; for?: "tender" | "coordinator" } {
  if (!open) return { push: null };
  if (coordinatorsOwn({ session, topic }) && coordinator()) return { push: "go-between", for: "coordinator" };
  if (session === TENDER_ASKER && tender()) return { push: "go-between", for: "tender" };
  return { push: attending() ? "go-between" : null };
}

/** The user is still to be told of it: a question awaiting an answer, or an open notice. */
export const awaitsUser = (ask: Ask): boolean => awaitsAnswer(ask) || openNotice(ask);

/** What of an ask says when it reaches the go-between. */
type Handled = { askedAt: string; for?: string | null; handedAt?: string };

/** When a coordinator's question was handed on; filed for it (no hand-over), when it was asked. */
const handedOn = (ask: Handled): number => {
  const at = Date.parse(ask.handedAt ?? "");
  return Number.isNaN(at) ? Date.parse(ask.askedAt) : at;
};

/** When a question reaches the go-between: as it was filed, or as its holder's window ends. */
export function relayFrom(
  ask: Handled,
  { tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN }: Windows = {},
): number {
  if (ask.for === "tender") return Date.parse(ask.askedAt) + tenderMin * MIN;
  if (ask.for === "coordinator") return handedOn(ask) + coordinatorMin * MIN;
  return Date.parse(ask.askedAt);
}

/**
 * When a question left to PUSH is shown to the user unjudged: once the go-between, from when it reaches it, had its
 * time to judge it (less for one that blocks now), else at once.
 */
export const showAtOf = (
  ask: Handled & { kind: string; blocks?: string | null; push?: string | null },
): string => {
  const min = blocksOf(ask) === "now" ? VERDICT_NOW_MIN : VERDICT_MIN;
  return nowIso(relayFrom(ask) + (ask.push === "go-between" ? min * MIN : 0));
};

/** Whether a question is held for the one it is `for`: they are live, and its window hasn't ended. */
export const heldFor = (
  ask: Ask,
  { live }: Pick<RelayFacts, "live">,
  now: number = Date.now(),
  windows: Windows = {},
): boolean =>
  ((ask.for === "tender" && live.tender) || (ask.for === "coordinator" && live.coordinator)) &&
  now < relayFrom(ask, windows);

/** Left with the go-between, or by an older release with the dispatcher: nobody relayed or pushed it. */
const withGoBetween = (ask: Ask): boolean =>
  awaitsUser(ask) &&
  (ask.push === "go-between" || ask.push === "dispatcher") &&
  !ask.relayedAt &&
  !ask.pushedAt;

/** Whether the go-between has had an ask for relayMin minutes, from when it reached it, and nobody told the user. */
export const relayOverdue = (ask: Ask, now: number = Date.now(), windows: Windows = {}): boolean =>
  withGoBetween(ask) && now - relayFrom(ask, windows) >= (windows.relayMin ?? RELAY_MIN) * MIN;

/** Whether the user, who last typed to the go-between at PROMPTAT, is still there. */
const userThere = (promptAt: string | null | undefined, now: number, idleMin: number): boolean => {
  const typed = Date.parse(promptAt ?? "");
  return !Number.isNaN(typed) && now - typed < idleMin * MIN;
};

/** Whether a report is over a day old. */
export const isStale = (ask: Ask, now: number): boolean => now - Date.parse(ask.askedAt) > STALE_MS;

/** Whether a question rings the user's phone now (this file's head); a console rings each once. */
function rings(
  ask: Ask,
  facts: Pick<RelayFacts, "live" | "promptAt">,
  now: number,
  { idleMin = IDLE_MIN, ...windows }: Windows & { idleMin?: number } = {},
): boolean {
  return (
    awaitsAnswer(ask) &&
    verdictOf(ask) === "now" &&
    !heldFor(ask, facts, now, windows) &&
    !userThere(facts.promptAt, now, idleMin)
  );
}

/**
 * The go-between's list: the questions not relayed and not held, ranked (another machine's as a live,
 * attended asker's), then the standing reports, oldest first. Each question has `needsUser` (its
 * needs-you mark), `push` (whether it rings the phone, idleMin minutes after the user last typed), and
 * its default's time as if told now, which is what relaying it stores.
 */
export function relayPlan(
  asks: Ask[],
  facts: RelayFacts,
  now: number = Date.now(),
  { machine = thisMachine(), ...times }: Windows & { idleMin?: number; machine?: string } = {},
): RelayPlan {
  const ranked = rankAsks(asks, facts, { machine });
  const questions = ranked
    .filter((a) => awaitsUser(a) && !a.relayedAt && !heldFor(a, facts, now, times))
    .map((filed) => {
      const a = toldAt(filed, now);
      return { ...a, needsUser: needsUser(a), push: rings(a, facts, now, times) };
    });
  const reports = ranked
    .filter((a) => a.kind === "report" && !a.doneAt && !openNotice(a))
    .map((a) => (isStale(a, now) ? { ...a, stale: true } : a));
  return { questions, reports };
}

/** Everyone there: another project's question held for its coordinator or tender is held until its time ends. */
export const ALL_THERE: Live = { goBetween: true, tender: true, coordinator: true };

/** One question before another across projects: by urgency, a notice last, then the older. */
const sooner = (x: Ask, y: Ask): boolean => {
  const order = (a: Ask) => (a.urgency ? BLOCKS.indexOf(a.urgency) : BLOCKS.length);
  return order(x) - order(y) < 0 || (order(x) === order(y) && Date.parse(x.askedAt) < Date.parse(y.askedAt));
};

/** The relay lists of several projects as one, each keeping its own order; one alone stays as it is. */
export function joinPlans([first, ...rest]: [RelayPlan, ...RelayPlan[]]): RelayPlan {
  return rest.reduce((all, plan) => {
    const [left, right] = [[...all.questions], [...plan.questions]];
    const questions: Ask[] = [];
    while (left.length && right.length)
      questions.push(sooner(right[0]!, left[0]!) ? right.shift()! : left.shift()!);
    const reports = [...all.reports, ...plan.reports].sort(
      (x, y) => Date.parse(x.askedAt) - Date.parse(y.askedAt),
    );
    return { questions: [...questions, ...left, ...right], reports };
  }, first);
}

/** An open question as the ranking judges it: how urgent, why, and whether it rings the phone now. */
export type RankedQuestion = { id: string; urgency: string; reasons: string[]; push: boolean };

/**
 * The questions awaiting an answer, in rankAsks' order, each with whether it rings, relayed or not. No report, no
 * notice.
 */
export function rankedQuestions(
  asks: Ask[],
  facts: RelayFacts,
  now: number = Date.now(),
  opts: Parameters<typeof relayPlan>[3] = {},
): RankedQuestion[] {
  return rankAsks(asks.filter(awaitsAnswer), facts, { machine: opts.machine }).map((a) => ({
    id: a.id,
    urgency: a.urgency,
    reasons: a.reasons,
    push: rings(a, facts, now, opts),
  }));
}
