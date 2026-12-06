// The skeptic: the store, the pure checker and the brief against throwaway
// directories, and `pnpm prd skeptic` / `prompt skeptic` through prd.sh with
// RISA_SKEPTIC_DIR set. Nothing reads or writes the real .loops/.skeptic. The brief's
// rules come from the fixture project (fixture-project/).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EVERY_FAULT,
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
  maxAgeMin,
  planHash,
  questionHash,
  readRules,
  recordVerdict,
  planChecklist,
  skepticBrief,
  useRecord,
} from "./skeptics.mjs";
import { tempDir } from "./test-temp.mjs";
import { planHash as regPlanHash } from "../backlog/registry.mjs";

const HERE = new URL(".", import.meta.url).pathname;
// The brief's rules come from the fixture project's docs, never this repo's.
const FIXTURE = join(HERE, "fixture-project");
const PRD_SH = join(HERE, "prd.sh");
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
    ["design", "send-back"],
    ["design", "no"],
    ["design", "ask"],
  ])("refuses a %s verdict of %s", (kind, verdict) => {
    expect(VERDICTS[kind]).not.toContain(verdict);
    expect(() => recordVerdict(dir, { kind, verdict, why: "x", topic: "t" })).toThrow(/answers/);
    expect(listRecords(dir)).toEqual([]);
  });

  it.each(["go", "findings", "conflict"])(
    "a design skeptic answers %s, and nothing else rides on it",
    (verdict) => {
      expect(VERDICTS.design).toEqual(["go", "findings", "conflict"]);
      const r = recordVerdict(dir, { kind: "design", verdict, why: "x", topic: "t", now: NOW });
      expect(getRecord(dir, r.id)).toMatchObject({ kind: "design", verdict, tip: null, slice: null });
      expect(() =>
        recordVerdict(dir, { kind: "design", verdict, why: "x", topic: "t", tip: TIP, action: "force" }),
      ).toThrow(/only a land verdict/);
      // only a conflict lets the user be asked
      expect(check(getRecord(dir, r.id), wantAsk()).ok).toBe(verdict === "conflict");
    },
  );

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
    expect(rules().neverList).toBe(preferencesNever());
    expect(rules().whatToAsk).toContain("costly to undo");
    expect(rules().whatToAsk).not.toContain("**Unattended**");
    expect(rules().skepticPass).toContain("**A second send-back**");
    expect(rules().fixesRules).toBe("A fix wave takes small fixes, one slice each.");
  });

  it.each([
    ["ask", ["decide <option>", "**ask**", "always ask"]],
    ["land", ["**go**", "**no**"]],
    ["plan", ["**go**", "**send-back**", "once more", "a slice too big"]],
    ["stall", ["**restart**", "**leave**", "**ask**", "restarted once", "never resets, cleans or removes"]],
    ["hard", ["`decide <option> | user`", "**user**", "always user", "A charter edit is always user"]],
  ])("the %s brief has the evidence, the never list and its verdict words", (kind, words) => {
    const brief = skepticBrief(kind, { evidence: "EVIDENCE-LINE", rules: rules() });
    expect(brief).toContain("EVIDENCE-LINE");
    expect(brief).toContain(preferencesNever());
    expect(brief).toContain("What is worth asking");
    if (kind !== "ask") expect(brief).toContain("The fix topics");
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
    for (const rule of [
      "about 4 files",
      "`Check:` names the one",
      "share its `Check:` file",
      "running topic's hot file",
      "prd list",
    ])
      expect(plan).not.toContain(rule);
    for (const kind of ["ask", "land"]) expect(brief(kind)).not.toContain(SLICE_SIZE_RULE);
  });

  it("the plan brief carries the eight-point checklist once, before the slice-size rule; the planner handbook doesn't (RISA-1774)", () => {
    const plan = skepticBrief("plan", { evidence: "x", rules: rules() });
    const titles = [...SKEPTIC_CHECKLIST.matchAll(/^\d\. \*\*(.+?):\*\*/gm)].map((m) => m[1]);
    expect(titles).toEqual([
      "A real run, not the test's",
      "Premises in today's code",
      "Failure paths",
      "Every promise built",
      "Not a slice too big",
      "Neighbours",
      "Asked, not assumed",
      "One story",
    ]);
    for (const title of titles) expect(plan.split(`**${title}:**`)).toHaveLength(2);
    expect(plan.indexOf(SKEPTIC_CHECKLIST)).toBeLessThan(plan.indexOf(SLICE_SIZE_RULE));
    const handbook = readFileSync(new URL("./docs/planner.md", import.meta.url), "utf8");
    const pass = handbook.split("## The skeptic pass\n")[1].split("\n## ")[0];
    expect(pass).toContain("prompt skeptic plan --evidence <file>");
    expect(pass).toContain("**A second send-back**");
    expect(pass).not.toMatch(/^\d\. /m);
    for (const title of titles) expect(pass).not.toContain(`**${title}:**`);
  });

  it("the plan checklist is the plan brief's own text, and only the plan brief's (RISA-1661)", () => {
    const list = planChecklist(rules());
    for (const part of [rules().skepticPass, SKEPTIC_CHECKLIST, SLICE_SIZE_RULE])
      expect(list).toContain(part);
    expect(skepticBrief("plan", { evidence: "x", rules: rules() })).toContain(list);
    for (const kind of ["ask", "land"])
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).not.toContain(list);
    const plan = { topic: "d", text: "# d plan\n", prd: null };
    expect(skepticBrief("design", { evidence: "x", rules: rules(), plan })).not.toContain(list);
  });

  it("the design brief carries the plan, its hash, the preferences, all eight checks and the Fable rerun", () => {
    const plan = { topic: "d", text: "# d plan\n\nPLAN-LINE\n", prd: "# d PRD\n\nPRD-LINE\n" };
    const brief = skepticBrief("design", { evidence: "EVIDENCE-LINE", rules: rules(), plan });
    for (const word of [
      "EVIDENCE-LINE",
      "PLAN-LINE",
      "PRD-LINE",
      `hash ${planHash(plan.text)}`,
      "never the topic's planner",
      "fresh Opus",
      "### The standing preferences",
      rules().preferences,
      "**The standing preferences**",
      "_Where data lives_",
      "no fallback for a down hub",
      "**Stale premises:**",
      "**Follow-through that hangs on someone remembering:**",
      "**Every project, Risa's own included**",
      "`tool.self`",
      "**Fallbacks, modes and options nobody asked for.**",
      "**Where each piece of data lives, and for how long.**",
      "**Clashes with neighbouring topics:**",
      "prd list",
      "**go**",
      "**findings**",
      "**conflict**",
      "the plan section, the problem and the fix it would take",
      "A conflict goes to the user.",
      "Judge the design only: modules, interfaces, data, the slice breakdown, risks",
      "Naming, build detail and test mechanics are the slice's",
      "`go | findings | conflict`",
    ])
      expect(brief).toContain(word);
    expect(
      skepticBrief("design", { evidence: "x", rules: rules(), plan: { ...plan, prd: null } }),
    ).not.toContain("## The PRD");
    expect(() => skepticBrief("design", { evidence: "x", rules: rules() })).toThrow(/--topic/);
    expect(() =>
      skepticBrief("design", { evidence: "x", rules: rules(), plan: { topic: "d", text: null } }),
    ).toThrow(/has none/);
    expect(() => skepticBrief("land", { evidence: "x", rules: rules(), plan })).toThrow(/only a design/);
    expect(skepticBrief("land", { evidence: "x", rules: rules() })).not.toContain("standing preferences");
    expect(planHash(plan.text)).toBe(regPlanHash(plan.text));
  });

  it("a plan or design review lists every fault in one round, and a later round carries the last one's findings (RISA-1551)", () => {
    const plan = { topic: "d", text: "# d plan\n\nPLAN-LINE\n" };
    const briefs = {
      plan: (earlier) => skepticBrief("plan", { evidence: "x", rules: rules(), earlier }),
      design: (earlier) => skepticBrief("design", { evidence: "x", rules: rules(), plan, earlier }),
    };
    expect(EVERY_FAULT).toContain("before you choose a verdict");
    expect(EVERY_FAULT).toContain("don't stop at the first fault");
    expect(EVERY_FAULT).toContain("every fault you find, worst first");
    for (const brief of Object.values(briefs)) {
      const first = brief();
      // Said once, in the answer, and no last round on a first one.
      expect(first.split(EVERY_FAULT)).toHaveLength(2);
      expect(first.indexOf(EVERY_FAULT)).toBeGreaterThan(first.indexOf("## Your answer"));
      expect(first).not.toContain("## The last round");
      const later = brief("- FINDING-1: a stale premise\n- FIX-1: reread the code\n");
      expect(later).toContain("## The last round");
      expect(later).toContain("Report only what those fixes missed or broke, no new small points");
      expect(first).not.toContain("no new small points");
      expect(later).toContain("- FINDING-1: a stale premise\n- FIX-1: reread the code");
      expect(later.indexOf("## The last round")).toBeLessThan(later.indexOf("## Your answer"));
    }
    for (const kind of ["ask", "land", "stall", "hard"]) {
      expect(skepticBrief(kind, { evidence: "x", rules: rules() })).not.toContain(EVERY_FAULT);
      expect(() => skepticBrief(kind, { evidence: "x", rules: rules(), earlier: "y" })).toThrow(
        /only a plan or design brief/,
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
    ).toThrow(/only a design or plan brief/);
  });

  it("the design brief checks the plan against the PRD's card", () => {
    const plan = { topic: "d", text: "# d plan\n", prd: null };
    expect(skepticBrief("design", { evidence: "x", rules: rules(), plan })).toMatch(
      /\*\*The card:\*\* a plan that builds what the PRD's `## Card` does not name, or what its _Won't do_ names, is a finding/,
    );
  });

  it("refuses an empty evidence or another kind", () => {
    expect(() => skepticBrief("ask", { evidence: " \n", rules: rules() })).toThrow(/empty/);
    expect(() => skepticBrief("other", { evidence: "x", rules: rules() })).toThrow(
      /ask, land, plan, design or stall/,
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

describe("a design review end to end (RISA-1412)", () => {
  const SKEPTIC = join(HERE, "skeptic.mjs");
  const PLAN = "# Plan: d\n\n## Slice 1: a thing\n";
  const git = (cwd, ...a) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8" });
  let repo;
  beforeAll(() => {
    // A throwaway main checkout on the fixture's trunk with a design row and its plan.
    repo = mkdtempSync(join(root, "repo-"));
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
    writeFileSync(join(repo, "plans/d-plan.md"), PLAN);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
  });
  const run = (...args) => {
    const env = { ...process.env, RISA_SKEPTIC_DIR: dir, BACKLOG_BY: "" };
    const r = spawnSync(process.execPath, [SKEPTIC, ...args], { cwd: repo, encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const row = () => {
    const text = readFileSync(join(repo, "plans/backlog.md"), "utf8");
    return text.split("\n").find((l) => l.startsWith("| `d`"));
  };

  it("briefs on the topic's plan, a go writes its hash onto the row, and findings clear it", () => {
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = run("brief", "design", "--topic", "d", "--evidence", evidence);
    expect(brief.err).toBe("d's design review: round 1 of 3.\n");
    expect(brief.out).toContain("## Slice 1: a thing");
    expect(brief.out).toContain(`hash ${planHash(PLAN)}`);
    expect(run("brief", "design", "--evidence", evidence).err).toMatch(/--topic/);
    const earlier = join(dir, "earlier.md");
    writeFileSync(earlier, "EARLIER-FINDING, fixed\n");
    const later = run("brief", "design", "--topic", "d", "--evidence", evidence, "--earlier", earlier);
    expect(later.out).toContain("## The last round");
    expect(later.out).toContain("EARLIER-FINDING, fixed");
    expect(run("brief", "design", "--topic", "d", "--evidence", evidence, "--earlier", "/nope").err).toMatch(
      /can't read the earlier round's file/,
    );

    const design = ["record", "--kind", "design", "--topic", "d"];
    expect(brief.out).toContain(`--hash ${planHash(PLAN)}`);
    // A go takes the brief's hash: none, or another plan's, records nothing.
    expect(run(...design, "--verdict", "go", "--why", "holds up").err).toMatch(/takes --hash/);
    const stale = run(...design, "--verdict", "go", "--why", "holds up", "--hash", "0123456789ab");
    expect(stale.code).toBe(1);
    expect(stale.err).toMatch(/plan changed since the brief/);
    expect(listRecords(dir)).toEqual([]);
    expect(row()).toBe("| `d` | design | — | — | notes |");

    const go = run(...design, "--verdict", "go", "--why", "holds up", "--hash", planHash(PLAN));
    expect(go.err).toBe("");
    expect(go.out.trim()).toBe("s1");
    expect(row()).toMatch(
      new RegExp(`\\| notes \\[review ${planHash(PLAN)} s1 \\d{4}-\\d{2}-\\d{2}\\] \\|$`),
    );

    const findings = run(
      "record",
      ...["--kind", "design", "--verdict", "findings", "--why", "a stale premise", "--topic", "d"],
    );
    expect(findings.err).toBe("");
    expect(row()).toBe("| `d` | design | — | — | notes |");
    expect(getRecord(dir, "s2")).toMatchObject({
      kind: "design",
      verdict: "findings",
      planHash: planHash(PLAN),
    });
  });

  it("a third round's findings are the user's, a fourth brief refuses, a go resets the count and --by-user lets one through (RISA-1598)", () => {
    const evidence = join(dir, "evidence.md");
    writeFileSync(evidence, "the planner's notes\n");
    const brief = (...more) => run("brief", "design", "--topic", "d", "--evidence", evidence, ...more);
    const record = (verdict, ...more) =>
      run("record", ...["--kind", "design", "--verdict", verdict, "--why", "a gap", "--topic", "d"], ...more);
    expect(record("findings").err).toBe("");
    expect(record("findings").err).toBe("");
    // Two findings since the last go: the third round's brief names the user hand-off.
    const third = brief();
    expect(third.code).toBe(0);
    expect(third.err).toMatch(/round 3 of 3/);
    expect(third.err).toMatch(/last round: its findings are the user's .*ask --topic d .*--skeptic/);
    const s3 = record("findings");
    expect(s3.out.trim()).toBe("s3");
    expect(s3.err).toMatch(/third design round's findings are the user's: file them with .*--skeptic s3/);
    expect(getRecord(dir, "s3")).toMatchObject({ verdict: "findings", round: 3 });
    // The third round's findings may be filed as a question; the first's may not.
    const want = { use: "ask", topic: "d", questionHash: "x", askerClass: "waits" };
    expect(checkRecord(getRecord(dir, "s3"), want).ok).toBe(true);
    expect(checkRecord(getRecord(dir, "s1"), want).reason).toMatch(/third round's findings/);
    // A fourth brief refuses; --by-user lets it through.
    const fourth = brief();
    expect(fourth.code).toBe(1);
    expect(fourth.out).toBe("");
    expect(fourth.err).toMatch(/past round 3: s3's findings are the user's/);
    const byUser = brief("--by-user");
    expect(byUser.code).toBe(0);
    expect(byUser.err).toMatch(/round 4 of 3/);
    expect(byUser.out).toContain("## The plan");
    // An answered ask on the topic since the last findings lets it through too; a defaulted one doesn't.
    const asks = join(root, ".asks-" + Date.now());
    mkdirSync(asks);
    const askFile = (id, over) =>
      writeFileSync(
        join(asks, `${id}.json`),
        JSON.stringify({
          id,
          kind: "question",
          topic: "d",
          text: "q",
          options: [],
          askedAt: new Date().toISOString(),
          ...over,
        }),
      );
    const later = new Date(Date.now() + 1000).toISOString();
    askFile("a1", { answer: "x", answeredAt: later, defaulted: true });
    const withAsks = (...a) => {
      const env = { ...process.env, RISA_SKEPTIC_DIR: dir, RISA_ASKS_DIR: asks, BACKLOG_BY: "" };
      return spawnSync(process.execPath, [SKEPTIC, ...a], { cwd: repo, encoding: "utf8", env });
    };
    const args = ["brief", "design", "--topic", "d", "--evidence", evidence];
    expect(withAsks(...args).status).toBe(1);
    askFile("a2", { answer: "x", answeredAt: later });
    expect(withAsks(...args).status).toBe(0);
    // A go resets the count.
    expect(record("go", "--hash", planHash(PLAN)).err).toBe("");
    const after = brief();
    expect(after.code).toBe(0);
    expect(after.err).toBe("d's design review: round 1 of 3.\n");
  });

  it("refuses a go on a topic with no plan, and records nothing", () => {
    const r = run("record", "--kind", "design", "--verdict", "go", "--why", "x", "--topic", "none");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/needs none's plan/);
    expect(listRecords(dir)).toEqual([]);
  });
});

describe("risa start's design gate (RISA-1412)", () => {
  const PLAN = "# Plan: d\n\n## Slice 1: a thing\n";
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
    writeFileSync(join(repo, "plans/d-plan.md"), PLAN);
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
    const branched = () => git(repo, "branch", "--list", "prd/d").stdout.trim() !== "";
    return { repo, prd, branched };
  }

  it("refuses a design topic without a go, and starts it with --by-user", () => {
    const { prd, branched } = project();
    const refused = prd("start", "d");
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(
      /design review: no go for its current plan \(.* prompt skeptic design --topic d\)/,
    );
    expect(refused.err).toMatch(/--by-user starts it anyway/);
    expect(branched()).toBe(false);

    const byUser = prd("start", "d", "--by-user");
    expect(byUser.out).toMatch(/starting it anyway, on the user's word \(--by-user\)/);
    expect(branched()).toBe(true);
  });

  it("starts a design topic with a go for its current plan; a changed plan is refused again", () => {
    const { repo, prd, branched } = project();
    const go = prd(
      ...["skeptic", "record", "--kind", "design", "--topic", "d", "--verdict", "go", "--why", "holds up"],
      ...["--hash", planHash(PLAN)],
    );
    expect(go.err).toBe("");
    // The plan changed since the go: no start.
    const plan = (text) => {
      writeFileSync(join(repo, "plans/d-plan.md"), text);
      git(repo, "commit", "-q", "-am", "the plan");
    };
    plan(PLAN + "\n## Slice 2: another\n");
    expect(prd("start", "d").err).toMatch(/no go for its current plan/);
    expect(branched()).toBe(false);
    plan(PLAN);
    const started = prd("start", "d");
    expect(started.err).not.toMatch(/design review/);
    expect(branched()).toBe(true);
  });

  it("a topic with no row, or a project with no registry, isn't a design topic: it starts as before", () => {
    const { repo, prd } = project();
    expect(prd("start", "plain").err).not.toMatch(/design review|gate failed/);
    expect(git(repo, "branch", "--list", "prd/plain").stdout.trim()).not.toBe("");
    writeFileSync(join(repo, "plans/backlog.md"), "# Backlog tracker\n\n## Items\n");
    git(repo, "commit", "-q", "-am", "no registry");
    expect(prd("start", "d").err).not.toMatch(/design review|gate failed/);
    expect(git(repo, "branch", "--list", "prd/d").stdout.trim()).not.toBe("");
    rmSync(join(repo, "plans/backlog.md"));
    git(repo, "commit", "-q", "-am", "no backlog");
    expect(prd("start", "other").err).not.toMatch(/design review|gate failed/);
    expect(git(repo, "branch", "--list", "prd/other").stdout.trim()).not.toBe("");
  });

  it("names findings recorded for the current plan", () => {
    const { prd } = project();
    prd(
      ...["skeptic", "record", "--kind", "design", "--topic", "d", "--verdict", "findings", "--why", "stale"],
    );
    expect(prd("start", "d").err).toMatch(/design review: findings, back to the planner/);
  });
});
