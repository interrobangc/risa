// The core's tier data reader, on a sample project's data: what it answers, and
// every shape it refuses.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeModulesCopy } from "../loops/test-support/node-modules-copy.ts";
import { removeTemp, runGroup, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, describe, expect, it } from "vitest";

import { CONFIG_NAME, configPath, loadConfig } from "../loops/config/config.ts";
import * as timeGate from "../loops/time-gate.mjs";
import * as tierDataModule from "./tier-data.mjs";
import { TierDataError, measureForMode, tierData, tierDataProblems, tiersFrom } from "./tier-data.mjs";

const HERE = new URL(".", import.meta.url).pathname;
/** This repo's config, whose tier data path a test points at a broken file. */
const FIXTURE_CONFIG = configPath();
/** The fixture project: today's names, its own tier data. */
const FIXTURE_PROJECT = fileURLToPath(new URL("../loops/fixture-project/risa.json", import.meta.url));

/** A sample project's tiers: three, other names, another ref prefix. */
const SAMPLE = {
  tiers: ["lint", "tests", "e2e"],
  jobs: { lint: ["lint"], tests: ["tests-1", "tests-2"], e2e: ["e2e"] },
  fileGroups: [
    { group: "e2e", pattern: "e2e/*.spec.ts", tier: "e2e" },
    { group: "slow", pattern: "*.slow.test.js", tier: "tests" },
    { group: "fast", pattern: "*", tier: "tests" },
  ],
  narrowedTiers: ["tests"],
  browserCheck: "e2e/*.spec.ts",
  narrowedFile: ".narrowed.json",
  forcedFlakeFile: ".ci/flake.json",
  refPrefix: "runs/ci/",
};

const changed = (/** @type {(d: any) => void} */ change) => {
  const d = structuredClone(SAMPLE);
  change(d);
  return d;
};

