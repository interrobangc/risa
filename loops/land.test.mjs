// docs_only (lib.sh), CI's lists on dev, and land.sh's PR path, doc budget,
// to-test file, landing notice and run log: a Markdown-only prd/ diff lands with
// no Codex verdict, a code diff still needs one. The throwaway repo is
// land-fixture.mjs's. The rest of land.sh's tests: land-gate (the CI gate),
// land-unsynced (an unsynced tip), land-force-resume (--force, --no-review and
// --resume), split so Vitest's workers spread them.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG, sampleFoldersConfig } from "./config-fixture.mjs";
import { root, repo, config, git, commit, landWith, land, branch, useLandRepo } from "./land-fixture.mjs";
import { writeRecord } from "./sessions.mjs";
import { runGroup } from "./test-temp.mjs";

useLandRepo();
// The notice board's directory, which land.sh reads from the environment.
const NOTICES_DIR = "RISA_NOTICES_DIR";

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

// RISA-1001: a topic's worktree whose config names another paths.backlog still
// marks the main checkout's registry row and reads its items (lib.sh's backlog_run,
// the config `risa backlog` takes). The machine config lists the repo, so its
// config is found (the current checkout's risa.json); the stub backlog answers only
// on the main checkout's, its `prd set` logged.
describe("land.sh and rm.sh mark the main checkout's registry from a worktree", () => {
  const STUB = `import { appendFileSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
const at = JSON.parse(readFileSync(process.env.RISA_CONFIG, "utf8")).paths.backlog;
if (at !== "plans/backlog.md") { console.error("no backlog at " + at); process.exit(1); }
if (a[0] === "prd" && a[1] === "list")
  console.log(JSON.stringify(["throwaway-x", "throwaway-y"].map((topic) => ({ topic, flags: [], hot: [] }))));
else if (a[0] === "prd" && a[1] === "set") appendFileSync(process.env.PRD_SET_LOG, a.slice(2).join(" ") + "\\n");
else console.log(JSON.stringify([{ id: "B-1", status: "landed" }]));
`;
  const PLAN =
    "# Plan: X\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n| 1 | 1 | merged | abc |\n";
  const log = () => join(root, "prd-set.log");
  const set = () => (existsSync(log()) ? readFileSync(log(), "utf8") : "");
  /** The repo's own config (no stack hooks), the stub, and the worktree's config moving the backlog. */
  const setUp = () => {
    sampleFoldersConfig(repo);
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    delete cfg.hooks.stackDown;
    delete cfg.hooks.testDb;
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    commit(
      {
        ".gitignore": ".loops/\n",
        "backlog/backlog.mjs": STUB,
        "plans/throwaway-x-plan.md": PLAN,
        "plans/throwaway-y-plan.md": PLAN,
      },
      "the repo's config and its stub backlog",
    );
    git("branch", "prd/throwaway-y");
    const wt = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", "-b", "prd/throwaway-x", wt, "dev");
    writeFileSync(join(wt, "work.ts"), "1\n");
    git("-C", wt, "add", "work.ts");
    git("-C", wt, "commit", "-qm", "work");
    // Uncommitted (and hidden from status, which land checks), so the landing
    // doesn't carry the move into the main checkout.
    git("-C", wt, "update-index", "--skip-worktree", "risa.json");
    writeFileSync(
      join(wt, "risa.json"),
      JSON.stringify({ ...cfg, paths: { ...cfg.paths, backlog: "plans/moved-backlog.md" } }),
    );
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    return { wt, env: { RISA_MACHINE_CONFIG: machine, RISA_CONFIG: "", RISA_CONFIG_FOUND: "" } };
  };
  const run = (cwd, env, script, ...args) =>
    spawnSync("bash", [join(repo, "loops", script), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, PRD_SET_LOG: log(), ...env },
    });

  it("land's done flags, its items read from the main checkout's backlog", () => {
    const { wt, env } = setUp();
    const r = run(
      wt,
      env,
      "land.sh",
      "throwaway-x",
      "--local",
      "--force",
      "--by-user",
      "-m",
      "feat(throwaway-x): t",
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stderr).not.toContain("no backlog at");
    expect(r.stdout).toContain("Marked throwaway-x done in the PRD registry");
    expect(set()).toBe("throwaway-x flags=done\n");
  });

  it("rm's done, run from that worktree", () => {
    const { wt, env } = setUp();
    git("worktree", "add", "-q", join(repo, ".loops", "throwaway-y"), "prd/throwaway-y");
    const r = run(wt, env, "rm.sh", "throwaway-y");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Marked throwaway-y done in the PRD registry (flags done)");
    expect(set()).toBe("throwaway-y flags=done\n");
  });
});

