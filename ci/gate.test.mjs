import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { decideGate, needsBlame, trunkPassed, trunkVouch, verdictMeets, walkVerdicts } from "./gate.mjs";
import { lineWith } from "../loops/test-support/line-with.ts";

const failing = { job: "unit", file: "a.test.ts", name: "fails" };
const placed = { ...failing, key: "k", brake: false };
const retryCmd = "pnpm prd ci run unit --ref b --wait";
const split = (over = {}) => ({ dev: [], branch: [], unknown: [], ...over });
const decide = (verdict, over = {}) =>
  decideGate({ verdict: { ranTier: "unit", ...verdict }, tier: "unit", branch: "b", touched: [], ...over });

describe("verdictMeets", () => {
  it("never takes a proof run's verdict", () => {
    expect(verdictMeets({ ranTier: "candidate", forcedFlake: "sign-in" }, "unit")).toBe(false);
  });

  it.each([
    [{ ranTier: "components" }, "components", true],
    [{ ranTier: "full" }, "components", true],
    [{ ranTier: "integration" }, "components", false],
    [{ ranTier: "integration", tier: "full" }, "full", false],
    [{ tier: "full" }, "unit", false],
    [{ ranTier: "full", narrowed: true }, "unit", false],
    [{ ranTier: "nonsense" }, "unit", false],
    [null, "unit", false],
  ])("%j for %s: %s", (verdict, tier, met) => {
    expect(verdictMeets(verdict, tier)).toBe(met);
  });
});

