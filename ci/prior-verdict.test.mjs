// prior-verdict.mjs on a temp git repo: which commits' verdicts hold for a tree (the
// commit, a same-tree parent), which verdicts pass, what a carried verdict names, and
// that the entry falls back to the suite (found=false, exit 0) on anything else. git is
// real; gh is a fake serving `run list` and `run download` from verdict.fixtures.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { gitInit } from "../loops/test-support/git-init.mjs";
import { sampleFoldersConfig } from "../loops/test-support/config-fixture.mjs";
import { carryVerdict, priorVerdict, recordPrior } from "./prior-verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "verdict.fixtures");
const ENTRY = join(HERE, "prior-verdict.mjs");

const gitEnv = () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.test",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.test",
  };
};

const ROOT = tempDir("prior-verdict-");
const REPO = join(ROOT, "repo");
afterAll(() => removeTemp(ROOT));

const run = (/** @type {string[]} */ args) => {
  const r = spawnSync("git", args, { cwd: REPO, encoding: "utf8", env: gitEnv() });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (/** @type {string[]} */ ...commands) => {
  let out = "";
  for (const args of commands) {
    const r = run(args);
    if (!r.ok) throw new Error(`git ${args.join(" ")} failed`);
    out = r.out;
  }
  return out;
};
const commit = (/** @type {string} */ file, /** @type {string} */ text) => {
  writeFileSync(join(REPO, file), text);
  git(["add", file], ["commit", "-q", "-m", `edit ${file}`]);
  return git(["rev-parse", "HEAD"]);
};

/**
 * The commits: base on main; `feat` (one commit, from base) merged with --no-ff into an
 * unmoved main (synced: its tree is feat's); `side` (from base) merged after main moved
 * on (moved: its tree is neither parent's).
 */
const c = { base: "", feat: "", synced: "", main: "", side: "", moved: "" };

beforeAll(() => {
  mkdirSync(REPO, { recursive: true });
  gitInit(["-q", "-b", "main", REPO], { env: gitEnv() });
  c.base = commit("a.txt", "a\n");
  git(["checkout", "-q", "-b", "feat"]);
  c.feat = commit("b.txt", "b\n");
  git(["checkout", "-q", "main"], ["merge", "-q", "--no-ff", "-m", "land feat", "feat"]);
  c.synced = git(["rev-parse", "HEAD"]);
  git(["checkout", "-q", "-b", "side"]);
  c.side = commit("c.txt", "c\n");
  git(["checkout", "-q", "main"]);
  c.main = commit("d.txt", "d\n");
  git(["merge", "-q", "--no-ff", "-m", "land side", "side"]);
  c.moved = git(["rev-parse", "HEAD"]);
});

/** @type {{ sha: string, branch: string, verdict: any }[]} */ let runs;
let listFails = false;

/** A verdict fixture, named for SHA, with PATCH over it. */
const fixture = (/** @type {string} */ name, /** @type {string} */ sha, /** @type {any} */ patch = {}) => ({
  ...JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")),
  commit: sha,
  target: sha,
  ...patch,
});
const green = (/** @type {string} */ sha, runId = "41") =>
  fixture("candidate-green", sha, { runId, tier: "unit", ranTier: "unit" });

beforeEach(() => {
  runs = [];
  listFails = false;
});

const io = () => ({
  git: run,
  gh(/** @type {string[]} */ args) {
    if (args[0] === "run" && args[1] === "list") {
      if (listFails) return { ok: false, out: "" };
      const sha = args[args.indexOf("--commit") + 1];
      const out = runs
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => r.sha === sha)
        .map(({ r, i }) => ({
          databaseId: i + 1,
          headSha: r.sha,
          headBranch: r.branch,
          status: "completed",
          conclusion: "success",
          createdAt: `2026-11-30T10:00:${String(i).padStart(2, "0")}Z`,
          workflowName: "CI",
        }));
      return { ok: true, out: JSON.stringify(out) };
    }
    if (args[0] === "run" && args[1] === "download") {
      const r = runs[Number(args[2]) - 1];
      if (!r) return { ok: false, out: "" };
      writeFileSync(join(args[args.indexOf("--dir") + 1], "verdict.json"), JSON.stringify(r.verdict));
      return { ok: true, out: "" };
    }
    return { ok: false, out: "" };
  },
  sleep: async () => {},
  now: () => 0,
  log: () => {},
  pollMs: 1,
});

describe("priorVerdict", () => {
  it("finds a synced --no-ff merge's verdict on its same-tree second parent, and carries it", () => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: green(c.feat) }];
    const found = priorVerdict({ sha: c.synced, tier: "unit" }, io());
    expect(found?.from).toBe(c.feat);
    expect(found?.verdict.commit).toBe(c.feat);
    expect(found?.run?.headSha).toBe(c.feat);
    const carried = carryVerdict(/** @type {any} */ (found), { commit: c.synced, runId: "99" });
    expect(carried).toMatchObject({
      version: 1,
      kind: "green",
      commit: c.synced,
      target: c.synced,
      runId: "99",
      carriedFrom: { commit: c.feat, runId: "41" },
    });
  });

  it("finds nothing for a merge whose tree matches neither parent, though a parent is green", () => {
    runs = [
      { sha: c.side, branch: "ci/unit/slice-t-2", verdict: green(c.side) },
      { sha: c.main, branch: "ci/unit/main", verdict: green(c.main) },
    ];
    expect(priorVerdict({ sha: c.moved, tier: "unit" }, io())).toEqual({
      verdict: null,
      run: null,
      from: null,
    });
  });

  it.each([
    ["a file verdict", () => fixture("dev-named-failure", c.feat)],
    ["a narrowed run", () => ({ ...green(c.feat), narrowed: true })],
    [
      "a flake with a brake entry",
      () => ({
        ...green(c.feat),
        kind: "flake",
        flaky: [{ job: "unit-1", file: "web/a.test.ts", name: "one", brake: true }],
      }),
    ],
  ])("finds nothing when the same-tree parent's only verdict is %s", (_, verdict) => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: verdict() }];
    expect(priorVerdict({ sha: c.synced, tier: "unit" }, io())).toEqual({
      verdict: null,
      run: null,
      from: null,
    });
  });

  it("finds the commit's own green ci/ run (a fast-forward)", () => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: green(c.feat) }];
    expect(priorVerdict({ sha: c.feat, tier: "unit" }, io())?.from).toBe(c.feat);
  });

  it("is null when gh run list fails", () => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: green(c.feat) }];
    listFails = true;
    expect(priorVerdict({ sha: c.synced, tier: "unit" }, io())).toBeNull();
  });
});

