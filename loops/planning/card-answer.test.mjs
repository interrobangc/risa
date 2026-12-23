// What a card's late answer means (card-answer.ts), over plain fields.
import { describe, expect, it } from "vitest";
import { AS_CARDED, isLateCard } from "./card-answer.ts";

const late = {
  card: true,
  planned: "2026-12-22T09:00:00.000Z",
  answer: "Drop it",
  answeredAt: "2026-12-22T10:00:00.000Z",
};

describe("a late card", () => {
  it("is a planned card answered with anything but exactly as carded, and not dismissed", () => {
    expect(isLateCard(late)).toBe(true);
    expect(isLateCard({ ...late, answer: `${AS_CARDED}, but smaller` })).toBe(true);
  });

  it("is none once dismissed, answered as carded, unanswered, not planned, or no card", () => {
    for (const other of [
      { doneAt: "2026-12-22T11:00:00.000Z" },
      { answer: AS_CARDED },
      { answer: ` ${AS_CARDED}\n` },
      { answer: null, answeredAt: null },
      { planned: null },
      { card: false },
    ])
      expect(isLateCard({ ...late, ...other }), JSON.stringify(other)).toBe(false);
  });
});
