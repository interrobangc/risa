// `pnpm prd ci candidate` on temp repositories: origin is a local bare repository
// and gh is a fixture, so no test can reach GitHub or the real remote.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, removeTemp, runShort, tempDir } from "../loops/test-support/test-temp.mjs";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { gitInit, hasRef, refIn, remoteUrls, withOldGit } from "../loops/test-support/git-init.mjs";
import { REFUSED, candidateName, candidatePrs, runCandidate } from "./candidate.mjs";
import { EXIT, exitFor } from "./ci-io.mjs";

const HELD = {
  number: 115,
  url: "https://example.test/pull/115",
  headRefName: "dev",
  isCrossRepository: false,
};
const NOW = Date.UTC(2026, 10, 23, 10, 30);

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

/** @type {string} */ let root;
/** @type {string} */ let repo;
/** @type {any[]} */ let prs;
/** @type {string[][]} */ let ghCalls;
/** @type {any[]} */ let runs;
/** @type {string[]} */ let lines;
/** @type {any} */ let verdict;

const run = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const r = runShort("git", args, { cwd, encoding: "utf8", env: gitEnv() });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
};
const git = (/** @type {string[]} */ ...commands) => {
  let out = "";
  for (const args of commands) {
    const r = run(repo, args);
    if (!r.ok) throw new Error(`git ${args.join(" ")} failed`);
    out = r.out;
  }
  return out;
};
/** Read from the files of the clone, with no git started (RISA-3698). */
const refHere = (/** @type {string} */ ref) => refIn(join(repo, ".git"), ref);
const commit = (/** @type {string} */ subject, /** @type {string} */ file, /** @type {string} */ text) => {
  writeFileSync(join(repo, file), text);
  git(["add", file], ["commit", "-q", "-m", subject]);
  return refHere("HEAD");
};
const pushAll = () => git(["push", "-q", "origin", "dev", "staging"]);
const onDev = () => git(["checkout", "-q", "dev"]);

const io = () => ({
  git: (/** @type {string[]} */ args) => run(repo, args),
  gh(/** @type {string[]} */ args) {
    ghCalls.push(args);
    if (args[0] === "pr" && args[1] === "list") return { ok: true, out: JSON.stringify(prs) };
    if (args[0] === "pr" && args[1] === "create") {
      const headRefName = args[args.indexOf("--head") + 1];
      const url = `https://example.test/pull/${200 + prs.length}`;
      prs.push({ number: 200 + prs.length, url, headRefName, isCrossRepository: false });
      return { ok: true, out: url };
    }
    return { ok: false, out: "" };
  },
  sleep: async () => {},
  now: () => NOW,
  log: (/** @type {string} */ line) => lines.push(line),
  pollMs: 1,
});
const deps = {
  requestRun: async (/** @type {any} */ request) => {
    runs.push(request);
    return 0;
  },
  findVerdict: () => ({ verdict, run: null }),
  deleteRef: () => true,
  verdictLines: (/** @type {any} */ v) => [`verdict: ${v.kind}`],
  exitFor,
};
const candidate = (/** @type {string[]} */ ...argv) => runCandidate(argv, /** @type {any} */ (io()), deps);
const remoteTip = (/** @type {string} */ branch) => refHere(`refs/remotes/origin/${branch}`);
const BRANCH = "rc/20261123-1030";

