// The cross module (landing/cross.ts): a subproject found by name on this machine, a
// slice's Repo field, a side's names from its own prefixes, the markers, and the
// command line. Two throwaway repos, `home` and `side`, listed in a temp machine
// config named by RISA_MACHINE_CONFIG; none is the machine's own.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import {
  dropMarker,
  markerFor,
  markerPath,
  projectNamed,
  readMarker,
  run,
  sideNames,
  sideRepos,
  sliceRepo,
  writeMarker,
} from "./cross.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./cross.ts", import.meta.url).pathname;
const FIELDS_CLI = new URL("../prompts/slice-fields.mjs", import.meta.url).pathname;

let tmp = "";
let home = "";
let side = "";
/** @type {Record<string, any>} */
let sideConfig = {};
let n = 0;

/** A repo folder at DIR with a risa.json: the fixture's, named NAME, with PREFIXES (and TRUNK). */
const repo = (
  /** @type {string} */ name,
  /** @type {Record<string, string>} */ prefixes = {},
  /** @type {string | undefined} */ trunk = undefined,
) => {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = {
    ...base,
    name,
    branches: {
      ...base.branches,
      ...(trunk ? { trunk } : {}),
      prefixes: { ...base.branches.prefixes, ...prefixes },
    },
  };
  // The fixture's data files are named relative to its folder; none is read here.
  writeFileSync(join(dir, "risa.json"), JSON.stringify(config, null, 2));
  return { dir, config };
};

/** A machine config holding REPOS; an env naming it, without the work variable. */
const machine = (/** @type {unknown[]} */ repos) => {
  const f = join(tmp, `machine-${n++}.json`);
  writeFileSync(f, JSON.stringify({ repos }));
  return { RISA_MACHINE_CONFIG: f, HOME: tmp };
};

