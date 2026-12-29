// The verdicts' store and the pure checker against throwaway directories: nothing reads or writes the real
// .loops/.skeptic. Refusals are checked by their code, never by wording (RISA-2879). The briefs are
// skeptic-briefs.test.mjs's, the command commands/skeptic-front.test.mjs's.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { markPlanStart } from "./marks.ts";
import { checkSpeaker, landAnswer, pastRoundsYes, yesesLine } from "./past-rounds.ts";
import { getRecord, listRecords } from "./record-store.ts";
import { recordVerdict } from "./records.ts";
import { skepticDir } from "./skeptic-dir.ts";
import { checkFable, checkRecord, useRecord } from "./spending.ts";
import { SkepticError, TRIGGERS, VERDICTS, maxAgeMin, questionHash } from "./verdict-values.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const TIP = "a".repeat(40);
const OTHER_TIP = "b".repeat(40);
const NOW = Date.parse("2026-11-23T12:00:00Z");
const Q = "Keep the old label?";
const OPTIONS = ["keep", "drop"];
const HASH = questionHash(Q, OPTIONS);

let root, dir;
beforeAll(() => {
  root = tempDir("skeptic-test-");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

/** The code a call is refused with (a SkepticError's), or null when it isn't refused. */
const refusal = (fn) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof SkepticError) return e.code;
    throw e;
  }
  return null;
};

const land = (over = {}) =>
  recordVerdict(dir, {
    kind: "land",
    verdict: "go",
    why: "unrelated flake",
    topic: "t",
    tip: TIP,
    action: "force",
    now: NOW,
    ...over,
  });
const ask = (over = {}) =>
  recordVerdict(dir, {
    kind: "ask",
    verdict: "ask",
    why: "the user's call",
    topic: "t",
    question: Q,
    offers: OPTIONS,
    askerClass: "defaults",
    now: NOW,
    ...over,
  });
const decide = (over = {}) => ask({ verdict: "decide", option: "keep", ...over });
const plan = (over = {}) =>
  recordVerdict(dir, { kind: "plan", verdict: "send-back", why: "a gap", topic: "t", now: NOW, ...over });

const wantLand = (over = {}) => ({ use: "land", topic: "t", action: "force", tip: TIP, ...over });
const wantAsk = (over = {}) => ({
  use: "ask",
  topic: "t",
  questionHash: HASH,
  askerClass: "defaults",
  ...over,
});
const wantDecided = (over = {}) => ({
  use: "decided",
  topic: "t",
  questionHash: HASH,
  chose: "keep",
  ...over,
});
const check = (r, wanted, opts = {}) => checkRecord(r, wanted, { now: NOW, ...opts });
/** A refused check's code (a passed one: ok). */
const codeOf = (r, wanted, opts = {}) => {
  const got = check(r, wanted, opts);
  return got.ok ? "ok" : got.code;
};