describe("recordPrior", () => {
  const out = (/** @type {string} */ name) => {
    const dir = mkdtempSync(join(ROOT, `${name}-`));
    return { dir, verdict: join(dir, "verdict.json"), output: join(dir, "github-output") };
  };

  it("writes the carried verdict, then found=true", () => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: green(c.feat) }];
    const o = out("found");
    const r = recordPrior(
      { VERDICT_COMMIT: c.synced, VERDICT_RUN_ID: "99", VERDICT_OUT: o.verdict, GITHUB_OUTPUT: o.output },
      io(),
    );
    expect(r.found).toBe(true);
    expect(r.line).toMatch(
      new RegExp(`^prior verdict: green · \\w+ · carried from ${c.feat.slice(0, 8)} \\(run 41\\)$`),
    );
    expect(readFileSync(o.output, "utf8")).toBe("found=true\n");
    expect(JSON.parse(readFileSync(o.verdict, "utf8"))).toMatchObject({
      commit: c.synced,
      runId: "99",
      carriedFrom: { commit: c.feat, runId: "41" },
    });
  });

  it("gives found=false when the verdict file can't be written (a path under a file)", () => {
    runs = [{ sha: c.feat, branch: "ci/unit/slice-t-1", verdict: green(c.feat) }];
    const o = out("unwritable");
    writeFileSync(join(o.dir, "file"), "");
    const r = recordPrior(
      {
        VERDICT_COMMIT: c.synced,
        VERDICT_RUN_ID: "99",
        VERDICT_OUT: join(o.dir, "file", "verdict.json"),
        GITHUB_OUTPUT: o.output,
      },
      io(),
    );
    expect(r.found).toBe(false);
    expect(r.line).toMatch(/; running the suite$/);
    expect(readFileSync(o.output, "utf8")).toBe("found=false\n");
  });

  it("names why it runs the suite", () => {
    const o = out("none");
    expect(recordPrior({ VERDICT_COMMIT: c.moved, GITHUB_OUTPUT: o.output }, io()).line).toBe(
      "prior verdict: no passing verdict for this tree; running the suite",
    );
    listFails = true;
    expect(recordPrior({ VERDICT_COMMIT: c.moved, GITHUB_OUTPUT: o.output }, io()).line).toBe(
      "prior verdict: GitHub unreadable; running the suite",
    );
    expect(readFileSync(o.output, "utf8")).toBe("found=false\nfound=false\n");
  });
});

describe("the entry", () => {
  const BIN = join(ROOT, "bin");
  beforeAll(() => {
    mkdirSync(BIN, { recursive: true });
    writeFileSync(join(BIN, "gh"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(BIN, "gh"), 0o755);
  });

  /** Runs the entry from the repo with CONFIG and a failing gh. */
  const entry = (/** @type {string} */ config) => {
    const dir = mkdtempSync(join(ROOT, "entry-"));
    const o = { verdict: join(dir, "verdict.json"), output: join(dir, "github-output") };
    const r = spawnSync(process.execPath, [ENTRY], {
      cwd: REPO,
      encoding: "utf8",
      env: {
        ...gitEnv(),
        PATH: `${BIN}:${process.env.PATH}`,
        RISA_CONFIG: config,
        PRIOR_SHA: c.synced,
        VERDICT_COMMIT: c.synced,
        VERDICT_RUN_ID: "99",
        VERDICT_OUT: o.verdict,
        GITHUB_OUTPUT: o.output,
      },
    });
    return { ...r, ...o };
  };

  it("writes found=false and no verdict, and exits 0, when gh fails", () => {
    const config = sampleFoldersConfig(mkdtempSync(join(ROOT, "config-")));
    const r = entry(config);
    expect(r.status).toBe(0);
    expect(readFileSync(r.output, "utf8")).toBe("found=false\n");
    expect(existsSync(r.verdict)).toBe(false);
    expect(r.stdout).toMatch(/GitHub unreadable; running the suite/);
  });

  afterEach(() => vi.unstubAllEnvs());
  it("does the same when the config names tier data that doesn't exist", () => {
    const dir = mkdtempSync(join(ROOT, "config-"));
    const config = sampleFoldersConfig(dir);
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.paths.tierData = "missing/tiers.json";
    writeFileSync(config, JSON.stringify(raw));
    // In this process, as the case above has shown the entry prints the line and exits 0 (RISA-3698).
    vi.stubEnv("RISA_CONFIG", config);
    const o = { verdict: join(dir, "verdict.json"), output: join(dir, "github-output") };
    const env = { VERDICT_COMMIT: c.synced, VERDICT_OUT: o.verdict, GITHUB_OUTPUT: o.output };
    expect(recordPrior(env).line).toMatch(/can't read the tier data.*running the suite/);
    expect(readFileSync(o.output, "utf8")).toBe("found=false\n");
    expect(existsSync(o.verdict)).toBe(false);
  });
});
