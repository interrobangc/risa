// An unwaited card and its late answer, from a files store through listAsks to the pick (card-gate slice 7).
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { isLateCard, AS_CARDED } from "../planning/door.ts";
import { answerAsk, createAsk, dismissAsk, formatAsks, listAsks } from "../attention/door.ts";
import { storeFor } from "../attention/asks-store.ts";
import { archiveAsks, isArchivable } from "../attention/tidy.ts";
import { openQuestions } from "../scheduling/pick-holds.ts";
import { pick } from "../scheduling/pick.ts";
import { topicHeld } from "./dispatch-stuck.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const DAY = 86_400_000;
let dir;
beforeEach(() => (dir = join(testTempDir("dispatch-card-"), "asks")));

const card = (topic = "t", extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic,
    text: "Card for t: build the thing?",
    session: `plan-${topic}`,
    options: [AS_CARDED, "Build it without the added parts", "Steer", "Don't build it"],
    recommended: AS_CARDED,
    card: true,
    ...extra,
  });
const unwaited = (topic = "t") => card(topic, { unwaited: true });
// The stamp slice 5's finish writes; written here by hand.
const stamp = (id, at = NOW) =>
  storeFor(dir).change(id, (a) => ({ ...a, planned: { at: new Date(at).toISOString() } }));

const row = (topic, state = "planned") => ({ topic, state, flags: "", waiting: 1 });
const go = (facts) => pick({ now: NOW, ...facts, asks: listAsks(dir, { owed: isLateCard }) });
const whyOf = (p, topic) => p.reasons.find((r) => r.topic === topic)?.why;
const planWorktree = (topic) => ({
  path: `/repo/.loops/plan-${topic}`,
  branch: `plan/${topic}`,
  name: `plan-${topic}`,
});

describe("an unwaited card holds nothing", () => {
  it("a row whose only open question is an unwaited card may start, stamped or not", () => {
    const a = unwaited();
    expect(go({ rows: [row("t")] }).topic).toBe("t");
    stamp(a.id);
    expect(go({ rows: [row("t")] }).topic).toBe("t");
  });

  it("a card filed without unwaited still blocks with the open-question reason", () => {
    const a = card();
    const p = go({ rows: [row("t")] });
    expect(p.topic).not.toBe("t");
    expect(whyOf(p, "t")).toBe(`has an open question (${a.id})`);
  });

  it("openQuestions leaves the unwaited card out (what land-idle reads), the waited one in", () => {
    const u = unwaited("u");
    const w = card("w");
    expect(listAsks(dir, { owed: isLateCard }).map((a) => a.id)).toEqual(
      expect.arrayContaining([u.id, w.id]),
    );
    expect(openQuestions(listAsks(dir, { owed: isLateCard })).map((a) => a.id)).toEqual([w.id]);
  });

  it("its planner stays counted as active: a second topic is not planned past the cap", () => {
    unwaited("p");
    const facts = {
      rows: [row("p", "draft"), row("q", "to-write")],
      worktrees: [planWorktree("p")],
      caps: { prds: 2, planners: 1 },
    };
    const held = go(facts);
    expect(held.planTopic ?? null).not.toBe("q");
    expect(whyOf(held, "q")).toMatch(/a planner is running \(plan-p\)/);
  });

  it("the stall facts: an unwaited card is no open ask; a waited one is", () => {
    unwaited("u");
    card("w");
    const asks = listAsks(dir, { owed: isLateCard });
    expect(topicHeld(asks, "u")).toBe(false);
    expect(topicHeld(asks, "w")).toBe(true);
  });
});

describe("a late card", () => {
  for (const answer of ["Steer: smaller, please", "Build it without the added parts"])
    it(`answered "${answer}" after its plan blocks the row until dismissed`, () => {
      const a = unwaited();
      stamp(a.id);
      answerAsk(dir, a.id, answer, { now: NOW });
      const why = whyOf(go({ rows: [row("t")] }), "t");
      expect(why).toContain(a.id);
      expect(why).toContain(answer);
      expect(why).toContain("flags+=replan");
      expect(why).toContain(`asks --done ${a.id}`);
      expect(formatAsks(listAsks(dir, { owed: isLateCard }), isLateCard, NOW)).toContain(
        `late answer: "${answer}"`,
      );
      dismissAsk(dir, a.id, { now: NOW });
      expect(go({ rows: [row("t")] }).topic).toBe("t");
    });

  it(`"${AS_CARDED}" answered late does not block`, () => {
    const a = unwaited();
    stamp(a.id);
    answerAsk(dir, a.id, AS_CARDED, { now: NOW });
    expect(go({ rows: [row("t")] }).topic).toBe("t");
  });

  it("a card with no planned stamp never blocks once answered", () => {
    const a = unwaited();
    answerAsk(dir, a.id, "Steer: no", { now: NOW });
    expect(go({ rows: [row("t")] }).topic).toBe("t");
    expect(listAsks(dir, { owed: isLateCard }).map((x) => x.id)).not.toContain(a.id);
  });

  it("stays listed and unarchived at any age; archivable once dismissed and aged", () => {
    const a = unwaited();
    stamp(a.id, NOW - 30 * DAY);
    answerAsk(dir, a.id, "Don't build it", { now: NOW - 20 * DAY });
    expect(listAsks(dir, { owed: isLateCard }).map((x) => x.id)).toContain(a.id);
    expect(archiveAsks(dir, { owed: isLateCard, now: NOW })).toEqual([]);
    expect(listAsks(dir, { owed: isLateCard }).map((x) => x.id)).toContain(a.id);
    dismissAsk(dir, a.id, { now: NOW });
    const done = listAsks(dir, { all: true }).find((x) => x.id === a.id);
    expect(isArchivable(done, isLateCard, NOW + 2 * DAY)).toBe(true);
    expect(archiveAsks(dir, { owed: isLateCard, now: NOW + 2 * DAY }).map((x) => x.id)).toEqual([a.id]);
  });
});
