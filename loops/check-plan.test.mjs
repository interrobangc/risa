// The check plan's engine on the sample project's rules (sample-project/tools/):
// the fixture project's rules for today's answers; a project's own rules are its data,
// tested beside it (scripts/project/) and by the project-data check.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  CheckPlanRulesError,
  GUARD_TESTS,
  buildFiles,
  capScriptTests,
  changedFiles,
  checkPlanFor,
  checkPlanRulesProblems,
  guardTests,
  helperImports,
  parseArgs,
  planBudget,
  planRules,
  runsScript,
  pinTests,
  scriptTests,
  startsCommand,
  sliceWaves,
  workFiles,
} from "./check-plan.ts";
import { tierData } from "../ci/tier-data.mjs";
import { hotTopics } from "./asks/card-gate.ts";
import { commandFiles, commandRoutes } from "./prd-commands.ts";
import { CONFIG_NAME, loadConfig } from "./config/config.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { nodeModulesCopy } from "./test-support/node-modules-copy.ts";
import { tempDir, removeTemp, spawnGroup } from "./test-support/test-temp.mjs";

const HERE = import.meta.dirname;
const CLI = join(HERE, "check-plan.mjs");

/**
 * runGroup without blocking, so a case's CLI runs go at once: CMD ARGS in a process group
 * of its own, INPUT on its stdin (none: stdin closed), killed at LIMIT seconds; its status
 * and output.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ input?: string, env?: NodeJS.ProcessEnv, cwd?: string, limit?: number }} [opts]
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
 */
function runAsync(cmd, args, { input, limit = 30, ...opts } = {}) {
  const child = spawnGroup(cmd, args, {
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    limit,
    ...opts,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (d) => (stdout += d));
  child.stderr?.setEncoding("utf8").on("data", (d) => (stderr += d));
  if (input !== undefined) child.stdin?.end(input);
  return new Promise((resolve) => child.on("close", (status) => resolve({ status, stdout, stderr })));
}

/**
 * A throwaway repo at ROOT/main whose sample registry runs beta (hot `web/hot/`, its
 * topic/ worktree) and sample (the plan's own topic), gamma not running; `--plan` reads
 * it with ENV (and from `cwd: main` for a plan in no checkout).
 * @param {string} root
 */
function hotRegistry(root) {
  const main = join(root, "main");
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      encoding: "utf8",
    });
  mkdirSync(join(main, "work/plans"), { recursive: true });
  // The over-budget slice's files are the repo's: only tracked names count.
  mkdirSync(join(main, "web"));
  for (const i of [1, 2, 3, 4, 5]) writeFileSync(join(main, `web/g${i}.js`), "export {};\n");
  // The slices' Check files too: an untracked one is a warning (RISA-3641).
  for (const i of [1, 2, 3]) writeFileSync(join(main, `web/${i}.test.js`), "export {};\n");
  writeFileSync(
    join(main, "work/backlog.md"),
    `# Backlog\n\n## Topics\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`beta\` | — | — | \`web/hot/\` | — |\n| \`gamma\` | — | — | \`web/b.js\` | — |\n| \`sample\` | — | — | \`web/\` | — |\n\n## Items\n`,
  );
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("worktree", "add", "-q", "-b", "topic/beta", join(root, "beta"));
  git("worktree", "add", "-q", "-b", "topic/sample", join(root, "sample"));
  return { main, env: { ...process.env, RISA_CONFIG: SAMPLE_CONFIG } };
}
/** @type {{ root: string, main: string, env: NodeJS.ProcessEnv } | undefined} */
let registry;
/**
 * One hotRegistry the --plan cases share (they only read it; each writes its plan to a
 * folder of its own under ROOT), made on first use and removed after the file.
 */
const sharedRegistry = () => {
  if (registry) return registry;
  const root = tempDir("check-plan-registry-");
  registry = { root, ...hotRegistry(root) };
  return registry;
};
afterAll(() => {
  if (registry) removeTemp(registry.root);
});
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