describe("tiersFrom", () => {
  const t = tiersFrom(SAMPLE);

  it("gives the tiers, their jobs and the marker files", () => {
    expect(t.TIERS).toEqual(["lint", "tests", "e2e"]);
    expect(t.TIER_JOBS.tests).toEqual(["tests-1", "tests-2"]);
    expect(t.isTier("tests")).toBe(true);
    expect(t.isTier("unit")).toBe(false);
    expect(t.NARROWED_FILE).toBe(".narrowed.json");
    expect(t.FORCED_FLAKE_FILE).toBe(".ci/flake.json");
  });

  it("runs a tier's jobs and every lower tier's", () => {
    expect(t.jobsFor("lint")).toEqual({ jobs: ["lint"], ranTier: "lint" });
    expect(t.jobsFor("e2e").jobs).toEqual(["lint", "tests-1", "tests-2", "e2e"]);
    expect(() => t.jobsFor("nope")).toThrow('unknown tier "nope" (lint, tests, e2e)');
  });

  it("puts a file in its first matching group, `*` crossing folders", () => {
    expect(t.fileGroup("e2e/sign-in.spec.ts")).toBe("e2e");
    expect(t.fileGroup("e2e/deep/x.spec.ts")).toBe("e2e");
    expect(t.fileGroup("lib/a/b.slow.test.js")).toBe("slow");
    expect(t.fileGroup("lib/a.test.js")).toBe("fast");
    expect(t.fileTier("e2e/x.spec.ts")).toBe("e2e");
    expect(t.fileTier("x.slow.test.js")).toBe("tests");
    // A pattern's dots are dots, not any character.
    expect(t.fileGroup("x.slowXtest.js")).toBe("fast");
  });

  it("puts a file name with a newline in a group too, never a TypeError", () => {
    expect(t.fileGroup("lib/a\nb.test.js")).toBe("fast");
    expect(t.fileGroup("lib/a\nb.slow.test.js")).toBe("slow");
    expect(t.fileTier("lib/a\nb.test.js")).toBe("tests");
  });

  it("names a browser check's spec and knows one", () => {
    expect(t.browserCheckFile("sign-in")).toBe("e2e/sign-in.spec.ts");
    expect(t.isBrowserCheckFile("e2e/sign-in.spec.ts")).toBe(true);
    expect(t.isBrowserCheckFile("e2e/sign-in.ts")).toBe(false);
    expect(t.isBrowserCheckFile("lib/e2e/x.spec.ts")).toBe(false);
  });

  it("starts a narrowed run's first job of each narrowed tier its files need", () => {
    expect(t.narrowedJobs(["a.test.js", "b.slow.test.js"])).toEqual(["tests-1"]);
    expect(t.narrowedJobs(["e2e/x.spec.ts"])).toEqual([]);
    expect(t.narrowedJobs([])).toEqual([]);
  });

  it("builds and reads a CI ref with the data's prefix", () => {
    expect(t.ciRefName("tests", "refs/heads/slice/t/2")).toBe("runs/ci/tests/slice-t-2");
    expect(() => t.ciRefName("nope", "x")).toThrow(/unknown tier/);
    expect(() => t.ciRefName("tests", "refs/heads/")).toThrow(/branch name/);
    expect(t.parseCiRef("runs/ci/tests/slice-t-2")).toEqual({ tier: "tests", name: "slice-t-2" });
    expect(t.parseCiRef("refs/heads/runs/ci/e2e/a/b")).toEqual({ tier: "e2e", name: "a/b" });
    expect(t.parseCiRef("runs/ci/nope/x")).toBeNull();
    expect(t.parseCiRef("ci/tests/x")).toBeNull();
    expect(t.parseCiRef("runsXci/tests/x")).toBeNull();
  });

  it("gives the time gates, their defaults when the data has none", () => {
    expect(t.GATES.quietLoadPerCore).toBe(1);
    expect(t.GATES.measures.unit).toEqual({ aim: 300, cutoff: 360, armed: false });
    const g = tiersFrom({ ...SAMPLE, gates: { measures: { unit: { armed: true } } } }).GATES;
    expect(g.measures.unit).toEqual({ aim: 300, cutoff: 360, armed: true });
    expect(g.measures.quick.armed).toBe(false);
  });

  it("loads a project's own measure with its limits, listed after the built-ins", () => {
    const g = tiersFrom({
      ...SAMPLE,
      gates: { measures: { e2e: { aim: 100, cutoff: 120, armed: true } } },
    }).GATES;
    expect(g.measures.e2e).toEqual({ aim: 100, cutoff: 120, armed: true });
    expect(Object.keys(g.measures)).toEqual(["unit", "components", "quick", "e2e"]);
    expect(g.local).toBe("quick");
  });

  it("fills what a measure leaves out from gates.defaults, a built-in left out too", () => {
    const g = tiersFrom({
      ...SAMPLE,
      gates: { defaults: { aim: 200, cutoff: 250 }, measures: { e2e: { armed: true } } },
    }).GATES;
    expect(g.measures.e2e).toEqual({ aim: 200, cutoff: 250, armed: true });
    expect(g.measures.unit).toEqual({ aim: 200, cutoff: 250, armed: false });
    const armed = tiersFrom({ ...SAMPLE, gates: { defaults: { armed: true } } }).GATES;
    expect(armed.measures.quick).toEqual({ aim: 300, cutoff: 360, armed: true });
  });

  it("takes the local measure from gates.local, with its modes", () => {
    const g = tiersFrom({
      ...SAMPLE,
      gates: { local: "e2e", measures: { e2e: { modes: ["quick", "e2e-local"] } } },
    }).GATES;
    expect(g.local).toBe("e2e");
    expect(g.localModes).toEqual(["quick", "e2e-local"]);
    expect(measureForMode(g, "e2e-local")).toBe("e2e");
    expect(measureForMode(g, "quick")).toBe("e2e");
    expect(measureForMode(g, "slice")).toBeNull();
    // A built-in named local, no modes given: the default modes.
    const unit = tiersFrom({ ...SAMPLE, gates: { local: "unit" } }).GATES;
    expect(measureForMode(unit, "slice")).toBe("unit");
  });

  it("loads data with no defaults or local as before", () => {
    const g = tiersFrom({ ...SAMPLE, gates: { measures: { quick: { aim: 100, modes: ["slice"] } } } }).GATES;
    expect(g).toEqual({
      quietLoadPerCore: 1,
      measures: {
        unit: { aim: 300, cutoff: 360, armed: false },
        components: { aim: 300, cutoff: 360, armed: false },
        quick: { aim: 100, cutoff: 360, armed: false },
      },
      local: "quick",
      localModes: ["slice"],
    });
    expect(measureForMode(g, "slice")).toBe("quick");
  });

  it("gives the tooling tier the data names, null when it names none", () => {
    expect(t.TOOLING_TIER).toBeNull();
    expect(tiersFrom({ ...SAMPLE, toolingTier: "tests" }).TOOLING_TIER).toBe("tests");
  });

  it("gives the pin tier the data names, null when it names none (RISA-2889)", () => {
    expect(t.PIN_TIER).toBeNull();
    expect(tiersFrom({ ...SAMPLE, pinTier: "tests" }).PIN_TIER).toBe("tests");
  });

  it("gives the static tier the data names, null when it names none (RISA-5774)", () => {
    expect(t.STATIC_TIER).toBeNull();
    expect(tiersFrom({ ...SAMPLE, staticTier: "tests" }).STATIC_TIER).toBe("tests");
  });

  it("gives the wave tier the data names, null when it names none", () => {
    expect(t.WAVE_TIER).toBeNull();
    expect(tiersFrom({ ...SAMPLE, waveTier: "tests" }).WAVE_TIER).toBe("tests");
    const comps = tiersFrom({
      ...SAMPLE,
      tiers: ["unit", "components", "full"],
      jobs: { unit: ["u"], components: ["c"], full: ["f"] },
      fileGroups: [{ group: "all", pattern: "*", tier: "unit" }],
      narrowedTiers: ["unit"],
      waveTier: "components",
    });
    expect(comps.WAVE_TIER).toBe("components");
    expect(comps.TRUNK_TIER).toBe("unit");
  });

  it("can't be changed by its callers", () => {
    expect(() => /** @type {any} */ (t.TIERS).push("x")).toThrow();
    expect(() => /** @type {any} */ (t.TIER_JOBS.lint).push("x")).toThrow();
  });
});

