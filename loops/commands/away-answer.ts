// How an answer to an ask is taken while away mode is on (RISA-5788), for every command that gives one: `risa answer`,
// `risa card --answered` and `risa fleet answer`. Who gives it is found first: with no session it is the user's own,
// and the hub isn't asked. A lead answers no card, away mode on or off. What a session may answer of a card is sessions' rule (cardAnswer).
import { ConfigError, configIn, storeNameOf } from "../config/config.ts";
import { CARD_BUILDS } from "../planning/door.ts";
import { areaOf, awayNow, bringsTheirWords, callingSession, cardAnswer, isLead } from "../sessions/door.ts";
import type { Calling, ProjectSession } from "../sessions/door.ts";
import { configAt } from "./fleet-view.ts";

/** An answer refused, in words for the caller: nothing was answered. */
export class AwayRefusal extends Error {}

/** What an ask keeps of who answered it while away mode was on; neither: the user, or it is off. */
export type AwayMarks = { acceptedBy?: ProjectSession; awayBy?: ProjectSession };

/** MAIN's project by its own config; null outside one. */
export function projectOf(main: string, env: NodeJS.ProcessEnv): string | null {
  if (!configIn(main)) return null;
  try {
    return storeNameOf(configAt(main, env));
  } catch (e) {
    if (e instanceof ConfigError) return null;
    throw e;
  }
}

/**
 * The marks of ANSWER (an option's own words, not its number) to an ask, given from MAIN, whichever project's checkout
 * it is: the caller is a session of its own project. CARD: whether the ask is one; null: it can't be told, and no
 * session answers it. SAID: the user's own words were given with it (--said). Throws an AwayRefusal when the ask isn't the caller's to answer.
 */
export function awayMarks({
  main,
  env,
  card,
  answer,
  said = false,
}: {
  main: string;
  env: NodeJS.ProcessEnv;
  card: boolean | null;
  answer: string;
  said?: boolean;
}): AwayMarks {
  let session: Calling | null = null;
  let unknown: unknown = null;
  try {
    session = callingSession(main, env);
    if (session === null) return {};
  } catch (e) {
    unknown = e;
  }
  // Away mode on or off: a card is the user's yes to work, which a lead is never to give itself (RISA-1427).
  // By its name too: it may run before its record is written, or its launch may not be found.
  const name = session?.name ?? env.RISA_SESSION_NAME ?? "";
  if ((isLead(session) || areaOf(name) !== null) && card !== false)
    throw new AwayRefusal(
      `${name} is a lead, which never answers a card${card === null ? ", and whether this is one can't be told" : ""}: it is the user's, asked through the backlog session`,
    );
  const { row: away } = awayNow({ env });
  if (!away?.on) return {};
  if (session === null)
    throw new AwayRefusal(
      `away mode is on, and who answers can't be told (${unknown instanceof Error ? unknown.message : String(unknown)}): nothing was answered`,
    );
  if (card === null)
    throw new AwayRefusal(
      "away mode is on, and whether this is a card can't be told (its project's release is older): it waits for the user",
    );
  const project = session.main && projectOf(session.main, env);
  const caller = { project: project || "?", session: session.name };
  if (!card) return { awayBy: caller };
  const theirs = said && bringsTheirWords(session);
  const taken = cardAnswer({ away, caller, answer, builds: CARD_BUILDS, theirs });
  if (taken.as === "refused") throw new AwayRefusal(taken.why);
  return taken.as === "accepted" ? { acceptedBy: taken.by } : {};
}
