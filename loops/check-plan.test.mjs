// The check plan's engine on the sample project's rules (sample-project/tools/):
// the fixture project's rules for today's answers; a project's own rules are its data,
// tested beside it (scripts/project/) and by the project-data check.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CheckPlanRulesError,
  GUARD_TESTS,
  buildFiles,
  changedFiles,
  checkPlanFor,
  checkPlanRulesProblems,
  guardTests,
  hotTopics,
  parseArgs,
  planBudget,
  planRules,
  runsScript,
  scriptTests,
  sliceWaves,
  workFiles,
} from "./check-plan.mjs";
import { CONFIG_NAME, loadConfig } from "./config.mjs";
import { prdChange } from "./prd-commands.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { tempDir, removeTemp, runGroup, spawnGroup } from "./test-temp.mjs";

const HERE = import.meta.dirname;
const CLI = join(HERE, "check-plan.mjs");
const SAMPLE = loadConfig({ path: SAMPLE_CONFIG });
const RULES = JSON.parse(readFileSync(join(SAMPLE.root, SAMPLE.config.paths.checkPlanRules), "utf8"));
const plan = checkPlanFor(SAMPLE);
/** The fixture project's plan: today's names, its own rules. */
const fixture = checkPlanFor(loadConfig({ path: join(HERE, "fixture-project/risa.json") }));
const { planCheck, proposeTier, keepsVerdict, syncTier, declaredStatus, planToolingLint, riskyKind } = plan;

/** The sample with CI's two lists set, as a project with them has. */
const withLists = checkPlanFor({
  ...SAMPLE,
  config: {
    ...SAMPLE.config,
    paths: { ...SAMPLE.config.paths, brakeList: "ci/brakes.txt", quarantine: "ci/q.txt" },
  },
});

describe("the sample's rules", () => {
  it("load", () => {
    expect(checkPlanRulesProblems(RULES, ["lint", "test", "e2e"])).toEqual([]);
    expect(plan.PROPOSED_TIERS).toEqual(["none", "lint", "test", "e2e"]);
  });

  it("change the answers from the fixture project's", () => {
    // The same diffs, another project's rules: its tiers, its paths, its reasons.
    expect(proposeTier(["web/a.js"])).toEqual({ tier: "test", reason: "web code (web/a.js)" });
    expect(fixture.proposeTier(["web/a.js"]).reason).toBe("a file no rule covers (web/a.js)");
    expect(proposeTier(["lock.json"]).tier).toBe("e2e");
    expect(fixture.proposeTier(["lock.json"]).tier).toBe("full");
    expect(planCheck(["web/a.slow.test.js"], "slice").ownTests).toEqual(["web/a.slow.test.js"]);
    expect(fixture.planCheck(["web/a.slow.test.js"], "slice").ownTests).toEqual([]);
  });
});

describe("planCheck", () => {
  it.each(["db/migrations/1.sql", "lock.json", "package.json"])("a quick check on %s stays quick", (file) => {
    expect(planCheck(["web/a.js", file], "quick")).toMatchObject({ mode: "quick" });
    expect(planCheck(["web/a.js", file], "slice")).toMatchObject({ mode: "slice" });
  });

  it("keeps a plain diff quick, with no test files of its own", () => {
    expect(planCheck(["web/a.js", "docs/x.md"], "quick")).toEqual({
      mode: "quick",
      tooling: false,
      ownTests: [],
    });
  });

  it.each(["slice", "quick"])(
    "names the diff's own tests, once each, by the rules' pattern (%s)",
    (asked) => {
      const plan = planCheck(
        ["server/a.slow.test.js", "web/a.js", "web/a.test.js", "server/a.slow.test.js"],
        asked,
      );
      expect(plan).toEqual({ mode: asked, tooling: false, ownTests: ["server/a.slow.test.js"] });
    },
  );

  it("a full check names no test files", () => {
    expect(planCheck(["web/a.slow.test.js"], "full").ownTests).toEqual([]);
  });

  it.each([
    ["loops/prd.sh", "the core's own folder"],
    ["backlog/b.mjs", "the core's own folder"],
    ["tools/x.sh", "the config's paths.tooling"],
    ["Makefile", "the rules' tooling"],
  ])("joins the tooling tests for %s (%s)", (file) => {
    for (const asked of /** @type {const} */ (["slice", "quick", "full"]))
      expect(planCheck([file], asked).tooling).toBe(true);
  });

  it("leaves the tooling tests out of other diffs", () => {
    expect(planCheck(["web/a.js", "Makefile.local", "toolsx/a"], "quick").tooling).toBe(false);
  });

  it("handles an empty diff", () => {
    expect(planCheck([], "slice")).toEqual({ mode: "slice", tooling: false, ownTests: [] });
    expect(planCheck([], "full")).toEqual({ mode: "full", tooling: false, ownTests: [] });
  });
});

describe("proposeTier", () => {
  it.each([
    [["docs/a.md", "GUIDE.md"], "none", "docs and tooling only"],
    [["db/fixtures-notes.md"], "none", "docs and tooling only"],
    [["tools/x.sh", "Makefile", "loops/prd.sh"], "none", "docs and tooling only"],
    [["server/a.js"], "lint", "server code (server/a.js)"],
    [["web/a.js", "server/a.js"], "test", "web code (web/a.js)"],
    [["tools/harness/run.sh"], "test", "the browser harness (tools/harness/run.sh)"],
    [["e2e/a.spec.js"], "test", "the browser harness (e2e/a.spec.js)"],
    [["loops/lib.sh"], "test", "the browser harness (loops/lib.sh)"],
    [["db/migrations/1.sql"], "e2e", "a migration (db/migrations/1.sql)"],
    [["db/seed/FIXTURES.js"], "e2e", "the fixtures (db/seed/FIXTURES.js)"],
    [["web/package.json"], "e2e", "a package.json (web/package.json)"],
    [["web/a.js", "lock.json"], "e2e", "the lockfile (lock.json)"],
    [["other/a.js"], "e2e", "a file no rule covers (other/a.js)"],
    [[CONFIG_NAME], "none", "project config only"],
    [[CONFIG_NAME, "loops/lib.sh"], "test", "the browser harness (loops/lib.sh)"],
    [[], "none", "no changes"],
  ])("%j proposes %s: %s", (files, tier, reason) => {
    expect(proposeTier(files)).toEqual({ tier, reason });
  });

  it("checks the suite's rules before the tier by path", () => {
    expect(proposeTier(["web/package.json"]).tier).toBe("e2e");
  });

  // A changed file named as a tooling folder is a symlink or gitlink in its place:
  // not in the folder, so not tooling (the old patterns wanted the slash too).
  it.each(["loops", "backlog", "tools"])("a file at the folder path %s isn't tooling", (file) => {
    expect(proposeTier([file])).toEqual({ tier: "e2e", reason: `a file no rule covers (${file})` });
    expect(proposeTier([`${file}/x.sh`]).tier).not.toBe("e2e");
  });
});

describe("Risa's own rules", () => {
  // Risa's tooling is its product: its byPath names the core's folders, so code there
  // asks for the unit tier where another project's asks for none.
  const risa = checkPlanFor(loadConfig({ path: join(HERE, "..", CONFIG_NAME) }));

  it.each(["loops/fleet.mjs", "backlog/x.mjs", "bin/risa", "ci/gate.mjs", "release/ship.mjs"])(
    "a change to %s asks for unit",
    (file) => {
      expect(risa.proposeTier(["loops/docs/loop.md", file])).toEqual({
        tier: "unit",
        reason: `Risa's own code (${file})`,
      });
    },
  );

  it("Markdown under them still asks for none", () => {
    expect(risa.proposeTier(["loops/docs/loop.md", "loops/docs/planner.md"])).toEqual({
      tier: "none",
      reason: "docs and tooling only",
    });
  });

  it("the context map is docs: it asks for none and keeps a verdict (RISA-2444)", () => {
    expect(risa.proposeTier(["docs/context-map.json", "loops/docs/loop.md"])).toEqual({
      tier: "none",
      reason: "docs and tooling only",
    });
    expect(risa.keepsVerdict(["docs/context-map.json"])).toBe(true);
    expect(risa.proposeTier(["docs/other.json"]).tier).toBe("unit");
  });

  it("a project whose rules name no such path keeps none for a tooling-only diff", () => {
    expect(fixture.proposeTier(["loops/fleet.mjs", "backlog/x.mjs"])).toEqual({
      tier: "none",
      reason: "docs and tooling only",
    });
  });
});

describe("the tier data's toolingTier", () => {
  /** The fixture project's plan, its tier data with `extra` merged in, in a temp root. */
  const fixtureWith = (/** @type {object} */ extra) => {
    const from = join(HERE, "fixture-project");
    const project = loadConfig({ path: join(from, CONFIG_NAME) });
    const dir = tempDir("check-plan-tooling-");
    try {
      const { tierData, checkPlanRules } = project.config.paths;
      copyFileSync(join(from, checkPlanRules), join(dir, checkPlanRules));
      const tiers = JSON.parse(readFileSync(join(from, tierData), "utf8"));
      writeFileSync(join(dir, tierData), JSON.stringify({ ...tiers, ...extra }));
      return checkPlanFor({ ...project, root: dir });
    } finally {
      removeTemp(dir);
    }
  };

  it("set to unit, a tooling file proposes unit and keeps no verdict; docs still propose none", () => {
    const p = fixtureWith({ toolingTier: "unit" });
    expect(p.proposeTier(["loops/x.mjs"])).toEqual({ tier: "unit", reason: "tooling (loops/x.mjs)" });
    expect(p.proposeTier(["loops/docs/x.md"])).toEqual({ tier: "none", reason: "docs and tooling only" });
    expect(p.keepsVerdict(["loops/x.mjs"])).toBe(false);
    expect(p.keepsVerdict(["README.md"])).toBe(true);
  });

  it("absent, a tooling file proposes none and keeps a verdict, as before", () => {
    const p = fixtureWith({});
    expect(p.proposeTier(["loops/x.mjs"])).toEqual({ tier: "none", reason: "docs and tooling only" });
    expect(p.keepsVerdict(["loops/x.mjs"])).toBe(true);
  });

  it("this repo's own tier data asks for unit on a loops/ file", () => {
    const risa = loadConfig({ path: join(HERE, "..", CONFIG_NAME) });
    expect(JSON.parse(readFileSync(join(risa.root, risa.config.paths.tierData), "utf8")).toolingTier).toBe(
      "unit",
    );
    expect(checkPlanFor(risa).proposeTier(["loops/x.mjs"]).tier).toBe("unit");
  });
});