// The fixture: origin a bare repository in a new temp directory, repo its clone.
function setUp() {
  root = realpathSync(tempDir("risa-candidate-test-"));
  const origin = join(root, "origin.git");
  repo = join(root, "repo");
  reset();
  gitInit(["-q", "--bare", "-b", "dev", origin], { cwd: root, env: gitEnv() });
  run(root, ["clone", "-q", origin, repo]);
  // No auto gc or maintenance after each push and fetch: none has anything to do here (RISA-3698).
  run(origin, ["config", "receive.autogc", "false"]);
  git(["config", "maintenance.auto", "false"], ["checkout", "-q", "-B", "dev"]);
  commit("chore: start", "a.txt", "one\n");
  git(["checkout", "-q", "-b", "staging"]);
  onDev();
  commit("feat: first", "b.txt", "b\n");
  git(["checkout", "-q", "staging"], ["merge", "-q", "--no-ff", "-m", "chore: release", "dev"]);
  onDev();
  commit("feat: second", "c.txt", "c\n");
  pushAll();
}
// A test's own state.
function reset() {
  prs = [];
  ghCalls = [];
  runs = [];
  lines = [];
  verdict = null;
}
// Built once per file; each test gets a copy (RISA-2560: its git commands, per test, put the tier over its ceiling).
// `cut` is the fixture with a candidate already cut, for the fix and status tests (RISA-3698).
/** @type {{ fresh: string, cut: string, open: any[] }} */ let built;
beforeAll(async () => {
  setUp();
  const fresh = root;
  root = copyFixture(fresh, "risa-candidate-test-", ["repo"]);
  repo = join(root, "repo");
  if ((await candidate("cut")) !== 0) throw new Error(`the cut fixture failed: ${lines.join("; ")}`);
  built = { fresh, cut: root, open: prs };
});
afterAll(() => {
  removeTemp(built.fresh);
  removeTemp(built.cut);
});
/**
 * Each test of the describe that calls this gets its own copy of TEMPLATE: "fresh" or "cut";
 * with READS, the template itself, for tests that change nothing in it.
 */
const eachOwnRepo = (/** @type {"fresh" | "cut"} */ template, { reads = false } = {}) => {
  beforeEach(() => {
    root = reads ? built[template] : copyFixture(built[template], "risa-candidate-test-", ["repo"]);
    repo = join(root, "repo");
    reset();
    if (template === "cut") prs = built.open.map((p) => ({ ...p }));
    // The guard on every test, read with no git started (RISA-3698): the only remote is the bare repository in the temp directory.
    expect(remoteUrls(repo)).toEqual([join(root, "origin.git")]);
  });
  afterEach(() => {
    if (!reads) removeTemp(root);
  });
};

describe("the fixture", () => {
  it("stops at a failed git init, before any later git command", () => {
    const prior = root;
    try {
      const { error, calls } = withOldGit(setUp);
      expect(error?.message).toMatch(/^git init -q --bare -b dev .* failed \(exit 129\)/);
      expect(calls).toEqual([`init -q --bare -b dev ${join(root, "origin.git")}`]);
    } finally {
      removeTemp(root);
      root = prior;
    }
  });
});

