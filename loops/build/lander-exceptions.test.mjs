// exceptionBrief (lander-exceptions.ts): the land-refused brief renders whole through
// prompt-text.ts, ending with the exception-end part and leaving no mark unfilled.
import { describe, expect, it } from "vitest";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { exceptionBrief } from "./lander-exceptions.ts";

describe("exceptionBrief", () => {
  it("renders land-refused whole, ending with exception-end", () => {
    const brief = exceptionBrief("land-refused");
    const end = fragmentText("exception-end", wordsAt(new URL("./words.md", import.meta.url)), {
      values: new Map(),
      on: new Set(),
    });
    expect(brief.trim().length).toBeGreaterThan(0);
    expect(brief.trimEnd().endsWith(end.trim())).toBe(true);
    expect(brief).not.toContain("{{");
  });
});
