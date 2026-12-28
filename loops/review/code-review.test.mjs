// What a review of a diff comes to (code-review.ts), one case an outcome: in a real git repository, its
// records in a folder, with a stand-in reviewer started by the launch the case hands in.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { codeReview, readCodeAnswer, usersCall } from "./code-review.ts";
import { parseFindings } from "./findings.ts";
import { listRecords } from "./record-store.ts";
import { recordVerdict } from "./records.ts";
import { ANSWER_REFUSED, FIX_FIRST, NO_ROUND_4, SkepticError } from "./verdict-values.ts";

const BLOCKED =
  "blockers\nthe total is wrong\nblocker total.txt:1 it adds twice\nfollow-up total.txt:2 a long name\n";
const BLOCKER = { where: "total.txt:1", what: "it adds twice", level: "blocker" };
const FOLLOW_UP = { where: "total.txt:2", what: "a long name", level: "follow-up" };

let at, repo, records;
const git = (...a) => {
  const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (text) => {
  writeFileSync(join(repo, "total.txt"), text);
  git("add", ".");
  git("commit", "-q", "-m", "the total");
  return git("rev-parse", "HEAD");
};
beforeEach(() => {
  at = testTempDir("review-value-");
  repo = join(at, "repo");
  records = join(at, "store");
  mkdirSync(repo);
  git("init", "-q", "-b", "dev");
  for (const [k, v] of Object.entries({ email: "test@example.com", name: "Test" }))
    git("config", `user.${k}`, v);
  git("config", "commit.gpgsign", "false");
  commit("none\n");
  git("checkout", "-q", "-b", "prd/t");
  commit("one\n");
});

const refusedFile = () => join(at, "refused");
const ran = () => existsSync(join(at, "ran"));
/** The review of the branch's tip by a reviewer that runs SCRIPT (a shell's); MORE changes what it is told. */
const review = (script, more = {}) => {
  rmSync(join(at, "ran"), { force: true });
  const program = join(at, "claude");
  writeFileSync(program, `#!/bin/sh\ntouch ${join(at, "ran")}\n${script}\n`);
  chmodSync(program, 0o755);
  vi.stubEnv("RISA_CLAUDE_BIN", program);
  const tip = git("rev-parse", "HEAD");
  return codeReview({
    ...{
      topic: "t",
      tip,
      dir: join(at, "files"),
      refused: refusedFile(),
      cwd: repo,
      records,
      trunk: "dev",
      lists: [],
      timeLimit: 60_000,
    },
    flags: () => [],
    // The code is another program's, so with nothing set the reviewer is the default program's.
    launch: () => ({
      authors: ["codex"],
      machine: null,
      turnLine: "",
      hook: "/h",
      hookLink: "/l",
      env: childEnv({ PATH: process.env.PATH }),
    }),
    brief: () => "Judge it.",
    record: (round, { verdict, why, answer }) =>
      recordVerdict(records, {
        ...{ kind: "code", topic: "t", tip, round, verdict, why },
        findings: parseFindings(readFileSync(answer, "utf8")),
      }).id,
    ...more,
  });
};
const says = (text) => `cat <<'END'\n${text}END`;
/** Blockers recorded of the branch's tip in ROUND. */
const blocked = (round) =>
  recordVerdict(records, {
    ...{ kind: "code", verdict: "blockers", why: "the total is wrong", topic: "t", round },
    tip: git("rev-parse", "HEAD"),
    findings: parseFindings(BLOCKED),
  });
const kept = () => listRecords(records, { topic: "t" }).length;
const answerFile = () => join(at, "files", "code-review-answer.md");

describe("a review that comes to a verdict", () => {
  it("passes on a go, recorded, with what it found beside", async () => {
    expect(await review(says("go\nholds up\nfollow-up total.txt:2 a long name\n"))).toEqual({
      ...{ result: "passed", note: "s1 go: holds up", findings: [], others: [FOLLOW_UP] },
      ...{ round: 1, goals: null, files: [answerFile()] },
    });
    expect(kept()).toBe(1);
  });

  it("fails on blockers, recorded, the rest apart", async () => {
    expect(await review(says(BLOCKED))).toEqual({
      ...{
        result: "failed",
        note: "s1 blockers: the total is wrong",
        findings: [BLOCKER],
        others: [FOLLOW_UP],
      },
      ...{ round: 1, goals: null, files: [answerFile()] },
    });
    expect(kept()).toBe(1);
  });

  it("hands the brief the evidence, and past blockers the last round's", async () => {
    const brief = vi.fn(() => "Judge it.");
    await review(says(BLOCKED), { brief });
    commit("two\n");
    expect((await review(says("go\nfixed\n"), { brief })).round).toBe(2);
    const evidence = join(at, "files", "code-review-evidence.md");
    const earlier = join(at, "files", "code-review-earlier.md");
    expect(brief.mock.calls).toEqual([
      [1, { evidence, earlier: null, refused: null }],
      [2, { evidence, earlier, refused: null }],
    ]);
  });
});

describe("a review past a go (RISA-5639)", () => {
  const file = (/** @type {string} */ name) => readFileSync(join(at, "files", `code-review${name}`), "utf8");
  const add = (/** @type {string} */ name, /** @type {string} */ text) => {
    writeFileSync(join(repo, name), text);
    git("add", ".");
    git("commit", "-q", "-m", name);
  };

  it("leaves out a file put back as the trunk has it, and names it", async () => {
    add("tax.txt", "the tax\n");
    await review(says("go\nholds up\n"));
    commit("none\n");
    add("tax.txt", "the tax, rounded\n");
    await review(says("go\nholds up\n"));
    expect(file(".diff")).toContain("tax.txt");
    expect(file(".diff")).not.toContain("total.txt");
    expect(file("-evidence.md")).toContain("total.txt");
  });

  it("names one a merge put back, and past blockers shows it", async () => {
    for (const verdict of ["go\nholds up\n", BLOCKED]) {
      const mine = `mine-${verdict.slice(0, 2)}.txt`;
      add("tax.txt", `the tax, ${verdict.length}\n`);
      git("checkout", "-q", "dev");
      add(mine, "the trunk's\n");
      git("checkout", "-q", "-");
      add(mine, "the branch's\n");
      await review(says(verdict));
      runGroup("git", ["-C", repo, "merge", "-q", "dev"]);
      git("checkout", "--theirs", mine);
      git("add", ".");
      git("commit", "-q", "-m", "merge dev");
      add("later.txt", `${verdict.length}\n`);
      await review(says("go\nholds up\n"));
      const past = verdict !== BLOCKED;
      expect(file("-evidence.md").includes(mine)).toBe(past);
      expect(file(".diff").includes(mine)).toBe(!past);
    }
  });

  it("past blockers shows the code taken out, as that may be the fix", async () => {
    add("tax.txt", "the tax\n");
    await review(says(BLOCKED));
    commit("none\n");
    await review(says("go\nholds up\n"));
    expect(file(".diff")).toContain("total.txt");
  });
});

describe("a review with nothing to run", () => {
  const stored = { result: "failed", findings: [BLOCKER], others: [FOLLOW_UP], goals: null, files: [] };
  const flags = vi.fn(() => []);
  /** The value, no reviewer having run and nothing more recorded. */
  const unasked = async () => {
    const before = kept();
    const said = await review(says("go\nnever asked\n"), { flags });
    expect([ran(), kept()]).toEqual([false, before]);
    expect(flags).not.toHaveBeenCalled();
    return said;
  };

  it("gives the stored findings back with nothing of the branch's own on top", async () => {
    blocked(1);
    expect(await unasked()).toEqual({ ...stored, round: 1, note: expect.stringContaining("no new review") });
  });

  it("past two round-2 blockers says to fix first; past round 3's there is no round 4", async () => {
    blocked(1);
    for (const text of ["two\n", "three\n"]) {
      commit(text);
      blocked(2);
    }
    expect(await unasked()).toEqual({ ...stored, round: 2, note: FIX_FIRST });
    commit("four\n");
    const { id } = blocked(3);
    expect(await unasked()).toEqual({ ...stored, round: 3, note: NO_ROUND_4 });
    commit("five\n");
    // Its findings may be fixed: none is listed, and the user decides.
    expect(await unasked()).toEqual({ ...stored, round: 3, note: usersCall(id), findings: [], others: [] });
  });
});

describe("a review that comes to no verdict", () => {
  const notRun = { result: "not-run", findings: [], others: [], round: null, goals: null, files: [] };
  const fails = (why) => () => {
    throw new SkepticError(why);
  };

  it("names no round with no trunk, no diff and no brief, and starts no reviewer", async () => {
    const go = says("go\nfine\n");
    expect(await review(go, { trunk: "main" })).toEqual({ ...notRun, note: `no trunk main in ${repo}` });
    const gone = "a".repeat(40);
    expect(await review(go, { tip: gone })).toEqual({ ...notRun, note: "can't read the diff to aaaaaaa" });
    expect(await review(go, { brief: fails("no rules") })).toEqual({ ...notRun, note: "no rules" });
    expect([ran(), kept()]).toEqual([false, 0]);
  });

  it.each([
    ["dies", "exit 3", {}, "exit 3"],
    ["says nothing", "true", {}, "empty answer"],
    ["runs past its time", "sleep 60", { timeLimit: 200 }, "it was ended"],
    [
      "can't be started for its machine config",
      "true",
      { launch: fails("machine config: x") },
      "machine config: x",
    ],
  ])("names the round of a reviewer that %s", async (_, script, more, why) => {
    expect(await review(script, more)).toEqual({ ...notRun, round: 1, note: expect.stringContaining(why) });
    expect(kept()).toBe(0);
  });

  it.each([
    ["can't be read", "I think so\n", {}, "no verdict"],
    [
      "is refused as a record",
      "go\nfine\n",
      { record: fails("goal 2 has no answer") },
      "goal 2 has no answer",
    ],
  ])("names the round and the file of an answer that %s", async (_, text, more, why) => {
    const said = await review(says(text), more);
    expect(said).toEqual({ ...notRun, round: 1, files: [answerFile()], note: expect.stringContaining(why) });
    expect(said.note).toContain(answerFile());
    expect(readFileSync(answerFile(), "utf8")).toBe(text);
    expect(kept()).toBe(0);
  });

  it("hands the next brief why an answer couldn't be read, until one is (RISA-5566)", async () => {
    const brief = vi.fn(() => "Judge it.");
    const given = () => brief.mock.lastCall[1].refused;
    await review(says("go\nfine\nNo blockers found.\n"), { brief });
    expect(given()).toBeNull();
    // A reviewer that never answered says nothing of the form: what is kept stays.
    await review("exit 3", { brief });
    expect(given()).toBe(refusedFile());
    expect(readFileSync(refusedFile(), "utf8")).toContain("No blockers found.");
    await review(says("go\nfine\n"), { brief, record: fails("the hub is down") });
    expect(given()).toBe(refusedFile());
    // Refused by the record for its goals: told as well; for the record's own failure, not.
    const goal = () => {
      throw new SkepticError("no answer for goal 2", ANSWER_REFUSED);
    };
    await review(says("go\nfine\n"), { brief, record: goal });
    expect(given()).toBeNull();
    expect(readFileSync(refusedFile(), "utf8")).toContain("goal 2");
    await review(says("go\nfine\n"), { brief });
    expect(given()).toBe(refusedFile());
    await review(says("go\nfine\n"), { brief });
    expect(given()).toBeNull();
  });

  it("says what it couldn't keep, its own answer unchanged (RISA-5566)", async () => {
    const refused = join(at, "nowhere", "refused");
    const said = await review(says("go\n"), { refused });
    expect(said).toMatchObject({ result: "not-run", round: 1 });
    expect(said.note).toMatch(/no why.*won't tell of this one: ENOENT/);
  });

  it("throws what isn't review's own", async () => {
    const broken = () => {
      throw new TypeError("a bug");
    };
    await expect(review("true", { brief: broken })).rejects.toThrow(TypeError);
  });
});

it("the answer reader takes the last of an answer given twice, and refuses two verdicts", () => {
  const again =
    "**blockers**\nstill wrong\nblocker total.txt:1 it still adds twice\nfollow-up total.txt:4-6 long\n";
  expect(readCodeAnswer(`${BLOCKED}\n${again}`)).toMatchObject({
    verdict: "blockers",
    why: "still wrong",
    findings: [{ where: "total.txt:1" }, { where: "total.txt:4-6" }],
  });
  const met = "go\nfine\ngoal 1 met: x\nfollow-up src/a.txt:1 x\n";
  expect(readCodeAnswer(`${met}\n${met}\n${met}`)).toMatchObject({ verdict: "go", findings: [{}] });
  expect(() => readCodeAnswer(`${BLOCKED}go\nfine after all\n`)).toThrow(/different verdicts/);
  expect(() => readCodeAnswer(`go\nfine\n${BLOCKED}`)).toThrow(/different verdicts/);
  const unmet = (/** @type {string} */ n) => `blockers\nno\ngoal ${n} not met: x\nblocker src/a.txt:1 x\n`;
  expect(readCodeAnswer(unmet("01") + unmet("1"))).toMatchObject({ verdict: "blockers" });
  // A lone word further down opens no answer.
  expect(readCodeAnswer("go\nfine\nfollow-up src/a.txt:1 x\ngo\n")).toMatchObject({ why: "fine" });
});

it.each([
  ["a blocker", "go\nfine\nblocker src/a.txt:1 x\ngo\nfine\n", "blocker src/a.txt:1 x"],
  [
    "a slice's blocker",
    "blockers\nno\nblocker src/a.txt:1 slice 2: x\nblockers\nno\nblocker b.txt:1 y\n",
    "blocker src/a.txt:1 slice 2: x",
  ],
  ["a follow-up", "go\nfine\nfollow-up src/a.txt:1 x\ngo\nfine\n", "follow-up src/a.txt:1 x"],
  ["a goal not met", "go\nfine\ngoal 1 not-met: x\ngo\nfine\ngoal 1 met: x\n", "goal 1 not-met: x"],
  ["a goal that doesn't read", "go\nfine\ngoal 1 unmet: x\ngo\nfine\ngoal 1 met: x\n", "goal 1 unmet: x"],
  [
    "the second of two in one file",
    "blockers\nno\nblocker src/a.txt:1 x\nblocker src/a.txt:9 y\nblockers\nno\nblocker src/a.txt:1 x\n",
    "blocker src/a.txt:9 y",
  ],
  [
    "the first of two in one file",
    "blockers\nno\nblocker src/a.txt:1 x\nblocker src/a.txt:9 y\nblockers\nno\nblocker src/a.txt:9 y\n",
    "blocker src/a.txt:1 x",
  ],
  [
    "the first of two, the other's line corrected",
    "blockers\nno\nblocker src/a.txt:1 x\nblocker src/a.txt:9 y\nblockers\nno\nblocker src/a.txt:4 y\n",
    "blocker src/a.txt:1 x",
  ],
  [
    "one slice's of two in the same words, the other's line corrected",
    "blockers\nno\nblocker src/a.txt:1 slice 1: x\nblocker src/a.txt:9 slice 2: x\nblockers\nno\nblocker src/a.txt:12 slice 2: x\n",
    "blocker src/a.txt:1 slice 1: x",
  ],
  [
    "one of two, the other in new words",
    "blockers\nno\nblocker src/a.txt:1 x\nblocker src/a.txt:9 y\nblockers\nno\nblocker src/a.txt:4 z\n",
    "blocker src/a.txt:1 x; blocker src/a.txt:9 y (it may have some of these",
  ],
  [
    "the middle one of three",
    `go\nfine\ngo\nfine\nblocker src/a.txt:1 x\ngo\nfine\n`,
    "blocker src/a.txt:1 x",
  ],
])(
  "the answer reader refuses a last answer that leaves out %s, its line named (RISA-5561, RISA-5566)",
  (_, text, line) => {
    expect(() => readCodeAnswer(text)).toThrow(`leaves out what stands above it: ${line}`);
  },
);

it.each([
  [
    "go\nfine\nfollow-up src/a.txt:1 x\nfollow-up: later\nblocker none\n",
    "2 finding",
    ": follow-up: later; blocker none",
  ],
  ["Follow-up on my run:\nblockers\nno\nblocker src/a.txt:1 x\n", "1 finding", ": Follow-up on my run:"],
  ["go\nfine\nBut no.\nNO-GO\n", "beside its form", ": But no.; NO-GO"],
])(
  "the answer reader names every line it can't read, and gives no false reason (RISA-5566)",
  (text, what, lines) => {
    const read = () => readCodeAnswer(text);
    expect(read).toThrow(expect.objectContaining({ code: ANSWER_REFUSED }));
    expect(read).toThrow(what);
    expect(read).toThrow(lines);
    expect(read).not.toThrow(/a why line/);
  },
);

it("the answer reader refuses a go with any line beside its form, not blockers (RISA-5561)", () => {
  const go = "go\nfine\ngoal 1 met: x\nfollow-up src/a.txt:1 x\n";
  const refused = (/** @type {string} */ text, /** @type {string} */ line) =>
    expect(() => readCodeAnswer(text)).toThrow(`beside its form, and this does: ${line}`);
  const prose = "Actually this is not a go";
  for (const text of [
    `${go}${prose}\n${go}`,
    `${go}${prose}\n`,
    `go\nfine\n${prose}\n`,
    `${go}${go}\n${prose}`,
  ])
    refused(text, prose);
  for (const line of ["## Verdict: blockers", "1. src/a.txt:3 (blocker): it adds twice", "NO-GO", "~~~"])
    refused(`${go}${line}\n`, line);
  expect(readCodeAnswer(`${BLOCKED}${prose}\n`)).toMatchObject({ verdict: "blockers" });
  // What leads in a quote is no why: the go under it may be an example.
  for (const lead of [
    "~~~",
    "~~~text",
    "```md",
    "```go",
    "- ~~~text",
    "1. ```",
    "> For example",
    "<pre>",
    "For example:",
    "**An answer:**",
  ])
    for (const quoted of ["go\nLooks good.", "  go\n  Looks good."])
      refused(`go\n${lead}\n${quoted}\n`, lead);
  refused("go\nfine\n  go\n  Looks good.\n", "go");
});

it("the answer reader takes blockers under the reviewer's own words, never a go (RISA-5520)", () => {
  const words = "I'm finishing the review now: the answer follows.\n\n";
  expect(readCodeAnswer(words + BLOCKED)).toMatchObject({
    verdict: "blockers",
    why: "the total is wrong",
    findings: [{ level: "blocker" }, { level: "follow-up" }],
  });
  for (const text of [
    `${words}go\nfine\n`,
    "I can't give a\ngo\nThe rest is sound.\n",
    `${words}go\nfine\n${BLOCKED}`,
    `${words}go\n${BLOCKED}`,
    `${words}Example:\n~~~\ngo\nfine\n~~~\n`,
    `${words}It is a go, I think.\nfine\n`,
    "blocker src/a.txt:1 x\ngo\nfine\n",
  ])
    expect(() => readCodeAnswer(text)).toThrow(/no verdict/);
  for (const before of [words, ""]) {
    expect(() => readCodeAnswer(`${before}goal 1 not-met: x\n${BLOCKED}`)).toThrow(
      /leaves out what stands above it/,
    );
    // Of the same level and file as one of the answer's, or the very same: none is matched (RISA-5567).
    for (const where of ["src/b.txt:1", "total.txt:80", "total.txt:1"])
      expect(() => readCodeAnswer(`${before}blocker ${where} x\n${BLOCKED}`)).toThrow(
        `a finding stands above its answer: blocker ${where} x`,
      );
  }
  // A verdict with no why opens no answer, so what is under it is above the first.
  for (const text of [
    `blockers\nblocker total.txt:80 x\n${BLOCKED}`,
    "go\nblocker src/a.txt:1 x\ngo\nfine\n",
  ])
    expect(() => readCodeAnswer(text)).toThrow(/stands above its answer/);
});

it("the answer reader takes a marked-up verdict, and refuses one with no why", () => {
  expect(readCodeAnswer("**go**\n\nfine\n")).toEqual({ verdict: "go", why: "fine", findings: [] });
  expect(() => readCodeAnswer("go\n")).toThrow(/no why/);
  expect(() => readCodeAnswer("blockers\nblocker src/a.txt:1 x\n")).toThrow(/no why/);
  expect(() => readCodeAnswer("go\ngoal 1 met: x\n")).toThrow(/no why/);
});