describe("reading the tier data", () => {
  it("waits until it is asked for: a broken tier file fails no import, and the CLI says so in one line", () => {
    const root = tempDir("check-plan-tiers-");
    try {
      const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      for (const rel of [config.paths.checkPlanRules, config.paths.tierData]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        copyFileSync(join(SAMPLE.root, rel), join(root, rel));
      }
      writeFileSync(join(root, config.paths.tierData), "not json");
      writeFileSync(join(root, CONFIG_NAME), JSON.stringify(config));
      const env = { ...process.env, RISA_CONFIG: join(root, CONFIG_NAME) };
      const load = spawnSync("node", ["--input-type=module", "-e", `await import(${JSON.stringify(CLI)})`], {
        encoding: "utf8",
        env,
      });
      expect(load.stderr).toBe("");
      expect(load.status).toBe(0);
      const r = spawnSync("node", [CLI, "--mode", "slice"], { input: "web/a.js\n", encoding: "utf8", env });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(/^check-plan: .*tiers\.json: can't read the tier data/);
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
    } finally {
      removeTemp(root);
    }
  });
});

describe("keepsVerdict and syncTier", () => {
  it.each([
    [["docs/a.md"], true],
    [["tools/x.sh", "work/plans/a.md"], true],
    [["tools/harness/run.sh"], false],
    [["web/a.js"], false],
  ])("keepsVerdict %j: %s", (files, kept) => {
    expect(keepsVerdict(files)).toBe(kept);
  });

  it("keeps a verdict over CI's two lists, when the config names them", () => {
    expect(withLists.keepsVerdict(["ci/q.txt", "ci/brakes.txt"])).toBe(true);
    expect(keepsVerdict(["ci/q.txt"])).toBe(false);
  });

  it.each([
    [["docs/a.md", "tools/x.sh"], [], "none"],
    [["tools/harness/run.sh", "work/backlog.md"], ["web/a.js"], "none"],
    [["tools/harness/run.sh"], ["tools/harness/run.sh"], "test"],
    [["server/a.js"], [], "lint"],
    [["lock.json"], [], "e2e"],
  ])("syncTier: brought %j, the branch touched %j: %s", (brought, touched, tier) => {
    expect(syncTier(brought, touched).tier).toBe(tier);
  });

  it("syncTier counts CI's two lists for nothing", () => {
    expect(withLists.syncTier(["ci/q.txt"], []).tier).toBe("none");
  });
});

describe("declaredStatus", () => {
  it.each([
    ["test", undefined, "ok"],
    ["test", "e2e", "ok"],
    ["test", "lint", "below"],
    ["test", "none", "refused"],
    ["none", "none", "ok"],
  ])("proposal %s, declared %s: %s", (proposed, declared, status) => {
    expect(declaredStatus(proposed, declared)).toBe(status);
  });
});

describe("riskyKind", () => {
  it.each([
    ["db/migrations/1.sql", "a migration"],
    ["web/package.json", "a package.json"],
    ["web/tsconfig.json", "a TypeScript config"],
    ["web/a.js", null],
    ["db/fixtures.md", null],
  ])("%s: %s", (file, kind) => {
    expect(riskyKind(file)).toBe(kind);
  });

  it("gives a rule's unsynced beside its kind", () => {
    expect(plan.riskyRule("db/migrations/1.sql")).toEqual({ kind: "a migration", unsynced: null });
    expect(plan.riskyRule("web/a.js")).toBeNull();
  });

  it("takes a risky rule's unsynced: lint", () => {
    const rules = structuredClone(RULES);
    rules.suite.rules[0].unsynced = "lint";
    rules.reachesCode[0].unsynced = "lint";
    expect(checkPlanRulesProblems(rules, ["lint", "test", "e2e"])).toEqual([]);
  });

  it("leaves CI's two lists off", () => {
    expect(withLists.riskyKind("ci/q.txt")).toBeNull();
    expect(withLists.isCiList("ci/brakes.txt")).toBe(true);
  });
});

describe("proposeTier on a package.json's contents", () => {
  const manifest = (fields) => `${JSON.stringify({ name: "a", version: "1.0.0", ...fields }, null, 2)}\n`;
  const propose = (file, base, head, others = []) =>
    proposeTier([...others, file], new Map([[file, { base, head }]]));

  it.each([
    ["added", manifest({}), manifest({ scripts: { dev: "vite" } })],
    ["edited", manifest({ scripts: { dev: "vite" } }), manifest({ scripts: { dev: "vite --host" } })],
    ["removed", manifest({ scripts: { dev: "vite" } }), manifest({})],
    ["a lifecycle hook", manifest({ scripts: {} }), manifest({ scripts: { postinstall: "node x.mjs" } })],
  ])("a scripts-only change asks for nothing: %s", (_, base, head) => {
    expect(propose("package.json", base, head).tier).toBe("none");
    expect(propose("web/package.json", base, head).tier).toBe("none");
  });

  it.each([
    ["a dependency", manifest({ dependencies: { a: "1.0.0" } }), manifest({ dependencies: { a: "1.0.1" } })],
    ["another field", manifest({ type: "module" }), manifest({ type: "commonjs" })],
    [
      "scripts and a field",
      manifest({ scripts: { a: "x" }, private: true }),
      manifest({ scripts: { a: "y" }, private: false }),
    ],
    [
      "the order of exports conditions",
      manifest({ exports: { import: "./a.mjs", default: "./a.cjs" } }),
      manifest({ exports: { default: "./a.cjs", import: "./a.mjs" } }),
    ],
    ["an added file", null, manifest({})],
    ["a deleted file", manifest({}), null],
    ["an unparseable base", "{ nope", manifest({})],
    ["an unparseable head", manifest({}), "{ nope"],
    ["a manifest that isn't an object", "[]", "[]"],
  ])("asks for the suite: %s", (_, base, head) => {
    expect(propose("web/package.json", base, head)).toEqual({
      tier: "e2e",
      reason: "a package.json (web/package.json)",
    });
  });

  it("asks for the suite for a package.json whose contents it wasn't given", () => {
    expect(proposeTier(["package.json"], new Map()).tier).toBe("e2e");
  });

  it("a scripts-only change beside a lockfile change still asks for the suite", () => {
    const forced = propose("package.json", manifest({}), manifest({ scripts: { a: "x" } }), ["lock.json"]);
    expect(forced).toEqual({ tier: "e2e", reason: "the lockfile (lock.json)" });
  });

  it("one scripts-only package.json doesn't excuse another that changed more", () => {
    const packages = new Map([
      ["package.json", { base: manifest({}), head: manifest({ scripts: { a: "x" } }) }],
      ["web/package.json", { base: manifest({}), head: manifest({ private: true }) }],
    ]);
    expect(proposeTier(["package.json", "web/package.json"], packages).reason).toContain("web/package.json");
  });

  describe("a Risa pin bump (RISA-1914)", () => {
    const pins = (risa, a = "1.0.0") => manifest({ devDependencies: { a, risa } });
    const lock = (risa, a = "1.0.0") =>
      [
        "lockfileVersion: '9.0'",
        "",
        "importers:",
        "",
        "  .:",
        "    devDependencies:",
        "      a:",
        `        specifier: ${a}`,
        `        version: ${a}`,
        "      risa:",
        `        specifier: github:fictional/risa#v${risa}`,
        `        version: git+https://codeload.github.com/fictional/risa/tar.gz/${risa}`,
        "",
        "packages:",
        "",
        `  a@${a}:`,
        `    resolution: {integrity: sha512-${a}}`,
        "",
        `  risa@git+https://codeload.github.com/fictional/risa/tar.gz/${risa}:`,
        `    resolution: {tarball: https://codeload.github.com/fictional/risa/tar.gz/${risa}}`,
        "    version: 0.0.0",
        "    hasBin: true",
        "",
        "snapshots:",
        "",
        `  a@${a}: {}`,
        "",
        `  risa@git+https://codeload.github.com/fictional/risa/tar.gz/${risa}: {}`,
        "",
      ].join("\n");
    const proposeBump = (packages) =>
      proposeTier(
        packages.map(([file]) => file),
        new Map(packages),
      );

    it("asks for nothing for risa's version and its lock entries", () => {
      const packages = [
        ["package.json", { base: pins("0.7.0"), head: pins("0.7.1") }],
        ["pnpm-lock.yaml", { base: lock("0.7.0"), head: lock("0.7.1") }],
      ];
      expect(proposeBump(packages).tier).toBe("none");
    });

    it("asks for the suite when another dependency moves beside it", () => {
      const packages = [
        ["package.json", { base: pins("0.7.0"), head: pins("0.7.1", "1.0.1") }],
        ["pnpm-lock.yaml", { base: lock("0.7.0"), head: lock("0.7.1", "1.0.1") }],
      ];
      expect(proposeBump(packages).tier).toBe("e2e");
    });

    it("asks for the suite for a lock change to another package alone", () => {
      const packages = [["pnpm-lock.yaml", { base: lock("0.7.0"), head: lock("0.7.0", "1.0.1") }]];
      expect(proposeBump(packages)).toEqual({
        tier: "e2e",
        reason: "a file no rule covers (pnpm-lock.yaml)",
      });
    });
  });
});

describe("planToolingLint", () => {
  it("lints and formats the changed tooling files", () => {
    expect(
      planToolingLint(["loops/prd.sh", "backlog/b.mjs", "tools/a.mjs", "Makefile", "tools/a.md"]),
    ).toEqual({
      eslint: ["backlog/b.mjs", "tools/a.mjs"],
      prettier: ["loops/prd.sh", "backlog/b.mjs", "tools/a.mjs", "Makefile"],
    });
  });

  it("puts no lint step on a Markdown-only diff, and leaves other files to the check", () => {
    expect(planToolingLint(["GUIDE.md", "loops/notes.md"])).toEqual({ eslint: [], prettier: [] });
    expect(planToolingLint(["web/a.js"]).prettier).toEqual([]);
  });
});

describe("the rules file", () => {
  it.each([
    [(r) => delete r.ownTests, "ownTests: missing"],
    [(r) => delete r.suite, "suite: missing"],
    [(r) => (r.nope = 1), "nope: unknown key"],
    [(r) => (r.ownTests = "("), "ownTests: not a regular expression"],
    [(r) => (r.suite.tier = "full"), "suite.tier: not a tier (lint, test, e2e)"],
    [(r) => (r.suite.rules[0].flags = "g"), "suite.rules.0.match: flags: must be some of i, m, s, u"],
    [(r) => (r.suite.rules[0].why = ""), "suite.rules.0.why: must be one line of text"],
    [(r) => (r.suite.rules[0].tier = "e2e"), "suite.rules.0.tier: unknown key"],
    [(r) => delete r.byPath[0].tier, "byPath.0.tier: not a tier"],
    [(r) => (r.browserHarness.paths = ["/abs"]), "browserHarness.paths.0: must be a path"],
    [(r) => (r.tooling = "Makefile"), "tooling: must be a list of paths"],
    [(r) => (r.reachesCode = {}), "reachesCode: must be a list of { match, why }"],
    [(r) => (r.suite.rules[0].unsynced = "skip"), 'suite.rules.0.unsynced: must be "lint"'],
    [(r) => (r.reachesCode[0].unsynced = true), 'reachesCode.0.unsynced: must be "lint"'],
    [(r) => (r.byPath[0].unsynced = "lint"), "byPath.0.unsynced: unknown key"],
  ])("names what is wrong: %s", (change, problem) => {
    const rules = structuredClone(RULES);
    change(rules);
    expect(checkPlanRulesProblems(rules, ["lint", "test", "e2e"]).join("\n")).toContain(problem);
  });

  it("refuses a config that names no rules file, or one that won't load", () => {
    const paths = SAMPLE.config.paths;
    const without = {
      ...SAMPLE,
      config: { ...SAMPLE.config, paths: { ...paths, checkPlanRules: undefined } },
    };
    expect(() => checkPlanFor(without)).toThrow(/sets no paths\.checkPlanRules/);
    const missing = {
      ...SAMPLE,
      config: { ...SAMPLE.config, paths: { ...paths, checkPlanRules: "nope.json" } },
    };
    expect(() => checkPlanFor(missing)).toThrow(CheckPlanRulesError);
  });

  it("a project with no browser harness never needs it", () => {
    const dir = tempDir("check-plan-rules-");
    try {
      const { browserHarness: _, ...rest } = RULES;
      writeFileSync(join(dir, "rules.json"), JSON.stringify(rest));
      copyFileSync(join(SAMPLE.root, SAMPLE.config.paths.tierData), join(dir, "tiers.json"));
      const bare = checkPlanFor({
        config: {
          ...SAMPLE.config,
          paths: { ...SAMPLE.config.paths, checkPlanRules: "rules.json", tierData: "tiers.json" },
        },
        root: dir,
      });
      expect(bare.needsBrowserHarness(["loops/browser.sh", "tools/harness/a"])).toBe(false);
      expect(bare.proposeTier(["loops/lib.sh"]).tier).toBe("none");
    } finally {
      removeTemp(dir);
    }
  });
});

describe("check-plan.mjs CLI, on the sample project", () => {
  const env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG };
  const cli = (mode, files) =>
    spawnSync("node", [CLI, "--mode", mode], { input: files.join("\n"), encoding: "utf8", env }).stdout.split(
      "\n",
    );

  it("a quick check asked on a migration diff stays quick", () => {
    expect(cli("quick", ["db/migrations/1.sql"]).slice(0, 3)).toEqual(["quick", "0", ""]);
  });

  it("a quick check on a tooling diff joins the tooling tests and lists the diff's own test files", () => {
    expect(cli("quick", ["tools/x.sh", "web/a.slow.test.js"]).slice(0, 3)).toEqual([
      "quick",
      "1",
      "web/a.slow.test.js",
    ]);
  });

  it("says 2 when the browser harness joins", () => {
    expect(cli("slice", ["tools/harness/run.sh"]).slice(0, 2)).toEqual(["slice", "2"]);
  });

  it("an unknown mode is a full check", () => {
    expect(cli("other", ["web/a.js"])[0]).toBe("full");
  });

  it("--propose reads --base and --head from git, and without them any package.json asks for the suite", () => {
    const repo = tempDir("check-plan-");
    const git = (...args) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    const commit = (file, text) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
      git("add", ".");
      git("commit", "-qm", "c");
      return git("rev-parse", "HEAD");
    };
    const withRefs = (base, head, file) =>
      spawnSync("node", [CLI, "--propose", "--repo", repo, "--base", base, "--head", head], {
        input: file,
        encoding: "utf8",
        env,
      }).stdout.split("\n")[0];
    try {
      git("init", "-q");
      const file = "web/package.json";
      const first = commit(file, '{"name":"a","scripts":{"x":"1"}}\n');
      const scripts = commit(file, '{"name":"a","scripts":{"x":"2"}}\n');
      const version = commit(file, '{"name":"a","version":"2.0.0","scripts":{"x":"2"}}\n');
      expect(withRefs(first, scripts, file)).toBe("none");
      expect(withRefs(scripts, version, file)).toBe("e2e");
      // With --base the diff is its own: what's piped in doesn't count.
      expect(withRefs(first, scripts, "")).toBe("none");
      expect(withRefs(first, first, file)).toBe("none");
      const bare = spawnSync("node", [CLI, "--propose"], { input: file, encoding: "utf8", env });
      expect(bare.stdout.split("\n")[0]).toBe("e2e");
    } finally {
      removeTemp(repo);
    }
  });

  /**
   * Runs the CLI with stdin left open (never written or closed), as a terminal's would be.
   * @param {string[]} args
   * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
   */
  const openStdin = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn("node", [CLI, ...args], { stdio: ["pipe", "pipe", "pipe"], env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`check-plan.mjs ${args.join(" ")} waited on stdin`));
      }, 10_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        child.stdin.destroy();
        resolve({ code, stdout, stderr });
      });
    });

  it("--base dev alone exits 2 at once with usage, stdin left open", async () => {
    const r = await openStdin(["--base", "dev"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("give --mode or --propose");
    expect(r.stderr).toContain("usage: check-plan.mjs");
    expect(r.stdout).toBe("");
  });

  it.each([[["--propose", "--nope"]], [["--mode", "quick", "--verbose"]], [["--propose", "--base"]]])(
    "%j exits 2 at once with stdin left open",
    async (args) => {
      const r = await openStdin(args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("usage: check-plan.mjs");
    },
  );

  it("--propose --base on a repo with changes computes the diff itself, stdin left open", async () => {
    const repo = tempDir("check-plan-");
    const git = (...args) =>
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    try {
      git("init", "-q", "-b", "trunk");
      writeFileSync(join(repo, "README.md"), "a\n");
      git("add", ".");
      git("commit", "-qm", "base");
      git("checkout", "-qb", "work");
      mkdirSync(join(repo, "web"), { recursive: true });
      writeFileSync(join(repo, "web/a.js"), "export {};\n");
      git("add", ".");
      git("commit", "-qm", "web");
      const r = await openStdin(["--propose", "--repo", repo, "--base", "trunk"]);
      expect(r.code).toBe(0);
      expect(r.stdout.split("\n").slice(0, 3)).toEqual(["test", "web code (web/a.js)", "ok"]);
      const declared = await openStdin([
        "--propose",
        "--repo",
        repo,
        "--base",
        "trunk",
        "--head",
        "work",
        "--declared",
        "lint",
      ]);
      expect(declared.stdout.split("\n")[2]).toBe("below");
    } finally {
      removeTemp(repo);
    }
  });

  it("--propose counts only the branch's own changes after a sync, the local trunk behind origin's (RISA-1615)", () => {
    const root = tempDir("check-plan-sync-");
    const run = (dir, ...args) =>
      execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      }).trim();
    const commit = (dir, file, text, msg = "c") => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
      run(dir, "add", ".");
      run(dir, "commit", "-qm", msg);
    };
    const origin = join(root, "origin.git");
    const repo = join(root, "main");
    const other = join(root, "other");
    const tier = (head) =>
      spawnSync("node", [CLI, "--propose", "--repo", repo, "--base", "main", "--head", head], {
        input: "",
        encoding: "utf8",
        env,
      }).stdout.split("\n")[0];
    try {
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
      execFileSync("git", ["clone", "-q", origin, repo]);
      commit(repo, "README.md", "a\n");
      commit(repo, "ci/quarantine.txt", "# none\n");
      run(repo, "push", "-q", "origin", "main");
      run(repo, "checkout", "-qb", "topic/x");
      commit(repo, "web/a.js", "export {};\n");
      // The trunk moves on origin: a CI list (a file whose own tier is the whole suite's).
      execFileSync("git", ["clone", "-q", origin, other]);
      commit(other, "ci/quarantine.txt", "# none\nweb/b.test.js\tflaky\tSAM-1\n");
      run(other, "push", "-q", "origin", "main");
      run(repo, "fetch", "-q", "origin");
      expect(tier("topic/x")).toBe("test");
      // Sync takes origin's list alone (a commit of its own), the local trunk still behind.
      run(repo, "checkout", "-q", "origin/main", "--", "ci/quarantine.txt");
      run(repo, "commit", "-qm", "take main's CI lists");
      expect(run(repo, "rev-list", "--count", "main..origin/main")).toBe("1");
      expect(tier("topic/x")).toBe("test");
      // The trunk moves its list again: the branch's older copy is still the trunk's.
      commit(other, "ci/quarantine.txt", "# none\n");
      run(other, "push", "-q", "origin", "main");
      run(repo, "fetch", "-q", "origin");
      expect(tier("topic/x")).toBe("test");
      // A merge of origin's trunk, taking its side of the list as sync does: the merged
      // commits aren't the branch's either.
      run(repo, "merge", "-q", "--no-ff", "--no-commit", "origin/main");
      run(repo, "checkout", "origin/main", "--", "ci/quarantine.txt");
      run(repo, "commit", "-qm", "merge");
      expect(tier("topic/x")).toBe("test");
      // A list the branch changed itself still counts.
      commit(repo, "ci/quarantine.txt", "# mine\n");
      expect(tier("topic/x")).toBe("e2e");
    } finally {
      removeTemp(root);
    }
  });

  it("refuses a declared tier the project doesn't have", () => {
    const r = spawnSync("node", [CLI, "--propose", "--declared", "full"], {
      input: "",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("unknown tier full (none, lint, test, e2e)");
  });

  it("--propose with a base git can't resolve exits 1", () => {
    const r = spawnSync("node", [CLI, "--propose", "--repo", HERE, "--base", "no-such-ref-x"], {
      input: "",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(1);
  });

  it("--propose without --base still reads the changed files from stdin (propose_tier's old way)", () => {
    const r = spawnSync("node", [CLI, "--propose"], {
      input: "server/a.js\ndocs/x.md\n",
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n").slice(0, 3)).toEqual(["lint", "server code (server/a.js)", "ok"]);
  });
});

describe("waveProposal", () => {
  const full = { tier: "full", reason: "a file no rule covers (lib/a.mjs)" };
  const unit = { tier: "unit", reason: "unit code (lib/u.mjs)" };
  const { waveProposal } = fixture;

  it("with no waveTier gives the wave's own, last or not", () => {
    expect(waveProposal({ wave: full, whole: full, last: false })).toEqual(full);
    expect(waveProposal({ wave: unit, whole: full, last: true, waveTier: null })).toEqual(unit);
  });

  it("caps a wave before the last at waveTier, naming what the last runs", () => {
    expect(waveProposal({ wave: full, whole: full, last: false, waveTier: "components" })).toEqual({
      tier: "components",
      reason: "capped at components: not the last wave; the last runs full",
    });
  });

  it("leaves a wave already below the cap as it is", () => {
    expect(waveProposal({ wave: unit, whole: full, last: false, waveTier: "components" })).toEqual(unit);
  });

  it("runs the last wave at the whole PRD's highest", () => {
    expect(waveProposal({ wave: unit, whole: full, last: true, waveTier: "components" })).toEqual({
      tier: "full",
      reason: "the PRD's last wave: a file no rule covers (lib/a.mjs)",
    });
    expect(waveProposal({ wave: full, whole: unit, last: true, waveTier: "components" })).toEqual(full);
  });

  it("gives a standing topic's wave its own, whatever the whole is", () => {
    for (const last of [true, false])
      expect(waveProposal({ wave: unit, whole: full, last, standing: true, waveTier: "components" })).toEqual(
        unit,
      );
  });
});

describe("check-plan.mjs --propose --branch, the wave cap's gather", () => {
  it("caps a prd/ branch's wave before its last, and runs the last at the whole PRD's tier", () => {
    const root = tempDir("check-plan-wave-");
    const repo = join(root, "repo");
    const conf = join(root, "conf");
    try {
      const fixtureRoot = join(HERE, "fixture-project");
      const config = JSON.parse(readFileSync(join(fixtureRoot, "risa.json"), "utf8"));
      config.branches = { ...config.branches, trunk: "main", protected: ["staging"] };
      mkdirSync(conf, { recursive: true });
      copyFileSync(join(fixtureRoot, config.paths.checkPlanRules), join(conf, config.paths.checkPlanRules));
      const tiers = JSON.parse(readFileSync(join(fixtureRoot, config.paths.tierData), "utf8"));
      writeFileSync(join(conf, config.paths.tierData), JSON.stringify({ ...tiers, waveTier: "components" }));
      writeFileSync(join(conf, CONFIG_NAME), JSON.stringify(config));
      const bare = join(root, "bare");
      mkdirSync(bare, { recursive: true });
      writeFileSync(join(bare, config.paths.tierData), JSON.stringify(tiers));
      copyFileSync(join(fixtureRoot, config.paths.checkPlanRules), join(bare, config.paths.checkPlanRules));
      writeFileSync(join(bare, CONFIG_NAME), JSON.stringify(config));

      mkdirSync(repo);
      const git = (...args) =>
        execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          encoding: "utf8",
        }).trim();
      const commit = (files) => {
        for (const [file, text] of Object.entries(files)) {
          if (text === null) rmSync(join(repo, file));
          else {
            mkdirSync(dirname(join(repo, file)), { recursive: true });
            writeFileSync(join(repo, file), text);
          }
        }
        git("add", "-A");
        git("commit", "-qm", "c");
        return git("rev-parse", "HEAD");
      };
      const land = () => {
        git("checkout", "-q", "main");
        git("merge", "-q", "--no-ff", "-m", "land", "prd/wave");
        git("checkout", "-q", "prd/wave");
      };
      const planWith = (state) =>
        `# Plan\n\n## Status\n\n| Slice | State |\n| --- | --- |\n| 1 | merged |\n| 2 | ${state} |\n`;
      const PLAN = "plans/wave-plan.md";
      const propose = (head, branch, { more = [], dir = conf } = {}) => {
        const r = spawnSync(
          "node",
          [CLI, "--propose", "--repo", repo, "--base", "main", "--head", head, "--branch", branch, ...more],
          { encoding: "utf8", env: { ...process.env, RISA_CONFIG: join(dir, CONFIG_NAME) } },
        );
        expect(r.stderr).toBe("");
        return r.stdout.split("\n").slice(0, 2);
      };

      git("init", "-q", "-b", "main");
      commit({ "README.md": "a\n" });
      git("checkout", "-qb", "prd/wave");
      commit({ [PLAN]: planWith("planned"), "lib/a.mjs": "export {};\n" });
      land();
      commit({ "api/b.ts": "export {};\n" });
      land();

      // A wave below the cap stays its own; the last of that diff runs the earlier full landing's tier.
      const below = commit({ "api/d.ts": "export {};\n" });
      expect(propose(below, "prd/wave")).toEqual(["integration", "server code (api/d.ts)"]);
      const last = commit({ [PLAN]: planWith("merged") });
      expect(propose(last, "prd/wave")).toEqual([
        "full",
        "the PRD's last wave: a file no rule covers (lib/a.mjs)",
      ]);
      // A standing topic with no slice left proposes its own wave's diff.
      expect(propose(last, "prd/wave", { more: ["--standing"] })).toEqual([
        "integration",
        "server code (api/d.ts)",
      ]);

      // A full wave with a slice left is capped.
      const over = commit({ [PLAN]: planWith("planned"), "lib/c.mjs": "export {};\n" });
      expect(propose(over, "prd/wave")).toEqual([
        "components",
        "capped at components: not the last wave; the last runs full",
      ]);
      const own = ["full", "a file no rule covers (lib/c.mjs)"];
      // As today: a hotfix/ branch, data without waveTier.
      expect(propose(over, "hotfix/wave")).toEqual(own);
      expect(propose(over, "prd/wave", { dir: bare })).toEqual(own);
      // No plan to read counts as the last.
      const noPlan = commit({ [PLAN]: null });
      expect(propose(noPlan, "prd/wave")).toEqual(own);
    } finally {
      removeTemp(root);
    }
  });
});

describe("parseArgs", () => {
  it("takes --mode with prd check's refs", () => {
    expect(parseArgs(["--mode", "slice", "--repo", "d", "--base", "b", "--head", "HEAD"])).toEqual({
      ok: true,
      propose: false,
      opts: { mode: "slice", repo: "d", base: "b", head: "HEAD" },
    });
  });

  it("takes --script-tests with --repo and --base alone", () => {
    expect(parseArgs(["--script-tests", "--repo", "d"])).toEqual({
      ok: true,
      propose: false,
      opts: { scriptTests: "1", repo: "d" },
    });
    expect(parseArgs(["--script-tests", "--repo", "d", "--base", "b"])).toEqual({
      ok: true,
      propose: false,
      opts: { scriptTests: "1", repo: "d", base: "b" },
    });
  });

  it.each([
    [[], "give --mode or --propose"],
    [["--base", "dev"], "give --mode or --propose"],
    [["--propose", "--mode", "quick"], "don't go together"],
    [["--propose", "--frobnicate"], "unknown argument --frobnicate"],
    [["--propose", "dev"], "unknown argument dev"],
    [["--mode"], "--mode needs a value"],
    [["--propose", "--base", "--head", "x"], "--base needs a value"],
    [["--propose", "--head", "x"], "--head needs --base"],
    [["--propose", "--branch", "prd/x"], "--branch needs --propose and --base"],
    [["--propose", "--base", "b", "--standing"], "--standing needs --branch"],
    [["--script-tests", "--mode", "slice"], "--script-tests takes only --repo"],
    [["--script-tests", "--propose"], "--script-tests takes only --repo"],
  ])("%j is refused: %s", (argv, error) => {
    const r = parseArgs(argv);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toContain(error);
  });
});

describe("scriptTests: the tests of a changed file no import reaches (RISA-1284)", () => {
  const TESTS = [
    { file: "loops/land.test.mjs", text: "// land.sh's PR path\n" },
    { file: "loops/ready.test.mjs", text: 'spawnSync("bash", [join(HERE, "land.sh"), "ready"]);\n' },
    { file: "loops/island.test.mjs", text: "// island.sh and pre-land.sh, not the landing\n" },
    { file: "loops/risa.test.mjs", text: 'run(join(ROOT, "bin/risa"), ["status"]);\n' },
    {
      file: "loops/notes.test.mjs",
      text: 'it("names land.sh in its title", () => run("bash loops/land.sh x"));\n',
    },
  ];

  it("a change to a script selects the test named for it and the one spawning it, not one only mentioning it (RISA-1440)", () => {
    expect(scriptTests(["loops/land.sh"], TESTS)).toEqual({
      mode: "narrow",
      tests: ["loops/land.test.mjs", "loops/ready.test.mjs"],
      unnamed: [],
      mentioned: [{ script: "loops/land.sh", count: 1 }],
    });
  });

  it("a changed script no test runs gives the full tooling run, however many mention it", () => {
    const tests = [...TESTS, { file: "loops/other.test.mjs", text: "// lease.sh, by name only\n" }];
    expect(scriptTests(["loops/land.sh", "loops/lease.sh"], tests)).toEqual({
      mode: "full",
      tests: ["loops/land.test.mjs", "loops/ready.test.mjs"],
      unnamed: ["loops/lease.sh"],
      mentioned: [
        { script: "loops/land.sh", count: 1 },
        { script: "loops/lease.sh", count: 1 },
      ],
    });
  });

  it("names a file with no extension by its path", () => {
    expect(scriptTests(["bin/risa"], TESTS).tests).toEqual(["loops/risa.test.mjs"]);
  });

  it("leaves modules, Markdown, test files and files outside loops/, ci/ and bin/ to imports", () => {
    const changed = ["loops/land.mjs", "loops/docs/loop.md", "loops/land.test.mjs", "web/run.sh", "README"];
    expect(scriptTests(changed, TESTS)).toEqual({ mode: "narrow", tests: [], unnamed: [], mentioned: [] });
  });

  it("doesn't add a changed test file again", () => {
    expect(scriptTests(["loops/land.sh", "loops/land.test.mjs"], TESTS).tests).toEqual([
      "loops/ready.test.mjs",
    ]);
  });

  it.each([
    ["named for it", "loops/lib.test.mjs", "// nothing"],
    ["named for it, with more after", "loops/lib-start.test.mjs", ""],
    [
      "a source in a shell line",
      "loops/a.test.mjs",
      'spawnSync("bash", ["-c", `source "${main}/loops/lib.sh" && f`]);',
    ],
    ["a bare source", "loops/a.test.mjs", 'execFileSync("bash", ["-c", "source loops/lib.sh && f"]);'],
    ["a URL", "loops/a.test.mjs", 'const LIB = new URL("./lib.sh", import.meta.url).pathname;'],
    ["a run helper's argument", "loops/a.test.mjs", 'const r = run("lib.sh", ["x"]);'],
    [
      "a fixture's file list",
      "loops/a.test.mjs",
      'for (const f of [\n  "lib.sh",\n  "config.mjs",\n])\n  copyFileSync(f, d);',
    ],
    ["a copy's argument list", "loops/a.test.mjs", 'for (const f of ["lib.sh", "config.mjs"]) cp(f);'],
  ])("runsScript: %s runs it", (_, file, text) => {
    expect(runsScript({ file, text }, "loops/lib.sh")).toBe(true);
  });

  it.each([
    ["a comment", "// lib.sh's run_log"],
    ["a test title", 'describe("run_log in lib.sh", () => {});'],
    ["a command line held as text", 'expect(isLanding("bash /r/loops/lib.sh land")).toBe(true);'],
    ["a matcher's string", 'expect(r.stderr).toContain("lib.sh");'],
    ["a list of one file", 'const cases = [["loops/lib.sh"], "test"];'],
    ["an it.each's data", 'it.each([["loops/lib.sh", "loops/pr.sh"]])("x", () => {});'],
    ["a longer name", 'spawnSync("bash", [join(HERE, "stack-lib.sh")]);'],
    ["a sourced longer name", 'spawnSync("bash", ["-c", "source loops/stack-lib.sh"]);'],
  ])("runsScript: %s only mentions it", (_, text) => {
    expect(runsScript({ file: "loops/a.test.mjs", text }, "loops/lib.sh")).toBe(false);
  });

  it("a .sh change still selects the mktemp guard, whether or not it names the script", () => {
    const tests = [...TESTS, { file: "loops/mktemp-template.test.mjs", text: "// readdirSync(loops)\n" }];
    expect(scriptTests(["loops/land.sh"], tests).tests).toEqual([
      "loops/land.test.mjs",
      "loops/mktemp-template.test.mjs",
      "loops/ready.test.mjs",
    ]);
  });

  it("a change to loops/pr.sh selects the guard that globs loops/*.sh (RISA-1439)", () => {
    const tests = [...TESTS, { file: "loops/mktemp-template.test.mjs", text: "// readdirSync(loops)\n" }];
    expect(scriptTests(["loops/pr.sh"], tests).tests).toEqual(["loops/mktemp-template.test.mjs"]);
    expect(guardTests(["loops/pr.sh"], ["loops/mktemp-template.test.mjs"])).toEqual([
      "loops/mktemp-template.test.mjs",
    ]);
  });

  it("a change to a file no guard reads selects no guard", () => {
    const tracked = GUARD_TESTS.map((g) => g.test);
    expect(guardTests(["web/run.sh", "README.md", "loops/sub/x.sh", "plans/x-plan.md"], tracked)).toEqual([]);
  });

  it("selects a guard only when the repo has it, and not a changed guard again", () => {
    expect(guardTests(["loops/pr.sh"], ["loops/land.test.mjs"])).toEqual([]);
    expect(
      guardTests(["loops/pr.sh", "loops/mktemp-template.test.mjs"], ["loops/mktemp-template.test.mjs"]),
    ).toEqual([]);
  });

  it("the by-name guards read a .ts file and a file one folder down (slice 1)", () => {
    const isMain = "loops/is-main-guards.test.mjs";
    const fixtures = "loops/test-backlog-files.test.mjs";
    const tracked = [isMain, fixtures];
    expect(guardTests(["loops/dispatch/tick.ts"], tracked)).toEqual([isMain, fixtures].sort());
    expect(guardTests(["loops/cli.ts"], tracked)).toEqual([isMain, fixtures].sort());
    expect(guardTests(["loops/x.mjs"], tracked)).toEqual([isMain, fixtures].sort());
    expect(guardTests(["loops/dispatch/x.test.mjs"], tracked)).not.toContain(isMain);
    expect(guardTests(["loops/a/b/c.ts"], tracked)).not.toContain(isMain);
    expect(guardTests(["loops/x.d.ts"], tracked)).not.toContain(isMain);
  });

  it("a change to a sourced prompt script selects the prompt tests, once (RISA-1404)", () => {
    const tracked = ["loops/prompt.test.mjs", "loops/prompt-golden.test.mjs", "loops/job.test.mjs"];
    const prompts = ["loops/prompt-golden.test.mjs", "loops/prompt.test.mjs"];
    expect(guardTests(["loops/prompts/inbox.sh"], tracked).filter((t) => prompts.includes(t))).toEqual(
      prompts,
    );
    expect(guardTests(["loops/prompt.sh"], tracked).filter((t) => prompts.includes(t))).toEqual(prompts);
    expect(guardTests(["loops/prompts/inbox.sh", "loops/prompt.test.mjs"], tracked)).not.toContain(
      "loops/prompt.test.mjs",
    );
    expect(guardTests(["loops/prompts/inbox.sh", "loops/prompt.test.mjs"], tracked)).toContain(
      "loops/prompt-golden.test.mjs",
    );
    expect(guardTests(["loops/docs/planner.md"], tracked)).toEqual(["loops/prompt.test.mjs"]);
    expect(guardTests(["loops/job.mjs"], tracked)).toEqual([]);
  });

  it("the CLI reads the repo's tracked test files", () => {
    const repo = tempDir("check-plan-scripts-");
    try {
      mkdirSync(join(repo, "loops"));
      writeFileSync(join(repo, "loops/land.sh"), "echo land\n");
      writeFileSync(join(repo, "loops/land.test.mjs"), "// drives land.sh\n");
      writeFileSync(join(repo, "loops/other.test.mjs"), "// land.sh, by name only\n");
      execFileSync("git", ["-C", repo, "init", "-q"]);
      execFileSync("git", ["-C", repo, "add", "."]);
      const run = (input) =>
        spawnSync("node", [CLI, "--script-tests", "--repo", repo], { input, encoding: "utf8" });
      const land = run("loops/land.sh\n");
      expect(land.stdout).toBe("narrow\nloops/land.test.mjs\n\n");
      expect(land.stderr).toBe("1 test only mentions loops/land.sh: left to CI\n");
      expect(run("loops/gone.sh\nsrc/a.mjs\n").stdout).toBe("full\n\nloops/gone.sh\n");
      expect(run("src/a.mjs\n").stdout).toBe("narrow\n\n\n");
    } finally {
      removeTemp(repo);
    }
  });

  it("--script-tests with stdin an open pipe that never writes exits 2 with usage; one closed at once reads as empty (RISA-2155)", async () => {
    const repo = tempDir("check-plan-stdin-");
    try {
      execFileSync("git", ["-C", repo, "init", "-q"]);
      const env = { ...process.env, RISA_STDIN_WAIT_MS: "200" };
      const child = spawnGroup("node", [CLI, "--script-tests", "--repo", repo], {
        stdio: ["pipe", "pipe", "pipe"],
        env,
        limit: 20,
      });
      let stderr = "";
      child.stderr?.on("data", (d) => (stderr += d));
      const code = await new Promise((resolve) => child.on("close", resolve));
      child.stdin?.destroy();
      expect(code).toBe(2);
      expect(stderr).toContain("pipe the changed files in");
      expect(stderr).toContain("usage: check-plan.mjs");
      const closed = runGroup("node", [CLI, "--script-tests", "--repo", repo], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        env,
        limit: 20,
      });
      expect(closed.status).toBe(0);
      expect(closed.stdout).toBe("narrow\n\n\n");
    } finally {
      removeTemp(repo);
    }
  });
});

describe("scriptTests: the tests reaching a script through prd.sh's shared code, bin/risa or a fixture (RISA-1404)", () => {
  const PRD = [
    "#!/usr/bin/env bash",
    "shared() { echo shared; }",
    "case ${1:-} in",
    "  serve) shared ;;",
    "  stack) shared ;;",
    "esac",
    "",
  ].join("\n");
  /** prd.sh with line AT (1-based) replaced, and the prdChange the hook reads for it. */
  const edit = (/** @type {number} */ at) => {
    const lines = PRD.split("\n");
    lines[at - 1] += " # changed";
    return prdChange(PRD, lines.join("\n"), [{ oldStart: at, oldCount: 1, newStart: at, newCount: 1 }]);
  };
  const RUNS = [
    { file: "loops/serve-run.test.mjs", text: 'spawnSync("bash", [join(main, "loops/prd.sh"), "serve"]);\n' },
    { file: "loops/stack-run.test.mjs", text: 'spawnSync("bash", [join(main, "loops/prd.sh"), "stack"]);\n' },
    { file: "loops/recover-down.test.mjs", text: 'import { recover } from "./recover-fixture.mjs";\n' },
  ];
  const HELPERS = [
    {
      file: "loops/recover-fixture.mjs",
      text:
        "// The permission mode session.sh gives claude.\n" +
        'for (const f of readdirSync(HERE).filter(loopsCopyFilter)) copyFileSync(join(HERE, f), join(main, "loops", f));\n' +
        'copyLoopsFolders(join(main, "loops"));\n' +
        'spawnSync("bash", [join(main, "loops/prd.sh"), "recover"]);\n',
    },
  ];

  it("a prd.sh change outside its arms lists every test running it, a fixture's too; an arm's alone keeps the narrowed list", () => {
    const outside = edit(2);
    expect(outside).toBeNull();
    expect(scriptTests(["loops/prd.sh"], RUNS, [], outside, HELPERS).tests).toEqual([
      "loops/recover-down.test.mjs",
      "loops/serve-run.test.mjs",
      "loops/stack-run.test.mjs",
    ]);
    const arm = edit(4);
    expect(arm).toEqual({ help: null, cases: ["serve"] });
    expect(scriptTests(["loops/prd.sh"], RUNS, [], arm, HELPERS).tests).toEqual(["loops/serve-run.test.mjs"]);
  });

  it("a test reading a changed script's source through a path constant runs it, an arm's change too; a string naming it stays left to CI (RISA-2486)", () => {
    const reads = {
      file: "loops/lease.test.mjs",
      text: 'const PRD_SH = ROOT + "/loops/prd.sh";\nexpect(readFileSync(PRD_SH, "utf8")).toMatch(/lease\\)/);\n',
    };
    const names = {
      file: "loops/lease-note.test.mjs",
      text: 'expect(r.stderr).toContain("loops/prd.sh");\n',
    };
    const tests = [...RUNS, reads, names];
    expect(scriptTests(["loops/prd.sh"], tests, [], edit(4), HELPERS)).toEqual({
      mode: "narrow",
      tests: ["loops/lease.test.mjs", "loops/serve-run.test.mjs"],
      unnamed: [],
      mentioned: [{ script: "loops/prd.sh", count: 1 }],
    });
  });

  it("a bin/risa change lists the tests copying it by its parts or faking a risa that calls prd.sh", () => {
    const tests = [
      {
        file: "loops/types-link.test.mjs",
        text: 'copyFileSync(join(ROOT, "bin", "risa"), join(release, "bin", "risa"));\n',
      },
      {
        file: "loops/serve-cwd.test.mjs",
        text:
          'writeFileSync(join(bin, "risa"), `exec bash ${join(main, "loops/prd.sh")} "$@"`);\n' +
          'spawnSync("bash", [join(main, "loops/prd.sh"), "serve"]);\n',
      },
      { file: "loops/pin.test.mjs", text: 'writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\\n");\n' },
      { file: "loops/home.test.mjs", text: 'mkdirSync(join(home, "risa"));\n' },
    ];
    expect(scriptTests(["bin/risa"], tests, []).tests).toEqual([
      "loops/serve-cwd.test.mjs",
      "loops/types-link.test.mjs",
    ]);
  });

  it("a change to a script a fixture module runs lists the tests importing that fixture", () => {
    const tests = [
      ...RUNS,
      {
        file: "loops/recover-unattended.test.mjs",
        text: 'import { recover, PRD } from "./recover-fixture.mjs";\n',
      },
      { file: "loops/other.test.mjs", text: 'import { x } from "./other-fixture.mjs";\n' },
    ];
    const helpers = [
      ...HELPERS,
      // A stub written over a script isn't the script run.
      { file: "loops/other-fixture.mjs", text: 'writeFileSync(scripts("session.sh"), STUB);\n' },
    ];
    expect(scriptTests(["loops/session.sh"], tests, [], null, helpers)).toEqual({
      mode: "narrow",
      tests: ["loops/recover-down.test.mjs", "loops/recover-unattended.test.mjs"],
      unnamed: [],
      mentioned: [],
    });
    // A fixture that copies its folder whole but never names the script doesn't run it.
    expect(scriptTests(["loops/lease.sh"], tests, [], null, helpers).tests).toEqual([]);
  });
});

describe("proposedTiers and tierRank", () => {
  it("read the config and tier data once, however often they are asked", () => {
    const dir = tempDir("check-plan-tiers-");
    try {
      const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      const config = join(dir, CONFIG_NAME);
      writeFileSync(config, JSON.stringify(raw));
      mkdirSync(dirname(join(dir, raw.paths.tierData)), { recursive: true });
      copyFileSync(join(SAMPLE.root, raw.paths.tierData), join(dir, raw.paths.tierData));
      // The second ask comes after both files are gone: only a kept answer gives it.
      const code = `const m = await import(${JSON.stringify(CLI)});
        const first = [m.proposedTiers(), m.tierRank(m.proposedTiers().at(-1))];
        const fs = await import("node:fs");
        fs.rmSync(${JSON.stringify(dir)}, { recursive: true, force: true });
        console.log(JSON.stringify([first, [m.proposedTiers(), m.tierRank(m.proposedTiers().at(-1))]]));`;
      const r = spawnSync("node", ["--input-type=module", "-e", code], {
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: config },
      });
      expect(r.stderr).toBe("");
      const [first, second] = JSON.parse(r.stdout);
      expect(first[0][0]).toBe("none");
      expect(first[1]).toBeGreaterThan(0);
      expect(second).toEqual(first);
    } finally {
      removeTemp(dir);
    }
  });
});

