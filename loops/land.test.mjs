// docs_only (lib.sh), CI's lists on dev, and land.sh's PR path, migration check,
// doc budget, to-test file and done-marking: a Markdown-only prd/ diff lands with
// no Codex verdict, a code diff still needs one. The throwaway repo is
// land-fixture.mjs's. The rest of land.sh's tests: land-effects (the notice, the
// install, the run log and the other effects past the merge), land-gate (the CI
// gate), land-unsynced (an unsynced tip), land-force-resume (--force, --no-review
// and --resume), split so Vitest's workers spread them.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { root, repo, config, git, commit, landWith, land, branch, useLandRepo } from "./land-fixture.mjs";
import { runGroup } from "./test-temp.mjs";

useLandRepo();

const docsOnly = () =>
  spawnSync("bash", ["-c", "source loops/lib.sh && docs_only dev feature"], {
    cwd: repo,
    encoding: "utf8",
  }).status === 0;

describe("docs_only", () => {
  const onFeature = (files) => {
    git("checkout", "-q", "feature");
    commit(files, "t");
  };
  it("is true when only Markdown changes, anywhere", () => {
    onFeature({ "docs/x.md": "d", "plans/p.md": "p", "AGENTS.md": "a" });
    expect(docsOnly()).toBe(true);
  });
  it("is false with one .mjs or .sh file among the Markdown", () => {
    onFeature({ "docs/x.md": "d", "loops/t.mjs": "x" });
    expect(docsOnly()).toBe(false);
    git("reset", "-q", "--hard", "dev");
    onFeature({ "docs/x.md": "d", "loops/t.sh": "x" });
    expect(docsOnly()).toBe(false);
  });
  it("is false when a code file is renamed to .md, true for a Markdown rename", () => {
    git("checkout", "-q", "feature");
    git("mv", "web/a.ts", "web/a.md");
    git("commit", "-qm", "rename code");
    expect(docsOnly()).toBe(false);
    git("reset", "-q", "--hard", "dev");
    git("mv", "README.md", "NOTES.md");
    git("commit", "-qm", "rename docs");
    expect(docsOnly()).toBe(true);
  });
  it("is false for an empty diff", () => {
    git("checkout", "-q", "feature");
    expect(docsOnly()).toBe(false);
  });
});

describe("CI's two lists on dev", () => {
  // CI's two lists, where the config the throwaway repo runs on keeps them.
  const { paths } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const QUARANTINE = paths.quarantine;
  const LISTS = [QUARANTINE, paths.brakeList];
  const lib = (/** @type {string} */ body) =>
    spawnSync("bash", ["-c", `source loops/lib.sh && ${body}`], { cwd: repo, encoding: "utf8" });

  it.each(LISTS)("a dev commit changing only %s is not drift", (list) => {
    branch({ "web/b.ts": "2" });
    commit({ [list]: "a line\n" }, "chore(backlog): filed from CI");
    expect(lib("trunk_drift prd/throwaway-x").stdout).toBe("");
    commit({ "web/a.ts": "changed" }, "real work");
    expect(lib("trunk_drift prd/throwaway-x").stdout.trim()).toBe("web/a.ts");
  });

  it("names the lists dev changed and the branch didn't, for sync to take", () => {
    branch({ "web/b.ts": "2" });
    expect(lib("trunk_lists prd/throwaway-x").stdout).toBe("");
    commit({ [QUARANTINE]: "a line\n", "web/a.ts": "changed" }, "dev work");
    expect(lib("trunk_lists prd/throwaway-x").stdout.trim()).toBe(QUARANTINE);
    git("checkout", "-q", "prd/throwaway-x");
    commit({ [QUARANTINE]: "its own\n" }, "the branch's own list");
    git("checkout", "-q", "dev");
    expect(lib("trunk_lists prd/throwaway-x").stdout).toBe("");
  });
});