describe("candidate cut", () => {
  eachOwnRepo("fresh");
  it("cuts dev's tip with staging merged, the tree exactly dev's, opens the PR and run, and refuses a second", async () => {
    const dev = refHere("refs/heads/dev");
    expect(await candidate("cut")).toBe(0);
    const tip = remoteTip(BRANCH);
    expect(git(["rev-parse", `${tip}^{tree}`])).toBe(git(["rev-parse", "dev^{tree}"]));
    expect(git(["rev-list", "--parents", "-n", "1", tip]).split(" ").slice(1)).toEqual([
      dev,
      refHere("refs/remotes/origin/staging"),
    ]);
    expect(git(["log", "-1", "--format=%s", tip])).toBe(`chore(release): merge staging into ${BRANCH}`);
    const create = ghCalls.find((c) => c[1] === "create");
    expect(create?.[create.indexOf("--base") + 1]).toBe("staging");
    expect(create?.[create.indexOf("--head") + 1]).toBe(BRANCH);
    expect(runs).toEqual([{ tier: "candidate", branch: BRANCH, sha: tip, waitMin: null }]);
    expect(await candidate("cut")).toBe(REFUSED);
    expect(lines.at(-1)).toContain(`a candidate is open: ${BRANCH}`);
  });

  it("pushes nothing for a session replaced in its seat", async () => {
    const as = { ...io(), seatLost: () => "coordinator of bakery was taken over" };
    expect(await runCandidate(["cut"], /** @type {any} */ (as), deps)).toBe(REFUSED);
    expect(lines.at(-1)).toContain("was taken over");
    expect(git(["ls-remote", "origin", BRANCH])).toBe("");
    expect(ghCalls.some((c) => c[1] === "create")).toBe(false);
  });

  it("merges cleanly over a staging cherry-pick that dev later changed", async () => {
    const fixed = commit("fix: the line", "a.txt", "fixed\n");
    git(["checkout", "-q", "staging"], ["cherry-pick", "-x", fixed]);
    onDev();
    commit("feat: changes the line again", "a.txt", "changed later\n");
    pushAll();
    expect(await candidate("cut")).toBe(0);
    git(
      ["checkout", "-q", "staging"],
      ["merge", "-q", "--no-ff", "-m", "chore: promote", `origin/${BRANCH}`],
    );
    expect(git(["rev-parse", "HEAD^{tree}"])).toBe(git(["rev-parse", "dev^{tree}"]));
  });

  it("refuses a commit only staging holds, and names it", async () => {
    git(["checkout", "-q", "staging"]);
    const only = commit("fix: straight onto staging", "s.txt", "s\n");
    onDev();
    pushAll();
    expect(await candidate("cut")).toBe(REFUSED);
    expect(lines.join("\n")).toContain(only.slice(0, 8));
    expect(ghCalls.some((c) => c[1] === "create")).toBe(false);
    expect(hasRef(join(repo, ".git"), `refs/remotes/origin/${BRANCH}`)).toBe(false);
  });

  it("refuses an older commit that lacks a fix staging took from dev", async () => {
    const older = refHere("refs/heads/dev");
    const fixed = commit("fix: newer", "a.txt", "newer\n");
    git(["checkout", "-q", "staging"], ["cherry-pick", "-x", fixed]);
    onDev();
    pushAll();
    expect(await candidate("cut", older)).toBe(REFUSED);
    expect(lines.join("\n")).toContain("would drop");
  });

  it("refuses a commit that isn't in dev", async () => {
    git(["checkout", "-q", "-b", "side"]);
    const side = commit("feat: side", "d.txt", "d\n");
    onDev();
    expect(await candidate("cut", side)).toBe(REFUSED);
    expect(lines.join("\n")).toContain("not in dev");
  });
});

it("counts only this repository's rc/ heads as candidates", () => {
  const fork = { ...HELD, number: 116, headRefName: "rc/from-a-fork", isCrossRepository: true };
  const own = { ...HELD, number: 117, headRefName: "rc/20261123-1030" };
  expect(candidatePrs([HELD, fork, own])).toEqual([own]);
});

describe("a PR into staging that isn't a candidate", () => {
  eachOwnRepo("fresh");

  it("the held dev PR doesn't block a cut, and is never closed or edited", async () => {
    prs = [{ ...HELD }];
    expect(await candidate("cut")).toBe(0);
    expect(prs[0]).toEqual(HELD);
    expect(
      ghCalls.every((c) => c[0] === "pr" && ["list", "create"].includes(/** @type {string} */ (c[1]))),
    ).toBe(true);
    expect(ghCalls.filter((c) => c[1] === "create")).toHaveLength(1);
    expect(ghCalls.flat()).not.toContain("115");
  });
});

describe("a PR into staging that isn't a candidate, alone", () => {
  eachOwnRepo("fresh", { reads: true });

  it("reads as no open candidate", async () => {
    prs = [{ ...HELD }];
    expect(await candidate("status")).toBe(0);
    expect(lines).toContain("no open candidate");
    expect(await candidate("fix", "dev")).toBe(REFUSED);
    expect(ghCalls.every((c) => c[1] === "list")).toBe(true);
  });
});