describe("checkPlanFor's repo", () => {
  it("tells a tooling folder from a file in the repo it is given, not the config's root", () => {
    const dir = tempDir("check-plan-repo-");
    try {
      mkdirSync(join(dir, "extra-tools"));
      const project = {
        config: { ...SAMPLE.config, paths: { ...SAMPLE.config.paths, tooling: ["extra-tools"] } },
        root: SAMPLE.root,
      };
      // A change named as the folder itself (a gitlink) is tooling only when the path isn't a folder there.
      const file = "extra-tools";
      expect(checkPlanFor(project, { repo: dir }).planCheck([file], "full").tooling).toBe(false);
      expect(checkPlanFor(project).planCheck([file], "full").tooling).toBe(true);
    } finally {
      removeTemp(dir);
    }
  });
});

/** A fictional plan: `slices` are the slice sections, `status` its Status table's rows. */
const budgetPlan = (/** @type {string} */ slices, status = "") =>
  `# Plan: sample\n\n## Status\n\n${status ? `| Slice | Wave | State | Merge |\n| --- | --- | --- | --- |\n${status}\n` : ""}\n${slices}`;
const slice = (/** @type {number} */ n, /** @type {string} */ fields, files = ["`web/a.js`"]) =>
  `## Slice ${n}: sample\n\nStack: no · Reads: none · Tests: unit${fields}\n\n**Build:** change ${files.join(", ")}.\n\n**Acceptance criteria:**\n\n- Unit test (\`web/z.test.js\`, \`web/y.js\`).\n`;