describe("tierDataProblems", () => {
  it("passes the sample", () => expect(tierDataProblems(SAMPLE)).toEqual([]));

  it.each([
    ["a missing key", (d) => delete d.refPrefix, "refPrefix: missing"],
    ["an unknown key", (d) => (d.extra = 1), "extra: unknown key"],
    ["repeated tiers", (d) => (d.tiers = ["a", "a"]), "tiers: must be a list of names"],
    ["a tier with no jobs", (d) => delete d.jobs.e2e, "jobs.e2e: missing"],
    ["jobs for no tier", (d) => (d.jobs.other = ["x"]), "jobs.other: not a tier"],
    ["an empty job list", (d) => (d.jobs.lint = []), "jobs.lint: must be a list of job names"],
    ["a group's unknown tier", (d) => (d.fileGroups[0].tier = "x"), "fileGroups.0.tier: not a tier"],
    ["a group's extra key", (d) => (d.fileGroups[1].why = "x"), "fileGroups.1.why: unknown key"],
    [
      "a group with no pattern",
      (d) => delete d.fileGroups[1].pattern,
      "fileGroups.1.pattern: must be a pattern",
    ],
    ["no catch-all group", (d) => d.fileGroups.pop(), "the last group must match every file"],
    ["a narrowed tier that isn't one", (d) => (d.narrowedTiers = ["x"]), "narrowedTiers: x is not a tier"],
    [
      "a check path with no `*`",
      (d) => (d.browserCheck = "e2e/x.ts"),
      "browserCheck: must be a path with one `*`",
    ],
    ["a marker with a `*`", (d) => (d.narrowedFile = "*.json"), "narrowedFile: must be a path"],
    ["a wave tier the data doesn't list", (d) => (d.waveTier = "full"), "waveTier: must be one of the tiers"],
    ["a wave tier that isn't a name", (d) => (d.waveTier = 2), "waveTier: must be one of the tiers"],
    ["the none tier as a wave tier", (d) => (d.waveTier = "none"), "waveTier: must be one of the tiers"],
    [
      "a tooling tier the data doesn't list",
      (d) => (d.toolingTier = "nope"),
      "toolingTier: must be one of the tiers",
    ],
    ["a pin tier the data doesn't list", (d) => (d.pinTier = "nope"), "pinTier: must be one of the tiers"],
    [
      "a static tier the data doesn't list",
      (d) => (d.staticTier = "nope"),
      "staticTier: must be one of the tiers",
    ],
    ["a prefix with no slash", (d) => (d.refPrefix = "ci"), "refPrefix: must be a ref prefix"],
    [
      "a gate's aim above its cutoff",
      (d) => (d.gates = { measures: { unit: { aim: 400, cutoff: 300 } } }),
      "gates.measures.unit.aim: 400 s is above its cutoff (300 s)",
    ],
    [
      "a gate whose name isn't one",
      (d) => (d.gates = { measures: { "a b": {} } }),
      "gates.measures.a b: not a measure name",
    ],
    [
      "a named measure's unknown key",
      (d) => (d.gates = { measures: { e2e: { limit: 1 } } }),
      "gates.measures.e2e.limit: unknown key",
    ],
    [
      "defaults with the aim above the cutoff",
      (d) => (d.gates = { defaults: { aim: 300, cutoff: 200 } }),
      "gates.defaults.aim: 300 s is above its cutoff (200 s)",
    ],
    [
      "a measure's aim above the defaults' cutoff",
      (d) => (d.gates = { defaults: { aim: 200, cutoff: 250 }, measures: { unit: { aim: 260 } } }),
      "gates.measures.unit.aim: 260 s is above its cutoff (250 s)",
    ],
    [
      "a default that isn't a limit",
      (d) => (d.gates = { defaults: { limit: 1 } }),
      "gates.defaults.limit: unknown key",
    ],
    [
      "modes in the defaults",
      (d) => (d.gates = { defaults: { modes: ["quick"] } }),
      "gates.defaults.modes: unknown key",
    ],
    [
      "a local measure the data doesn't know",
      (d) => (d.gates = { local: "e2e" }),
      "gates.local: must name a measure (unit, components, quick)",
    ],
    [
      "a local measure that isn't a name",
      (d) => (d.gates = { local: 1 }),
      "gates.local: must name a measure",
    ],
    [
      "modes on a measure that isn't local",
      (d) => (d.gates = { local: "e2e", measures: { e2e: {}, quick: { modes: ["quick"] } } }),
      "gates.measures.quick.modes: only the local measure (e2e) has modes",
    ],
  ])("refuses %s", (_what, change, problem) => {
    const problems = tierDataProblems(changed(change));
    expect(problems.join("\n")).toContain(problem);
    expect(problems).toHaveLength(1);
  });

  it("refuses what isn't one object", () => {
    expect(tierDataProblems([])).toEqual(["the file must hold one JSON object"]);
    expect(tierDataProblems(null)).toEqual(["the file must hold one JSON object"]);
  });

  it("throws every problem at once, each naming the file", () => {
    const bad = changed((d) => (delete d.jobs, (d.refPrefix = "x")));
    expect(() => tiersFrom(bad, "t.json")).toThrow(TierDataError);
    expect(() => tiersFrom(bad, "t.json")).toThrow("t.json: jobs: missing\nt.json: refPrefix: must be");
  });
});

