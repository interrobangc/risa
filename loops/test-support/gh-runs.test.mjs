// The stub GitHub's answers (gh-runs.ts): the same from GH_RUNS in bash as from GH_CI in node, and a
// read that fails is a failed call, never an empty list.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { GH_CI, GH_RUNS } from "./gh-runs.ts";
import { gitInit } from "./git-init.mjs";
import { removeTemp, runShort, tempDir } from "./test-temp.mjs";

let root, repo, sha;
const gitIn = (dir, ...a) => {
  const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (...a) => gitIn(repo, ...a);
const fixture = () => join(root, "fixture.json");
beforeAll(() => {
  root = tempDir("gh-runs-");
  repo = join(root, "repo");
  gitInit(["-q", "-b", "dev", repo]);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("commit", "-q", "--allow-empty", "-m", "chore: init");
  git("remote", "add", "origin", repo);
  sha = git("rev-parse", "HEAD");
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "gh"), `#!/usr/bin/env bash\n${GH_RUNS}gh_runs "$@"\n`);
  chmodSync(join(root, "gh"), 0o755);
  writeFileSync(fixture(), JSON.stringify({ byCommit: { [sha]: [{ id: 11, tier: "unit" }] } }));
});
afterAll(() => removeTemp(root));

const ask = (cmd, args, extra = {}) =>
  runShort(cmd, args, {
    cwd: extra.CWD ?? repo,
    encoding: "utf8",
    env: { ...process.env, GH_CI: join(root, "gh-ci.mjs"), GH_CI_FIXTURE: fixture(), ...extra },
  });
/** The answer of both doors to ARGS, which must be one. */
const both = (args, extra) => {
  const [bash, node] = [
    ask(join(root, "gh"), args, extra),
    ask(process.execPath, [join(root, "gh-ci.mjs"), ...args], extra),
  ];
  expect([bash.status, bash.stdout], bash.stderr + node.stderr).toEqual([node.status, node.stdout]);
  return bash;
};
const answer = (args, extra) => JSON.parse(both(args, extra).stdout);

describe("the stub GitHub's runs", () => {
  it("answers a listing and a view alike through bash and node, one row's shape for all", () => {
    const [onBranch] = answer(["run", "list", "--branch", "dev", "--limit", "1"]);
    expect(onBranch).toMatchObject({
      headSha: sha,
      headBranch: "dev",
      conclusion: "success",
    });
    const asked = String(onBranch.databaseId);
    expect(readFileSync(`${fixture()}.${asked}`, "utf8")).toBe(sha);
    const [byCommit] = answer(["run", "list", "--commit", sha]);
    expect(byCommit).toMatchObject({ databaseId: 11, headSha: sha, headBranch: "ci/unit/x" });
    expect(Object.keys(byCommit).sort()).toEqual(Object.keys(onBranch).sort());
    for (const none of [["--branch", "gone"], ["--commit", "0000000"], []])
      expect(answer(["run", "list", ...none])).toEqual([]);
    expect(answer(["run", "view", asked])).toMatchObject({ status: "completed" });
    expect(answer(["run", "view", asked], { GH_RUN_PENDING: fixture() })).toMatchObject({
      status: "in_progress",
    });
  });

  it("fails where the fixture or origin can't be read, with no empty list", () => {
    const bash = ask(join(root, "gh"), ["run", "list", "--commit", sha], {
      GH_CI_FIXTURE: join(root, "none"),
    });
    expect([bash.status !== 0, bash.stdout]).toEqual([true, ""]);
    const lost = join(root, "lost");
    gitInit(["-q", lost]);
    gitIn(lost, "remote", "add", "origin", join(root, "no-such-repo"));
    const r = both(["run", "list", "--branch", "dev"], { CWD: lost });
    expect([r.status !== 0, r.stdout]).toEqual([true, ""]);
  });
});
