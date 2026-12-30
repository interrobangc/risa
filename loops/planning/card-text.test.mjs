// The card's text (card-text.ts): the section written, read back and replaced, a quoted one in a fence
// never taken for it, and where a field ends.
import { describe, expect, it } from "vitest";
import { cardAt, cardIn, cardSection, opensField, readCard, splitOutside, withCard } from "./card-text.ts";

const TEXT = `**Build:** the gate.

1. Mark the card.
2. Gate the finish.

**Won't do:** a fourth plan file.`;
const PRD = "# PRD: demo\n\n## Problem\n\nNo gate.\n\n## Decisions\n\n| a | b |\n";

describe("cardSection and readCard", () => {
  it("round-trip the id, the state and a multi-paragraph text with a numbered list", () => {
    const ask = { id: "a12", kind: "question", topic: "demo", text: TEXT, askedAt: "", answer: 'Go "now"' };
    const prd = `${PRD}\n${cardSection(ask)}\n## Later\n\nmore\n`;
    expect(readCard(prd)).toEqual({
      id: "a12",
      state: "answered",
      answer: 'Go "now"',
      read: null,
      acceptedBy: null,
      text: TEXT,
    });
    const acceptedBy = { project: "bakery", session: "taster" };
    expect(readCard(cardSection({ ...ask, acceptedBy }))).toMatchObject({ answer: 'Go "now"', acceptedBy });
    expect(readCard(cardSection({ ...ask, acceptedBy }, { read: 'yes, "now"' }))).toMatchObject({
      answer: 'Go "now"',
      read: 'yes, "now"',
      acceptedBy,
    });
    expect(readCard(`${PRD}\n${cardSection(ask, { unwaited: true })}`)).toEqual({
      id: "a12",
      state: "not waited",
      answer: null,
      read: null,
      acceptedBy: null,
      text: TEXT,
    });
    expect(readCard(PRD)).toBeNull();
  });

  it("skip a quoted card in a four-backtick fence holding a three-backtick block, reading and replacing only the real one", () => {
    const real = cardSection({ id: "a3", text: "The real card.", answer: "Go" });
    const quoted = cardSection({ id: "a1", text: "A quoted card.", answer: "Example" });
    const example = `${PRD}\n\`\`\`\`markdown\n\`\`\`sh\nrisa card demo\n\`\`\`\n\n${quoted}\`\`\`\`\n\n`;
    const prd = `${example}${real}\n## Later\n\nmore\n`;
    expect(readCard(prd)).toMatchObject({ id: "a3", text: "The real card." });
    expect(cardIn(prd)).toBe(real);
    const next = cardSection({ id: "a4", text: "The new card.", answer: "Go" });
    expect(withCard(prd, next)).toBe(`${example}${next}\n## Later\n\nmore\n`);
  });

  it("skip a quoted card in a tilde fence that a backtick line doesn't close", () => {
    const real = cardSection({ id: "a3", text: "The real card.", answer: "Go" });
    const quoted = cardSection({ id: "a1", text: "A quoted card.", answer: "Example" });
    const prd = `${PRD}\n~~~\n\`\`\`\n${quoted}~~~\n\n${real}`;
    expect(readCard(prd)).toMatchObject({ id: "a3" });
    expect(cardIn(`${PRD}\n~~~\n\`\`\`\n${quoted}`)).toBeNull();
  });

  it("append to a PRD with none, and give nothing for a section not in their shape", () => {
    const section = cardSection({ id: "a3", text: TEXT, answer: "Go" });
    expect(withCard(PRD, section)).toBe(`${PRD}\n${section}`);
    const byHand = `${PRD}\n## Card\n\nBuild the gate.\n`;
    expect(readCard(byHand)).toBeNull();
    expect(cardIn(byHand)).toBe("## Card\n\nBuild the gate.\n");
  });
});

describe("cardAt", () => {
  it("gives the section's lines, its heading first, past inline code that opens a line", () => {
    const prd = "# P\n\n```a``` is inline\n\n## Card\n\nx\n\n## After\n";
    expect(cardAt(prd)).toEqual({ start: 4, end: 8 });
    expect(cardAt("# P\n")).toBeNull();
  });
});

describe("a card's fields", () => {
  it("end where the next one opens, marked, bulleted or with a note in parentheses", () => {
    for (const line of ["Won't do: x", "**Risky part:** x", "- Later, if you want it (lamp-2, held): x"])
      expect(opensField(line), line).toBe(true);
    for (const line of ["the problem: x", "Problems are few", "1. Mark the card."])
      expect(opensField(line), line).toBe(false);
  });

  it("split at each semicolon outside parentheses", () => {
    expect(splitOutside("a; b (c; d); e")).toEqual(["a", " b (c; d)", " e"]);
  });
});
