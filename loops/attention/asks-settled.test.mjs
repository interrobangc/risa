// Settled questions (asks.ts): a triager's answer, refused on a marked question, listed as
// decided for you until dismissed. Fictional data.
import { describe, expect, it } from "vitest";
import {
  answerAsk,
  answeredLine,
  createAsk,
  decidedForYou,
  decidedHow,
  formatAsk,
  dismissAsk,
  formatAsks,
  formatAsksShort,
  getAsk,
  isListed,
  settleAsk,
} from "./door.ts";
import { markRelayed } from "./reach-marks.ts";
import { asksPart } from "../commands/status-extra.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

const T0 = Date.parse("2026-01-05T10:00:00Z");
const q = (/** @type {string} */ dir, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Which way?",
    options: ["left", "right"],
    recommended: "left",
    defaults: true,
    push: "go-between",
    now: T0,
    ...extra,
  });

describe("settling", () => {
  it("writes settled on an unmarked question, and none without the option", () => {
    const dir = testTempDir("settled-");
    const a = q(dir);
    const b = q(dir);
    answerAsk(dir, a.id, "1", { now: T0, settled: true });
    answerAsk(dir, b.id, "1", { now: T0 });
    expect(getAsk(dir, a.id).settled).toBe(true);
    expect("settled" in getAsk(dir, b.id)).toBe(false);
  });

  it("refuses a marked question and writes nothing", () => {
    const dir = testTempDir("settled-");
    const a = q(dir);
    markRelayed(dir, a.id, { now: T0 });
    expect(() => answerAsk(dir, a.id, "1", { now: T0, settled: true })).toThrow();
    const after = getAsk(dir, a.id);
    expect(after.answeredAt).toBeFalsy();
    expect("settled" in after).toBe(false);
  });

  it("a live coordinator settles the dispatcher's stuck and context questions, marked or not, and no other marked one (RISA-5231)", () => {
    const dir = testTempDir("settled-");
    const settle = (/** @type {any} */ extra, coordinated = true) => {
      const a = q(dir, { defaults: false, recommended: null, ...extra });
      expect(getAsk(dir, a.id).needsUser).toBe(true);
      return () => answerAsk(dir, a.id, "1", { now: T0, settled: true, by: "coordinator", coordinated });
    };
    for (const session of ["dispatch-stuck", "dispatch-context"]) {
      expect(settle({ session })()).toMatchObject({ answer: "left", settled: true });
      expect(settle({ session }, false)).toThrow(/can't be settled/);
      expect(settle({ session, topic: "coordinator" })).toThrow(/can't be settled/);
      expect(settle({ session, card: true })).toThrow(/can't be settled/);
    }
    for (const session of ["dispatch", "dispatch-login", "prd-demo", null])
      expect(settle({ session }), String(session)).toThrow(/can't be settled/);
  });

  it("names the coordinator's step in a refusal to the coordinator (RISA-3106)", () => {
    const dir = testTempDir("settled-");
    const a = q(dir);
    markRelayed(dir, a.id, { now: T0 });
    const refusal = (/** @type {string | undefined} */ by) => {
      try {
        answerAsk(dir, a.id, "1", { now: T0, settled: true, by });
      } catch (e) {
        return String(/** @type {Error} */ (e).message);
      }
      return "";
    };
    expect(refusal("coordinator")).toContain(`--to-user ${a.id}`);
    expect(refusal("coordinator")).not.toContain("--relayed");
    expect(refusal("backlog")).toContain(`--relayed ${a.id}`);
    expect(refusal("backlog")).not.toContain("--to-user");
  });

  it("lists a settled question until dismissed", () => {
    const dir = testTempDir("settled-");
    const a = q(dir);
    answerAsk(dir, a.id, "1", { now: T0, settled: true });
    expect(isListed(getAsk(dir, a.id), isLateCard)).toBe(true);
    dismissAsk(dir, a.id, { now: T0 });
    expect(isListed(getAsk(dir, a.id), isLateCard)).toBe(false);
  });
});

describe("decided for you", () => {
  it("covers a settled and a defaulted question in every listing", () => {
    const dir = testTempDir("settled-");
    const s = q(dir);
    const d = q(dir);
    answerAsk(dir, s.id, "1", { now: T0, settled: true });
    settleAsk(dir, d.id, { now: T0 + 3_600_000_000 });
    const both = [getAsk(dir, s.id), getAsk(dir, d.id)];
    expect(both.every(decidedForYou)).toBe(true);
    // No open question: the line's numbers are its counts alone, reports then decided.
    const nums = (formatAsksShort(both, T0).match(/\d+/g) ?? []).map(Number);
    expect(nums).toEqual([0, 2]);
    const [open, group] = formatAsks(both, isLateCard, T0).split(/DECIDED FOR YOU/);
    expect(open).not.toContain(s.id);
    expect(group).toContain(s.id);
    expect(group).toContain(d.id);
  });

  it("counts both in the status part", () => {
    const dir = testTempDir("settled-");
    const s = q(dir);
    const d = q(dir);
    answerAsk(dir, s.id, "1", { now: T0, settled: true });
    settleAsk(dir, d.id, { now: T0 + 3_600_000_000 });
    expect(asksPart(dir, { now: T0 })).toMatch(/2 decided for you/);
  });
});

describe("a settled question reads as settled, once (RISA-3094)", () => {
  it("gives a settled question the triager's reason, a defaulted one no answer", () => {
    const dir = testTempDir("settled-");
    const s = q(dir);
    const d = q(dir);
    answerAsk(dir, s.id, "1", { now: T0, settled: true });
    settleAsk(dir, d.id, { now: T0 + 3_600_000_000 });
    expect(decidedHow(getAsk(dir, s.id))).toBe("triager");
    expect(decidedHow(getAsk(dir, d.id))).toBe("unanswered");
  });

  it("shows one answered line for a settled question, and one for a plain answer", () => {
    const dir = testTempDir("settled-");
    const s = q(dir);
    const p = q(dir);
    answerAsk(dir, s.id, "1", { now: T0, settled: true });
    answerAsk(dir, p.id, "1", { now: T0 });
    const arrows = (/** @type {any} */ a) =>
      `${formatAsk(a, isLateCard, T0)}${answeredLine(a, T0)}`
        .split("\n")
        .filter((l) => l.trim().startsWith("→")).length;
    expect(arrows(getAsk(dir, s.id))).toBe(1);
    expect(arrows(getAsk(dir, p.id))).toBe(1);
  });
});
