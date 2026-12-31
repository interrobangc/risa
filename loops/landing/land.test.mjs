// docs_only (landing-lib.sh), CI's lists on dev, and land.sh's PR path, migration check, doc
// budget and the processes a plan/ landing starts: a Markdown-only prd/ diff lands with
// no Codex verdict, a code diff still needs one. The throwaway repo is
// test-support/land-fixture.mjs's. The rest of land.sh's tests: land-effects (the notice, the
// install, the run log and the other effects past the merge), land-gate (the CI
// gate), land-unsynced (an unsynced tip), land-force (--force and --no-review),
// land-resume (--resume), land-to-test (the to-test file and done-marking), split so
// Vitest's workers spread them.
//
// The cases run concurrently (RISA-3567): one at a time the file timed out with the whole
// tooling set on one machine. Each case has its own copy of the repo (useLandCases), its
// own `expect`, and its landings run async. A copy and its git commands hold up every case
// beside it, so cases that only read a repo share one, and a landing that changes nothing (a
// refusal, or one the throwaway seam stops) is followed by the next on the same repo (RISA-3869).
import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { useLandCases } from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { freshHub, linkHubClients } from "../test-support/test-hub.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";
import { gitIn } from "./phase-run.ts";
import { listsToSync } from "./trunk-drift.ts";

// A case with two landings, or one whose merge is tried again, gets twice the default,
// scaled for the load (land-code-gate.test.mjs's reasons: a landing is 3-5 s quiet and
// several times that under load).
const TWO_LANDINGS = { timeout: scaledWait(2 * BASE.testTimeout) };

const LANDINGS = { timeout: scaledWait(3 * BASE.testTimeout) };

const landCase = useLandCases(() => {});

/** @param {Pick<import("vitest").TestContext, "expect" | "onTestFinished">} context */
const setup = (context) => ({ ...landCase(context), expect: context.expect });

/**
 * A node on the landing's PATH that logs each codex-review.ts run, or does SAYS in its place
 * (RISA-4678: a landing starts it once a PR read).
 * @param {{ root: string }} c @param {string} [says]
 * @returns {() => number} the runs so far
 */