beforeAll(() => {
  tmp = realpathSync(tempDir("cross-"));
  home = repo("home").dir;
  const s = repo("side", { prd: "feature/", slice: "task/" }, "develop");
  side = s.dir;
  sideConfig = s.config;
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("projectNamed", () => {
  it("finds a listed repo by its project config's name", () => {
    const env = machine([{ path: home }, { path: side }]);
    const p = projectNamed("side", { env });
    expect(p).toMatchObject({ ok: true, main: side, configPath: join(side, "risa.json") });
    expect(p.ok && p.config.branches.prefixes.prd).toBe("feature/");
  });

  it("refuses a name this machine doesn't list, naming the machine.json line to add", () => {
    const env = machine([{ path: home }]);
    const p = projectNamed("side", { env });
    expect(p.ok).toBe(false);
    expect(!p.ok && p.refusal).toBe(
      `slice: ${env.RISA_MACHINE_CONFIG} lists no repo named "side"; add its main checkout to "repos" there: { "path": "<side's main checkout>", "work": true }`,
    );
  });

  it("refuses with no machine config", () => {
    const p = projectNamed("side", { env: { RISA_MACHINE_CONFIG: join(tmp, "none.json") } });
    expect(!p.ok && p.refusal).toMatch(
      /^slice: no machine config \(.*none\.json\), so no repo named "side" here/,
    );
  });

  it("refuses a repo whose work switch is off, with the switch's own line", () => {
    const env = machine([{ path: home }, { path: side, work: false }]);
    const p = projectNamed("side", { env, who: "slice" });
    expect(!p.ok && p.refusal).toBe(
      `slice: the work switch is off ("work": false for ${side} in ${env.RISA_MACHINE_CONFIG}); RISA_WORK_SELF=1 turns it on for one shell or session`,
    );
  });
});

const plan = `# Plan

## Slice 1: At home

Stack: no · Reads: none · Tests: unit

## Slice 2: In the side

Stack: no · Reads: none · Tests: unit · Repo: side

## Slice 3: In the side again

Stack: no · Reads: none · Tests: unit · Model: sonnet · Repo: side

## Slice 4: Elsewhere

Stack: no · Reads: none · Tests: unit · Repo: other-1
`;

describe("the Repo field", () => {
  it("is read from a slice's fields line, and null when absent", () => {
    expect(sliceRepo(plan, 2)).toBe("side");
    expect(sliceRepo(plan, 1)).toBeNull();
    expect(sideRepos(plan)).toEqual(["side", "other-1"]);
  });

  it("prints with --get repo, and in the default output only when set", () => {
    const get = (/** @type {string} */ k) =>
      spawnSync("node", [FIELDS_CLI, k, "--get", "repo"], { input: plan, encoding: "utf8" });
    expect([get("2").status, get("2").stdout]).toEqual([0, "side\n"]);
    expect([get("1").status, get("1").stdout]).toEqual([0, "\n"]);
    const all = spawnSync("node", [FIELDS_CLI, "3"], { input: plan, encoding: "utf8" });
    expect(all.stdout).toBe("Stack: no\nReads: none\nTests: unit\nModel: sonnet\nRepo: side\n");
  });

  it("refuses a Repo that isn't a project's name", () => {
    const bad = plan.replace("Repo: other-1", "Repo: Side!");
    const r = spawnSync("node", [FIELDS_CLI, "4", "--get", "repo"], { input: bad, encoding: "utf8" });
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toBe(
      'error: slice 4: Repo must be a project\'s name (lowercase letters, digits and -), not "Side!"\n',
    );
    expect(() => sliceRepo(bad, 4)).toThrow(/Repo must be a project's name/);
    expect(run(["repo", "4"], { stdin: () => bad }).code).toBe(1);
  });

  it("leaves a plan without Repo printing exactly today's output", () => {
    const r = spawnSync("node", [FIELDS_CLI, "1"], { input: plan, encoding: "utf8" });
    expect([r.status, r.stdout, r.stderr]).toEqual([
      0,
      "Stack: no\nReads: none\nTests: unit\nModel: opus\n",
      "",
    ]);
  });
});

describe("sideNames", () => {
  it("names the side's topic, worktrees, branches and trunk from its own config", () => {
    const names = sideNames("home", "t", sideConfig);
    expect([names.topic, names.worktree, names.prd]).toEqual(["home-t", ".loops/home-t", "feature/home-t"]);
    expect(names.trunk).toBe("develop");
    expect([names.slice(3), names.sliceWorktree(3)]).toEqual(["task/home-t/3", ".loops/home-t-3"]);
  });
});

describe("markers", () => {
  it("is read back by its topic and by its branch, and gone after dropMarker", () => {
    const file = writeMarker(side, { home: "home", homeMain: home, topic: "m" });
    expect(file).toBe(markerPath(side, "home-m"));
    expect(file).toBe(join(side, ".loops", ".cross", "home-m.json"));
    const want = { home: "home", homeMain: home, topic: "m" };
    expect(readMarker(side, "home-m")).toEqual(want);
    expect(markerFor(side, "feature/home-m")).toEqual(want);
    expect(markerFor(side, "task/home-m/2", sideConfig)).toEqual(want);
    expect(markerFor(side, "feature/other")).toBeNull();
    expect(markerFor(side, "main")).toBeNull();
    expect(dropMarker(side, "home-m")).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(readMarker(side, "home-m")).toBeNull();
    expect(dropMarker(side, "home-m")).toBe(false);
  });
});

describe("the command line", () => {
  const cli = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env, input = "") =>
    spawnSync("node", [CLI, ...args], {
      input,
      encoding: "utf8",
      env: { ...process.env, RISA_WORK_SELF: "", ...env },
    });

  it("prints key=value lines for a project and a side's names", () => {
    const env = machine([{ path: home }, { path: side }]);
    const p = cli(["project", "side"], env);
    expect([p.status, p.stdout, p.stderr]).toEqual([
      0,
      `main=${side}\nconfig=${join(side, "risa.json")}\n`,
      "",
    ]);
    const names = cli(["names", "home", "t", "--main", side, "--slice", "3"], env);
    expect(names.stdout).toBe(
      [
        "topic=home-t",
        `worktree=${side}/.loops/home-t`,
        "prd=feature/home-t",
        "trunk=develop",
        "slice=task/home-t/3",
        `sliceWorktree=${side}/.loops/home-t-3`,
        "",
      ].join("\n"),
    );
  });

  it("exits 1 with the refusal on stderr", () => {
    const env = machine([{ path: home }]);
    const p = cli(["project", "side"], env);
    expect([p.status, p.stdout]).toEqual([1, ""]);
    expect(p.stderr).toMatch(/^slice: .* lists no repo named "side"/);
  });

  it("reads the plan on stdin for repo and repos", () => {
    expect(cli(["repo", "2"], {}, plan).stdout).toBe("side\n");
    expect(cli(["repo", "1"], {}, plan).stdout).toBe("\n");
    expect(cli(["repos"], {}, plan).stdout).toBe("side\nother-1\n");
  });

  it("marks, reads and unmarks a side", () => {
    const mark = cli(["mark", "home", "c", "--main", side, "--home-main", home], {});
    expect([mark.status, mark.stdout]).toEqual([0, `marker=${join(side, ".loops/.cross/home-c.json")}\n`]);
    const want = `home=home\nhomeMain=${home}\ntopic=c\n`;
    expect(cli(["marker", "--main", side, "--topic", "home-c"], {}).stdout).toBe(want);
    expect(cli(["marker", "--main", side, "--branch", "task/home-c/1"], {}).stdout).toBe(want);
    expect(cli(["unmark", "home", "c", "--main", side], {}).status).toBe(0);
    const gone = cli(["marker", "--main", side, "--topic", "home-c"], {});
    expect([gone.status, gone.stdout]).toEqual([1, ""]);
  });

  it("exits 2 on a usage error", () => {
    expect(run(["names", "home"]).code).toBe(2);
    expect(run([]).code).toBe(2);
  });
});