describe("land.sh on the PR path", () => {
  it("lands a Markdown-only PR with no verdict, and says so", () => {
    branch({ "docs/x.md": "d" });
    const r = land();
    expect(r.stdout).toContain("no Codex verdict needed");
    expect(r.stdout).toContain("It would push");
    expect(r.status).toBe(0);
  });

  it("still refuses a code PR without a clean verdict", () => {
    branch({ "docs/x.md": "d", "loops/t.mjs": "x" });
    const r = land("--force", "--by-user");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Codex's verdict on PR #7 isn't clean/);
  });

  it("still needs the PR's head to be the local tip", () => {
    branch({ "docs/x.md": "d" });
    const r = spawnSync("bash", ["loops/land.sh", "throwaway-x"], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        RISA_PR_THROWAWAY: "1",
        PR_HEAD: "0".repeat(40),
      },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("local tip");
  });

  // Codex finished clean on `sha`: its summary comment, as PR_COMMENTS.
  const reviewedClean = (sha) => ({
    PR_COMMENTS: JSON.stringify([
      {
        author: { login: "chatgpt-codex-connector" },
        body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: "completed" } })} -->`,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]),
  });
  // A code branch Codex reviewed clean, then dev moved (another file) and the branch merged it.
  const reviewedThenSynced = () => {
    branch({ "web/b.ts": "2" });
    const reviewed = git("rev-parse", "prd/throwaway-x");
    commit({ "web/dev.ts": "dev moved" }, "dev work");
    git("push", "-q", "origin", "dev");
    git("checkout", "-q", "prd/throwaway-x");
    git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
    git("checkout", "-q", "dev");
    return reviewed;
  };

  it("lands on a clean verdict carried over a dev merge, pinned to the merged tip", () => {
    const reviewed = reviewedThenSynced();
    const tip = git("rev-parse", "prd/throwaway-x");
    const r = landWith(reviewedClean(reviewed), "--force", "--by-user");
    expect(r.stdout).toContain(`codex: clean on ${tip.slice(0, 7)} (carried from ${reviewed.slice(0, 7)}`);
    expect(r.stdout).toContain(`--match-head-commit ${tip}`);
    expect(r.status).toBe(0);
  });

  it("refuses a stale verdict when the branch added work after the dev merge", () => {
    const reviewed = reviewedThenSynced();
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "3" }, "more work");
    git("checkout", "-q", "dev");
    const r = landWith(reviewedClean(reviewed), "--force", "--by-user");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(
      /Codex's verdict on PR #7 isn't clean \(codex: stale .*not carried: .* isn't a merge of/,
    );
  });
});

// The migration clash check (land-migrations.mjs) in land's last gate: a branch's new
// migration must number above the trunk's, even under --force --by-user. The project's
// folder is set (paths.migrations), apart from the template's copied db/migrations.
describe("land.sh's migration check", () => {
  const FOLDER = "data/migrations";
  const migrationBranch = (name) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.paths.migrations = FOLDER;
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    commit({ [`${FOLDER}/001-a.sql`]: "a", [`${FOLDER}/002-y.sql`]: "y" }, "trunk migrations");
    git("push", "-q", "origin", "dev");
    branch({ [`${FOLDER}/${name}`]: "x" });
    git("tag", "trunk-before");
    const tip = git("rev-parse", "prd/throwaway-x");
    const verdict = {
      PR_COMMENTS: JSON.stringify([
        {
          author: { login: "chatgpt-codex-connector" },
          body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: tip, status: "completed" } })} -->`,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ]),
    };
    return landWith(verdict, "--force", "--by-user");
  };

  it("refuses a branch adding a number the trunk has, names the next, and merges nothing", () => {
    const r = migrationBranch("002-x.sql");
    const dev = git("rev-parse", "trunk-before");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`migration clash: ${FOLDER}/002-x.sql: number 002 is already on the trunk`);
    expect(r.stderr).toContain("next free number: 003");
    expect(r.stdout).not.toContain("It would push");
    expect(git("rev-parse", "dev")).toBe(dev);
    expect(git("rev-parse", "origin/dev")).toBe(dev);
  });

  it("lands a branch adding the next number", () => {
    const r = migrationBranch("003-x.sql");
    expect(r.stderr).not.toContain("migration clash");
    expect(r.stdout).toContain("It would push");
    expect(r.status).toBe(0);
  });
});