const verdictRuns = ({ root }, says = "") => {
  const log = join(root, "verdicts.log");
  writeFileSync(log, "");
  writeFileSync(
    join(root, "bin", "node"),
    `#!/bin/bash\n[[ $1 != */codex-review.ts ]] || { echo run >> "${log}"; ${says || ":"}; }\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(join(root, "bin", "node"), 0o755);
  return () => readFileSync(log, "utf8").split("\n").length - 1;
};

/**
 * BODY run in a shell that has landing-lib.sh, async, so the cases beside it go on.
 * @param {{ repo: string }} c @param {string} body
 * @returns {Promise<{ status: unknown, stdout: string }>}
 */
const lib = (c, body) =>
  new Promise((resolve) => {
    execFile("bash", ["-c", `source loops/landing/landing-lib.sh && ${body}`], { cwd: c.repo }, (e, stdout) =>
      resolve({ status: e ? e.code : 0, stdout }),
    );
  });

describe.concurrent("docs_only", () => {
  it("is true for Markdown alone, anywhere, renamed too; false with a script among it, a code file renamed to .md, and for an empty diff", async (context) => {
    const c = setup(context);
    const { git, commit } = c;
    const on = (name, change) => {
      git("checkout", "-qb", name, "dev");
      change();
    };
    const renamed = (from, to) => () => {
      git("mv", from, to);
      git("commit", "-qm", "rename");
    };
    on("docs", () => commit({ "docs/x.md": "d", "plans/p.md": "p", "AGENTS.md": "a" }, "t"));
    on("docs-renamed", renamed("README.md", "NOTES.md"));
    on("with-mjs", () => commit({ "docs/x.md": "d", "loops/t.mjs": "x" }, "t"));
    on("with-sh", () => commit({ "docs/x.md": "d", "loops/t.sh": "x" }, "t"));
    on("code-renamed", renamed("web/a.ts", "web/a.md"));
    on("empty", () => {});
    const branches = "docs docs-renamed with-mjs with-sh code-renamed empty";
    const { stdout } = await lib(c, `for b in ${branches}; do ! docs_only dev "$b" || echo "$b"; done`);
    c.expect(stdout.trim().split("\n")).toEqual(["docs", "docs-renamed"]);
  });
});

describe.concurrent("CI's two lists on dev", () => {
  // CI's two lists, where the config the throwaway repo runs on keeps them.
  const { paths } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const QUARANTINE = paths.quarantine;
  const LISTS = [QUARANTINE, paths.brakeList];
  // As pr.sh and ready.sh ask the drift, and as sync asks the lists.
  const DRIFT = 'node loops/landing/trunk-drift.ts drift . prd/throwaway-x dev "${drift_skipped[@]}"';
  const listsToTake = (c) => listsToSync(gitIn(c.repo, "ignore"), "prd/throwaway-x", "dev", LISTS);

  it("a dev commit changing only one of them is not drift; sync takes those the branch didn't change", async (context) => {
    const c = setup(context);
    c.branch({ "web/b.ts": "2" });
    c.expect(listsToTake(c)).toEqual([]);
    for (const list of LISTS) {
      c.commit({ [list]: "a line\n" }, "chore(backlog): filed from CI");
      c.expect((await lib(c, DRIFT)).stdout, list).toBe("");
    }
    c.commit({ "web/a.ts": "changed" }, "real work");
    c.expect((await lib(c, DRIFT)).stdout.trim()).toBe("web/a.ts");

    // The lists sync takes: those dev changed and the branch didn't.
    c.expect(listsToTake(c)).toEqual(LISTS);
    c.git("checkout", "-q", "prd/throwaway-x");
    c.commit({ [QUARANTINE]: "its own\n" }, "the branch's own list");
    c.git("checkout", "-q", "dev");
    c.expect(listsToTake(c)).toEqual([paths.brakeList]);
  });
});

describe.concurrent("land.sh on the PR path", () => {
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
  const reviewedThenSynced = ({ git, commit, branch }) => {
    branch({ "web/b.ts": "2" });
    const reviewed = git("rev-parse", "prd/throwaway-x");
    commit({ "web/dev.ts": "dev moved" }, "dev work");
    git("push", "-q", "origin", "dev");
    git("checkout", "-q", "prd/throwaway-x");
    git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
    git("checkout", "-q", "dev");
    return reviewed;
  };

  it(
    "lands on a clean verdict carried over a dev merge, pinned to the merged tip, and refuses it stale once the branch adds work",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect, git, commit, landWith } = c;
      const reviewed = reviewedThenSynced(c);
      const tip = git("rev-parse", "prd/throwaway-x");
      const runs = verdictRuns(c);
      const r = await landWith(reviewedClean(reviewed), "--force", "--by-user");
      expect(runs()).toBe(1);
      expect(r.stdout).toContain(`codex: clean on ${tip.slice(0, 7)} (carried from ${reviewed.slice(0, 7)}`);
      expect(r.stdout).toContain(`--match-head-commit ${tip}`);
      expect(r.status).toBe(0);
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "web/b.ts": "3" }, "more work");
      git("checkout", "-q", "dev");
      const stale = await landWith(reviewedClean(reviewed), "--force", "--by-user");
      expect(stale.status).not.toBe(0);
      expect(stale.stderr).toEqual(lineWith("PR #7", "codex: stale", "not carried: ", "isn't a merge"));
    },
  );

  it("refuses when the verdict's run fails or prints nothing", TWO_LANDINGS, async (context) => {
    const c = setup(context);
    c.branch({ "web/b.ts": "2" });
    const clean = reviewedClean(c.git("rev-parse", "prd/throwaway-x"));
    for (const says of ["exit 1", "exit 0"]) {
      const runs = verdictRuns(c, says);
      const r = await c.landWith(clean, "--force", "--by-user");
      c.expect(r.status, says).toBe(1);
      c.expect(runs(), says).toBe(1);
      c.expect(r.stdout, says).not.toContain("--match-head-commit");
    }
  });
});

// RISA-3669: a code PR whose head is behind the local tip (a review fix merged after
// Codex's clean verdict) isn't refused as stale-head: land pushes the tip, asks Codex
// through review.sh (stubbed here: it logs its call and, with REVIEW_SAYS=clean, leaves
// Codex's clean summary on origin's head, which the stub gh reads from COMMENTS_FILE),
// and lands on a clean verdict, else refuses with cause codex.
describe.concurrent("land.sh over a stale PR head with a review due", () => {
  const REVIEW_STUB = `#!/usr/bin/env bash
echo "$*" >> "$REVIEW_LOG"
case $REVIEW_SAYS in
  clean) sha=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '[{"author":{"login":"chatgpt-codex-connector"},"body":"<!-- codex-review-state:v1 {\\\\"code_review\\\\":{\\\\"commit_sha\\\\":\\\\"%s\\\\",\\\\"status\\\\":\\\\"completed\\\\"}} -->","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}]' "$sha" > "$COMMENTS_FILE" ;;
  finding) exit 1 ;;
  *) exit 75 ;;