describe("land.sh posts a landing notice", () => {
  const board = () => join(root, "notices");
  const notices = () =>
    existsSync(board())
      ? readdirSync(board())
          .filter((f) => /^n\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(board(), f), "utf8")))
      : [];
  const landFor = (args, extra = {}) =>
    spawnSync("bash", ["loops/land.sh", ...args], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        PR_HEAD: spawnSync("git", ["-C", repo, "rev-parse", "prd/throwaway-x"], {
          encoding: "utf8",
        }).stdout.trim(),
        [NOTICES_DIR]: board(),
        ...extra,
      },
    });
  const prdLand = (extra) =>
    landFor(
      ["throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--force", "--no-review", "--by-user"],
      extra,
    );

  it("posts one for a code landing, with the topic and the commit, for six hours", () => {
    branch({ "web/b.ts": "2" });
    const r = prdLand();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const [n, ...more] = notices();
    expect(more).toEqual([]);
    expect(n).toMatchObject({ session: "prd-throwaway-x", topic: "throwaway-x" });
    expect(n.text).toContain(`landed prd/throwaway-x in dev as ${git("rev-parse", "--short", "origin/dev")}`);
    expect(n.text).toContain("sync at your next wave boundary");
    expect(Date.parse(n.expiresAt) - Date.parse(n.postedAt)).toBe(6 * 3600_000);
    expect(r.stdout).toContain("notice posted");
  });

  it("posts one for a local hotfix landing too", () => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "web/c.ts": "3" }, "fix it");
    git("checkout", "-q", "dev");
    const r = landFor(["hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(notices()).toMatchObject([{ session: "hotfix-throwaway-y", topic: "throwaway-y" }]);
    expect(notices()[0].text).toContain(`as ${git("rev-parse", "--short", "dev")}`);
  });

  it("posts none for a Markdown-only landing or a plan/ landing", () => {
    branch({ "docs/x.md": "d" });
    expect(prdLand().status).toBe(0);
    git("checkout", "-qb", "plan/throwaway-z");
    commit({ "plans/throwaway-z-plan.md": "p", "loops/z.sh": "z" }, "plan it");
    git("checkout", "-q", "dev");
    const r = landFor(["plan/throwaway-z", "-m", "docs(throwaway-z): plan"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(notices()).toEqual([]);
  });

  it("still lands when the notice can't be posted", () => {
    branch({ "web/b.ts": "2" });
    writeFileSync(join(root, "not-a-dir"), "x");
    const r = prdLand({ [NOTICES_DIR]: join(root, "not-a-dir", "notices") });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Landed prd/throwaway-x");
    expect(r.stderr).toContain("couldn't post the landing notice");
  });
});