describe("tierDataOrExit", () => {
  it("gives a command one line and exit 2 for a broken tier file when it first reads it, never a stack", () => {
    const root = tempDir("tier-data-exit-");
    try {
      writeFileSync(join(root, "broken.json"), JSON.stringify({ ...SAMPLE, tiers: [] }));
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      config.paths = { ...config.paths, tierData: "broken.json" };
      writeFileSync(join(root, CONFIG_NAME), JSON.stringify(config));
      const node = (/** @type {string} */ code) =>
        spawnSync("node", ["--input-type=module", "-e", code], {
          encoding: "utf8",
          env: { ...process.env, RISA_CONFIG: join(root, CONFIG_NAME) },
        });
      const at = JSON.stringify(HERE + "ci-args.mjs");
      // The CI modules read the tier data when first used, not at import.
      expect(node(`await import(${at})`)).toMatchObject({ status: 0, stderr: "" });
      const r = node(`const m = await import(${at}); m.parseRunArgs(["unit"]);`);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/^ci: .*broken\.json: tiers: must be a list/);
      expect(r.stderr).not.toMatch(/\n\s+at /);
    } finally {
      removeTemp(root);
    }
  });
});

describe("tierData", () => {
  const root = tempDir("tier-data-");
  afterAll(() => removeTemp(root));

  it("reads the file the config names, from the config's root, once", () => {
    writeFileSync(join(root, "sample.json"), JSON.stringify(SAMPLE));
    const project = { config: { paths: { tierData: "sample.json" } }, root };
    const t = tierData(project);
    expect(t.TIERS).toEqual(SAMPLE.tiers);
    writeFileSync(join(root, "sample.json"), "not json");
    expect(tierData(project)).toBe(t);
  });

  it("says so when the config names none, or the file doesn't read", () => {
    expect(() => tierData({ config: { paths: {} }, root })).toThrow(/sets no paths\.tierData/);
    expect(() => tierData({ config: { paths: { tierData: "none.json" } }, root })).toThrow(
      /none\.json: can't read the tier data/,
    );
    writeFileSync(join(root, "bad.json"), JSON.stringify({ ...SAMPLE, tiers: [] }));
    expect(() => tierData({ config: { paths: { tierData: "bad.json" } }, root })).toThrow(
      /bad\.json: tiers: must be a list/,
    );
  });

  it("reads the fixture project's, through its config", () => {
    // The configured project's own tier data is the project-data check's.
    const fixture = tierData(loadConfig({ path: FIXTURE_PROJECT }));
    expect(fixture.TIERS.length).toBeGreaterThan(0);
    // Its gates: the three measures, each with its aim under its cutoff.
    const { measures } = fixture.GATES;
    expect(Object.keys(measures)).toEqual(["unit", "components", "quick"]);
    for (const m of Object.values(measures)) expect(m.aim).toBeLessThanOrEqual(m.cutoff);
  });
});