/** The fixture project's plan, its tier data with `extra` and its rules with `rules` merged in, in a temp root. */
const fixtureWith = (/** @type {object} */ extra, /** @type {object} */ rules = {}) => {
  const from = join(HERE, "fixture-project");
  const project = loadConfig({ path: join(from, CONFIG_NAME) });
  const dir = tempDir("check-plan-tooling-");
  try {
    const { tierData, checkPlanRules } = project.config.paths;
    const own = JSON.parse(readFileSync(join(from, checkPlanRules), "utf8"));
    writeFileSync(join(dir, checkPlanRules), JSON.stringify({ ...own, ...rules }));
    const tiers = JSON.parse(readFileSync(join(from, tierData), "utf8"));
    writeFileSync(join(dir, tierData), JSON.stringify({ ...tiers, ...extra }));
    return checkPlanFor({ ...project, root: dir });
  } finally {
    removeTemp(dir);
  }
};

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
    [["e2e/a.spec.js"], "e2e", "a changed browser check (e2e/a.spec.js)"],
    [["loops/shared/lib.sh"], "test", "the browser harness (loops/shared/lib.sh)"],
    [["db/migrations/1.sql"], "e2e", "a migration (db/migrations/1.sql)"],
    [["db/seed/FIXTURES.js"], "e2e", "the fixtures (db/seed/FIXTURES.js)"],
    [["web/package.json"], "e2e", "a package.json (web/package.json)"],
    [["web/a.js", "lock.json"], "e2e", "the lockfile (lock.json)"],
    [["other/a.js"], "e2e", "a file no rule covers (other/a.js)"],
    [[CONFIG_NAME], "none", "project config only"],
    [[CONFIG_NAME, "loops/shared/lib.sh"], "test", "the browser harness (loops/shared/lib.sh)"],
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

  it("a prompt's words ask for the tier its command does (RISA-2659)", () => {
    const { tier } = risa.proposeTier(["loops/prompt.sh"]);
    expect(tier).toBe("unit");
    expect(risa.proposeTier(["loops/roles/words/tidy.md"]).tier).toBe(tier);
    expect(risa.keepsVerdict(["loops/roles/words/tidy.md"])).toBe(false);
    for (const doc of ["loops/docs/planner.md", "plans/x-plan.md", "docs/context-map.json"])
      expect(risa.proposeTier([doc]).tier).toBe("none");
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
      // One process: the import first (a throw there is a stack, never the one line), then the CLI's main.
      const code = `await import(${JSON.stringify(CLI)});
        await (await import(${JSON.stringify(join(HERE, "check-plan.ts"))})).main(["--mode", "slice"]);`;
      const r = spawnSync("node", ["--input-type=module", "-e", code], {
        input: "web/a.js\n",
        encoding: "utf8",
        env,
      });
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

    describe("with the tier data's pinTier (RISA-2889)", () => {
      const withPin = fixtureWith({ pinTier: "integration" });
      const without = fixtureWith({});
      const cfg = (risaVersion, name = "fixture") => JSON.stringify({ name, risaVersion });
      const configMove = [[CONFIG_NAME, { base: cfg("0.7.0"), head: cfg("0.7.1") }]];
      const bump = [
        ["package.json", { base: pins("0.7.0"), head: pins("0.7.1") }],
        ["pnpm-lock.yaml", { base: lock("0.7.0"), head: lock("0.7.1") }],
      ];
      const propose = (p, packages) =>
        p.proposeTier(
          packages.map(([file]) => file),
          new Map(packages),
        );

      it("a config moving risaVersion proposes it, a Risa pin move", () => {
        expect(propose(withPin, configMove)).toEqual({
          tier: "integration",
          reason: `a Risa pin move (${CONFIG_NAME})`,
        });
      });

      it("a risa-only package.json and lockfile bump proposes it too", () => {
        expect(propose(withPin, bump)).toEqual({
          tier: "integration",
          reason: "a Risa pin move (package.json)",
        });
        const scripts = [
          [
            "package.json",
            {
              base: pins("0.7.0"),
              head: manifest({ devDependencies: { a: "1.0.0", risa: "0.7.0" }, scripts: { a: "x" } }),
            },
          ],
        ];
        expect(propose(withPin, scripts).tier).toBe("none");
      });

      it("a config change that leaves risaVersion stays project config only", () => {
        const other = [[CONFIG_NAME, { base: cfg("0.7.0"), head: cfg("0.7.0", "renamed") }]];
        expect(propose(withPin, other)).toEqual({ tier: "none", reason: "project config only" });
      });

      it("is a floor: a byPath rule above it still wins", () => {
        const rules = JSON.parse(
          readFileSync(join(HERE, "fixture-project", "check-plan-rules.json"), "utf8"),
        );
        const ruled = fixtureWith(
          { pinTier: "unit" },
          { byPath: [{ match: "^risa\\.json$", tier: "integration", why: "the config" }, ...rules.byPath] },
        );
        expect(propose(ruled, configMove)).toEqual({
          tier: "integration",
          reason: `the config (${CONFIG_NAME})`,
        });
      });

      it("absent, both pin moves propose none as before", () => {
        expect(propose(without, configMove).tier).toBe("none");
        expect(propose(without, bump).tier).toBe("none");
      });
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
      expect(bare.needsBrowserHarness(["loops/commands/browser.sh", "tools/harness/a"])).toBe(false);
      expect(bare.proposeTier(["loops/shared/lib.sh"]).tier).toBe("none");
    } finally {
      removeTemp(dir);
    }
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

  describe("a test importing a changed file (reachTier, RISA-1729)", () => {
    const int = { tier: "integration", reason: "server code (api/d.ts)" };
    const reach = "a component test imports api/d.ts: web/d.browser.test.tsx";
    const at = (wave, reachTier, more = {}) =>
      waveProposal({ wave, whole: full, last: false, waveTier: "integration", reachTier, reach, ...more });

    it("raises a wave at the cap to the importing test's tier, naming it", () => {
      expect(at(int, "components")).toEqual({ tier: "components", reason: reach });
      expect(at(int, null)).toEqual(int);
    });

    it("caps a wave above at the reach tier, not waveTier", () => {
      expect(at(full, "components")).toEqual({
        tier: "components",
        reason: "capped at components: not the last wave; the last runs full",
      });
    });

    it("changes nothing at or below waveTier, nor for the last wave or a standing topic", () => {
      for (const r of ["integration", "unit"]) expect(at(int, r)).toEqual(int);
      expect(at(int, "components", { last: true, whole: int })).toEqual(int);
      expect(at(int, "components", { standing: true })).toEqual(int);
    });
  });

  it("gives a standing topic's wave its own, whatever the whole is", () => {
    for (const last of [true, false])
      expect(waveProposal({ wave: unit, whole: full, last, standing: true, waveTier: "components" })).toEqual(
        unit,
      );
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
      pins: [],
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
      pins: [],
    });
  });

  it("names a file with no extension by its path", () => {
    expect(scriptTests(["bin/risa"], TESTS).tests).toEqual(["loops/risa.test.mjs"]);
  });

  it("leaves modules, Markdown, test files and files outside loops/, ci/ and bin/ to imports", () => {
    const changed = ["loops/land.mjs", "loops/docs/loop.md", "loops/land.test.mjs", "web/run.sh", "README"];
    expect(scriptTests(changed, TESTS)).toEqual({
      mode: "narrow",
      tests: [],
      unnamed: [],
      mentioned: [],
      pins: [],
    });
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
    ["an it.each's data", 'it.each([["loops/lib.sh", "loops/landing/pr.sh"]])("x", () => {});'],
    ["a longer name", 'spawnSync("bash", [join(HERE, "commands/stack-lib.sh")]);'],
    ["a sourced longer name", 'spawnSync("bash", ["-c", "source loops/commands/stack-lib.sh"]);'],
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

  it("a change to loops/lease.sh selects the guard that globs loops/*.sh (RISA-1439)", () => {
    const tests = [...TESTS, { file: "loops/mktemp-template.test.mjs", text: "// readdirSync(loops)\n" }];
    expect(scriptTests(["loops/lease.sh"], tests).tests).toEqual(["loops/mktemp-template.test.mjs"]);
    expect(guardTests(["loops/lease.sh"], ["loops/mktemp-template.test.mjs"])).toEqual([
      "loops/mktemp-template.test.mjs",
    ]);
  });

  // The guards as picked by their reads alone: guardCrossings and landing/dev-brought.ts read them.
  const BY_READS = GUARD_TESTS.map(({ test, reads }) => ({ test, reads }));
  const ALWAYS = GUARD_TESTS.filter((g) => g.always)
    .map((g) => g.test)
    .sort();

  it("every tracked whole-repo guard runs on a diff touching none of their reads (RISA-3592)", () => {
    const tracked = [...GUARD_TESTS.map((g) => g.test), "loops/job.test.mjs"];
    expect(ALWAYS).toHaveLength(7);
    expect(guardTests(["README.md"], tracked)).toEqual(ALWAYS);
    expect(guardTests(["loops/sample-project/x.md", "web/run.sh"], tracked)).toEqual(ALWAYS);
    expect(guardTests(["loops/roles/words/inbox.md"], tracked)).toContain("loops/roles/prompt.test.mjs");
    expect(guardTests(["README.md"], tracked)).not.toContain("loops/roles/prompt.test.mjs");
    expect(guardTests([], tracked)).toEqual([]);
    const names = GUARD_TESTS.map((g) => g.test);
    expect(names).not.toContain("loops/ts-modules.test.mjs");
    expect(names).not.toContain("loops/checks/rule-checks.test.mjs");
  });

  it("capScriptTests keeps the whole-repo guards past the cap (RISA-3592)", () => {
    const runners = ["loops/a.test.mjs", "loops/b.test.mjs", "loops/c.test.mjs"];
    const picked = {
      mode: /** @type {const} */ ("narrow"),
      tests: [...runners, ...ALWAYS].sort(),
      unnamed: [],
      mentioned: [],
      pins: [],
    };
    expect(capScriptTests(picked, 2)).toEqual({ ...picked, tests: ALWAYS, capped: 3 });
  });

  it("pinTests picks the tests reading or copying a changed file by its path; the cap keeps them (RISA-3241, RISA-3553)", () => {
    const tests = [
      {
        file: "loops/commands/routes.test.mjs",
        text: 'const BIN = readFileSync(join(ROOT, "bin/risa"), "utf8");\n',
      },
      {
        file: "loops/dispatch/job-agent.test.mjs",
        text: 'for (const f of ["dispatch/job.mjs", "dispatch/x.mjs"]) copyFileSync(join(HERE, "..", f), join(dir, f));\n',
      },
      {
        file: "loops/mention.test.mjs",
        text: '// dispatch/x.mjs and bin/risa, named only\nit("x.mjs", () => {});\n',
      },
      {
        file: "loops/other.test.mjs",
        text: 'for (const f of ["sessions/x.mjs", "sessions/y.mjs"]) copyFileSync(f, d);\n',
      },
    ];
    const changed = ["bin/risa", "loops/dispatch/x.mjs"];
    const pins = ["loops/commands/routes.test.mjs", "loops/dispatch/job-agent.test.mjs"];
    expect(pinTests(changed, tests)).toEqual(pins);
    const picked = {
      mode: /** @type {const} */ ("narrow"),
      tests: ["loops/a.test.mjs", "loops/b.test.mjs", "loops/c.test.mjs", ...pins, ...ALWAYS].sort(),
      unnamed: [],
      mentioned: [],
      pins,
    };
    expect(capScriptTests(picked, 2).tests).toEqual([...pins, ...ALWAYS].sort());
  });

  it("pinTests pins a test still running a changed file gone from the checkout; the cap keeps it (RISA-3330)", () => {
    const tests = [
      { file: "loops/commands/new.test.mjs", text: 'spawnSync("bash", [join(root, "loops/x.sh")]);\n' },
      { file: "loops/other.test.mjs", text: 'spawnSync("bash", [join(root, "loops/y.sh")]);\n' },
    ];
    const changed = ["loops/x.sh"];
    expect(pinTests(changed, tests, () => false)).toEqual(["loops/commands/new.test.mjs"]);
    expect(pinTests(changed, tests, () => true)).toEqual([]);
    const pins = pinTests(changed, tests, () => false);
    const picked = {
      mode: /** @type {const} */ ("narrow"),
      tests: ["loops/a.test.mjs", "loops/b.test.mjs", ...pins].sort(),
      unnamed: [],
      mentioned: [],
      pins,
    };
    expect(capScriptTests(picked, 1).tests).toEqual(pins);
  });

  it("a change to a file no guard reads picks no guard by its reads", () => {
    const tracked = GUARD_TESTS.map((g) => g.test);
    expect(
      guardTests(["web/run.sh", "README.md", "ci/sub/x.json", "plans/x-plan.md"], tracked, BY_READS),
    ).toEqual([]);
  });

  it("a script a folder down in loops/ is read by both shell guards (RISA-3232)", () => {
    const tracked = GUARD_TESTS.map((g) => g.test);
    for (const f of ["loops/landing/land.sh", "loops/shared/lib.sh"]) {
      expect(guardTests([f], tracked, BY_READS)).toContain("loops/mktemp-template.test.mjs");
      expect(guardTests([f], tracked, BY_READS)).toContain("loops/platform.test.mjs");
    }
  });

  it("the folder-listing rule tests are guards: the skeptic spelling scan and dispatch's import check (RISA-3730)", () => {
    const routes = "loops/commands/routes.test.mjs";
    const dispatch = "loops/dispatch/dispatch.test.mjs";
    const tracked = [routes, dispatch];
    expect(guardTests(["loops/asks/ask.ts"], tracked)).toContain(routes);
    expect(guardTests(["bin/risa"], tracked)).toContain(routes);
    expect(guardTests(["loops/dispatch/x.test.mjs"], tracked)).toContain(dispatch);
    expect(guardTests(["README.md"], tracked)).toEqual([]);
    expect(guardTests(["loops/asks/ask.test.mjs"], tracked)).not.toContain(routes);
    expect(guardTests(["loops/test-support/x.mjs"], tracked)).not.toContain(routes);
  });

  it("selects a guard only when the repo has it, and not a changed guard again", () => {
    expect(guardTests(["loops/lease.sh"], ["loops/land.test.mjs"])).toEqual([]);
    expect(
      guardTests(["loops/lease.sh", "loops/mktemp-template.test.mjs"], ["loops/mktemp-template.test.mjs"]),
    ).toEqual([]);
  });

  it("silent-catches reads its own list and the modules it can name (RISA-2131)", () => {
    const silent = "loops/silent-catches.test.mjs";
    const tracked = [silent];
    expect(guardTests(["loops/silent-catches.json"], tracked, BY_READS)).toEqual([silent]);
    expect(guardTests(["loops/watch.ts", "loops/sessions/watch.ts"], tracked, BY_READS)).toEqual([silent]);
    expect(guardTests(["ci/sub/x.sh", "README.md"], tracked, BY_READS)).toEqual([]);
  });

  it("the by-name guards read a .ts file and a file one folder down (slice 1)", () => {
    const isMain = "loops/shared/is-main-guards.test.mjs";
    const fixtures = "loops/test-support/test-backlog-files.test.mjs";
    const tracked = [isMain, fixtures];
    const pick = (/** @type {string} */ f) => guardTests([f], tracked, BY_READS);
    expect(pick("loops/dispatch/tick.ts")).toEqual([isMain, fixtures].sort());
    expect(pick("loops/commands/cli.ts")).toEqual([isMain, fixtures].sort());
    expect(pick("loops/x.mjs")).toEqual([isMain, fixtures].sort());
    expect(pick("loops/dispatch/x.test.mjs")).not.toContain(isMain);
    expect(pick("loops/a/b/c.ts")).not.toContain(isMain);
    expect(pick("loops/x.d.ts")).not.toContain(isMain);
  });

  it("a change to a prompt's words, its command or the handbook it cites selects its test, once (RISA-1404)", () => {
    const front = "loops/commands/prompt-front.test.mjs";
    const topic = "loops/build/topic-prompt.test.mjs";
    const tracked = [front, topic, "loops/job.test.mjs"];
    expect(guardTests(["loops/roles/words/inbox.md"], tracked)).toEqual([topic, front]);
    expect(guardTests(["loops/prompt.sh"], tracked)).toEqual([front]);
    expect(guardTests(["loops/roles/words/inbox.md", topic], tracked)).toEqual([front]);
    expect(guardTests(["loops/docs/planner.md"], tracked)).toEqual([topic]);
    expect(guardTests(["loops/job.mjs"], tracked)).toEqual([]);
  });

  it("the CLI reads the repo's tracked test files", async () => {
    const repo = tempDir("check-plan-scripts-");
    try {
      mkdirSync(join(repo, "loops"));
      writeFileSync(join(repo, "loops/land.sh"), "echo land\n");
      writeFileSync(join(repo, "loops/land.test.mjs"), "// drives land.sh\n");
      writeFileSync(join(repo, "loops/other.test.mjs"), "// land.sh, by name only\n");
      execFileSync("git", ["-C", repo, "init", "-q"]);
      execFileSync("git", ["-C", repo, "add", "."]);
      const run = (/** @type {string} */ input) =>
        runAsync("node", [CLI, "--script-tests", "--repo", repo], { input });
      const [land, gone] = await Promise.all([run("loops/land.sh\n"), run("loops/gone.sh\nsrc/a.mjs\n")]);
      expect(land.stdout).toBe("narrow\nloops/land.test.mjs\n\n");
      expect(land.stderr).toBe("1 test only mentions loops/land.sh: left to CI\n");
      // A diff of no script ("narrow" and two empty lines): the stdin case's closed pipe,
      // and "leaves modules, … to imports" for the selection.
      expect(gone.stdout).toBe("full\n\nloops/gone.sh\n");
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
      // The closed pipe's run goes beside the open one's wait.
      const [code, closed] = await Promise.all([
        new Promise((resolve) => child.on("close", resolve)),
        runAsync("node", [CLI, "--script-tests", "--repo", repo], { env, limit: 20 }),
      ]);
      child.stdin?.destroy();
      expect(code).toBe(2);
      expect(stderr).toContain("pipe the changed files in");
      expect(stderr).toContain("usage: check-plan.mjs");
      expect(closed.status).toBe(0);
      expect(closed.stdout).toBe("narrow\n\n\n");
    } finally {
      removeTemp(repo);
    }
  });
});

describe("scriptTests: the tests reaching a script through prd.sh's shared code, bin/risa or a fixture (RISA-1404)", () => {
  const RUNS = [
    { file: "loops/serve-run.test.mjs", text: 'spawnSync("bash", [join(main, "loops/prd.sh"), "serve"]);\n' },
    { file: "loops/stack-run.test.mjs", text: 'spawnSync("bash", [join(main, "loops/prd.sh"), "stack"]);\n' },
    {
      file: "loops/recover-down.test.mjs",
      text: 'import { recover } from "./test-support/recover-fixture.mjs";\n',
    },
  ];
  const HELPERS = [
    {
      file: "loops/test-support/recover-fixture.mjs",
      text:
        "// The permission mode session.sh gives claude.\n" +
        'const HERE = new URL("..", import.meta.url).pathname;\n' +
        'for (const f of readdirSync(HERE).filter(loopsCopyFilter)) copyFileSync(join(HERE, f), join(main, "loops", f));\n' +
        'copyLoopsFolders(join(main, "loops"));\n' +
        'spawnSync("bash", [join(main, "loops/prd.sh"), "recover"]);\n',
    },
  ];

  it("a test reading a changed script's source through a path constant runs it, beside the tests and fixture running it; a string naming it stays left to CI (RISA-2486)", () => {
    const reads = {
      file: "loops/lease.test.mjs",
      text: 'const PRD_SH = ROOT + "/loops/prd.sh";\nexpect(readFileSync(PRD_SH, "utf8")).toMatch(/lease\\)/);\n',
    };
    const names = {
      file: "loops/lease-note.test.mjs",
      text: 'expect(r.stderr).toContain("loops/prd.sh");\n',
    };
    const tests = [...RUNS, reads, names];
    expect(scriptTests(["loops/prd.sh"], tests, [], HELPERS)).toEqual({
      mode: "narrow",
      tests: [
        "loops/lease.test.mjs",
        "loops/recover-down.test.mjs",
        "loops/serve-run.test.mjs",
        "loops/stack-run.test.mjs",
      ],
      unnamed: [],
      mentioned: [{ script: "loops/prd.sh", count: 1 }],
      pins: ["loops/lease.test.mjs"],
    });
  });

  it("a bin/risa change lists the tests copying it by its parts or faking a risa that calls the front door", () => {
    const tests = [
      {
        file: "loops/types-link.test.mjs",
        text: 'copyFileSync(join(ROOT, "bin", "risa"), join(release, "bin", "risa"));\n',
      },
      {
        file: "loops/serve-cwd.test.mjs",
        text:
          'writeFileSync(join(bin, "risa"), `exec node ${join(main, "loops/commands/cli.ts")} "$@"`);\n' +
          'spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "serve"]);\n',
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
        text: 'import { recover, PRD } from "./test-support/recover-fixture.mjs";\n',
      },
      { file: "loops/other.test.mjs", text: 'import { x } from "./other-fixture.mjs";\n' },
    ];
    const helpers = [
      ...HELPERS,
      // A stub written over a script isn't the script run.
      { file: "loops/other-fixture.mjs", text: 'writeFileSync(scripts("session.sh"), STUB);\n' },
    ];
    expect(scriptTests(["loops/session.sh"], tests, [], helpers)).toEqual({
      mode: "narrow",
      tests: ["loops/recover-down.test.mjs", "loops/recover-unattended.test.mjs"],
      unnamed: [],
      mentioned: [],
      pins: [],
    });
    // A fixture that copies its folder whole but never names the script doesn't run it.
    expect(scriptTests(["loops/lease.sh"], tests, [], helpers).tests).toEqual([]);
  });
});

describe("scriptTests: a fixture copying loops/'s subfolders and the record harnesses (RISA-3216, RISA-3269)", () => {
  const FIXTURE_TEXT =
    "// The permission mode session.sh gives claude.\n" +
    'const HERE = new URL("..", import.meta.url).pathname;\n' +
    'for (const f of readdirSync(HERE).filter(loopsCopyFilter)) copyFileSync(join(HERE, f), join(main, "loops", f));\n';

  it("a script in a subfolder selects the tests importing a fixture that copies loops/'s subfolders and names it", () => {
    const tests = [
      {
        file: "loops/recover-down.test.mjs",
        text: 'import { recover } from "./test-support/recover-fixture.mjs";\n',
      },
      {
        file: "loops/flat-down.test.mjs",
        text: 'import { recover } from "./test-support/flat-fixture.mjs";\n',
      },
    ];
    const helpers = [
      {
        file: "loops/test-support/recover-fixture.mjs",
        text: FIXTURE_TEXT + 'copyLoopsFolders(join(main, "loops"));\n',
      },
      // The same text without copyLoopsFolders copies no subfolder.
      { file: "loops/test-support/flat-fixture.mjs", text: FIXTURE_TEXT },
    ];
    expect(scriptTests(["loops/sessions/session.sh"], tests, [], helpers).tests).toEqual([
      "loops/recover-down.test.mjs",
    ]);
    // A subfolder script the fixture never names isn't run by it.
    expect(scriptTests(["loops/sessions/rotate.sh"], tests, [], helpers).tests).toEqual([]);
  });

  it("follows a record harness starting the front door, across a multi-line import; not test-loops-files.mjs", () => {
    const record = {
      file: "loops/commands/arms-check.test.mjs",
      text: 'import {\n  armsRecord,\n  stubRisa,\n} from "../test-support/arms-record.ts";\n',
    };
    const copies = {
      file: "loops/commands/copy.test.mjs",
      text: 'import { copyLoops } from "../test-support/test-loops-files.mjs";\n',
    };
    expect(helperImports(record)).toEqual(["loops/test-support/arms-record.ts"]);
    expect(helperImports(copies)).toEqual([]);
    const helpers = [
      {
        file: "loops/test-support/arms-record.ts",
        text: 'spawnSync(process.execPath, [join(tool, "loops/commands/cli.ts"), ...args]);\n',
      },
    ];
    expect(scriptTests(["loops/commands/routes.ts"], [record, copies], [], helpers).tests).toEqual([
      "loops/commands/arms-check.test.mjs",
    ]);
  });
});

describe("scriptTests: the tests starting a command by the front door (RISA-1940)", () => {
  const FRONT = [
    {
      file: "loops/status-front.test.mjs",
      text: 'spawnSync(process.execPath, [join(LOOPS, "commands/cli.ts"), "status"]);\n',
    },
    {
      file: "loops/land-front.test.mjs",
      text: 'spawnSync(process.execPath, [join(LOOPS, "commands/cli.ts"), "land", "t"]);\n',
    },
    { file: "loops/status-bin.test.mjs", text: 'spawnSync(join(ROOT, "bin", "risa"), ["status"]);\n' },
    {
      file: "loops/serve-stub.test.mjs",
      text: 'writeFileSync(join(bin, "risa"), `exec node ${join(main, "loops/commands/cli.ts")} "$@"`);\n',
    },
    { file: "loops/route-table.test.mjs", text: 'import { routes } from "./commands/routes.ts";\n' },
  ];

  it("a route table change selects every test starting a command: by cli.ts, bin/risa or a stand-in calling cli.ts", () => {
    expect(startsCommand(FRONT[0])).toBe(true);
    expect(scriptTests(["loops/commands/routes.ts"], FRONT, []).tests).toEqual([
      "loops/land-front.test.mjs",
      "loops/serve-stub.test.mjs",
      "loops/status-bin.test.mjs",
      "loops/status-front.test.mjs",
    ]);
  });

  it("a changed command file selects the front-door tests naming its command words, given the routes (RISA-3697)", () => {
    const file = "loops/checks/check-run.ts";
    const tests = [
      {
        file: "loops/runs-bin.test.mjs",
        text: 'spawnSync(join(ROOT, "bin", "risa"), ["check", "--quick"]);\n',
      },
      { file: "loops/other-bin.test.mjs", text: 'spawnSync(join(ROOT, "bin", "risa"), ["sync"]);\n' },
      { file: "loops/words.test.mjs", text: 'const args = ["check"];\n' },
    ];
    const routes = new Map([[file, ["check"]]]);
    expect(scriptTests([file], tests, GUARD_TESTS, [], null, [], () => true, routes).tests).toEqual([
      "loops/runs-bin.test.mjs",
    ]);
    expect(scriptTests([file], tests, GUARD_TESTS, [], null, [], () => true).tests).toEqual([]);
  });

  it("commandRoutes maps each command file to its words, leaving out a ROUTE_FILES entry; commandFiles is its keys", () => {
    const text = [
      "export const routes: Route[] = [",
      '  ts("check", "checks", "loops/checks/check-run.ts", { notices: true }),',
      '  front("job", "dispatch", "loops/dispatch/job.mjs", { help: "lines" }),',
      '  ts("ship", "commands", "loops/checks/check-run.ts"),',
      '  ts("serve", "commands", "loops/commands/arms-checkout.ts"),',
      "];",
    ].join("\n");
    const routes = commandRoutes(text);
    expect(Object.fromEntries(routes)).toEqual({
      "loops/checks/check-run.ts": ["check", "ship"],
      "loops/dispatch/job.mjs": ["job"],
    });
    expect(commandFiles(text)).toEqual([...routes.keys()].sort());
  });

  it("a help-text change naming status selects the front-door tests naming status, not one naming only land", () => {
    const usage = { help: ["status"] };
    expect(scriptTests(["loops/commands/usage.ts"], FRONT, [], [], usage).tests).toEqual([
      "loops/status-bin.test.mjs",
      "loops/status-front.test.mjs",
    ]);
  });
});

describe("the changed browser specs a tier doesn't run (RISA-4445)", () => {
  const spec = "e2e/sign-in.spec.js";
  const tiers = tierData(SAMPLE);

  it("proposes the tier that runs a changed spec, whatever else changed (RISA-4738)", () => {
    const why = `a changed browser check (${spec})`;
    expect(proposeTier(["web/a.js", spec])).toEqual({ tier: "e2e", reason: why });
    // A spec the diff deletes has nothing to run: the rules alone answer.
    expect(proposeTier(["web/a.js", spec], new Map(), [spec]).tier).toBe("test");
    const other = fixture.proposeTier(["app/a.tsx", "e2e/a.spec.mjs"]);
    expect(other).toEqual({ tier: "candidate", reason: "a changed browser check (e2e/a.spec.mjs)" });
    // A helper beside the specs stays the harness's.
    expect(fixture.proposeTier(["e2e/fixtures.mjs"]).tier).toBe("integration");
  });

  it("a trunk sync asks for a brought spec's run only when the branch changed it too", () => {
    expect(syncTier([spec], ["web/a.js"]).tier).toBe("none");
    expect(syncTier([spec], [spec]).tier).toBe("e2e");
  });

  it("names the spec and its check below the suite's tier", () => {
    const files = ["web/a.js", spec];
    expect(tiers.browserNotRun(files, "test")).toEqual([{ file: spec, check: "sign-in" }]);
    expect(tiers.browserNotRun(files, "none")).toEqual([{ file: spec, check: "sign-in" }]);
  });

  it("names none for a diff without a spec, or at a tier that runs the suite", () => {
    expect(proposeTier(["web/a.js"]).tier).toBe("test");
    expect(tiers.browserNotRun(["web/a.js"], "test")).toEqual([]);
    expect(proposeTier([spec, "lock.json"]).tier).toBe("e2e");
    expect(tiers.browserNotRun([spec, "lock.json"], "e2e")).toEqual([]);
    const other = tierData(loadConfig({ path: join(HERE, "fixture-project/risa.json") }));
    expect(other.browserNotRun(["e2e/a.spec.mjs"], "full")).toHaveLength(1);
    expect(other.browserNotRun(["e2e/a.spec.mjs"], "candidate")).toEqual([]);
    expect(other.browserNotRun(["e2e/a.spec.mjs"], "release")).toEqual([]);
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
/** A sample slice; its model mark `model` (a Sonnet slice by default, RISA-2894). */
const slice = (
  /** @type {number} */ n,
  /** @type {string} */ fields,
  files = ["`web/a.js`"],
  model = " · Model: sonnet",
) =>
  `## Slice ${n}: sample\n\nStack: no · Reads: none · Tests: unit${fields}${model}\n\n**Build:** change ${files.join(", ")}.\n\n**Acceptance criteria:**\n\n- Unit test (\`web/z.test.js\`, \`web/y.js\`).\n`;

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

  it("warns on a prose Check, in place of its file count and tracked-path lines, and lets files, commands and none through (RISA-2154)", () => {
    const proseText = "Check is prose, neither test files nor a command: name the test file (or Check: none)";
    const prose = budgetPlan(
      slice(1, " · Blocked by: none · Check: the land and check-tooling test files you touch"),
    );
    const tracked = new Set(["web/a.js"]);
    expect(planBudget(prose).warnings).toEqual([{ slice: 1, text: proseText }]);
    expect(planBudget(prose, { tracked }).warnings).toEqual([{ slice: 1, text: proseText }]);
    const clean = (/** @type {string} */ check, tests = "unit") =>
      planBudget(
        budgetPlan(
          slice(1, ` · Blocked by: none · Check: ${check}`).replace("Tests: unit", `Tests: ${tests}`),
        ),
      ).warnings.filter((w) => w.text === proseText);
    expect(clean("none (docs only)", "none")).toEqual([]);
    expect(clean("web/a.test.js -t name")).toEqual([]);
    expect(clean("`pnpm x && (pnpm y)`")).toEqual([]);
    expect(clean("web/a.test.js")).toEqual([]);
    for (const check of ["risa types link --check", "pytest -q", "go test ./...", "cargo test"]) {
      expect(clean(check)).toEqual([]);
    }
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
    // --plan's error line for it: the draft case's run ("--plan on a draft in no checkout").
    // A Model sonnet plan's exit 0 is planBudget's no errors above and --plan's clean plan.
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

  it("counts only names that are repo files the slice can change (RISA-1452, RISA-1770)", () => {
    const build = (/** @type {string} */ text) => `**Build:** ${text}\n\n**Acceptance criteria:** \`e.mjs\``;
    // Never a file, with no tree.
    expect(
      changedFiles(
        build("Edit `loops/a.mjs`; skip `*.scratch.test.mjs`, `~/.risa/machine.json` and `/etc/x.conf`."),
      ),
    ).toEqual(["loops/a.mjs"]);
    // The tree decides.
    const tracked = new Set(["loops/a.mjs", "vitest.config.mjs"]);
    expect(
      changedFiles(
        build(
          "Edit `loops/a.mjs` and `vitest.config.mjs` to call `lib.sh`, and fail as `loops/land.sh` does.",
        ),
        {
          tracked,
        },
      ),
    ).toEqual(["loops/a.mjs", "vitest.config.mjs"]);
    expect(changedFiles(build("Edit `loops/a.mjs` to source `lib.sh`."))).toEqual(["loops/a.mjs", "lib.sh"]);
    expect(changedFiles(build("Edit `loops/a.mjs` to source `lib.sh`."), { tracked })).toEqual([
      "loops/a.mjs",
    ]);
    expect(changedFiles(build("Edit `loops/a.mjs` and a new `loops/b.mjs`."), { tracked })).toEqual([
      "loops/a.mjs",
      "loops/b.mjs",
    ]);
    // Relative-clause citations.
    expect(changedFiles(build("Edit `loops/a.mjs`, which `loops/c.sh` sources."))).toEqual(["loops/a.mjs"]);
    expect(changedFiles(build("Edit `loops/a.mjs`; `loops/p.test.mjs` already covers it."))).toEqual([
      "loops/a.mjs",
    ]);
  });

  // A prose Check (RISA-2154) is one more of planBudget's warnings ("warns on a prose Check"):
  // this case prints them all.
  it("--plan prints a line per budget warning and how it read the waves, and exits 1; running topics it can't read are one more, named why (RISA-2853)", async () => {
    const dir = tempDir("check-plan-budget-");
    try {
      const file = join(dir, "sample-plan.md");
      writeFileSync(file, overPlan);
      const [r, none] = await Promise.all([
        runAsync("node", [CLI, "--plan", file], { cwd: dir }),
        runAsync("node", [CLI, "--plan", join(dir, "none.md")]),
      ]);
      expect(r.status).toBe(1);
      // Outside a checkout (the plan's and the caller's) the repo's files and the running
      // topics can't be read: a note each, the unread hot files one more to fix.
      const lines = r.stderr.trim().split("\n");
      expect(lines[0]).toMatch(/^note: the budget counted every named file/);
      expect(lines[1]).toMatch(/^note: the running topics' hot files weren't checked/);
      // Why they weren't (RISA-2853): named, no stack; the note is one of the 4 to fix, so a
      // plan clean but for it never says plan ok.
      expect(lines[1]).toContain("not a git repository");
      expect(r.stderr).not.toContain("node:internal");
      expect(lines.slice(2)).toEqual([
        "slice 1: Build changes 6 files (budget: about 4): split it",
        "slice 2: no Check field (its one test file)",
        "slice 4: shares its Check file web/shared.test.js with slice 3 in one wave",
      ]);
      expect(r.stdout).toBe("4 to fix; waves from the slices' Blocked by chains\n");
      expect(none.status).toBe(2);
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

  it("reads a context claim through the map, and a path claim as before (RISA-1908)", () => {
    const map = { contexts: [{ name: "web", modules: ["web/b.js"] }] };
    const claim = [{ topic: "beta", hot: ["context:web"] }];
    const plan = budgetPlan(slice(1, " · Blocked by: none · Check: web/1.test.js", ["`web/b.js`"]));
    const flagged = planRules(plan, { running: claim, map: /** @type {any} */ (map) });
    expect(flagged.map((f) => f.slice)).toEqual([1]);
    expect(flagged[0].text).toContain("names web/b.js, under beta's hot files (web/b.js)");
    expect(planRules(plan, { running: claim, map: null })).toEqual([]);
    expect(planRules(plan, { running: claim })).toEqual([]);
    const path = [{ topic: "beta", hot: ["web/b"] }];
    expect(planRules(plan, { running: path, map: null }).map((f) => f.slice)).toEqual([1]);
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

  it("flags a `vitest -u <file>` command with the right form, and passes the file-first and --update forms (RISA-2844)", () => {
    const runs = (/** @type {string} */ cmd) =>
      budgetPlan(
        slice(1, " · Blocked by: none · Check: web/1.test.js").replace(
          "**Acceptance criteria:**",
          `Refresh its record with \`${cmd}\`.\n\n**Acceptance criteria:**`,
        ),
      );
    expect(planRules(runs("pnpm exec vitest run -u web/1.test.js"))).toEqual([
      {
        slice: 1,
        text: "runs `vitest … -u web/1.test.js`: Vitest reads web/1.test.js as -u's value and updates the whole suite; write `vitest run web/1.test.js --update` (or the file before -u)",
      },
    ]);
    for (const ok of [
      "pnpm exec vitest run web/1.test.js -u",
      "pnpm exec vitest run --update web/1.test.js",
      "pnpm exec vitest run -u --project unit web/1.test.js",
      "vitest run -u <file>",
      "vitest run a.test.js -u && git diff",
      "vitest run a.test.js -u; echo",
      "vitest run a.test.js -u || echo -u x",
    ])
      expect(planRules(runs(ok))).toEqual([]);
  });

  it("refuses an unmarked slice and an Opus one without its proof, and keeps a proved one (RISA-2894)", () => {
    const marked = (/** @type {number} */ n, /** @type {string} */ model) =>
      slice(n, " · Blocked by: none · Check: web/" + n + ".test.js", ["`web/a.js`"], model);
    const plan = budgetPlan(
      [
        marked(1, ""),
        marked(2, " · Model: opus"),
        marked(3, " · Model: opus").replace("Model: opus\n", "Model: opus\nOpus because: it feels big\n"),
        marked(4, " · Model: opus").replace(
          "Model: opus\n",
          "Model: opus\nOpus because: 2, 4: touches `loops/land.mjs`, landing and merges\n",
        ),
        marked(5, " · Model: sonnet"),
        marked(6, " · Model: haiku"),
      ].join("\n"),
    );
    const texts = planRules(plan).map((r) => `${r.slice}: ${r.text.split(" (")[0]}`);
    expect(texts).toEqual([
      "1: no Model field",
      "2: Model: opus with no `Opus because: <test number>: <evidence>`",
      "3: its `Opus because:` line names no test number and evidence: write `Opus because: <test number>: <evidence>`",
    ]);
    // Only --plan's rules carry it: planBudget (anchors, on running plans) doesn't.
    expect(planBudget(plan).errors).toEqual([
      { slice: 6, text: 'Model must be opus or sonnet, not "haiku"' },
    ]);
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
    // A standing topic never closes: After it hides nothing (RISA-1737).
    const standing = [{ ...row("beta", "running", ["loops/"]), flags: ["standing"] }, ...others.slice(1)];
    expect(hotTopics([own, ...standing], "own").map((r) => r.topic)).toEqual(["beta", "gamma"]);
  });

  it("gives a standing topic's clash the wave rule, not an After that never closes (RISA-1737)", () => {
    const plan = budgetPlan(hot);
    const [standing] = planRules(plan, { running: [{ ...running[0], flags: ["standing"] }] });
    expect(standing.slice).toBe(2);
    expect(standing.text).not.toContain("after=");
    expect(standing.text).toContain("in a wave no beta slice edits that file");
    expect(planRules(plan, { running: [{ ...running[0], flags: ["lander"] }] })[0].text).toContain(
      "after=beta",
    );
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

  // Never it.concurrent: nodeModulesCopy's temp dir goes with the test the global
  // onTestFinished picks, which may be the other one, while the door still reads it.
  it("--plan reads the running topics as prd list does: a line each and exit 1, the same through its door under node_modules, where Node strips no types; a clean plan exits 0", async () => {
    // beta runs, gamma doesn't, and sample (the plan's own topic) is never its own blocker.
    const { main, env } = sharedRegistry();
    const file = join(main, "work/plans/sample-plan.md");
    // The clean plan in a folder of its own, its name the same: all three runs go at once.
    const cleanFile = join(main, "work/plans/clean/sample-plan.md");
    mkdirSync(dirname(cleanFile), { recursive: true });
    const run = (script = CLI, plan = file) => runAsync("node", [script, "--plan", plan], { env });

    writeFileSync(file, budgetPlan([noBlock, hot, over].join("\n")));
    writeFileSync(cleanFile, budgetPlan(slice(1, " · Blocked by: none · Check: web/1.test.js")));
    const copy = nodeModulesCopy(["loops/check-plan.mjs", "loops/commands/backlog-front.ts"]);
    const [r, door, clean] = await Promise.all([
      run(),
      run(join(copy, "loops/check-plan.mjs")),
      run(CLI, cleanFile),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toEqual([
      "slice 1: no Blocked by field (`Blocked by: none` when it waits for nothing)",
      "slice 2: names web/hot/h.js, under beta's hot files (web/hot/): wait for a later wave, or, when this topic starts only after beta, give its row after=beta and check again",
      "slice 3: Build changes 5 files (budget: about 4): split it",
    ]);
    expect(r.stdout).toBe("3 to fix; one wave: the slices after the last merged one (none merged)\n");
    expect(door).toEqual(r);

    expect(clean).toMatchObject({
      status: 0,
      stderr: "",
      stdout: "plan ok; waves from the slices' Blocked by chains\n",
    });
  });

  // One run: its slice 1's unknown Model is an error line naming the allowed models
  // (planBudget's "reports an unknown Model …").
  it("--plan on a draft in no checkout reads the running topics from its caller's (RISA-2853, RISA-3292), and names an unknown Model as an error", async () => {
    const { root, main, env } = sharedRegistry();
    const file = join(root, "drafts", "sample-plan.md");
    mkdirSync(dirname(file), { recursive: true });
    const haiku = slice(1, " · Blocked by: none · Check: web/1.test.js", undefined, " · Model: haiku");
    writeFileSync(file, budgetPlan([haiku, hot].join("\n")));
    const r = await runAsync("node", [CLI, "--plan", file], { cwd: main, env });
    expect(r.stderr).not.toContain("weren't checked");
    expect(r.stderr).toContain("slice 2: names web/hot/h.js, under beta's hot files (web/hot/)");
    expect(r.stderr).toMatch(/^error: slice 1: .*opus.*sonnet.*"haiku"/m);
    expect(r.status).toBe(1);
  });
});

describe("sliceWaves on Blocked by chains", () => {
  /** @param {[number, number[]][]} rows */
  const slices = (rows) => rows.map(([n, blockedBy]) => ({ n, blockedBy, given: ["blocked by"] }));
  const waves = (/** @type {[number, number[]][]} */ rows, merged = new Set()) =>
    Object.fromEntries(sliceWaves("", slices(rows), merged).waves);

  it("gives a wide 20-wave plan, each slice blocked by the whole wave before, its waves (RISA-1224)", () => {
    /** @type {[number, number[]][]} */
    const rows = [];
    const width = 4;
    for (let w = 0; w < 20; w++)
      for (let i = 0; i < width; i++)
        rows.push([
          w * width + i + 1,
          w ? Array.from({ length: width }, (_, j) => (w - 1) * width + j + 1) : [],
        ]);
    const got = waves(rows);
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

describe("--plan's Check file rules (RISA-3641, RISA-3654)", () => {
  it("warns on a Check file the repo doesn't track, naming the tracked one of its name", () => {
    const tracked = new Set(["web/a.js", "web/land.test.js", "web/b.test.js"]);
    const plan = budgetPlan(
      [
        slice(1, " · Blocked by: none · Check: web/sub/land.test.js"),
        slice(2, " · Blocked by: none · Check: web/gone.test.js"),
        slice(3, " · Blocked by: none · Check: web/n1.test.js (new)"),
        slice(4, " · Blocked by: none · Check: web/n2.test.js", ["`web/a.js`; adds `web/n2.test.js`"]),
        slice(5, " · Blocked by: none · Check: web/b.test.js"),
        slice(6, " · Blocked by: none · Repo: side · Check: web/side.test.js"),
      ].join("\n"),
    );
    const untracked = (/** @type {{ text: string }[]} */ ws) =>
      ws.filter((w) => w.text.includes("doesn't track"));
    const got = untracked(planBudget(plan, { tracked }).warnings);
    expect(got.map((w) => w.slice)).toEqual([1, 2]);
    expect(got[0].text).toContain("web/sub/land.test.js");
    expect(got[0].text).toContain("(web/land.test.js does)");
    expect(got[1].text).not.toContain(" does)");
    expect(untracked(planBudget(plan).warnings)).toEqual([]);
  });

  it("warns when two slices of one wave both create the same new file (RISA-3722)", () => {
    const tracked = new Set(["web/a.js", "web/1.test.js", "web/2.test.js"]);
    const two = (
      /** @type {string[]} */ a,
      /** @type {string[]} */ b,
      blocked = "none",
      checks = ["web/1.test.js", "web/2.test.js"],
    ) =>
      budgetPlan(
        [
          slice(1, ` · Blocked by: none · Check: ${checks[0]}`, a),
          slice(2, ` · Blocked by: ${blocked} · Check: ${checks[1]}`, b),
        ].join("\n"),
      );
    const creates = (/** @type {string} */ plan, opts = { tracked }) =>
      planBudget(plan, opts).warnings.filter((w) => w.text.startsWith("creates "));
    const adds = ["`web/a.js`; adds `loops/x/new-mod.ts`"];
    const got = creates(two(adds, adds));
    expect(got).toHaveLength(1);
    expect(got[0].slice).toBe(2);
    expect(got[0].text).toMatch(/^creates loops\/x\/new-mod\.ts, which slice 1 also creates/);
    // A later wave, a tracked file edited, or two different new files: no line.
    expect(creates(two(adds, adds, "1"))).toEqual([]);
    expect(creates(two(["`web/a.js`"], ["`web/a.js`"]))).toEqual([]);
    expect(creates(two(adds, ["`web/a.js`; adds `loops/x/other.ts`"]))).toEqual([]);
    // A Check file marked (new) in both: the new-file line beside the shared-Check one.
    const both = two(["`web/a.js`"], ["`web/a.js`"], "none", ["web/n.test.js (new)", "web/n.test.js (new)"]);
    expect(creates(both).map((w) => [w.slice, w.text.split(",")[0]])).toEqual([[2, "creates web/n.test.js"]]);
    expect(planBudget(both, { tracked }).warnings.some((w) => w.text.startsWith("shares its Check"))).toBe(
      true,
    );
    // Without tracked, no new-file line.
    expect(creates(two(adds, adds), {})).toEqual([]);
  });

  it("flags a Check file under a running topic's hot files, whatever the model, once per file", () => {
    const running = [{ topic: "beta", hot: ["web/hot/"] }];
    const hotLines = (/** @type {string} */ s, run = running) =>
      planRules(budgetPlan(s), { running: run }).filter((r) => r.text.includes("hot files"));
    const fields = " · Blocked by: none · Check: web/hot/h.test.js";
    const sonnet = slice(1, fields);
    const opus = slice(
      1,
      fields,
      undefined,
      " · Model: opus\nOpus because: 2: it touches `web/hot/h.test.js`",
    );
    expect(hotLines(sonnet).map((r) => r.text.split(",")[0])).toEqual(["names web/hot/h.test.js"]);
    expect(hotLines(opus)).toHaveLength(1);
    expect(hotLines(slice(1, fields, ["`web/hot/h.test.js`"]))).toHaveLength(1);
    expect(hotLines(sonnet, [])).toEqual([]);
  });
});
