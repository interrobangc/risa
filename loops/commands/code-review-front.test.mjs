// The code review as the landing runs it (code-review-front.ts): a child in a real git repository, with
// a stand-in reviewer that keeps what it was given and answers what the case says, and its answer read
// back as the landing reads it. What a review comes to is review/code-review.test.mjs's.
// The records are the repo's own folder store: nothing reads the live registry or the hub.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { FIX_FIRST, NO_ROUND_4, listRecords, recordVerdict } from "../review/door.ts";
import { readAnswer } from "../landing/check-answer.ts";
import { describe as roleGets } from "../roles/door.ts";

// A case is up to three reviews, each several node starts.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

const REVIEW = join(import.meta.dirname, "code-review-front.ts");
const SKEPTIC = join(import.meta.dirname, "skeptic-front.ts");

// The reviewer, as either program: its arguments kept, its answer $FAKE_ANSWER (in the last-message file
// when it is given one, else on stdout); with $FAKE_HANG it never ends.
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify(argv));
if (process.env.FAKE_EXIT) process.exit(Number(process.env.FAKE_EXIT));
if (process.env.FAKE_CODEX_SAYS && argv[0] === "exec") {
  console.error(process.env.FAKE_CODEX_SAYS);
  process.exit(1);
}
const at = argv.indexOf("--output-last-message");
if (process.env.FAKE_HANG) setInterval(() => {}, 1000);
else if (at < 0) process.stdout.write(process.env.FAKE_ANSWER);
else fs.writeFileSync(argv[at + 1], process.env.FAKE_ANSWER);
`;
const BLOCKED =
  "blockers\nthe total is wrong\nblocker src/total.txt:1 it adds twice\nfollow-up src/total.txt:2 a long name\n";
/** BLOCKED's findings, as a record keeps them. */
const FOUND = [
  { level: "blocker", where: "src/total.txt:1", what: "it adds twice" },
  { level: "follow-up", where: "src/total.txt:2", what: "a long name" },
];

const git = (repo, ...a) => {
  const r = runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

let template, at, repo;
beforeAll(() => {
  template = tempDir("code-review-template-");
  const r = join(template, "repo");
  mkdirSync(join(r, "src"), { recursive: true });
  mkdirSync(join(r, "plans"));
  git(r, "init", "-q", "-b", "dev");
  git(r, "config", "user.email", "test@example.com");
  git(r, "config", "user.name", "Test");
  git(r, "config", "commit.gpgsign", "false");
  writeFileSync(
    join(r, "plans/backlog.md"),
    "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `t` | builder | — | — | notes |\n\n## Items\n\n### B-7 · bug · The lamp\n\n- status: ready\n- prd: t\n\nLAMP-ITEM\n",
  );
  writeFileSync(
    join(r, "plans/t-plan.md"),
    "# Plan: t\n\n| Part | Title | Wave | State | Merge |\n| ---- | ----- | ---- | ----- | ----- |\n| 1 | One | 1 | done | |\n\n## Part 1: One\n\nACCEPT-ONE\n",
  );
  writeFileSync(join(r, "src/trunk.txt"), "trunk\n");
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "init");
  git(r, "checkout", "-q", "-b", "prd/t");
  writeFileSync(join(r, "src/total.txt"), "one\n");
  writeFileSync(join(r, "src/total.test.mjs"), "test\n");
  git(r, "add", ".");
  git(r, "commit", "-q", "-m", "the total");
  for (const program of ["claude", "codex"]) {
    writeFileSync(join(template, program), FAKE);
    chmodSync(join(template, program), 0o755);
  }
});
beforeEach(() => {
  at = copyFixture(template, "code-review-", ["repo"]);
  repo = join(at, "repo");
});

const tip = () => git(repo, "rev-parse", "HEAD");
const commit = (file, text, ...more) => {
  writeFileSync(join(repo, file), text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", `change ${file}`, ...more);
  return tip();
};
/** The trunk moves in a file of its own, and the branch merges it. */
const syncTrunk = () => {
  git(repo, "checkout", "-q", "dev");
  commit("src/trunk.txt", "trunk moved\n");
  git(repo, "checkout", "-q", "prd/t");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge dev", "dev");
};
const store = () => join(at, "store");
const argvFile = () => join(at, "argv.json");
/** Whether a reviewer ran since the last look, and what it was given. */
const reviewer = () => (existsSync(argvFile()) ? JSON.parse(readFileSync(argvFile(), "utf8")) : null);
const given = (name) => readFileSync(join(at, "files", `code-review${name}`), "utf8");

let calls = 0;
function review(answer, { minutes = "2", env = {}, topic = "t" } = {}) {
  writeFileSync(argvFile(), "null");
  const out = join(at, `answer-${++calls}.json`);
  const inherited = { ...process.env };
  delete inherited.RISA_SESSION;
  const r = runGroup(
    process.execPath,
    [
      ...[REVIEW, topic, "--tip", tip(), "--dir", join(at, "files"), "--main", repo],
      ...["--answer", out, "--minutes", minutes, "--refused", join(at, "refused")],
    ],
    {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...inherited,
        RISA_CONFIG: FIXTURE_CONFIG,
        RISA_MACHINE_CONFIG: "",
        RISA_HUB_URL: "",
        RISA_SKEPTIC_DIR: store(),
        RISA_CLAUDE_BIN: join(at, "claude"),
        PATH: `${at}${delimiter}${process.env.PATH}`,
        BACKLOG_BY: "",
        RISA_ACCOUNT_STATE: join(at, "account.json"),
        RISA_ASKS_DIR: join(at, "asks"),
        FAKE_ARGV: argvFile(),
        FAKE_ANSWER: answer ?? "",
        ...env,
      },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  // One order of keys, whatever the outcome.
  const keys = Object.keys(JSON.parse(readFileSync(out, "utf8")));
  expect(keys).toEqual(KEYS.filter((k) => keys.includes(k)));
  return readAnswer(out);
}
const KEYS = ["result", "note", "findings", "others", "round", "goals", "files"];
const records = (topic = "t") => listRecords(store(), { topic });

describe("a first review", () => {
  it("records a go for the tip with every finding, on the read-only reviewer of another program than the author's", () => {
    const a = review(
      "go\nholds up\nfollow-up src/total.txt:1 a long name\ntest-pruning src/total.test.mjs:1 cut it\n",
    );
    expect(a).toMatchObject({ result: "passed", round: 1, findings: [] });
    expect(a.others.map((f) => f.level)).toEqual(["follow-up", "test-pruning"]);
    expect(records()).toMatchObject([{ verdict: "go", why: "holds up", tip: tip(), round: 1 }]);
    expect(records()[0].findings).toHaveLength(2);
    // No session built it: the work counts as the default program's, and the review role's first reviewer runs.
    const argv = reviewer();
    expect(argv[0]).toBe("exec");
    expect(argv[argv.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(argv[argv.indexOf("-m") + 1]).toBe(roleGets("review", { when: "job" }).reviewers[0].model);
    expect(given(".diff")).toContain("src/total.txt");
  });

  it("runs on the next reviewer where the first's program is out: its verdict stands, no pass by itself, the record naming its model", () => {
    const env = { FAKE_CODEX_SAYS: "ERROR: Quota exceeded. Check your plan and billing details." };
    const { model } = roleGets("review", { when: "job" }).reviewers[1];
    const a = review(BLOCKED, { env });
    expect(a).toMatchObject({ result: "failed", round: 1 });
    expect(a.note).toContain(model);
    expect(records()).toMatchObject([{ verdict: "blockers", model }]);
    commit("src/total.txt", "two\n");
    expect(review("nothing to say\n", { env }).result).toBe("not-run");
    expect(records()).toHaveLength(1);
  });

  it("comes back failed with the blockers apart from the rest, and recorded", () => {
    const a = review(BLOCKED);
    expect(a).toMatchObject({
      result: "failed",
      findings: [{ where: "src/total.txt:1", what: "it adds twice" }],
    });
    expect(a.others).toHaveLength(1);
    expect(records()[0]).toMatchObject({ verdict: "blockers", tip: tip() });
  });

  it("a skeptic's run by hand reads the same row: the plan's agent on Fable for a row flagged for its plan pass", () => {
    const list = join(repo, "plans/backlog.md");
    writeFileSync(list, readFileSync(list, "utf8").replace("| builder |", "| builder, plan-skeptic-fable |"));
    writeFileSync(join(at, "brief.md"), "Judge the plan.\n");
    writeFileSync(argvFile(), "null");
    const inherited = { ...process.env };
    delete inherited.RISA_SESSION;
    const run = (/** @type {string} */ kind) =>
      runGroup(
        process.execPath,
        [SKEPTIC, "run", "--kind", kind, "--topic", "t", "--brief", join(at, "brief.md")],
        {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...inherited,
            ...{ RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "", BACKLOG_BY: "" },
            ...{ RISA_SKEPTIC_DIR: store(), RISA_CLAUDE_BIN: join(at, "claude") },
            ...{
              PATH: `${at}${delimiter}${process.env.PATH}`,
              FAKE_ARGV: argvFile(),
              FAKE_ANSWER: "go\nfine\n",
            },
          },
        },
      );
    const r = run("plan");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("go\nfine\n");
    const argv = reviewer();
    expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-plan-skeptic");
    expect(argv[argv.indexOf("--model") + 1]).toBe("fable");
    // The flag is the plan pass's alone: the same row's code review is another program's.
    expect(run("code").status).toBe(0);
    expect(reviewer()[0]).toBe("exec");
  });

  it("runs on Fable for a row flagged so", () => {
    const list = join(repo, "plans/backlog.md");
    writeFileSync(list, readFileSync(list, "utf8").replace("| builder |", "| builder, code-skeptic-fable |"));
    review("go\nholds up\n");
    const argv = reviewer();
    expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-code-skeptic");
    expect(argv[argv.indexOf("--model") + 1]).toBe("fable");
  });
});

// RISA-4722: one landed slice left in the plan hid the parts, and with them their items.
it("a fix topic's builder is judged against its parts' items, past a landed slice still in the plan; with none named, the brief says so", () => {
  const plan = (item) =>
    `# Plan: t\n\n## Status\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 2 | Two | 2 | done | |\n\n## Slice 1: One (B-9)\n\nLANDED-SLICE\n\n## Part 2: Two${item}\n\nACCEPT-TWO\n`;
  commit("plans/t-plan.md", plan(" (B-7)"));
  review("go\nholds up\n");
  expect(given("-brief.md")).toContain("LAMP-ITEM");
  expect(given("-brief.md")).toContain("ACCEPT-TWO");
  expect(given("-brief.md").split("## The diff")[0]).not.toContain("LANDED-SLICE");
  commit("plans/t-plan.md", plan(""));
  writeFileSync(join(at, "evidence.md"), "the diff\n");
  const args = ["brief", "code", "--topic", "t", "--tip", tip(), "--round", "1", "--parts"];
  const r = runGroup(
    process.execPath,
    [join(import.meta.dirname, "skeptic-front.ts"), ...args, "--evidence", join(at, "evidence.md")],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: FIXTURE_CONFIG, RISA_HUB_URL: "", RISA_SKEPTIC_DIR: store() },
    },
  );
  expect(r.status, r.stderr).toBe(0);
  expect(r.stderr).toContain("names a backlog item");
  expect(JSON.parse(r.stdout).find((p) => p.part === "card")).toMatchObject({ itemless: true });
});

