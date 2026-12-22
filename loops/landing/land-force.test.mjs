// landing/land.sh's --force and --no-review (land.test.mjs has the rest; land-resume has --resume):
// the throwaway repo is test-support/land-fixture.mjs's.
//
// The cases run concurrently (RISA-3869): each is a landing or two of land.sh end to end, all
// of it node and git starts with no fixed wait to cut. Each has its own copy of the prepared
// repo (useLandCases), its own `expect`, and its landings run async.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { landDenials } from "./land-denials.ts";
import { declinesSince, markLanded } from "./land-skeptic.ts";
import { recordVerdict } from "../asks/skeptics.ts";
import { GH_CI, useLandCases } from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

const BRANCH = "prd/throwaway-x";
// A case is up to three landings, beside its siblings' (land-code-gate.test.mjs's limits).
const LANDINGS = { timeout: scaledWait(3 * BASE.testTimeout) };

// Every case's start, made once per file: the stub runs and the branch with a docs change.
const landCase = useLandCases((c) => {
  writeFileSync(join(c.root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(c.repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  c.branch({ "docs/x.md": "d" });
});

// Off the seam: land measures against the local dev, not origin/dev.
const unseamed = { RISA_PR_THROWAWAY: "" };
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

/**
 * A case's repo (CONTEXT's own copy) and the helpers over it.
 * @param {import("vitest").TestContext} context
 */
function forced(context) {
  const c = landCase(context);
  const { root, repo, git, commit } = c;
  const store = () => join(root, "skeptic");
  const tip = () => git("rev-parse", BRANCH);
  const record = (over = {}) =>
    recordVerdict(store(), {
      kind: "land",
      verdict: "go",
      why: "the failure is unrelated",
      topic: "throwaway-x",
      tip: tip(),
      action: "force",
      ...over,
    }).id;
  const ciEnv = (byCommit = {}) => {
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit }));
    return {
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      RISA_CI_POLL: "0",
      RISA_LOAD_GATE: "off",
      RISA_LAND_HEAD_SLEEP: "0",
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_SKEPTIC_DIR: store(),
    };
  };
  /** landing/land.sh with ARGS, the fake gh's verdicts BYCOMMIT and EXTRA in its env. */
  const seam = (args, byCommit, extra = {}) => c.landWith({ ...ciEnv(byCommit), ...extra }, ...args);
  /** Commits FILES on the branch; its new tip. */
  const onBranch = (files) => {
    git("checkout", "-q", BRANCH);
    commit(files, "code");
    git("checkout", "-q", "dev");
    return tip();
  };
  const report = () => {
    const [file] = readdirSync(join(repo, "to-test"));
    return readFileSync(join(repo, "to-test", file), "utf8");
  };
  return { ...c, store, tip, record, ciEnv, seam, onBranch, report };
}

