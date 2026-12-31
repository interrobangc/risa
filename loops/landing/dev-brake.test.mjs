// The trunk's brake as a landing reads it, a branch's row, and which of its PRs ask Codex: on plain values.
import { describe, expect, it } from "vitest";

import { codeRow } from "./code-row.ts";
import { codexFor } from "./codex-types.ts";
import { devBrake, verdictSays } from "./dev-brake.ts";

const SHA = "aaaaaaaa11";
const facts = (over = {}) => ({
  ...{ trunk: "dev", origin: () => SHA, verdict: () => "none", notices: () => [], fixed: () => false },
  ...over,
});

describe("devBrake", () => {
  it("knows none on a trunk that reads clean", () => {
    expect(devBrake(SHA, facts())).toEqual({ why: "", fixed: false, unread: "" });
  });
  it("reads the trunk's own verdict, then origin's newer tip", () => {
    const on = (sha) => ({ origin: () => "bbbbbbbb22", verdict: (at) => (at === sha ? "brake" : "none") });
    expect(devBrake(SHA, facts(on(SHA))).why).toContain("dev's tip aaaaaaaa");
    expect(devBrake(SHA, facts(on("bbbbbbbb22"))).why).toContain("origin/dev's tip bbbbbbbb");
  });
  it("a live notice brakes it, fixed only when every item's commit is on the trunk", () => {
    const notices = () => [
      { id: "B-1", text: "one" },
      { id: "B-2", text: "two" },
    ];
    const fixed = (ids) => ids.join() === "B-1,B-2";
    expect(devBrake(SHA, facts({ notices, fixed }))).toEqual({
      why: "a dev-brake notice is live: one",
      fixed: true,
      unread: "",
    });
    expect(devBrake(SHA, facts({ notices })).fixed).toBe(false);
  });
  it("names each state it couldn't read, and none beside a known brake", () => {
    const unread = { origin: () => null, verdict: () => "unread", notices: () => null };
    expect(devBrake(SHA, facts(unread)).unread.split("; ")).toHaveLength(3);
    expect(devBrake(SHA, facts({ ...unread, notices: () => [{ id: "B-1", text: "one" }] })).unread).toBe("");
  });
  it("asks the notices alone when told to", () => {
    const never = () => {
      throw new Error("asked");
    };
    expect(devBrake(SHA, facts({ origin: never, verdict: never }), "notices").why).toBe("");
  });
});

describe("verdictSays", () => {
  it.each([
    [1, "verdict: brake · unit · aaaaaaaa · run 1", "brake"],
    [1, "verdict: brake · unit · cccccccc · run 1", "none"],
    [5, "verdict: unknown (GitHub can't be reached)", "unread"],
    [5, "verdict: unknown (no run)", "none"],
    [127, "", "unread"],
    [0, "verdict: green", "none"],
    [2, "verdict: something-new · unit · aaaaaaaa · run 1", "none"],
  ])("exit %i, %s: %s", (code, out, says) => expect(verdictSays(code, out, SHA)).toBe(says));
});

describe("codeRow", () => {
  const of = (over) => codeRow("parrot-1", { code: 0, out: "{}", err: "", ...over });
  it.each([
    [{ out: '{"flags":["standing"]}' }, "standing"],
    [{ out: '{"flags":["standing","builder"]}' }, "builder"],
    [{ out: '{"flags":["builder"]}' }, "topic"],
    [{ code: 1, err: 'no PRD row "parrot-1"' }, "topic"],
    [{ code: 1, err: "x doesn't exist (is dev checked out there?)" }, "topic"],
    [{ code: 1, err: 'x has no "PRDs" table' }, "topic"],
  ])("%o is %s", (said, row) => expect(of(said)).toEqual({ row, why: "" }));
  it("a row it can't read is unread, with why", () => {
    expect(of({ code: 1, err: "the hub is down\nmore" })).toEqual({ row: "unread", why: "the hub is down" });
    expect(of({ code: 3 })).toEqual({ row: "unread", why: "exit 3" });
    expect(of({ out: "not JSON" }).row).toBe("unread");
  });
});

describe("codexFor", () => {
  const flags = (codexReview) => ({ codexReview });
  const on = (kind, row, own) => codexFor(kind, row, flags(own), null)?.on ?? null;
  it("goes by the row only where the two types a prd/ branch can be differ", () => {
    const split = { topic: false, fixTopic: true };
    expect(on("prd", "", {})).toBe(true);
    expect(on("prd", "", split)).toBeNull();
    expect(["topic", "standing", "builder", "unread"].map((row) => on("prd", row, split))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(on("prd", "unread", { topic: true, fixTopic: false })).toBe(true);
    expect(on("hotfix", "", { hotfix: false })).toBe(false);
  });

  it("takes a topic named as a fix topic for one, whatever its row says (RISA-6276)", () => {
    const fixesOff = flags({ topic: true, fixTopic: false });
    for (const row of ["", "topic", "standing", "unread"])
      expect(codexFor("prd", row, fixesOff, null, "fixes-lamp-2")?.on).toBe(false);
    expect(codexFor("prd", "topic", fixesOff, null, "lamp-fixes")?.on).toBe(true);
  });
});
