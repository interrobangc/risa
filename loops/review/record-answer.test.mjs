// What may be recorded of a reviewer's answer, and what a blockers record says next (record-answer.ts).
import { beforeEach, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { readCodeAnswer } from "./code-review.ts";
import { recordAnswer } from "./record-answer.ts";
import { listRecords } from "./record-store.ts";
import { ANSWER_REFUSED } from "./verdict-values.ts";

const TIP = "a".repeat(40);
const GO = "go\nholds up\nfollow-up src/a.ts:1 a long name\n";
const NO = "blockers\nit fails\nblocker src/a.ts:1 slice 2: ONE\nfollow-up src/a.ts:2 TWO\n";
/** Every value left out but these. */
const GIVEN = {
  ...{ kind: "code", verdict: "go", why: "holds up", topic: "t", tip: TIP, round: "1" },
  ...{ session: null, option: null, action: null, question: null, offers: [], askerClass: null },
  ...{ slice: null, trigger: null, pass: null, answer: () => GO },
};
const SLICES = [
  { n: 1, heading: "One", body: "", model: "opus", rerun: false },
  { n: 2, heading: "Two", body: "", model: "sonnet", rerun: false },
];

let dir, facts;
beforeEach(() => {
  dir = testTempDir("record-answer-");
  facts = {
    records: () => dir,
    repo: () => dir,
    listed: vi.fn(() => ({ shown: [], parts: false })),
    goals: vi.fn(() => []),
    short: () => false,
  };
});
const record = (over = {}, more = {}) => recordAnswer({ ...GIVEN, ...over }, { ...facts, ...more });

it("records a code verdict with the findings and goals its whole answer has, of two answers the last", () => {
  const goals = () => ["it glows"];
  const text = `${GO}goal 1 met: src/a.ts:1\n`;
  const { record: r, lines } = record({ answer: () => `go\nfirst\n${text}` }, { goals });
  expect(r).toMatchObject({ id: "s1", verdict: "go", tip: TIP, round: 1 });
  expect(r.findings).toHaveLength(1);
  expect(r.goals).toEqual([{ n: 1, goal: "it glows", state: "met", evidence: "src/a.ts:1" }]);
  expect(lines).toEqual([]);
});

it.each([
  ["none", "area: none\n", 2],
  ["none, marked up", "**area:** none\n", 2],
  ["one that keeps three", "area: deletes\n", 3],
  ["two that do", "area: sign-in, saved data\n", 3],
  ["none twice over, one of them not", `area: none\n${GO}area: privacy\n`, 3],
  ["nothing", "", 3],
])("keeps the rounds a short review leaves by its area line: %s (RISA-6229)", (_, line, rounds) => {
  const answer = () => `${GO}${line}`;
  expect(record({ answer }, { short: () => true }).record.rounds).toBe(rounds);
  expect(record({ answer }).record).not.toHaveProperty("rounds");
});

it("a short review's area line that says more than an area takes no go through", () => {
  const answer = () => `${GO}area: none, but this loses data\n`;
  expect(() => record({ answer }, { short: () => true })).toThrow(/beside its form/);
  expect(() => readCodeAnswer("go\narea: none\n")).toThrow(/no why/);
  // Blockers hold any words: what doesn't read keeps three rounds.
  const no = { verdict: "blockers", answer: () => `${NO}area: none, I think\n` };
  expect(record(no, { short: () => true }).record.rounds).toBe(3);
});

it("says of a blockers record what each one needs: its slice and model, a rerun once; a plan in parts only where", () => {
  const no = { verdict: "blockers", answer: () => NO };
  const { lines } = record(no, { listed: () => ({ shown: SLICES, parts: false }) });
  expect(lines[0]).toBe("blocker src/a.ts:1: slice 2, sonnet");
  expect(lines.filter((l) => l.includes("--redo"))).toHaveLength(1);
  expect(record(no, { listed: () => ({ shown: [], parts: true }) }).lines).toEqual(["blocker src/a.ts:1"]);
});

it("prints no rerun line for an opus slice's blocker, nor for a slice the brief didn't list", () => {
  const redos = (n, shown) => {
    const answer = () => NO.replace("slice 2", `slice ${n}`);
    const { lines } = record({ verdict: "blockers", answer }, { listed: () => ({ shown, parts: false }) });
    return lines.filter((l) => l.includes("--redo"));
  };
  expect(redos(1, SLICES)).toEqual([]);
  expect(redos(2, [])).toEqual([]);
});

it.each([
  ["a design verdict", { kind: "design" }, /nothing recorded/],
  ["a round on another kind", { kind: "ask", answer: null }, /--round is a code verdict's/],
  ["a pass on another kind", { pass: "1" }, /--pass is a plan verdict's/],
  ["a third pass", { kind: "plan", round: null, pass: "3", answer: null }, /no third pass/],
  ["a round that isn't the tip's", { round: "2" }, /round 1, not 2.*nothing recorded/],
  ["findings on another kind", { kind: "land", round: null }, /--findings is a code verdict's/],
  ["a code go without its answer", { answer: null }, /--findings <its file>; nothing recorded/],
  ["a verdict of no topic", { topic: null }, /--topic <topic>/],
  ["a goal with no answer", {}, /goal 1/, { goals: () => ["it glows"] }],
  [
    "a blocker with no slice where slices were listed",
    { verdict: "blockers", answer: () => NO.replace("slice 2: ", "") },
    /names its slice/,
    { listed: () => ({ shown: SLICES, parts: false }) },
  ],
])("records nothing of %s", (_, over, why, more = {}) => {
  expect(() => record(over, more)).toThrow(why);
  expect(listRecords(dir)).toEqual([]);
});

it.each([
  [
    "a go with a blocker",
    {},
    "go\nholds up\nblocker src/a.ts:1 slice 2: ONE\n",
    "blocker src/a.ts:1 slice 2: ONE",
  ],
  ["blockers with none", { verdict: "blockers" }, "blockers\nit fails\n", "at least one blocker"],
  ["a blocker of no slice", { verdict: "blockers" }, NO.replace("slice 2: ", ""), "blocker src/a.ts:1 ONE"],
  [
    "a blocker of another slice",
    { verdict: "blockers" },
    NO.replace("slice 2", "slice 7"),
    "blocker src/a.ts:1 slice 7: ONE",
  ],
  ["a finding in another form", {}, "go\nholds up\nfollow-up: later\n", "follow-up: later"],
])(
  "calls %s the answer's own fault, naming its line, for the next review (RISA-5566)",
  (_, over, text, line) => {
    const listed = () => ({ shown: over.verdict ? SLICES : [], parts: false });
    expect(() => record({ ...over, answer: () => text }, { listed })).toThrow(
      expect.objectContaining({ code: ANSWER_REFUSED, message: expect.stringContaining(line) }),
    );
  },
);

it("asks for a brief's slices and goals only of a whole answer on a tip", () => {
  record({ kind: "land", verdict: "go", action: "force", round: null, answer: null });
  expect(facts.listed).not.toHaveBeenCalled();
  expect(facts.goals).not.toHaveBeenCalled();
});
