// How an answer to an ask is taken while away mode is on (RISA-5788), for every command that gives one: `risa answer`,
// `risa card --answered` and `risa fleet answer`. Who gives it is found first: with no session it is the user's own,
// and the hub isn't asked. What a session may answer of a card is sessions' rule (cardAnswer).
import { CARD_BUILDS } from "../planning/door.ts";
import { awayNow, callingSession, cardAnswer } from "../sessions/door.ts";
import type { ProjectSession } from "../sessions/door.ts";

/** An answer refused, in words for the caller: nothing was answered. */
export class AwayRefusal extends Error {}

/** What an ask keeps of who answered it while away mode was on; neither: the user, or it is off. */
export type AwayMarks = { acceptedBy?: ProjectSession; awayBy?: ProjectSession };

/**
 * The marks of ANSWER (an option's own words, not its number) to an ask, given from MAIN, PROJECT's checkout. CARD:
 * whether the ask is one; null: unknown, an older release's digest, which the project's own dispatcher judges again.
 * Throws an AwayRefusal when the card isn't the caller's to answer.
 */
export function awayMarks({
  main,
  env,
  project,
  card,
  answer,
}: {
  main: string;
  env: NodeJS.ProcessEnv;
  /** Asked only of a session's answer while away mode is on; null outside a project. */
  project: () => string | null;
  card: boolean | null;
  answer: string;
}): AwayMarks {
  let session: string | null;
  let unknown: unknown = null;
  try {
    session = callingSession(main, env)?.name ?? null;
    if (session === null) return {};
  } catch (e) {
    session = null;
    unknown = e;
  }
  const { row: away } = awayNow({ env });
  if (!away?.on) return {};
  if (session === null)
    throw new AwayRefusal(
      `away mode is on, and who answers can't be told (${unknown instanceof Error ? unknown.message : String(unknown)}): nothing was answered`,
    );
  const caller = { project: project() ?? "?", session };
  if (card === false) return { awayBy: caller };
  const taken = cardAnswer({ away, caller, answer, builds: CARD_BUILDS });
  if (taken.as === "accepted") return { acceptedBy: taken.by };
  if (card && taken.as === "refused") throw new AwayRefusal(taken.why);
  return { awayBy: caller };
}
