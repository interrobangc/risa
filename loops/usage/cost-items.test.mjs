// cost-items.ts: the weighting, the per-item report on fixture rows and landings, the
// registry's kinds, and landedByDay on a temp repo. Every project, topic and id is made up.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SECTION, rowsOf } from "../test-support/backlog-text.ts";
import { backlogIds } from "../config/config.ts";
import {
  costPerItem,
  formatItems,
  formatTopicChurn,
  itemTopics,
  landedByDay,
  topicChurn,
  topicKinds,
  weighted,
} from "./cost-items.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const IDS = backlogIds({ backlog: { idPrefix: "SAM" } });
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
const D1 = "2026-03-02";
const D2 = "2026-03-03";

/** A cost row: MODEL, the counts given, LINE, TOPIC, at noon on DAY (undated without). */
const row = (model, counts, { line = "orchestration", topic = "garden", day = D1 } = {}) => ({
  model,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  ...counts,
  line,
  topic,
  at: day ? `${day}T12:00:00.000Z` : null,
});

/** Numbers rounded to 6 places, to compare float sums. */
const round = (v) =>
  typeof v === "number"
    ? Math.round(v * 1e6) / 1e6
    : Array.isArray(v)
      ? v.map(round)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)]))
        : v;

describe("weighted", () => {
  it("weighs one Opus 5.5 input token 1, and each other kind its price ratio", () => {
    expect(weighted(row(OPUS, { input: 1 }))).toBe(1);
    expect(weighted(row(OPUS, { cacheRead: 1 }))).toBeCloseTo(0.05);
    expect(weighted(row(OPUS, { cacheWrite: 1 }))).toBeCloseTo(1.25);
    expect(weighted(row(OPUS, { cacheWrite: 1, cacheWrite1h: 1 }))).toBeCloseTo(2);
    expect(weighted(row(OPUS, { output: 1 }))).toBeCloseTo(5);
    // 300 5-minute and 100 1-hour writes: 300 × 1.25 + 100 × 2.
    expect(weighted(row(OPUS, { cacheWrite: 400, cacheWrite1h: 100 }))).toBeCloseTo(575);
    expect(weighted(row(HAIKU, { input: 40 }))).toBeCloseTo(1);
    expect(weighted(row("claude-opus-5-5-20261101", { input: 3 }))).toBe(3);
  });

  it("counts an unknown model's raw tokens, and costPerItem lists it as unpriced", () => {
    const r = row("claude-test-9", { input: 10, output: 5 });
    expect(weighted(r)).toBe(15);
    const got = costPerItem({ rows: [r, row(OPUS, { input: 1 })], landed: [], itemTopic: {}, kinds: {} });
    expect(got.unpriced).toEqual(["claude-test-9"]);
  });
});

describe("costPerItem", () => {
  const rows = [
    row(OPUS, { input: 1000 }, { line: "planning" }), // 1000
    row(OPUS, { output: 100 }), // 500
    row(OPUS, { cacheRead: 10_000 }, { line: "slice 1" }), // 500
    row(HAIKU, { input: 4000 }, { line: "slice 2" }), // 100
    row(OPUS, { cacheWrite: 400, cacheWrite1h: 100 }, { topic: "weeding" }), // 575
    row("claude-test-9", { input: 10, output: 5 }, { line: "planning", topic: "arbor" }), // 15, raw
    row(OPUS, { input: 2000 }, { line: "slice 1", day: D2 }), // 2000, a day with no landings
    row(OPUS, { input: 99_999 }, { day: "" }), // undated: in no day
  ];
  const landed = [{ day: D1, ids: ["SAM-1", "SAM-2", "SAM-3", "SAM-4"] }];
  const itemTopic = { "SAM-1": "garden", "SAM-2": "garden", "SAM-3": "weeding", "SAM-4": "arbor" };
  const kinds = { garden: "feature", weeding: "fix", arbor: "design" };
  const got = costPerItem({ rows, landed, itemTopic, kinds });

  it("sums each day and kind: items, the three-way split and weighted per item", () => {
    expect(round(got.days)).toEqual([
      {
        day: D1,
        kind: "fix",
        items: 1,
        planning: 0,
        orchestration: 575,
        builder: 0,
        slices: 0,
        weighted: 575,
        perItem: 575,
      },
      {
        day: D1,
        kind: "design",
        items: 1,
        planning: 15,
        orchestration: 0,
        builder: 0,
        slices: 0,
        weighted: 15,
        perItem: 15,
      },
      {
        day: D1,
        kind: "feature",
        items: 2,
        planning: 1000,
        orchestration: 500,
        builder: 0,
        slices: 600,
        weighted: 2100,
        perItem: 1050,
      },
      {
        day: D2,
        kind: "feature",
        items: 0,
        planning: 0,
        orchestration: 0,
        builder: 0,
        slices: 2000,
        weighted: 2000,
        perItem: null,
      },
    ]);
    expect(round(got.total)).toEqual({
      items: 4,
      planning: 1015,
      orchestration: 1075,
      builder: 0,
      slices: 2600,
      weighted: 4690,
      perItem: 1172.5,
    });
  });

  it("gives a builder its own share, the total the sum of the parts (RISA-4690)", () => {
    const lines = ["planning", "orchestration", "builder", "slice 1"];
    const { total } = costPerItem({
      rows: lines.map((line, i) => row(OPUS, { input: 10 ** i }, { line })),
      landed,
      itemTopic,
      kinds,
    });
    expect(total).toMatchObject({
      planning: 1,
      orchestration: 10,
      builder: 100,
      slices: 1000,
      weighted: 1111,
    });
  });

  it("prints a line per day and kind, the total and the unpriced models", () => {
    const text = formatItems(got);
    expect(text).toEqual(lineWith(`${D2} feature: `, "0 items", "0.00M"));
    expect(text).not.toMatch(new RegExp(`${D2} feature:.*per item`));
    expect(text).toMatch(/^total: 4 items, .*per item$/m);
    expect(text).toEqual(lineWith("unpriced", "claude-test-9"));
  });

  it("counts a topic the registry doesn't name, and an item with none, as features", () => {
    const r = costPerItem({
      rows: [row(OPUS, { input: 8 }, { topic: "orchard" })],
      landed: [{ day: D1, ids: ["SAM-7"] }],
      itemTopic: {},
      kinds: {},
    });
    expect(round(r.days)).toEqual([
      {
        day: D1,
        kind: "feature",
        items: 1,
        planning: 0,
        orchestration: 8,
        builder: 0,
        slices: 0,
        weighted: 8,
        perItem: 8,
      },
    ]);
  });
});