describe("after blockers", () => {
  it("a fix past a sync is round 2: the diff and the stat hold the fix and nothing only the trunk changed, the brief the earlier findings", () => {
    const blockedTip = tip();
    review(BLOCKED);
    syncTrunk();
    commit("src/total.txt", "one, once\n");
    const a = review("go\nfixed\n");
    expect(a).toMatchObject({ result: "passed", round: 2 });
    expect(given(".diff")).toContain("src/total.txt");
    expect(given(".diff")).not.toContain("trunk.txt");
    expect(given(".diff")).not.toContain("total.test.mjs");
    const brief = given("-brief.md");
    const stat = brief.split("## The diff")[1].split("\n## ")[0];
    expect(stat).toContain(blockedTip);
    expect(stat).toContain("total.txt");
    expect(stat).not.toContain("trunk.txt");
    expect(brief).toContain("it adds twice");
    expect(brief).not.toContain("already has its go");
  });

  it("with nothing of the branch's own on top, starts no reviewer and gives the stored findings", () => {
    const first = review(BLOCKED);
    const unfixed = () => {
      const a = review("go\nnever asked\n");
      expect(reviewer()).toBeNull();
      expect(a).toMatchObject({ result: "failed", round: 1, findings: first.findings, others: first.others });
      expect(records()).toHaveLength(1);
    };
    unfixed();
    syncTrunk();
    unfixed();
    commit("src/made.txt", "generated\n", "-m", "Risa-Land-Prepare: yes");
    unfixed();
    commit("src/total.test.mjs", "a better test\n");
    expect(review("go\nfixed\n")).toMatchObject({ result: "passed", round: 2 });
    expect(reviewer()).not.toBeNull();
  });

  it("with no round left, runs none and says what comes first", () => {
    // Two round-2 blockers recorded as the skeptic's own command would: round 2 is spent.
    const blocked = (round) =>
      recordVerdict(store(), {
        ...{ kind: "code", verdict: "blockers", why: "the total is wrong", topic: "t", tip: tip(), round },
        findings: FOUND,
      });
    blocked(1);
    for (const text of ["two\n", "three\n"]) {
      commit("src/total.txt", text);
      blocked(2);
    }
    const spent = review("go\nnever asked\n");
    expect(reviewer()).toBeNull();
    expect(spent).toMatchObject({ result: "failed", note: FIX_FIRST });
    commit("src/total.txt", "four\n");
    blocked(3);
    expect(review("go\nnever asked\n")).toMatchObject({
      note: NO_ROUND_4,
      findings: [{ what: "it adds twice" }],
    });
    commit("src/total.txt", "five\n");
    const over = review("go\nnever asked\n");
    expect(reviewer()).toBeNull();
    // RISA-4727: the fix may have mended the last finding, and no review will say so.
    expect(over).toMatchObject({
      result: "failed",
      note: expect.stringContaining(records().at(-1).id),
      findings: [],
    });
  });
});