esac
`;
  /** The review.sh stub on dev, and the stub gh reading Codex's comments from COMMENTS_FILE. */
  const stubs = ({ git, commit, root }) => {
    commit({ "loops/landing/review.sh": REVIEW_STUB }, "chore: stub review.sh");
    git("push", "-q", "origin", "dev");
    const gh = join(root, "bin", "gh");
    writeFileSync(
      gh,
      readFileSync(gh, "utf8").replace(
        "\n",
        `\n[[ ! -s "$COMMENTS_FILE" ]] || PR_COMMENTS=$(cat "$COMMENTS_FILE")\n`,
      ),
    );
  };
  /** Codex's summary comment on `sha`, its review `status`, as comments.json. */
  const summary = ({ root }, sha, status) =>
    writeFileSync(
      join(root, "comments.json"),
      JSON.stringify([
        {
          author: { login: "chatgpt-codex-connector" },
          body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status } })} -->`,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ]),
    );
  /** prd/throwaway-x pushed and reviewed clean at its first commit, then a local fix on top. */
  const staleHead = (c) => {
    const { git, commit, branch } = c;
    stubs(c);
    branch({ "web/b.ts": "2" });
    const reviewed = git("rev-parse", "prd/throwaway-x");
    git("push", "-q", "origin", "prd/throwaway-x");
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "3" }, "fix: the review's finding");
    git("checkout", "-q", "dev");
    // Codex's clean verdict on the reviewed head, which the push stales.
    summary(c, reviewed, "completed");
    return { reviewed, tip: git("rev-parse", "prd/throwaway-x") };
  };
  const landStale = async (c, says, extra = {}, ...args) => {
    const { root, landWith } = c;
    const log = join(root, "review.log");
    rmSync(log, { force: true });
    const r = await landWith(
      {
        PR_HEAD_REMOTE: "1",
        RISA_LAND_HEAD_SLEEP: "0",
        REVIEW_SAYS: says,
        REVIEW_LOG: join(root, "review.log"),
        COMMENTS_FILE: join(root, "comments.json"),
        ...extra,
      },
      "--force",
      "--by-user",
      ...args,
    );
    const reviews = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    const ends = readFileSync(join(root, "run-log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "land-end");
    return { r, reviews, end: ends.at(-1) };
  };

  // What each answer of a review means is pr-ready.test.mjs's; one landing for each way to one.
  it(
    "refuses stale-head when the push fails, asking Codex nothing, and with cause codex when the review it asked for has a finding; on a clean verdict goes on to the merge pinned to the tip",
    LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect, git } = c;
      const { reviewed, tip } = staleHead(c);
      const origins = (sha) => git("push", "-q", "-f", "origin", `${sha}:refs/heads/prd/throwaway-x`);
      // origin's copy moved elsewhere, off the local tip: the never-forced push is refused.
      origins(git("commit-tree", `${reviewed}^{tree}`, "-p", reviewed, "-m", "elsewhere"));
      const unpushed = await landStale(c, "clean");
      expect(unpushed.r.status).not.toBe(0);
      expect(unpushed.end?.cause).toBe("stale-head");
      expect(unpushed.reviews).toEqual([]);

      origins(reviewed);
      const finding = await landStale(c, "finding");
      expect(finding.r.status).not.toBe(0);
      // Asked once; the findings are then read, for those below P1 to be filed (RISA-6054).
      expect(finding.reviews).toEqual(["prd/throwaway-x --again --wait 20", "prd/throwaway-x --json"]);
      expect(finding.end?.cause).toBe("codex");
      expect(finding.r.stdout).not.toContain("--match-head-commit");

      origins(reviewed);
      const { r, reviews } = await landStale(c, "clean");
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(git("ls-remote", "origin", "refs/heads/prd/throwaway-x").split(/\s+/)[0]).toBe(tip);
      expect(reviews).toEqual(["prd/throwaway-x --again --wait 20"]);
      expect(r.stdout).toContain(`--match-head-commit ${tip}`);
    },
  );

  // RISA-3763: Codex's review still running on the PR's head (its tip, pushed) is waited
  // for inside the landing, without asking again (no --again, so no second `@codex review`).
  const runningHead = (c) => {
    stubs(c);
    c.branch({ "web/b.ts": "2" });
    const tip = c.git("rev-parse", "prd/throwaway-x");
    c.git("push", "-q", "origin", "prd/throwaway-x");
    summary(c, tip, "running");
    return tip;
  };
  const WAIT = { RISA_LAND_REVIEW_WAIT: "1" };

  it(
    "waits for a review running on the tip, unasked: refuses with cause codex, naming the wait, when it never answers, on a topic wave too, and lands on its clean verdict",
    LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect } = c;
      const tip = runningHead(c);
      const wave = { PRD_ROW: JSON.stringify({ name: "throwaway-x", flags: [] }) };
      const never = await landStale(c, "timeout", { ...WAIT, ...wave });
      expect(never.r.status).not.toBe(0);
      expect(never.reviews).toEqual(["prd/throwaway-x --wait 1"]);
      expect(never.end?.cause).toBe("codex");
      expect(never.r.stderr).toEqual(lineWith("Codex", "after waiting"));
      expect(never.r.stdout).not.toContain("--match-head-commit");

      const runs = verdictRuns(c);
      const { r, reviews } = await landStale(c, "clean", WAIT);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(runs()).toBe(2); // the PR's read and the one after the review
      expect(reviews).toEqual(["prd/throwaway-x --wait 1"]);
      expect(r.stdout).toContain(`--match-head-commit ${tip}`);
    },
  );
});

