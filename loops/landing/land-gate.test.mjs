// ./land.sh's CI gate (land.test.mjs has the rest; land-gate-brake.test.mjs its dev brake and
// its refusals before the CI wait): the shared helpers are test-support/land-gate-fixture.mjs's.
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2241).
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import {
  GATE_LANDING,
  TEST,
  failing,
  failed,
  out,
  useGateRepos,
} from "../test-support/land-gate-fixture.mjs";
import { lineWith } from "../test-support/line-with.ts";
import { recordVerdict } from "../review/door.ts";

const gate = useGateRepos();
const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];

describe.concurrent("landing/land.sh's CI gate", GATE_LANDING, () => {
  // RISA-3192: no workflow, no gate to force: no --force, no skeptic, no CI run asked.
  it("a project with no CI workflow lands with no CI run and no --force, and says so", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    g.git("rm", "-qr", ".github");
    g.git("commit", "-qm", "no CI");
    g.git("push", "-q", "origin", "dev");
    g.git("branch", "-f", "prd/throwaway-x", "dev");
    g.onBranch({ "web/b.ts": "2" }, "work");
    const r = await g.land({}, ["--local", "--tier", "components"]);
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(r.stdout).toContain("no CI workflow");
  });

  it("a local landing whose push origin refuses files its flakes without pushing, and its retry says so", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const hook = join(g.root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, "#!/usr/bin/env bash\nexit 1\n");
    chmodSync(hook, 0o755);
    const r = await g.land(g.on(g.verdict("flake", { flaky })), ["--local"], { CI_FILE_FAIL: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(g.merged()).toBe(true);
    expect(r.stderr).toMatch(/pnpm prd ci file prd\/throwaway-x --sha \w+ --base \w+ --run 11 --no-push/);
  });

  it("a quarantine push refused after the merge finishes the landing, prints the retry and exits 5", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("flake", { flaky })), [], { CI_FILE_UNPUSHED: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(g.merged()).toBe(true);
    expect(g.filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(r.stdout).toContain("through PR #7");
    expect(out(r)).toContain("wasn't pushed");
    expect(r.stderr).toMatch(/Retry: pnpm prd ci file prd\/throwaway-x --sha \w+ --base \w+ --run 11$/m);
  });

  it("a dev-sync failure's message carries the flake filing's retry", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("flake", { flaky })), [], { GH_BREAK_SYNC: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("dev-sync stopped");
    expect(r.stderr).toContain("pnpm prd land --resume prd/throwaway-x");
    expect(r.stderr).toMatch(/`pnpm prd ci file prd\/throwaway-x --sha \w+ --base \w+ --run 11`/);
    expect(g.filed()).toEqual([]);
  });

  describe("landing/pr.sh's tier", () => {
    const pr = (g, ...args) =>
      g.run("loops/landing/pr.sh", ["throwaway-x", "-m", "feat(throwaway-x): t", ...args], {
        RISA_PR_THROWAWAY: "1",
        GH_PR_BODY: join(g.root, "pr-body.md"),
        PR_HEAD: g.tip,
      });
    const body = (g) => join(g.root, "pr-body.md");

    it("refuses one below the proposal without --why, before anything is written; with it, puts the tier, the proposal, the reason and the tip's CI verdict in the PR body, not a local check", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      g.fixture(g.on(g.verdict("green")));
      const refused = await pr(g, "--tier", "unit");
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toEqual(lineWith("below the proposal", "components"));
      expect(existsSync(body(g))).toBe(false);

      const r = await pr(g, "--tier", "unit", "--why", "only a copy change");
      expect(r.status, out(r)).toBe(0);
      const text = readFileSync(body(g), "utf8");
      expect(text).toEqual(
        lineWith("**Tier:** unit", "proposed components", "below the proposal", "only a copy change"),
      );
      expect(text).toContain(`**CI:** verdict: green · components · ${g.tip.slice(0, 8)}`);
      expect(text).not.toContain("**Check:**");
    });
  });

  describe("landing/ready.sh's proposal", () => {
    const ready = (g, fixture) => {
      g.worktree();
      g.fixture(fixture);
      return g.run("loops/landing/ready.sh", ["throwaway-x"], { PR_HEAD: g.tip });
    };

    it("says the landing will request a run, and requests none", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await ready(g, {});
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("Proposed tier: **components** (app code");
      expect(r.stdout).not.toContain("Check:");
      expect(r.stdout).toEqual(lineWith("CI: ", "no components verdict", g.tip.slice(0, 8), "request one"));
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });
  });

  it("file lands when blame gives every failure to dev", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const r = await g.land({ ...g.on(g.verdict("file", { failed })), devFails: [failing] });
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
  });

  // RISA-1691's sync on a red tip that lacks dev's changes, and RISA-3845's exception: a
  // failure blame gave the branch that the trunk's comparison run passed (the stub's run
  // 900) isn't one dev's tip fixed, so land refuses at once, no sync and no second run.
  /** The branch takes FILES, then dev moves past it in a file the branch doesn't touch. */
  const behind = (g, files) => {
    g.onBranch(files, "the branch's test");
    g.worktree();
    g.commit({ "web/d.ts": "d" }, "dev's own");
    g.git("push", "-q", "origin", "dev");
  };
  const fails = (file) => ({
    tests: [{ job: "unit", file, name: "fails" }],
    files: [file],
    jobs: ["unit"],
    unnamedJobs: [],
  });

  it("file refuses naming the branch's failing tests; one the trunk's comparison run passed, with no sync, naming the run", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    // In a file the branch changed: one in a file it didn't is blame's unknown (RISA-1851).
    const own = await g.land(g.on(g.verdict("file", { failed: fails("web/b.ts") })));
    expect(own.status, out(own)).toBe(2);
    expect(out(own)).toContain("web/b.ts: fails");
    expect(out(own)).not.toContain("requesting");
    expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    expect(g.merged()).toBe(false);

    behind(g, { [TEST]: "t2" });
    const tip = g.tip;
    const r = await g.land({ ...g.on(g.verdict("file", { failed: fails(TEST) })), devFails: [] });
    expect(r.status, out(r)).toBe(2);
    expect(r.stderr).toEqual(lineWith("run 900", "sync can't fix"));
    expect(out(r)).not.toContain("syncing once");
    expect(g.git("rev-parse", "prd/throwaway-x")).toBe(tip);
    expect(g.merged()).toBe(false);
  });

  // Which failures the trunk's run passed is gate.test.mjs's trunkPassed; an infra verdict's
  // refusal is land-rerun.test.mjs's.
  it("file on a tip behind dev syncs once when no comparison ran (a test file dev lacks); a verdict of an unknown kind on the synced tip refuses with how to retry", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    behind(g, { "web/n.test.ts": "t2" });
    const f = {
      ...g.on(g.verdict("file", { failed: fails("web/n.test.ts") })),
      devFails: [],
      requested: g.verdict("something new"),
    };
    const r = await g.land(f, [], { PR_HEAD_REMOTE: "1" });
    expect(out(r)).toContain("syncing once");
    expect(out(r)).not.toContain("sync can't fix");
    expect(r.status, out(r)).toBe(5);
    expect(out(r)).toContain("Retry: pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(g.merged()).toBe(false);
    expect(g.filed()).toEqual([]);
  });

  it("a run GitHub refused for billing is left to the order --local-check names: one that doesn't hold refuses (RISA-6077)", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    // The stub gh knows no jobs: a run that left no verdict has one GitHub never started.
    const bin = join(g.root, "bin");
    renameSync(join(bin, "gh"), join(bin, "gh-stub"));
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
case "$*" in
  "run view "*" --json jobs") echo '{"jobs":[{"databaseId":7,"conclusion":"failure","steps":[]}]}' ;;
  *check-runs/7/annotations) echo '[{"message":"The job was not started because recent account payments have failed"}]' ;;
  *) exec "$(dirname "$0")/gh-stub" "$@" ;;