describe("a carded topic's review", () => {
  const PRD = `# PRD: t

## Card

Ask a7 · answered: "Build it as carded"

> Card: t
>
> How we'll know it's solved: the total is right; the bill is sent.
>
> Won't do: none
`;
  beforeEach(() => commit("plans/t-prd.md", PRD));
  const GOALS = "goal 1 met: src/total.txt:1 has it\ngoal 2 after: the first bill\n";

  it("records every goal, and gives them to the next review past a go", () => {
    const answered = [
      { n: 1, goal: "the total is right", state: "met", evidence: "src/total.txt:1 has it" },
      { n: 2, goal: "the bill is sent", state: "after", evidence: "the first bill" },
    ];
    expect(review(`go\nholds up\n${GOALS}`)).toMatchObject({ result: "passed", goals: answered });
    expect(records()[0].goals).toEqual(answered);
    commit("src/total.txt", "two\n");
    review(`go\nholds up\n${GOALS}`);
    expect(given("-brief.md")).toContain("src/total.txt:1 has it");
  });

  it("past blockers gives their goals back unreviewed, and to the fix's review", () => {
    const goals = [{ n: 1, goal: "the total is right", state: "not-met", evidence: "IT-IS-WRONG" }];
    recordVerdict(store(), {
      ...{ kind: "code", verdict: "blockers", why: "no", topic: "t", tip: tip(), round: 1, goals },
      findings: FOUND,
    });
    expect(review("go\nnever asked\n").goals).toEqual(goals);
    commit("src/total.txt", "three\n");
    review(`go\nfixed\n${GOALS}`);
    expect(given("-brief.md")).toContain("IT-IS-WRONG");
  });

  it("told of the line an answer was refused for, the next reviewer's brief holds it (RISA-5566)", () => {
    expect(review(`go\nholds up\n${GOALS}STRAY-LINE\n`).result).toBe("not-run");
    expect(given("-brief.md")).not.toContain("STRAY-LINE");
    expect(review(`go\nholds up\n${GOALS}`).result).toBe("passed");
    expect(given("-brief.md")).toContain("STRAY-LINE");
  });

  // RISA-4789: a reviewer answers, its own test run ends, and it answers again.
  it("given twice with one verdict records the last answer alone", () => {
    const again = "go\nstill holds up\nfollow-up src/total.txt:1 a long name\n";
    const text = `go\nholds up\nfollow-up src/total.txt:1 a long name\n${GOALS}${again}${GOALS}`;
    expect(review(text)).toMatchObject({ result: "passed", note: expect.stringContaining("still holds up") });
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ verdict: "go", why: "still holds up" });
    expect(records()[0].goals).toHaveLength(2);
    expect(records()[0].findings).toHaveLength(1);
  });

  it("that skips a goal records nothing and names the file", () => {
    const a = review("go\nholds up\ngoal 1 met: src/total.txt:1\n");
    expect(a.result).toBe("not-run");
    expect(a.note).toContain("goal 2");
    expect(readFileSync(join(at, "refused"), "utf8")).toContain("goal 2");
    expect(a.note).toContain(join(at, "files", "code-review-answer.md"));
    expect(records()).toEqual([]);
  });
});