// The migration clash check (landing/land-migrations.ts) in land's last gate: a branch's new
// migration must number above the trunk's, even under --force --by-user. The project's
// folder is set (paths.migrations), apart from the template's copied db/migrations.
describe.concurrent("land.sh's migration check", () => {
  const FOLDER = "data/migrations";
  const migrationBranch = ({ config, git, commit, branch }, name) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.paths.migrations = FOLDER;
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    commit({ [`${FOLDER}/001-a.sql`]: "a", [`${FOLDER}/002-y.sql`]: "y" }, "trunk migrations");
    git("push", "-q", "origin", "dev");
    branch({ [`${FOLDER}/${name}`]: "x" });
    git("tag", "trunk-before");
  };
  const landReviewed = ({ git, landWith }) => {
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

  it(
    "refuses a branch adding a number the trunk has, names the next and merges nothing, then lands it at that number",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect, git } = c;
      migrationBranch(c, "002-x.sql");
      const r = await landReviewed(c);
      const dev = git("rev-parse", "trunk-before");
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith("migration clash", `${FOLDER}/002-x.sql`, "002 is already"));
      expect(r.stderr).toEqual(lineWith("next free", "003"));
      expect(r.stdout).not.toContain("It would push");
      expect(git("rev-parse", "dev")).toBe(dev);
      expect(git("rev-parse", "origin/dev")).toBe(dev);
      git("checkout", "-q", "prd/throwaway-x");
      git("mv", `${FOLDER}/002-x.sql`, `${FOLDER}/003-x.sql`);
      git("commit", "-q", "--amend", "-m", "work");
      git("checkout", "-q", "dev");
      const next = await landReviewed(c);
      expect(next.stderr).not.toContain("migration clash");
      expect(next.stdout).toContain("It would push");
      expect(next.status).toBe(0);
    },
  );
});

