// The code-review record and its brief (skeptic-placement): the store's `code` kind, its
// rounds against a throwaway git repo, and `skeptic record` / `brief code` run in that
// repo with RISA_SKEPTIC_DIR set. Nothing reads or writes the real .loops/.skeptic, and no
// run reads the live registry: each gets the fixture config, no machine config and no hub, so
// a brief's running topics (card-facts.ts runningTopics) are the throwaway repo's own
// plans/backlog.md, one fictional topic (RISA-2869).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { markLanded } from "../landing/land-skeptic.ts";
import { FINDING_LEVELS, parseFindings } from "./findings.ts";
import { listRecords } from "./record-store.ts";
import { formatRecords, recordVerdict } from "./records.ts";
import { codeBriefRefusal, codeRound } from "./rounds.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const SKEPTIC = join(import.meta.dirname, "skeptic.ts");
const TIP = "a".repeat(40);
const OTHER = "b".repeat(40);

let root, dir;
beforeAll(() => {
  root = tempDir("skeptic-code-test-");
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

const code = (over = {}) =>
  recordVerdict(dir, {
    kind: "code",
    verdict: "go",
    why: "holds up",
    topic: "t",
    tip: TIP,
    round: 1,
    ...over,
  });

describe("the code record", () => {
  it("records a go and blockers with their tip and round, and lists them", () => {
    expect(code()).toMatchObject({ kind: "code", verdict: "go", tip: TIP, round: 1 });
    expect(code({ verdict: "blockers", round: 2 })).toMatchObject({ verdict: "blockers", round: 2 });
    expect(formatRecords(listRecords(dir))).toContain("code round 2 @aaaaaaa: blockers");
  });

  it("keeps every finding of the answer and counts them, a go with no blocker (RISA-2748)", () => {
    const answer = [
      "go",
      "holds up",
      "follow-up loops/a.mjs:3 FIRST",
      "- **follow-up:** `loops/b.mjs:9` SECOND",
      "test-pruning loops/a.test.mjs:1 shrink it",
    ].join("\n");
    const findings = parseFindings(answer);
    expect(findings.map((f) => f.what)).toEqual(["FIRST", "SECOND", "shrink it"]);
    expect(findings[1].where).toBe("loops/b.mjs:9");
    expect(code({ findings }).findings).toHaveLength(3);
    expect(formatRecords(listRecords(dir))).toContain("@aaaaaaa (2 follow-ups, 1 test-pruning): go");
    const blocker = parseFindings(
      "blockers\nthe blocker in the why line is not a finding\nblocker loops/c.mjs:4 swallowed failure",
    );
    expect(blocker).toHaveLength(1);
    expect(parseFindings("go\nwhy\n1. follow-up loops/a.mjs:3 numbered")).toHaveLength(1);
    expect(parseFindings("go\nfollow-up a.mjs:1 x\nfollow-up b.mjs:2 y")).toHaveLength(2);
    expect(() => parseFindings("go\nwhy\nfollow-up loops/a.mjs:3")).toThrow(/don't read as/);
    expect(() => parseFindings("go\nwhy\nfollow up loops/a.mjs:3 spaced")).toThrow(/don't read as/);
    expect(() => code({ findings: blocker })).toThrow(/record blockers/);
    expect(() => code({ verdict: "blockers", findings: findings })).toThrow(/at least one blocker/);
    expect(code({ verdict: "blockers", findings: blocker }).findings).toEqual(blocker);
  });

  it("stops on a line opening with a level word that isn't a finding, the why line too (RISA-2755)", () => {
    const why = /why line never opens with a level word/;
    expect(() => parseFindings("go\nfollow-up loops/a.mjs:3")).toThrow(/: follow-up loops\/a\.mjs:3$/);
    expect(() => parseFindings("go\nfollow-up only: one thing")).toThrow(why);
    const past = () => parseFindings("go\nwhy\nfollow-up only: one thing");
    expect(past).toThrow(/don't read as/);
    expect(past).not.toThrow(why);
    expect(() => parseFindings("go\nwhy\nBlockers from round 1 are fixed")).toThrow(/don't read as/);
    for (const level of FINDING_LEVELS)
      for (const word of [level, `${level}s`, level.replaceAll("-", " ")])
        expect(() => parseFindings(`go\nwhy\n${word} nothing`)).toThrow(/don't read as/);
    for (const near of ["test-prune loops/a.mjs:3 x", "test pruned loops/a.mjs:3 x", "followups a.mjs:1 x"])
      expect(() => parseFindings(`go\nwhy\n${near}`)).toThrow(/don't read as/);
    const places = ["bin/risa", "`a.mjs`:3", "a.mjs:3-9", "`.gitignore`", "a.mjs:3:"];
    const read = parseFindings(["go", "why", ...places.map((p) => `follow-up ${p} x`)].join("\n"));
    expect(read.map((f) => f.where)).toEqual(["bin/risa", "a.mjs:3", "a.mjs:3-9", ".gitignore", "a.mjs:3"]);
  });

  it("reads a finding's optional slice, and refuses a blocker with none when the brief listed slices (RISA-2117)", () => {
    const [named, old] = parseFindings(
      "blockers\nwhy\nblocker loops/a.mjs:3 slice 2: x\nblocker loops/b.mjs:4 no slice here",
    );
    expect(named).toEqual({ level: "blocker", where: "loops/a.mjs:3", slice: 2, what: "x" });
    expect(old).toEqual({ level: "blocker", where: "loops/b.mjs:4", what: "no slice here" });
    const blockers = (findings, slices) => code({ verdict: "blockers", findings, slices });
    expect(() => blockers([named, old], [1, 2])).toThrow(/names its slice/);
    expect(() => blockers([{ ...named, slice: 3 }], [1, 2])).toThrow(/names slice 3/);
    expect(blockers([named, old], null).findings).toHaveLength(2);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it.each([
    ["a short tip", { tip: "abc1234" }, /full tip/],
    ["no round", { round: null }, expect.objectContaining({ code: "round" })],
    ["round 4", { round: 4 }, expect.objectContaining({ code: "round-4" })],
  ])("refuses %s and records nothing", (_, over, error) => {
    expect(() => code(over)).toThrow(error);
    expect(listRecords(dir)).toEqual([]);
  });

  it("takes an override only after a round-2 blockers for the same tip, its why naming a backlog id", () => {
    const override = (over = {}) =>
      code({ verdict: "override", round: null, why: "RISA-77 filed urgent", ...over });
    expect(() => override()).toThrow(/round-2 blockers/);
    code({ verdict: "blockers", round: 2, tip: OTHER });
    expect(() => override()).toThrow(/round-2 blockers/);
    code({ verdict: "blockers", round: 2 });
    expect(() => override({ why: "lands anyway" })).toThrow(/backlog id/);
    expect(override()).toMatchObject({ verdict: "override", tip: TIP });
  });
});

describe("rounds and the brief, in a repo", () => {
  const git = (...a) => {
    const r = runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file) => {
    writeFileSync(join(repo, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  const run = (...args) => {
    const env = {
      ...process.env,
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_MACHINE_CONFIG: "",
      RISA_HUB_URL: "",
      RISA_SKEPTIC_DIR: dir,
      BACKLOG_BY: "",
    };
    delete env.RISA_SESSION;
    delete env.RISA_WATCH_DIR;
    const r = runGroup(process.execPath, [SKEPTIC, ...args], { cwd: repo, encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const evidence = (text) => {
    const file = join(dir, `evidence-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(file, text);
    return file;
  };
  const brief = (tip, round, ...more) =>
    run(
      "brief",
      "code",
      "--topic",
      "t",
      "--tip",
      tip,
      "--round",
      String(round),
      "--evidence",
      evidence("diff: /tmp/w.diff\n"),
      ...more,
    );
  const record = (tip, round, verdict = "go", answer = evidence(`${verdict}\nw\n`)) =>
    run(
      "record",
      "--kind",
      "code",
      "--verdict",
      verdict,
      "--why",
      "w",
      "--topic",
      "t",
      "--tip",
      tip,
      "--round",
      String(round),
      ...(answer ? ["--findings", answer] : []),
    );

  let repo, wave1, fix, wave2;
  beforeAll(() => {
    // The fixture's trunk is dev: a topic branch off it with a wave, a fix on it, and a later wave.
    repo = mkdtempSync(join(root, "repo-"));
    runGroup("git", ["-C", repo, "init", "-q", "-b", "dev"]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    mkdirSync(join(repo, "plans"));
    writeFileSync(
      join(repo, "plans/backlog.md"),
      "# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n| `t` | — | — | — | notes |\n\n## Items\n" +
        [1, 2, 3]
          .map(
            (n) =>
              `\n### B-${n} · bug · The lamp ${n}\n\n- status: ready\n- prd: fixes-lamp\n\nITEM-TEXT-${n}\n`,
          )
          .join(""),
    );
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      "# Plan: t\n\nPLAN-INTRO\n\n## Slice 1: SLICE-ONE-HEADING\n\nAcceptance: SLICE-ONE-ACCEPTANCE\n\n## Notes\n\nPLAN-NOTES\n\n## Slice 2: SLICE-TWO-HEADING\n\nStack: no · Model: sonnet\n",
    );
    writeFileSync(
      join(repo, "plans/t-prd.md"),
      "# t PRD\n\n## Card\n\nAsk a7 · answered: \"Build it as carded\"\n\n> CARD-PROMISE\n>\n> How we'll know it's solved: it glows; it is quiet\n",
    );
    git("add", ".");
    git("commit", "-q", "-m", "init");
    git("checkout", "-q", "-b", "prd/t");
    wave1 = commit("wave1.txt");
    fix = commit("fix.txt");
    wave2 = commit("wave2.txt");
  });

  it("a fix tip after blockers is round 2, and --round 1 on it is refused by record and brief", () => {
    expect(codeRound(dir, "t", wave1, repo)).toBe(1);
    expect(record(wave1, 2).err).toMatch(/round 1, not 2/);
    const answer = evidence("blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\n");
    expect(record(wave1, 1, "blockers", answer).code).toBe(0);
    expect(codeRound(dir, "t", fix, repo)).toBe(2);
    const refused = record(fix, 1);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/--round 2/);
    expect(brief(fix, 1).err).toMatch(/--round 2/);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it("record --findings keeps every finding line; a code go without it records nothing (RISA-2748)", () => {
    const missing = record(wave1, 1, "go", null);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/--findings/);
    const answer = evidence(
      "blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\nfollow-up loops/y.mjs:2 TWO\n",
    );
    expect(record(wave1, 1, "blockers", answer).code).toBe(0);
    expect(listRecords(dir)[0].findings.map((f) => f.level)).toEqual(["blocker", "follow-up"]);
  });

  it("the brief asks for the answer as the final message, which the session saves and records; the agent writes no file (RISA-3377)", () => {
    const r = brief(wave1, 1);
    expect(r.err).toBe("");
    const answer = r.out.split("## Your answer")[1].split("\n## ")[0];
    expect(answer).toContain("your final message");
    expect(answer).toMatch(
      /the session saves that message to a file and records it with `.* --findings <that file>`/,
    );
    expect(answer).not.toContain("your answer's file");
  });

  it("a final message saved byte for byte records every finding; a missing file records nothing and names it (RISA-3377)", () => {
    const answers = testTempDir("skeptic-code-answer-");
    const gone = join(answers, "no-such-answer.md");
    const missing = record(wave1, 1, "blockers", gone);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain(gone);
    expect(listRecords(dir)).toHaveLength(0);
    // As the agent returns it: no trailing newline, a finding with a range and a slice.
    const message =
      "blockers\nwhy it fails\nblocker loops/x.mjs:3-7 slice 1: ONE\nfollow-up loops/y.mjs:2 TWO\ntest-pruning loops/z.test.mjs:9 THREE";
    const saved = join(answers, "answer.md");
    writeFileSync(saved, message);
    expect(record(wave1, 1, "blockers", saved).code).toBe(0);
    expect(listRecords(dir)[0].findings.map((f) => f.level)).toEqual([
      "blocker",
      "follow-up",
      "test-pruning",
    ]);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it("blockers on a sonnet and an opus slice print each one's slice and model, and one --redo line (RISA-2117)", () => {
    const bare = evidence("blockers\nwhy\nblocker loops/x.mjs:1 ONE\n");
    expect(record(wave1, 1, "blockers", bare).err).toMatch(/names its slice/);
    const answer = evidence(
      "blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\nblocker loops/y.mjs:2 slice 2: TWO\nblocker loops/z.mjs:3 slice 2: THREE\n",
    );
    const r = record(wave1, 1, "blockers", answer);
    expect(r.err).toBe("");
    const lines = r.out.trim().split("\n");
    expect(lines).toContain("blocker loops/x.mjs:1: slice 1, opus");
    expect(lines).toContain("blocker loops/y.mjs:2: slice 2, sonnet");
    expect(lines.filter((l) => l.includes("--redo"))).toEqual([
      expect.stringMatching(/ slice t 2 --redo code-blocker$/),
    ]);
  });

  it("a slice already rerun heads the brief as opus, and its blocker prints no --redo line (RISA-2117)", () => {
    const watch = join(repo, ".loops/.watch/t");
    mkdirSync(watch, { recursive: true });
    writeFileSync(
      join(watch, "redo.jsonl"),
      `${JSON.stringify({ slice: 2, from: "sonnet", to: "opus", why: "code-blocker", tokens: 1, at: "2026-01-01T00:00:00Z" })}\n`,
    );
    try {
      expect(brief(wave1, 1).out).toContain("## Slice 2: SLICE-TWO-HEADING\n\n**Model: opus (rerun)**");
      const r = record(wave1, 1, "blockers", evidence("blockers\nwhy\nblocker loops/y.mjs:2 slice 2: TWO\n"));
      expect(r.err).toBe("");
      expect(r.out).toContain("slice 2, opus, already rerun");
      expect(r.out).not.toContain("--redo");
    } finally {
      rmSync(join(repo, ".loops"), { recursive: true, force: true });
    }
  });

  it("the next wave's tip after the topic lands is round 1", () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    expect(codeRound(dir, "t", wave2, repo)).toBe(2);
    markLanded(dir, "t", Date.now() + 1);
    expect(codeRound(dir, "t", wave2, repo)).toBe(1);
  });

  it("refuses a third round-2 brief after two round-2 blockers, and briefs again once the topic lands", () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    code({ tip: fix, round: 2, verdict: "blockers" });
    expect(codeBriefRefusal(dir, "t")).toBeNull();
    code({ tip: fix, round: 2, verdict: "blockers" });
    const third = brief(wave2, 2);
    expect(third.code).toBe(1);
    expect(third.err).toMatch(/override/);
    markLanded(dir, "t", Date.now() + 1);
    expect(codeBriefRefusal(dir, "t")).toBeNull();
  });

  it("the brief carries the card, the slice sections whole, the diff stat, the closed list and at most 10 hints", () => {
    const hints = Array.from({ length: 11 }, (_, i) => `hint: loops/f${i + 1}.mjs:${i + 1} a reason`).join(
      "\n",
    );
    const r = run(
      ...["brief", "code", "--topic", "t", "--tip", wave1, "--round", "1"],
      ...["--evidence", evidence(`diff: /tmp/w.diff\n${hints}\n`)],
    );
    expect(r.err).toBe("");
    expect(r.out).toContain("CARD-PROMISE");
    expect(r.out).toContain("## Slice 1: SLICE-ONE-HEADING");
    expect(r.out).toContain("## Slice 2: SLICE-TWO-HEADING");
    expect(r.out).toContain("SLICE-ONE-ACCEPTANCE");
    expect(r.out).toContain("## Slice 1: SLICE-ONE-HEADING\n\n**Model: opus**");
    expect(r.out).toContain("## Slice 2: SLICE-TWO-HEADING\n\n**Model: sonnet**");
    expect(r.out).not.toContain("PLAN-NOTES");
    expect(r.out).not.toContain("PLAN-INTRO");
    expect(r.out).toContain("wave1.txt");
    expect(r.out).toContain("Over-testing minutiae");
    expect(r.out).toContain("`:line` or range only"); // a list or column is refused at record (RISA-2920)
    expect(r.out).toContain("loops/f10.mjs:10");
    expect(r.out).not.toContain("loops/f11.mjs");
    expect(r.out).toMatch(/1 more path hint dropped/);
    expect(r.out).toContain("money, data loss, a live deploy, a new dependency; and when unsure.");
  });

  it("a round-1 brief past a go diffs only from the go's tip, naming it; with no go, from the trunk (RISA-3089)", () => {
    const stat = (r) => r.out.split("## The diff")[1].split("## ")[0];
    const whole = brief(wave2, 1);
    expect(stat(whole)).toContain("wave1.txt");
    expect(whole.out).not.toContain(wave1);
    code({ tip: wave1, round: 1, verdict: "go" });
    const since = brief(wave2, 1);
    expect(since.err).toBe("");
    expect(stat(since)).toContain("wave2.txt");
    expect(stat(since)).not.toContain("wave1.txt");
    expect(stat(since)).toContain(wave1);
  });

  it("a round-1 brief past a go inlines only the slices merged after it, and record takes a blocker on those only; with no go, every slice since the trunk (RISA-3099, RISA-3136)", () => {
    const merge = (n, file) => {
      git("checkout", "-q", "-b", `slice/t/${n}`, "merges");
      commit(file);
      git("checkout", "-q", "merges");
      git("merge", "-q", "--no-ff", "-m", `Merge branch 'slice/t/${n}' into prd/t`, `slice/t/${n}`);
      return git("rev-parse", "HEAD");
    };
    git("checkout", "-q", "-b", "merges", wave2);
    const first = merge(1, "one.txt");
    const second = merge(2, "two.txt");
    git("checkout", "-q", "prd/t");
    const whole = brief(second, 1);
    expect(whole.out).toContain("## Slice 1: SLICE-ONE-HEADING");
    expect(whole.out).toContain("## Slice 2: SLICE-TWO-HEADING");
    const blocker = (...n) =>
      evidence(`blockers\nwhy\n${n.map((s) => `blocker loops/x.mjs:${s} slice ${s}: X\n`).join("")}`);
    const both = record(second, 1, "blockers", blocker(1, 2));
    expect(both.err).toBe("");
    expect(listRecords(dir)[0].findings.map((f) => f.slice)).toEqual([1, 2]);
    dir = mkdtempSync(join(root, "store-")); // a fresh store: no blockers below the go
    code({ tip: first, round: 1, verdict: "go" });
    const since = brief(second, 1);
    expect(since.err).toBe("");
    expect(since.out).toContain("## Slice 2: SLICE-TWO-HEADING");
    expect(since.out).not.toContain("## Slice 1: SLICE-ONE-HEADING");
    const before = record(second, 1, "blockers", blocker(1));
    expect(before.code).toBe(1);
    expect(before.err).toMatch(/names slice 1/);
    expect(record(second, 1, "blockers", blocker(2)).code).toBe(0);
  });

  it("a plan in parts: the brief holds the card and each part of the landing whole, the others named only, and a blocker needs no slice (RISA-4686)", () => {
    const plan = (states) =>
      "# Plan: t\n\n| Part | Title | Wave | State | Merge |\n| ---- | ----- | ---- | ----- | ----- |\n" +
      states.map((s, i) => `| ${i + 1} | P | ${i < 2 ? 1 : 2} | ${s} | |\n`).join("") +
      "\n## Part 1: One\n\nACCEPT-ONE\n\n## Part 2: Two\n\nACCEPT-TWO\n\n## Part 3: Three\n\nACCEPT-THREE\n";
    const tipWith = (states) => {
      writeFileSync(join(repo, "plans/t-plan.md"), plan(states));
      git("commit", "-q", "-am", "the plan in parts");
      return git("rev-parse", "HEAD");
    };
    const partOf = (tip, part) => JSON.parse(brief(tip, 1, "--parts").out).find((p) => p.part === part);
    const partsOf = (tip) => partOf(tip, "parts");
    git("checkout", "-q", "-b", "parts", wave2);
    const none = tipWith(["to do", "to do", "to do"]);
    writeFileSync(join(repo, "plans/t-plan.md"), "");
    git("commit", "-q", "-am", "the plan emptied");
    const emptied = git("rev-parse", "HEAD");
    const tip = tipWith(["landed", "done", "to do"]);
    git("checkout", "-q", "prd/t");
    expect(partsOf(none)).toMatchObject({ parts: [1, 2, 3], others: [] });
    expect(partsOf(tip)).toMatchObject({ parts: [2], others: [1, 3] });
    // Only a plan in parts is asked for the card's goals.
    expect(partOf(tip, "goals")).toMatchObject({ goals: 2, earlier: 0 });
    expect(partOf(wave1, "goals")).toBeUndefined();
    expect(JSON.parse(run("goals", "--topic", "t", "--tip", tip).out)).toHaveLength(2);
    expect(run("goals", "--topic", "no-such", "--tip", tip).code).toBe(1);
    // An empty plan is none: no goals would hide it.
    expect(run("goals", "--topic", "t", "--tip", emptied).code).toBe(1);
    const { out } = brief(tip, 1);
    expect(out).toContain("CARD-PROMISE");
    expect(out).toContain("ACCEPT-TWO");
    expect(out).not.toContain("ACCEPT-ONE");
    expect(out).not.toContain("ACCEPT-THREE");
    expect(out).toContain("wave1.txt"); // the whole diff from the trunk
    const r = record(
      tip,
      1,
      "blockers",
      evidence("blockers\nwhy\ngoal 1 not-met: x\ngoal 2 after: y\nblocker loops/x.mjs:1 ONE\n"),
    );
    expect(r.err).toBe("");
    expect(r.out).toContain("blocker loops/x.mjs:1");
    expect(r.out).not.toMatch(/--redo|slice/);
  });

  it("a fix topic's parts: the items they name stand in the card's place, one that can't be read named; a topic with a PRD has none (RISA-4689)", () => {
    const plan = (topic) =>
      `# Plan: ${topic}\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 4 | A | 1 | done | |\n| 5 | B | 1 | done | |\n| 6 | C | 1 | done | |\n| 7 | D | 2 | to do | |\n\n## Part 4: A (B-1)\n\n## Part 5: B (B-2)\n\n## Part 6: C (B-99)\n\n## Part 7: D (B-3)\n`;
    git("checkout", "-q", "-b", "fixes", wave2);
    for (const t of ["fixes-lamp", "t"]) writeFileSync(join(repo, `plans/${t}-plan.md`), plan(t));
    git("add", "plans");
    git("commit", "-q", "-m", "a fix topic's parts");
    const tip = git("rev-parse", "HEAD");
    git("checkout", "-q", "prd/t");
    const of = (topic, ...more) =>
      run(
        ...["brief", "code", "--topic", topic, "--tip", tip, "--round", "1"],
        ...["--evidence", evidence("diff: /tmp/w.diff\n"), ...more],
      );
    const card = (topic) => JSON.parse(of(topic, "--parts").out).find((p) => p.part === "card");
    expect(card("fixes-lamp")).toEqual({
      part: "card",
      card: "none",
      items: ["B-1", "B-2", "B-99"],
      unread: ["B-99"],
    });
    expect(card("t").items).toBeUndefined();
    expect(JSON.parse(of("fixes-lamp", "--parts").out).some((p) => p.part === "goals")).toBe(false);
    const { out, err, code: status } = of("fixes-lamp");
    expect(status).toBe(0);
    expect(err).toContain("B-99");
    expect(out).toContain("ITEM-TEXT-1");
    expect(out).toContain("ITEM-TEXT-2");
    expect(out).not.toContain("ITEM-TEXT-3");
    expect(out).toMatch(/B-99[^]*couldn't be read/);
    expect(of("t").out).not.toContain("ITEM-TEXT");
  });

  it("a topic named like a hotfix is briefed from its plan: the branch tells one, not the name", () => {
    git("checkout", "-q", "-b", "prd/hotfix-path", wave2);
    writeFileSync(join(repo, "plans/hotfix-path-plan.md"), "# Plan\n\n## Slice 1: THE-PATH\n");
    git("add", ".");
    git("commit", "-q", "-m", "a plan");
    const tip = git("rev-parse", "HEAD");
    const r = run(
      ...["brief", "code", "--topic", "hotfix-path", "--tip", tip, "--round", "1"],
      ...["--evidence", evidence("diff: /tmp/w.diff\n")],
    );
    git("checkout", "-q", "prd/t");
    expect(r.out).toContain("## Slice 1: THE-PATH");
  });

  it("round 2's brief carries the earlier round", () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    const earlier = evidence("blocker loops/x.mjs:3 EARLIER-BLOCKER\n");
    const r = brief(fix, 2, "--earlier", earlier);
    expect(r.err).toBe("");
    expect(r.out).toContain("EARLIER-BLOCKER");
    expect(r.out).toContain("round 2");
  });

  it("reads the plan's slice headings at the reviewed tip, not the main checkout's (RISA-2246)", () => {
    git("checkout", "-q", "-b", "amended", wave2);
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      "# Plan: t\n\n## Slice 1: SLICE-ONE-HEADING\n\n## Slice 3: AMENDED-ON-THE-BRANCH\n",
    );
    git("commit", "-q", "-am", "amend the plan");
    const amended = git("rev-parse", "HEAD");
    git("checkout", "-q", "prd/t");
    const r = brief(amended, 1);
    expect(r.err).toBe("");
    expect(r.out).toContain("## Slice 3: AMENDED-ON-THE-BRANCH");
    expect(r.out).not.toContain("SLICE-TWO-HEADING");
  });
});
