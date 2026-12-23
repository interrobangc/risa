// The skeptic: the store, the pure checker and the brief against throwaway
// directories, and `pnpm prd skeptic` / `prompt skeptic` through the front door with
// RISA_SKEPTIC_DIR set. Nothing reads or writes the real .loops/.skeptic. The brief's
// rules come from the fixture project (fixture-project/). Refusals are checked by their
// code and briefs by their parts (briefParts), never by wording (RISA-2879).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SkepticError,
  TRIGGERS,
  VERDICTS,
  checkFable,
  checkRecord,
  codeBriefBase,
  codeRoundRefusal,
  getRecord,
  listRecords,
  markPlanStart,
  maxAgeMin,
  questionHash,
  readRules,
  recordVerdict,
  skepticDir,
  useRecord,
} from "./skeptics.ts";
import * as skeptics from "./skeptics.ts";
import { briefParts, planChecklist } from "./skeptic-briefs.ts";
import { codeGo } from "../landing/land-skeptic.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
// The brief's rules come from the fixture project's docs, never this repo's.
const FIXTURE = join(HERE, "fixture-project");
const FRONT = join(HERE, "commands/cli.ts");
const SKEPTIC = join(HERE, "asks", "skeptic.ts");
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

/**
 * The types skeptics.ts exported before its cut: one gone fails the typecheck.
 * @typedef {[import("./skeptics.ts").Finding, import("./skeptics.ts").HubCall, import("./skeptics.ts").SkepticDir, import("./skeptics.ts").SkepticPlace, import("./skeptics.ts").SkepticRecord, import("./skeptics.ts").TopicMark, import("./skeptics.ts").Wanted]} OldTypes
 */

