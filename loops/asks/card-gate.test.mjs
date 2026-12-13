// The card gate's quote check (card-gate.mjs verifyCard) against a PRD as the save formats it:
// Prettier rewrites `land-*, pr-*` in the quote as `land-_, pr-_` (RISA-3160).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { formatted } from "../../backlog/plan-copy.mjs";
import { answerAsk, createAsk } from "./asks.mjs";
import { verifyCard } from "./card-gate.mjs";
import { cardFormatPath } from "../landing/plan-finish.ts";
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

describe("verifyCard's formatter (RISA-3168) and land's format path (RISA-3167)", () => {
  it("names Prettier when the quote differs and it couldn't run; else the old reason; passes on a match", () => {
    const prd = saved();
    const none = verifyCard(prd, { dir, topic: "demo", format: () => null });
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("Prettier");
    const other = verifyCard(prd, { dir, topic: "demo", format: (md) => md.replace("skips", "keeps") });
    expect(other.ok).toBe(false);
    expect(/** @type {any} */ (other).reason).not.toContain("Prettier");
    expect(verifyCard(prd, { dir, topic: "demo", format }).ok).toBe(true);
  });

  it("passes a quote formatted at the worktree copy's path when the project ignores the store-less fallback's", () => {
    // The project ignores root Markdown, where land formatted before (`demo-prd.md`).
    writeFileSync(join(root, ".prettierignore"), "/*.md\n");
    mkdirSync(join(root, "plans"));
    const prd = saved();
    const config = { paths: { plans: "plans" } };
    writeFileSync(join(root, "plans/demo-prd.md"), prd);
    const at = (/** @type {string} */ path) => (/** @type {string} */ md) => formatted(root, path, md);
    expect(verifyCard(prd, { dir, topic: "demo", format: at("demo-prd.md") }).ok).toBe(false);
    const path = cardFormatPath(config, root, "demo");
    expect(verifyCard(prd, { dir, topic: "demo", format: at(path) }).ok).toBe(true);
  });
});