describe.concurrent("landing/land.sh's --force and --no-review", LANDINGS, () => {
  it("--force with neither is refused, naming both", async (context) => {
    const { expect } = context;
    const { seam } = forced(context);
    const r = await seam(["--force"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--skeptic <id>");
    expect(r.stderr).toContain("--by-user");
  });

  // (--by-user's landing, named as the user's word: "a brake on the branch's tip" below.)
  it("--force lands on a go for the tip, and says whose word it was", async (context) => {
    const { expect } = context;
    const { record, seam } = forced(context);
    const r = await seam(["--force", "--skeptic", record()]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("--force: skeptic s1 go: the failure is unrelated");
  });

  // RISA-2562: --skeptic <id>… takes every id after it, as its usage reads; the second
  // was the branch (prd/<id>). The report names the first go, as with repeated flags.
  it("--skeptic takes several ids after one flag, each a go for the tip", async (context) => {
    const { expect } = context;
    const { record, seam } = forced(context);
    const [a, b] = [record(), record({ why: "a flaky timer" })];
    const r = await seam(["--force", "--skeptic", a, b]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`skeptic ${a} go`);
  });

  it("--skeptic's several ids still refuse on a no, and on a word that isn't an id", async (context) => {
    const { expect } = context;
    const { record, seam } = forced(context);
    const go = record();
    const no = record({ verdict: "no", why: "a real bug" });
    const refused = await seam(["--force", "--skeptic", go, no]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("a real bug");
    expect((await seam(["--force", "--skeptic", "notanid"])).stderr).toContain(
      "--skeptic takes a verdict's id",
    );
  });

  it("a denied land call's branch skips every --skeptic id", ({ expect }) => {
    const transcript = (command) =>
      [
        { message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command } }] } },
        {
          toolDenialKind: "automode-blocked",
          message: { content: [{ type: "tool_result", tool_use_id: "t1" }] },
        },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n");
    const prdBranch = (t) => `prd/${t}`;
    for (const command of [
      "risa land topic --force --skeptic s1 s2",
      "risa land --force --skeptic s1 s2 topic",
    ])
      expect(landDenials("", { prdBranch }, transcript(command)).map((d) => d.branch)).toEqual(["prd/topic"]);
  });

  // A go's tip, topic, action and age: skeptics.test.mjs's checker cases; land's passing
  // of them, the go above and --no-review's refusal of another action's go below.
  it("a no beside a go still refuses", async (context) => {
    const { expect } = context;
    const { record, seam } = forced(context);
    const go = record();
    const no = record({ verdict: "no", why: "a real bug" });
    const r = await seam(["--force", "--skeptic", go, "--skeptic", no]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("a real bug");
  });

  it("--skeptic and --by-user need a flag to cover, and not both", async (context) => {
    const { expect } = context;
    const { seam } = forced(context);
    // (--by-user alone passes a topic wave's code review: land-code-gate.test.mjs.)
    expect((await seam(["--skeptic", "s1"])).stderr).toContain("go with --force or --no-review");
    expect((await seam(["--force", "--by-user", "--skeptic", "s1"])).stderr).toContain("not both");
  });

  describe("--no-review on a code diff", () => {
    const coded = (context) => {
      const c = forced(context);
      return { ...c, tip: c.onBranch({ "loops/own.sh": "own" }) };
    };

    it("is refused with neither, and on another action's go", async (context) => {
      const { expect } = context;
      const { record, seam } = coded(context);
      for (const args of [["--no-review"], ["--no-review", "--skeptic", record()]]) {
        const r = await seam(args);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("--no-review");
      }
    });

    it("lands on a go", async (context) => {
      const { expect } = context;
      const { record, seam } = coded(context);
      const go = await seam(["--no-review", "--skeptic", record({ action: "no-review" })]);
      expect(go.status, go.stdout + go.stderr).toBe(0);
      expect(go.stdout).toContain("--no-review: skeptic");
    });

    it("lands on the user's word", async (context) => {
      const { expect } = context;
      const { seam } = coded(context);
      const byUser = await seam(["--no-review", "--by-user"]);
      expect(byUser.status, byUser.stderr).toBe(0);
    });

    // RISA-2534, RISA-2129: a go on tip T carries to T's plain merge of dev.
    describe("on a go for an older tip", () => {
      const merged = (context) => {
        const c = coded(context);
        const { git, tip: reviewed } = c;
        c.commit({ "web/dev.ts": "d" }, "dev work");
        git("push", "-q", "origin", "dev");
        git("checkout", "-q", BRANCH);
        git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
        git("checkout", "-q", "dev");
        return { ...c, reviewed, goOn: () => c.record({ action: "no-review", tip: reviewed }) };
      };

      it("lands at its plain merge of dev, naming the carry; a no on the merged tip refuses", async (context) => {
        const { expect } = context;
        const { record, seam, reviewed, goOn } = merged(context);
        const go = goOn();
        const no = record({ action: "no-review", verdict: "no", why: "a real bug" });
        const refused = await seam(["--no-review", "--skeptic", go, "--skeptic", no]);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toContain("a real bug");
        const r = await seam(["--no-review", "--skeptic", go]);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain(
          `--no-review: skeptic ${go} go: the failure is unrelated, carried from ${reviewed.slice(0, 7)}`,
        );
      });

      it("refuses past a code commit of the branch's own", async (context) => {
        const { expect } = context;
        const { seam, onBranch, reviewed, goOn } = merged(context);
        onBranch({ "loops/more.sh": "more" });
        const r = await seam(["--no-review", "--skeptic", goOn()]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain(`judged ${reviewed.slice(0, 7)}`);
      });
    });

    // RISA-2329: a standing row's branch (the fixture's row) or a hotfix lands
    // unreviewed no more: the code skeptic's review of the tip stands in for Codex.
    describe("when Codex is out of credits", () => {
      const code = (c, verdict, { tip = c.tip, topic = "throwaway-x" } = {}) =>
        recordVerdict(c.store(), { kind: "code", verdict, why: "read the diff", topic, tip, round: 1 });

      it("is refused with no code review of the tip, a land go no stand-in, naming the review", async (context) => {
        const { expect } = context;
        const { tip, record, seam } = coded(context);
        for (const args of [["--no-review"], ["--no-review", "--skeptic", record({ action: "no-review" })]]) {
          const r = await seam(args, {}, outOfCredits);
          expect(r.status, r.stdout + r.stderr).not.toBe(0);
          expect(r.stderr).toContain(
            "Codex is out of credits, so prd/throwaway-x lands on the code skeptic's go",
          );
          expect(r.stderr).toContain(`prompt skeptic code --topic throwaway-x --tip ${tip} --round 1`);
        }
      });

      it("is refused on blockers for the tip", async (context) => {
        const { expect } = context;
        const c = coded(context);
        const { seam } = c;
        code(c, "blockers");
        expect((await seam(["--no-review"], {}, outOfCredits)).stderr).toContain("found blockers");
      });

      // A code go for the tip lands, noted in the report: land-gate.test.mjs's
      // "--no-review lands on a code go when Codex is out of credits".

      // A hotfix's review is recorded in its worktree, under hotfix-<name> (commands/here.ts topicOf).
      it("a hotfix lands on a code go recorded under its worktree's topic", async (context) => {
        const { expect } = context;
        const c = coded(context);
        const { git, commit } = c;
        git("checkout", "-qb", "hotfix/throwaway-y");
        commit({ "loops/fix.sh": "fix" }, "fix it");
        git("checkout", "-q", "dev");
        const hot = git("rev-parse", "hotfix/throwaway-y");
        const hotLand = () =>
          c.run(
            "bash",
            ["loops/landing/land.sh", "hotfix/throwaway-y", "--pr", "--no-review", "-m", "fix(loops): c"],
            { env: c.env({ PR_HEAD: hot, ...c.ciEnv(), ...outOfCredits }) },
          );
        const before = await hotLand();
        expect(before.status, before.stdout + before.stderr).not.toBe(0);
        expect(before.stderr).toContain(`prompt skeptic code --topic hotfix-throwaway-y --tip ${hot}`);
        code(c, "go", { tip: hot, topic: "hotfix-throwaway-y" });
        const r = await hotLand();
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain(`code review: go on ${hot.slice(0, 7)}`);
      });

      it("lands on the user's word", async (context) => {
        const { expect } = context;
        const { seam } = coded(context);
        const r = await seam(["--no-review", "--by-user"], {}, outOfCredits);
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("landing on the user's word");
      });
    });
  });

  describe("a PR head behind the local tip", () => {
    const behind = (context) => {
      const c = forced(context);
      const tip = c.onBranch({ "web/b.ts": "2" });
      c.git("push", "-q", "origin", `${BRANCH}~1:refs/heads/${BRANCH}`);
      const remote = () => c.git("ls-remote", "origin", `refs/heads/${BRANCH}`).split("\t")[0];
      return { ...c, tip, remote };
    };

    // RISA-3669: without --no-review land pushes the tip for Codex to review (land.test.mjs
    // has the re-review); with no verdict on the PR at all it waits for one (RISA-3763; no
    // wait here) and then refuses on Codex's gate.
    it("pushes the tip without --no-review, then refuses on Codex's missing verdict", async (context) => {
      const { expect } = context;
      const { tip, seam, remote } = behind(context);
      const r = await seam(["--force", "--by-user"], {}, { PR_HEAD_REMOTE: "1", RISA_LAND_REVIEW_WAIT: "0" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("after waiting for Codex's running review");
      expect(remote()).toBe(tip);
    });

    // RISA-1530, RISA-1612: GitHub may name the old head for a moment after the push: the
    // fake gh does for the next READS reads.
    const lagging = async (c, reads) => {
      const lag = join(c.root, "head-lag");
      writeFileSync(lag, String(reads));
      const stale = c.remote();
      const r = await c.seam(
        ["--force", "--no-review", "--by-user"],
        {},
        { PR_HEAD_REMOTE: "1", PR_HEAD: stale, PR_HEAD_LAG: lag, ...unseamed },
      );
      return { r, stale, left: readFileSync(lag, "utf8").trim() };
    };

    it("pushes the tip under --no-review, waits for a PR head that lags the push, and lands, saying so in the report", async (context) => {
      const { expect } = context;
      const c = behind(context);
      const { git, tip, report, remote } = c;
      const { r, stale, left } = await lagging(c, 3);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(left).toBe("0");
      const said = `PR #7's head was ${stale.slice(0, 7)}: land pushed prd/throwaway-x's local tip ${tip.slice(0, 7)} to it (--no-review)`;
      expect(r.stdout).toContain(said);
      expect(remote()).toBe(tip);
      expect(git("rev-parse", "origin/dev")).toBe(tip);
      expect(report()).toContain(said);
    });

    it("still refuses a PR head that never catches up, landing nothing", async (context) => {
      const { expect } = context;
      const c = behind(context);
      const { git, tip } = c;
      const dev = git("rev-parse", "origin/dev");
      const { r, stale, left } = await lagging(c, 99);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(
        `PR #7's head is ${stale.slice(0, 7)} after the push, not prd/throwaway-x's local tip ${tip.slice(0, 7)}: nothing landed; run land again`,
      );
      expect(left).toBe("93");
      expect(git("rev-parse", "origin/dev")).toBe(dev);
    });
  });

  describe("where a go doesn't reach", () => {
    it("a brake on the branch's tip needs --by-user", async (context) => {
      const { expect } = context;
      const { tip, record, seam } = forced(context);
      const refused = await seam(["--force", "--skeptic", record()], brakeOn(tip()));
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover a brake");
      const r = await seam(["--force", "--by-user"], brakeOn(tip()));
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("--force: on the user's word");
    });

    it("a brake on dev's tip needs --by-user", async (context) => {
      const { expect } = context;
      const { git, record, seam } = forced(context);
      const dev = git("rev-parse", "dev");
      const refused = await seam(["--force", "--skeptic", record()], brakeOn(dev));
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover a brake");
    });

    it("a brake only on origin/dev's newer tip needs --by-user", async (context) => {
      const { expect } = context;
      const { git, commit, record, seam } = forced(context);
      // origin/dev is a commit ahead of the local dev land measures against, and
      // the remote-tracking ref is stale: only a fetch sees the newer tip.
      const local = git("rev-parse", "dev");
      commit({ "notes/dev.txt": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const newer = git("rev-parse", "dev");
      git("reset", "-q", "--hard", local);
      git("update-ref", "refs/remotes/origin/dev", local);
      const refused = await seam(["--force", "--skeptic", record()], brakeOn(newer), unseamed);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain(
        `doesn't cover a brake (CI reads a brake on origin/dev's tip ${newer.slice(0, 8)}`,
      );
    });

    it("a brake state that can't be read refuses a go, naming --by-user", async (context) => {
      const { expect } = context;
      const { root, record, seam } = forced(context);
      const refused = await seam(
        ["--force", "--skeptic", record()],
        {},
        { GH_CI: join(root, "no-such-stub.mjs") },
      );
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("couldn't be read (GitHub couldn't be read for");
      expect(refused.stderr).toContain("--force --by-user");
      // The board's path is a file: it can't be listed.
      writeFileSync(join(root, "notices"), "x");
      const noBoard = await seam(["--force", "--skeptic", record()]);
      expect(noBoard.status).not.toBe(0);
      expect(noBoard.stderr).toContain("couldn't read the dev-brake notices");
      const r = await seam(["--force", "--by-user"], {}, { GH_CI: join(root, "no-such-stub.mjs") });
      expect(r.status, r.stdout + r.stderr).toBe(0);
    });

    it("an unsynced tip needs --by-user", async (context) => {
      const { expect } = context;
      const { git, commit, record, seam } = forced(context);
      commit({ "web/dev.ts": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const refused = await seam(["--force", "--skeptic", record()]);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("doesn't cover an unsynced tip");
      const r = await seam(["--force", "--by-user"]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });
  });

  it("the report has the verdict and the declines since the last landing, once", async (context) => {
    const { expect } = context;
    const { store, record, seam, onBranch, report } = forced(context);
    onBranch({ "web/b.ts": "2" });
    markLanded(store(), "throwaway-x", Date.now() - 60_000);
    record({ action: "decline T_old", why: "before the last landing", now: Date.now() - 120_000 });
    record({ action: "decline T_1", why: "the guard is above it" });
    record({ action: "decline T_2", verdict: "no", why: "a real bug" });
    const ids = [record(), record({ action: "no-review", why: "Codex is stuck" })];
    const r = await seam(["--force", "--no-review", "--skeptic", ids[0], "--skeptic", ids[1]], {}, unseamed);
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
