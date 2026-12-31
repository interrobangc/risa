// landing/land.sh's code-review gate (skeptic-placement): a topic wave (a prd/ branch whose row
// isn't standing, its diff not Markdown only) lands on a code-review go or override for
// its tip, beside Codex's verdict (RISA-4567). The throwaway repo is test-support/land-fixture.mjs's;
// the CI gate reads a green verdict on the tip from the fake gh, and Codex is clean on the tip
// unless a case says otherwise. What a review and a PR come to is code-gate.test.mjs's and
// pr-ready.test.mjs's, on values; here each gate is reached once inside a landing.
//
// The cases run concurrently (RISA-3630): one at a time the file ran past CI's per-file
// ceiling, each case a land.sh landing or two. Each case has its own copy of the prepared
// repo (useLandCases), its own `expect`, and its landings run async.
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";

import { GH_CI, useLandCases } from "../test-support/land-fixture.mjs";
import { recordVerdict } from "../review/door.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { lineWith } from "../test-support/line-with.ts";

// Each landing is land.sh end to end: some 40 node and git children, 3-5 s on a quiet
// machine and four or five times that under a load of 20, with no fixed wait to cut
// (RISA-2271, RISA-3135). A case with several landings, most of them refused early, or one
// past the queue's sync, gets three times the default, scaled for the load.
const FULL_LANDING = { timeout: scaledWait(3 * BASE.testTimeout) };

