// landing/land.sh's --force and --no-review (land.test.mjs has the rest; land-resume has --resume):
// the throwaway repo is test-support/land-fixture.mjs's.
//
// The cases run concurrently (RISA-3869): each is a landing or two of land.sh end to end, all
// of it node and git starts with no fixed wait to cut. Each has its own copy of the prepared
// repo (useLandCases), its own `expect`, and its landings run async.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { landDenials } from "./land-denials.ts";
import { declinesSince, markLanded } from "./land-skeptic.ts";
import { recordVerdict } from "../review/door.ts";
import { GH_CI, useLandCases } from "../test-support/land-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const BRANCH = "prd/throwaway-x";
// A case is up to six landings, most of them refused early, beside its siblings' (land-code-gate.test.mjs's limits).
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
/** A green CI verdict on SHA, by commit. */
const greenOn = (sha) => {
  const ran = { runId: "11", tier: "components", ranTier: "components", kind: "green" };
  return { [sha]: [{ id: 11, tier: "components", verdict: { version: 1, commit: sha, ...ran } }] };
};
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
  // RISA-2562: --skeptic <id>… takes every id after it, as its usage reads; the second
  // was the branch (prd/<id>). The report names the first go, as with repeated flags.
  it("--force needs a word: refused with none, on a no among several ids, on both words and on what isn't an id; lands on its gos for the tip, saying whose word it was", async (context) => {
    const { expect } = context;
    const { record, seam } = forced(context);
    const says = async (...args) => {
      const r = await seam(args);
      expect(r.status, args.join(" ")).not.toBe(0);
      return r.stderr;
    };
    const none = await says("--force");
    expect(none).toContain("--skeptic <id>");
    expect(none).toContain("--by-user");
    expect(await says("--force", "--skeptic", "notanid")).toEqual(lineWith("--skeptic", "verdict's id"));
    // (--by-user alone passes a topic wave's code review: land-code-gate.test.mjs.)
    expect(await says("--skeptic", "s1")).toEqual(lineWith("--skeptic", "go with", "--no-review"));
    expect(await says("--force", "--by-user", "--skeptic", "s1")).toContain("not both");
    const [a, b] = [record(), record({ why: "a flaky timer" })];
    const no = record({ verdict: "no", why: "a real bug" });
    expect(await says("--force", "--skeptic", a, no)).toContain("a real bug");
    const r = await seam(["--force", "--skeptic", a, b]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toEqual(lineWith(`--force: skeptic ${a} go`, "the failure is unrelated"));
  });

  it("a plain land runs the project's landCheck on the tip and refuses on it; --force skips it, and the report says so (RISA-4968)", async (context) => {
    const { expect } = context;
    const c = forced(context);
    const { root, repo, git, tip, seam, report } = c;
    const tree = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", tree, BRANCH);
    const own = JSON.parse(readFileSync(c.config, "utf8"));
    const hook = join(root, "land-check.sh");
    writeFileSync(hook, `echo "$1 $2" >> "${root}/ran"; echo the garden gate sticks; exit 3\n`);
    writeFileSync(c.config, JSON.stringify({ ...own, hooks: { ...own.hooks, landCheck: `bash ${hook}` } }));

    const refused = await seam([]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toEqual(lineWith("hooks.landCheck", tip().slice(0, 7), "exit 3"));
    expect(refused.stderr).toContain("the garden gate sticks");
    expect(readFileSync(join(root, "ran"), "utf8")).toBe(`${tree} dev\n`);
    const events = readFileSync(join(root, "run-log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(events.filter((e) => e.kind === "land-check")).toMatchObject([{ tip: tip(), result: "failed" }]);
    expect(events.at(-1)).toMatchObject({ kind: "land-end", landed: false, cause: "ci" });

    // A change of code, so that the landing leaves a report.
    writeFileSync(join(tree, "b.ts"), "2");
    await c.run("git", ["-C", tree, "add", "b.ts"]);
    await c.run("git", ["-C", tree, "commit", "-qm", "code"]);
    const landed = await seam(
      ["--force", "--no-review", "--by-user"],
      {},
      { ...unseamed, GH_MERGE_LOG: join(root, "merges") },
    );
    expect(landed.status, landed.stdout + landed.stderr).toBe(0);
    expect(report()).toEqual(lineWith("own check", "wasn't run"));
    expect(readFileSync(join(root, "ran"), "utf8").split("\n")).toHaveLength(2);
  });

  it("a landing stopped while landCheck runs ends the hook too (RISA-4968)", async (context) => {
    const { expect } = context;
    const { root, repo, git, env, config } = forced(context);
    const tree = join(repo, ".loops", "throwaway-x");
    git("worktree", "add", "-q", tree, BRANCH);
    const own = JSON.parse(readFileSync(config, "utf8"));
    const started = join(root, "hook.pid");
    const hook = join(root, "land-check.sh");
    writeFileSync(hook, `echo $$ > "${started}.new"; mv "${started}.new" "${started}"; sleep 60\n`);
    writeFileSync(config, JSON.stringify({ ...own, hooks: { ...own.hooks, landCheck: `bash ${hook}` } }));
    const args = ["--out", join(root, "phase"), "--branch", BRANCH, "--main", repo, "--loops", root];
    const child = spawnGroup(
      process.execPath,
      ["loops/landing/land-check-acts.ts", ...args, "--worktree", tree, "--trunk", "dev"],
      { cwd: repo, env: env(), stdio: "ignore", limit: 30, onFinished: context.onTestFinished },
    );
    const ended = new Promise((resolve) => child.on("close", resolve));
    await expect.poll(() => existsSync(started), { timeout: scaledWait(10_000) }).toBe(true);
    const pid = Number(readFileSync(started, "utf8"));
    child.kill("SIGTERM");
    expect(await ended).toBe(143);
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
    expect(existsSync(join(root, "phase"))).toBe(false);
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

  describe("--no-review on a code diff", () => {
    const coded = (context) => {
      const c = forced(context);
      return { ...c, tip: c.onBranch({ "web/own.ts": "own" }) };
    };

    // RISA-2534, RISA-2129: a go on tip T carries to T's plain merge of dev.
    it("is refused with neither word, on another action's go and on a no; a go for an older tip lands at its plain merge of dev, naming the carry, and refuses past a code commit of the branch's own", async (context) => {
      const { expect } = context;
      const { git, commit, record, seam, onBranch, tip: reviewed } = coded(context);
      commit({ "web/dev.ts": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      git("checkout", "-q", BRANCH);
      git("merge", "-q", "--no-ff", "-m", "merge dev", "dev");
      git("checkout", "-q", "dev");
      const go = record({ action: "no-review", tip: reviewed });
      const no = record({ action: "no-review", verdict: "no", why: "a real bug" });
      for (const [ids, why] of [
        [[], "--no-review needs"],
        [[record()], "--no-review refused"],
        [[go, no], "a real bug"],
      ]) {
        const r = await seam(["--no-review", ...ids.flatMap((id) => ["--skeptic", id])]);
        expect(r.status, why).not.toBe(0);
        expect(r.stderr).toContain(why);
      }
      const r = await seam(["--no-review", "--skeptic", go], greenOn(git("rev-parse", BRANCH)));
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(
        lineWith(`--no-review: skeptic ${go} go`, "the failure is unrelated", reviewed.slice(0, 7)),
      );
      onBranch({ "web/more.ts": "more" });
      const past = await seam(["--no-review", "--skeptic", go]);
      expect(past.status).not.toBe(0);
      expect(past.stderr).toContain(`judged ${reviewed.slice(0, 7)}`);
    });

    // RISA-2329: a standing row's branch (the fixture's row) or a hotfix lands
    // unreviewed no more: the code skeptic's review of the tip stands in for Codex.
    describe("when Codex is out of credits", () => {
      const code = (c, verdict, { tip = c.tip, topic = "throwaway-x" } = {}) =>
        recordVerdict(c.store(), { kind: "code", verdict, why: "read the diff", topic, tip, round: 1 });

      // A code go for the tip lands, noted in the report: land-gate.test.mjs's
      // "--no-review lands on a code go when Codex is out of credits".

      // A hotfix's review is recorded in its worktree, under hotfix-<name> (commands/here.ts topicOf).
      it("a hotfix is refused with no code review of the tip, a land go no stand-in, and lands on a code go recorded under its worktree's topic", async (context) => {
        const { expect } = context;
        const c = coded(context);
        const { git, commit, record } = c;
        git("checkout", "-qb", "hotfix/throwaway-y");
        commit({ "web/fix.ts": "fix" }, "fix it");
        git("checkout", "-q", "dev");
        const hot = git("rev-parse", "hotfix/throwaway-y");
        const landGo = record({ action: "no-review", tip: hot, topic: "hotfix-throwaway-y" });
        const hotLand = (...args) =>
          c.run(
            "bash",
            [
              "loops/landing/land.sh",
              "hotfix/throwaway-y",
              "--pr",
              "--no-review",
              "-m",
              "fix(loops): c",
              ...args,
            ],
            { env: c.env({ PR_HEAD: hot, ...c.ciEnv(greenOn(hot)), ...outOfCredits }) },
          );
        const before = await hotLand("--skeptic", landGo);
        expect(before.status, before.stdout + before.stderr).not.toBe(0);
        expect(before.stderr).toEqual(lineWith("out of credits", "hotfix/throwaway-y", "code skeptic"));
        expect(before.stderr).toContain(`prompt skeptic code --topic hotfix-throwaway-y --tip ${hot}`);
        code(c, "go", { tip: hot, topic: "hotfix-throwaway-y" });
        const r = await hotLand();
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toEqual(lineWith("code review: go", hot.slice(0, 7)));
      });
    });
  });

  // Without --no-review land asks Codex about the pushed tip: land.test.mjs.
  describe("a PR head behind the local tip", () => {
    const behind = (context) => {
      const c = forced(context);
      const tip = c.onBranch({ "web/b.ts": "2" });
      c.git("push", "-q", "origin", `${BRANCH}~1:refs/heads/${BRANCH}`);
      const remote = () => c.git("ls-remote", "origin", `refs/heads/${BRANCH}`).split("\t")[0];
      return { ...c, tip, remote };
    };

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
      const said = lineWith("PR #7", stale.slice(0, 7), "pushed", tip.slice(0, 7), "--no-review");
      expect(r.stdout).toEqual(said);
      expect(remote()).toBe(tip);
      expect(git("rev-parse", "origin/dev")).toBe(tip);
      expect(report()).toEqual(said);
    });
  });

  describe("where a go doesn't reach", () => {
    it("a brake on the branch's tip, or only on origin/dev's newer one, needs --by-user", async (context) => {
      const { expect } = context;
      const { git, commit, tip, record, seam } = forced(context);
      const refused = await seam(["--force", "--skeptic", record()], brakeOn(tip()));
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toEqual(lineWith("doesn't cover", "brake"));
      // origin/dev is a commit ahead of the local dev land measures against, and
      // the remote-tracking ref is stale: only a fetch sees the newer tip.
      const local = git("rev-parse", "dev");
      commit({ "notes/dev.txt": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const newer = git("rev-parse", "dev");
      git("reset", "-q", "--hard", local);
      git("update-ref", "refs/remotes/origin/dev", local);
      const ahead = await seam(["--force", "--skeptic", record()], brakeOn(newer), unseamed);
      expect(ahead.status).not.toBe(0);
      expect(ahead.stderr).toEqual(lineWith("doesn't cover", "brake", "origin/dev", newer.slice(0, 8)));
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
      expect(refused.stderr).toEqual(lineWith("brake state", "couldn't be read", "GitHub"));
      expect(refused.stderr).toContain("--force --by-user");
      // The board's path is a file: it can't be listed.
      writeFileSync(join(root, "notices"), "x");
      const noBoard = await seam(["--force", "--skeptic", record()]);
      expect(noBoard.status).not.toBe(0);
      expect(noBoard.stderr).toEqual(lineWith("couldn't read", "dev-brake notices"));
    });

    it("an unsynced tip needs --by-user, which lands a braked one too", async (context) => {
      const { expect } = context;
      const { git, commit, tip, record, seam } = forced(context);
      commit({ "web/dev.ts": "d" }, "dev work");
      git("push", "-q", "origin", "dev");
      const refused = await seam(["--force", "--skeptic", record()]);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toEqual(lineWith("doesn't cover", "unsynced tip"));
      const r = await seam(["--force", "--by-user"], brakeOn(tip()));
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("--force: ", "the user's word"));
      expect(r.stdout).toEqual(lineWith("landed", "unsynced tip"));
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
    expect(r.stdout).toContain(`--no-review: skeptic ${ids[1]} go: Codex is stuck`);
    const text = report();
    expect(text).toContain("## What the skeptic said");
    expect(text).toContain("the failure is unrelated");
    expect(text).toContain("Codex is stuck");
    expect(text).toEqual(lineWith("declining", "T_1: s"));
    expect(text).toEqual(lineWith("declining", "T_2: s"));
    expect(text).not.toContain("before the last landing");
    expect(r.stdout).toEqual(lineWith("skeptic's verdicts", "reports"));
    expect(declinesSince(store(), "throwaway-x")).toEqual([]);
  });
});
