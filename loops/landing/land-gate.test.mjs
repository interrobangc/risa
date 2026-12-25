// ./land.sh's CI gate (land.test.mjs has the rest; land-gate-brake.test.mjs its dev brake and
// its refusals before the CI wait): the shared helpers are test-support/land-gate-fixture.mjs's.
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2241).
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
import { recordVerdict } from "../review/door.ts";

const gate = useGateRepos();
const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];

describe.concurrent("landing/land.sh's CI gate", GATE_LANDING, () => {
  // A verdict for a higher tier than declared (full over components) counts: the one landing
  // proves both (RISA-3862); an exact-tier green lands in the --no-review case below.
  it("green at a higher tier than declared lands, and the report names the declared tier and the proposal", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("green", { tier: "full", ranTier: "full" })));
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
    expect(r.stdout).toContain("tier components (proposed components: app code");
    expect(g.filed()).toEqual([]);
  });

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
    expect(r.stdout).toContain("the project has no CI workflow");
  });

  it("a flake in a file the branch didn't touch lands, and is filed only after the merge", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("flake", { flaky })));
    expect(r.status, out(r)).toBe(0);
    expect(g.filed()).toEqual([expect.objectContaining({ merged: true })]);
  });

  it("a filing that fails after the merge exits 5 with the retry, and the landing stands", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("flake", { flaky })), [], { CI_FILE_FAIL: "1" });
    expect(r.status).toBe(5);
    expect(g.merged()).toBe(true);
    expect(r.stderr).toMatch(/pnpm prd ci file prd\/throwaway-x --sha \w+ --base \w+ --run 11/);
  });

  it("a local landing pushes the trunk and files its flakes with a push", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land(g.on(g.verdict("flake", { flaky })), ["--local"]);
    expect(r.status, out(r)).toBe(0);
    expect(g.filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(g.git("ls-remote", "origin", "refs/heads/dev").split("\t")[0]).toBe(g.git("rev-parse", "dev"));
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
    expect(r.stderr).toMatch(
      /then files the flakes: `pnpm prd ci file prd\/throwaway-x --sha \w+ --base \w+ --run 11`/,
    );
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

    it("puts the tier, the proposal and the tip's CI verdict in the PR body, not a local check", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      g.fixture(g.on(g.verdict("green")));
      const r = await pr(g);
      expect(r.status, out(r)).toBe(0);
      const text = readFileSync(body(g), "utf8");
      expect(text).toContain("**Tier:** components (proposed components: app code");
      expect(text).toContain(`**CI:** verdict: green · components · ${g.tip.slice(0, 8)}`);
      expect(text).not.toContain("**Check:**");
    });

    it("says the landing will request a run when the tip has no verdict, and requests none", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      g.fixture({});
      const r = await pr(g);
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(g), "utf8")).toContain(
        `**CI:** no components verdict for ${g.tip.slice(0, 8)}: the landing will request one`,
      );
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });

    it("refuses a tier below the proposal without --why, before anything is written", async ({
      expect,
      onTestFinished,
    }) => {
      const g = gate({ onTestFinished });
      const r = await pr(g, "--tier", "unit");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("below the proposal, components");
      expect(existsSync(body(g))).toBe(false);
    });

    it("names the reason in the body for a tier below the proposal", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await pr(g, "--tier", "unit", "--why", "only a copy change");
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(g), "utf8")).toMatch(
        /\*\*Tier:\*\* unit \(proposed components: .*\); below the proposal because: only a copy change/,
      );
    });
  });

  describe("landing/ready.sh's proposal", () => {
    const ready = (g, fixture) => {
      g.worktree();
      g.fixture(fixture);
      return g.run("loops/landing/ready.sh", ["throwaway-x"], { PR_HEAD: g.tip });
    };

    it("shows the proposal and the verdict it peeked at", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await ready(g, g.on(g.verdict("green")));
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("Proposed tier: **components** (app code");
      expect(r.stdout).toContain(`CI: verdict: green · components · ${g.tip.slice(0, 8)}`);
      expect(r.stdout).not.toContain("Check:");
    });

    it("says the landing will request a run, and requests none", async ({ expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      const r = await ready(g, {});
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain(
        `CI: no components verdict for ${g.tip.slice(0, 8)}: the landing will request one`,
      );
      expect(g.git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });
  });

  it("a flake in a file the branch touched refuses, names it and files nothing", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const touched = [{ job: "unit", file: "web/b.ts", name: "wobbles", brake: false }];
    const r = await g.land(g.on(g.verdict("flake", { flaky: touched })));
    expect(r.status).toBe(2);
    expect(out(r)).toContain("web/b.ts: wobbles");
    expect(g.merged()).toBe(false);
    expect(g.filed()).toEqual([]);
  });

  it("file lands when blame gives every failure to dev", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const r = await g.land({ ...g.on(g.verdict("file", { failed })), devFails: [failing] });
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
  });

  it("file refuses naming the branch's failing tests", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    // In a file the branch changed: one in a file it didn't is blame's unknown (RISA-1851).
    const own = { job: "unit", file: "web/b.ts", name: "fails" };
    const mine = { tests: [own], files: ["web/b.ts"], jobs: ["unit"], unnamedJobs: [] };
    const r = await g.land(g.on(g.verdict("file", { failed: mine })));
    expect(r.status, out(r)).toBe(2);
    expect(out(r)).toContain("web/b.ts: fails");
    expect(g.merged()).toBe(false);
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

  it("file blamed on the branch whose trunk comparison passed refuses with no sync, naming the run", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    behind(g, { [TEST]: "t2" });
    const tip = g.tip;
    const r = await g.land({ ...g.on(g.verdict("file", { failed: fails(TEST) })), devFails: [] });
    expect(r.status, out(r)).toBe(2);
    expect(r.stderr).toContain("(run 900)");
    expect(out(r)).not.toContain("syncing once");
    expect(g.git("rev-parse", "prd/throwaway-x")).toBe(tip);
    expect(g.merged()).toBe(false);
  });

  it.for([
    ["no comparison ran (a test file dev lacks)", "web/n.test.ts", {}],
    [
      "the comparison failed it too",
      TEST,
      { devFails: [failing], brake: { jobs: [], tests: [failing], files: [] } },
    ],
  ])(
    "file on a tip behind dev still syncs once when %s",
    async ([, file, over], { expect, onTestFinished }) => {
      const g = gate({ onTestFinished });
      behind(g, { [file]: "t2" });
      const { devFails, ...v } = over;
      const r = await g.land({
        ...g.on(g.verdict("file", { failed: fails(file), ...v })),
        devFails: devFails ?? [],
        requested: g.verdict("infra"),
      });
      expect(out(r)).toContain("syncing once");
      expect(out(r)).not.toContain("so a sync can't fix them");
      expect(g.merged()).toBe(false);
    },
  );

  it.for([
    ["infra", 4],
    ["something new", 5],
  ])("a %s verdict refuses with how to retry", async ([kind, code], { expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    // The gate's one fresh run for an infra verdict ends the same way (RISA-4199).
    const r = await g.land({ ...g.on(g.verdict(kind)), requested: g.verdict(kind) });
    expect(r.status, out(r)).toBe(code);
    expect(out(r)).toContain("Retry: pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(g.merged()).toBe(false);
    expect(g.filed()).toEqual([]);
  });

  it("a narrowed verdict on the tip doesn't count: the gate requests the tier", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const narrowed = g.verdict("green", { narrowed: true, narrowedFiles: [TEST] });
    const r = await g.land({ ...g.on(narrowed), requested: g.verdict("infra") });
    expect(out(r)).toContain("no components verdict");
    expect(r.status).toBe(4);
    expect(g.merged()).toBe(false);
  });

  it("a tier below the proposal needs --why, and with it lands and prints the reason", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const low = g.on(g.verdict("green", { tier: "integration", ranTier: "integration" }));
    let r = await g.land(low, ["--tier", "integration"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("below the proposal, components");
    expect(g.merged()).toBe(false);
    r = await g.land(low, ["--tier", "integration", "--why", "only a server line moved"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("below the proposal because: only a server line moved");
  });

  it("--tier none over a real proposal is refused, even with a reason", async ({
    expect,
    onTestFinished,
  }) => {
    const g = gate({ onTestFinished });
    const r = await g.land({}, ["--tier", "none", "--why", "trust me"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--force");
    expect(g.merged()).toBe(false);
  });

  it("a verdict for a lower tier than declared refuses", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const low = g.verdict("green", { tier: "full", ranTier: "integration" });
    const r = await g.land(
      { ...g.on(low), requested: g.verdict("infra", { tier: "full", ranTier: "full" }) },
      ["--tier", "full"],
    );
    expect(out(r)).toContain("no full verdict");
    expect(r.status).toBe(4);
    expect(g.merged()).toBe(false);
  });

  it("a tip with docs-only commits since its verdict lands", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const checked = g.tip;
    g.onBranch({ "docs/note.md": "n" }, "docs");
    const r = await g.land(g.on(g.verdict("green", { commit: checked }), checked));
    expect(r.status, out(r)).toBe(0);
    expect(g.merged()).toBe(true);
  });

  it("a code commit since the verdict doesn't keep it", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const checked = g.tip;
    g.onBranch({ "web/b.ts": "3" }, "more");
    const r = await g.land({
      ...g.on(g.verdict("green", { commit: checked }), checked),
      requested: g.verdict("infra"),
    });
    expect(r.status).toBe(4);
    expect(g.merged()).toBe(false);
  });

  // RISA-1580: the limit comment, then Codex's 👀 on the same head (it reacts to a
  // push or an `@codex review` before it finds it has no credits).
  // RISA-2329: and on the code skeptic's go for the tip, which stands in for Codex.
  it("--no-review lands on a code go when Codex is out of credits, a newer 👀 or request apart", async ({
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
    const r = await g.land(g.on(g.verdict("green")), ["--no-review"], {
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
    expect(r.stdout).toContain("codex: out of credits");
    const [file] = readdirSync(join(g.repo, "to-test"));
    expect(readFileSync(join(g.repo, "to-test", file), "utf8")).toContain(
      "`--no-review`: Codex is out of credits; code review: go on " + g.tip.slice(0, 7),
    );
  });

  it("--recheck is gone, and says what replaced it", async ({ expect, onTestFinished }) => {
    const g = gate({ onTestFinished });
    const r = await g.land({}, ["--recheck", "stale"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--tier");
  });
});
