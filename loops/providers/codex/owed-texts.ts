// The texts a turn was given and did nothing with, as its login was refused (RISA-6265): the next turn is told to go
// on with them. The driver tells which texts each turn got and how each turn ended; a once text (companion.ts) is none
// of these, as it is never handed over twice. One whose item came is in the thread, so it is pointed at, not said
// again; one whose item never came is said whole. They stay owed until a turn that was told of them ends well. Kept in
// the driver alone: once it is gone, the thread it resumes still holds those that are in it.

/** How what the next turn is told opens: words of the driver's own. */
export const OWED_OPENING = "An earlier turn of yours was cut off, as its Codex login was refused.";

/** How a turn ended: its login refused, another failure, or neither (completed, or interrupted by a stop). */
export type TurnOver = "refused" | "failed" | "done";

type Text = { text: string; isIn: boolean };
/** A text on its way or in a turn: OWN, null for one the driver made up, and the owed ones it told of. */
type Given = { own: string | null; told: Text[]; named: boolean; turn: string | null; isIn: boolean };

export interface OwedTexts {
  /** What a turn about to start is told first; null: nothing is owed. */
  opening(): string | null;
  /** A text is about to be sent under ID. OPENS: it starts with `opening`. NAMED: Codex is told the id, so its item bears it. */
  give(id: string, text: { own: string | null; opens: boolean; named: boolean }): void;
  /** It wasn't taken. */
  untaken(id: string): void;
  /** TURNID has it, over already or not. */
  inTurn(id: string, turnId: string): void;
  /** The item of the text ID came in TURNID: it is in the thread. An item with no id is of the first unnamed text there. */
  item(id: string | null, turnId: string): void;
  ended(turnId: string, how: TurnOver): void;
}

export function owedTexts(): OwedTexts {
  let owed: Text[] = [];
  const given = new Map<string, Given>();
  const over = new Map<string, TurnOver>();
  /** Does with ID's text what its turn's end asks, once both are known. */
  const settle = (id: string) => {
    const g = given.get(id);
    const how = g?.turn && over.get(g.turn);
    if (!g || !how) return;
    given.delete(id);
    if (how === "done") owed = owed.filter((t) => !g.told.includes(t));
    else if (g.isIn) for (const t of g.told) t.isIn = true;
    if (how === "refused" && g.own !== null) owed.push({ text: g.own, isIn: g.isIn });
  };
  return {
    opening() {
      if (!owed.length) return null;
      const whole = owed.filter((t) => !t.isIn).map((t) => t.text);
      const where = [
        ...(whole.length < owed.length ? ["the messages above"] : []),
        ...(whole.length ? ["what follows"] : []),
      ];
      const line = `${OWED_OPENING} Go on with what it was given and you haven't done yet: ${where.join(", and ")}.`;
      return [line, ...whole].join("\n\n");
    },
    give(id, { own, opens, named }) {
      given.set(id, { own, told: opens ? [...owed] : [], named, turn: null, isIn: false });
    },
    untaken: (id) => void given.delete(id),
    inTurn(id, turnId) {
      const g = given.get(id);
      if (g) g.turn = turnId;
      settle(id);
    },
    item(id, turnId) {
      const isIts = (g: Given) => !g.named && !g.isIn && (g.turn ?? turnId) === turnId;
      const g = id === null ? [...given.values()].find(isIts) : given.get(id);
      if (g) g.isIn = true;
    },
    ended(turnId, how) {
      over.set(turnId, how);
      for (const id of [...given.keys()]) settle(id);
    },
  };
}