it("still exports every value it did before its cut into modules", () => {
  const names =
    "BACKLOG_ID CODE_ROUNDS DEFAULT_MAX_MIN DESIGN_RETIRED FINDING_LEVELS FINDING_LINE FIX_FIRST FULL_SHA NO_ROUND_4 SkepticError TRIGGERS VERDICTS blockerLines checkFable checkRecord codeBriefBase codeBriefRefusal codeNextRound codeRecordsSince codeReviewedBelow codeRound codeRoundRefusal findingCounts folderContents folderOf formatRecords getRecord holdsRecords hubProject isAncestor lastCodeReview lastLanded listRecords markLanded markPlanStart maxAgeMin mergedSlices parseFindings planHash planStartOf planVerdict questionHash readRules recordVerdict rerunRevertSubject revertedSlices roundError skepticConfig skepticDir useRecord".split(
      " ",
    );
  expect(names.filter((n) => !(n in skeptics))).toEqual([]);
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

describe("the brief", () => {
  const rules = () => readRules(FIXTURE);
  const preferencesNever = () =>
    /Never \(`--waits`\): (.+?) \(fixture, /.exec(
      readFileSync(join(FIXTURE, "docs/preferences.md"), "utf8"),
    )[1];
  const parts = (kind, input = {}) => briefParts(kind, { evidence: "x", rules: rules(), ...input });
  const names = (kind, input) => parts(kind, input).map((p) => p.part);
  const partOf = (kind, input, name) => parts(kind, input).find((p) => p.part === name);
  const CODE = { tip: TIP, round: 1, diffStat: " a.mjs | 1 +" };

  it("reads the never list as the preferences doc has it, less its own period (RISA-2315)", () => {
    expect(rules().neverList).toBe(preferencesNever().replace(/\.$/, ""));
    expect(preferencesNever().endsWith(".")).toBe(true);
    expect(rules().neverList.endsWith(".")).toBe(false);
    expect(rules().fixesRules).toBe("A fix wave takes small fixes, one slice each.");
  });

  it.each([
    ["ask", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["land", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["stall", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["hard", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["plan", ["intro", "job", "what-to-ask", "slice-rules", "commandments", "evidence", "answer"]],
  ])("the %s brief has its job and its parts, in order", (kind, want) => {
    expect(names(kind)).toEqual(want);
    expect(partOf(kind, {}, "job").kind).toBe(kind);
    // A plan pass lists every fault (RISA-1551); no other brief asks it.
    expect(partOf(kind, {}, "answer").everyFault).toBe(kind === "plan");
  });

  it("embeds the fix topics' rules in an ask brief only for a fix topic, and in the stall, land and hard briefs always", () => {
    const fixes = (input) => partOf("ask", input, "fix-rules").fixes;
    expect(fixes({ plan: { topic: "doc-tools", text: null } })).toBe(false);
    expect(fixes({ plan: { topic: "fixes-perf", text: null } })).toBe(true);
    expect(fixes({ evidence: "Topic: `fixes-perf`\nShould I?" })).toBe(true);
    expect(fixes({ evidence: "Topic: doc-tools\nShould I?" })).toBe(false);
    expect(fixes({})).toBe(false);
    for (const kind of ["stall", "land", "hard"]) expect(partOf(kind, {}, "fix-rules").fixes).toBe(true);
  });

  it("the code brief inlines only the slices the tip merged, else all and says why (RISA-2808)", () => {
    const text = [1, 2, 3, 4, 5].map((n) => `## Slice ${n}: s\n\nBODY-${n}\n`).join("\n");
    const slices = (mergeSubjects) =>
      partOf(
        "code",
        { principles: "p", plan: { topic: "t", text, prd: null }, code: { ...CODE, mergeSubjects } },
        "slices",
      );
    const merged = slices([
      "fix(t): three (slice 3, RISA-1)",
      "Merge branch 'slice/t/4' into prd/t",
      "chore(t): merge prd/t into slice/t/1",
      "fix(other): five (slice 5, RISA-2)",
    ]);
    expect(merged).toMatchObject({ slices: [3, 4], all: null });
    expect(slices(["chore(t): merge main into prd/t"])).toMatchObject({
      slices: [1, 2, 3, 4, 5],
      all: "unnamed",
    });
    // A git failure (null) says the merges couldn't be read, not that none names a slice.
    expect(slices(null)).toMatchObject({ slices: [1, 2, 3, 4, 5], all: "unread" });
    // No list given (undefined) inlines all with no note at all (RISA-2815).
    expect(slices(undefined)).toMatchObject({ slices: [1, 2, 3, 4, 5], all: null });
  });

  it("the code brief's parts, in order", () => {
    const input = { principles: "p", plan: { topic: "t", text: "## Slice 1: x\n", prd: null }, code: CODE };
    expect(names("code", input)).toEqual([
      "intro",
      "job",
      "card",
      "code-checks",
      "slices",
      "diff",
      "what-to-ask",
      "commandments",
      "evidence",
      "answer",
    ]);
    expect(partOf("code", input, "job")).toMatchObject({ kind: "code", round: 1 });
    const again = { ...input, earlier: "- blocker a.mjs:1 slice 1: x", code: { ...CODE, round: 2 } };
    expect(names("code", again).slice(-3)).toEqual(["evidence", "last-round", "answer"]);
  });

  it("the plan and code briefs carry the commandments, saying whether any were passed; the others don't (RISA-2323)", () => {
    const code = { plan: { topic: "t", text: "## Slice 1: x\n", prd: null }, code: CODE };
    for (const [kind, extra] of [
      ["plan", {}],
      ["code", code],
    ]) {
      expect(partOf(kind, { ...extra, principles: "RULE-ONE\nRULE-TWO" }, "commandments").given).toBe(true);
      expect(partOf(kind, extra, "commandments").given).toBe(false);
    }
    for (const kind of ["ask", "land", "stall", "hard"])
      expect(names(kind, { principles: "RULE-ONE" })).not.toContain("commandments");
  });

  it("the code brief says how the running topics' hot files read (RISA-2117)", () => {
    const hotOf = (hot) =>
      partOf(
        "code",
        { principles: "p", plan: { topic: "t", text: "## Slice 1: s\n", prd: null }, code: { ...CODE, hot } },
        "code-checks",
      );
    const running = { ok: true, running: [{ topic: "fixes-perf", hot: ["loops/skeptics.mjs"] }] };
    expect(hotOf(running)).toMatchObject({ hot: "listed", topics: ["fixes-perf"] });
    // A registry that couldn't be read says so, never an empty list.
    expect(hotOf({ ok: false, error: "REGISTRY-DOWN" })).toMatchObject({ hot: "unread", topics: [] });
    expect(hotOf({ ok: true, running: [] })).toMatchObject({ hot: "none", topics: [] });
    expect(hotOf(undefined)).toMatchObject({ hot: "not passed", topics: [] });
  });

  it("merges a project's slice-rules additions into the rules the plan and code briefs embed (RISA-2117)", () => {
    const proj = mkdtempSync(join(root, "slice-rules-"));
    cpSync(FIXTURE, proj, { recursive: true });
    writeFileSync(
      join(proj, "docs/slice-rules.md"),
      "# Slice rules: fixture\n\n## No-go areas\n\n- PROJECT-NO-GO the billing ledger.\n\n## Code checks\n\n- **PROJECT-CHECK a raw SQL string:** a follow-up.\n",
    );
    const config = JSON.parse(readFileSync(join(proj, "risa.json"), "utf8"));
    config.roles["slice-rules"] = { additions: "docs/slice-rules.md" };
    const merged = readRules(proj, config).sliceRules.split("\n");
    expect(merged).toContain("- PROJECT-NO-GO the billing ledger.");
    expect(merged).toContain("- **PROJECT-CHECK a raw SQL string:** a follow-up.");
    expect(rules().sliceRules.split("\n")).not.toContain("- PROJECT-NO-GO the billing ledger.");
  });

  it("the plan brief caps the evidence's path hints at 10", () => {
    const hints = Array.from({ length: 12 }, (_, i) => `hint: loops/a.mjs:${i} why`).join("\n");
    expect(partOf("plan", { evidence: hints }, "evidence")).toMatchObject({ hints: 10, dropped: 2 });
    expect(partOf("plan", { evidence: "hint: a.mjs:1 why" }, "evidence")).toMatchObject({
      hints: 1,
      dropped: 0,
    });
  });

  it("refuses a design brief as retired", () => {
    const plan = { topic: "d", text: "# d plan\n", prd: null };
    expect(refusal(() => parts("design", { plan }))).toBe("retired");
  });

  it("pass 2 of a plan carries pass 1's redesign before the answer; no other brief has an earlier round (RISA-1551)", () => {
    expect(names("plan")).not.toContain("last-round");
    expect(names("plan", { earlier: "- FINDING-1: a wrong approach\n" }).slice(-2)).toEqual([
      "last-round",
      "answer",
    ]);
    for (const kind of ["ask", "land", "stall", "hard"])
      expect(refusal(() => parts(kind, { earlier: "y" }))).toBe("stray-earlier");
  });

  it("a plan brief with a topic carries the PRD's card, or says it has none; without one it has no card part (card-gate)", () => {
    const CARD =
      '## Card\n\nAsk a12 · answered: "Build it as carded"\n\n> CARD-LINE one\n>\n> CARD-LINE two\n';
    const prd = `# t PRD\n\nPRD-LINE\n\n${CARD}`;
    const card = (prdText) => partOf("plan", { plan: { topic: "t", text: null, prd: prdText } }, "card");
    expect(card(prd).card).toBe("answered");
    expect(names("plan", { plan: { topic: "t", text: null, prd } }).slice(-2)).toEqual(["card", "answer"]);
    expect(card(prd.replace(/answered: .*/, "not waited (no-card-wait)")).card).toBe("not waited");
    expect(card("# t PRD\n").card).toBe("none");
    expect(card(null).card).toBe("none");
    expect(names("plan")).not.toContain("card");
    expect(refusal(() => parts("land", { plan: { topic: "t", text: null } }))).toBe("stray-plan");
    expect(refusal(() => parts("plan", { plan: { topic: "", text: null } }))).toBe("plan-topic");
  });

  it("refuses an empty evidence, another kind and a code brief without its topic, tip or round", () => {
    expect(refusal(() => parts("ask", { evidence: " \n" }))).toBe("evidence");
    expect(refusal(() => parts("other"))).toBe("kind");
    const plan = { topic: "t", text: null, prd: null };
    expect(refusal(() => parts("code", { code: CODE }))).toBe("plan-topic");
    expect(refusal(() => parts("code", { plan, code: { ...CODE, tip: "abc1234" } }))).toBe("tip");
    expect(refusal(() => parts("code", { plan, code: { ...CODE, round: 0 } }))).toBe("round");
    expect(refusal(() => parts("code", { plan, code: { ...CODE, round: 4 } }))).toBe("round-4");
  });

  it("refuses docs that lost the never list", () => {
    const docs = mkdtempSync(join(root, "docs-"));
    mkdirSync(join(docs, "docs/agents"), { recursive: true });
    mkdirSync(join(docs, "plans"));
    writeFileSync(join(docs, "docs/agents/preferences.md"), "# Preferences\n");
    writeFileSync(join(docs, "docs/agents/planner.md"), "## What to ask\n\nx\n\n## The skeptic pass\n\ny\n");
    writeFileSync(join(docs, "plans/fixes-rules.md"), "# Rules\n\nz\n");
    const config = {
      paths: { plans: "plans", preferences: "docs/agents/preferences.md" },
      roles: { planner: { replacement: "docs/agents/planner.md" } },
    };
    expect(refusal(() => readRules(docs, config))).toBe("never-list-missing");
    rmSync(join(docs, "plans/fixes-rules.md"));
    expect(refusal(() => readRules(docs, config))).toBe("doc-missing");
    writeFileSync(join(docs, "plans/fixes-rules.md"), "# Rules\n\nz\n");
    expect(refusal(() => readRules(docs, { ...config, paths: { plans: "plans" } }))).toBe("doc-unnamed");
  });
});

describe("the commands", () => {
  const prd = (...args) => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    delete env.RISA_SESSION;
    const r = spawnSync(process.execPath, [FRONT, ...args], { encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const listed = (...args) => JSON.parse(prd("skeptic", "list", ...args, "--json").out);
  const briefOf = (kind, file, ...args) => {
    const r = prd("prompt", "skeptic", kind, "--evidence", file, ...args, "--parts");
    expect(r.code).toBe(0);
    return JSON.parse(r.out);
  };

  it("records and lists a verdict", () => {
    const made = prd(
      "skeptic",
      "record",
      "--kind",
      "land",
      "--verdict",
      "go",
      "--why",
      "plain flake",
      "--tip",
      TIP,
      "--action",
      "force",
      "--topic",
      "t",
      "--session",
      "prd-t",
    );
    expect(made.err).toBe("");
    expect(made.out.trim()).toBe("s1");
    expect(prd("skeptic").code).toBe(0);
    expect(listed("--topic", "other")).toEqual([]);
    expect(listed("--topic", "t")[0]).toMatchObject({
      id: "s1",
      kind: "land",
      action: "force",
      verdict: "go",
      why: "plain flake",
      session: "prd-t",
      tip: TIP,
    });
  });

  it("records what an ask verdict judged", () => {
    const made = prd(
      "skeptic",
      "record",
      "--kind",
      "ask",
      "--verdict",
      "decide",
      "--why",
      "reversible",
      "--option",
      "keep",
      "--question",
      Q,
      "--offer",
      "keep",
      "--offer",
      "drop",
      "--defaults",
      "--topic",
      "t",
    );
    expect(made.code).toBe(0);
    expect(getRecord(dir, "s1")).toMatchObject({
      questionHash: HASH,
      askerClass: "defaults",
      option: "keep",
    });
  });

  it("records a hard verdict with its trigger and prints Fable's brief", () => {
    const made = prd(
      "skeptic",
      "record",
      "--kind",
      "hard",
      "--verdict",
      "user",
      "--why",
      "a lane stop is the user's",
      "--trigger",
      "running",
      "--question",
      Q,
      "--offer",
      "keep",
      "--offer",
      "drop",
      "--waits",
      "--topic",
      "t",
    );
    expect(made.err).toBe("");
    expect(listed()[0]).toMatchObject({
      kind: "hard",
      trigger: "running",
      verdict: "user",
      questionHash: HASH,
    });
    const file = join(dir, "evidence.md");
    writeFileSync(file, "two charters disagree\n");
    const brief = briefOf("hard", file);
    expect(brief.find((p) => p.part === "job").kind).toBe("hard");
    expect(brief.some((p) => "text" in p)).toBe(false);
  });

  it("refuses a bad verdict and files nothing", () => {
    const r = prd("skeptic", "record", "--kind", "ask", "--verdict", "go", "--why", "x", "--topic", "t");
    expect(r.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("a plan brief with --topic shows the card of the PRD in the worktree it runs in: a repo topic, no store, nothing on the trunk", () => {
    const wt = mkdtempSync(join(root, "wt-"));
    spawnSync("git", ["-C", wt, "init", "-q"]);
    mkdirSync(join(wt, "plans"));
    writeFileSync(
      join(wt, "plans/t-prd.md"),
      '# t PRD\n\n## Card\n\nAsk a7 · answered: "Build it as carded"\n\n> WORKTREE-CARD\n',
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    const r = spawnSync(
      process.execPath,
      [join(HERE, "asks", "skeptic.ts"), "brief", "plan", "--topic", "t", "--evidence", file, "--parts"],
      {
        cwd: wt,
        encoding: "utf8",
        env,
      },
    );
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout).find((p) => p.part === "card").card).toBe("answered");
  });

  it("a builder topic's plan brief judges its waves, and carries no model mark, slice size or slice rules; any other's does (RISA-4686)", () => {
    const repo = mkdtempSync(join(root, "parts-"));
    runGroup("git", ["-C", repo, "init", "-q"]);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `lamp` | builder | — | — | notes |\n| `wick` | — | — | — | notes |\n\n## Items\n",
    );
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the plan\n");
    const planBrief = (topic, ...more) => {
      const env = {
        ...process.env,
        RISA_SKEPTIC_DIR: dir,
        RISA_CONFIG: join(FIXTURE, "risa.json"),
        RISA_MACHINE_CONFIG: "",
        RISA_HUB_URL: "",
        RISA_MAIN: repo,
      };
      const args = ["brief", "plan", "--topic", topic, "--evidence", file, ...more];
      return runGroup(process.execPath, [join(HERE, "asks", "skeptic.ts"), ...args], {
        cwd: repo,
        encoding: "utf8",
        env,
      }).stdout;
    };
    const names = (topic) => JSON.parse(planBrief(topic, "--parts")).map((p) => p.part);
    expect(names("lamp")).not.toContain("slice-rules");
    expect(names("wick")).toContain("slice-rules");
    const marked = planBrief("lamp");
    expect(marked).toContain(planChecklist(true));
    expect(marked).not.toContain("Model: sonnet");
    expect(planBrief("wick")).toContain("Model: sonnet");
  });

  it("prints a brief from an evidence file and refuses a missing one", () => {
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the failing test is unrelated\n");
    expect(briefOf("land", file).map((p) => p.part)).toEqual([
      "intro",
      "job",
      "what-to-ask",
      "fix-rules",
      "evidence",
      "answer",
    ]);
    // Without --parts, the brief itself.
    const ok = prd("prompt", "skeptic", "land", "--evidence", file);
    expect(ok.code).toBe(0);
    expect(ok.out.trim()).not.toBe("");
    const missing = prd("prompt", "skeptic", "land", "--evidence", join(dir, "none.md"));
    expect(missing.code).toBe(1);
    expect(missing.out).toBe("");
    expect(prd("prompt", "skeptic", "land").code).toBe(1);
  });
});

describe("the design kind retired", () => {
  const git = (cwd, ...a) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" });

  /** A throwaway main checkout with a design row and its plan, named in a temp machine config. */
  function project() {
    const repo = mkdtempSync(join(root, "start-"));
    git(repo, "init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(repo, "config", k, v);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `d` | design | — | — | notes |\n\n## Items\n",
    );
    writeFileSync(join(repo, "plans/d-plan.md"), "# Plan: d\n\n## Slice 1: a thing\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const machine = join(repo, ".git", "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo, work: true }] }));
    const env = {
      ...process.env,
      RISA_SKEPTIC_DIR: dir,
      RISA_MACHINE_CONFIG: machine,
      SAMPLE_STACK_STATE: join(repo, ".git", "stack-state"),
      BACKLOG_BY: "",
    };
    delete env.RISA_SESSION;
    const prd = (...args) => {
      const r = spawnSync(process.execPath, [FRONT, ...args], { cwd: repo, encoding: "utf8", env });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    return { repo, prd };
  }

  it("refuses `prompt skeptic design` and `record --kind design`, and records nothing", () => {
    const { prd } = project();
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = prd("prompt", "skeptic", "design", "--topic", "d", "--evidence", evidence);
    expect(brief.code).toBe(1);
    expect(brief.out).toBe("");
    const record = prd(
      ...["skeptic", "record", "--kind", "design", "--topic", "d", "--verdict", "go", "--why", "holds up"],
    );
    expect(record.code).toBe(1);
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass with --pass through the command", () => {
    const { prd } = project();
    const base = ["skeptic", "record", "--kind", "plan", "--topic", "d", "--why", "the approach is wrong"];
    expect(prd(...base, "--verdict", "go", "--pass", "2").code).toBe(1);
    expect(prd(...base, "--verdict", "redesign", "--pass", "1").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "2").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "3").code).toBe(1);
    expect(listRecords(dir).map((r) => [r.verdict, r.pass])).toEqual([
      ["redesign", 1],
      ["go", 2],
    ]);
  });

  it("starts a design topic with no design review", () => {
    const { repo, prd } = project();
    prd("start", "d");
    expect(git(repo, "branch", "--list", "prd/d").stdout.trim()).not.toBe("");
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

describe("a code review's round 3 (RISA-2916)", () => {
  let repo;
  const git = (...a) => {
    const r = runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file) => {
    writeFileSync(join(repo, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  const run = (...args) => {
    const env = {
      ...process.env,
      RISA_SKEPTIC_DIR: dir,
      RISA_CONFIG: join(FIXTURE, "risa.json"),
      BACKLOG_BY: "",
    };
    delete env.RISA_SESSION;
    delete env.RISA_WATCH_DIR;
    return runGroup(process.execPath, [SKEPTIC, ...args], { cwd: repo, encoding: "utf8", env }).status;
  };
  const file = (text) => {
    const f = join(dir, `answer-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(f, text);
    return f;
  };
  const brief = (tip, round) =>
    run(
      "brief",
      "code",
      "--topic",
      "t",
      "--tip",
      tip,
      "--round",
      String(round),
      "--evidence",
      file("diff: x\n"),
    );
  const record = (tip, round) =>
    run(
      "record",
      "--kind",
      "code",
      "--verdict",
      "go",
      "--why",
      "w",
      "--topic",
      "t",
      "--tip",
      tip,
      "--round",
      String(round),
      "--findings",
      file("go\nw\n"),
    );
  const blockers = (tip, round) =>
    recordVerdict(dir, { kind: "code", verdict: "blockers", why: "w", topic: "t", tip, round });
  const rounds = () => listRecords(dir).map((r) => [r.verdict, r.round]);
  const refused = (tip, round) => codeRoundRefusal(dir, "t", tip, repo, round)?.code ?? null;

  // A throwaway repo: the fixture's trunk is dev, with a topic branch off it.
  const initRepo = () => {
    repo = mkdtempSync(join(root, "round3-"));
    git("init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `t` | — | — | — | notes |\n\n## Items\n",
    );
    writeFileSync(join(repo, "plans/t-plan.md"), "# Plan: t\n\n## Slice 1: ONE\n\nStack: no\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    git("checkout", "-q", "-b", "prd/t");
  };

  it("a tip past a go is a new round 1, and one past blockers still refuses round 1 (RISA-3079)", () => {
    initRepo();
    const wave1 = commit("wave1.txt");
    const fix = commit("fix.txt");
    const wave2 = commit("wave2.txt");
    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: wave1, round: 1 });
    // A later wave past a go is reviewed whole: round 1, not round 2's narrowed brief.
    expect(refused(wave2, 1)).toBeNull();
    expect(brief(wave2, 1)).toBe(0);
    blockers(wave2, 1);
    const past = commit("fix2.txt");
    expect(refused(past, 1)).toBe("round-mismatch");
    expect(codeRoundRefusal(dir, "t", past, repo, 1)?.message).toMatch(/--round 2/);
    expect(refused(past, 2)).toBeNull();
    // The fix between the go and the blocked wave is still a round 1 of its own.
    expect(refused(fix, 1)).toBeNull();
  });

  it("a fix past a go is its round 2, briefed from the go's tip; an unrelated tip is round 1 (RISA-3145)", () => {
    initRepo();
    const base = git("rev-parse", "HEAD");
    const a = commit("wave.txt");
    git("checkout", "-q", "-b", "side", base);
    const other = commit("other.txt");
    git("checkout", "-q", "prd/t");
    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: a, round: 1 });
    const b = commit("ci-fix.txt");
    expect(refused(b, 2)).toBeNull();
    expect(brief(b, 2)).toBe(0);
    expect(codeBriefBase(dir, "t", b, repo, "dev")).toBe(a);
    expect(record(b, 2)).toBe(0);
    // The go's own tip, and a tip not descending from it, are no fix past it.
    expect(refused(a, 2)).toBe("round-mismatch");
    expect(refused(other, 1)).toBeNull();
    expect(refused(other, 2)).toBe("round-mismatch");
  });

  it("takes a round-3 brief and go on a fix past round-2 blockers, and refuses one past none, and round 4", () => {
    initRepo();
    const wave = commit("wave.txt");
    const fix1 = commit("fix1.txt");
    const fix2 = commit("fix2.txt");
    const fix3 = commit("fix3.txt");

    blockers(wave, 1);
    // Past only round-1 blockers: no round 3.
    expect(refused(fix1, 3)).toBe("round-3-unblocked");
    expect(brief(fix1, 3)).not.toBe(0);
    expect(record(fix1, 3)).not.toBe(0);
    expect(rounds()).toEqual([["blockers", 1]]);

    blockers(fix1, 2);
    // The blocked tip itself is no fix past it.
    expect(refused(fix1, 3)).toBe("round-3-unblocked");
    expect(record(fix1, 3)).not.toBe(0);
    expect(refused(fix2, 3)).toBeNull();
    expect(brief(fix2, 3)).toBe(0);
    expect(record(fix2, 3)).toBe(0);
    expect(rounds()).toEqual([
      ["blockers", 1],
      ["blockers", 2],
      ["go", 3],
    ]);
    expect(codeGo(dir, "t", fix2, "dev", repo).ok).toBe(true);

    // Round 4 never runs: asked for, or a fix past round-3 blockers.
    expect(refused(fix2, 4)).toBe("round-4");
    expect(refusal(() => blockers(fix2, 4))).toBe("round-4");
    expect(brief(fix2, 4)).not.toBe(0);
    expect(record(fix2, 4)).not.toBe(0);
    blockers(fix2, 3);
    expect(refused(fix3, 3)).toBe("round-4");
    expect(refused(fix3, 2)).toBe("round-4");
    expect(refused(fix2, 3)).toBe("round-4");
    expect(brief(fix3, 2)).not.toBe(0);
    expect(record(fix3, 2)).not.toBe(0);
    expect(brief(fix3, 3)).not.toBe(0);
    expect(record(fix3, 3)).not.toBe(0);
    expect(listRecords(dir)).toHaveLength(4);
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
