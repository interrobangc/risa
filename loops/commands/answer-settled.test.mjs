// `risa answer <id> <option> --settled` (asks-needs-user slice 4, RISA-2610): `ask-front.ts answer`
// run as a child on a temp asks folder, and answerAsk's settle guard for asks filed before the
// needs-you mark (a card, a question that won't default). Fictional data.
import { describe, expect, it } from "vitest";
import { AskError, answerAsk, createAsk, getAsk, markRelayed } from "../attention/door.ts";
import { storeFor } from "../attention/asks-store.ts";
import { isGo } from "../planning/door.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const T0 = Date.parse("2026-01-05T10:00:00Z");

const question = (/** @type {string} */ dir, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "orchard",
    text: "Which row first?",
    options: ["north", "south"],
    recommended: "north",
    defaults: true,
    push: "go-between",
    now: T0,
    ...extra,
  });

/** Strip the needs-you mark, as on an ask filed before the mark existed. */
const unmark = (/** @type {string} */ dir, /** @type {string} */ id) =>
  storeFor(dir).change(id, (/** @type {any} */ a) => {
    const { needsUser: _n, needsUserAt: _at, ...rest } = a;
    return rest;
  });

const answer = (/** @type {string} */ dir, /** @type {string[]} */ args) => {
  const env = { ...process.env, RISA_ASKS_DIR: dir };
  for (const k of ["RISA_SESSION", "RISA_SESSION_NAME", "RISA_ASK_NOTIFY", "RISA_CLOCK_FILE"]) delete env[k];
  return runGroup(process.execPath, [ASK, "answer", ...args], { cwd: dir, env, encoding: "utf8", limit: 60 });
};

describe("answer --settled", () => {
  it("settles an unmarked question with the option picked", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    const r = answer(dir, [a.id, "1", "--settled"]);
    expect(r.status).toBe(0);
    const after = getAsk(dir, a.id);
    expect(after.settled).toBe(true);
    expect(after.answer).toBe("north");
  });

  it("refuses a marked question and leaves it unchanged", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    markRelayed(dir, a.id, { now: T0 });
    const before = getAsk(dir, a.id);
    const r = answer(dir, [a.id, "1", "--settled"]);
    expect(r.status).toBe(1);
    expect(getAsk(dir, a.id)).toEqual(before);
  });

  it("writes no settled without the flag", () => {
    const dir = testTempDir("answer-settled-");
    const a = question(dir);
    const r = answer(dir, [a.id, "1"]);
    expect(r.status).toBe(0);
    const after = getAsk(dir, a.id);
    expect(after.answer).toBe("north");
    expect("settled" in after).toBe(false);
  });
});

describe("the settle guard", () => {
  it("refuses an unmarked card and an unmarked question that won't default, writing nothing", () => {
    const dir = testTempDir("answer-settled-");
    const card = question(dir, { defaults: false, card: true });
    const waits = question(dir, { defaults: false });
    for (const a of [card, waits]) {
      unmark(dir, a.id);
      const before = getAsk(dir, a.id);
      expect(before.needsUser).toBeUndefined();
      expect(() => answerAsk(dir, a.id, "1", { now: T0, settled: true })).toThrow(AskError);
      expect(getAsk(dir, a.id)).toEqual(before);
    }
  });

  it("never counts a settled card as the user's go", () => {
    const answered = {
      kind: "question",
      card: true,
      answer: "Build it as carded",
      answeredAt: "2026-01-05T10:00:00.000Z",
    };
    expect(isGo(answered)).toBe(true);
    expect(isGo({ ...answered, settled: true })).toBe(false);
  });
});