// Every case's start, made once per file: the stub runs and the branch with its own change.
const landCase = useLandCases((c) => {
  writeFileSync(join(c.root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(c.repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  c.branch({ "web/b.ts": "2" });
});

const TOPIC = "throwaway-x";
const BRANCH = `prd/${TOPIC}`;
const TOPIC_ROW = JSON.stringify({ name: TOPIC, flags: [] });
const out = (r) => r.stdout + r.stderr;
const passed = (r) => r.status === 0 && r.stdout.includes("every refusal passed");
// Codex finished clean on SHA.
const codexClean = (sha) => ({
  PR_COMMENTS: JSON.stringify([
    {
      author: { login: "chatgpt-codex-connector" },
      body: `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status: "completed" } })} -->`,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ]),
});

// Codex's latest word is that it is out of credits.
const NO_CREDITS = {
  PR_COMMENTS: JSON.stringify([
    {
      author: { login: "chatgpt-codex-connector" },
      body: "You have reached your Codex usage limits for code reviews.",
      createdAt: "2030-01-01T00:00:00Z",
      updatedAt: "2030-01-01T00:00:00Z",
    },
  ]),
};

/** The env of a machine config in ROOT with CODEXREVIEW (RISA-4567). */
const machine = (root, codexReview) => {
  const file = join(root, "machine.json");
  writeFileSync(file, JSON.stringify({ repos: [], codexReview }));
  return { RISA_MACHINE_CONFIG: file };
};

/**
 * A case's repo (CONTEXT's own copy) and the gate's helpers on it, asserting with the
 * case's own expect.
 * @param {import("vitest").TestContext} context
 */
function gate(context) {
  const { expect } = context;
  const c = landCase(context);
  const { root, repo, git, commit } = c;
  const tipOf = () => git("rev-parse", BRANCH);
  const store = () => join(root, "skeptic");
  const record = (verdict, tip, round = 1, why = "read the diff") =>
    recordVerdict(store(), { kind: "code", verdict, why, topic: TOPIC, tip, round });

  // Land with a green CI verdict on the branch's tip (or ON), Codex clean on it, on ROW.
  const landOn = (args = [], extra = {}, on = tipOf()) => {
    const fixture = join(root, "fixture.json");
    const green = {
      version: 1,
      commit: on,
      runId: "11",
      tier: "components",
      ranTier: "components",
      kind: "green",
    };
    writeFileSync(
      fixture,
      JSON.stringify({ byCommit: { [on]: [{ id: 11, tier: "components", verdict: green }] } }),
    );
    return c.landWith(
      {
        GH_CI: join(root, "gh-ci.mjs"),
        GH_CI_FIXTURE: fixture,
        RISA_CI_POLL: "0",
        RISA_NOTICES_DIR: join(root, "notices"),
        RISA_SKEPTIC_DIR: store(),
        PRD_ROW: TOPIC_ROW,
        ...codexClean(tipOf()),
        // No trunk watcher while the gate waits (its 1 s ticks outlast the stub's answer),
        // and no wait between PR head reads.
        RISA_LAND_WATCH: "off",
        RISA_LAND_HEAD_SLEEP: "0",
        ...extra,
      },
      ...args,
    );
  };
  const refused = (r) => {
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain(`prompt skeptic code --topic ${TOPIC} --tip ${tipOf()} --round`);
  };
  // RISA-2707, RISA-2711, RISA-2780: the go passed on the pre-sync tip, and a clean sync
  // that changes the topic's hunks stales it: land refuses at queue entry, before the
  // queue's wait and the head's sync; a sync the go carries over joins and lands. A sync
  // that only shifts the hunks' context carries (RISA-2947, a2086); one that changes a
  // reviewed +/- line doesn't.
  const hunkCase = (...devLines) => {
    const lines = (...changed) =>
      Array.from({ length: 12 }, (_, i) => (changed.includes(i) ? `line ${i} changed` : `line ${i}`)).join(
        "\n",
      ) + "\n";
    commit({ "web/m.ts": lines() }, "m");
    git("push", "-q", "origin", "dev");
    git("checkout", "-q", BRANCH);
    git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
    commit({ "web/m.ts": lines(1) }, "work in m");
    git("push", "-q", "origin", BRANCH);
    git("checkout", "-q", "dev");
    git("worktree", "add", "-q", join(repo, ".loops", TOPIC), BRANCH);
    const reviewed = tipOf();
    record("go", reviewed);
    commit({ "web/m.ts": lines(...devLines) }, "dev work in m");
    git("push", "-q", "origin", "dev");
    const env = {
      PR_HEAD_REMOTE: "1",
      RISA_LAND_QUEUE_FILE: join(root, "land-queue.json"),
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_LOAD_GATE: "off",
      RISA_LAND_WATCH: "off",
    };
    return { reviewed, env };
  };
  return { expect, root, repo, git, commit, tipOf, store, record, landOn, refused, hunkCase };
}

describe.concurrent("land's code-review gate on a topic wave", () => {
  // RISA-2804: a crash (exit 2 or more) was read as a refusal, and at the queue entry its
  // stderr was folded into the no-go line. A stub land-skeptic.ts answers `check` and
  // `code`: a go on GO_TIP, else STUB_RC with a line on each stream (a crash's or, on a
  // no-go, a warning, which passes through).
  const CRASH = "Error: the stub's stack line";
  const WARNING = "warning: the stub's config didn't load";
  const stub = (repo, goTip) =>
    writeFileSync(
      join(repo, "loops", "landing", "land-skeptic.ts"),
      `const [cmd, ...rest] = process.argv.slice(2);
const tip = rest[rest.indexOf("--tip") + 1];
if (cmd === "code" && tip === ${JSON.stringify(goTip)}) { console.log("code review: go on the stub's tip"); process.exit(0); }
if (cmd !== "code" && cmd !== "check") process.exit(0);
console.log("the stub's no-go");
console.error(process.env.STUB_RC === "1" ? ${JSON.stringify(WARNING)} : ${JSON.stringify(CRASH)});
process.exit(Number(process.env.STUB_RC));
`,
    );

  it(
    "refuses at queue entry when a clean sync won't carry the go; a crash in land-skeptic.ts there, or on --force's check, is named as one, no refusal",
    FULL_LANDING,
    async (context) => {
      const { expect, root, repo, git, tipOf, landOn, hunkCase } = gate(context);
      // Dev makes the PR's own change to line 1, and one beside it: the sync merges cleanly,
      // but the PR's reviewed +/- line leaves its diff, so even its zero-context diff changes.
      const { reviewed, env } = hunkCase(1, 3);
      const r = await landOn([], env);
      expect(r.status, out(r)).not.toBe(0);
      expect(r.stdout).not.toContain("land syncs");
      expect(tipOf()).toBe(reviewed);
      expect(r.stderr).toContain(`prompt skeptic code --topic ${TOPIC} --tip <the synced tip> --round 1`);
      expect(existsSync(join(root, "land-queue.json"))).toBe(false);
      expect(git("ls-remote", "origin", "refs/heads/ci/*")).toBe("");

      // Nothing above changed the repo: the same entry, and a --force, with the stub's answers.
      stub(repo, reviewed);
      const entry = await landOn([], { ...env, STUB_RC: "2" });
      expect(entry.status, out(entry)).not.toBe(0);
      expect(entry.stderr).toEqual(
        lineWith("carry check", "crashed", "exit 2", "the stub's no-go", `stderr: ${CRASH}`),
      );
      expect(entry.stderr).not.toContain("won't carry");
      const force = ["--force", "--skeptic", "s1"];
      const crashed = await landOn(force, { STUB_RC: "2" });
      expect(crashed.status, out(crashed)).not.toBe(0);
      expect(crashed.stderr).toEqual(lineWith("crashed", "exit 2", "the stub's no-go"));
      expect(crashed.stderr).toContain(CRASH);
      expect(crashed.stderr).not.toContain("refused");
      const no = await landOn(force, { STUB_RC: "1" });
      expect(no.status, out(no)).not.toBe(0);
      expect(no.stderr).toEqual(lineWith("--force refused", "the stub's no-go"));
      expect(no.stderr).toContain(WARNING);
      expect(no.stderr).not.toContain("stderr: ");
    },
  );

  it("joins the queue and lands when the sync carries the go", FULL_LANDING, async (context) => {
    const { expect, root, git, tipOf, landOn, hunkCase } = gate(context);
    // Dev's change is outside the PR's hunk context: the go carries to the synced tip.
    const { reviewed, env } = hunkCase(10);
    // Past the seam: the landing merges, so a failure after the head's code gate fails here.
    // The synced tip's CI run, which the head requests, is green.
    const fixture = join(root, "synced.json");
    const green = {
      version: 1,
      commit: "",
      runId: "902",
      tier: "components",
      ranTier: "components",
      kind: "green",
    };
    writeFileSync(
      fixture,
      JSON.stringify({
        byCommit: {},
        requested: {
          ...green,
          flaky: [],
          brake: { jobs: [], tests: [], files: [] },
          failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
        },
      }),
    );
    const merges = join(root, "merges.log");
    const r = await landOn([], {
      ...env,
      // The code go's carry alone: Codex's verdict doesn't carry over dev's change to the file.
      ...machine(root, { topic: false }),
      GH_CI_FIXTURE: fixture,
      RISA_PR_THROWAWAY: "",
      GH_MERGE_LOG: merges,
    });
    expect(r.status, out(r)).toBe(0);
    expect(r.stderr).toEqual(lineWith("prd/throwaway-x", "place 0"));
    expect(r.stdout).toContain("land syncs prd/throwaway-x");
    expect(r.stdout).toEqual(lineWith("turned off", "codexReview.topic"));
    expect(r.stdout).toContain(`carried from ${reviewed.slice(0, 7)}`);
    expect(readFileSync(merges, "utf8").trim()).toBe("merged");
    expect(git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0]).toBe(tipOf());
  });

  it("lands on --by-user, noted in the report once", async (context) => {
    const { expect, tipOf, landOn } = gate(context);
    const r = await landOn(["--by-user"]);
    expect(passed(r), out(r)).toBe(true);
    expect(r.stdout).toEqual(lineWith("- code review: none", tipOf().slice(0, 7), "the user's word"));
    expect(r.stdout.split("- code review: none")).toHaveLength(2);
  });

  // A standing row whose Codex review is off lands on the code review in its place, so it is read again too (RISA-6011).
  const standsIn = (root) => ({
    PRD_ROW: JSON.stringify({ name: TOPIC, flags: ["standing"] }),
    PR_COMMENTS: "[]",
    ...machine(root, { fixTopic: false }),
  });
  it.for([
    ["a topic wave", () => ({})],
    ["a standing row whose review stood in for Codex", standsIn],
  ])(
    "rechecks at the pre-merge point, %s: blockers recorded for the tip during the CI wait refuse (RISA-2247)",
    async ([, row], context) => {
      const { expect, root, tipOf, store, record, landOn, refused } = gate(context);
      const tip = tipOf();
      record("go", tip);
      // The CI read records the blockers once, after the first check passed.
      writeFileSync(
        join(root, "gh-ci-blocks.mjs"),
        `import { existsSync, writeFileSync } from "node:fs";
import { recordVerdict } from ${JSON.stringify(new URL("../review/door.ts", import.meta.url).pathname)};
const mark = ${JSON.stringify(join(root, "blocked-once"))};
if (!existsSync(mark)) {
  writeFileSync(mark, "");
  recordVerdict(${JSON.stringify(store())}, { kind: "code", verdict: "blockers", why: "late", topic: ${JSON.stringify(TOPIC)}, tip: ${JSON.stringify(tip)}, round: 2 });
}
await import(${JSON.stringify(join(root, "gh-ci.mjs"))});
`,
      );
      const r = await landOn([], { ...row(root), GH_CI: join(root, "gh-ci-blocks.mjs") });
      expect(r.stdout).toEqual(lineWith("code review: go", tip.slice(0, 7)));
      refused(r);
      expect(r.stderr).toContain("found blockers");
    },
  );

  describe("a hotfix on an order of the user's (RISA-5767)", () => {
    const HOTFIX = "hotfix/throwaway-y";
    /** A hotfix past round-3 blockers, its records under its worktree's topic, landed on the order p9 with ARGS. */
    const hot = (context) => {
      const c = gate(context);
      const { git, commit, store, landOn } = c;
      git("checkout", "-q", "-b", HOTFIX, "dev");
      commit({ "web/h.ts": "1" }, "the hotfix");
      const topic = "hotfix-throwaway-y";
      const tip = git("rev-parse", HOTFIX);
      recordVerdict(store(), { kind: "code", verdict: "blockers", why: "no", topic, tip, round: 3 });
      commit({ "web/h.ts": "2" }, "its fix");
      git("push", "-q", "origin", HOTFIX);
      git("checkout", "-q", "dev");
      const at = git("rev-parse", HOTFIX);
      const land = (args = [], extra = {}) =>
        landOn(
          ["--pr", "--by-user", ...args, HOTFIX],
          { PR_HEAD: at, ...codexClean(at), RISA_LAND_ORDER: "p9", ...extra },
          at,
        );
      return { ...c, land };
    };

    // Out of credits, the review's own gate asks for the order too: code-gate.test.mjs.
    it(
      "asks for the two yeses and the order, by the hotfix's own records, with Codex clean; never stands in for a review Codex can give, nor lets --by-user alone land without one",
      FULL_LANDING,
      async (context) => {
        const { expect, land } = hot(context);
        const alone = await land([], { RISA_LAND_ORDER: "" });
        expect(alone.status).not.toBe(0);
        expect(alone.stderr).toEqual(lineWith("--skeptic", "go with", "--no-review"));

        const unreviewed = { ...codexClean("0".repeat(40)), RISA_LAND_REVIEW_WAIT: "0" };
        const noReview = await land(["--no-review"], unreviewed);
        expect(noReview.status, out(noReview)).not.toBe(0);
        expect(noReview.stderr).toEqual(lineWith("--order p9", "code review alone"));

        const r = await land();
        expect(r.status, out(r)).not.toBe(0);
        expect(r.stderr).toContain("--order p9 doesn't land");
        expect(r.stderr).toContain("p9 can't be read");
        expect(passed(r)).toBe(false);
      },
    );
  });

  it("a topic wave asks for the order, on a diff of Markdown only too, which has no code review (RISA-5627)", async (context) => {
    const { expect, git, commit, landOn } = gate(context);
    git("checkout", "-q", "-B", BRANCH, "dev");
    commit({ "docs/a.md": "a" }, "docs");
    git("push", "-q", "-f", "origin", BRANCH);
    git("checkout", "-q", "dev");
    const r = await landOn(["--by-user"], { RISA_LAND_ORDER: "p9" });
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain("--order p9 doesn't land");
  });

  it("land --order asks for the order as check-and-land's does, and takes no other word beside it (RISA-6040)", async (context) => {
    const { expect, landOn } = gate(context);
    const r = await landOn(["--order", "p9"]);
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain("--order p9 doesn't land");
    for (const word of [["--by-user"], ["--force"], ["--no-review"], ["--skeptic", "s1", "--no-review"]]) {
      const both = await landOn(["--order", "p9", ...word]);
      expect(both.status, out(both)).not.toBe(0);
      expect(both.stderr).toContain("--order stands for the code review alone");
    }
  });

  // A fix topic one builder builds is gated as a topic is, and asks Codex as a fix topic does.
  describe("a fix topic's builder (RISA-4689)", () => {
    const BUILDER = { PRD_ROW: JSON.stringify({ name: TOPIC, flags: ["standing", "builder"] }) };

    it(
      "refuses with no code review for the tip before it waits for a silent Codex; on its go, pushes a stale PR head and lands with no --no-review when Codex is out of credits",
      FULL_LANDING,
      async (context) => {
        const { expect, git, tipOf, record, landOn, refused } = gate(context);
        const none = await landOn([], { ...BUILDER, PR_COMMENTS: "[]" });
        refused(none);
        expect(none.stderr).toContain("--round 1");

        const tip = tipOf();
        git("push", "-q", "origin", `${BRANCH}~1:refs/heads/${BRANCH}`);
        record("go", tip);
        const stale = { PR_HEAD: git("rev-parse", `${BRANCH}~1`), PR_HEAD_REMOTE: "1" };
        const r = await landOn([], { ...BUILDER, ...NO_CREDITS, ...stale });
        expect(passed(r), out(r)).toBe(true);
        expect(r.stdout).toEqual(
          lineWith("PR #7", stale.PR_HEAD.slice(0, 7), "pushed", tip.slice(0, 7), "Codex"),
        );
        expect(r.stdout).toEqual(lineWith("codex: ", "code review alone"));
        expect(git("ls-remote", "origin", `refs/heads/${BRANCH}`).split("\t")[0]).toBe(tip);
      },
    );
  });

  describe("a row that can't be read", () => {
    const unread = { PRD_ROW: "unread", PR_COMMENTS: "[]" };
    it("lands on a clean Codex verdict", async (context) => {
      const { expect, tipOf, landOn } = gate(context);
      const r = await landOn([], { ...unread, ...codexClean(tipOf()) });
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toEqual(lineWith("code review: none", "clean verdict", "PRD row"));
    });
  });

  // A local landing's review is asked for by the old rule: none for Markdown of any kind, one for all else (RISA-5872).
  it(
    "asks a --local landing no review of a skill's Markdown, and one of a moved Risa pin; a crash in land-skeptic.ts refuses it even with --by-user",
    FULL_LANDING,
    async (context) => {
      const { expect, root, git, commit, landOn, refused } = gate(context);
      const pin = (version) => ({ "package.json": JSON.stringify({ dependencies: { risa: version } }) });
      commit(pin("1.0.0"), "a pin");
      git("push", "-q", "origin", "dev");
      const dev = git("rev-parse", "dev");
      const from = (files) => {
        git("checkout", "-qB", BRANCH, "dev");
        commit(files, "a change");
        git("checkout", "-q", "dev");
      };
      from(pin("2.0.0"));
      refused(await landOn(["--local"]));
      // RISA-2802: a crash used to exit 1, read as a no-go (and passed under --by-user).
      const broken = join(root, "skeptic-file");
      writeFileSync(broken, "a file where the store's folder should be");
      const crashed = await landOn(["--local", "--by-user"], { RISA_SKEPTIC_DIR: broken });
      expect(crashed.status, out(crashed)).not.toBe(0);
      expect(crashed.stderr).toEqual(lineWith("code gate", "exited 2"));
      expect(crashed.stderr).toContain("crashed: ENOTDIR");
      expect(crashed.stderr).not.toContain("    at ");
      expect(git("rev-parse", "dev")).toBe(dev);
      from({ "tools/skills/x.md": "a step" });
      const landed = await landOn(["--local"]);
      expect(landed.status, out(landed)).toBe(0);
      expect(git("show", "dev:tools/skills/x.md")).toBe("a step");
    },
  );
});
