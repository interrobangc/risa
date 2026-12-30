// The skeptics' briefs built from plain values, and the rules they carry read from the fixture project
// (fixture-project/). Refusals are checked by their code and briefs by their parts (briefParts), never by
// wording (RISA-2879).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fixRules } from "../planning/door.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { readRules } from "./review-rules.ts";
import { briefParts } from "./skeptic-briefs.ts";
import { SkepticError } from "./verdict-values.ts";
import { lineWith } from "../test-support/line-with.ts";

const HERE = import.meta.dirname;
const FIXTURE = join(HERE, "../fixture-project");
const TIP = "a".repeat(40);
const OTHER_TIP = "b".repeat(40);

/** What readRules gives, all of it made up. */
const RULES = {
  preferences: "p",
  neverList: "money",
  whatToAsk: "w",
  fixesRules: "f",
  sliceRules: "# S\n\n## Sonnet's four tests\n\nx\n\n## No-go areas\n\ny\n\n## Code checks\n\nz\n",
};

/** A plan in three parts, the second alone done. */
const IN_PARTS = `# Plan: t

## Status

| Part | Title | Wave | State  | Merge |
| ---- | ----- | ---- | ------ | ----- |
| 1    | One   | 1    | landed | abc   |
| 2    | Two   | 2    | done   | def   |
| 3    | Three | 3    | to do  |       |

## Part 1: One

a

## Part 2: Two

b

## Part 3: Three

c
`;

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