// The real merge: the stubbed `gh pr merge` pushes the branch to origin/dev (or
// fails), so land.sh runs its whole PR path in the temporary main checkout.
// The gate, through the real ci.mjs against the stubbed runs: a real merge, so
// "filed after the merge" and "nothing landed" are what git says.

describe("land.sh's doc budget", () => {
  // A copy of the config with a change, its data files beside it.
  const withConfig = (change) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    change(raw);
    writeFileSync(join(root, "budget.json"), JSON.stringify(raw));
    for (const rel of [raw.paths.tierData, raw.paths.checkPlanRules]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      cpSync(join(dirname(config), rel), join(root, rel));
    }
    return { RISA_CONFIG: join(root, "budget.json") };
  };

  it("tells a budget hook that failed to run from a breach", () => {
    branch({ "docs/x.md": "d" });
    const breach = landWith(withConfig((c) => (c.hooks.docBudget = "sh -c 'exit 1'")));
    expect(breach.status).not.toBe(0);
    expect(breach.stderr).toContain("grows a doc that is over its budget");
    const broken = landWith(withConfig((c) => (c.hooks.docBudget = "sh -c 'exit 3'")));
    expect(broken.status).not.toBe(0);
    expect(broken.stderr).toContain("the doc budget (the config's docBudget hook) failed to run (exit 3)");
    expect(broken.stderr).not.toContain("grows a doc");
  });

  it("refuses on a mistyped hooks key instead of skipping the budget", () => {
    branch({ "docs/x.md": "d" });
    const r = landWith(
      withConfig((c) => {
        c.hooks.docBuget = "sh -c 'exit 0'";
        delete c.hooks.docBudget;
      }),
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/hooks\.docBuget: unknown key/);
    expect(r.stdout).not.toContain("It would push");
  });

  // RISA-1838: a budget of BUDGET bytes over docs/a.md and docs/b.md together, read
  // at the hook's --head; each call logs its base and head. The branch grows a.md,
  // dev (unsynced, on a file the branch doesn't touch) grows b.md.
  const budgetHook = () => {
    const hook = join(root, "budget.sh");
    writeFileSync(
      hook,
      [
        'echo "$2 $4" >> "$BUDGET_LOG"',
        "n=0",
        'for f in docs/a.md docs/b.md; do s=$(git -C "$6" cat-file -s "$4:$f" 2>/dev/null || echo 0); n=$((n + s)); done',
        '[ "$n" -le "$BUDGET" ] || { echo "docs: $n B, over $BUDGET B"; exit 1; }',
        "",
      ].join("\n"),
    );
    commit({ "docs/a.md": "a\n", "docs/b.md": "b\n" }, "docs");
    git("push", "-q", "origin", "dev");
    branch({ "docs/a.md": "a\n".repeat(5) });
  };
  const landBudget = (budget) => {
    const env = {
      ...process.env,
      ...withConfig((c) => (c.hooks.docBudget = `sh ${join(root, "budget.sh")}`)),
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_PR_THROWAWAY: "1",
      PR_HEAD: git("rev-parse", "prd/throwaway-x"),
      BUDGET_LOG: join(root, "budget.log"),
      BUDGET: String(budget),
    };
    const r = runGroup("bash", ["loops/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t"], {
      cwd: repo,
      encoding: "utf8",
      env,
      limit: 60,
    });
    const calls = readFileSync(join(root, "budget.log"), "utf8").trim().split("\n");
    return { r, calls };
  };
  const devGrows = () => {
    commit({ "docs/b.md": "b\n".repeat(5) }, "dev work");
    git("push", "-q", "origin", "dev");
  };

  it("refuses an unsynced tip whose merge with the trunk is over the budget, though each side is within it", () => {
    budgetHook();
    devGrows();
    const dev = git("rev-parse", "dev");
    const { r, calls } = landBudget(14);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("the merge of prd/throwaway-x with origin/dev");
    expect(r.stdout).toContain("docs: 20 B, over 14 B");
    expect(r.stdout).not.toContain("It would push");
    const [base, head] = calls[0].split(" ");
    expect(base).toBe("origin/dev");
    expect(git("rev-parse", `${head}^1`)).toBe(git("rev-parse", "prd/throwaway-x"));
    expect(git("rev-parse", `${head}^2`)).toBe(dev);
    expect(git("rev-parse", "dev")).toBe(dev);
    expect(git("rev-parse", "origin/dev")).toBe(dev);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
  });

  it("lands an unsynced tip whose merge is within the budget", () => {
    budgetHook();
    devGrows();
    const { r, calls } = landBudget(20);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("It would push");
    expect(calls[0]).not.toContain("prd/throwaway-x");
  });

  it("runs the hook on a synced tip as before", () => {
    budgetHook();
    const { r, calls } = landBudget(12);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(calls).toEqual(["dev prd/throwaway-x"]);
  });
});