describe("candidate fix", () => {
  eachOwnRepo("cut");
  it("cherry-picks a fix from dev with its trailer and requests a new run, and refuses the same fix twice", async () => {
    const before = remoteTip(BRANCH);
    const fixed = commit("fix(area): a bug", "e.txt", "e\n");
    git(["push", "-q", "origin", "dev"]);
    expect(await candidate("fix", fixed)).toBe(0);
    const tip = remoteTip(BRANCH);
    expect(git(["rev-parse", `${tip}^`])).toBe(before);
    expect(git(["log", "-1", "--format=%B", tip])).toContain(`(cherry picked from commit ${fixed})`);
    expect(runs.at(-1)).toMatchObject({ tier: "candidate", branch: BRANCH, sha: tip });
    expect(git(["worktree", "list"]).split("\n")).toHaveLength(1);
    expect(await candidate("fix", fixed)).toBe(REFUSED);
    expect(lines.at(-1)).toContain("already on");
  });

  it("takes a test commit that unblocks a failing candidate (RISA-4450)", async () => {
    const steadied = commit("test(area): a steadier wait", "t.txt", "t\n");
    git(["push", "-q", "origin", "dev"]);
    expect(await candidate("fix", steadied)).toBe(0);
    expect(git(["log", "-1", "--format=%B", remoteTip(BRANCH)])).toContain(`commit ${steadied})`);
  });

  it("takes a landing's merge commit with -m 1", async () => {
    git(["checkout", "-q", "-b", "topic"]);
    commit("test: part one", "f.txt", "f\n");
    commit("test: part two", "g.txt", "g\n");
    onDev();
    git(["merge", "-q", "--no-ff", "-m", "fix(area): landing", "topic"], ["push", "-q", "origin", "dev"]);
    const landing = refHere("refs/heads/dev");
    expect(await candidate("fix", landing)).toBe(0);
    const tip = remoteTip(BRANCH);
    expect(git(["show", "--format=", "--name-only", tip]).split("\n").sort()).toEqual(["f.txt", "g.txt"]);
    expect(git(["log", "-1", "--format=%B", tip])).toContain(`(cherry picked from commit ${landing})`);
  });

  it("refuses a commit that isn't a fix, and a fix that isn't in dev", async () => {
    const feature = commit("feat: new work", "h.txt", "h\n");
    git(["push", "-q", "origin", "dev"]);
    const before = remoteTip(BRANCH);
    expect(await candidate("fix", feature)).toBe(REFUSED);
    expect(lines.at(-1)).toContain("only fix and test commits");
    expect(remoteTip(BRANCH)).toBe(before);
    git(["checkout", "-q", "-b", "side"]);
    const side = commit("fix: not landed", "i.txt", "i\n");
    onDev();
    expect(await candidate("fix", side)).toBe(REFUSED);
    expect(lines.at(-1)).toContain("not in dev");
  });

  it("aborts a conflict, leaving the candidate and the worktrees as they were", async () => {
    const before = remoteTip(BRANCH);
    commit("feat: changes the line", "a.txt", "two\n");
    const fixed = commit("fix: on top of it", "a.txt", "three\n");
    git(["push", "-q", "origin", "dev"]);
    const runCount = runs.length;
    expect(await candidate("fix", fixed)).toBe(REFUSED);
    expect(lines.at(-1)).toContain("doesn't apply cleanly");
    expect(remoteTip(BRANCH)).toBe(before);
    expect(runs).toHaveLength(runCount);
    expect(git(["worktree", "list"]).split("\n")).toHaveLength(1);
  });
});

describe("candidate status", () => {
  eachOwnRepo("cut", { reads: true });
  it("shows the commit, base and verdict", async () => {
    const dev = refHere("refs/heads/dev");
    verdict = { kind: "green" };
    lines = [];
    expect(await candidate("status")).toBe(0);
    expect(lines).toContain(`commit: ${remoteTip(BRANCH).slice(0, 8)}`);
    expect(lines).toContain(`base: dev ${dev.slice(0, 8)}`);
    expect(lines).toContain("verdict: green");
  });

  it("reads a stored time verdict as green and a failure as failed (RISA-2926)", async () => {
    verdict = { kind: "time" };
    expect(await candidate("status")).toBe(EXIT.green);
    verdict = { kind: "file" };
    expect(await candidate("status")).toBe(EXIT.file);
  });

  it("reads no verdict as unknown", async () => {
    expect(await candidate("status")).toBe(5);
    expect(lines.at(-1)).toContain("verdict: unknown");
  });
});

it("names a candidate by the UTC minute", () => {
  expect(candidateName(NOW)).toBe(BRANCH);
});
