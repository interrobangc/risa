// The code review as the landing runs it (code-review-front.ts): a child in a real git repository, with
// a stand-in reviewer that keeps what it was given and answers what the case says, and its answer read
// back as the landing reads it. What a review comes to is review/code-review.test.mjs's: a case here
// is about what only the whole command does, the brief's words and the records' refusals among it.
// The records are the repo's own folder store: nothing reads the live registry or the hub.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, runShort, tempDir } from "../test-support/test-temp.mjs";
import { listRecords, recordVerdict } from "../review/door.ts";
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
  const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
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

  it("runs on the next reviewer where the first's program is out: its blockers apart from the rest, the record naming its model", () => {
    const env = { FAKE_CODEX_SAYS: "ERROR: Quota exceeded. Check your plan and billing details." };
    const { model } = roleGets("review", { when: "job" }).reviewers[1];
    const a = review(BLOCKED, { env });
    expect(a).toMatchObject({
      ...{ result: "failed", round: 1 },
      findings: [{ where: "src/total.txt:1", what: "it adds twice" }],
    });
    expect(a.others).toHaveLength(1);
    expect(a.note).toContain(model);
    expect(records()).toMatchObject([{ verdict: "blockers", tip: tip(), model }]);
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
});

// RISA-4722: one landed slice left in the plan hid the parts, and with them their items.
// The row is flagged for a Fable review too: one run answers for both.
it("a fix topic's builder is judged against its parts' items, past a landed slice still in the plan, on Fable for a row flagged so; with none named, the brief says so", () => {
  const list = join(repo, "plans/backlog.md");
  writeFileSync(list, readFileSync(list, "utf8").replace("| builder |", "| builder, code-skeptic-fable |"));
  const plan = (item) =>
    `# Plan: t\n\n## Status\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 2 | Two | 2 | done | |\n\n## Slice 1: One (B-9)\n\nLANDED-SLICE\n\n## Part 2: Two${item}\n\nACCEPT-TWO\n`;
  commit("plans/t-plan.md", plan(" (B-7)"));
  review("go\nholds up\n");
  const argv = reviewer();
  expect(argv[argv.indexOf("--agent") + 1]).toBe("risa-code-skeptic");
  expect(argv[argv.indexOf("--model") + 1]).toBe("fable");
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

  it("records the last of an answer given twice with every goal, tells the reviewer after a refused answer why, and one past a go its goals", () => {
    // It skips a goal, which only the record can tell.
    const skipped = review("go\nholds up\ngoal 1 met: src/total.txt:1\n");
    expect(skipped.result).toBe("not-run");
    expect(skipped.note).toContain("goal 2");
    expect(skipped.note).toContain(join(at, "files", "code-review-answer.md"));
    expect(records()).toEqual([]);
    const why = readFileSync(join(at, "refused"), "utf8").trim();
    expect(why).toContain("goal 2");
    expect(given("-brief.md")).not.toContain(why);

    // RISA-4789: a reviewer answers, its own test run ends, and it answers again.
    const again = "go\nstill holds up\nfollow-up src/total.txt:1 a long name\n";
    const text = `go\nholds up\nfollow-up src/total.txt:1 a long name\n${GOALS}${again}${GOALS}`;
    const answered = [
      { n: 1, goal: "the total is right", state: "met", evidence: "src/total.txt:1 has it" },
      { n: 2, goal: "the bill is sent", state: "after", evidence: "the first bill" },
    ];
    expect(review(text)).toMatchObject({
      ...{ result: "passed", goals: answered },
      note: expect.stringContaining("still holds up"),
    });
    expect(given("-brief.md")).toContain(why); // RISA-5566
    expect(records()).toMatchObject([{ verdict: "go", why: "still holds up", goals: answered }]);
    expect(records()[0].findings).toHaveLength(1);

    commit("src/total.txt", "two\n");
    review(`go\nholds up\n${GOALS}`);
    expect(given("-brief.md")).toContain("src/total.txt:1 has it");
  });

  it("past blockers: under a sync and a made commit alone no reviewer runs and the stored findings come back; a fix is round 2, on the fix alone, its brief the earlier findings and goals", () => {
    const blockedTip = tip();
    const goals = [{ n: 1, goal: "the total is right", state: "not-met", evidence: "IT-IS-WRONG" }];
    recordVerdict(store(), {
      ...{ kind: "code", verdict: "blockers", why: "no", topic: "t", tip: blockedTip, round: 1, goals },
      findings: FOUND,
    });
    // Neither is a commit of the branch's own: were one taken for a fix, a review would run.
    syncTrunk();
    commit("src/made.txt", "generated\n", "-m", "Risa-Land-Prepare: yes");
    const [blocker, followUp] = FOUND;
    expect(review("go\nnever asked\n")).toMatchObject({
      ...{ result: "failed", round: 1, findings: [blocker], others: [followUp], goals },
    });
    expect(reviewer()).toBeNull();
    expect(records()).toHaveLength(1);

    // A commit of tests alone is a fix.
    commit("src/total.test.mjs", "a better test\n");
    expect(review(`go\nfixed\n${GOALS}`)).toMatchObject({ result: "passed", round: 2 });
    const brief = given("-brief.md");
    const stat = brief.split("## The diff")[1].split("\n## ")[0];
    expect(stat).toContain(blockedTip);
    for (const text of [given(".diff"), stat]) {
      expect(text).toContain("total.test.mjs");
      expect(text).not.toContain("trunk.txt");
      expect(text).not.toContain("total.txt");
    }
    expect(brief).toContain("it adds twice");
    expect(brief).toContain("IT-IS-WRONG");
    expect(brief).not.toContain("already has its go");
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

  it("with no item is judged against its commits' messages; after blockers reads only the fix, and takes a blocker with no slice", () => {
    lamp("src/lamp.txt", "on\n", "fix(lamp): THE-LAMP-STAYS-ON");
    const blocked = "blockers\nit flickers\nblocker src/lamp.txt:1 it flickers\n";
    expect(review(blocked, { topic, env }).result).toBe("failed");
    expect(given("-brief.md")).toContain("THE-LAMP-STAYS-ON");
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

describe("a review that comes to no verdict", () => {
  it("past its time limit the reviewer is ended and didn't run", () => {
    const a = review("", { minutes: "0.02", env: { FAKE_HANG: "1" } });
    expect(a).toMatchObject({ result: "not-run", note: expect.stringMatching(/it was ended/) });
    expect(records()).toEqual([]);
  });

  it("a machine config that doesn't load is its round not run, with no file to read", () => {
    const broken = join(at, "machine.json");
    writeFileSync(broken, "{ not json");
    expect(review("", { env: { RISA_MACHINE_CONFIG: broken } })).toEqual({
      ...{ result: "not-run", findings: [], others: [], round: 1 },
      note: expect.stringContaining("machine config: "),
    });
    expect(records()).toEqual([]);
  });

  it("with no brief, no reviewer runs and no round is named", () => {
    // A config beside none of its docs: the skeptic's command has no rules to brief from.
    mkdirSync(join(at, "bare"));
    writeFileSync(join(at, "bare/risa.json"), readFileSync(FIXTURE_CONFIG));
    expect(review("go\nfine\n", { env: { RISA_CONFIG: join(at, "bare/risa.json") } })).toEqual({
      ...{ result: "not-run", findings: [], others: [] },
      note: expect.stringMatching(/^skeptic brief: [^]*it's missing$/),
    });
    expect(reviewer()).toBeNull();
    expect(records()).toEqual([]);
  });
});
