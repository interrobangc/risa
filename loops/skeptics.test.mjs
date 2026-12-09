// The skeptic: the store, the pure checker and the brief against throwaway
// directories, and `pnpm prd skeptic` / `prompt skeptic` through prd.sh with
// RISA_SKEPTIC_DIR set. Nothing reads or writes the real .loops/.skeptic. The brief's
// rules come from the fixture project (fixture-project/).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESIGN_RETIRED,
  EVERY_FAULT,
  PLAN_SKIP,
  SKEPTIC_CHECKLIST,
  SLICE_SIZE_RULE,
  SkepticError,
  TRIGGERS,
  VERDICTS,
  checkFable,
  checkRecord,
  formatRecords,
  getRecord,
  listRecords,
  markPlanStart,
  maxAgeMin,
  questionHash,
  readRules,
  recordVerdict,
  planChecklist,
  skepticBrief,
  useRecord,
} from "./skeptics.mjs";
import { codeGo } from "./landing/land-skeptic.ts";
import { runGroup, tempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
// The brief's rules come from the fixture project's docs, never this repo's.
const FIXTURE = join(HERE, "fixture-project");
const PRD_SH = join(HERE, "prd.sh");
const SKEPTIC = join(HERE, "skeptic.mjs");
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
    expect(() => recordVerdict(dir, { kind, verdict, why: "x", topic: "t" })).toThrow(/answers/);
    expect(listRecords(dir)).toEqual([]);
  });

  it("refuses a design record, naming the plan pass", () => {
    for (const verdict of ["go", "findings", "conflict"])
      expect(() => recordVerdict(dir, { kind: "design", verdict, why: "x", topic: "t" })).toThrow(
        DESIGN_RETIRED,
      );
    expect(DESIGN_RETIRED).toMatch(/prompt skeptic plan/);
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass's findings and redesign with their pass, and an old send-back still", () => {
    expect(plan({ verdict: "findings" })).toMatchObject({ verdict: "findings", pass: 1 });
    expect(getRecord(dir, plan({ verdict: "redesign", pass: 1 }).id)).toMatchObject({ pass: 1 });
    expect(plan()).toMatchObject({ verdict: "send-back", pass: 1 });
    expect(() => land({ pass: 1 })).toThrow(/only a plan verdict has a pass/);
  });

  it("takes pass 2 only after a pass-1 redesign since the draft began, and never pass 3", () => {
    expect(() => plan({ verdict: "go", pass: 2 })).toThrow(/only a pass-1 redesign/);
    plan({ verdict: "findings" });
    expect(() => plan({ verdict: "go", pass: 2 })).toThrow(/only a pass-1 redesign/);
    plan({ verdict: "redesign", now: Date.now() - 60_000 });
    // A replan's draft (a newer start stamp) doesn't count the old draft's redesign.
    markPlanStart(dir, "t", Date.now() - 30_000);
    expect(() => plan({ verdict: "go", pass: 2 })).toThrow(/only a pass-1 redesign/);
    plan({ verdict: "redesign", now: Date.now() - 10_000 });
    expect(plan({ verdict: "findings", pass: 2 })).toMatchObject({ pass: 2 });
    expect(() => plan({ verdict: "go", pass: 3 })).toThrow(/no third pass/);
  });

  it("needs a one-line why, a topic and a known kind", () => {
    expect(() => land({ why: " " })).toThrow(/why/);
    expect(() => land({ why: "one\ntwo" })).toThrow(/one line/);
    expect(() => land({ topic: "" })).toThrow(/topic/);
    expect(() => recordVerdict(dir, { kind: "other", verdict: "go", why: "x", topic: "t" })).toThrow(/kind/);
  });

  it("binds a land verdict to a known action and a full tip", () => {
    expect(() => land({ action: "merge" })).toThrow(/action/);
    expect(() => land({ action: "decline" })).toThrow(/action/);
    expect(() => land({ tip: "abc1234" })).toThrow(/full tip/);
    expect(land({ action: "decline PRRT_1" }).action).toBe("decline PRRT_1");
    expect(() => plan({ tip: TIP })).toThrow(/only a land/);
  });

  it("needs an ask verdict's question and class", () => {
    expect(() => ask({ question: "" })).toThrow(/question/);
    expect(() => ask({ askerClass: null })).toThrow(/class/);
    expect(() => plan({ question: Q })).toThrow(/only an ask/);
  });

  it("refuses a decide on a --waits question when it is recorded", () => {
    expect(() => decide({ askerClass: "waits" })).toThrow(SkepticError);
    expect(() => decide({ askerClass: "waits" })).toThrow(/user's/);
    expect(listRecords(dir)).toEqual([]);
    expect(ask({ askerClass: "waits" }).verdict).toBe("ask");
  });

  it("makes a decide name one of the options, and only a decide", () => {
    expect(() => decide({ option: "neither" })).toThrow(/options/);
    expect(() => ask({ option: "keep" })).toThrow(/only a decide/);
  });

  it("spends a record once", () => {
    const r = ask();
    expect(useRecord(dir, r.id, wantAsk(), { now: NOW }).usedAt).toBeTruthy();
    expect(getRecord(dir, r.id).usedAt).toBeTruthy();
    expect(() => useRecord(dir, r.id, wantAsk(), { now: NOW })).toThrow(/already used/);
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
      expect(checkRecord(r, wantLand(), { now: NOW + 6 * 60_000 }).reason).toMatch(/over 5 minutes/);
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
    ["another topic", () => land(), wantLand({ topic: "other" }), /is for t/],
    ["another tip", () => land(), wantLand({ tip: OTHER_TIP }), /judged a{7}/],
    ["another action", () => land(), wantLand({ action: "no-review" }), /judged "force"/],
    [
      "a decline go for --force",
      () => land({ action: "decline PRRT_1" }),
      wantLand(),
      /judged "decline PRRT_1"/,
    ],
    ["a no", () => land({ verdict: "no", why: "a real bug" }), wantLand(), /said no: a real bug/],
    ["an ask record", () => ask(), wantLand(), /not a landing/],
  ])("refuses a landing on %s", (_name, make, wanted, reason) => {
    const r = check(make(), wanted);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(reason);
  });

  it("refuses no record, an old one and a future one, and honours the limit", () => {
    expect(check(null, wantLand()).reason).toMatch(/no such/);
    const r = land();
    expect(check(r, wantLand(), { now: NOW + 60 * 60_000 }).ok).toBe(true);
    expect(check(r, wantLand(), { now: NOW + 60 * 60_000 + 1 }).reason).toMatch(/over 60 minutes/);
    expect(check(r, wantLand(), { now: NOW + 6 * 60_000, maxMin: 5 }).reason).toMatch(/over 5 minutes/);
    expect(check(r, wantLand(), { now: NOW - 1 }).reason).toMatch(/usable time/);
    expect(check({ ...r, at: "soon" }, wantLand()).reason).toMatch(/usable time/);
  });

  it("refuses a used record", () => {
    const r = ask();
    useRecord(dir, r.id, wantAsk(), { now: NOW });
    expect(check(getRecord(dir, r.id), wantAsk()).reason).toMatch(/already used/);
  });

  it("lets an ask take an ask verdict, a land no and a plan send-back", () => {
    expect(check(ask(), wantAsk())).toEqual({ ok: true });
    expect(check(land({ verdict: "no" }), wantAsk())).toEqual({ ok: true });
    expect(check(plan(), wantAsk())).toEqual({ ok: true });
  });

  it("lets an ask take a plan pass's findings or redesign (a your-call finding), never its go", () => {
    expect(check(plan({ verdict: "findings" }), wantAsk())).toEqual({ ok: true });
    expect(check(plan({ verdict: "redesign", pass: 1 }), wantAsk())).toEqual({ ok: true });
    expect(check(plan({ verdict: "go" }), wantAsk()).reason).toMatch(/plan go: nothing to ask/);
  });

  it.each([
    ["a decide, pointing at --decided", () => decide(), wantAsk(), /--decided --skeptic/],
    ["a land go", () => land(), wantAsk(), /land go/],
    ["a plan go", () => plan({ verdict: "go" }), wantAsk(), /plan go/],
    ["another question", () => ask(), wantAsk({ questionHash: questionHash("Else?", OPTIONS) }), /another/],
    ["other options", () => ask(), wantAsk({ questionHash: questionHash(Q, ["keep"]) }), /another/],
    ["another class", () => ask(), wantAsk({ askerClass: "waits" }), /--defaults question/],
    ["another topic", () => ask(), wantAsk({ topic: "other" }), /is for t/],
  ])("refuses an ask on %s", (_name, make, wanted, reason) => {
    const r = check(make(), wanted);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(reason);
  });

  it("names the configured command in a decide's refusal, not a literal one", () => {
    const saved = process.env.RISA_CONFIG;
    process.env.RISA_CONFIG = join(FIXTURE, "risa.json");
    try {
      expect(check(decide(), wantAsk()).reason).toContain("pnpm prd ask --decided --skeptic");
    } finally {
      if (saved === undefined) delete process.env.RISA_CONFIG;
      else process.env.RISA_CONFIG = saved;
    }
  });

  it("files a decision only from a matching decide on a defaulting question", () => {
    expect(check(decide(), wantDecided())).toEqual({ ok: true });
    expect(check(ask(), wantDecided()).reason).toMatch(/isn't a decide/);
    expect(check(decide(), wantDecided({ chose: "drop" })).reason).toMatch(/chose "keep"/);
    expect(check(decide(), wantDecided({ questionHash: "x" })).reason).toMatch(/another/);
    expect(check(decide(), wantDecided({ askerClass: "waits" })).reason).toMatch(/user's/);
    expect(check({ ...decide(), askerClass: "waits" }, wantDecided()).reason).toMatch(/user's/);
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
    expect(() => stall({ verdict: "go" })).toThrow(/answers restart, leave or ask/);
    expect(() => stall({ slice: null })).toThrow(/names its slice/);
    expect(() => stall({ askerClass: null })).toThrow(/--defaults, or --waits/);
    expect(() => stall({ question: Q })).toThrow(/no question/);
    expect(() => ask({ slice: "4" })).toThrow(/only a stall verdict names a slice/);
  });

  it("refuses restart or leave on a never-list step: only ask", () => {
    expect(() => stall({ askerClass: "waits" })).toThrow(
      /never list is the user's: a stall skeptic can only ask/,
    );
    expect(() => stall({ askerClass: "waits", verdict: "leave" })).toThrow(/can only ask/);
    expect(stall({ askerClass: "waits", verdict: "ask" })).toMatchObject({
      verdict: "ask",
      askerClass: "waits",
    });
  });

  it("lets an ask take its ask verdict on a question naming the slice", () => {
    expect(check(stall({ verdict: "ask" }), wantStall())).toEqual({ ok: true });
    expect(check(stall({ verdict: "ask" }), wantStall({ question: "Restart t-4?" }))).toEqual({ ok: true });
    expect(check(stall({ verdict: "ask" }), wantStall({ question: "Restart slice 5?" })).reason).toMatch(
      /name "slice 4"/,
    );
    expect(check(stall(), wantStall()).reason).toMatch(/stall restart: act on it/);
    expect(check(stall({ verdict: "leave" }), wantStall()).reason).toMatch(/stall leave/);
    const never = stall({ verdict: "ask", askerClass: "waits" });
    expect(check(never, wantStall()).reason).toMatch(/takes --waits/);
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
  const fable = (r, opts = {}) => checkFable(r, { now: NOW, ...opts });

  it("records decide with its trigger, question and offers, and lists the trigger", () => {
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
    expect(formatRecords(listRecords(dir))).toContain(`t  hard charters: decide "keep": the ledger`);
    expect(ask().trigger).toBeNull();
    for (const trigger of TRIGGERS) expect(hardUser({ trigger }).trigger).toBe(trigger);
  });

  it.each([
    ["no trigger", () => hard({ trigger: null }), /names its trigger/],
    ["an unknown trigger", () => hard({ trigger: "urgent" }), /names its trigger/],
    ["a trigger on a plan record", () => plan({ trigger: "running" }), /only a hard verdict has a trigger/],
    ["decide with waits", () => hard({ askerClass: "waits" }), /user's: .*answer user/],
    ["decide naming no offer", () => hard({ option: "neither" }), /one of the question's options/],
    ["no question", () => hard({ question: "" }), /a hard verdict needs the question/],
    ["no class", () => hard({ askerClass: null }), /a hard verdict needs the asker's class/],
    ["repeated offers", () => hard({ offers: ["keep", "keep"] }), /must differ/],
    ["an ask verdict", () => hard({ verdict: "ask", option: null }), /answers decide or user/],
  ])("refuses a hard record with %s", (_name, make, reason) => {
    expect(make).toThrow(reason);
    expect(listRecords(dir)).toEqual([]);
  });

  it("lets an ask take a hard user for its question and class, and sends a decide to --decided", () => {
    expect(check(hardUser(), wantAsk())).toEqual({ ok: true });
    expect(check(hardUser(), wantAsk({ questionHash: questionHash("Else?", OPTIONS) })).reason).toMatch(
      /another question/,
    );
    const never = hardUser({ askerClass: "waits" });
    expect(check(never, wantAsk()).reason).toMatch(/--waits question, not --defaults/);
    expect(check(never, wantAsk({ askerClass: "waits" }))).toEqual({ ok: true });
    expect(check(hard(), wantAsk()).reason).toMatch(/ask --decided --skeptic s\d+/);
  });

  it("files a hard decide as a decision for its question and option", () => {
    expect(check(hard(), wantDecided())).toEqual({ ok: true });
    expect(check(hard(), wantDecided({ chose: "drop" })).reason).toMatch(/chose "keep"/);
    expect(check(hard(), wantDecided({ questionHash: "x" })).reason).toMatch(/another/);
    expect(check(hardUser(), wantDecided()).reason).toMatch(/isn't a decide/);
  });

  it("lets a fleet write use only a filed, fresh hard decide, and spends nothing", () => {
    const r = hard();
    expect(fable(r).reason).toBe(`${r.id} isn't filed yet: ask --decided --skeptic ${r.id} first`);
    const user = hardUser();
    useRecord(dir, user.id, wantAsk(), { now: NOW });
    expect(fable(getRecord(dir, user.id)).reason).toBe(`${user.id} is Fable's user: the call is the user's`);
    const a = decide();
    useRecord(dir, a.id, wantDecided(), { now: NOW });
    expect(fable(getRecord(dir, a.id)).reason).toBe(`${a.id} is an ask record, not Fable's`);
    expect(fable(null).reason).toMatch(/no such/);
    useRecord(dir, r.id, wantDecided(), { now: NOW });
    const filed = getRecord(dir, r.id);
    expect(fable(filed, { now: NOW + 61 * 60_000 }).reason).toBe(`${r.id} is over 60 minutes old`);
    expect(fable(filed, { now: NOW + 6 * 60_000, maxMin: 5 }).reason).toMatch(/over 5 minutes/);
    expect(fable(filed, { now: NOW + 30 * 60_000 })).toEqual({ ok: true });
    expect(fable(getRecord(dir, r.id), { now: NOW + 31 * 60_000 })).toEqual({ ok: true });
  });
});

describe("the brief", () => {
  const rules = () => readRules(FIXTURE);
  const preferencesNever = () =>
    /Never \(`--waits`\): (.+?) \(fixture, /.exec(
      readFileSync(join(FIXTURE, "docs/preferences.md"), "utf8"),
    )[1];

  it("reads the never list as the preferences doc has it", () => {
    expect(rules().neverList).toBe(preferencesNever().replace(/\.$/, ""));
    expect(rules().whatToAsk).toContain("costly to undo");
    expect(rules().whatToAsk).not.toContain("**Unattended**");
    expect(rules().fixesRules).toBe("A fix wave takes small fixes, one slice each.");
  });

  it("drops the never list's own period, so a brief ends it with one (RISA-2315)", () => {
    expect(preferencesNever()).toMatch(/when unsure\.$/);
    expect(rules().neverList).toMatch(/when unsure$/);
    for (const kind of ["ask", "land", "plan", "stall", "hard"])
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).not.toContain("unsure..");
  });

  it.each([
    ["ask", ["decide <option>", "**ask**", "always ask"]],
    ["land", ["**go**", "**no**"]],
    ["plan", ["**go**", "**findings**", "**redesign**", "`go | findings | redesign`", "A slice too big"]],
    ["stall", ["**restart**", "**leave**", "**ask**", "restarted once", "never resets, cleans or removes"]],
    ["hard", ["`decide <option> | user`", "**user**", "always user", "A charter edit is always user"]],
  ])("the %s brief has the evidence, the never list and its verdict words", (kind, words) => {
    const brief = skepticBrief(kind, { evidence: "EVIDENCE-LINE", rules: rules() });
    expect(brief).toContain("EVIDENCE-LINE");
    expect(brief).toContain(preferencesNever());
    expect(brief).toContain("What is worth asking");
    if (kind !== "ask") expect(brief.includes("The fix topics")).toBe(kind !== "plan");
    for (const word of words) expect(brief).toContain(word);
  });

  it("embeds the fix topics' rules in an ask brief only for a fix topic, and in the stall and land briefs always", () => {
    const fixes = "### The fix topics\n\n" + rules().fixesRules;
    const ask = (input) => skepticBrief("ask", { evidence: "x", rules: rules(), ...input });
    expect(ask({ plan: { topic: "doc-tools", text: null } })).not.toContain(fixes);
    expect(ask({ plan: { topic: "fixes-perf", text: null } })).toContain(fixes);
    expect(ask({ evidence: "Topic: `fixes-perf`\nShould I?" })).toContain(fixes);
    expect(ask({ evidence: "Topic: doc-tools\nShould I?" })).not.toContain(fixes);
    const none = ask({});
    expect(none).not.toContain(fixes);
    expect(none).toContain("plans/fixes-rules.md");
    for (const kind of ["stall", "land"])
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).toContain(fixes);
  });

  it("the plan brief judges a slice's size but leaves the mechanical rules to check-plan; the others don't", () => {
    const brief = (kind) => skepticBrief(kind, { evidence: "x", rules: rules() });
    const plan = brief("plan");
    expect(plan).toContain(SLICE_SIZE_RULE);
    expect(SLICE_SIZE_RULE).toContain("judge its scope, not its counts");
    expect(SLICE_SIZE_RULE).toContain("split it into slices that each land on their own");
    expect(SLICE_SIZE_RULE).toContain("`check-plan --plan`");
    // The counts and the hot files are check-plan.mjs's (RISA-1121); a missing Blocked by
    // still reaches it through the handbook's skeptic pass until loops/docs/planner.md follows.
    // The slice rules doc it quotes names the hot file in test 4, the model test, so it is left out.
    const quoted = plan.indexOf("### The slice rules: Sonnet's four tests");
    expect(quoted).toBeGreaterThan(-1);
    const own = plan.slice(0, quoted) + plan.slice(plan.indexOf("\n## Commandments", quoted));
    for (const rule of [
      "about 4 files",
      "`Check:` names the one",
      "share its `Check:` file",
      "running topic's hot file",
      "prd list",
    ])
      expect(own).not.toContain(rule);
    for (const kind of ["ask", "land"]) expect(brief(kind)).not.toContain(SLICE_SIZE_RULE);
  });

  it("the plan brief carries the closed list once, before the slice-size rule, and the skip list; not the planner's own section", () => {
    const plan = skepticBrief("plan", { evidence: "x", rules: rules() });
    const titles = [...SKEPTIC_CHECKLIST.matchAll(/^\d\. \*\*(.+?):\*\*/gm)].map((m) => m[1]);
    expect(titles).toEqual([
      "A false premise about today's code",
      "A card breach",
      "Missed neighbours",
      "A call that is the user's",
      "A forced commandment breach",
      "A wrong model mark",
    ]);
    for (const title of titles) expect(plan.split(`**${title}:**`)).toHaveLength(2);
    expect(plan.indexOf(SKEPTIC_CHECKLIST)).toBeLessThan(plan.indexOf(SLICE_SIZE_RULE));
    expect(plan).toContain(PLAN_SKIP);
    expect(plan).toContain("**fix before build**");
    expect(plan).toContain("**your call**");
    // The planner handbook's _The skeptic pass_ (hold, second send-back) is the planner's, not the skeptic's.
    for (const text of ["**A second send-back**", "a question for the user"])
      expect(plan).not.toContain(text);
    expect(planChecklist()).not.toContain(PLAN_SKIP);
  });

  it("the code brief inlines only the slices the tip merged, else all and says so (RISA-2808)", () => {
    const text = [1, 2, 3, 4, 5].map((n) => `## Slice ${n}: s\n\nBODY-${n}\n`).join("\n");
    const brief = (mergeSubjects) =>
      skepticBrief("code", {
        evidence: "x",
        rules: rules(),
        principles: "p",
        plan: { topic: "t", text, prd: null },
        code: { tip: "a".repeat(40), round: 1, diffStat: " a.mjs | 1 +", mergeSubjects },
      });
    const has = (b) => [1, 2, 3, 4, 5].filter((n) => b.includes(`BODY-${n}`));
    const merged = brief([
      "fix(t): three (slice 3, RISA-1)",
      "Merge branch 'slice/t/4' into prd/t",
      "chore(t): merge prd/t into slice/t/1",
      "fix(other): five (slice 5, RISA-2)",
    ]);
    expect(has(merged)).toEqual([3, 4]);
    expect(merged).not.toContain("every slice is here");
    const none = brief(["chore(t): merge main into prd/t"]);
    expect(has(none)).toEqual([1, 2, 3, 4, 5]);
    expect(none).toContain("every slice is here");
    // A git failure (null) says the merges couldn't be read, not that none names a slice.
    const unread = brief(null);
    expect(has(unread)).toEqual([1, 2, 3, 4, 5]);
    expect(unread).toContain("couldn't be read");
    expect(unread).not.toContain("names a slice");
    // No list given (undefined) inlines all with no line at all (RISA-2815).
    const omitted = brief(undefined);
    expect(has(omitted)).toEqual([1, 2, 3, 4, 5]);
    expect(omitted).not.toContain("every slice is here");
  });

  it("the plan and code briefs carry the commandments passed, or the missing-doc note; the ask brief doesn't (RISA-2323)", () => {
    const code = { tip: "a".repeat(40), round: 1, diffStat: " a.mjs | 1 +" };
    const plan = { topic: "t", text: "## Slice 1: x\n", prd: null };
    const brief = (kind, principles) =>
      skepticBrief(kind, {
        evidence: "x",
        rules: rules(),
        principles,
        ...(kind === "code" ? { plan, code } : {}),
      });
    for (const kind of ["plan", "code"]) {
      const b = brief(kind, "RULE-ONE-TEXT\nRULE-TWO-TEXT");
      expect(b).toContain("## Commandments\n\nRULE-ONE-TEXT\nRULE-TWO-TEXT");
      expect(b.indexOf("## Commandments")).toBeLessThan(b.indexOf("## Your answer"));
      expect(brief(kind, "(MISSING-DOC-NOTE)")).toContain("## Commandments\n\n(MISSING-DOC-NOTE)");
    }
    const ask = brief("ask", "RULE-ONE-TEXT");
    expect(ask).not.toContain("## Commandments");
    expect(ask).not.toContain("RULE-ONE-TEXT");
    // The code brief's closed list names the breach, at the follow-up level.
    expect(brief("code", "r")).toMatch(
      /^7\. A commandment breach in new code\. A new breach of _Global code_ rule 2 .* is a blocker\./m,
    );
  });

  describe("the slice rules (RISA-2117)", () => {
    // The fixture project with a slice-rules additions file: a no-go line and a code check of its own.
    const withAdditions = () => {
      const proj = mkdtempSync(join(root, "slice-rules-"));
      cpSync(FIXTURE, proj, { recursive: true });
      writeFileSync(
        join(proj, "docs/slice-rules.md"),
        "# Slice rules: fixture\n\n## No-go areas\n\n- PROJECT-NO-GO the billing ledger.\n\n## Code checks\n\n- **PROJECT-CHECK a raw SQL string:** a follow-up.\n",
      );
      const config = JSON.parse(readFileSync(join(proj, "risa.json"), "utf8"));
      config.roles["slice-rules"] = { additions: "docs/slice-rules.md" };
      return readRules(proj, config);
    };
    const codeBrief = (r, hot) =>
      skepticBrief("code", {
        evidence: "x",
        rules: r,
        principles: "p",
        plan: { topic: "t", text: "## Slice 1: s\n\nBODY\n", prd: null },
        code: { tip: "a".repeat(40), round: 1, diffStat: " a.mjs | 1 +", hot },
      });

    it("the plan brief carries item 6 and the four tests; with additions, the project's no-go line", () => {
      const plan = skepticBrief("plan", { evidence: "x", rules: rules() });
      expect(plan.split("6. **A wrong model mark:**")).toHaveLength(2);
      expect(plan).toContain("**No judgment about meaning:**");
      expect(plan).toContain("- data migrations;");
      expect(plan).not.toContain("PROJECT-NO-GO");
      expect(skepticBrief("plan", { evidence: "x", rules: withAdditions() })).toContain("PROJECT-NO-GO");
      // The code checks are the code review's, never the plan's.
      expect(plan).not.toContain("A missed acceptance criterion");
    });

    it("the code brief carries item 8, the generic checks, a project's check and a running topic's hot file", () => {
      const hot = { ok: true, running: [{ topic: "fixes-perf", hot: ["loops/skeptics.mjs"] }] };
      const code = codeBrief(withAdditions(), hot);
      expect(code).toMatch(/^8\. \*\*The slice rules' code checks\*\*/m);
      expect(code).toContain("an unasked snapshot or golden update included");
      expect(code).toContain("**A missed acceptance criterion:** a blocker.");
      expect(code).toContain("PROJECT-CHECK a raw SQL string");
      expect(code).toContain("- `fixes-perf`: `loops/skeptics.mjs`");
      // Each closed list once; the plan's item 6 is the plan's.
      expect(code.split("Look only for these (the closed list)")).toHaveLength(2);
      expect(code.split("The slice rules' code checks**")).toHaveLength(2);
      expect(code).not.toContain("A wrong model mark");
      // A registry that couldn't be read says why, never an empty list.
      const unread = codeBrief(rules(), { ok: false, error: "REGISTRY-DOWN" });
      expect(unread).toContain("couldn't be read: REGISTRY-DOWN");
      expect(codeBrief(rules(), { ok: true, running: [] })).toContain("no other running topic");
    });
  });

  it("the plan brief caps the evidence's path hints at 10", () => {
    const hints = Array.from({ length: 12 }, (_, i) => `hint: loops/a.mjs:${i} why`).join("\n");
    const plan = skepticBrief("plan", { evidence: hints, rules: rules() });
    expect(plan).toContain("hint: loops/a.mjs:9 why");
    expect(plan).not.toContain("hint: loops/a.mjs:10 why");
    expect(plan).toMatch(/2 more path hints dropped/);
  });

  it("the plan checklist is the plan brief's own text, and only the plan brief's (RISA-1661)", () => {
    const list = planChecklist();
    for (const part of [SKEPTIC_CHECKLIST, SLICE_SIZE_RULE]) expect(list).toContain(part);
    expect(skepticBrief("plan", { evidence: "x", rules: rules() })).toContain(list);
    for (const kind of ["ask", "land"])
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).not.toContain(list);
  });

  it("refuses a design brief, naming the plan pass", () => {
    const plan = { topic: "d", text: "# d plan\n", prd: null };
    expect(() => skepticBrief("design", { evidence: "x", rules: rules(), plan })).toThrow(DESIGN_RETIRED);
  });

  it("a plan pass lists every fault, and pass 2 carries pass 1's redesign (RISA-1551)", () => {
    const brief = (earlier) => skepticBrief("plan", { evidence: "x", rules: rules(), earlier });
    expect(EVERY_FAULT).toContain("before you choose a verdict");
    expect(EVERY_FAULT).toContain("don't stop at the first fault");
    expect(EVERY_FAULT).toContain("every fault you find, worst first");
    const first = brief();
    // Said once, in the answer, and no last round on a first one.
    expect(first.split(EVERY_FAULT)).toHaveLength(2);
    expect(first.indexOf(EVERY_FAULT)).toBeGreaterThan(first.indexOf("## Your answer"));
    expect(first).not.toContain("## The last round");
    const later = brief("- FINDING-1: a wrong approach\n- FIX-1: the redesign\n");
    expect(later).toContain("## The last round");
    expect(later).toContain("no new small points");
    expect(first).not.toContain("no new small points");
    expect(later).toContain("- FINDING-1: a wrong approach\n- FIX-1: the redesign");
    expect(later.indexOf("## The last round")).toBeLessThan(later.indexOf("## Your answer"));
    for (const kind of ["ask", "land", "stall", "hard"]) {
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).not.toContain(EVERY_FAULT);
      expect(() => skepticBrief(kind, { evidence: "x", rules: rules(), earlier: "y" })).toThrow(
        /only a plan brief/,
      );
    }
  });

  it("a plan brief with a topic carries the PRD's card, or says it has none; without one it is as before (card-gate)", () => {
    const CARD =
      '## Card\n\nAsk a12 · answered: "Build it as carded"\n\n> CARD-LINE one\n>\n> CARD-LINE two\n';
    const prd = `# t PRD\n\nPRD-LINE\n\n${CARD}`;
    const brief = (plan) => skepticBrief("plan", { evidence: "x", rules: rules(), plan });
    const sendBack = "builds what the card does not name";
    const carded = brief({ topic: "t", text: null, prd });
    expect(carded).toContain("## The card");
    expect(carded).toContain(CARD);
    expect(carded).toContain(sendBack);
    expect(carded.indexOf("## The card")).toBeLessThan(carded.indexOf("## Your answer"));
    const unwaited = brief({
      topic: "t",
      text: null,
      prd: prd.replace(/answered: .*/, "not waited (no-card-wait)"),
    });
    expect(unwaited).toContain("Ask a12 · not waited (no-card-wait)");
    for (const none of [
      { topic: "t", text: null, prd: "# t PRD\n" },
      { topic: "t", text: null, prd: null },
    ]) {
      const b = brief(none);
      expect(b).toContain("PRD carries no card");
      expect(b).toContain("a standing row");
      expect(b).not.toContain(sendBack);
    }
    const plain = skepticBrief("plan", { evidence: "x", rules: rules() });
    expect(plain).not.toContain("## The card");
    expect(plain).toContain(planChecklist(rules()));
    expect(() =>
      skepticBrief("land", { evidence: "x", rules: rules(), plan: { topic: "t", text: null } }),
    ).toThrow(/only a plan brief/);
  });

  it("refuses an empty evidence or another kind", () => {
    expect(() => skepticBrief("ask", { evidence: " \n", rules: rules() })).toThrow(/empty/);
    expect(() => skepticBrief("other", { evidence: "x", rules: rules() })).toThrow(
      /ask, land, plan or stall/,
    );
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
    expect(() => readRules(docs, config)).toThrow(/no never list/);
    rmSync(join(docs, "plans/fixes-rules.md"));
    expect(() => readRules(docs, config)).toThrow(/fixes-rules/);
    writeFileSync(join(docs, "plans/fixes-rules.md"), "# Rules\n\nz\n");
    expect(() => readRules(docs, { ...config, paths: { plans: "plans" } })).toThrow(/names none/);
  });
});

describe("the commands", () => {
  const prd = (...args) => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_CONFIG: join(FIXTURE, "risa.json") };
    delete env.RISA_SESSION;
    const r = spawnSync("bash", [PRD_SH, ...args], { encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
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
    expect(prd("skeptic").out).toContain("land force @aaaaaaa: go: plain flake");
    expect(prd("skeptic", "list", "--topic", "other").out).toContain("No skeptic verdicts");
    expect(JSON.parse(prd("skeptic", "--topic", "t", "--json").out)[0]).toMatchObject({
      id: "s1",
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
    expect(getRecord(dir, "s1")).toMatchObject({ kind: "hard", trigger: "running", questionHash: HASH });
    expect(prd("skeptic").out).toContain("hard running: user: a lane stop is the user's");
    const file = join(dir, "evidence.md");
    writeFileSync(file, "two charters disagree\n");
    const brief = prd("prompt", "skeptic", "hard", "--evidence", file);
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("two charters disagree");
    expect(brief.out).toContain("`decide <option> | user`");
  });

  it("refuses a bad verdict and files nothing", () => {
    const r = prd("skeptic", "record", "--kind", "ask", "--verdict", "go", "--why", "x", "--topic", "t");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/answers decide or ask/);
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
      [join(HERE, "skeptic.mjs"), "brief", "plan", "--topic", "t", "--evidence", file],
      {
        cwd: wt,
        encoding: "utf8",
        env,
      },
    );
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain('Ask a7 · answered: "Build it as carded"');
    expect(r.stdout).toContain("> WORKTREE-CARD");
  });

  it("prints a brief from an evidence file and refuses a missing one", () => {
    const file = join(dir, "evidence.md");
    writeFileSync(file, "the failing test is unrelated\n");
    const ok = prd("prompt", "skeptic", "land", "--evidence", file);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("the failing test is unrelated");
    expect(ok.out).toContain("money, data loss, a live deploy, a new dependency; and when unsure.");
    const missing = prd("prompt", "skeptic", "land", "--evidence", join(dir, "none.md"));
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/can't read the evidence/);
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
      const r = spawnSync("bash", [PRD_SH, ...args], { cwd: repo, encoding: "utf8", env });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    return { repo, prd };
  }

  it("refuses `prompt skeptic design` and `record --kind design`, naming the plan pass, and records nothing", () => {
    const { prd } = project();
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = prd("prompt", "skeptic", "design", "--topic", "d", "--evidence", evidence);
    expect(brief.code).toBe(1);
    expect(brief.out).toBe("");
    expect(brief.err).toMatch(/design review is retired.*prompt skeptic plan/);
    const record = prd(
      ...["skeptic", "record", "--kind", "design", "--topic", "d", "--verdict", "go", "--why", "holds up"],
    );
    expect(record.code).toBe(1);
    expect(record.err).toMatch(/design review is retired/);
    expect(listRecords(dir)).toEqual([]);
  });

  it("records a plan pass with --pass through the command", () => {
    const { prd } = project();
    const base = ["skeptic", "record", "--kind", "plan", "--topic", "d", "--why", "the approach is wrong"];
    expect(prd(...base, "--verdict", "go", "--pass", "2").err).toMatch(/only a pass-1 redesign/);
    expect(prd(...base, "--verdict", "redesign", "--pass", "1").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "2").code).toBe(0);
    expect(prd(...base, "--verdict", "go", "--pass", "3").err).toMatch(/no third pass/);
    expect(listRecords(dir).map((r) => [r.verdict, r.pass])).toEqual([
      ["redesign", 1],
      ["go", 2],
    ]);
  });

  it("starts a design topic with no design review", () => {
    const { repo, prd } = project();
    const started = prd("start", "d");
    expect(started.err).not.toMatch(/design review/);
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

  it("takes a round-3 brief and go on a fix past round-2 blockers, and refuses one past none, and round 4", () => {
    // The fixture's trunk is dev: a topic branch off it with a wave and its fixes.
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
    const wave = commit("wave.txt");
    const fix1 = commit("fix1.txt");
    const fix2 = commit("fix2.txt");
    const fix3 = commit("fix3.txt");

    blockers(wave, 1);
    // Past only round-1 blockers: no round 3.
    expect(brief(fix1, 3)).not.toBe(0);
    expect(record(fix1, 3)).not.toBe(0);
    expect(rounds()).toEqual([["blockers", 1]]);

    blockers(fix1, 2);
    // The blocked tip itself is no fix past it.
    expect(record(fix1, 3)).not.toBe(0);
    expect(brief(fix2, 3)).toBe(0);
    expect(record(fix2, 3)).toBe(0);
    expect(rounds()).toEqual([
      ["blockers", 1],
      ["blockers", 2],
      ["go", 3],
    ]);
    expect(codeGo(dir, "t", fix2, "dev", repo).ok).toBe(true);

    // Round 4 never runs: asked for, or a fix past round-3 blockers.
    expect(brief(fix2, 4)).not.toBe(0);
    expect(record(fix2, 4)).not.toBe(0);
    blockers(fix2, 3);
    expect(brief(fix3, 3)).not.toBe(0);
    expect(record(fix3, 3)).not.toBe(0);
    expect(listRecords(dir)).toHaveLength(4);
  });
});
