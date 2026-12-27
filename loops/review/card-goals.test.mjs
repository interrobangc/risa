// A card's goals read from its text, and the reviewer's goal lines (card-goals.ts).
import { describe, expect, it } from "vitest";
import { cardGoals, isGoalLine, parseGoals } from "./card-goals.ts";
import { ANSWER_REFUSED } from "./verdict-values.ts";

describe("cardGoals", () => {
  it.each([
    [
      "bullets, a wrapped one whole",
      "How we'll know it's solved:\n\n- the lamp\n  stays on;\n- it is quiet\n\nWon't do: x",
      ["the lamp stays on", "it is quiet"],
    ],
    [
      "words before bullets, a goal unless they introduce them",
      "**How we'll know it's solved:** it glows\n- it is quiet\nRisky part: x",
      ["it glows", "it is quiet"],
    ],
    [
      "an introduction",
      "How we'll know it's solved: all of:\n1. it glows\n2. it is quiet",
      ["it glows", "it is quiet"],
    ],
    [
      'a ";" list, not split in parentheses',
      "How we\u2019ll know it\u2019s solved: it glows (at dusk; at dawn); and it is\nquiet.\nSmallest thing that passes: y",
      ["it glows (at dusk; at dawn)", "it is quiet"],
    ],
    ["one sentence", "How we'll know it's solved: it glows.\n\nWe also hope.", ["it glows"]],
    [
      "a bullet opening with a field's word",
      "How we'll know it's solved:\n- problem reports stop\n- b",
      ["problem reports stop", "b"],
    ],
    [
      "a next field with a long annotation",
      "How we'll know it's solved: it glows\nLater, if you want it (lamp-rules-and-their-timers-2, held for your pick): x",
      ["it glows"],
    ],
    ["no field", "Problem: the lamp", []],
    [
      "bold labels that end in a full stop (RISA-5179)",
      "**Problem.** Dark.\n\n**How we'll know it's solved.** It glows; it is quiet.\n\n**Who can use it.** All; any.",
      ["It glows", "it is quiet"],
    ],
    [
      "a goal in bold that opens with a field's word",
      "**How we'll know it's solved.**\n- **Problem reports** stop. Soon.\n- b\n**Risky part.** x",
      ["**Problem reports** stop. Soon", "b"],
    ],
  ])("%s", (_, text, goals) => {
    expect(cardGoals(text)).toEqual(goals);
  });
});

describe("parseGoals", () => {
  const goals = ["it glows", "it is quiet"];
  const read = (lines, verdict = "go") => parseGoals(`${verdict}\nwhy\n${lines}\n`, goals, verdict);

  it("gives each goal its state and evidence, marks round them or not", () => {
    expect(
      read("- **goal 2** after: a night's use\ngoal 1 met: src/lamp.txt:1 holds it\nfollow-up a.ts:1 x"),
    ).toEqual([
      { n: 1, goal: "it glows", state: "met", evidence: "src/lamp.txt:1 holds it" },
      { n: 2, goal: "it is quiet", state: "after", evidence: "a night's use" },
    ]);
    expect(read("goal 1 not met: dark\ngoal 2 met: x", "blockers")[0].state).toBe("not-met");
  });

  it.each([
    ["missing", "goal 1 met: x", /goal 2/],
    [
      "given twice",
      "goal 1 met: x\ngoal 1 met: y\ngoal 2 met: z",
      /goal 1 is answered twice: goal 1 met: y$/,
    ],
    ["not on the card", "goal 1 met: x\ngoal 2 met: y\ngoal 3 met: z", /goal 3/],
    ["bare", "goal 1 met:\ngoal 2 met: y", /goal 1 has no evidence.*: goal 1 met:$/],
    ["in another form", "goal 1 is done\ngoal 2 met: y", /goal 1 is done/],
    ["not met beside a go", "goal 1 not-met: x\ngoal 2 met: y", /verdict is go/],
  ])("refuses a goal %s", (_, lines, error) => {
    expect(() => read(lines)).toThrow(error);
    // The answer's own fault, whichever it is: the next review is told of it (RISA-5566).
    expect(() => read(lines)).toThrow(expect.objectContaining({ code: ANSWER_REFUSED }));
  });

  it("takes prose about goals for no goal line", () => {
    expect(isGoalLine("goals: all met")).toBe(false);
    expect(parseGoals("go\nthe goals hold\n", [], "go")).toEqual([]);
  });
});