// B-432: a landing that changes dependencies runs the install in the main
// checkout only when it is on dev, at the landed tip and clean of those files;
// otherwise, or when the install fails, it posts a notice and installs nothing.
// A stub pnpm logs where it ran.
describe("land.sh brings the main checkout's install up to date", () => {
  const installs = () => join(root, "installs.log");
  const board = () => join(root, "notices");
  const installed = () => (existsSync(installs()) ? readFileSync(installs(), "utf8") : "");
  const installNotices = () =>
    existsSync(board())
      ? readdirSync(board())
          .filter((f) => /^n\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(board(), f), "utf8")))
          .filter((n) => n.text.includes("install"))
      : [];
  const env = (extra = {}) => ({
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    [NOTICES_DIR]: board(),
    INSTALL_LOG: installs(),
    // A failed install keeps its log (lib.sh main_install): in the test's root, removed with it.
    TMPDIR: root,
    ...extra,
  });
  const landPr = (extra) =>
    spawnSync(
      "bash",
      ["loops/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t", "--force", "--no-review", "--by-user"],
      { cwd: repo, encoding: "utf8", env: env({ PR_HEAD: git("rev-parse", "prd/throwaway-x"), ...extra }) },
    );
  beforeEach(() => {
    writeFileSync(
      join(root, "bin", "pnpm"),
      '#!/usr/bin/env bash\necho "$PWD $*" >> "$INSTALL_LOG"\n[[ -z ${INSTALL_FAIL:-} ]] || { echo "lockfile out of date" >&2; exit 1; }\n',
    );
    chmodSync(join(root, "bin", "pnpm"), 0o755);
  });

  it("installs after a landing that changes the lockfile, on dev at the landed tip", () => {
    branch({ "pnpm-lock.yaml": "lock\n" });
    const r = landPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
    expect(r.stdout).toContain("dependencies changed: installed them in the main checkout");
    expect(installNotices()).toEqual([]);
  });

  it("installs after a local landing that changes a package.json, and not for other files", () => {
    branch({ "lib/c.ts": "3" });
    expect(landPr().status).toBe(0);
    expect(installed()).toBe("");
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit({ "lib/package.json": "{}\n" }, "a dependency");
    git("checkout", "-q", "dev");
    const r = spawnSync(
      "bash",
      ["loops/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): c"],
      { cwd: repo, encoding: "utf8", env: env() },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
  });

  it("a checkout with uncommitted changes to a package.json gets a notice and no install", () => {
    commit({ "lib/package.json": "{}\n" }, "a package");
    git("push", "-q", "origin", "dev");
    branch({ "pnpm-lock.yaml": "lock\n" });
    writeFileSync(join(repo, "lib/package.json"), '{ "the user": "editing" }\n');
    const r = landPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe("");
    expect(r.stdout).toContain(
      "the main checkout's install didn't run: it has uncommitted changes to the lockfile or a package.json",
    );
    const [n, ...more] = installNotices();
    expect(more).toEqual([]);
    expect(n).toMatchObject({ session: "prd-throwaway-x", topic: "throwaway-x" });
    expect(n.text).toContain("needs its install by hand: it has uncommitted changes");
    expect(readFileSync(join(repo, "lib/package.json"), "utf8")).toContain("editing");
  });

  it("a checkout off dev, or behind the landed tip, installs nothing and says why", () => {
    const mainInstall = (sha) =>
      spawnSync(
        "bash",
        [
          "-c",
          'source loops/lib.sh && main_install "$@" || echo "why=$install_why"',
          "_",
          sha,
          "pnpm-lock.yaml",
        ],
        { cwd: repo, encoding: "utf8", env: env() },
      );
    branch({ "pnpm-lock.yaml": "lock\n" });
    const behind = git("rev-parse", "--short=7", "prd/throwaway-x");
    let r = mainInstall(git("rev-parse", "prd/throwaway-x"));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`didn't run: it isn't at the landed tip ${behind}`);
    expect(r.stdout).toContain(`why=it isn't at the landed tip ${behind}`);
    git("checkout", "-q", "feature");
    r = mainInstall(git("rev-parse", "dev"));
    expect(r.stdout).toContain("didn't run: it isn't on dev");
    expect(r.stdout).toContain("why=it isn't on dev");
    expect(installed()).toBe("");
  });

  it("a failed install gets a notice, once, and the landing still stands", () => {
    branch({ "pnpm-lock.yaml": "lock\n" });
    const r = landPr({ INSTALL_FAIL: "1" });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(installed()).toBe(`${repo} install --frozen-lockfile\n`);
    expect(r.stdout).toContain("lockfile out of date");
    expect(r.stdout).toContain("didn't run: the install failed (its log: ");
    expect(installNotices()).toHaveLength(1);
    expect(installNotices()[0].text).toContain("by hand: the install failed");
  });
});

