// A redraft's retire of the card it replaces (ask-filing.ts's retireCard, RISA-5113), in each state the
// old card can reach between the filing's gate and the retire (RISA-5161): still waiting, answered,
// dismissed, the hub out of reach, gone. On a throwaway file-backed asks folder.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerAsk, createAsk, dismissAsk, dismissUnanswered } from "../attention/door.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { retireCard } from "./ask-filing.ts";

const T = Date.parse("2026-12-24T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T + s * 1000).toISOString();
const CARD = { kind: "question", session: "prd-oven", topic: "oven", options: ["rye", "spelt"], card: true };

/** @type {string} */
let dir;
beforeEach(() => {
  const main = testTempDir("ask-retire-");
  dir = join(main, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(main, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  // The retire's clock (ask-args.ts's nowOf), in seconds.
  const clock = join(main, "clock");
  writeFileSync(clock, String((T + 60_000) / 1000));
  vi.stubEnv("RISA_CLOCK_FILE", clock);
});
afterEach(() => vi.unstubAllEnvs());

const stored = (/** @type {string} */ id) => JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
const card = () => createAsk(dir, { ...CARD, text: "The card: build it?", now: T }).id;

describe("a redraft retires the card it replaces", () => {
  it("dismisses a waiting card, at the filing's clock", () => {
    const id = card();
    expect(retireCard(dir, id, { id: "a9" })).toBe(`${id} is dismissed: a9 takes its place`);
    expect(stored(id)).toMatchObject({ doneAt: at(60), answeredAt: null });
  });

  it("leaves a card answered since the gate undismissed, and says to read the answer first", () => {
    const id = card();
    answerAsk(dir, id, "rye", { now: T + 1000 });
    expect(retireCard(dir, id, { id: "a9" })).toBe(
      `${id} was answered "rye" as this one was filed: read that answer first; a9 waits beside it`,
    );
    expect(stored(id)).toMatchObject({ answer: "rye", answeredAt: at(1), doneAt: null });
  });

  it("leaves a card dismissed since the gate at its own dismissal", () => {
    const id = card();
    dismissAsk(dir, id, { now: T + 2000 });
    expect(retireCard(dir, id, { id: "a9" })).toBe(`${id} was already dismissed: a9 takes its place`);
    expect(retireCard(dir, id, { id: "a9" }, "2026-11-20T09:00:00Z")).toBe(
      `${id} keeps its answer: a9 takes its place`,
    );
    expect(stored(id).doneAt).toBe(at(2));
  });

  it("touches nothing for a queued redraft, and names the command for a card it can't reach", () => {
    const id = card();
    expect(retireCard(dir, id, { id: "q1", queued: true })).toContain(`${id} still waits`);
    expect(stored(id).doneAt).toBeNull();
    const gone = retireCard(dir, "a77", { id: "a9" });
    expect(gone).toContain("a77 couldn't be dismissed");
    expect(gone).toContain("asks --done a77");
  });
});

describe("dismissUnanswered", () => {
  it("writes only a waiting ask, and returns the one it read otherwise", () => {
    const [waiting, answered] = [card(), card()];
    answerAsk(dir, answered, "spelt", { now: T + 1000 });
    expect(dismissUnanswered(dir, waiting, { now: T + 3000 })).toMatchObject({
      written: true,
      ask: { id: waiting, doneAt: at(3) },
    });
    expect(dismissUnanswered(dir, waiting, { now: T + 4000 })).toMatchObject({
      written: false,
      ask: { doneAt: at(3) },
    });
    expect(dismissUnanswered(dir, answered, { now: T + 4000 })).toMatchObject({
      written: false,
      ask: { answer: "spelt", doneAt: null },
    });
  });
});
