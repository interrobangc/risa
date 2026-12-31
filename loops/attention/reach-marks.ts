// The marks an ask carries of how it reached the user (reach.ts), each written under the ask's lock and
// only while it still holds, so a relay and an answer racing for one ask leave one word of it.
import { AskError, awaitsAnswer, markNeedsUser, nowIso, toldAt } from "./ask-record.ts";
import type { Ask, Verdict } from "./ask-record.ts";
import { changeAsk } from "./asks.ts";
import { askNamed } from "./asks-store.ts";
import type { AsksAt } from "./asks-store.ts";
import { coordinatorsOwn, showAtOf } from "./reach.ts";

/** A mark's options: when (ms), and how long to wait for the ask's lock. */
type MarkOpts = { now?: number; lockWaitMs?: number };
/** What a hand-over gives: whether it was made, and the ask as it stands. */
type Handed = { handed: boolean; ask: Ask };

/** The user is told of an ask at AT: its first telling moves its default, a notice is done, a question needs them. */
const told = (a: Ask, at: number): Ask => ({
  ...toldAt(a, at),
  ...(a.kind === "question" ? markNeedsUser(a, at) : {}),
  ...(a.kind === "report" && a.notice === true && !a.doneAt ? { doneAt: nowIso(at) } : {}),
});

/**
 * Record that the go-between relayed an ask, and pushed it too when PUSHED (a session on an older prompt); the first time of each stands. Returns
 * the ask. A report that is no notice is refused: nobody relays one.
 */
export function markRelayed(
  at: AsksAt,
  id: string,
  { pushed = false, now = Date.now(), lockWaitMs }: MarkOpts & { pushed?: boolean } = {},
): Ask {
  return changeAsk(
    at,
    id,
    (a) => {
      if (a.kind !== "question" && a.notice !== true)
        throw new AskError(`${askNamed(at, id)} is a report: there's nothing to relay`);
      return {
        ...told(a, now),
        relayedAt: a.relayedAt ?? nowIso(now),
        ...(pushed && !a.pushedAt ? { pushedAt: nowIso(now) } : {}),
      };
    },
    lockWaitMs,
  ).ask;
}

/**
 * Records the backlog session's VERDICT on an open question, a card too; the newest counts, and one given again keeps
 * its time. It changes neither whose the question is nor whether it was relayed.
 */
export function setVerdict(
  at: AsksAt,
  id: string,
  verdict: Verdict,
  { now = Date.now(), lockWaitMs }: MarkOpts = {},
): Ask {
  return changeAsk(
    at,
    id,
    (a) => {
      if (!awaitsAnswer(a))
        throw new AskError(`${askNamed(at, id)} awaits no answer: there's nothing to judge`);
      return a.verdict === verdict ? null : { ...a, verdict, verdictAt: nowIso(now) };
    },
    lockWaitMs,
  ).ask;
}

/** ASK, a question, with the time it is shown unjudged counted anew. */
const counted = (ask: Ask): Ask => ({ ...ask, showAt: showAtOf(ask) });

/** Hand a question the tender holds to the coordinator, its window from now; never one about the coordinator itself. */
export function handToCoordinator(
  at: AsksAt,
  id: string,
  { now = Date.now(), lockWaitMs }: MarkOpts = {},
): Handed {
  const { written, ask } = changeAsk(
    at,
    id,
    (a) =>
      awaitsAnswer(a) && a.for === "tender" && coordinatorsOwn(a)
        ? counted({ ...a, for: "coordinator", handedAt: nowIso(now) })
        : null,
    lockWaitMs,
  );
  return { handed: written, ask };
}

/** Hand a question held for either to the user: it is for nobody first, so the next relay takes it. */
export function handToUser(at: AsksAt, id: string, { now = Date.now(), lockWaitMs }: MarkOpts = {}): Handed {
  const { written, ask } = changeAsk(
    at,
    id,
    (a) => {
      if (!awaitsAnswer(a) || a.for == null) return null;
      const { for: _gone, ...rest } = a;
      return {
        ...rest,
        ...markNeedsUser(a, now),
        showAt: showAtOf({ ...a, askedAt: nowIso(now), for: undefined }),
      };
    },
    lockWaitMs,
  );
  return { handed: written, ask };
}