describe("the store", () => {
  it("writes a record and lists it, oldest first", () => {
    const a = land();
    const b = ask();
    expect(getRecord(dir, a.id)).toMatchObject({ kind: "land", verdict: "go", tip: TIP, usedAt: null });
    expect(listRecords(dir).map((r) => r.id)).toEqual([a.id, b.id]);
    expect(listRecords(dir, { topic: "other" })).toEqual([]);
  });

  it("refuses an unlisted or missing slice on a code blocker only (RISA-2878)", () => {
    const finding = (level, slice) => ({ level, where: "loops/a.mjs:3", what: "x", slice });
    const code = (verdict, findings) =>
      recordVerdict(dir, {
        kind: "code",
        verdict,
        why: "x",
        topic: "t",
        tip: TIP,
        round: 1,
        findings,
        slices: [3, 4],
      });
    const others = [finding("follow-up", 9), finding("test-pruning", 9)];
    expect(code("go", others).findings).toEqual(others);
    expect(() => code("blockers", [finding("blocker", 9)])).toThrow(SkepticError);
    expect(() => code("blockers", [finding("blocker")])).toThrow(SkepticError);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it("never repeats an id", () => {
    const ids = Array.from({ length: 12 }, () => plan().id);
    expect(new Set(ids).size).toBe(12);
    expect(ids.at(-1)).toBe("s12");
  });

  it("gives no record for a path or an unknown id", () => {
    expect(getRecord(dir, "../secret")).toBeNull();
    expect(getRecord(dir, "s99")).toBeNull();
  });

  it.each([
    ["ask", "go"],
    ["ask", "no"],
    ["land", "decide"],
    ["land", "ask"],
    ["plan", "decide"],
    ["plan", "no"],
  ])("refuses a %s verdict of %s", (kind, verdict) => {
    expect(VERDICTS[kind]).not.toContain(verdict);
    expect(refusal(() => recordVerdict(dir, { kind, verdict, why: "x", topic: "t" }))).toBe("verdict");
    expect(listRecords(dir)).toEqual([]);
  });

  it("refuses a design record as retired", () => {
    for (const verdict of ["go", "findings", "conflict"])
      expect(refusal(() => recordVerdict(dir, { kind: "design", verdict, why: "x", topic: "t" }))).toBe(
        "retired",
      );
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass's findings and redesign with their pass, and an old send-back still", () => {
    expect(plan({ verdict: "findings" })).toMatchObject({ verdict: "findings", pass: 1 });
    expect(getRecord(dir, plan({ verdict: "redesign", pass: 1 }).id)).toMatchObject({ pass: 1 });
    expect(plan()).toMatchObject({ verdict: "send-back", pass: 1 });
    expect(refusal(() => land({ pass: 1 }))).toBe("stray-pass");
  });

  it("takes pass 2 only after a pass-1 redesign since the draft began, and never pass 3", () => {
    expect(refusal(() => plan({ verdict: "go", pass: 2 }))).toBe("no-redesign");
    plan({ verdict: "findings" });
    expect(refusal(() => plan({ verdict: "go", pass: 2 }))).toBe("no-redesign");
    plan({ verdict: "redesign", now: Date.now() - 60_000 });
    // A replan's draft (a newer start stamp) doesn't count the old draft's redesign.
    markPlanStart(dir, "t", Date.now() - 30_000);
    expect(refusal(() => plan({ verdict: "go", pass: 2 }))).toBe("no-redesign");
    plan({ verdict: "redesign", now: Date.now() - 10_000 });
    expect(plan({ verdict: "findings", pass: 2 })).toMatchObject({ pass: 2 });
    expect(refusal(() => plan({ verdict: "go", pass: 3 }))).toBe("pass");
  });

  it("needs a one-line why, a topic and a known kind", () => {
    expect(refusal(() => land({ why: " " }))).toBe("why");
    expect(refusal(() => land({ why: "one\ntwo" }))).toBe("why-lines");
    expect(refusal(() => land({ topic: "" }))).toBe("topic");
    expect(refusal(() => recordVerdict(dir, { kind: "other", verdict: "go", why: "x", topic: "t" }))).toBe(
      "kind",
    );
  });

  it("binds a land verdict to a known action and a full tip", () => {
    expect(refusal(() => land({ action: "merge" }))).toBe("action");
    expect(refusal(() => land({ action: "decline" }))).toBe("action");
    expect(refusal(() => land({ tip: "abc1234" }))).toBe("tip");
    expect(land({ action: "decline PRRT_1" }).action).toBe("decline PRRT_1");
    expect(refusal(() => plan({ tip: TIP }))).toBe("stray-tip");
  });

  it("needs an ask verdict's question and class", () => {
    expect(refusal(() => ask({ question: "" }))).toBe("question");
    expect(refusal(() => ask({ askerClass: null }))).toBe("class");
    expect(refusal(() => plan({ question: Q }))).toBe("stray-question");
  });

  it("refuses a decide on a --waits question when it is recorded", () => {
    expect(refusal(() => decide({ askerClass: "waits" }))).toBe("never-list");
    expect(listRecords(dir)).toEqual([]);
    expect(ask({ askerClass: "waits" }).verdict).toBe("ask");
  });

  it("makes a decide name one of the options, and only a decide", () => {
    expect(refusal(() => decide({ option: "neither" }))).toBe("option");
    expect(refusal(() => ask({ option: "keep" }))).toBe("stray-option");
  });

  it("spends a record once", () => {
    const r = ask();
    expect(useRecord(dir, r.id, wantAsk(), { now: NOW }).usedAt).toBeTruthy();
    expect(getRecord(dir, r.id).usedAt).toBeTruthy();
    expect(refusal(() => useRecord(dir, r.id, wantAsk(), { now: NOW }))).toBe("used");
  });

  it("reads the age limit from its setting", () => {
    expect(maxAgeMin(undefined)).toBe(60);
    expect(maxAgeMin("")).toBe(60);
    expect(maxAgeMin("nope")).toBe(60);
    expect(maxAgeMin("-1")).toBe(60);
    expect(maxAgeMin("5")).toBe(5);
  });

  it("applies RISA_SKEPTIC_MAX_MIN when the caller names no limit", () => {
    const r = land();
    vi.stubEnv("RISA_SKEPTIC_MAX_MIN", "5");
    try {
      expect(checkRecord(r, wantLand(), { now: NOW + 4 * 60_000 }).ok).toBe(true);
      expect(checkRecord(r, wantLand(), { now: NOW + 6 * 60_000 }).code).toBe("stale");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("the checker", () => {
  it("passes the right kind, verdict, action, topic and tip", () => {
    expect(check(land(), wantLand())).toEqual({ ok: true });
    const decline = land({ action: "decline PRRT_1" });
    expect(check(decline, wantLand({ action: "decline PRRT_1" }))).toEqual({ ok: true });
    expect(check(land({ action: "no-review" }), wantLand({ action: "no-review" }))).toEqual({ ok: true });
  });

  it.each([
    ["another topic", () => land(), wantLand({ topic: "other" }), "topic"],
    ["another tip", () => land(), wantLand({ tip: OTHER_TIP }), "tip"],
    ["another action", () => land(), wantLand({ action: "no-review" }), "action"],
    ["a decline go for --force", () => land({ action: "decline PRRT_1" }), wantLand(), "action"],
    ["a no", () => land({ verdict: "no", why: "a real bug" }), wantLand(), "verdict"],
    ["an ask record", () => ask(), wantLand(), "kind"],
  ])("refuses a landing on %s", (_name, make, wanted, code) => {
    expect(codeOf(make(), wanted)).toBe(code);
  });

  it("refuses no record, an old one and a future one, and honours the limit", () => {
    expect(codeOf(null, wantLand())).toBe("missing");
    const r = land();
    expect(codeOf(r, wantLand(), { now: NOW + 60 * 60_000 })).toBe("ok");
    expect(codeOf(r, wantLand(), { now: NOW + 60 * 60_000 + 1 })).toBe("stale");
    expect(codeOf(r, wantLand(), { now: NOW + 6 * 60_000, maxMin: 5 })).toBe("stale");
    expect(codeOf(r, wantLand(), { now: NOW - 1 })).toBe("time");
    expect(codeOf({ ...r, at: "soon" }, wantLand())).toBe("time");
  });

  it("refuses a used record", () => {
    const r = ask();
    useRecord(dir, r.id, wantAsk(), { now: NOW });
    expect(codeOf(getRecord(dir, r.id), wantAsk())).toBe("used");
  });

  it("lets an ask take an ask verdict, a land no and a plan send-back", () => {
    expect(check(ask(), wantAsk())).toEqual({ ok: true });
    expect(check(land({ verdict: "no" }), wantAsk())).toEqual({ ok: true });
    expect(check(plan(), wantAsk())).toEqual({ ok: true });
  });

  it("lets an ask take a plan pass's findings or redesign (a your-call finding), never its go", () => {
    expect(check(plan({ verdict: "findings" }), wantAsk())).toEqual({ ok: true });
    expect(check(plan({ verdict: "redesign", pass: 1 }), wantAsk())).toEqual({ ok: true });
    expect(codeOf(plan({ verdict: "go" }), wantAsk())).toBe("nothing-to-ask");
  });

  it.each([
    ["a decide, pointing at --decided", () => decide(), wantAsk(), "decided"],
    ["a land go", () => land(), wantAsk(), "nothing-to-ask"],
    ["a plan go", () => plan({ verdict: "go" }), wantAsk(), "nothing-to-ask"],
    ["another question", () => ask(), wantAsk({ questionHash: questionHash("Else?", OPTIONS) }), "question"],
    ["other options", () => ask(), wantAsk({ questionHash: questionHash(Q, ["keep"]) }), "question"],
    ["another class", () => ask(), wantAsk({ askerClass: "waits" }), "class"],
    ["another topic", () => ask(), wantAsk({ topic: "other" }), "topic"],
  ])("refuses an ask on %s", (_name, make, wanted, code) => {
    expect(codeOf(make(), wanted)).toBe(code);
  });

  it("files a decision only from a matching decide on a defaulting question", () => {
    expect(check(decide(), wantDecided())).toEqual({ ok: true });
    expect(codeOf(ask(), wantDecided())).toBe("verdict");
    expect(codeOf(decide(), wantDecided({ chose: "drop" }))).toBe("option");
    expect(codeOf(decide(), wantDecided({ questionHash: "x" }))).toBe("question");
    expect(codeOf(decide(), wantDecided({ askerClass: "waits" }))).toBe("never-list");
    expect(codeOf({ ...decide(), askerClass: "waits" }, wantDecided())).toBe("never-list");
  });

  it("refuses a record made with a short label for a card, saying to record again with the exact text (RISA-2228)", () => {
    const card = Array.from({ length: 20 }, (_, i) => `Line ${i}: the card's text.`).join("\n");
    const offers = ["Build it as carded", "Don't build it"];
    const wanted = wantAsk({ questionHash: questionHash(card, offers), askerClass: "waits" });
    const labelled = ask({ question: "the card", offers, askerClass: "waits" });
    const got = check(labelled, wanted);
    expect(got.code).toBe("question");
    for (const word of [
      labelled.id,
      "judged another question or other options",
      "record the skeptic again",
      "whole card text",
    ])
      expect(got.reason.toLowerCase()).toContain(word.toLowerCase());
    const decided = check(decide(), wantDecided({ questionHash: questionHash(card, OPTIONS) }));
    expect(decided.code).toBe("question");
    expect(decided.reason.toLowerCase()).toContain("record the skeptic again");

    expect(check(ask({ question: card, offers, askerClass: "waits" }), wanted)).toEqual({ ok: true });
    const reordered = ask({ question: card, offers: [...offers].reverse(), askerClass: "waits" });
    expect(codeOf(reordered, wanted)).toBe("question");
    const otherOffers = ask({ question: card, offers: [offers[0], "Steer"], askerClass: "waits" });
    expect(codeOf(otherOffers, wanted)).toBe("question");
  });

  it("spends nothing on a refusal, and refuses with the checker's code", () => {
    const r = land();
    expect(refusal(() => useRecord(dir, r.id, wantAsk(), { now: NOW }))).toBe("nothing-to-ask");
    expect(getRecord(dir, r.id).usedAt).toBeNull();
  });
});

describe("a stall verdict", () => {
  const stall = (over = {}) =>
    recordVerdict(dir, {
      kind: "stall",
      verdict: "restart",
      why: "quiet an hour, its stop recorded",
      topic: "t",
      slice: "4",
      askerClass: "defaults",
      now: NOW,
      ...over,
    });
  const wantStall = (over = {}) => wantAsk({ question: "Slice 4 has stalled twice: restart it?", ...over });

  it("records restart, leave or ask, bound to its slice and class", () => {
    expect(VERDICTS.stall).toEqual(["restart", "leave", "ask"]);
    for (const verdict of VERDICTS.stall)
      expect(stall({ verdict })).toMatchObject({ kind: "stall", slice: "4" });
    expect(refusal(() => stall({ verdict: "go" }))).toBe("verdict");
    expect(refusal(() => stall({ slice: null }))).toBe("slice");
    expect(refusal(() => stall({ askerClass: null }))).toBe("class");
    expect(refusal(() => stall({ question: Q }))).toBe("stray-question");
    expect(refusal(() => ask({ slice: "4" }))).toBe("stray-slice");
  });

  it("refuses restart or leave on a never-list step: only ask", () => {
    expect(refusal(() => stall({ askerClass: "waits" }))).toBe("never-list");
    expect(refusal(() => stall({ askerClass: "waits", verdict: "leave" }))).toBe("never-list");
    expect(stall({ askerClass: "waits", verdict: "ask" })).toMatchObject({
      verdict: "ask",
      askerClass: "waits",
    });
  });

  it("lets an ask take its ask verdict on a question naming the slice", () => {
    expect(check(stall({ verdict: "ask" }), wantStall())).toEqual({ ok: true });
    expect(check(stall({ verdict: "ask" }), wantStall({ question: "Restart t-4?" }))).toEqual({ ok: true });
    expect(codeOf(stall({ verdict: "ask" }), wantStall({ question: "Restart slice 5?" }))).toBe("slice");
    expect(codeOf(stall(), wantStall())).toBe("nothing-to-ask");
    expect(codeOf(stall({ verdict: "leave" }), wantStall())).toBe("nothing-to-ask");
    const never = stall({ verdict: "ask", askerClass: "waits" });
    expect(codeOf(never, wantStall())).toBe("class");
    expect(check(never, wantStall({ askerClass: "waits" }))).toEqual({ ok: true });
  });
});

describe("a hard verdict", () => {
  const hard = (over = {}) =>
    recordVerdict(dir, {
      kind: "hard",
      verdict: "decide",
      option: "keep",
      why: "the ledger favours the older charter",
      topic: "t",
      trigger: "charters",
      question: Q,
      offers: OPTIONS,
      askerClass: "defaults",
      now: NOW,
      ...over,
    });
  const hardUser = (over = {}) => hard({ verdict: "user", option: null, ...over });
  const fable = (r, opts = {}) => {
    const got = checkFable(r, { now: NOW, ...opts });
    return got.ok ? "ok" : got.code;
  };

  it("records decide with its trigger, question and offers", () => {
    expect(VERDICTS.hard).toEqual(["decide", "user"]);
    expect(TRIGGERS).toEqual(["charters", "running", "sent-back"]);
    const r = hard();
    expect(getRecord(dir, r.id)).toMatchObject({
      kind: "hard",
      verdict: "decide",
      option: "keep",
      trigger: "charters",
      questionHash: HASH,
      askerClass: "defaults",
    });
    expect(ask().trigger).toBeNull();
    for (const trigger of TRIGGERS) expect(hardUser({ trigger }).trigger).toBe(trigger);
  });

  it.each([
    ["no trigger", () => hard({ trigger: null }), "trigger"],
    ["an unknown trigger", () => hard({ trigger: "urgent" }), "trigger"],
    ["a trigger on a plan record", () => plan({ trigger: "running" }), "stray-trigger"],
    ["decide with waits", () => hard({ askerClass: "waits" }), "never-list"],
    ["decide naming no offer", () => hard({ option: "neither" }), "option"],
    ["no question", () => hard({ question: "" }), "question"],
    ["no class", () => hard({ askerClass: null }), "class"],
    ["repeated offers", () => hard({ offers: ["keep", "keep"] }), "offers"],
    ["an ask verdict", () => hard({ verdict: "ask", option: null }), "verdict"],
  ])("refuses a hard record with %s", (_name, make, code) => {
    expect(refusal(make)).toBe(code);
    expect(listRecords(dir)).toEqual([]);
  });

  it("lets an ask take a hard user for its question and class, and sends a decide to --decided", () => {
    expect(check(hardUser(), wantAsk())).toEqual({ ok: true });
    expect(codeOf(hardUser(), wantAsk({ questionHash: questionHash("Else?", OPTIONS) }))).toBe("question");
    const never = hardUser({ askerClass: "waits" });
    expect(codeOf(never, wantAsk())).toBe("class");
    expect(check(never, wantAsk({ askerClass: "waits" }))).toEqual({ ok: true });
    expect(codeOf(hard(), wantAsk())).toBe("decided");
  });

  it("files a hard decide as a decision for its question and option", () => {
    expect(check(hard(), wantDecided())).toEqual({ ok: true });
    expect(codeOf(hard(), wantDecided({ chose: "drop" }))).toBe("option");
    expect(codeOf(hard(), wantDecided({ questionHash: "x" }))).toBe("question");
    expect(codeOf(hardUser(), wantDecided())).toBe("verdict");
  });

  it("lets a fleet write use only a filed, fresh hard decide, and spends nothing", () => {
    const r = hard();
    expect(fable(r)).toBe("unfiled");
    const user = hardUser();
    useRecord(dir, user.id, wantAsk(), { now: NOW });
    expect(fable(getRecord(dir, user.id))).toBe("verdict");
    const a = decide();
    useRecord(dir, a.id, wantDecided(), { now: NOW });
    expect(fable(getRecord(dir, a.id))).toBe("kind");
    expect(fable(null)).toBe("missing");
    useRecord(dir, r.id, wantDecided(), { now: NOW });
    const filed = getRecord(dir, r.id);
    expect(fable(filed, { now: NOW + 61 * 60_000 })).toBe("stale");
    expect(fable(filed, { now: NOW + 6 * 60_000, maxMin: 5 })).toBe("stale");
    expect(fable(filed, { now: NOW - 1 })).toBe("time");
    expect(fable(filed, { now: NOW + 30 * 60_000 })).toBe("ok");
    expect(fable(getRecord(dir, r.id), { now: NOW + 31 * 60_000 })).toBe("ok");
  });
});

describe("the two yeses to a landing past its review rounds (RISA-5627, RISA-5745)", () => {
  const [A, B] = ["a".repeat(40), "b".repeat(40)];
  const MODELS = { coordinator: null, skeptic: "claude-fable-5-2" };
  const say = (reader, over = {}) =>
    recordVerdict(dir, {
      ...{ kind: "land", verdict: "go", why: "it holds", action: "past-rounds", topic: "t", tip: A },
      ...{ reader, model: MODELS[reader] },
      ...over,
    });
  const yes = (stands = (tip) => tip === A) => pastRoundsYes(listRecords(dir, { topic: "t" }), stands);
  const refusal = (fn) => {
    try {
      fn();
    } catch (e) {
      return e.code;
    }
    return null;
  };

  it("are each to a tip that still stands, and named with their records", () => {
    const ids = [say("skeptic"), say("coordinator")].map((r) => r.id);
    expect(yes().map((r) => r.reader)).toEqual(["coordinator", "skeptic"]);
    for (const id of ids) expect(yesesLine(yes())).toContain(id);
    expect(refusal(() => yes((tip) => tip === B))).toBe("missing-yes");
  });

  it("are refused with one missing, or a no to any tip that stands, whatever is said since", () => {
    say("coordinator");
    expect(refusal(yes)).toBe("missing-yes");
    say("skeptic", { tip: B });
    expect(refusal(yes)).toBe("missing-yes");
    expect(yes(() => true)).toHaveLength(2);
    say("skeptic", { verdict: "no" });
    say("skeptic");
    expect(refusal(yes)).toBe("said-no");
  });

  it("are the coordinator's from its own session, and the skeptic's from none", () => {
    const may = (who, speaker) => refusal(() => checkSpeaker(who, () => speaker)) === null;
    expect(may("coordinator", { coordinator: true })).toBe(true);
    for (const none of [{ coordinator: false }, null]) expect(may("coordinator", none)).toBe(false);
    for (const any of [{ coordinator: true }, { coordinator: false }, null])
      expect(may("skeptic", any)).toBe(false);
  });

  it.each(["fable", "opus"])(
    "aren't enough past the no of an older release's %s reader, whose yes counts for nothing",
    (reader) => {
      const older = (/** @type {string} */ verdict) => {
        const r = say("coordinator");
        const file = join(dir, `${r.id}.json`);
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), reader, verdict }));
        return r.id;
      };
      // v0.58.0 took a Fable session's own word, no skeptic's run.
      older("go");
      say("coordinator");
      expect(refusal(yes)).toBe("missing-yes");
      say("coordinator");
      say("skeptic");
      expect(yes().map((r) => r.reader)).toEqual(["coordinator", "skeptic"]);
      const no = older("no");
      expect(refusal(yes), no).toBe("said-no");
    },
  );

  it("read from the skeptic's own answer only a verdict and its why: a go with more said is none", () => {
    expect(landAnswer("**go**\n\nthe fix holds\n")).toEqual({ verdict: "go", why: "the fix holds" });
    expect(landAnswer("no\nit still loses mail\nsee a.ts:3")).toMatchObject({ verdict: "no" });
    for (const said of [
      "go",
      "I think\ngo\nfine",
      "go\nfine\nbut one blocker stands",
      "go\nfine\nno\nit isn't",
    ])
      expect(
        refusal(() => landAnswer(said)),
        said,
      ).toBe("answer");
  });

  it("come only from one of the two, the skeptic's with its own family's model", () => {
    expect(refusal(() => say(null))).toBe("reader");
    expect(refusal(() => say("builder"))).toBe("reader");
    expect(refusal(() => say("skeptic", { model: "opus" }))).toBe("model");
    expect(refusal(() => say("skeptic", { model: null }))).toBe("model");
    for (const older of ["opus", "fable"]) expect(refusal(() => say(older, { model: older }))).toBe("reader");
    expect(refusal(() => say("skeptic", { action: "force" }))).toBe("reader");
    expect(listRecords(dir)).toEqual([]);
  });
});

describe("a code override past a fix commit (RISA-2876)", () => {
  const git = (cwd, ...a) => {
    const r = spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };

  /** A throwaway repo: the blocked tip, a fix commit on it, and an unrelated root commit. */
  function repoWithFix() {
    const repo = mkdtempSync(join(root, "override-"));
    git(repo, "init", "-q", "-b", "main");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(repo, "config", k, v);
    const commit = (msg) => {
      git(repo, "commit", "-q", "--allow-empty", "-m", msg);
      return git(repo, "rev-parse", "HEAD");
    };
    const blocked = commit("the reviewed tip");
    const fixed = commit("the fix");
    git(repo, "checkout", "-q", "--orphan", "other");
    const unrelated = commit("unrelated");
    return { repo, blocked, fixed, unrelated };
  }
  const code = (over) =>
    recordVerdict(dir, { kind: "code", verdict: "go", why: "holds up", topic: "t", round: 1, ...over });
  const override = (tip, repo) =>
    code({ verdict: "override", round: null, why: "RISA-77 filed urgent", tip, repo });

  it("records an override on a tip descending from a round-2 blockers tip, and refuses an unrelated one", () => {
    const { repo, blocked, fixed, unrelated } = repoWithFix();
    code({ verdict: "blockers", round: 2, tip: blocked });
    expect(() => override(unrelated, repo)).toThrow(SkepticError);
    expect(override(fixed, repo)).toMatchObject({ verdict: "override", tip: fixed });
    expect(override(blocked, null)).toMatchObject({ verdict: "override", tip: blocked });
  });

  it("refuses an override on a fix past only round-1 blockers", () => {
    const { repo, blocked, fixed } = repoWithFix();
    code({ verdict: "blockers", round: 1, tip: blocked });
    expect(() => override(fixed, repo)).toThrow(SkepticError);
    expect(listRecords(dir).map((r) => r.verdict)).toEqual(["blockers"]);
  });
});

describe("the default skeptic folder (RISA-3101)", () => {
  it("is <main>/.loops/.skeptic, else RISA_SKEPTIC_DIR, and asks a lazy main only without it", () => {
    expect(skepticDir("/x/main", {})).toBe(join("/x/main", ".loops", ".skeptic"));
    expect(skepticDir(() => "/x/main", {})).toBe(join("/x/main", ".loops", ".skeptic"));
    const main = vi.fn(() => "/x/main");
    expect(skepticDir(main, { RISA_SKEPTIC_DIR: "/y/sk" })).toBe("/y/sk");
    expect(main).not.toHaveBeenCalled();
  });
});
