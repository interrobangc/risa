// landing/land.sh's CI gate (land.test.mjs has the rest; land-gate-brake.test.mjs its dev brake and
// its refusals before the CI wait): the shared helpers are test-support/land-gate-fixture.mjs's.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, git, commit, usePreparedLandRepo } from "./test-support/land-fixture.mjs";
import {
  TEST,
  failing,
  failed,
  filed,
  merged,
  out,
  gateHelpers,
  gateTip,
  prepareGateRepo,
} from "./test-support/land-gate-fixture.mjs";
import { recordVerdict } from "./asks/skeptics.mjs";

usePreparedLandRepo(prepareGateRepo);

describe("landing/land.sh's CI gate", () => {
  let tip;
  const { verdict, land, on } = gateHelpers(() => tip);

  beforeEach(() => {
    tip = gateTip();
  });

  it("green lands, and the report names the tier and the proposal", () => {
    const r = land(on(verdict("green")));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
    expect(r.stdout).toContain("tier components (proposed components: app code");
    expect(filed()).toEqual([]);
  });

  // RISA-3192: no workflow, no gate to force: no --force, no skeptic, no CI run asked.
  it("a project with no CI workflow lands with no CI run and no --force, and says so", () => {
    git("rm", "-qr", ".github");
    git("commit", "-qm", "no CI");
    git("push", "-q", "origin", "dev");
    git("branch", "-f", "prd/throwaway-x", "dev");
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "2" }, "work");
    git("checkout", "-q", "dev");
    tip = gateTip();
    const r = land({}, ["--local", "--tier", "components"]);
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
    expect(r.stdout).toContain("the project has no CI workflow");
  });

  it("a flake in a file the branch didn't touch lands, and is filed only after the merge", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })));
    expect(r.status, out(r)).toBe(0);
    expect(filed()).toEqual([expect.objectContaining({ merged: true })]);
  });

  it("a filing that fails after the merge exits 5 with the retry, and the landing stands", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { CI_FILE_FAIL: "1" });
    expect(r.status).toBe(5);
    expect(merged()).toBe(true);
    expect(r.stderr).toContain("pnpm prd ci file prd/throwaway-x --base");
  });

  it("a local landing pushes the trunk and files its flakes with a push", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), ["--local"]);
    expect(r.status, out(r)).toBe(0);
    expect(filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(git("ls-remote", "origin", "refs/heads/dev").split("\t")[0]).toBe(git("rev-parse", "dev"));
  });

  it("a local landing whose push origin refuses files its flakes without pushing, and its retry says so", () => {
    const hook = join(root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, "#!/usr/bin/env bash\nexit 1\n");
    chmodSync(hook, 0o755);
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), ["--local"], { CI_FILE_FAIL: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(r.stderr).toMatch(/pnpm prd ci file prd\/throwaway-x --base \w+ --run 11 --no-push/);
  });

  it("a quarantine push refused after the merge finishes the landing, prints the retry and exits 5", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { CI_FILE_UNPUSHED: "1" });
    expect(r.status, out(r)).toBe(5);
    expect(merged()).toBe(true);
    expect(filed()).toEqual([expect.objectContaining({ merged: true, push: true })]);
    expect(r.stdout).toContain("through PR #7");
    expect(out(r)).toContain("wasn't pushed");
    expect(r.stderr).toMatch(/Retry: pnpm prd ci file prd\/throwaway-x --base \w+ --run 11$/m);
  });

  it("a dev-sync failure's message carries the flake filing's retry", () => {
    const flaky = [{ job: "unit", file: TEST, name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })), [], { GH_BREAK_SYNC: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("dev-sync stopped");
    expect(r.stderr).toContain("pnpm prd land --resume prd/throwaway-x");
    expect(r.stderr).toMatch(
      /then files the flakes: `pnpm prd ci file prd\/throwaway-x --base \w+ --run 11`/,
    );
    expect(filed()).toEqual([]);
  });

  describe("landing/pr.sh's tier", () => {
    const body = () => join(root, "pr-body.md");
    const pr = (...args) =>
      spawnSync("bash", ["loops/landing/pr.sh", "throwaway-x", "-m", "feat(throwaway-x): t", ...args], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          RISA_PR_THROWAWAY: "1",
          GH_PR_BODY: body(),
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          PR_HEAD: tip,
        },
      });
    const fixture = (f) => writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...f }));

    it("puts the tier, the proposal and the tip's CI verdict in the PR body, not a local check", () => {
      fixture(on(verdict("green")));
      const r = pr();
      expect(r.status, out(r)).toBe(0);
      const text = readFileSync(body(), "utf8");
      expect(text).toContain("**Tier:** components (proposed components: app code");
      expect(text).toContain(`**CI:** verdict: green · components · ${tip.slice(0, 8)}`);
      expect(text).not.toContain("**Check:**");
    });

    it("says the landing will request a run when the tip has no verdict, and requests none", () => {
      fixture({});
      const r = pr();
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(), "utf8")).toContain(
        `**CI:** no components verdict for ${tip.slice(0, 8)}: the landing will request one`,
      );
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });

    it("refuses a tier below the proposal without --why, before anything is written", () => {
      const r = pr("--tier", "unit");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("below the proposal, components");
      expect(existsSync(body())).toBe(false);
    });

    it("names the reason in the body for a tier below the proposal", () => {
      const r = pr("--tier", "unit", "--why", "only a copy change");
      expect(r.status, out(r)).toBe(0);
      expect(readFileSync(body(), "utf8")).toMatch(
        /\*\*Tier:\*\* unit \(proposed components: .*\); below the proposal because: only a copy change/,
      );
    });
  });

  describe("landing/ready.sh's proposal", () => {
    const ready = (fixture) => {
      writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...fixture }));
      return spawnSync("bash", ["loops/landing/ready.sh", "throwaway-x"], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          PR_HEAD: tip,
        },
      });
    };
    beforeEach(() => git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x"));

    it("shows the proposal and the verdict it peeked at", () => {
      const r = ready(on(verdict("green")));
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain("Proposed tier: **components** (app code");
      expect(r.stdout).toContain(`CI: verdict: green · components · ${tip.slice(0, 8)}`);
      expect(r.stdout).not.toContain("Check:");
    });

    it("says the landing will request a run, and requests none", () => {
      const r = ready({});
      expect(r.status, out(r)).toBe(0);
      expect(r.stdout).toContain(
        `CI: no components verdict for ${tip.slice(0, 8)}: the landing will request one`,
      );
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");
    });
  });

  it("a flake in a file the branch touched refuses, names it and files nothing", () => {
    const flaky = [{ job: "unit", file: "web/b.ts", name: "wobbles", brake: false }];
    const r = land(on(verdict("flake", { flaky })));
    expect(r.status).toBe(2);
    expect(out(r)).toContain("web/b.ts: wobbles");
    expect(merged()).toBe(false);
    expect(filed()).toEqual([]);
  });

  it("file lands when blame gives every failure to dev", () => {
    const r = land({ ...on(verdict("file", { failed })), devFails: [failing] });
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("file refuses naming the branch's failing tests", () => {
    const r = land(on(verdict("file", { failed })));
    expect(r.status).toBe(2);
    expect(out(r)).toContain(`${TEST}: fails`);
    expect(merged()).toBe(false);
  });

  it.each([
    ["infra", 4],
    ["something new", 5],
  ])("a %s verdict refuses with how to retry", (kind, code) => {
    const r = land(on(verdict(kind)));
    expect(r.status, out(r)).toBe(code);
    expect(out(r)).toContain("Retry: pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(merged()).toBe(false);
    expect(filed()).toEqual([]);
  });

  it("a narrowed verdict on the tip doesn't count: the gate requests the tier", () => {
    const narrowed = verdict("green", { narrowed: true, narrowedFiles: [TEST] });
    const r = land({ ...on(narrowed), requested: verdict("infra") });
    expect(out(r)).toContain("no components verdict");
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
  });

  it("a tier below the proposal needs --why, and with it lands and prints the reason", () => {
    const low = on(verdict("green", { tier: "integration", ranTier: "integration" }));
    let r = land(low, ["--tier", "integration"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("below the proposal, components");
    expect(merged()).toBe(false);
    r = land(low, ["--tier", "integration", "--why", "only a server line moved"]);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("below the proposal because: only a server line moved");
  });

  it("--tier none over a real proposal is refused, even with a reason", () => {
    const r = land({}, ["--tier", "none", "--why", "trust me"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--force");
    expect(merged()).toBe(false);
  });

  it("a verdict for a lower tier than declared refuses", () => {
    const low = verdict("green", { tier: "full", ranTier: "integration" });
    const r = land({ ...on(low), requested: verdict("infra", { tier: "full", ranTier: "full" }) }, [
      "--tier",
      "full",
    ]);
    expect(out(r)).toContain("no full verdict");
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
  });

  it("a verdict for a higher tier than declared lands", () => {
    const r = land(on(verdict("green", { tier: "full", ranTier: "full" })));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("a tip with docs-only commits since its verdict lands", () => {
    const checked = tip;
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "docs/note.md": "n" }, "docs");
    git("checkout", "-q", "dev");
    tip = git("rev-parse", "prd/throwaway-x");
    const r = land(on(verdict("green", { commit: checked }), checked));
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
  });

  it("a code commit since the verdict doesn't keep it", () => {
    const checked = tip;
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "3" }, "more");
    git("checkout", "-q", "dev");
    tip = git("rev-parse", "prd/throwaway-x");
    const r = land({ ...on(verdict("green", { commit: checked }), checked), requested: verdict("infra") });
    expect(r.status).toBe(4);
    expect(merged()).toBe(false);
  });

  // RISA-1580: the limit comment, then Codex's 👀 on the same head (it reacts to a
  // push or an `@codex review` before it finds it has no credits).
  // RISA-2329: and on the code skeptic's go for the tip, which stands in for Codex.
  it("--no-review lands on a code go when Codex is out of credits, a newer 👀 or request apart", () => {
    recordVerdict(join(root, "skeptic"), {
      kind: "code",
      verdict: "go",
      why: "read the diff",
      topic: "throwaway-x",
      tip,
      round: 1,
    });
    const r = land(on(verdict("green")), ["--no-review"], {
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
      RISA_SKEPTIC_DIR: join(root, "skeptic"),
    });
    expect(r.status, out(r)).toBe(0);
    expect(merged()).toBe(true);
    expect(r.stdout).toContain("codex: out of credits");
    const [file] = readdirSync(join(repo, "to-test"));
    expect(readFileSync(join(repo, "to-test", file), "utf8")).toContain(
      "`--no-review`: Codex is out of credits; code review: go on " + tip.slice(0, 7),
    );
  });

  it("--recheck is gone, and says what replaced it", () => {
    const r = land({}, ["--recheck", "stale"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--tier");
  });
});