describe("a hotfix's review", () => {
  const topic = "hotfix-lamp";
  const lamp = (file, text, subject) => {
    writeFileSync(join(repo, file), text);
    git(repo, "add", file);
    git(repo, "commit", "-q", "-m", subject);
    return tip();
  };
  /** The hotfix's session record, its item ITEM. */
  const started = (item) => {
    mkdirSync(join(repo, ".loops/.sessions"), { recursive: true });
    writeFileSync(join(repo, ".loops/.sessions/hotfix-lamp.json"), JSON.stringify({ by: "agent", item }));
  };
  const env = { RISA_SESSIONS_DIR: "" };
  beforeEach(() => git(repo, "checkout", "-q", "-b", "hotfix/lamp", "dev"));

  it.each([
    ["its session's item", "B-7", "fix(lamp): it stays on"],
    ["the item a commit names", "", "fix(lamp): it stays on (B-7)"],
  ])("is recorded under its worktree's name and judged against %s", (_, item, subject) => {
    if (item) started(item);
    lamp("src/lamp.txt", "on\n", subject);
    expect(review("go\nholds up\n", { topic, env })).toMatchObject({ result: "passed", round: 1 });
    expect(records(topic)).toMatchObject([{ verdict: "go", tip: tip(), round: 1 }]);
    expect(given("-brief.md")).toContain("LAMP-ITEM");
    expect(given("-brief.md")).not.toContain("## The plan's");
    expect(given("-brief.md")).not.toContain("## The card's goals");
  });

  it("with no item is judged against its commits' messages", () => {
    lamp("src/lamp.txt", "on\n", "fix(lamp): THE-LAMP-STAYS-ON");
    review("go\nholds up\n", { topic, env });
    expect(given("-brief.md")).toContain("THE-LAMP-STAYS-ON");
  });

  it("after blockers reads only the fix, and takes a blocker with no slice", () => {
    lamp("src/lamp.txt", "on\n", "fix(lamp): on");
    const blocked = "blockers\nit flickers\nblocker src/lamp.txt:1 it flickers\n";
    expect(review(blocked, { topic, env }).result).toBe("failed");
    lamp("src/fix.txt", "steady\n", "fix(lamp): steady");
    expect(review("go\nfixed\n", { topic, env })).toMatchObject({ result: "passed", round: 2 });
    expect(records(topic).map((r) => r.verdict)).toEqual(["blockers", "go"]);
    const stat = given("-brief.md").split("## The diff")[1].split("\n## ")[0];
    for (const text of [given(".diff"), stat]) {
      expect(text).toContain("fix.txt");
      expect(text).not.toContain("lamp.txt");
    }
  });
});