describe("planBudget", () => {
  const over = slice(
    1,
    " · Blocked by: none · Check: web/a.test.js",
    [1, 2, 3, 4, 5, 6].map((i) => `\`web/f${i}.js\``),
  );
  const noCheck = slice(2, " · Blocked by: none");
  const shareA = slice(3, " · Blocked by: none · Check: web/shared.test.js");
  const shareB = slice(4, " · Blocked by: none · Check: web/shared.test.js");
  const overPlan = budgetPlan([over, noCheck, shareA, shareB].join("\n"));

  it("warns once each on a 6-file slice, a slice with no Check, and a Check file shared in a wave", () => {
    const { warnings, wavesFrom } = planBudget(overPlan);
    expect(warnings).toEqual([
      { slice: 1, text: "Build changes 6 files (budget: about 4): split it" },
      { slice: 2, text: "no Check field (its one test file)" },
      { slice: 4, text: "shares its Check file web/shared.test.js with slice 3 in one wave" },
    ]);
    expect(wavesFrom).toContain("Blocked by");
  });

  it("gives a plan within budget no warning", () => {
    const ok = budgetPlan(
      [1, 2].map((n) => slice(n, ` · Blocked by: none · Check: web/${n}.test.js`)).join("\n"),
    );
    expect(planBudget(ok).warnings).toEqual([]);
  });

  it("warns on a Check naming two test files", () => {
    const two = budgetPlan(slice(1, " · Blocked by: none · Check: web/a.test.js, web/b.test.js"));
    expect(planBudget(two).warnings).toEqual([{ slice: 1, text: "Check names 2 test files, not one" }]);
  });

  it("takes Check: none with Tests: none as no test file on purpose, and warns when Tests names a tier", () => {
    const docs = budgetPlan(
      slice(
        1,
        " · Blocked by: none · Check: none (docs: pnpm format:check, pnpm docs:budget, pnpm docs:headings)",
      ).replace("Tests: unit", "Tests: none"),
    );
    expect(planBudget(docs).warnings).toEqual([]);
    const bare = budgetPlan(
      slice(1, " · Blocked by: none · Check: none").replace("Tests: unit", "Tests: none"),
    );
    expect(planBudget(bare).warnings).toEqual([]);
    const tested = budgetPlan(slice(1, " · Blocked by: none · Check: none (docs only)"));
    expect(planBudget(tested).warnings).toEqual([{ slice: 1, text: "Check names 0 test files, not one" }]);
  });

  it("reads waves from Blocked by, then the Status table, then the slices after the last merged one", () => {
    // Blocked by: slice 4 waits for 3, so they never run at once.
    const chained = budgetPlan([shareA, shareB.replace("Blocked by: none", "Blocked by: 3")].join("\n"));
    expect(planBudget(chained).warnings).toEqual([]);
    // No Blocked by: the Status table's Wave column.
    const [a, b] = [shareA, shareB].map((s) => s.replace(" · Blocked by: none", ""));
    const apart = budgetPlan([a, b].join("\n"), "| 3 | 1 | | |\n| 4 | 2 | | |");
    expect(planBudget(apart)).toEqual({
      warnings: [],
      errors: [],
      wavesFrom: "waves from the Status table's Wave column",
    });
    const together = budgetPlan([a, b].join("\n"), "| 3 | 2 | | |\n| 4 | 2 | | |");
    expect(planBudget(together).warnings).toHaveLength(1);
    // Neither: the slices after the last merged one (slice 2, by its SHA) are one wave.
    const unread = budgetPlan(
      [noCheck, a, b].join("\n"),
      "| 2 | | landed | abc1234 |\n| 3 | | | |\n| 4 | | | |",
    );
    const r = planBudget(unread);
    expect(r.wavesFrom).toBe("one wave: the slices after the last merged one (2)");
    expect(r.warnings.map((w) => w.slice)).toEqual([4]);
  });

  it("skips merged slices, and those a Status table no longer lists (trimmed: landed)", () => {
    const plan = budgetPlan(
      [noCheck, slice(5, " · Blocked by: none · Check: web/5.test.js")].join("\n"),
      "| 5 | 1 | | |",
    );
    expect(planBudget(plan).warnings).toEqual([]);
    expect(planBudget(budgetPlan(noCheck), { merged: new Set([2]) }).warnings).toEqual([]);
  });

  it("reports an unknown Model as an error naming the slice and the allowed models", () => {
    const fields = (/** @type {string} */ model) =>
      budgetPlan(
        [
          slice(1, ` · Blocked by: none · Check: web/1.test.js${model}`),
          slice(2, " · Blocked by: none · Check: web/2.test.js"),
        ].join("\n"),
      );
    const bad = planBudget(fields(" · Model: haiku"));
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0].slice).toBe(1);
    expect(bad.errors[0].text).toMatch(/opus/);
    expect(bad.errors[0].text).toMatch(/sonnet/);
    expect(bad.errors[0].text).toContain('"haiku"');
    expect(bad.warnings).toEqual([]);
    expect(planBudget(fields(" · Model: sonnet")).errors).toEqual([]);
    expect(planBudget(fields("")).errors).toEqual([]);

    const dir = tempDir("check-plan-model-");
    try {
      const file = join(dir, "sample-plan.md");
      writeFileSync(file, fields(" · Model: haiku"));
      const r = spawnSync("node", [CLI, "--plan", file], { encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/^error: slice 1: .*opus.*sonnet.*"haiku"/m);
      writeFileSync(file, fields(" · Model: sonnet"));
      expect(spawnSync("node", [CLI, "--plan", file], { encoding: "utf8" }).status).toBe(0);
    } finally {
      removeTemp(dir);
    }
  });

  it("counts only the Build paragraph's distinct files", () => {
    expect(
      buildFiles(
        "**Build:** `a.mjs`, `a.mjs`, `fnName`, `b/c.sh`.\nmore `d.md`\n\n**Acceptance criteria:** `e.mjs`",
      ),
    ).toEqual(["a.mjs", "b/c.sh", "d.md"]);
    expect(buildFiles("**What to build:** `x.ts`")).toEqual(["x.ts"]);
  });

  it("counts only the files the Build changes, not those it names as read or imported (RISA-1386)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    expect(
      changedFiles(
        build("Edit `web/a.js` and `web/b.js`; `web/a.js` imports `web/c.js`, `web/d.js` and `web/e.js`."),
      ),
    ).toEqual(["web/a.js", "web/b.js"]);
    expect(changedFiles(build("Read `web/x.js` for the format. Edit `web/y.js`."))).toEqual(["web/y.js"]);
    expect(changedFiles(build("Add `web/n.js`, which reads `web/r.js`."))).toEqual(["web/n.js", "web/r.js"]);
    expect(changedFiles(build("Edit `web/a.js` and leave `web/b/` alone."))).toEqual(["web/a.js"]);

    const imports = [3, 4, 5, 6, 7, 8, 9, 10].map((i) => `\`web/f${i}.js\``).join(", ");
    const wide = budgetPlan(
      `## Slice 1: sample\n\nStack: no · Reads: none · Tests: unit · Blocked by: none · Check: web/1.test.js\n\n**Build:** change \`web/f1.js\` and \`web/f2.js\`. It imports ${imports}.\n\n**Acceptance criteria:**\n\n- Unit test.\n`,
    );
    expect(planBudget(wide).warnings).toEqual([]);
  });

  it("counts a file a change clause only cites, in a parenthetical or as not changed, as no change (RISA-1452)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    // A parenthetical source.
    expect(
      changedFiles(
        build("In `web/a.js`: new `held(facts)`, true when `live(facts)` (imported from `web/live.js`) is."),
      ),
    ).toEqual(["web/a.js"]);
    expect(
      changedFiles(
        build("Update `web/a.js` to create one message (`web/msg.js` `create` on `own`, from the sample)."),
      ),
    ).toEqual(["web/a.js"]);
    expect(changedFiles(build("`web/a.js` gains a call to `create` on `own` (`web/msg.js`)."))).toEqual([
      "web/a.js",
    ]);
    expect(
      changedFiles(
        build("`web/a.js` gains a sender with the names the command's `send` uses (`web/send.js`)."),
      ),
    ).toEqual(["web/a.js"]);
    // A parenthetical naming the file a change word governs still counts.
    expect(changedFiles(build("Update the dispatcher (`web/d.js`) and `web/a.js`."))).toEqual([
      "web/d.js",
      "web/a.js",
    ]);
    expect(changedFiles(build("`web/a.js` gains `f` (new, in `web/f.js`)."))).toEqual([
      "web/a.js",
      "web/f.js",
    ]);
    // A keep-out pointing back at a file named earlier.
    expect(
      changedFiles(
        build(
          "`web/a.js` gains a default, so the dispatcher (`web/d.js`) takes it: the dispatcher is not changed.",
        ),
      ),
    ).toEqual(["web/a.js"]);
    expect(changedFiles(build("Update `web/a.js`; the dispatcher (`web/d.js`) is not changed."))).toEqual([
      "web/a.js",
    ]);
    expect(changedFiles(build("Update `web/a.js`, which `web/d.js` calls; leave that file alone."))).toEqual([
      "web/a.js",
    ]);
    expect(changedFiles(build("Update `web/a.js`; `web/b.js` stays unchanged."))).toEqual(["web/a.js"]);
    // A name that isn't a file kept out takes no file with it.
    expect(changedFiles(build("Update `web/a.js`. `handToUser` is not changed."))).toEqual(["web/a.js"]);
  });

  it("keeps a slice changing four files and citing more within budget, and flags one changing five (RISA-1452)", () => {
    const plan = (/** @type {string} */ build) =>
      budgetPlan(
        `## Slice 1: sample\n\nStack: no · Reads: none · Tests: unit · Blocked by: none · Check: web/1.test.js\n\n**Build:** ${build}\n\n**Acceptance criteria:**\n\n- Unit test.\n`,
      );
    // The shapes of agent-roles-tender's slices 1 and 5 (report m278): two changed, the rest cited.
    const askShape = [
      "In `web/asks.js`: new `heldFor(ask, facts)`, true when `live(facts)` (imported from `web/live.js`) holds;",
      "`relayPlan` takes a `min` option (so the dispatcher (`web/dispatch.js`) takes the default: the dispatcher is not changed).",
      "In `web/ask.js`: when handed, it creates one message in the own mailbox (`web/messages.js` `create` on `own`, with the names the command's `send` uses (`web/message.js`)).",
    ].join(" ");
    expect(changedFiles(plan(askShape))).toEqual(["web/asks.js", "web/ask.js"]);
    const tendShape = [
      "In `web/tend.js`: `gather` sets `reports` to the messages (`web/messages.js` `list` on `own`);",
      "it gains a wait like the coordinator's (see `web/coordinator.sh`), and keeps the clock `web/prompt.test.js` pins: leave that file alone.",
      "Update `web/tend.test.js`.",
    ].join(" ");
    expect(changedFiles(plan(tendShape))).toEqual(["web/tend.js", "web/tend.test.js"]);

    const four = "Update `web/f1.js`, `web/f2.js`, `web/f3.js` and `web/f4.js`";
    const cites = " (imported from `web/c1.js`); `web/f1.js` calls `make` on `own` (`web/c2.js`).";
    expect(changedFiles(plan(four + cites))).toHaveLength(4);
    expect(planBudget(plan(four + cites)).warnings).toEqual([]);
    expect(planBudget(plan(`${four} and \`web/f5.js\`${cites}`)).warnings).toEqual([
      { slice: 1, text: "Build changes 5 files (budget: about 4): split it" },
    ]);
  });

  it("--plan prints a line per budget warning and how it read the waves, and exits 1", () => {
    const dir = tempDir("check-plan-budget-");
    try {
      const file = join(dir, "sample-plan.md");
      writeFileSync(file, overPlan);
      const r = spawnSync("node", [CLI, "--plan", file], { encoding: "utf8" });
      expect(r.status).toBe(1);
      // Outside a checkout the running topics can't be read: a note says so.
      const lines = r.stderr.trim().split("\n");
      expect(lines[0]).toMatch(/^note: the running topics' hot files weren't checked/);
      expect(lines.slice(1)).toEqual([
        "slice 1: Build changes 6 files (budget: about 4): split it",
        "slice 2: no Check field (its one test file)",
        "slice 4: shares its Check file web/shared.test.js with slice 3 in one wave",
      ]);
      expect(r.stdout).toBe("3 to fix; waves from the slices' Blocked by chains\n");
      expect(spawnSync("node", [CLI, "--plan", join(dir, "none.md")]).status).toBe(2);
      expect(parseArgs(["--plan", file, "--mode", "slice"])).toEqual({
        ok: false,
        error: "--plan goes alone",
      });
    } finally {
      removeTemp(dir);
    }
  });
});

