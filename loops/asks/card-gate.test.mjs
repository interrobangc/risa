// The card gate's quote check (card-gate.mjs verifyCard) against a PRD as the save formats it:
// Prettier rewrites `land-*, pr-*` in the quote as `land-_, pr-_` (RISA-3160). stampCard's
// late cards: those listed before its stamp (RISA-2132).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { formatted } from "../../backlog/plan-copy.mjs";
import { AS_CARDED, answerAsk, createAsk, getAsk, isLateCard } from "./asks.mjs";
import { stampCard, verifyCard } from "./card-gate.mjs";
import { cardFormatPath } from "../landing/plan-finish.ts";
import { cardSection } from "./card-section.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

// A hook run once a change to its card id has written it with `planned`: the gap between
// stampCard's stamp and its dismiss loop, made real (RISA-2132).
const gap = vi.hoisted(() => ({ /** @type {{ id: string, run: () => void } | null} */ after: null }));
vi.mock("./asks-store.mjs", async (orig) => {
  const real = /** @type {any} */ (await orig());
  return {
    ...real,
    storeFor: (/** @type {any[]} */ ...args) => {
      const store = real.storeFor(...args);
      return {
        ...store,
        change: (/** @type {string} */ id, /** @type {any} */ fn, /** @type {any} */ opts) => {
          const written = store.change(id, fn, opts);
          const hook = gap.after;
          if (hook && hook.id === id && written?.planned) {
            gap.after = null;
            hook.run();
          }
          return written;
        },
      };
    },
  };
});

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

describe("verifyCard's refusals name the --answered route (RISA-2183)", () => {
  it("on a PRD with no card, and on a hand-written section naming no ask, which stays refused", () => {
    const none = verifyCard(PRD, { dir, topic: "demo" });
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("--answered");
    const hand = verifyCard(PRD + cardSection({ id: "a99", text: TEXT, answer: "Go" }), {
      dir,
      topic: "demo",
    });
    expect(hand.ok).toBe(false);
    expect(/** @type {any} */ (hand).reason).toContain("--answered");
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

describe("stampCard", () => {
  /** An unwaited card of TOPIC, unanswered. */
  const card = (topic = "demo", now = T0) =>
    createAsk(dir, { kind: "question", topic, text: TEXT, card: true, unwaited: true, now });
  /** A late card of TOPIC: stamped, then answered with a steer. */
  const lateCard = (topic = "demo") => {
    const c = card(topic, T0 - 3_600_000);
    expect(stampCard(dir, c, { topic, now: T0 - 3_000_000 }).ok).toBe(true);
    answerAsk(dir, c.id, "Steer: smaller", { now: T0 - 2_000_000 });
    expect(isLateCard(getAsk(dir, c.id))).toBe(true);
    return c.id;
  };

  it("keeps a card answered between its stamp and the dismiss loop as a late card", () => {
    const stale = lateCard();
    const c = card();
    gap.after = { id: c.id, run: () => answerAsk(dir, c.id, "Stop here", { now: T0 + 1_000 }) };
    const r = stampCard(dir, c, { topic: "demo", now: T0 });
    expect(gap.after).toBeNull();
    expect(r).toEqual({ ok: true, stamped: true, dismissed: [stale] });
    const after = getAsk(dir, c.id);
    expect(after.doneAt).toBeFalsy();
    expect(isLateCard(after)).toBe(true);
  });

  it("refuses a card answered before the stamp, leaves an AS_CARDED one, dismisses only the topic's late cards", () => {
    const stale = lateCard();
    const other = lateCard("other");
    const steered = card();
    answerAsk(dir, steered.id, "Steer: smaller", { now: T0 });
    expect(stampCard(dir, steered, { topic: "demo", now: T0 }).ok).toBe(false);
    expect(getAsk(dir, stale).doneAt).toBeFalsy();
    const carded = card();
    answerAsk(dir, carded.id, AS_CARDED, { now: T0 });
    const r = stampCard(dir, carded, { topic: "demo", now: T0 });
    expect(r).toEqual({ ok: true, stamped: false, dismissed: [stale] });
    expect(getAsk(dir, carded.id).planned).toBeFalsy();
    expect(getAsk(dir, stale).doneAt).toBeTruthy();
    expect(isLateCard(getAsk(dir, other))).toBe(true);
  });
});
