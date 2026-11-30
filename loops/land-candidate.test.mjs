// The batch candidate (land-candidate.mjs) over throwaway repositories: members merged
// onto the trunk tip with no worktree touched, a conflicting one set aside, and the pure
// tier and outcome rules (the tier order from the fixture project's tiers).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkPlanFor } from "./check-plan.mjs";
import { loadConfig } from "./config.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { batchLine, batchOutcome, buildCandidate, candidateTier } from "./land-candidate.mjs";

const { tierRank } = checkPlanFor(loadConfig({ path: FIXTURE_CONFIG }));

let root;
let repo;
let trunk;
const git = (...args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const commit = (file, text, msg = `change ${file}`) => {
  writeFileSync(join(repo, file), text);
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};
/** A prd/ branch off the trunk tip with one commit writing `file`; back on main after. */
const branch = (name, file, text) => {
  git("checkout", "-qb", name, trunk);
  const tip = commit(file, text, `feat(${name}): ${file}`);
  git("checkout", "-q", "main");
  return { branch: name, tip, msg: `feat(${name.slice(4)}): land ${name}` };
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "land-candidate-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  repo = mkdtempSync(join(root, "repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "loop@example.test");
  git("config", "user.name", "Loop");
  git("config", "commit.gpgsign", "false");
  trunk = commit("shared.txt", "one\n", "chore: start");
});

describe("buildCandidate", () => {
  it("merges two members onto the trunk tip, each a two-parent commit, touching no worktree", () => {
    const a = branch("prd/alpha", "alpha.txt", "alpha\n");
    const b = branch("prd/beta", "beta.txt", "beta\n");
    writeFileSync(join(repo, "untracked.txt"), "mine\n");
    const status = git("status", "--porcelain");

    const c = buildCandidate({ repo, base: "main", members: [a, b], stamp: "20261129-1200" });

    expect(c).toMatchObject({
      ref: "refs/heads/batch/20261129-1200",
      merged: ["prd/alpha", "prd/beta"],
      setAside: [],
    });
    expect(git("rev-parse", "batch/20261129-1200")).toBe(c.sha);
    const chain = git("rev-list", "--first-parent", "--parents", `${trunk}..${c.sha}`).split("\n").reverse();
    expect(chain).toHaveLength(2);
    const [first, second] = chain.map((line) => line.split(" "));
    expect(first.slice(1)).toEqual([trunk, a.tip]);
    expect(second.slice(1)).toEqual([first[0], b.tip]);
    const body = batchLine("20261129-1200", ["prd/alpha", "prd/beta"]);
    expect(body).toBe("Batch 20261129-1200: 2 landings (prd/alpha, prd/beta)");
    expect(git("log", "-1", "--format=%s%n%b", first[0])).toBe(`${a.msg}\n${body}`);
    expect(git("log", "-1", "--format=%s%n%b", second[0])).toBe(`${b.msg}\n${body}`);
    expect(git("ls-tree", "--name-only", c.sha).split("\n")).toEqual(["alpha.txt", "beta.txt", "shared.txt"]);

    expect(git("rev-parse", "main")).toBe(trunk);
    expect(git("rev-parse", "HEAD")).toBe(trunk);
    expect(git("status", "--porcelain")).toBe(status);
    expect(readFileSync(join(repo, "shared.txt"), "utf8")).toBe("one\n");
  });

  it("sets a conflicting member aside with why and keeps the members before it", () => {
    const a = branch("prd/alpha", "shared.txt", "alpha\n");
    const b = branch("prd/beta", "beta.txt", "beta\n");
    const c3 = branch("prd/gamma", "shared.txt", "gamma\n");

    const c = buildCandidate({ repo, base: trunk, members: [a, c3, b], stamp: "s1" });

    expect(c.merged).toEqual(["prd/alpha", "prd/beta"]);
    expect(c.setAside).toEqual([
      { branch: "prd/gamma", why: "it conflicts with the batch so far in shared.txt" },
    ]);
    expect(git("show", `${c.sha}:shared.txt`)).toBe("alpha");
    expect(git("show", `${c.sha}:beta.txt`)).toBe("beta");
    expect(git("log", "-1", "--format=%b", c.sha)).toBe("Batch s1: 2 landings (prd/alpha, prd/beta)");
    expect(git("rev-list", "--count", "--first-parent", `${trunk}..${c.sha}`)).toBe("2");
  });

  it("merges a lone member, whose outcome is never land", () => {
    const a = branch("prd/alpha", "alpha.txt", "alpha\n");
    const c = buildCandidate({ repo, base: "main", members: [a], stamp: "s2" });
    expect(c.merged).toEqual(["prd/alpha"]);
    expect(git("rev-parse", `${c.sha}^2`)).toBe(a.tip);
    expect(batchOutcome({ gateCode: 0, merged: c.merged })).toEqual({
      outcome: "fallback",
      why: "a batch of one",
    });
  });

  it("writes no ref when nothing merged", () => {
    const c = buildCandidate({
      repo,
      base: "main",
      members: [{ branch: "prd/ghost", tip: "0".repeat(40), msg: "feat(ghost): x" }],
      stamp: "s3",
    });
    expect(c).toMatchObject({ sha: null, ref: null, merged: [] });
    expect(c.setAside[0].branch).toBe("prd/ghost");
    expect(git("for-each-ref", "refs/heads/batch/")).toBe("");
  });
});

describe("candidateTier", () => {
  it("is the highest of the members' tiers", () => {
    expect(candidateTier(["unit", "full", "components"], tierRank)).toBe("full");
    expect(candidateTier(["unit"], tierRank)).toBe("unit");
  });
});

describe("batchOutcome", () => {
  const two = ["prd/alpha", "prd/beta"];
  it("lands on gate code 0 with two merged", () => {
    expect(batchOutcome({ gateCode: 0, merged: two })).toEqual({ outcome: "land" });
  });
  it("falls back on any other code, naming the kind", () => {
    expect(batchOutcome({ gateCode: 2, merged: two })).toEqual({
      outcome: "fallback",
      why: "the candidate's CI read branch",
    });
    expect(batchOutcome({ gateCode: 4, merged: two }).why).toBe("the candidate's CI read infra");
    expect(batchOutcome({ gateCode: 9, merged: two }).why).toBe("the candidate's CI read exit 9");
  });
});