describe("land.sh's run log", () => {
  const log = () => join(root, "run-log.jsonl");
  const events = () =>
    existsSync(log())
      ? readFileSync(log(), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const landFor = (extra = {}) =>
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
          RISA_NOTICES_DIR: join(root, "notices"),
          RISA_RUN_LOG: log(),
          ...extra,
        },
      },
    );

  it("records a landing's start and its end, landed", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const [start, end, ...more] = events();
    expect(more).toEqual([]);
    expect(start).toMatchObject({
      kind: "land-start",
      topic: "throwaway-x",
      branch: "prd/throwaway-x",
      path: "pr",
    });
    expect(end).toMatchObject({ kind: "land-end", topic: "throwaway-x", exit: 0, landed: true, path: "pr" });
    expect(end.seconds).toBeGreaterThanOrEqual(0);
  });

  it("records a failed landing's failure, with its exit", () => {
    branch({ "web/b.ts": "2" });
    const r = landFor({ GH_MERGE_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(events().map((e) => e.kind)).toEqual(["land-start", "land-end"]);
    expect(events()[1]).toMatchObject({ landed: false, exit: r.status });
  });

  it("a run log it can't write never stops a landing", () => {
    branch({ "web/b.ts": "2" });
    writeFileSync(join(root, "not-a-dir"), "x");
    const r = landFor({ RISA_RUN_LOG: join(root, "not-a-dir", "run-log.jsonl") });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("Landed prd/throwaway-x");
  });
});

describe("a hotfix without --pr or --local (RISA-1562)", () => {
  // Its record's by (prd.sh hotfix --by), in a records' folder of the test's own.
  const refusal = (by) => {
    const dir = join(root, "sessions");
    if (by) writeRecord(dir, "hotfix-throwaway-y", { kind: "hotfix", topic: "throwaway-y", by });
    const r = runGroup("bash", ["loops/land.sh", "hotfix/throwaway-y", "-m", "fix(web): y"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RISA_SESSIONS_DIR: dir },
    });
    expect(r.status).not.toBe(0);
    return r.stderr;
  };

  it("names the user as the chooser for one the user started, or with no record", () => {
    for (const by of [null, "user"])
      expect(refusal(by)).toContain('the user chooses: ask them "PR or local?", then pass --pr or --local');
  });

  for (const by of ["coordinator", "tender", "orchestrator", "agent"])
    it(`names the session as the chooser for one the ${by} started`, () => {
      const err = refusal(by);
      expect(err).toContain(`hotfix-throwaway-y's session chooses (started by ${by}, not the user)`);
      expect(err).toContain(
        "--local for a docs or tooling-only fix or a one-file fix with green CI, else --pr",
      );
      expect(err).not.toContain("PR or local?");
    });
});

// The unsynced landing: dev moved on files the branch doesn't touch. A stub
// `pnpm` logs its steps, and the seam stops the PR path before the merge.

// RISA-1517: `land --pr` with no open PR opens it through pr.sh, then lands it; a
// pr.sh that fails leaves the old refusal. The stub gh lists no PR until its create.
describe("land.sh opens the PR itself when none is open", () => {
  const log = () => join(root, "gh-create.log");
  const landNoPr = (extra = {}) => {
    branch({ "web/b.ts": "2" });
    return runGroup(
      "bash",
      [
        "loops/land.sh",
        "throwaway-x",
        "--pr",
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
          GH_NO_PR: "1",
          GH_CREATE_LOG: log(),
          ...extra,
        },
      },
    );
  };

  it("opens one with pr.sh and goes on to land it", () => {
    const r = landNoPr();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const created = readFileSync(log(), "utf8");
    expect(created).toContain("pr create");
    expect(created).toContain("--head prd/throwaway-x");
    expect(created).toContain("--title feat(throwaway-x): t (B-1)");
    expect(r.stdout).toContain("opened https://example.test/pr/7");
    expect(r.stdout).toContain("Landed prd/throwaway-x");
    expect(git("merge-base", "--is-ancestor", "prd/throwaway-x", "origin/dev")).toBe("");
  });

  it("dies with the no-PR message when pr.sh fails", () => {
    const r = landNoPr({ GH_CREATE_FAIL: "1" });
    expect(r.status).not.toBe(0);
    expect(existsSync(log())).toBe(false);
    expect(r.stderr).toContain("pr.sh couldn't open the PR");
    expect(r.stderr).toContain("no open PR from prd/throwaway-x into dev: open it with");
    expect(r.stdout).not.toContain("Landed prd/throwaway-x");
  });
});

