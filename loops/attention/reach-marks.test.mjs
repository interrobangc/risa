// The marks on a stored ask as it reaches the user (reach-marks.ts), each on a folder of its own.
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  AskError,
  COORDINATOR_MIN,
  TENDER_ASKER,
  answerAsk,
  createAsk,
  getAsk,
  handToCoordinator,
  handToUser,
  markRelayed,
  setVerdict,
} from "./door.ts";

const MIN = 60_000;
const T = Date.parse("2026-12-20T09:00:00.000Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

describe("the marks", () => {
  /** @type {string} */ let dir;
  beforeEach(() => (dir = join(testTempDir("reach-"), "asks")));
  /** File an ask at T; its id. */
  const file = (/** @type {any} */ fields = {}) =>
    createAsk(dir, {
      kind: "question",
      session: "prd-oven",
      topic: "oven",
      text: "Rye or spelt?",
      options: ["rye", "spelt"],
      push: "go-between",
      now: T,
      ...fields,
    }).id;
  const notice = () => file({ kind: "report", notice: true, options: [], text: "Loaves out" });
  const defaulting = { recommended: "rye", defaults: true, waitMin: 30 };

  it("relayed, and pushed with it: the first time of each stands, and the default moves once", () => {
    const id = file(defaulting);
    const first = {
      relayedAt: iso(T + 5 * MIN),
      needsUserAt: iso(T + 5 * MIN),
      defaultAt: iso(T + 35 * MIN),
    };
    expect(markRelayed(dir, id, { now: T + 5 * MIN })).toMatchObject(first);
    expect(getAsk(dir, id)?.pushedAt).toBeUndefined();
    expect(markRelayed(dir, id, { now: T + 6 * MIN, pushed: true })).toMatchObject({
      ...first,
      pushedAt: iso(T + 6 * MIN),
    });
    expect(markRelayed(dir, id, { now: T + 9 * MIN, pushed: true })).toMatchObject({
      pushedAt: iso(T + 6 * MIN),
    });
    expect(markRelayed(dir, notice(), { now: T + MIN })).toMatchObject({ doneAt: iso(T + MIN) });
    const report = file({ kind: "report", options: [], push: null });
    expect(() => markRelayed(dir, report)).toThrow(AskError);
  });

  it("judged: the newest verdict counts, one said again keeps its time, an answered one can't be judged", () => {
    const id = file();
    setVerdict(dir, id, "later", { now: T + MIN });
    expect(setVerdict(dir, id, "later", { now: T + 2 * MIN }).verdictAt).toBe(iso(T + MIN));
    expect(setVerdict(dir, id, "now", { now: T + 61 * MIN })).toMatchObject({
      verdict: "now",
      verdictAt: iso(T + 61 * MIN),
    });
    answerAsk(dir, id, "rye");
    expect(() => setVerdict(dir, id, "later")).toThrow(AskError);
  });

  it("handed on, a question's time to be judged is counted anew", () => {
    const now = T + MIN;
    const held = () => file({ session: TENDER_ASKER, for: "tender" });
    expect(handToCoordinator(dir, held(), { now }).ask.showAt).toBe(iso(now + (COORDINATOR_MIN + 2) * MIN));
    expect(handToUser(dir, held(), { now }).ask.showAt).toBe(iso(now + 2 * MIN));
  });

  it("handed on: the tender's to the coordinator, either's to the user; no other, and none once answered", () => {
    const STALL = { for: "tender", session: TENDER_ASKER };
    const id = file(STALL);
    expect(handToCoordinator(dir, id, { now: T + MIN })).toMatchObject({
      handed: true,
      ask: { for: "coordinator", handedAt: iso(T + MIN) },
    });
    expect(handToCoordinator(dir, id, { now: T + 2 * MIN })).toMatchObject({
      handed: false,
      ask: { handedAt: iso(T + MIN) },
    });
    const { handed, ask: given } = handToUser(dir, id, { now: T + 3 * MIN });
    expect(handed).toBe(true);
    expect(given).toMatchObject({ needsUser: true, needsUserAt: iso(T + 3 * MIN) });
    expect(given.for).toBeUndefined();
    expect(handToUser(dir, id).handed).toBe(false);
    expect(handToUser(dir, file(STALL), { now: T }).handed).toBe(true);
    const answered = file(STALL);
    answerAsk(dir, answered, "rye", { now: T });
    const before = getAsk(dir, answered);
    expect(handToCoordinator(dir, answered)).toEqual({ handed: false, ask: before });
    expect(handToUser(dir, answered)).toEqual({ handed: false, ask: before });
    // A question about the coordinator's own session is never handed to it.
    expect(handToCoordinator(dir, file({ ...STALL, topic: "coordinator" })).handed).toBe(false);
  });
});
