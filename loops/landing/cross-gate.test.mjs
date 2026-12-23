// The cross-repo gates' decisions (cross-gate.ts) on facts as values: one case a refusal and a go, and nothing
// read past the first refusal. The same gates over real checkouts are land-cross.test.mjs's.
import { describe, expect, it } from "vitest";
import { homeDecision, sideDecision } from "./cross-gate.ts";

/** FACTS as functions that note each one asked in READ. @param {Record<string, unknown>} facts @param {string[]} read */
const asking = (facts, read) =>
  Object.fromEntries(
    Object.entries(facts).map(([k, v]) => [
      k,
      (/** @type {unknown[]} */ ...args) => {
        read.push(k);
        return typeof v === "function" ? v(...args) : v;
      },
    ]),
  );

describe("the home gate", () => {
  const slice = (/** @type {number} */ n, repo = "") =>
    `## Slice ${n}: S${n}\n\nStack: no · Reads: none · Tests: unit${repo && ` · Repo: ${repo}`}\n`;
  const table = (/** @type {Record<number, string>} */ states) =>
    `## Status\n\n| Slice | State |\n| --- | --- |\n${Object.entries(states)
      .map(([n, s]) => `| ${n} | ${s} |`)
      .join("\n")}\n`;
  const PLAN = `# Plan\n\n${slice(1)}\n${slice(2, "side")}\n${slice(3)}`;

  /** The gate on PLAN with sides of FACTS over a good one, by name. @param {Record<string, any>} [sides] */
  const decide = (sides = {}, { planText = PLAN, later = [3] } = {}) => {
    /** @type {string[]} */
    const read = [];
    const good = { hasBranch: true, started: false, onBranch: true, changed: false, level: true };
    const decision = homeDecision({
      topic: "x",
      planText,
      risa: "/home/bin/risa",
      side: (name) => {
        read.push(name);
        const own = sides[name] ?? {};
        if (own.refusal) return own;
        const at = { worktree: `/${name}/x`, branch: "feature/x", trunk: "main" };
        return /** @type {any} */ ({ ...at, ...asking({ ...good, ...own }, read) });
      },
      later: () => {
        read.push("later");
        return later;
      },
    });
    return { ...decision, read };
  };

  it("passes a plan with no side, and asks nothing", () => {
    expect(decide({}, { planText: `# Plan\n\n${slice(1)}` })).toEqual({ refusal: null, notes: [], read: [] });
  });

  it("refuses a plan whose sides don't read, and asks nothing", () => {
    const r = decide({}, { planText: `# Plan\n\n${slice(1, "Bad Name!")}` });
    expect(r.refusal).toContain("the plan's sides don't read");
    expect(r).toMatchObject({ notes: [], read: [] });
  });

  it("passes a side that is there, clean and level", () => {
    const read = ["side", "hasBranch", "onBranch", "changed", "level"];
    expect(decide()).toEqual({ refusal: null, notes: [], read });
  });

  it.each([
    ["not found here", { refusal: "land: no such side" }, "no such side", []],
    ["with no worktree on its branch", { onBranch: false }, "isn't a worktree on", ["hasBranch", "onBranch"]],
    ["with changes", { changed: true }, "uncommitted changes", ["hasBranch", "onBranch", "changed"]],
    ["behind its trunk", { level: false }, "lags its trunk", ["hasBranch", "onBranch", "changed", "level"]],
  ])("refuses a side %s, and reads no further", (_, facts, says, read) => {
    const planText = `${PLAN}\n${slice(4, "other")}`;
    const r = decide({ side: facts }, { planText });
    expect(r.refusal).toContain(says);
    expect(r.read).toEqual(["side", ...read]);
  });

  describe("a side with no branch", () => {
    const early = `${PLAN}\n${table({ 1: "merged", 2: "to do", 3: "to do" })}`;
    const without = (more = {}, opts = {}) =>
      decide({ side: { hasBranch: false, ...more } }, { planText: early, ...opts });

    it("waits, named, while its slices haven't started and the home has one to land after", () => {
      const r = without();
      expect(r.refusal).toBeNull();
      expect(r.notes).toHaveLength(1);
      expect(r.notes[0]).toContain("side side");
    });

    it.each([
      ["at the home's last landing", without({}, { later: [] })],
      ["when only a side's slice is left", without({}, { later: [2] })],
      ["when a slice has a branch there", without({ started: true })],
      [
        "when its slice reads started",
        without({}, { planText: early.replace("| 2 | to do", "| 2 | merged") }),
      ],
      ["when the plan has no table", without({}, { planText: PLAN })],
    ])("is refused %s", (_, r) => {
      expect(r.refusal).toContain("has no branch feature/x");
      expect(r.notes).toEqual([]);
    });
  });
});

describe("the side gate", () => {
  const marker = { home: "throwaway", homeMain: "/home", topic: "x" };
  const SHA = "0123456789abcdef";
  /** The gate on FACTS over good ones. @param {Record<string, unknown>} [facts] */
  const decide = (facts = {}) => {
    /** @type {string[]} */
    const read = [];
    const good = { landing: SHA, version: "0.2.0", tagged: true, carries: true, installed: true };
    const all = { trunk: "main", prd: "prd/x", release: (/** @type {string} */ t) => `/releases/${t}` };
    const line = sideDecision(
      "feature/x",
      marker,
      /** @type {any} */ ({ ...all, ...asking({ ...good, ...facts }, read) }),
    );
    return { line, read };
  };

  it("passes a pin on an installed release that carries the home's landing", () => {
    expect(decide()).toEqual({
      line: null,
      read: ["landing", "version", "tagged", "carries", "installed"],
    });
  });

  it("asks of the pin's own tag, and of the landing found", () => {
    /** @type {unknown[]} */
    const args = [];
    const note = (/** @type {unknown[]} */ ...a) => args.push(a) > 0;
    decide({ tagged: note, carries: note, installed: note });
    expect(args).toEqual([["v0.2.0"], ["v0.2.0", SHA], ["v0.2.0"]]);
  });

  it.each([
    ["the home hasn't landed", { landing: null }, "holds no landing of prd/x", 1],
    ["it pins nothing", { version: null }, "sets no risaVersion", 2],
    ["its pin has no tag", { tagged: false }, "has no tag v0.2.0", 3],
    ["its pin lacks the landing", { carries: false }, "doesn't contain the home's landing 01234567", 4],
    ["its pin isn't installed", { installed: false }, "isn't installed (/releases/v0.2.0)", 5],
  ])("refuses when %s, and reads no further", (_, facts, says, reads) => {
    const r = decide(facts);
    expect(r.line).toContain(says);
    expect(r.read).toHaveLength(reads);
  });

  it("refuses a home whose config doesn't load, with its problems", () => {
    const line = sideDecision("feature/x", marker, { problems: ["no name", "no trunk"] });
    expect(line).toContain("/home");
    expect(line).toContain("no name; no trunk");
  });
});
