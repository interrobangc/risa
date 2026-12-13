// landing/land.sh's --force and --no-review (land.test.mjs has the rest; land-resume has --resume):
// the throwaway repo is test-support/land-fixture.mjs's.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { declinesSince, markLanded } from "./land-skeptic.ts";
import { recordVerdict } from "../asks/skeptics.mjs";
import {
  root,
  repo,
  git,
  commit,
  landWith,
  branch,
  GH_CI,
  useLandRepo,
} from "../test-support/land-fixture.mjs";

useLandRepo();

describe("landing/land.sh's --force and --no-review", () => {
  const store = () => join(root, "skeptic");
  let tip;
  const record = (over = {}) =>
    recordVerdict(store(), {
      kind: "land",
      verdict: "go",
      why: "the failure is unrelated",
      topic: "throwaway-x",
      tip,
      action: "force",
      ...over,
    }).id;
  const ciEnv = (byCommit = {}) => {
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit }));
    return {
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      RISA_CI_POLL: "0",
      RISA_LOAD_GATE: "off",
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_SKEPTIC_DIR: store(),
    };
  };
  // Off the seam: land measures against the local dev, not origin/dev.
  const unseamed = { RISA_PR_THROWAWAY: "" };
  const seam = (args, byCommit, extra = {}) => landWith({ ...ciEnv(byCommit), ...extra }, ...args);
  const brakeOn = (sha) => ({
    [sha]: [
      {
        id: 11,
        tier: "components",
        verdict: {
          version: 1,
          commit: sha,
          runId: "11",
          tier: "components",
          ranTier: "components",
          kind: "brake",
          flaky: [],
          brake: { jobs: ["unit"], tests: [], files: [] },
          failed: { tests: [], files: [], jobs: ["unit"] },
        },
      },
    ],
  });
  const outOfCredits = {
    PR_COMMENTS: JSON.stringify([
      {
        author: { login: "chatgpt-codex-connector" },
        body: "You have reached your Codex usage limits for code reviews.",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]),
  };
  const report = () => {
    const [file] = readdirSync(join(repo, "to-test"));
    return readFileSync(join(repo, "to-test", file), "utf8");
  };

  beforeEach(() => {
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    branch({ "docs/x.md": "d" });
    tip = git("rev-parse", "prd/throwaway-x");
  });

  it("--force with neither is refused, naming both", () => {
    const r = seam(["--force"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--skeptic <id>");
    expect(r.stderr).toContain("--by-user");
  });

  it("--force lands on a go for the tip, and says whose word it was", () => {
    const r = seam(["--force", "--skeptic", record()]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("--force: skeptic s1 go: the failure is unrelated");
    const byUser = seam(["--force", "--by-user"]);
    expect(byUser.status, byUser.stderr).toBe(0);
    expect(byUser.stdout).toContain("on the user's word");
  });

  // A go's tip, topic, action and age: skeptics.test.mjs's checker cases; land's passing
  // of them, the go above and --no-review's refusal of another action's go below.
  it("a no beside a go still refuses", () => {
    const go = record();
    const no = record({ verdict: "no", why: "a real bug" });
    const r = seam(["--force", "--skeptic", go, "--skeptic", no]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("a real bug");
  });

  it("--skeptic and --by-user need a flag to cover, and not both", () => {
    // (--by-user alone passes a topic wave's code review: land-code-gate.test.mjs.)
    expect(seam(["--skeptic", "s1"]).stderr).toContain("go with --force or --no-review");
    expect(seam(["--force", "--by-user", "--skeptic", "s1"]).stderr).toContain("not both");
  });

  describe("--no-review on a code diff", () => {
    beforeEach(() => {
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "loops/own.sh": "own" }, "code");
      git("checkout", "-q", "dev");
      tip = git("rev-parse", "prd/throwaway-x");
    });

    it("is refused with neither, and on another action's go", () => {
      for (const args of [["--no-review"], ["--no-review", "--skeptic", record()]]) {
        const r = seam(args);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("--no-review");
      }
    });

    it("lands on a go or the user's word", () => {
      const go = seam(["--no-review", "--skeptic", record({ action: "no-review" })]);
      expect(go.status, go.stdout + go.stderr).toBe(0);
      expect(go.stdout).toContain("--no-review: skeptic");
      const byUser = seam(["--no-review", "--by-user"]);
      expect(byUser.status, byUser.stderr).toBe(0);
    });

    // RISA-2534, RISA-2129: a go on tip T carries to T's plain merge of dev.
    describe("on a go for an older tip", () => {
      let reviewed;
      beforeEach(() => {
        reviewed = tip;
        commit({ "web/dev.ts": "d" }, "dev work");
        git("push", "-q", "origin", "dev");
        git("checkout", "-q", "prd/throwaway-x");
        git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
        git("checkout", "-q", "dev");
        tip = git("rev-parse", "prd/throwaway-x");
      });
      const goOn = () => record({ action: "no-review", tip: reviewed });

      it("lands at its plain merge of dev, naming the carry; a no on the merged tip refuses", () => {
        const go = goOn();
        const no = record({ action: "no-review", verdict: "no", why: "a real bug" });
        const refused = seam(["--no-review", "--skeptic", go, "--skeptic", no]);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toContain("a real bug");
        const r = seam(["--no-review", "--skeptic", go]);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain(
          `--no-review: skeptic ${go} go: the failure is unrelated, carried from ${reviewed.slice(0, 7)}`,
        );
      });

      it("refuses past a code commit of the branch's own", () => {
        git("checkout", "-q", "prd/throwaway-x");
        commit({ "loops/more.sh": "more" }, "more code");
        git("checkout", "-q", "dev");
        tip = git("rev-parse", "prd/throwaway-x");
        const r = seam(["--no-review", "--skeptic", goOn()]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain(`judged ${reviewed.slice(0, 7)}`);
      });
    });

    // RISA-2329: a standing row's branch (the fixture's row) or a hotfix lands
    // unreviewed no more: the code skeptic's review of the tip stands in for Codex.
    describe("when Codex is out of credits", () => {
      const code = (verdict, on = tip) =>
        recordVerdict(store(), {
          kind: "code",
          verdict,
          why: "read the diff",
          topic: "throwaway-x",
          tip: on,
          round: 1,
        });

      it("is refused with no code review of the tip, a land go no stand-in, naming the review", () => {
        for (const args of [["--no-review"], ["--no-review", "--skeptic", record({ action: "no-review" })]]) {
          const r = seam(args, {}, outOfCredits);
          expect(r.status, r.stdout + r.stderr).not.toBe(0);
          expect(r.stderr).toContain(
            "Codex is out of credits, so prd/throwaway-x lands on the code skeptic's go",
          );
          expect(r.stderr).toContain(`prompt skeptic code --topic throwaway-x --tip ${tip} --round 1`);
        }
      });

      it("is refused on blockers for the tip", () => {
        code("blockers");
        expect(seam(["--no-review"], {}, outOfCredits).stderr).toContain("found blockers");
      });

      // A code go for the tip lands, noted in the report: land-gate.test.mjs's
      // "--no-review lands on a code go when Codex is out of credits".

      // A hotfix's review is recorded in its worktree, under hotfix-<name> (commands/here.ts topicOf).
      it("a hotfix lands on a code go recorded under its worktree's topic", () => {
        git("checkout", "-qb", "hotfix/throwaway-y");
        commit({ "loops/fix.sh": "fix" }, "fix it");
        git("checkout", "-q", "dev");
        const hot = git("rev-parse", "hotfix/throwaway-y");
        const hotLand = () =>
          spawnSync(
            "bash",
            ["loops/landing/land.sh", "hotfix/throwaway-y", "--pr", "--no-review", "-m", "fix(loops): c"],
            {
              cwd: repo,
              encoding: "utf8",
              env: {
                ...process.env,
                PATH: `${join(root, "bin")}:${process.env.PATH}`,
                RISA_PR_THROWAWAY: "1",
                PR_HEAD: hot,
                ...ciEnv(),
                ...outOfCredits,
              },
            },
          );
        const before = hotLand();
        expect(before.status, before.stdout + before.stderr).not.toBe(0);
        expect(before.stderr).toContain(`prompt skeptic code --topic hotfix-throwaway-y --tip ${hot}`);
        recordVerdict(store(), {
          kind: "code",
          verdict: "go",
          why: "read the diff",
          topic: "hotfix-throwaway-y",
          tip: hot,
          round: 1,
        });
        const r = hotLand();
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain(`code review: go on ${hot.slice(0, 7)}`);
      });

      it("lands on the user's word", () => {
        const r = seam(["--no-review", "--by-user"], {}, outOfCredits);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("landing on the user's word");
      });
    });
  });

  describe("a PR head behind the local tip", () => {
    const remote = () => git("ls-remote", "origin", "refs/heads/prd/throwaway-x").split("\t")[0];
    beforeEach(() => {
      git("checkout", "-q", "prd/throwaway-x");
      commit({ "web/b.ts": "2" }, "code");
      git("checkout", "-q", "dev");
      tip = git("rev-parse", "prd/throwaway-x");
      git("push", "-q", "origin", "prd/throwaway-x~1:refs/heads/prd/throwaway-x");
    });

    // RISA-3669: without --no-review land pushes the tip for Codex to review (land.test.mjs
    // has the re-review); with no verdict on the PR at all it waits for one (RISA-3763; no
    // wait here) and then refuses on Codex's gate.
    it("pushes the tip without --no-review, then refuses on Codex's missing verdict", () => {
      const r = seam(
        ["--force", "--by-user"],
        {},
        { PR_HEAD_REMOTE: "1", RISA_LAND_HEAD_SLEEP: "0", RISA_LAND_REVIEW_WAIT: "0" },
      );
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("after waiting for Codex's running review");
      expect(remote()).toBe(tip);
    });

    it("pushes the tip under --no-review and lands, saying so in the report", () => {
      const stale = remote();
      const r = seam(["--force", "--no-review", "--by-user"], {}, { PR_HEAD_REMOTE: "1", ...unseamed });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const said = `PR #7's head was ${stale.slice(0, 7)}: land pushed prd/throwaway-x's local tip ${tip.slice(0, 7)} to it (--no-review)`;
      expect(r.stdout).toContain(said);
      expect(remote()).toBe(tip);
      expect(git("rev-parse", "origin/dev")).toBe(tip);
      expect(report()).toContain(said);
    });

    // RISA-1530, RISA-1612: GitHub may name the old head for a moment after the push.
    const lagging = (reads) => {
      const lag = join(root, "head-lag");
      writeFileSync(lag, String(reads));
      const stale = remote();
      const r = seam(
        ["--force", "--no-review", "--by-user"],
        {},
        { PR_HEAD_REMOTE: "1", PR_HEAD: stale, PR_HEAD_LAG: lag, RISA_LAND_HEAD_SLEEP: "0", ...unseamed },
      );
      return { r, stale, left: readFileSync(lag, "utf8").trim() };
    };

    it("waits for a PR head that lags the push, then lands", () => {
      const { r, left } = lagging(3);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(left).toBe("0");
      expect(git("rev-parse", "origin/dev")).toBe(tip);
    });

    it("still refuses a PR head that never catches up, landing nothing", () => {
      const dev = git("rev-parse", "origin/dev");
      const { r, stale, left } = lagging(99);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(
        `PR #7's head is ${stale.slice(0, 7)} after the push, not prd/throwaway-x's local tip ${tip.slice(0, 7)}: nothing landed; run land again`,
      );
      expect(left).toBe("93");
      expect(git("rev-parse", "origin/dev")).toBe(dev);
    });
  });

  describe("where a go doesn't reach", () => {
    it("a brake on the branch's tip needs --by-user", () => {
      const refused = seam(["--force", "--skeptic", record()], brakeOn(tip));
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover a brake");
      const r = seam(["--force", "--by-user"], brakeOn(tip));
      expect(r.status, r.stderr).toBe(0);
    });

    it("a brake on dev's tip needs --by-user", () => {
      const dev = git("rev-parse", "dev");
      const refused = seam(["--force", "--skeptic", record()], brakeOn(dev));
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover a brake");
    });

    it("a brake only on origin/dev's newer tip needs --by-user", () => {
      // origin/dev is a commit ahead of the local dev land measures against, and
      // the remote-tracking ref is stale: only a fetch sees the newer tip.
      const local = git("rev-parse", "dev");
      commit({ "notes/dev.txt": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const newer = git("rev-parse", "dev");
      git("reset", "-q", "--hard", local);
      git("update-ref", "refs/remotes/origin/dev", local);
      const refused = seam(["--force", "--skeptic", record()], brakeOn(newer), unseamed);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain(
        `doesn't cover a brake (CI reads a brake on origin/dev's tip ${newer.slice(0, 8)}`,
      );
    });

    it("a brake state that can't be read refuses a go, naming --by-user", () => {
      const refused = seam(["--force", "--skeptic", record()], {}, { GH_CI: join(root, "no-such-stub.mjs") });
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("couldn't be read (GitHub couldn't be read for");
      expect(refused.stderr).toContain("--force --by-user");
      // The board's path is a file: it can't be listed.
      writeFileSync(join(root, "notices"), "x");
      const noBoard = seam(["--force", "--skeptic", record()]);
      expect(noBoard.status).not.toBe(0);
      expect(noBoard.stderr).toContain("couldn't read the dev-brake notices");
      const r = seam(["--force", "--by-user"], {}, { GH_CI: join(root, "no-such-stub.mjs") });
      expect(r.status, r.stdout + r.stderr).toBe(0);
    });

    it("an unsynced tip needs --by-user", () => {
      commit({ "web/dev.ts": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const refused = seam(["--force", "--skeptic", record()]);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover an unsynced tip");
      const r = seam(["--force", "--by-user"]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });
  });

  it("the report has the verdict and the declines since the last landing, once", () => {
    git("checkout", "-q", "prd/throwaway-x");
    commit({ "web/b.ts": "2" }, "code");
    git("checkout", "-q", "dev");
    tip = git("rev-parse", "prd/throwaway-x");
    markLanded(store(), "throwaway-x", Date.now() - 60_000);
    record({ action: "decline T_old", why: "before the last landing", now: Date.now() - 120_000 });
    record({ action: "decline T_1", why: "the guard is above it" });
    record({ action: "decline T_2", verdict: "no", why: "a real bug" });
    const ids = [record(), record({ action: "no-review", why: "Codex is stuck" })];
    const r = seam(["--force", "--no-review", "--skeptic", ids[0], "--skeptic", ids[1]], {}, unseamed);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const text = report();
    expect(text).toContain("## What the skeptic said");
    expect(text).toContain("the failure is unrelated");
    expect(text).toContain("Codex is stuck");
    expect(text).toContain("declining Codex thread T_1: s");
    expect(text).toContain("declining Codex thread T_2: s");
    expect(text).not.toContain("before the last landing");
    expect(r.stdout).toContain("for the landing and run-through reports");
    expect(declinesSince(store(), "throwaway-x")).toEqual([]);
  });
});