esac
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    // No such order in the case's ledger: named to land.sh, it is asked for at the gate.
    const unheld = await g.land({}, ["--local-check", "p1"]);
    expect(unheld.status, out(unheld)).toBe(5);
    expect(unheld.stderr).toEqual(lineWith("for billing", "--local-check p1 doesn't hold", "nothing landed"));
    expect(g.merged()).toBe(false);
  });

  it("a tip with docs-only commits since its verdict lands, at a tier below the proposal with --why, whose reason it prints", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const checked = g.tip;
    g.onBranch({ "docs/note.md": "n" }, "docs");
    const low = g.verdict("green", { commit: checked, tier: "integration", ranTier: "integration" });
    const r = await g.land(g.on(low, checked), [
      "--tier",
      "integration",
      "--why",
      "only a server line moved",
    ]);
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(r.stdout).toEqual(lineWith("below the proposal", "only a server line moved"));
  });

  // RISA-1580: the limit comment, then Codex's 👀 on the same head (it reacts to a
  // push or an `@codex review` before it finds it has no credits).
  // RISA-2329: and on the code skeptic's go for the tip, which stands in for Codex.
  // RISA-3862: a verdict for a higher tier than declared (full over components) counts.
  it("--no-review lands on a code go when Codex is out of credits, a newer 👀 or request apart, on a green at a higher tier than declared; the report names the declared tier", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    recordVerdict(join(g.root, "skeptic"), {
      kind: "code",
      verdict: "go",
      why: "read the diff",
      topic: "throwaway-x",
      tip: g.tip,
      round: 1,
    });
    const green = g.verdict("green", { tier: "full", ranTier: "full" });
    const r = await g.land(g.on(green), ["--no-review"], {
      PR_COMMENTS: JSON.stringify([
        {
          author: { login: "chatgpt-codex-connector" },
          body: "You have reached your Codex usage limits for code reviews.",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
        { author: { login: "a-human" }, body: "@codex review", createdAt: "2026-01-01T00:01:00Z" },
      ]),
      PR_REACTIONS: JSON.stringify([
        {
          content: "EYES",
          createdAt: "2026-01-01T00:01:01Z",
          user: { login: "chatgpt-codex-connector[bot]" },
        },
      ]),
      RISA_SKEPTIC_DIR: join(g.root, "skeptic"),
    });
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(r.stdout).toEqual(lineWith(/^\W*codex\b.*\bcredits\b/));
    expect(r.stdout).toContain("tier components (proposed components: app code");
    expect(g.filed()).toEqual([]);
    const end = readFileSync(join(g.root, "run-log.jsonl"), "utf8")
      .split("\n")
      .find((l) => l.includes('"land-end"'));
    expect(JSON.parse(end ?? "{}").reruns).toBe(0);
    const [file] = readdirSync(join(g.repo, "to-test"));
    expect(readFileSync(join(g.repo, "to-test", file), "utf8")).toEqual(
      lineWith("`--no-review`", "out of credits", "code review: go", g.tip.slice(0, 7)),
    );
  });
});
