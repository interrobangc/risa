// A landing's code review on values (code-gate.ts): no records, no checkout. What the records
// themselves answer is land-skeptic.test.mjs's; the gate inside a landing, land-code-gate.test.mjs's.
import { describe, expect, it } from "vitest";

import { codeGate, creditsGate } from "./code-gate.ts";

const TIP = "a".repeat(40);
const review = (answer, more = {}) => ({
  ...{ tip: TIP, byUser: false, noted: "", unread: "", codexClean: false },
  ask: () => answer,
  say() {},
  ...more,
});
const GO = { code: 0, out: "code review: go on aaaaaaa (s1)" };
const OVERRIDE = { code: 0, out: "code review: override s2: filed" };
const NO = { code: 1, out: "code review: none: a topic wave lands on a go for its tip. Review it" };
const added = (r) => r.values?.verdicts;

describe("codeGate", () => {
  it("passes on a go, which the report doesn't repeat, and notes an override once", () => {
    expect(codeGate(review(GO))).toEqual({ outcome: "go", values: { verdicts: "" } });
    const first = codeGate(review(OVERRIDE));
    expect(added(first)).toBe(`- ${OVERRIDE.out}\n`);
    expect(added(codeGate(review(OVERRIDE, { noted: added(first) })))).toBe("");
  });

  it("refuses with no go, cause code-review", () => {
    expect(codeGate(review(NO))).toEqual({ outcome: "refuse", cause: "code-review", why: NO.out, exit: 1 });
  });

  it("refuses on a gate that couldn't be read, even on the user's word or a clean Codex", () => {
    const more = { byUser: true, unread: "the row is unread", codexClean: true };
    for (const answer of [
      { code: 2, out: "crashed" },
      { code: 143, out: "" },
    ]) {
      const r = codeGate(review(answer, more));
      expect(r).toMatchObject({ outcome: "refuse", cause: "code-review" });
      expect(r.why).toContain("not a no-go");
    }
  });

  it("takes Codex's clean verdict on the tip only while the row is unread", () => {
    const unread = "the row is unread";
    expect(codeGate(review(NO, { unread, codexClean: true })).outcome).toBe("go");
    expect(codeGate(review(NO, { codexClean: true })).outcome).toBe("refuse");
    const r = codeGate(review(NO, { unread }));
    expect(r.outcome).toBe("refuse");
    expect(r.why).toContain(unread);
  });

  it("passes on the user's word, noted once", () => {
    const first = codeGate(review(NO, { byUser: true }));
    expect(added(first)).toContain("--by-user");
    expect(added(codeGate(review(NO, { byUser: true, noted: `- else\n${added(first)}` })))).toBe("");
  });

  it("on an order of the user's, names it, and refuses once it doesn't hold, whatever Codex passed (RISA-5627)", () => {
    const onOrder = { byUser: true, order: () => ({ word: "the user's order p9" }) };
    const line = added(codeGate(review(NO, onOrder)));
    expect(line).toContain("the user's order p9");
    expect(line).not.toContain("--by-user");
    // Whatever else would pass it, the report names the order.
    for (const [answer, more] of [
      [OVERRIDE, {}],
      [NO, { unread: "the row is unread", codexClean: true }],
    ])
      expect(added(codeGate(review(answer, { ...onOrder, ...more })))).toContain("the user's order p9");
    const dropped = { ...onOrder, order: () => ({ no: "it was dropped" }) };
    for (const more of [{}, { unread: "the row is unread", codexClean: true }])
      for (const answer of [NO, OVERRIDE])
        expect(codeGate(review(answer, { ...dropped, ...more }))).toMatchObject({
          outcome: "refuse",
          why: "it was dropped",
        });
  });
});

describe("creditsGate", () => {
  const out = { because: "Codex is out of credits", branch: "hotfix/x", noReview: true };

  it("notes the go that stands in for Codex, with why, once", () => {
    const first = creditsGate(review(GO, out));
    expect(added(first)).toContain("Codex is out of credits; code review: go");
    expect(added(creditsGate(review(GO, { ...out, noted: added(first) })))).toBe("");
  });

  it("refuses with no go, saying the branch lands on the code review in Codex's place", () => {
    const r = creditsGate(review(NO, out));
    expect(r).toMatchObject({ outcome: "refuse", cause: "code-review" });
    expect(r.why).toContain("Codex is out of credits, so hotfix/x lands on the code skeptic's go");
    expect(r.why).not.toContain("a topic wave lands");
  });

  it("passes on the user's word, and never on a gate that couldn't be read", () => {
    const word = creditsGate(review(NO, { ...out, byUser: true }));
    expect(added(word)).toContain("--by-user");
    // Only a go of the review's own is read again before the merge (RISA-6011).
    expect(word.values.reviewed).toBeUndefined();
    expect(creditsGate(review(GO, { ...out, byUser: true })).values.reviewed).toBe("1");
    expect(creditsGate(review({ code: 2, out: "" }, { ...out, byUser: true })).outcome).toBe("refuse");
  });

  it("on an order of the user's, names it, and refuses once it doesn't hold, whatever the review says (RISA-5767)", () => {
    const on = { ...out, byUser: true, order: () => ({ word: "the user's order p9" }) };
    const line = added(creditsGate(review(NO, on)));
    expect(line).toContain("the user's order p9");
    expect(line).not.toContain("--by-user");
    expect(creditsGate(review({ code: 2, out: "" }, on)).outcome).toBe("refuse");
    for (const answer of [GO, NO])
      expect(creditsGate(review(answer, { ...on, order: () => ({ no: "it was dropped" }) }))).toMatchObject({
        outcome: "refuse",
        why: "it was dropped",
      });
  });
});