describe("costPerItem: standing spend", () => {
  // A feature row and a backlog session's row, whose topic is its kind (and even one
  // named like a feature topic): only the feature row counts toward the feature's item.
  const rows = [
    row(OPUS, { input: 300 }, { line: "slice 1" }),
    { ...row(OPUS, { input: 700 }, { topic: "backlog" }), kind: "backlog" },
    { ...row(OPUS, { input: 40 }, { line: "subagent", topic: "garden" }), kind: "inbox" },
    { ...row(OPUS, { input: 5 }), kind: null },
  ];
  const got = costPerItem({
    rows,
    landed: [{ day: D1, ids: ["SAM-1"] }],
    itemTopic: { "SAM-1": "garden" },
    kinds: { garden: "feature" },
  });

  it("puts a row with a kind under standing-session, never under its topic's kind", () => {
    expect(round(got.days)).toEqual([
      {
        day: D1,
        kind: "feature",
        items: 1,
        planning: 0,
        orchestration: 5,
        builder: 0,
        slices: 300,
        weighted: 305,
        perItem: 305,
      },
      {
        day: D1,
        kind: "standing-session",
        items: 0,
        planning: 0,
        orchestration: 740,
        builder: 0,
        slices: 0,
        weighted: 740,
        perItem: null,
      },
    ]);
    expect(round(got.total)).toMatchObject({ items: 1, weighted: 1045 });
  });

  it("prints the standing-session line beside the others", () => {
    const text = formatItems(got);
    expect(text).toEqual(lineWith(`${D1} feature: `, "1 item,", "0.00M"));
    expect(text).toContain(`${D1} standing-session: 0 items, 0.00M weighted`);
    expect(text).not.toMatch(/standing-session:.*per item/);
  });
});