describe.concurrent("land.sh's doc budget", () => {
  // A copy of the case's config with a change, its data files beside it.
  const withConfig = ({ root, config }, change) => {
    const raw = JSON.parse(readFileSync(config, "utf8"));
    change(raw);
    writeFileSync(join(root, "budget.json"), JSON.stringify(raw));
    for (const rel of [raw.paths.tierData, raw.paths.checkPlanRules]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      cpSync(join(dirname(config), rel), join(root, rel));
    }
    return { RISA_CONFIG: join(root, "budget.json") };
  };

  it(
    "tells a budget hook that failed to run from a breach, and refuses a mistyped hooks key",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect, branch, landWith } = c;
      branch({ "docs/x.md": "d" });
      // One that can't be parsed, or that reads a name of land.sh's own, is no breach either, nor a pass.
      for (const [hook, exit] of [
        ["if then", 2],
        ['echo "$main"; :', 127],
      ]) {
        const failed = await landWith(withConfig(c, (cf) => (cf.hooks.docBudget = hook)));
        expect(failed.status, failed.stderr + failed.stdout).toBe(1);
        expect(failed.stderr).toEqual(lineWith("docBudget", "failed to run", `exit ${exit}`));
        expect(failed.stderr).not.toContain("grows a doc");
      }
      // Not skipped: the key it can't read stops the landing.
      const r = await landWith(
        withConfig(c, (cf) => {
          cf.hooks.docBuget = "sh -c 'exit 0'";
          delete cf.hooks.docBudget;
        }),
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/hooks\.docBuget: unknown key/);
      expect(r.stdout).not.toContain("It would push");
    },
  );

  // RISA-1838: a budget of BUDGET bytes over docs/a.md and docs/b.md together, read
  // at the hook's --head; each call logs its base and head. The branch grows a.md,
  // dev (unsynced, on a file the branch doesn't touch) grows b.md.
  const budgetHook = ({ root, git, commit, branch }) => {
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
  const landBudget = async (c, budget, extra = {}) => {
    rmSync(join(c.root, "budget.log"), { force: true });
    const r = await c.landWith({
      ...withConfig(c, (cf) => (cf.hooks.docBudget = `sh ${join(c.root, "budget.sh")}`)),
      BUDGET_LOG: join(c.root, "budget.log"),
      BUDGET: String(budget),
      ...extra,
    });
    const calls = readFileSync(join(c.root, "budget.log"), "utf8").trim().split("\n");
    return { r, calls };
  };
  const devGrows = ({ git, commit }) => {
    commit({ "docs/b.md": "b\n".repeat(5) }, "dev work");
    git("push", "-q", "origin", "dev");
  };

  it(
    "refuses an unsynced tip whose merge with the trunk is over the budget, though each side is within it, and lands it within one",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const { expect, git } = c;
      budgetHook(c);
      devGrows(c);
      const dev = git("rev-parse", "dev");
      const { r, calls } = await landBudget(c, 14);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toEqual(lineWith("merge", "prd/throwaway-x", "origin/dev"));
      expect(r.stdout).toContain("docs: 20 B, over 14 B");
      // The exit trap's queue_leave is defined before this early refusal (RISA-1682).
      expect(r.stderr).not.toContain("command not found");
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
      expect(r.stdout).not.toContain("It would push");
      const [base, head] = calls[0].split(" ");
      expect(base).toBe("origin/dev");
      expect(git("rev-parse", `${head}^1`)).toBe(git("rev-parse", "prd/throwaway-x"));
      expect(git("rev-parse", `${head}^2`)).toBe(dev);
      expect(git("rev-parse", "dev")).toBe(dev);
      expect(git("rev-parse", "origin/dev")).toBe(dev);
      expect(git("status", "--porcelain")).toBe("");
      expect(git("worktree", "list").split("\n")).toHaveLength(1);
      // Nothing above changed the repo: the same tip under a budget the merge fits.
      const fits = await landBudget(c, 20);
      expect(fits.r.status, fits.r.stdout + fits.r.stderr).toBe(0);
      expect(fits.r.stdout).toContain("It would push");
      expect(fits.calls[0]).not.toContain("prd/throwaway-x");
    },
  );

  it("lands a topic wave's Markdown-only PR with no verdict and no code review, and says so, the hook run on its synced tip", async (context) => {
    const c = setup(context);
    budgetHook(c);
    const { r, calls } = await landBudget(c, 12, {
      PRD_ROW: JSON.stringify({ name: "throwaway-x", flags: [] }),
    });
    c.expect(r.status, r.stdout + r.stderr).toBe(0);
    c.expect(r.stdout).toContain("no review needed");
    c.expect(r.stdout).not.toContain("code review:");
    c.expect(r.stdout).toContain("It would push");
    c.expect(calls).toEqual(["dev prd/throwaway-x"]);
  });
});

