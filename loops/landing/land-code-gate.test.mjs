// landing/land.sh's code-review gate (skeptic-placement): a topic wave (a prd/ branch whose row
// isn't standing, its diff not Markdown only) lands on a code-review go or override for
// its tip, beside Codex's verdict (RISA-4567). The throwaway repo is test-support/land-fixture.mjs's;
// the CI gate reads a green verdict on the tip from the fake gh, and Codex is clean on the tip
// unless a case says otherwise.
//
// The cases run concurrently (RISA-3630): one at a time the file ran past CI's per-file
// ceiling, each case a land.sh landing or two. Each case has its own copy of the prepared
// repo (useLandCases), its own `expect`, and its landings run async.
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";

import { GH_CI, useLandCases } from "../test-support/land-fixture.mjs";
import { codeGo } from "./land-skeptic.ts";
import { FIX_FIRST, recordVerdict } from "../review/door.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

// Each landing is land.sh end to end: some 40 node and git children, 3-5 s on a quiet
// machine and four or five times that under a load of 20, with no fixed wait to cut
// (RISA-2271, RISA-3135). A case with two landings, or one past the queue's sync, gets
// twice the default, scaled for the load; the case that lands through the merge, three.
const TWO_LANDINGS = { timeout: scaledWait(2 * BASE.testTimeout) };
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
  // Dev moves (another file) and the branch merges it.
  const syncWithDev = () => {
    commit({ "web/dev.ts": "dev moved" }, "dev work");
    git("push", "-q", "origin", "dev");
    git("checkout", "-q", BRANCH);
    git("merge", "-q", "--no-ff", "-m", "chore(throwaway-x): merge dev", "dev");
    git("checkout", "-q", "dev");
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
  return { expect, root, repo, git, commit, tipOf, store, record, landOn, refused, syncWithDev, hunkCase };
}