describe("decideGate", () => {
  it("green lands", () => {
    expect(decide({ kind: "green" })).toMatchObject({ land: true, code: 0, fileFlakes: false });
  });

  it("a flake outside the branch's files lands and is filed", () => {
    const flaky = [{ file: "other.test.ts", name: "x" }];
    expect(decide({ kind: "flake", flaky })).toMatchObject({ land: true, fileFlakes: true });
  });

  it("a flake in a touched file refuses, naming it, before any blame", () => {
    const verdict = { kind: "file", flaky: [{ file: "a.test.ts", name: "x" }] };
    expect(needsBlame(verdict, ["a.test.ts"])).toBe(false);
    const out = decide(verdict, { touched: ["a.test.ts"] });
    expect(out).toMatchObject({ land: false, code: 2 });
    expect(out.lines.join("\n")).toContain("a.test.ts: x");
    expect(out.lines.join("\n")).toContain(retryCmd);
  });

  it("a flake verdict in a touched file refuses with the fresh-run command; outside them it lands with none", () => {
    const flaky = [{ file: "a.test.ts", name: "x" }];
    const own = decide({ kind: "flake", flaky }, { touched: ["a.test.ts"] });
    expect(own).toMatchObject({ land: false, code: 2 });
    expect(own.lines.join("\n")).toContain(retryCmd);
    const other = decide({ kind: "flake", flaky }, { touched: ["b.test.ts"] });
    expect(other).toMatchObject({ land: true, code: 0 });
    expect(other.lines.join("\n")).not.toContain(retryCmd);
  });

  it.each([
    ["infra", 4],
    ["something-new", 5],
  ])("%s refuses with how to retry", (kind, code) => {
    const out = decide({ kind });
    expect(out).toMatchObject({ land: false, code });
    expect(out.lines.join("\n")).toContain("pnpm prd ci run unit --ref b --wait");
  });

  it("a green run over a tier ceiling lands with one warning per breach, and a stored time verdict reads as green", () => {
    const breaches = [
      { job: "test", measure: "core:unit", seconds: 57 },
      { job: "test", measure: "core:tooling", seconds: 90 },
    ];
    const out = decide({ kind: "green", time: { jobs: ["test"], breaches } });
    expect(out).toMatchObject({ land: true, code: 0, fileFlakes: false });
    expect(out.lines.join("\n")).not.toContain(retryCmd);
    expect(out.lines.slice(1).map((l) => [l.includes("core:unit"), l.includes("core:tooling")])).toEqual([
      [true, false],
      [false, true],
    ]);
    const verdict = JSON.parse(
      readFileSync(new URL("./verdict.fixtures/branch-time-failure.json", import.meta.url), "utf8"),
    );
    expect(verdict.kind).toBe("time");
    expect(needsBlame(verdict, [])).toBe(false);
    expect(decideGate({ verdict, tier: "unit", branch: "b", touched: [] })).toMatchObject({
      land: true,
      code: 0,
    });
  });

  it("file lands when every failure is dev's, and files its flakes", () => {
    const blamed = { code: 0, split: split({ dev: [placed] }), ids: new Map([["k", "B-7"]]) };
    const flaky = [{ file: "other.test.ts", name: "x" }];
    const out = decide({ kind: "file", flaky }, { blamed });
    expect(out).toMatchObject({ land: true, code: 0, fileFlakes: true });
    expect(out.lines.join("\n")).not.toContain(retryCmd);
  });

  it("file refuses naming the branch's failures", () => {
    const blamed = { code: 2, split: split({ branch: [placed] }), ids: new Map() };
    const out = decide({ kind: "file" }, { blamed });
    expect(out).toMatchObject({ land: false, code: 2 });
    expect(out.lines.join("\n")).toContain("a.test.ts: fails");
    expect(out.lines.join("\n")).toContain(retryCmd);
  });

  it("blame's unknown is a refusal, never dev's", () => {
    const blamed = {
      code: 5,
      split: split({ dev: [placed], unknown: [placed] }),
      ids: new Map([["k", "B-7"]]),
    };
    expect(decide({ kind: "file" }, { blamed })).toMatchObject({ land: false, code: 5 });
  });

  it("a test that passed on the trunk's one run refuses as unknown, saying one run can't clear it (RISA-1851)", () => {
    const passed = { ...placed, passedOnTrunk: true };
    const out = decide(
      { kind: "file" },
      { blamed: { code: 5, split: split({ unknown: [passed] }), ids: new Map() } },
    );
    expect(out).toMatchObject({ land: false, code: 5 });
    expect(out.lines[0]).toContain("clean trunk run");
    expect(out.lines[0]).toContain(retryCmd);
    expect(out.lines).toContain("  a.test.ts: fails");
    const job = { job: "unit", key: "j", brake: true };
    const other = decide(
      { kind: "brake" },
      { blamed: { code: 5, split: split({ unknown: [job] }), ids: new Map() } },
    );
    expect(other.lines.join("\n")).not.toContain("clean trunk run");
  });

  it("blame's setup failure (exit 4) refuses as infra, naming the job, its step and its rerun (RISA-3685)", () => {
    const blamed = {
      code: 4,
      split: split(),
      ids: new Map(),
      failures: { setup: [{ job: "integration", step: "Start Postgres" }] },
      runId: 4242,
    };
    const out = decide({ kind: "file" }, { blamed });
    expect(out).toMatchObject({ land: false, code: 4 });
    const text = out.lines.join("\n");
    expect(text).toContain("integration");
    expect(text).toContain("Start Postgres");
    expect(text).toContain("gh run rerun 4242 --failed");
    expect(text).toContain(retryCmd);
    expect(text).not.toContain("can't say whose");
  });

  it("no blame result refuses", () => {
    expect(decide({ kind: "file" })).toMatchObject({ land: false, code: 5 });
  });

  it("an exit 0 with nothing placed on dev refuses", () => {
    const blamed = { code: 0, split: split(), ids: new Map() };
    expect(decide({ kind: "brake" }, { blamed })).toMatchObject({ land: false, code: 5 });
  });

  it("a dev failure with no filed item refuses", () => {
    const blamed = { code: 0, split: split({ dev: [placed] }), ids: new Map() };
    expect(decide({ kind: "file" }, { blamed })).toMatchObject({ land: false, code: 5 });
  });

  describe("a brake", () => {
    const brake = { job: [], tests: [failing], files: [] };
    const blamed = { code: 0, split: split({ dev: [placed] }), ids: new Map([["k", "B-7"]]) };

    it("refuses naming dev's item, reading brake-ness from the branch's verdict", () => {
      const out = decide({ kind: "brake", brake }, { blamed });
      expect(out).toMatchObject({ land: false, code: 1 });
      expect(out.lines.join("\n")).toContain("(B-7)");
    });

    it("lands with --fixes naming that item", () => {
      expect(decide({ kind: "brake", brake }, { blamed, fixes: ["B-7"] }).land).toBe(true);
    });

    it("another item doesn't clear it", () => {
      expect(decide({ kind: "brake", brake }, { blamed, fixes: ["B-8"] }).land).toBe(false);
    });

    it("a brake job with no file", () => {
      const job = { job: "static", key: "j", brake: false };
      const out = decide(
        { kind: "brake", brake: { jobs: ["static"], tests: [], files: [] } },
        { blamed: { code: 0, split: split({ dev: [job] }), ids: new Map([["j", "B-9"]]) } },
      );
      expect(out).toMatchObject({ land: false, code: 1 });
      expect(out.lines.join("\n")).toEqual(lineWith("static", "B-9"));
    });
  });
});