// RISA-2103: a transient GitHub error at the merge is tried again in the same run; a
// merge GitHub made despite its error is read as merged, never made twice; any other
// error stops at once. FLAKY is $GH_MERGE_FLAKY's lines (land-fixture.mjs's gh).
describe.concurrent("land.sh's merge on a transient GitHub error", () => {
  const landFlaky = async ({ root, branch, landWith }, lines) => {
    branch({ "web/b.ts": "2" });
    writeFileSync(join(root, "flaky"), lines.map((l) => `${l}\n`).join(""));
    const r = await landWith(
      {
        RISA_PR_THROWAWAY: "",
        RISA_LAND_MERGE_SLEEP: "0",
        RISA_NOTICES_DIR: join(root, "notices"),
        GH_MERGE_FLAKY: join(root, "flaky"),
        GH_MERGE_LOG: join(root, "merges.log"),
      },
      "--force",
      "--no-review",
      "--by-user",
    );
    const log = join(root, "merges.log");
    const merges = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { r, merges };
  };
  // RISA-3652: a prd/ landing read its PR JSON with a node start per field, and asked
  // `gh repo view` in every subshell. PATH shims log each start.
  it(
    "tries again after a 502 and a GraphQL error, reads a merge that went in behind a 502 as merged, merges once, and reads the PR's fields and verdict in one node start and the repo view once",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const log = join(c.root, "starts.log");
      const node = join(c.root, "bin", "node");
      writeFileSync(
        node,
        `#!/bin/bash\necho "node \${*//$'\\n'/ }" >> "${log}"\nexec "${process.execPath}" "$@"\n`,
      );
      chmodSync(node, 0o755);
      const gh = join(c.root, "bin", "gh");
      writeFileSync(gh, readFileSync(gh, "utf8").replace("\n", `\necho "gh $1 $2" >> "${log}"\n`));
      const { r, merges } = await landFlaky(c, [
        "fail HTTP 502: Bad Gateway (https://api.github.com/graphql)",
        "fail GraphQL: Something went wrong while executing your query.",
        "after HTTP 502: Bad Gateway",
      ]);
      c.expect(r.status, r.stdout + r.stderr).toBe(0);
      c.expect(r.stdout).toContain("Landed prd/throwaway-x");
      c.expect(merges).toHaveLength(1);
      c.expect(c.git("rev-parse", "origin/dev")).toBe(c.git("rev-parse", "prd/throwaway-x"));
      const starts = readFileSync(log, "utf8").trim().split("\n");
      // The fields come with the verdict's line, in codex-review.ts's one run (RISA-4678).
      c.expect(starts.filter((l) => /^node \S*\/codex-review\.ts /.test(l))).toHaveLength(1);
      c.expect(starts.filter((l) => /^node -e .* (headSha|state|url)$/.test(l))).toEqual([]);
      c.expect(starts.filter((l) => l === "gh repo view")).toHaveLength(1);
    },
  );

  it(
    "stops at once on a non-transient error, merging nothing: the run log has its exit, and there is no to-test file",
    TWO_LANDINGS,
    async (context) => {
      const c = setup(context);
      const before = c.git("rev-parse", "origin/dev");
      const { r, merges } = await landFlaky(c, [
        "fail Pull request is not mergeable: the base branch policy prohibits the merge",
      ]);
      c.expect(r.status).not.toBe(0);
      c.expect(r.stderr).toContain("couldn't merge PR #7");
      c.expect(merges).toEqual([]);
      c.expect(c.git("rev-parse", "origin/dev")).toBe(before);
      c.expect(readFileSync(join(c.root, "flaky"), "utf8")).toBe("");
      const events = readFileSync(join(c.root, "run-log.jsonl"), "utf8").trim().split("\n");
      c.expect(events.map((l) => JSON.parse(l))).toMatchObject([
        { kind: "land-start" },
        { kind: "land-end", landed: false, exit: r.status },
      ]);
      c.expect(existsSync(join(c.repo, "to-test"))).toBe(false);
    },
  );
});