describe("planRules and --plan before the skeptic", () => {
  const running = [{ topic: "beta", hot: ["web/hot/", "web/x"] }];
  const noBlock = slice(1, " · Check: web/1.test.js");
  const hot = slice(2, " · Blocked by: none · Check: web/2.test.js", ["`web/hot/h.js`", "`web/b.js`"]);
  const over = slice(
    3,
    " · Blocked by: none · Check: web/3.test.js",
    [1, 2, 3, 4, 5].map((i) => `\`web/g${i}.js\``),
  );
  const clean = slice(4, " · Blocked by: 3 · Check: web/4.test.js", ["`web/xy.js`"]);

  it("flags a slice with no Blocked by and one naming a running topic's hot file", () => {
    expect(planRules(budgetPlan([noBlock, hot, over, clean].join("\n")), { running })).toEqual([
      { slice: 1, text: "no Blocked by field (`Blocked by: none` when it waits for nothing)" },
      {
        slice: 2,
        text: "names web/hot/h.js, under beta's hot files (web/hot/): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      },
      // A hot entry is a path prefix: web/x covers web/xy.js.
      {
        slice: 4,
        text: "names web/xy.js, under beta's hot files (web/x): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      },
    ]);
    expect(planRules(budgetPlan(clean), { running: [] })).toEqual([]);
  });

  it("doesn't count a hot file named only in a sentence keeping the slice out of it", () => {
    const docsHot = [{ topic: "usage-aware-drain", hot: ["loops/docs"] }];
    // fixes-perf's slice 3, its Build's last sentence as the plan has it.
    const keepOut = slice(1, " · Blocked by: none · Check: web/1.test.js", [
      "`loops/check-plan.mjs`",
    ]).replace(
      "change `loops/check-plan.mjs`.",
      "change `loops/check-plan.mjs`. Leave `loops/docs/` alone (usage-aware-drain's hot files): the prompt carries the new step; say in the hand-off which line of `loops/docs/planner.md` should follow later.",
    );
    expect(planRules(budgetPlan(keepOut), { running: docsHot })).toEqual([]);
    for (const words of ["Don't touch", "Stay out of", "keep out of", "It's OFF-LIMITS:"])
      expect(
        planRules(budgetPlan(keepOut.replace("Leave `loops/docs/` alone", `${words} \`loops/docs/\``)), {
          running: docsHot,
        }),
      ).toEqual([]);
    // A plain mention in the Build still counts.
    const plain = slice(1, " · Blocked by: none · Check: web/1.test.js", ["`loops/docs/planner.md`"]);
    expect(planRules(budgetPlan(plain), { running: docsHot })).toEqual([
      {
        slice: 1,
        text: "names loops/docs/planner.md, under usage-aware-drain's hot files (loops/docs): wait for a later wave, or, when this topic starts only after usage-aware-drain, give its row after=usage-aware-drain and check again",
      },
    ]);
    expect(planRules(budgetPlan(noBlock), { merged: new Set([1]) })).toEqual([]);
  });

  it("skips a running topic the plan's own row is After (RISA-1376)", () => {
    const row = (
      /** @type {string} */ topic,
      /** @type {string} */ state,
      /** @type {string[]} */ hot,
      after = [],
    ) => ({
      topic,
      state,
      hot,
      after,
    });
    const own = row("own", "running", [], ["beta"]);
    const others = [
      row("beta", "running", ["loops/"]),
      row("gamma", "running", ["ci/"]),
      row("delta", "idle", ["bin/"]),
    ];
    expect(hotTopics([own, ...others], "own").map((r) => r.topic)).toEqual(["gamma"]);
    expect(hotTopics(others, "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
  });

  it("drops only the keep-out clause's files, not the rest of its sentence (RISA-1136)", () => {
    const build = (/** @type {string} */ text) =>
      `## Slice 1: x\n\n**Build:** ${text}\n\n**Acceptance criteria:**\n\n- y\n`;
    expect(workFiles(build("Edit `a.mjs` and leave `b/` alone."))).toEqual(["a.mjs"]);
    expect(workFiles(build("Leave `b/` alone, then edit `a.mjs`."))).toEqual(["a.mjs"]);
    expect(workFiles(build("Edit `a.mjs` but don't touch `b/` or `c.mjs`."))).toEqual(["a.mjs"]);
    // A sentence that only keeps out still drops its files, a list's "and" included.
    expect(workFiles(build("Leave `b/` and `c.mjs` alone."))).toEqual([]);
    expect(workFiles(build("Leave the docs and `b/` alone: `c.mjs` follows later."))).toEqual([]);
    expect(workFiles(build("Stay out of `b/`. Edit `a.mjs`."))).toEqual(["a.mjs"]);
  });

  it("--plan reads the running topics as prd list does: a line each and exit 1; a clean plan exits 0", () => {
    const root = tempDir("check-plan-rules-");
    const main = join(root, "main");
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      });
    try {
      mkdirSync(join(main, "work/plans"), { recursive: true });
      // The sample's registry: beta runs (its topic/ worktree), gamma doesn't, and
      // sample (the plan's own topic) runs but is never its own blocker.
      writeFileSync(
        join(main, "work/backlog.md"),
        `# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`beta\` | — | — | \`web/hot/\` | — |\n| \`gamma\` | — | — | \`web/b.js\` | — |\n| \`sample\` | — | — | \`web/\` | — |\n\n## Items\n`,
      );
      execFileSync("git", ["init", "-q", "-b", "main", main]);
      git("add", ".");
      git("commit", "-q", "-m", "init");
      git("worktree", "add", "-q", "-b", "topic/beta", join(root, "beta"));
      git("worktree", "add", "-q", "-b", "topic/sample", join(root, "sample"));
      const env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG };
      const file = join(main, "work/plans/sample-plan.md");
      const run = () => spawnSync("node", [CLI, "--plan", file], { encoding: "utf8", env });

      writeFileSync(file, budgetPlan([noBlock, hot, over].join("\n")));
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr.trim().split("\n")).toEqual([
        "slice 1: no Blocked by field (`Blocked by: none` when it waits for nothing)",
        "slice 2: names web/hot/h.js, under beta's hot files (web/hot/): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
        "slice 3: Build changes 5 files (budget: about 4): split it",
      ]);
      expect(r.stdout).toBe("3 to fix; one wave: the slices after the last merged one (none merged)\n");

      writeFileSync(file, budgetPlan(slice(1, " · Blocked by: none · Check: web/1.test.js")));
      expect(run()).toMatchObject({
        status: 0,
        stderr: "",
        stdout: "plan ok; waves from the slices' Blocked by chains\n",
      });
    } finally {
      removeTemp(root);
    }
  });
});