describe("a reviewer that gives no verdict", () => {
  it.each([
    ["an answer with no verdict line", "I think it holds up\ngo\n"],
    ["a go that lists a blocker", "go\nholds up\nblocker src/total.txt:1 it adds twice\n"],
  ])("%s records nothing and names the file", (_, text) => {
    const a = review(text);
    expect(a.result).toBe("not-run");
    expect(a.note).toContain(join(at, "files", "code-review-answer.md"));
    expect(readFileSync(a.files[0], "utf8")).toBe(text);
    expect(records()).toEqual([]);
  });

  it("past its time limit it is ended and didn't run", () => {
    const a = review("", { minutes: "0.02", env: { FAKE_HANG: "1" } });
    expect(a).toMatchObject({ result: "not-run", note: expect.stringMatching(/it was ended/) });
    expect(records()).toEqual([]);
  });

  it.each([
    ["a reviewer that dies", { FAKE_EXIT: "3" }, "exit 3"],
    ["a reviewer that says nothing", {}, "empty answer"],
    ["a machine config that doesn't load", { RISA_MACHINE_CONFIG: "BROKEN" }, "machine config: "],
  ])("%s is its round not run, with no file to read", (_, env, why) => {
    const broken = join(at, "machine.json");
    writeFileSync(broken, "{ not json");
    const a = review("", { env: env.RISA_MACHINE_CONFIG ? { RISA_MACHINE_CONFIG: broken } : env });
    expect(a).toEqual({
      ...{ result: "not-run", findings: [], others: [], round: 1 },
      note: expect.stringContaining(why),
    });
    expect(records()).toEqual([]);
  });

  it("with no trunk, or no brief, no reviewer runs and no round is named", () => {
    const none = { result: "not-run", findings: [], others: [] };
    git(repo, "branch", "-q", "-m", "dev", "elsewhere");
    expect(review("go\nfine\n")).toEqual({ ...none, note: expect.stringContaining("no trunk dev in ") });
    expect(reviewer()).toBeNull();
    git(repo, "branch", "-q", "-m", "elsewhere", "dev");
    // A config beside none of its docs: the skeptic's command has no rules to brief from.
    mkdirSync(join(at, "bare"));
    writeFileSync(join(at, "bare/risa.json"), readFileSync(FIXTURE_CONFIG));
    const bare = review("go\nfine\n", { env: { RISA_CONFIG: join(at, "bare/risa.json") } });
    expect(bare).toEqual({ ...none, note: expect.stringMatching(/^skeptic brief: [^]*it's missing$/) });
    expect(reviewer()).toBeNull();
    expect(records()).toEqual([]);
  });
});
