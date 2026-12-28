// What a driver knows of each turn until it is told as over (companion.ts `turn-end`): the texts handed over ONCE that
// were given to it, which of them the thread took in, and its last answer. A text belongs to the turn it was steered
// into, or to the one started with it; its `userMessage` item, which names the text by the id it was sent with, says
// that it is in the thread, and in which turn. It counts as entered once that is in the conversation file too
// (`saved`), as the hub learns it from there: one whose line is lost is told as never entered.
import { saidHash } from "../said.ts";
import { messageIdOf } from "./files.ts";
import type { ItemCompletedNotification } from "./rpc.ts";
import { messageOf } from "./turns.ts";

/** A turn's end: its STATUS as Codex names it, its TEXTS, and its LAST answer's id (files.ts messageIdOf) and hash. */
export type TurnEnd = {
  turnId: string;
  status: string;
  texts: { id: string; entered: boolean }[];
  last: { id: string; said: string } | null;
};
type Turn = { texts: Map<string, boolean>; last: TurnEnd["last"] };

export interface TurnFacts {
  /** The text ID is about to be steered into TURNID. Its end isn't told before `steered`. */
  steer(id: string, turnId: string): void;
  /** The steer's outcome is in: REFUSED, the turn never had the text. */
  steered(id: string, turnId: string, refused: boolean): void;
  /** A turn is about to be started with the text ID; `started` once its outcome is in. */
  start(id: string): void;
  /** TURNID: the turn it began; null: none, as far as is known. */
  started(id: string, turnId: string | null): void;
  item(p: ItemCompletedNotification): void;
  /**
   * Whether the text ID, whose item came, is IN the launch's conversation file (or there is none): only then it has
   * entered. Its turn's end isn't told before this is known.
   */
  saved(id: string, isIn: boolean): void;
  /** Whether the text ID is in the thread, and its line still on its way to the file. */
  isSaving(id: string): boolean;
  /** TURNID is over. LATEST is the last turn the driver knew it had started. */
  completed(turnId: string, status: string, latest: string | null): void;
}

/** ENDED is told each turn's end, ENTERED each text that is in the thread. */
export function turnFacts(ended: (end: TurnEnd) => void, entered: (id: string) => void): TurnFacts {
  const turns = new Map<string, Turn>();
  const over = new Set<string>();
  /** The texts given and not in the thread, as far as is known. */
  const out = new Set<string>();
  let steering: string | null = null;
  let starting: string | null = null;
  /** The texts whose item came and whose line isn't in the file yet. */
  const saving = new Set<string>();
  /** The turns that are over and not told yet, with their status. */
  const closing = new Map<string, string>();
  const turn = (id: string): Turn => {
    const known = turns.get(id) ?? { texts: new Map(), last: null };
    turns.set(id, known);
    return known;
  };
  /** Tells TURNID's end, if it is over and nothing of its texts is still to come. */
  const end = (turnId: string) => {
    const status = closing.get(turnId);
    // A steer still out may yet be refused, and its text go into the next turn.
    if (status === undefined || steering === turnId) return;
    const { texts, last } = turn(turnId);
    if ([...texts.keys()].some((id) => saving.has(id))) return;
    closing.delete(turnId);
    turns.delete(turnId);
    over.add(turnId);
    ended({ turnId, status, texts: [...texts].map(([id, isIn]) => ({ id, entered: isIn })), last });
  };
  return {
    steer(id, turnId) {
      out.add(id);
      turn(turnId).texts.set(id, false);
      steering = turnId;
    },
    steered(id, turnId, refused) {
      steering = null;
      if (refused) turns.get(turnId)?.texts.delete(id);
      end(turnId);
    },
    start(id) {
      out.add(id);
      starting = id;
    },
    started(id, turnId) {
      starting = null;
      if (turnId === null || over.has(turnId)) return;
      const { texts } = turn(turnId);
      if (!texts.has(id)) texts.set(id, false);
    },
    item({ threadId, turnId, item }) {
      const message = messageOf(item);
      if (!message) return;
      if (message.role === "assistant") {
        if (message.text.trim())
          turn(turnId).last = {
            id: messageIdOf(threadId, turnId, item.id),
            said: saidHash(message.text),
          };
        return;
      }
      const id = (item as { clientId?: string | null }).clientId;
      if (!id || !out.delete(id)) return;
      for (const t of turns.values()) t.texts.delete(id);
      turn(turnId).texts.set(id, false);
      saving.add(id);
    },
    isSaving: (id) => saving.has(id),
    saved(id, isIn) {
      if (!saving.delete(id)) return;
      for (const [turnId, { texts }] of turns)
        if (texts.has(id)) {
          texts.set(id, isIn);
          if (isIn) entered(id);
          return end(turnId);
        }
    },
    completed(turnId, status, latest) {
      // The turn just started may be over before the answer that names it is read.
      if (starting && turnId !== latest && !turn(turnId).texts.has(starting))
        turn(turnId).texts.set(starting, false);
      closing.set(turnId, status);
      end(turnId);
    },
  };
}