// RISA-1981: a landing, sync or dev-sync that moves the project's risaVersion relinks
// `.risa-types` in that checkout (relink_types, types-link.mjs moved), so a hotfix
// bumping the pin needs no `risa types link` by hand. Fake releases under a temp HOME.
describe("a move of risaVersion relinks .risa-types", () => {
  const home = () => join(root, "home");
  const release = (/** @type {string} */ v) => join(home(), ".risa", "releases", `v${v}`, "types");
  // The checkout's own config, which the scripts read too: the test's, with its pin.
  const pin = (/** @type {string} */ v) => ({
    "risa.json": `${JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), risaVersion: v }, null, 2)}\n`,
  });
  const target = (/** @type {string} */ dir) => realpathSync(join(dir, ".risa-types"));
  const env = () => ({
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    HOME: home(),
    RISA_NOTICES_DIR: join(root, "notices"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_LEASE_ROOT: join(root, "leases"),
    RISA_LOAD_GATE: "off",
  });
  /** dev pins 0.8.0 (and ignores the link and .loops/ when LINKED), pushed; its link made. */
  const pinned = ({ linked = true } = {}) => {
    for (const v of ["0.8.0", "0.8.2", "0.9.0"]) {
      mkdirSync(release(v), { recursive: true });
      writeFileSync(join(release(v), "hub-read.d.mts"), "export {};\n");
    }
    commit({ ...pin("0.8.0"), ".gitignore": linked ? "/.risa-types\n/.loops/\n" : "/.loops/\n" }, "pin");
    git("push", "-q", "origin", "dev");
    if (linked) symlinkSync(release("0.8.0"), join(repo, ".risa-types"));
  };
  const landLocal = (/** @type {Record<string, string>} */ files) => {
    git("checkout", "-qb", "hotfix/throwaway-y");
    commit(files, "a hotfix");
    git("checkout", "-q", "dev");
    return runGroup(
      "bash",
      ["loops/land.sh", "hotfix/throwaway-y", "--local", "--force", "--by-user", "-m", "fix(web): y"],
      {
        cwd: repo,
        encoding: "utf8",
        env: env(),
      },
    );
  };

  it("a landing's main checkout: relinked on the PR path's dev-sync and the local merge", () => {
    pinned();
    branch(pin("0.8.2"));
    let r = runGroup(
      "bash",
      ["loops/land.sh", "throwaway-x", "-m", "fix(throwaway-x): t", "--force", "--no-review", "--by-user"],
      { cwd: repo, encoding: "utf8", env: { ...env(), PR_HEAD: git("rev-parse", "prd/throwaway-x") } },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.8.2");
    expect(target(repo)).toBe(realpathSync(release("0.8.2")));
    r = landLocal(pin("0.8.0"));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.8.0");
    expect(target(repo)).toBe(realpathSync(release("0.8.0")));
  });

  it("a landing in a project with no .risa-types makes none", () => {
    pinned({ linked: false });
    const r = landLocal(pin("0.8.2"));
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(lstatSync(join(repo, ".risa-types"), { throwIfNoEntry: false })).toBeUndefined();
    expect(r.stdout).not.toContain("relinked");
  });

  it("a sync relinks its worktree when it brings a pin move, and leaves the link otherwise", () => {
    pinned();
    branch({ "web/b.ts": "2" });
    const wt = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", wt, "prd/throwaway-x");
    // A link off the pin: a sync that doesn't move the pin leaves it there.
    symlinkSync(release("0.8.2"), join(wt, ".risa-types"));
    const sync = () =>
      runGroup("bash", [join(wt, "loops/prd.sh"), "sync", "--force"], {
        cwd: wt,
        encoding: "utf8",
        env: env(),
      });
    commit({ "web/c.ts": "3" }, "no pin move");
    let r = sync();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("relinked");
    expect(target(wt)).toBe(realpathSync(release("0.8.2")));
    commit(pin("0.9.0"), "the pin moves");
    r = sync();
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("relinked .risa-types to v0.9.0");
    expect(target(wt)).toBe(realpathSync(release("0.9.0")));
  });
});