describe("land.sh writes a to-test file", () => {
  // The project's landing hook (how to try a landing): a stub that gives the app's URL.
  beforeEach(() => {
    const stub = join(root, "landing-hook.sh");
    writeFileSync(
      stub,
      '[ "$1" = try ] && echo "Run the app in ${2:-the main checkout} and open http://localhost:5173."\nexit 0\n',
    );
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks.landing = `bash '${stub}'`;
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
  });
  const landFor = (mergeFails = false) =>
    spawnSync(
      "bash",
      [
        "loops/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
          GH_MERGE_FAIL: mergeFails ? "1" : "",
        },
      },
    );
  const files = () => (existsSync(join(repo, "to-test")) ? readdirSync(join(repo, "to-test")) : []);

  it("writes one file with its parts after a code landing", () => {
    branch({ "web/b.ts": "2", "plans/throwaway-x-prd.md": "# PRD: Throwaway (a test topic)\n" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}-throwaway-x\.md$/);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    for (const part of [
      "# Landed: Throwaway (a test topic)",
      "feat(throwaway-x): t (B-1)",
      "- B-1 A throwaway feature",
      "- work (`",
      "https://example.test/pr/7",
      "## What landed",
      "## What to try, and where",
      "http://localhost:5173",
      "web/b.ts",
      "the check was skipped (--force)",
      "merged without a clean Codex verdict (--no-review)",
      "## Follow-ups and still open",
      "- B-2 A follow-up bug",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("An earlier wave");
    expect(text).toContain(git("rev-parse", "--short", "dev"));
  });

  it("writes none after a docs-only landing", () => {
    branch({ "docs/x.md": "d" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toEqual([]);
  });

  it("writes one after a local hotfix landing too, naming the local merge", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
    const r = spawnSync(
      "bash",
      ["loops/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/-throwaway-y\.md$/);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toContain("# Landed: throwaway-y");
    expect(text).toContain("landed locally: no PR and no Codex review");
    expect(text).toContain(`as \`${git("rev-parse", "--short", "dev")}\``);
    expect(text).toContain("- fix it (`");
  });

  it("lists the landed items after a local landing: read before the merge makes them landed", () => {
    branch({ "lib/b.ts": "2" });
    const r = spawnSync(
      "bash",
      ["loops/land.sh", "throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t (B-1)"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    // The stub backlog now reads B-1 as landed: dev holds its commit.
    expect(git("merge-base", "--is-ancestor", "prd/throwaway-x", "dev")).toBe("");
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toMatch(/## What landed\n\n- B-1 A throwaway feature\n/);
    expect(text).not.toContain("(none marked done)");
  });

  it("gives a tooling-only landing the commands to try, not the app's URL and sign-ins", () => {
    branch({ "loops/x.sh": "echo x", "backlog/y.mjs": "1", "docs/x.md": "d" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    const tryPart = text.slice(text.indexOf("## What to try"), text.indexOf("## What wasn't checked"));
    expect(tryPart).toContain("Only docs and tooling changed");
    expect(tryPart).toContain("`pnpm prd help`");
    expect(tryPart).toContain("`pnpm backlog`");
    expect(tryPart).toContain("loops/x.sh");
    expect(tryPart).not.toContain("localhost");
    expect(tryPart).not.toContain("example.com");
  });

  it("a code file among the tooling still gets the app's URL", () => {
    branch({ "loops/x.sh": "echo x", "lib/b.ts": "2" });
    expect(landFor().status).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    expect(text).toContain("http://localhost:5173");
    expect(text).not.toContain("Only docs and tooling changed");
  });

  it("says each line of 'What wasn't checked' once", () => {
    branch({ "loops/x.sh": "echo x" });
    const r = spawnSync(
      "bash",
      ["loops/land.sh", "throwaway-x", "--local", "--tier", "none", "-m", "fix(throwaway-x): t"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const text = readFileSync(join(repo, "to-test", files()[0]), "utf8");
    const part = text.slice(text.indexOf("## What wasn't checked"), text.indexOf("## Follow-ups"));
    const lines = part.split("\n").filter((l) => l.startsWith("- "));
    expect(lines.length).toBeGreaterThan(1);
    expect(new Set(lines).size).toBe(lines.length);
    expect(part.match(/none needed/g)).toHaveLength(1);
  });

  it("writes none when the merge fails", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor(true);
    expect(r.status).not.toBe(0);
    expect(files()).toEqual([]);
  });
});

// B-431: the topic's last landing marks it done, so a commit after it can't leave
// the row planned for the dispatcher to start again. A stub backlog: one row,
// $ITEMS as the topic's items, each `prd set` logged.
describe("land.sh marks a topic done at its last landing", () => {
  const STUB = `import { appendFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a[0] === "prd" && a[1] === "list") console.log(JSON.stringify([{ topic: "throwaway-x", flags: ["hold"], hot: [] }]));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log(process.env.ITEMS ?? "[]");
`;
  const PLAN = (rows) =>
    `# Plan: X\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n`;
  const DONE = "| 1 | 1 | merged | abc |";
  const landLocal = (items) => {
    const log = join(root, "prd-set.log");
    const r = spawnSync(
      "bash",
      ["loops/land.sh", "throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t"],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, PRD_SET_LOG: log, ITEMS: JSON.stringify(items) },
      },
    );
    return { r, set: existsSync(log) ? readFileSync(log, "utf8") : "" };
  };
  const landedItem = { id: "B-1", status: "landed" };

  it("marks it done when no slice is left and every item is landed, keeping its other flags", () => {
    commit({ "backlog/backlog.mjs": STUB }, "stub");
    branch({ "lib/b.ts": "2", "plans/throwaway-x-plan.md": PLAN(DONE) });
    const { r, set } = landLocal([landedItem, { id: "B-2", status: "dropped" }]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Marked throwaway-x done in the PRD registry");
    expect(set).toBe("throwaway-x flags=done\n");
  });

  it("leaves it while a slice is left, or an item isn't landed", () => {
    commit({ "backlog/backlog.mjs": STUB }, "stub");
    branch({ "lib/b.ts": "2", "plans/throwaway-x-plan.md": PLAN(`${DONE}\n| 2 | 2 | not started | |`) });
    let { r, set } = landLocal([landedItem]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("done in the PRD registry");
    expect(set).toBe("");

    git("branch", "-D", "prd/throwaway-x");
    branch({ "lib/c.ts": "3", "plans/throwaway-x-plan.md": PLAN(DONE) });
    ({ r, set } = landLocal([landedItem, { id: "B-2", status: "triaged" }]));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Not marking throwaway-x done: no slice is left, but B-2 aren't landed");
    expect(set).toBe("");
  });
});
