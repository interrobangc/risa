// What the answer to a topic's card means once its plan has finished. The ask is attention's; this reads
// the fields it is handed.

/** The fields of an ask read here. */
type CardSeen = {
  card?: boolean;
  planned?: unknown;
  answer?: string | null;
  answeredAt?: string | null;
  doneAt?: string | null;
  [field: string]: unknown;
};

/** The card's answer that keeps a finished plan standing: the one late answer that holds nothing. */
export const AS_CARDED = "Build it as carded";
/** The card's options that build it: all a session named for it may answer while the user is away. */
export const CARD_BUILDS = [AS_CARDED, "Build it without the added parts"] as const;

/**
 * A late card: a card stamped `planned` (its plan finished unwaited), since answered with
 * anything but exactly AS_CARDED, and not dismissed: still owed a look, so it
 * stays listed and holds its topic's row from starting.
 */
export const isLateCard = (ask: CardSeen): boolean =>
  ask.card === true &&
  ask.planned != null &&
  !!ask.answeredAt &&
  !ask.doneAt &&
  String(ask.answer ?? "").trim() !== AS_CARDED;