describe("costPerItem: the velocity review", () => {
  const M = 1_000_000;
  const rows = [
    row(OPUS, { input: 1 * M }, { line: "slice 1" }), // garden: a feature
    row(OPUS, { input: 0.5 * M }, { topic: "weeding" }), // a fix topic
    { ...row(OPUS, { input: 0.2 * M }, { line: "hotfix-roots", topic: "roots" }), kind: "hotfix" },
    { ...row(OPUS, { input: 0.1 * M }, { line: "side-rake", topic: "rake" }), kind: "side" },
    { ...row(OPUS, { input: 0.05 * M }, { line: "recover-garden", topic: "garden" }), kind: "recovery" },
    { ...row(OPUS, { input: 0.4 * M }, { topic: "backlog" }), kind: "backlog" },
  ];
  // SAM-8 and SAM-9 have no topic: their landing commits' types decide.
  const landed = [
    {
      day: D1,
      ids: ["SAM-1", "SAM-2", "SAM-3", "SAM-8", "SAM-9"],
      types: { "SAM-1": "feat", "SAM-2": "feat", "SAM-3": "feat", "SAM-8": "fix", "SAM-9": "feat" },
    },
  ];
  const itemTopic = { "SAM-1": "garden", "SAM-2": "arbor", "SAM-3": "weeding" };
  const kinds = { garden: "feature", weeding: "fix", arbor: "design" };
  const hours = { byClass: { feature: 1, design: 0.5, fix: 0.25, hotfix: 0.25 } };
  const got = costPerItem({ rows, landed, itemTopic, kinds, hours });

  it("counts feature+design items per working lane-hour, fix items per fix hour, spend with and without standing", () => {
    expect(round(got.review)).toEqual({
      featureItems: 3,
      featureHours: 1.5,
      featurePerHour: 2,
      fixItems: 2,
      fixHours: 0.5,
      fixPerHour: 4,
      weighted: 2.25 * M,
      withoutStanding: 1.85 * M,
    });
    const lines = formatItems(got).split("\n");
    const at = lines.findIndex((l) => l.startsWith("total:"));
    expect(lines.slice(at - 3, at)).toEqual([
      lineWith("review, feature+design: ", "3 items", "1.50", "2.00"),
      lineWith("review, fix: ", "2 items", "0.50", "4.00"),
      lineWith("review, spend: ", "2.25M", "1.85M"),
    ]);
  });

  it("shows hotfix and side rows on their own lines, recovery under standing-session", () => {
    expect(round(got.days.map((d) => [d.kind, d.items, d.weighted]))).toEqual([
      ["fix", 2, 0.5 * M],
      ["design", 1, 0],
      ["feature", 2, 1 * M],
      ["hotfix", 0, 0.2 * M],
      ["side", 0, 0.1 * M],
      ["standing-session", 0, 0.45 * M],
    ]);
  });

  it("prints — per hour for a range with no working hours", () => {
    const none = costPerItem({ rows, landed, itemTopic, kinds });
    expect(none.review).toMatchObject({ featurePerHour: null, fixPerHour: null });
    const text = formatItems(none);
    expect(text).toEqual(lineWith("review, feature+design: ", "3 items", "0.00", "—"));
    expect(text).toEqual(lineWith("review, fix: ", "2 items", "0.00", "—"));
  });
});

describe("topicKinds and itemTopics", () => {
  it("reads standing as fix, a Fable flag (an archived row's retired design too) as design and the rest as feature", () => {
    const table = (...rows) =>
      rowsOf(
        [
          "# Backlog",
          "",
          SECTION,
          "",
          "| PRD | Flags | After | Hot files | Doc and notes |",
          "| --- | --- | --- | --- | --- |",
          ...rows,
          "",
        ].join("\n"),
      );
    const backlog = table(
      "| weeding | standing | — | — | — |",
      "| arbor | skeptic-fable, hold | — | — | — |",
      "| trellis | plan-skeptic-fable | — | — | — |",
      "| hedge | code-skeptic-fable | — | — | — |",
      "| orchard | design-fable | — | — | — |",
      "| garden | — | — | — | — |",
    );
    const archive = table("| shed | done | — | — | — |", "| pergola | design, done | — | — | — |");
    expect(topicKinds([...backlog, ...archive], (flags) => flags.some((f) => f.includes("fable")))).toEqual({
      weeding: "fix",
      arbor: "design",
      trellis: "design",
      hedge: "design",
      orchard: "design",
      garden: "feature",
      shed: "feature",
      pergola: "design",
    });
  });

  it("maps each item with a topic to it, by its normalized id", () => {
    expect(
      itemTopics(
        [
          { id: "sam-1", prd: "garden" },
          { id: "SAM-2", prd: "" },
        ],
        IDS,
      ),
    ).toEqual({ "SAM-1": "garden" });
  });
});

