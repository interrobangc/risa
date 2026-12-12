// The card gate's quote check (card-gate.mjs verifyCard) against a PRD as the save formats it:
// Prettier rewrites `land-*, pr-*` in the quote as `land-_, pr-_` (RISA-3160).
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { formatted } from "../../backlog/plan-copy.mjs";
import { answerAsk, createAsk } from "../asks.mjs";
import { verifyCard } from "./card-gate.mjs";
import { cardSection } from "./card-section.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-11-20T09:00:00Z");
const TEXT = "**Build:** the sweep skips land-*, pr-* branches.\n\n**Won't do:** a new flag.";
const PRD = "# PRD: demo\n\n## Problem\n\nNo sweep.\n\n";

let root, dir;
beforeEach(() => {
  root = testTempDir("card-gate-test-");
  dir = join(root, "asks");
});

const format = (/** @type {string} */ md) => formatted(root, "plans/demo-prd.md", md);

/** An answered card with TEXT, and a PRD quoting QUOTE, as Prettier formats it. */
function saved(quote = TEXT) {
  const ask = createAsk(dir, { kind: "question", topic: "demo", text: TEXT, card: true, now: T0 });
  answerAsk(dir, ask.id, "Go", { now: T0 + 60_000 });
  const prd = format(PRD + cardSection({ id: ask.id, text: quote, answer: "Go" }));
  expect(prd).not.toBeNull();
  return /** @type {string} */ (prd);
}

describe("verifyCard on a PRD Prettier formatted", () => {
  it("passes a quote whose land-*, pr-* Prettier saved as land-_, pr-_", () => {
    const prd = saved();
    expect(prd).toContain("land-_, pr-_");
    expect(verifyCard(prd, { dir, topic: "demo" }).ok).toBe(false);
    expect(verifyCard(prd, { dir, topic: "demo", format }).ok).toBe(true);
  });

  it("still refuses a quote whose words differ from the ask's", () => {
    const prd = saved(TEXT.replace("skips", "keeps"));
    const v = verifyCard(prd, { dir, topic: "demo", format });
    expect(v.ok).toBe(false);
  });
});
