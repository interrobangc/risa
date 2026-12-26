// RISA-2326: `risa land`'s splits step files one `Split <path>` chore per code file a
// prd/ or hotfix/ landing's merge pushed past the line limit, once (an open item naming
// the split skips it), only in a repo with a lines:check script; a backlog that can't
// file never fails the landing. The throwaway repo is test-support/land-fixture.mjs's; the stub
// backlog logs each add and lists them back as open items.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { GH_CI, commit, config, git, repo, root, useLandRepo } from "../test-support/land-fixture.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

useLandRepo();

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
// `add` appends its arguments to $ADD_LOG ($ADD_FAIL refuses it); `list --json` with no
// --prd lists the logged adds as open items; anything else prints no items.
const STUB = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
const log = process.env.ADD_LOG;
if (a[0] === "add") {
  if (process.env.ADD_FAIL) { console.error("the hub didn't answer"); process.exit(1); }
  appendFileSync(log, JSON.stringify(a) + "\\n");
  console.log("added B-90");
} else if (a[0] === "list" && !a.includes("--prd")) {
  const adds = existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log(JSON.stringify(adds.map((x, i) => ({ id: "B-" + (90 + i), status: "triaged", title: x[2] }))));
} else console.log("[]");
`;
const LAND = ["throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t"];
const lines = (n) => Array.from({ length: n }, (_, i) => `// ${i}`).join("\n") + "\n";

let env;
const addLog = () => join(root, "adds.log");
const adds = () =>
  existsSync(addLog())
    ? readFileSync(addLog(), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
const run = (extra, ...args) =>
  runGroup("bash", ["loops/landing/land.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, ADD_LOG: addLog(), ...extra },
  });
/** A worktree for BRANCH (new, from dev) at .loops/NAME, with FILES committed there. */
const worktree = (branch, name, files) => {
  const wt = join(repo, ".loops", name);
  git("worktree", "add", "-q", "-b", branch, wt, "dev");
  work(wt, files);
  return wt;
};
const work = (wt, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(wt, path)), { recursive: true });
    writeFileSync(join(wt, path), text);
  }
  git("-C", wt, "add", "-A");
  git("-C", wt, "commit", "-qm", "work");
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  env = { ...process.env, ...IDENTITY, BACKLOG_PICKUP: "off" };
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...cfg, checks: { ...cfg.checks, lineLimit: 5 } }, null, 2));
  commit(
    {
      ".gitignore": ".loops/\nto-test/\n",
      "loops/commands/backlog-front.ts": STUB,
      "package.json": JSON.stringify({ scripts: { "lines:check": "node loops/line-limit.mjs" } }),
      "web/big.ts": lines(4),
    },
    "the stub backlog, a lines:check script and a file under the limit",
  );
});

describe("land's splits step", () => {
  it("files one split for each file the merge takes past the limit, new or pushed", () => {
    worktree("prd/throwaway-x", "throwaway-x", { "web/big.ts": lines(7), "web/new.ts": lines(9) });
    const r = run({}, ...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    // The new file over the limit is a split owed too (RISA-2882), like the pushed one.
    expect(
      adds()
        .map((a) => a.slice(0, 3))
        .sort(),
    ).toEqual([
      ["add", "chore", "Split web/big.ts: pushed past the line limit by throwaway-x"],
      ["add", "chore", "Split web/new.ts: pushed past the line limit by throwaway-x"],
    ]);
  });

  it("files none for a file already past the limit that a landing pushes further", () => {
    commit({ "web/big.ts": lines(7) }, "a file past the limit");
    worktree("prd/throwaway-x", "throwaway-x", { "web/big.ts": lines(12), "web/a.ts": lines(3) });
    const r = run({}, ...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(adds()).toEqual([]);
  });

  // RISA-2356: GitHub's merge reaches local dev only through dev-sync's merge commit
  // (the stub gives dev a commit of its own after it), so it's off dev's first-parent chain.
  it("finds a PR landing's merge that reaches dev only through dev-sync's merge", () => {
    worktree("prd/throwaway-x", "throwaway-x", { "web/big.ts": lines(7) });
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
    const r = run(
      {
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        PR_HEAD: git("rev-parse", "prd/throwaway-x"),
        GH_MERGE_REAL: "1",
        GH_CI: join(root, "gh-ci.mjs"),
        GH_CI_FIXTURE: join(root, "fixture.json"),
        RISA_CI_POLL: "0",
        RISA_LOAD_GATE: "off",
        RISA_NOTICES_DIR: join(root, "notices"),
      },
      "throwaway-x",
      "--pr",
      "--force",
      "--no-review",
      "--by-user",
      "-m",
      "feat(throwaway-x): t",
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const tip = git("rev-parse", "prd/throwaway-x");
    const merge = git("rev-list", "--merges", "--parents", "dev")
      .split("\n")
      .map((l) => l.split(" "))
      .find((p) => p[2] === tip)?.[0];
    expect(merge).toBeTruthy();
    expect(git("rev-list", "--first-parent", "dev").split("\n")).not.toContain(merge);
    expect(adds().map((a) => a.slice(0, 3))).toEqual([
      ["add", "chore", "Split web/big.ts: pushed past the line limit by throwaway-x"],
    ]);
    expect(r.stderr + r.stdout).not.toContain("couldn't find the merge");
  });

  it("files nothing in a repo with no lines:check script", () => {
    commit({ "package.json": JSON.stringify({ scripts: {} }) }, "no lines:check");
    worktree("prd/throwaway-x", "throwaway-x", { "web/big.ts": lines(7) });
    const r = run({}, ...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(adds()).toEqual([]);
    expect(r.stdout + r.stderr).not.toContain("split");
  });

  it("files nothing for a plan/ branch: only prd/ and hotfix/ landings file splits", () => {
    worktree("plan/throwaway-x", "plan-throwaway-x", {
      "web/big.ts": lines(7),
      "plans/throwaway-x-plan.md": "# Plan: x\n",
    });
    const r = run({}, "plan/throwaway-x", "-m", "docs(throwaway-x): t");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(git("merge-base", "--is-ancestor", "plan/throwaway-x", "dev")).toBe("");
    expect(adds()).toEqual([]);
  });

  it("a backlog that can't file leaves the landing's exit 0 and the line in its report", () => {
    worktree("prd/throwaway-x", "throwaway-x", { "web/big.ts": lines(7) });
    const r = run({ ADD_FAIL: "1" }, ...LAND);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stderr).toContain("the hub didn't answer");
    expect(r.stderr).toContain("split items for files pushed past the line limit weren't filed");
    const [file] = readdirSync(join(repo, "to-test"));
    expect(readFileSync(join(repo, "to-test", file), "utf8")).toContain(
      "The split items for files pushed past the line limit weren't filed",
    );
  });
});