// RISA-3465: a plan/ landing started about 26 node and 37 git processes on this repo, each
// read or signal its own. PATH shims log each start; the counts are the bound.
describe.concurrent("land.sh's starts on a plan/ landing", () => {
  it("lands a plan/ branch with at most 14 node and 22 git starts", async (context) => {
    const c = setup(context);
    const { expect, git, commit, root, landWith } = c;
    git("checkout", "-qb", "plan/throwaway-x");
    commit({ "plans/throwaway-x-plan.md": "# Plan: x\n" }, "plan");
    git("checkout", "-q", "dev");
    git("branch", "prd/throwaway-x", "dev"); // landWith reads its tip for the stub's PR
    const log = join(root, "starts.log");
    for (const [name, real] of [
      ["node", process.execPath],
      ["git", String(runGroup("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout).trim()],
    ]) {
      writeFileSync(join(root, "bin", name), `#!/bin/bash\necho ${name} >> "${log}"\nexec "${real}" "$@"\n`);
      chmodSync(join(root, "bin", name), 0o755);
    }
    const r = await landWith({}, "plan/throwaway-x");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git("merge-base", "--is-ancestor", "plan/throwaway-x", "dev")).toBe("");
    const starts = readFileSync(log, "utf8").trim().split("\n");
    const count = (name) => starts.filter((s) => s === name).length;
    expect(count("node")).toBeLessThanOrEqual(14);
    expect(count("git")).toBeLessThanOrEqual(22);
  });
});

// RISA-3821: `plans status` of a new store topic with nothing written reads "new store
// topic, no files yet" (exit 0), neither saved nor unsaved: a plan/ branch with nothing
// committed is refused as nothing to land, never taken as landed already.
describe.concurrent("land.sh on an empty new store topic's plan/ branch", () => {
  it("refuses with nothing to land", async (context) => {
    const c = setup(context);
    const { expect, git, commit, repo, config, landWith } = c;
    // A project with a private store keeps its landing journal on the hub.
    const hub = await freshHub(join(c.root, "hub"));
    context.onTestFinished(hub.drop);
    linkHubClients(c.root);
    const stub = join(repo, "loops/commands/backlog-front.ts");
    writeFileSync(
      stub,
      `if (process.argv[2] === "plans" && process.argv[3] === "status") {
  console.log("new store topic, no files yet: write throwaway-x-plan.md, then plans save throwaway-x");
  process.exit(0);
}
${readFileSync(stub, "utf8")}`,
    );
    commit({}, "chore: the store's plans status");
    git("push", "-q", "origin", "dev");
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(
      config,
      JSON.stringify({ ...raw, inbox: { repo: join(c.root, "store.git"), planning: true } }),
    );
    git("branch", "plan/throwaway-x", "dev");
    git("branch", "prd/throwaway-x", "dev"); // landWith reads its tip for the stub's PR
    git("worktree", "add", "-q", join(repo, ".loops", "plan-throwaway-x"), "plan/throwaway-x");
    const r = await landWith({ RISA_HUB_URL: hub.url, RISA_MACHINE_NAME: "galley" }, "plan/throwaway-x");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("nothing to land");
    expect(r.stdout).not.toContain("Landed already");
  });
});