describe("trunkPassed", () => {
  const blamed = (code, over, trunkRunId = 900) => ({ code, split: split(over), ids: new Map(), trunkRunId });
  it("names the trunk's run where it passed a failure of the branch's", () => {
    expect(trunkPassed(blamed(2, { branch: [placed] }))).toBe("900");
  });
  it.each([
    ["it failed there too", blamed(0, { dev: [placed] })],
    ["some failures can't be placed", blamed(5, { branch: [placed], unknown: [placed] })],
    ["the trunk lacks the test's file", blamed(2, { branch: [{ ...placed, absent: true }] })],
    ["a job failed with no file", blamed(2, { branch: [{ job: "unit", key: "j", brake: false }] })],
    ["no comparison ran", blamed(2, { branch: [placed] }, null)],
  ])("names none where %s", (_, of) => {
    expect(trunkPassed(of)).toBeNull();
  });
});

describe("walkVerdicts", () => {
  // History newest first: each commit's own change and its verdicts (ranTier → kind).
  const walk = (
    /** @type {{ sha: string, change: string | null, verdicts?: Record<string, string> }[]} */ history,
    tier = "components",
    touched = /** @type {string[]} */ ([]),
  ) => {
    const asked = /** @type {string[]} */ ([]);
    const result = walkVerdicts({
      commits: history.map((c) => c.sha),
      tier,
      touched,
      verdictAt: (sha, t) => {
        asked.push(`${sha}@${t}`);
        const c = history.find((h) => h.sha === sha);
        const hit = Object.entries(c?.verdicts ?? {}).find(([ran]) => verdictMeets({ ranTier: ran }, t));
        if (!hit) return { verdict: null, run: null };
        const [ranTier, kind] = hit;
        const flaky = kind === "flake" ? [{ file: "a.test.ts" }] : [];
        return { verdict: { commit: sha, ranTier, kind, flaky, runId: `${sha}-${ranTier}` }, run: null };
      },
      changeOf: (sha) => history.find((h) => h.sha === sha)?.change ?? null,
    });
    return { result, asked };
  };
  const wave = { sha: "wave", change: null, verdicts: { components: "green" } };

  it("takes the tip's own verdict", () => {
    const { result } = walk([{ sha: "tip", change: null, verdicts: { full: "green" } }]);
    expect(result).toMatchObject({ verdict: { commit: "tip" }, carried: null, need: "components" });
  });

  it("carries a verdict over docs and tooling commits and a tooling-only sync, with no rerun", () => {
    const { result } = walk([{ sha: "docs", change: "none" }, { sha: "sync", change: "none" }, wave]);
    expect(result).toMatchObject({ verdict: { commit: "wave" }, carried: null, need: "components" });
  });

  it("asks a sync that brought server code for an integration recheck, carrying the wave's green", () => {
    const { result } = walk([{ sha: "sync", change: "integration" }, wave]);
    expect(result).toMatchObject({
      verdict: null,
      carried: { verdict: { commit: "wave" } },
      need: "integration",
    });
  });

  it("takes a recheck on the tip or behind docs, never one older than the sync", () => {
    const tip = walk([
      { sha: "docs", change: "none", verdicts: { integration: "green" } },
      { sha: "sync", change: "integration" },
      wave,
    ]).result;
    expect(tip).toMatchObject({ verdict: { commit: "docs" }, carried: { verdict: { commit: "wave" } } });
    const behind = walk([
      { sha: "sync2", change: "unit" },
      { sha: "mid", change: "none", verdicts: { integration: "green" } },
      { sha: "sync", change: "integration" },
      wave,
    ]).result;
    expect(behind).toMatchObject({ verdict: null, need: "integration" });
  });

  it("asks for a recheck on the tip past one that failed, saying why; one that failed on the tip stands", () => {
    const sync = { sha: "sync", change: "integration", verdicts: { integration: "file" } };
    const past = walk([{ sha: "docs", change: "none" }, sync, wave]).result;
    expect(past).toMatchObject({ verdict: null, need: "integration" });
    expect(past).toMatchObject({ carried: { verdict: { commit: "wave" } } });
    expect(past?.why).toContain("sync");
    expect(walk([sync, wave]).result).toMatchObject({ verdict: { commit: "sync", kind: "file" } });
  });

  it("needs the highest tier any sync since brought", () => {
    const { result } = walk([{ sha: "s2", change: "unit" }, { sha: "s1", change: "integration" }, wave]);
    expect(result?.need).toBe("integration");
  });

  it("asks for the declared tier itself, never more, when a sync brought that tier or more", () => {
    for (const change of ["components", "full"]) {
      const { result } = walk([{ sha: "sync", change }, wave]);
      expect(result).toMatchObject({ verdict: null, carried: null, need: "components" });
    }
  });

  it("carries a flake outside the branch's files, not one in them, nor a failure", () => {
    const flake = { ...wave, verdicts: { components: "flake" } };
    expect(walk([{ sha: "sync", change: "unit" }, flake]).result?.carried).not.toBeNull();
    const own = walk([{ sha: "sync", change: "unit" }, flake], "components", ["a.test.ts"]);
    expect(own.result).toMatchObject({ verdict: null, carried: null, need: "components" });
    const failed = walk([
      { sha: "sync", change: "unit" },
      { ...wave, verdicts: { components: "file" } },
    ]);
    expect(failed.result).toMatchObject({ verdict: null, carried: null, need: "components" });
  });

  it("asks for a fresh run on the tip when the verdict behind a tooling commit failed, and says why", () => {
    for (const kind of ["file", "brake", "infra"]) {
      const { result, asked } = walk([
        { sha: "fix", change: "none" },
        { ...wave, verdicts: { components: kind } },
      ]);
      expect(result).toMatchObject({ verdict: null, run: null, carried: null, need: "components" });
      expect(result?.why).toEqual(lineWith(kind, "wave", "not carried"));
      expect(asked).toEqual(["fix@components", "wave@components"]);
    }
    const own = walk(
      [
        { sha: "fix", change: "none" },
        { ...wave, verdicts: { components: "flake" } },
      ],
      "components",
      ["a.test.ts"],
    );
    expect(own.result).toMatchObject({ verdict: null, need: "components", why: expect.any(String) });
  });

  it("still carries a green or an untouched flake behind a tooling commit", () => {
    for (const kind of ["green", "flake"]) {
      const { result } = walk([
        { sha: "fix", change: "none" },
        { ...wave, verdicts: { components: kind } },
      ]);
      expect(result).toMatchObject({ verdict: { commit: "wave", kind }, carried: null, need: "components" });
      expect(result?.why).toBeUndefined();
    }
  });

  it("keeps a failing verdict on the tip itself for the gate to blame", () => {
    const { result } = walk([{ sha: "tip", change: "none", verdicts: { components: "file" } }]);
    expect(result).toMatchObject({ verdict: { commit: "tip", kind: "file" } });
    expect(result?.why).toBeUndefined();
  });

  it("stops at a commit no carry crosses", () => {
    const { result } = walk([{ sha: "sync", change: "unit" }, { sha: "code", change: null }, wave]);
    expect(result).toMatchObject({ verdict: null, carried: null, need: "components" });
  });

  describe("a sync the trunk vouches for", () => {
    // A trunk sync (changeOf's { tier, sync: true }) and what vouches answers for each merge.
    const syncWalk = (
      /** @type {{ sha: string, change: string | null, sync?: boolean, verdicts?: Record<string, string> }[]} */ history,
      /** @type {Record<string, { tip: string, kind: string, ranTier: string } | null>} */ trunk,
    ) => {
      const vouchedAsked = /** @type {string[]} */ ([]);
      const result = walkVerdicts({
        commits: history.map((c) => c.sha),
        tier: "full",
        touched: [],
        verdictAt: (sha, t) => {
          const c = history.find((h) => h.sha === sha);
          const hit = Object.entries(c?.verdicts ?? {}).find(([ran]) => verdictMeets({ ranTier: ran }, t));
          if (!hit) return { verdict: null, run: null };
          const [ranTier, kind] = hit;
          return { verdict: { commit: sha, ranTier, kind, flaky: [] }, run: null };
        },
        changeOf: (sha) => {
          const c = history.find((h) => h.sha === sha);
          if (!c || c.change === null) return null;
          return c.sync ? { tier: c.change, sync: true } : c.change;
        },
        vouches: (sha) => {
          vouchedAsked.push(sha);
          return trunk[sha] ?? null;
        },
      });
      return { result, vouchedAsked };
    };
    const base = { sha: "wave", change: null, verdicts: { full: "green" } };
    const greenTip = { tip: "t1", kind: "green", ranTier: "full" };

    it("gives the base verdict with no recheck behind a vouched sync, and lists it", () => {
      const { result } = syncWalk([{ sha: "sync", change: "full", sync: true }, base], { sync: greenTip });
      expect(result).toMatchObject({ verdict: { commit: "wave" }, carried: null, need: "full" });
      expect(result?.vouched).toEqual([{ sync: "sync", tip: "t1", kind: "green", ranTier: "full" }]);
    });

    it("asks for a fresh run as today when vouches returns null", () => {
      const { result, vouchedAsked } = syncWalk([{ sha: "sync", change: "full", sync: true }, base], {});
      expect(result).toMatchObject({ verdict: null, carried: null, need: "full", vouched: [] });
      expect(vouchedAsked).toEqual(["sync"]);
    });

    it("rechecks only what an unvouched sync brought, listing the vouched one", () => {
      const { result } = syncWalk(
        [{ sha: "s2", change: "full", sync: true }, { sha: "s1", change: "integration", sync: true }, base],
        { s2: greenTip },
      );
      expect(result).toMatchObject({
        verdict: null,
        carried: { verdict: { commit: "wave" } },
        need: "integration",
      });
      expect(result?.vouched).toEqual([{ sync: "s2", tip: "t1", kind: "green", ranTier: "full" }]);
    });

    it("never carries a failing base verdict past a vouched sync", () => {
      const { result } = syncWalk(
        [
          { sha: "sync", change: "full", sync: true },
          { ...base, verdicts: { full: "file" } },
        ],
        { sync: greenTip },
      );
      expect(result).toMatchObject({ verdict: null, carried: null, need: "full", vouched: [] });
      expect(result?.why).toEqual(lineWith("file", "wave", "not carried"));
    });

    it("never asks vouches about a step that isn't a sync", () => {
      const { result, vouchedAsked } = syncWalk(
        [{ sha: "code", change: "integration" }, { sha: "docs", change: "none" }, base],
        { code: greenTip },
      );
      expect(vouchedAsked).toEqual([]);
      expect(result).toMatchObject({ verdict: null, need: "integration", vouched: [] });
    });
  });

  describe("a sync whose trunk tip is a landing merge (RISA-3320)", () => {
    // The hotfix's tip merges a trunk whose tip is a landing merge with no push run of
    // its own; its only verdict is the landed branch tip's, which holds the same tree.
    const hotfixGreen = {
      verdict: { commit: "hotfix", ranTier: "full", kind: "green", flaky: [] },
      run: null,
    };
    const landedGreen = {
      verdict: { commit: "landed", ranTier: "full", kind: "green", flaky: [] },
      run: null,
    };
    const gateWalk = (/** @type {string[]} */ brought) => {
      const vouchedAsked = /** @type {string[]} */ ([]);
      const result = walkVerdicts({
        commits: ["sync", "hotfix"],
        tier: "full",
        touched: ["risa.json", "package.json"],
        verdictAt: (sha) => (sha === "hotfix" ? hotfixGreen : { verdict: null, run: null }),
        changeOf: (sha) => (sha === "sync" ? { tier: "full", sync: true } : null),
        vouches: () =>
          trunkVouch({
            brought,
            touched: ["risa.json", "package.json"],
            commits: ["landing", "older"],
            verdictAt: () => ({ verdict: null, run: null }),
            landedAt: (sha) => {
              vouchedAsked.push(sha);
              return sha === "landing" ? landedGreen : { verdict: null, run: null };
            },
            keeps: () => false,
          }),
      });
      return { result, vouchedAsked };
    };

    it("carries the hotfix's verdict through the landed tip's, with no run", () => {
      const { result, vouchedAsked } = gateWalk(["web/documents.ts"]);
      expect(vouchedAsked).toEqual(["landing"]);
      expect(result).toMatchObject({ verdict: { commit: "hotfix" }, carried: null, need: "full" });
      expect(result?.vouched).toEqual([{ sync: "sync", tip: "landed", kind: "green", ranTier: "full" }]);
    });

    it("still asks the whole tier when the sync brought a file the branch touched", () => {
      const { result } = gateWalk(["web/documents.ts", "package.json"]);
      expect(result).toMatchObject({ verdict: null, carried: null, need: "full", vouched: [] });
    });
  });

  it("reads GitHub's silence as null", () => {
    const result = walkVerdicts({
      commits: ["tip"],
      tier: "unit",
      touched: [],
      verdictAt: () => null,
      changeOf: () => "none",
    });
    expect(result).toBeNull();
  });
});