describe("the brief", () => {
  const parts = (kind, input = {}) => briefParts(kind, { evidence: "x", rules: RULES, ...input });
  const names = (kind, input) => parts(kind, input).map((p) => p.part);
  const partOf = (kind, input, name) => parts(kind, input).find((p) => p.part === name);
  const CODE = { tip: TIP, round: 1, diffStat: " a.mjs | 1 +" };

  it.each([
    ["ask", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["land", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["stall", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["hard", ["intro", "job", "what-to-ask", "fix-rules", "evidence", "answer"]],
    ["plan", ["intro", "job", "what-to-ask", "orders", "slice-rules", "commandments", "evidence", "answer"]],
  ])("the %s brief has its job and its parts, in order", (kind, want) => {
    expect(names(kind)).toEqual(want);
    expect(partOf(kind, {}, "job").kind).toBe(kind);
    // A plan pass lists every fault (RISA-1551); no other brief asks it.
    expect(partOf(kind, {}, "answer").everyFault).toBe(kind === "plan");
  });

  it("a plan and a code brief have the project's own orders, the other projects' and which couldn't be read", () => {
    const orders = {
      projects: [{ project: "pond", orders: ["- **One pass:** ONE [risa: B-1]", "- **Quiet:** TWO"] }],
      unread: [{ project: "hill", why: "NO-DOC" }],
    };
    const rules = { ...RULES, preferences: "OWN-ORDERS" };
    const code = { principles: "p", plan: { topic: "t", text: "## Slice 1: x\n", prd: null }, code: CODE };
    for (const [kind, input] of [
      ["plan", {}],
      ["code", code],
    ]) {
      const got = partOf(kind, { ...input, rules, orders }, "orders");
      expect(got).toMatchObject({ projects: ["pond"], unread: ["hill"] });
      for (const word of ["OWN-ORDERS", "ONE", "TWO", "NO-DOC"]) expect(got.text).toContain(word);
      expect(partOf(kind, { ...input, rules }, "orders")).toMatchObject({ projects: [], unread: [] });
    }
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
    const slices = (merged) =>
      partOf(
        "code",
        { principles: "p", plan: { topic: "t", text, prd: null }, code: { ...CODE, merged } },
        "slices",
      );
    expect(slices(new Set([3, 4]))).toMatchObject({ slices: [3, 4], all: null });
    // None merged, or none the plan has: every slice, and why.
    for (const none of [new Set(), new Set([9])])
      expect(slices(none)).toMatchObject({ slices: [1, 2, 3, 4, 5], all: "unnamed" });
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
      "orders",
      "commandments",
      "evidence",
      "answer",
    ]);
    expect(partOf("code", input, "job")).toMatchObject({ kind: "code", round: 1 });
    const again = { ...input, earlier: "- blocker a.mjs:1 slice 1: x", code: { ...CODE, round: 2 } };
    expect(names("code", again).slice(-3)).toEqual(["evidence", "last-round", "answer"]);
    expect(names("code", { ...again, refused: "x" }).slice(-2)).toEqual(["answer", "refused"]);
    // Every line of it stays quoted: none reads as the brief's own.
    expect(partOf("code", { ...again, refused: "x\ny\n" }, "refused")?.text).toContain("\n> x\n> y\n\n");
  });

  it("the code brief lists the new cases of slow files after the diff, or why it can't, and has no part for none", () => {
    const input = (newCases) => ({
      plan: { topic: "t", text: "## Slice 1: x\n", prd: null },
      code: { ...CODE, newCases },
    });
    for (const none of [undefined, []]) expect(names("code", input(none))).not.toContain("new-cases");
    const cases = [
      { file: "a.test.mjs", suite: "oven", title: "bakes" },
      { file: "a.test.mjs", suite: "", title: "", row: '["rye", 1],', maybe: true },
    ];
    const order = names("code", input(cases));
    expect(order[order.indexOf("diff") + 1]).toBe("new-cases");
    const listed = partOf("code", input(cases), "new-cases");
    expect(listed).toMatchObject({ cases, why: null });
    for (const said of ["a.test.mjs", "oven", "bakes", '["rye", 1],']) expect(listed?.text).toContain(said);
    const unread = partOf("code", input({ why: "no table here" }), "new-cases");
    expect(unread).toMatchObject({ cases: null, why: "no table here" });
    expect(unread?.text).toContain("no table here");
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
    // The user's own words beside the option reach the reviewer (RISA-6111).
    const own = prd.replace('as carded"', 'as carded" · own words, "yes, but smaller", read as a go');
    expect(card(own).text).toContain("yes, but smaller");
    expect(names("plan", { plan: { topic: "t", text: null, prd } }).slice(-2)).toEqual(["card", "answer"]);
    expect(card(prd.replace(/answered: .*/, "not waited (no-card-wait)")).card).toBe("not waited");
    expect(card("# t PRD\n").card).toBe("none");
    expect(card(null).card).toBe("none");
    expect(names("plan")).not.toContain("card");
    // Only a missing card that should be there names the command that attaches it (RISA-4326).
    const bare = (topic) => partOf("plan", { plan: { topic, text: null, prd: null } }, "card").text;
    expect(bare("t")).toMatch(/ card t`/);
    expect(bare("fixes-lamp-2")).not.toMatch(/ card fixes-lamp-2`/);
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

  it("a hotfix's brief has its items or its commits' messages in the card's place, and no plan", () => {
    const hotfix = (items) => ({
      plan: { topic: "hotfix-lamp", text: null, prd: null },
      code: { ...CODE, items, hotfix: { messages: "fix: the lamp" } },
    });
    const items = [
      { id: "SAM-1", text: "the lamp flickers" },
      { id: "SAM-2", why: "no such item" },
    ];
    expect(names("code", hotfix(items)).slice(2, 6)).toEqual(["card", "code-checks", "no-plan", "diff"]);
    expect(partOf("code", hotfix(items), "card")).toMatchObject({
      items: ["SAM-1", "SAM-2"],
      unread: ["SAM-2"],
    });
    const bare = partOf("code", hotfix([]), "card");
    expect(bare.items).toBeUndefined();
    expect(bare.text).toContain("fix: the lamp");
    // The words it was opened with stand below either; with none recorded nothing is said of them.
    const opened = (its) => {
      const input = hotfix(its);
      input.code.hotfix.opening = "OPENING-WORDS";
      return partOf("code", input, "card");
    };
    for (const its of [items, []]) {
      expect(opened(its)).toMatchObject({ opening: true });
      expect(opened(its).text).toContain("OPENING-WORDS");
      expect(partOf("code", hotfix(its), "card")).not.toHaveProperty("opening");
    }
  });

  it("a plan in parts brings the parts that read done, says when no part names an item, and asks for the card's goals", () => {
    const input = (more, round = 1) => ({
      plan: { topic: "t", text: IN_PARTS, prd: null },
      code: { ...CODE, round, ...more },
    });
    expect(partOf("code", input({}), "parts")).toMatchObject({ parts: [2], others: [1, 3] });
    expect(names("code", input({}))).not.toContain("goals");
    expect(partOf("code", input({ itemless: true }), "card")).toMatchObject({ card: "none", itemless: true });
    const goals = ["it lights", "it dims"];
    expect(partOf("code", input({ goals }), "goals")).toMatchObject({ goals: 2, earlier: 0 });
    const earlierGoals = [{ goal: "it lights", state: "met", evidence: "lamp.ts:1" }];
    for (const round of [2, 3]) {
      const later = {
        ...input({ goals, earlierGoals, from: OTHER_TIP, fromBlockers: true }, round),
        earlier: "x",
      };
      expect(partOf("code", later, "goals")).toMatchObject({ goals: 2, earlier: 1 });
      expect(partOf("code", later, "job").round).toBe(round);
      expect(partOf("code", later, "diff").from).toBe(OTHER_TIP);
      expect(names("code", later).slice(-2)).toEqual(["last-round", "answer"]);
    }
  });

  it("builds every kind in a folder with a config alone: no backlog, plan or checkout to read", () => {
    const plan = { topic: "t", text: IN_PARTS, prd: "# t PRD\n" };
    const inputs = {
      ...Object.fromEntries(["ask", "land", "stall", "hard"].map((kind) => [kind, {}])),
      plan: { plan: { ...plan, text: null, parts: true } },
      code: { plan, code: { ...CODE, goals: ["it lights"], hot: { ok: true, running: [] } } },
    };
    const cwd = testTempDir("brief-values-");
    const script = join(cwd, "all.mjs");
    writeFileSync(
      script,
      `import { briefParts } from ${JSON.stringify(join(HERE, "skeptic-briefs.ts"))};
for (const [kind, input] of Object.entries(${JSON.stringify(inputs)}))
  console.log(kind, briefParts(kind, { evidence: "x", rules: ${JSON.stringify(RULES)}, ...input }).length);
`,
    );
    // The config names the commands the words quote.
    cpSync(join(FIXTURE, "risa.json"), join(cwd, "risa.json"));
    const env = childEnv({ RISA_CONFIG: join(cwd, "risa.json") });
    const r = runGroup(process.execPath, [script], { cwd, encoding: "utf8", env });
    expect(r.stderr).toBe("");
    expect(r.stdout.trim().split("\n")).toEqual(
      Object.entries(inputs).map(([kind, input]) => `${kind} ${parts(kind, input).length}`),
    );
  });
});

describe("the rules", () => {
  const rules = () => readRules(FIXTURE, fixRules);
  const preferencesNever = () =>
    /Never \(`--waits`\): (.+?) \(fixture, /.exec(
      readFileSync(join(FIXTURE, "docs/preferences.md"), "utf8"),
    )[1];

  it("reads the never list as the preferences doc has it, less its own period (RISA-2315), its order's mark on a line below", () => {
    expect(rules().neverList).toBe(preferencesNever().replace(/\.$/, ""));
    expect(preferencesNever().endsWith(".")).toBe(true);
    expect(rules().neverList.endsWith(".")).toBe(false);
    expect(rules().fixesRules).toBe("A fix wave takes small fixes, one slice each.");
  });

  it("merges a project's slice-rules additions into the rules the plan and code briefs embed (RISA-2117)", () => {
    const proj = testTempDir("slice-rules-");
    cpSync(FIXTURE, proj, { recursive: true });
    writeFileSync(
      join(proj, "docs/slice-rules.md"),
      "# Slice rules: fixture\n\n## No-go areas\n\n- PROJECT-NO-GO the billing ledger.\n\n## Code checks\n\n- **PROJECT-CHECK a raw SQL string:** a follow-up.\n",
    );
    const config = JSON.parse(readFileSync(join(proj, "risa.json"), "utf8"));
    config.roles["slice-rules"] = { additions: "docs/slice-rules.md" };
    const merged = readRules(proj, fixRules, config).sliceRules.split("\n");
    expect(merged).toContain("- PROJECT-NO-GO the billing ledger.");
    expect(merged).toContain("- **PROJECT-CHECK a raw SQL string:** a follow-up.");
    expect(rules().sliceRules.split("\n")).not.toContain("- PROJECT-NO-GO the billing ledger.");
  });

  it("refuses the first doc missing: none named, no preferences, no fix rules, then no never list", () => {
    const docs = testTempDir("docs-");
    mkdirSync(join(docs, "docs/agents"), { recursive: true });
    mkdirSync(join(docs, "plans"));
    writeFileSync(join(docs, "docs/agents/preferences.md"), "# Preferences\n");
    writeFileSync(join(docs, "docs/agents/planner.md"), "## What to ask\n\nx\n\n## The skeptic pass\n\ny\n");
    writeFileSync(join(docs, "plans/fixes-rules.md"), "# Rules\n\nz\n");
    const config = {
      paths: { plans: "plans", preferences: "docs/agents/preferences.md" },
      roles: { planner: { replacement: "docs/agents/planner.md" } },
    };
    expect(refusal(() => readRules(docs, fixRules, config))).toBe("never-list-missing");
    rmSync(join(docs, "plans/fixes-rules.md"));
    expect(refusal(() => readRules(docs, fixRules, config))).toBe("doc-missing");
    writeFileSync(join(docs, "plans/fixes-rules.md"), "# Rules\n\nz\n");
    expect(refusal(() => readRules(docs, fixRules, { ...config, paths: { plans: "plans" } }))).toBe(
      "doc-unnamed",
    );
    // With both gone the preferences are named, and the fix rules are never asked for.
    rmSync(join(docs, "docs/agents/preferences.md"));
    const asked = vi.fn(() => ({ file: "plans/fixes-rules.md", text: null }));
    expect(() => readRules(docs, asked, config)).toThrow(lineWith("docs/agents/preferences.md", "missing"));
    expect(asked).not.toHaveBeenCalled();
    writeFileSync(join(docs, "docs/agents/preferences.md"), "# Preferences\n");
    expect(() => readRules(docs, asked, config)).toThrow(lineWith("plans/fixes-rules.md", "missing"));
  });
});
