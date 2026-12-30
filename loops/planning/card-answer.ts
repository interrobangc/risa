// What the answer to a topic's card means once its plan has finished. The ask is attention's; this reads
// the fields it is handed.

import { oneLine } from "./card-text.ts";

/** The fields of an ask read here. */
type CardSeen = {
  card?: boolean;
  planned?: unknown;
  answer?: string | null;
  /** What the user said, where a session gave the answer for them (`risa answer --said`). */
  said?: string;
  options?: string[];
  answeredAt?: string | null;
  doneAt?: string | null;
  [field: string]: unknown;
};

/** The card's answer that keeps a finished plan standing: the one late answer that holds nothing. */
export const AS_CARDED = "Build it as carded";
/** The card's options that build it: all a session named for it may answer while the user is away. */
export const CARD_BUILDS = [AS_CARDED, "Build it without the added parts"] as const;

/** An answer's words without the number its option was listed under ("3. Steer: smaller", RISA-3263). */
export const unnumbered = (answer: unknown) =>
  String(answer ?? "")
    .trim()
    .replace(/^\d+[.):]\s*/, "");

/** WORDS as they are compared with an option's: no number, case or closing full stop. */
const plain = (words: unknown) => oneLine(unnumbered(words)).replace(/\.$/, "").toLowerCase();
const BUILDS = CARD_BUILDS.map(plain);

/** Whether SAID picks ANSWER, an option that builds the card, and says no more: its words, or its number among OPTIONS. */
const picks = (said: string, answer: unknown, options: string[]) =>
  plain(said) === plain(answer) ||
  (/^\d+\.?$/.test(said.trim()) && plain(options[Number.parseInt(said, 10) - 1]) === plain(answer));

/**
 * The words on ASK that are to be read, whole and on one line, or null where it was only answered with an option that
 * builds the card: what the user said to the session that answered for them, else the answer. A question that is no
 * card has options of its own, and none is known here to be a yes ("Release it", "Wait"): each is to be read.
 */
export function ownWords(ask: CardSeen): string | null {
  if (!BUILDS.includes(plain(ask.answer))) return oneLine(ask.said || (ask.answer ?? ""));
  return ask.said && !picks(ask.said, ask.answer, ask.options ?? []) ? oneLine(ask.said) : null;
}

/** Whether an answered ASK keeps a finished plan standing: AS_CARDED, with no words of the user's own beside it. */
export const stands = (ask: CardSeen): boolean =>
  !!ask.answeredAt && String(ask.answer ?? "").trim() === AS_CARDED && ownWords(ask) === null;

/**
 * A late card: a card stamped `planned` (its plan finished unwaited), since answered with
 * anything but exactly AS_CARDED (`stands`), and not dismissed: still owed a look, so it
 * stays listed and holds its topic's row from starting.
 */
export const isLateCard = (ask: CardSeen): boolean =>
  ask.card === true && ask.planned != null && !!ask.answeredAt && !ask.doneAt && !stands(ask);