describe("landedByDay", () => {
  it("counts an id once on its last feat or fix day; skips docs, chore and off-trunk commits", () => {
    const repo = testTempDir("cost-items-repo-");
    const env = (date) => ({
      ...process.env,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_AUTHOR_NAME: "Pat Example",
      GIT_AUTHOR_EMAIL: "pat@example.test",
      GIT_COMMITTER_NAME: "Pat Example",
      GIT_COMMITTER_EMAIL: "pat@example.test",
    });
    const git = (date, ...args) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: env(date), stdio: "pipe" }).trim();
    let n = 0;
    const commit = (date, subject) => {
      writeFileSync(join(repo, "beds.txt"), `${n++}\n`);
      git(date, "commit", "-q", "-am", subject);
    };
    git("2026-03-01T09:00:00Z", "init", "-q", "-b", "main");
    writeFileSync(join(repo, "beds.txt"), "start\n");
    git("2026-03-01T09:00:00Z", "add", "-A");
    git("2026-03-01T09:00:00Z", "commit", "-q", "-m", "chore: start");
    commit("2026-03-02T10:00:00Z", "feat(garden): beds, wave 1 (SAM-1, SAM-2)");
    commit("2026-03-02T11:00:00Z", "docs(garden): a changelog line (SAM-5)");
    commit("2026-03-02T12:00:00Z", "chore(garden): tidy (SAM-6)");
    // A topic branch's own commits land by a merge: only the merge is first-parent.
    git("2026-03-03T09:00:00Z", "checkout", "-q", "-b", "slice/garden/2");
    commit("2026-03-03T09:00:00Z", "feat(garden): the slice's own commit (SAM-7)");
    git("2026-03-03T10:00:00Z", "checkout", "-q", "main");
    git(
      "2026-03-03T10:00:00Z",
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "feat(garden)!: beds, wave 2 (SAM-1)",
      "slice/garden/2",
    );
    commit("2026-03-04T10:00:00Z", "fix(weeding): roots (SAM-3)");
    // SAM-2's last naming commit is a feat, SAM-3's a fix: each id carries that commit's type.
    commit("2026-03-04T11:00:00Z", "fix(garden): a bed's edge (SAM-2)");
    expect(landedByDay(repo, "main", { ids: IDS })).toEqual([
      { day: "2026-03-03", ids: ["SAM-1"], types: { "SAM-1": "feat" } },
      { day: "2026-03-04", ids: ["SAM-2", "SAM-3"], types: { "SAM-2": "fix", "SAM-3": "fix" } },
    ]);
    expect(landedByDay(repo, "main", { since: "2026-03-03", until: "2026-03-03", ids: IDS })).toEqual([
      { day: "2026-03-03", ids: ["SAM-1"], types: { "SAM-1": "feat" } },
    ]);
  });
});

const price = (/** @type {number} */ input) => ({ input, output: 0, write5m: 0, write1h: 0, read: 0 });
const PRICES = { [OPUS]: price(5), [HAIKU]: price(1) };

const spent = (topic, model, input, at = "2026-12-02T10:00:00.000Z") => ({
  model,
  input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  topic,
  at,
});

const churnOf = ({ test = 0, red = 0 } = {}) => ({
  checks: { runs: test, test, budget: 0, silence: 0, time: 0, flaky: 0 },
  landings: { runs: 0, refused: 0, flakeReruns: 0 },
  ci: { runs: red, red, reruns: 0 },
});
describe("topicChurn", () => {
  it("sums a topic's dated spend over two models, leaving an undated row out, joins churn, sorts by spend", () => {
    const rows = [
      spent("alpha", OPUS, 100),
      spent("alpha", HAIKU, 250),
      spent("alpha", HAIKU, 500, null),
      spent("beta", OPUS, 1000),
      { ...spent("", OPUS, 9999) },
    ];
    const list = topicChurn({
      rows,
      churn: { alpha: churnOf({ test: 2 }), gamma: churnOf({ red: 1 }) },
      prices: PRICES,
    });
    expect(list.map((t) => t.topic)).toEqual(["beta", "alpha", "gamma"]);
    expect(list[1]).toEqual({ topic: "alpha", weighted: 150, ...churnOf({ test: 2 }) });
    // The topics' spend never tops the report's total for the same rows (RISA-2318).
    const total = costPerItem({ rows, landed: [], itemTopic: {}, kinds: {}, prices: PRICES }).total.weighted;
    expect(list.reduce((sum, t) => sum + t.weighted, 0)).toBeLessThanOrEqual(total);
    expect(list[0]).toEqual({ topic: "beta", weighted: 1000, ...churnOf() });
    expect(list[2]).toEqual({ topic: "gamma", weighted: 0, ...churnOf({ red: 1 }) });
  });
});

describe("formatTopicChurn", () => {
  it("prints the heading and a line per topic, nothing for an empty list", () => {
    expect(formatTopicChurn([])).toEqual([]);
    const c = churnOf({ test: 3 });
    c.checks = { runs: 9, test: 3, budget: 1, silence: 2, time: 4, flaky: 5 };
    c.landings = { runs: 6, refused: 7, flakeReruns: 8 };
    c.ci = { runs: 10, red: 11, reruns: 12 };
    expect(formatTopicChurn([{ topic: "alpha", weighted: 2_500_000, ...c }])).toEqual([
      "by topic",
      lineWith(
        /^alpha: 2\.50M /,
        "test 3",
        "budget 1",
        "silence 2",
        "time 4",
        "flaky 5",
        /\b6\b/,
        "refused 7",
        /\b8\b/,
        "runs 10",
        "red 11",
        "reruns 12",
      ),
    ]);
  });
});