describe.concurrent("land's code-review gate on a topic wave", () => {
  it(
    "refuses with no code record, and with blockers, naming round 1 then round 2",
    TWO_LANDINGS,
    async (context) => {
      const { expect, tipOf, record, landOn, refused } = gate(context);
      let r = await landOn();
      refused(r);
      expect(r.stderr).toContain("--round 1");
      record("blockers", tipOf());
      r = await landOn();
      refused(r);
      expect(r.stderr).toContain("found blockers");
    },
  );

  it("carries a go over a trunk merge, and not over a code commit", TWO_LANDINGS, async (context) => {
    const { expect, git, commit, tipOf, record, landOn, refused, syncWithDev } = gate(context);
    const reviewed = tipOf();
    record("go", reviewed);
    syncWithDev();
    let r = await landOn();
    expect(passed(r), out(r)).toBe(true);
    expect(r.stdout).toContain(`carried from ${reviewed.slice(0, 7)}`);
    git("checkout", "-q", BRANCH);
    commit({ "web/b.ts": "3" }, "more work");
    git("checkout", "-q", "dev");
    r = await landOn();
    refused(r);
    expect(r.stderr).toContain("--round 1");
  });

  it(
    "carries a go over a ci/test-times.json refresh, and not when it changes another file too (RISA-2392)",
    TWO_LANDINGS,
    async (context) => {
      const { expect, git, commit, tipOf, record, landOn, refused } = gate(context);
      const reviewed = tipOf();
      record("go", reviewed);
      git("checkout", "-q", BRANCH);
      commit({ "ci/test-times.json": '{"files":{}}\n' }, "refresh the durations table");
      git("checkout", "-q", "dev");
      // The gate passes; the fixture's components verdict doesn't cover a ci/ change's full tier.
      let r = await landOn();
      expect(r.stdout, out(r)).toContain(
        `carried from ${reviewed.slice(0, 7)}: only trunk merges, docs and a ci/test-times.json refresh since`,
      );
      expect(r.stderr).not.toContain("prompt skeptic code");
      git("checkout", "-q", BRANCH);
      git("reset", "-q", "--hard", reviewed);
      commit({ "ci/test-times.json": '{"files":{}}\n', "web/c.ts": "1" }, "refresh and more");
      git("checkout", "-q", "dev");
      r = await landOn();
      refused(r);
    },
  );

  it("refuses at queue entry when a clean sync won't carry the go", async (context) => {
    const { expect, root, git, tipOf, landOn, hunkCase } = gate(context);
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
  });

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
    expect(r.stderr).toContain("prd/throwaway-x joined fixture's landing queue at place 0 (the head)");
    expect(r.stdout).toContain("land syncs prd/throwaway-x");
    expect(r.stdout).toContain(`carried from ${reviewed.slice(0, 7)}`);
    expect(readFileSync(merges, "utf8").trim()).toBe("merged");
    expect(git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0]).toBe(tipOf());
  });

  it("never carries an older go past a newer blockers verdict", async (context) => {
    const { expect, git, commit, tipOf, record, landOn, refused } = gate(context);
    record("go", tipOf());
    git("checkout", "-q", BRANCH);
    commit({ "docs/a.md": "a" }, "docs");
    const blocked = record("blockers", tipOf(), 2);
    commit({ "docs/b.md": "b" }, "more docs");
    git("checkout", "-q", "dev");
    const r = await landOn();
    refused(r);
    expect(r.stderr).toContain(`${blocked.id} found blockers`);
  });

  it("lands on an override, with its line in the report", async (context) => {
    const { expect, tipOf, record, landOn } = gate(context);
    const tip = tipOf();
    record("blockers", tip, 2);
    const over = record("override", tip, null, "RISA-9 filed urgent: the reviewer's blocker stands");
    const r = await landOn();
    expect(passed(r), out(r)).toBe(true);
    const line = `code review: override ${over.id}: RISA-9 filed urgent`;
    expect(r.stdout).toMatch(new RegExp(`The skeptic's verdicts[^]*- ${line}`));
  });

  it("lands on --by-user, noted in the report once", async (context) => {
    const { expect, landOn } = gate(context);
    const r = await landOn(["--by-user"]);
    expect(passed(r), out(r)).toBe(true);
    expect(r.stdout).toMatch(
      /The skeptic's verdicts[^]*- code review: none for \w+, landed on the user's word/,
    );
    expect(r.stdout.split("- code review: none for")).toHaveLength(2);
  });

  it("rechecks at the pre-merge point: blockers recorded for the tip during the CI wait refuse (RISA-2247)", async (context) => {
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
    const r = await landOn([], { GH_CI: join(root, "gh-ci-blocks.mjs") });
    expect(r.stdout).toContain(`code review: go on ${tip.slice(0, 7)}`);
    refused(r);
    expect(r.stderr).toContain("found blockers");
  });

  it("asks for the three yeses and the order itself: --by-user on one it can't read doesn't land (RISA-5627)", async (context) => {
    const { expect, git, commit, tipOf, record, landOn } = gate(context);
    record("blockers", tipOf(), 3);
    git("checkout", "-q", BRANCH);
    commit({ "web/b.ts": "3" }, "the fix");
    git("push", "-q", "origin", BRANCH);
    git("checkout", "-q", "dev");
    const r = await landOn(["--by-user"], { RISA_LAND_ORDER: "p9" });
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain("--order p9 doesn't land");
    expect(r.stderr).toContain("p9 can't be read");
    expect(passed(r)).toBe(false);
  });

  // RISA-2802: a crash used to exit 1, read as a no-go (and passed under --by-user).
  it("refuses on a crash in land-skeptic.ts, naming it, even with --by-user", async (context) => {
    const { expect, root, landOn } = gate(context);
    const broken = join(root, "skeptic-file");
    writeFileSync(broken, "a file where the store's folder should be");
    const r = await landOn(["--by-user"], { RISA_SKEPTIC_DIR: broken });
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain("the code gate couldn't be read (landing/land-skeptic.ts code exited 2:");
    expect(r.stderr).toContain("crashed: ENOTDIR");
    expect(r.stderr).not.toContain("    at ");
  });

  // RISA-2804: a crash (exit 2 or more) was read as a refusal, and at the queue entry its
  // stderr was folded into the no-go line. A stub land-skeptic.ts answers `check` and
  // `code`: a go on GO_TIP, else STUB_RC with a line on each stream (a crash's or, on a
  // no-go, a warning, which passes through).
  describe("a land-skeptic.ts that crashes or refuses", () => {
    const CRASH = "Error: the stub's stack line";
    // A no-go's stderr (codex-review's unloaded-config warning, say) passes through as is.
    const WARNING = "warning: the stub's config didn't load";
    const stub = (repo, goTip = "") =>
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

    it.for([
      [2, true],
      [1, false],
    ])("check mode, exit %i: a crash names its stderr, a refusal doesn't", async ([rc, crash], context) => {
      const { expect, repo, landOn } = gate(context);
      stub(repo);
      const r = await landOn(["--force", "--skeptic", "s1"], { STUB_RC: String(rc) });
      expect(r.status, out(r)).not.toBe(0);
      if (crash) {
        expect(r.stderr).toContain("land-skeptic.ts check crashed, exit 2: the stub's no-go");
        expect(r.stderr).toContain(CRASH);
        expect(r.stderr).not.toContain("refused");
      } else {
        expect(r.stderr).toContain("--force refused: the stub's no-go");
        expect(r.stderr).toContain(WARNING);
        expect(r.stderr).not.toContain("stderr: ");
      }
    });

    it.for([
      [2, true],
      [1, false],
    ])(
      "the queue entry's carry, exit %i: a crash names its stderr, a no-go doesn't",
      TWO_LANDINGS,
      async ([rc, crash], context) => {
        const { expect, repo, tipOf, landOn, hunkCase } = gate(context);
        const { env } = hunkCase(3);
        stub(repo, tipOf());
        const r = await landOn([], { ...env, STUB_RC: String(rc) });
        expect(r.status, out(r)).not.toBe(0);
        if (crash) {
          expect(r.stderr).toContain(
            `the entry carry check couldn't run (landing/land-skeptic.ts code crashed, exit 2: the stub's no-go; stderr: ${CRASH})`,
          );
          expect(r.stderr).not.toContain("won't carry");
          expect(r.stderr).not.toContain("refused");
        } else {
          expect(r.stderr).toContain(
            "its code review won't carry to the synced tip: the stub's no-go once synced",
          );
          expect(r.stderr).toContain(WARNING);
          expect(r.stderr).not.toContain("stderr: ");
        }
      },
    );
  });

  // RISA-3211: a topic wave's drift refusal names its code gate, not Codex's review --wait.
  it("a PR-path drift refusal's hint names no Codex review", async (context) => {
    const { expect, git, commit, tipOf, record, landOn } = gate(context);
    record("go", tipOf());
    commit({ "web/b.ts": "dev's own" }, "dev work");
    git("push", "-q", "origin", "dev");
    const r = await landOn();
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toContain("origin/dev has moved since");
    expect(r.stderr).toContain("land again: it pushes the synced tip itself");
    expect(r.stderr).not.toMatch(/review \S+ --wait/);
  });

  // Codex's verdict stale (clean on dev, not carried): a waiting one would wait for Codex
  // inside the landing (RISA-3763).
  it("keeps Codex as a standing row's gate", async (context) => {
    const { expect, git, tipOf, record, landOn } = gate(context);
    record("go", tipOf());
    const r = await landOn([], {
      PRD_ROW: JSON.stringify({ name: TOPIC, flags: ["standing"] }),
      ...codexClean(git("rev-parse", "dev")),
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Codex's verdict on PR #7 isn't clean");
  });

  // A fix topic one builder builds is gated as a topic is, and asks Codex as a fix topic does.
  describe("a fix topic's builder (RISA-4689)", () => {
    const BUILDER = { PRD_ROW: JSON.stringify({ name: TOPIC, flags: ["standing", "builder"] }) };

    it("refuses with no code review for the tip, and lands on a go", TWO_LANDINGS, async (context) => {
      const { expect, tipOf, record, landOn, refused } = gate(context);
      refused(await landOn([], BUILDER));
      record("go", tipOf());
      const r = await landOn([], BUILDER);
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain(`code review: go on ${tipOf().slice(0, 7)}`);
    });

    it("still needs Codex's clean verdict beside its go", async (context) => {
      const { expect, git, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], { ...BUILDER, ...codexClean(git("rev-parse", "dev")) });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("Codex's verdict on PR #7 isn't clean");
    });

    it("lands on its go alone, with no --no-review, when fixTopic is off", async (context) => {
      const { expect, root, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], { ...BUILDER, PR_COMMENTS: "[]", ...machine(root, { fixTopic: false }) });
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain("codex: not asked (turned off by codexReview.fixTopic");
    });

    it("lands on its go alone, with no --no-review, when Codex is out of credits", async (context) => {
      const { expect, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], { ...BUILDER, ...NO_CREDITS });
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain("landing on its code review alone");
    });
  });

  // RISA-4567: which types wait for Codex is `codexReview`'s, every one by default.
  describe("the codexReview setting", () => {
    const STANDING = { PRD_ROW: JSON.stringify({ name: TOPIC, flags: ["standing"] }) };

    it("a topic wave with a go still needs Codex's clean verdict", async (context) => {
      const { expect, git, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], codexClean(git("rev-parse", "dev")));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("Codex's verdict on PR #7 isn't clean");
    });

    it("a topic wave with no go refuses before it waits for a silent Codex", async (context) => {
      const { landOn, refused } = gate(context);
      refused(await landOn([], { PR_COMMENTS: "[]" }));
    });

    it("a topic wave lands on its go alone when Codex is out of credits", async (context) => {
      const { expect, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], NO_CREDITS);
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain("landing on its code review alone");
    });

    it("a topic turned off lands on its go, with Codex silent", async (context) => {
      const { expect, root, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], { PR_COMMENTS: "[]", ...machine(root, { topic: false }) });
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain("codex: not asked (turned off by codexReview.topic");
    });

    it(
      "a fix topic turned off takes the code skeptic's go in Codex's place, and refuses without it",
      TWO_LANDINGS,
      async (context) => {
        const { expect, root, tipOf, record, landOn, refused } = gate(context);
        const off = { ...STANDING, PR_COMMENTS: "[]", ...machine(root, { fixTopic: false }) };
        const no = await landOn([], off);
        refused(no);
        expect(no.stderr).toContain("Codex's review is turned off by codexReview.fixTopic");
        record("go", tipOf());
        const r = await landOn([], off);
        expect(passed(r), out(r)).toBe(true);
        expect(r.stdout).toMatch(/The skeptic's verdicts[^]*- Codex's review is turned off/);
      },
    );
  });

  it("lands a Markdown-only topic diff with no record", async (context) => {
    const { expect, git, commit, landOn } = gate(context);
    git("checkout", "-q", BRANCH);
    git("reset", "-q", "--hard", "dev");
    commit({ "plans/x.md": "a plan" }, "docs");
    git("checkout", "-q", "dev");
    const r = await landOn();
    expect(passed(r), out(r)).toBe(true);
    expect(r.stdout).not.toContain("code review:");
  });

  it.for(["no-registry", "no-row"])("gates a branch with %s as a topic", async (row, context) => {
    const { landOn, refused } = gate(context);
    refused(await landOn([], { PRD_ROW: row }));
  });

  describe("a row that can't be read", () => {
    const unread = { PRD_ROW: "unread", PR_COMMENTS: "[]" };
    it("lands on a clean Codex verdict", async (context) => {
      const { expect, tipOf, landOn } = gate(context);
      const r = await landOn([], { ...unread, ...codexClean(tipOf()) });
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toContain("landing on Codex's clean verdict: the PRD row couldn't be read");
    });
    it("lands on a code go", async (context) => {
      const { expect, tipOf, record, landOn } = gate(context);
      record("go", tipOf());
      const r = await landOn([], unread);
      expect(passed(r), out(r)).toBe(true);
      expect(r.stdout).toMatch(/code review: go on \w+ \(s\d+\); the PRD row couldn't be read/);
    });
    it("refuses with neither", async (context) => {
      const { landOn, refused } = gate(context);
      refused(await landOn([], unread));
    });
  });

  it("pushes a stale PR head and lands on its go", async (context) => {
    const { expect, git, tipOf, record, landOn } = gate(context);
    const tip = tipOf();
    git("push", "-q", "origin", `${BRANCH}~1:refs/heads/${BRANCH}`);
    record("go", tip);
    const r = await landOn([], { PR_HEAD: git("rev-parse", `${BRANCH}~1`), PR_HEAD_REMOTE: "1" });
    expect(passed(r), out(r)).toBe(true);
    expect(r.stdout).toContain("for Codex to review");
    expect(git("ls-remote", "origin", `refs/heads/${BRANCH}`).split("\t")[0]).toBe(tip);
  });

  it("refuses a --local landing with no record, and lands one on a go", TWO_LANDINGS, async (context) => {
    const { expect, git, tipOf, record, landOn, refused } = gate(context);
    const dev = git("rev-parse", "dev");
    refused(await landOn(["--local"]));
    expect(git("rev-parse", "dev")).toBe(dev);
    record("go", tipOf());
    const r = await landOn(["--local"]);
    expect(r.status, out(r)).toBe(0);
    expect(git("merge-base", "--is-ancestor", BRANCH, "dev")).toBe("");
  });

  it("names the round the gate needs next: 2 after round-1 blockers, none at two round-2 blockers' tip and 3 on a fix, none past round 3 (RISA-2975, RISA-3137)", async (context) => {
    const { expect, repo, git, commit, tipOf, store, record } = gate(context);
    const roundOf = () => codeGo(store(), TOPIC, tipOf(), "dev", repo).round;
    const fix = (n) => {
      git("checkout", "-q", BRANCH);
      commit({ "web/b.ts": `fix ${n}` }, `fix ${n}`);
      git("checkout", "-q", "dev");
    };
    expect(roundOf()).toBe(1);
    record("blockers", tipOf(), 1);
    expect(roundOf()).toBe(2);
    fix(1);
    record("blockers", tipOf(), 2);
    expect(roundOf()).toBe(2);
    fix(2);
    record("blockers", tipOf(), 2);
    // At the blockers' own tip no round runs: the refusal asks for a fix first.
    const atTip = codeGo(store(), TOPIC, tipOf(), "dev", repo);
    expect(atTip.round).toBe(0);
    expect(atTip.line).toContain(FIX_FIRST);
    fix(3);
    expect(roundOf()).toBe(3);
    record("blockers", tipOf(), 3);
    fix(4);
    expect(roundOf()).toBe(4);
  });
});