describe("sliceWaves on Blocked by chains", () => {
  /** @param {[number, number[]][]} rows */
  const slices = (rows) => rows.map(([n, blockedBy]) => ({ n, blockedBy, given: ["blocked by"] }));
  const waves = (/** @type {[number, number[]][]} */ rows, merged = new Set()) =>
    Object.fromEntries(sliceWaves("", slices(rows), merged).waves);

  it("gives a wide 20-wave plan its waves well under a second (RISA-1224)", () => {
    /** @type {[number, number[]][]} */
    const rows = [];
    const width = 4;
    for (let w = 0; w < 20; w++)
      for (let i = 0; i < width; i++)
        rows.push([
          w * width + i + 1,
          w ? Array.from({ length: width }, (_, j) => (w - 1) * width + j + 1) : [],
        ]);
    const start = performance.now();
    const got = waves(rows);
    expect(performance.now() - start).toBeLessThan(1000);
    for (const [n] of rows) expect(got[n]).toBe(String(Math.floor((n - 1) / width) + 1));
  });

  it("keeps today's waves: merged blockers drop out, the longest chain counts", () => {
    expect(
      waves(
        [
          [2, [1]],
          [3, [2]],
          [4, [2, 3]],
          [5, []],
        ],
        new Set([1]),
      ),
    ).toEqual({
      2: "1",
      3: "2",
      4: "3",
      5: "1",
    });
  });

  it("ends on a Blocked by cycle and counts it as before", () => {
    expect(
      waves([
        [1, [2]],
        [2, [1]],
        [3, [2]],
        [4, [3]],
      ]),
    ).toEqual({ 1: "3", 2: "3", 3: "4", 4: "5" });
  });
});