describe("the gates' part (RISA-1915)", () => {
  it("is the time gate's own, re-exported", () => {
    for (const name of [
      "MEASURES",
      "LOCAL_MEASURE",
      "DEFAULT_LIMITS",
      "DEFAULT_QUIET_LOAD_PER_CORE",
      "DEFAULT_LOCAL_MODES",
      "gatesProblems",
      "gatesFrom",
      "measureForMode",
    ])
      expect(tierDataModule[name], name).toBe(timeGate[name]);
  });

  it("leaves tierData().GATES as it was", () => {
    const { GATES } = tierData(loadConfig({ path: FIXTURE_PROJECT }));
    const limits = { aim: 300, cutoff: 360 };
    expect(GATES).toEqual({
      quietLoadPerCore: 1,
      measures: {
        unit: { ...limits, armed: true },
        components: { ...limits, armed: false },
        quick: { ...limits, armed: false },
      },
      local: "quick",
      localModes: ["quick", "slice"],
    });
  });
});

// mjs-to-ts: under node_modules Node strips no types, so a door that loads no hook fails only there.
describe("the tier reader from a project's node_modules", () => {
  it("gives ciTiers as from the repo", () => {
    const copy = nodeModulesCopy(["ci/tier-data.mjs"]);
    const run = (/** @type {string} */ specifier) => {
      const code = `const { ciTiers } = await import(${JSON.stringify(specifier)});
console.log(JSON.stringify(ciTiers()));`;
      const r = runGroup("node", ["--input-type=module", "-e", code], {
        cwd: join(copy, "../.."),
        encoding: "utf8",
        env: { ...process.env, RISA_CONFIG: FIXTURE_PROJECT },
      });
      return [r.status, r.stdout, r.stderr];
    };
    const direct = run(new URL("./tier-data.mjs", import.meta.url).href);
    expect([direct[0], direct[2]]).toEqual([0, ""]);
    expect(direct[1]).toContain('"TIERS":[');
    expect(run("risa/ci/tier-data.mjs")).toEqual(direct);
  });
});
