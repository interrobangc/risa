// `skeptic record` and `brief code` (skeptic-front.ts) in a throwaway git repo, with RISA_SKEPTIC_DIR set:
// skepticCommand in this process (`run`), and the command itself (`cli`) once for each of the two
// and for each way it ends a refusal. Nothing reads or writes the real .loops/.skeptic, and no run reads the live registry: each gets
// the fixture config, no machine config and no hub, so a brief's running topics (card-facts.ts
// runningTopics) are the throwaway repo's own plans/backlog.md, one fictional topic (RISA-2869).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { basename, dirname, join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  ANSWER_REFUSED_EXIT,
  codeNextRound,
  listRecords,
  markLanded,
  recordVerdict,
} from "../review/door.ts";
import { keepOpening, writeRecord } from "../sessions/door.ts";
import { orderRefusal, standingRefusal } from "./review-facts.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { inProcess } from "../test-support/in-process.ts";
import { runGroup, runShort, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { skepticCommand } from "./skeptic-front.ts";

const SKEPTIC = join(import.meta.dirname, "skeptic-front.ts");

let root, dir;
beforeAll(() => {
  root = tempDir("skeptic-front-code-");
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

const code = (over = {}) =>
  recordVerdict(dir, { kind: "code", verdict: "go", why: "holds up", topic: "t", round: 1, ...over });

describe("an order of the user's a landing past its review rounds stands on (RISA-5627)", () => {
  const order = { id: "p9", scope: "sample", droppedAt: null, pastRounds: true };
  // Whether it holds for such a landing, and for an answer or a pause, which any standing order does (RISA-5747).
  it.each([
    ["holds for its project", order, true, true],
    ["holds for every project", { ...order, scope: "all" }, true, true],
    ["isn't another project's", { ...order, scope: "bakery" }, false, false],
    ["isn't one dropped", { ...order, droppedAt: "2026-01-05T08:00:00Z" }, false, false],
    ["isn't one that isn't there", undefined, false, false],
    ["isn't an entry nobody marked as one (RISA-5766)", { ...order, pastRounds: undefined }, false, true],
  ])("%s", (_what, entry, holds, stands) => {
    expect(orderRefusal(entry, "p9", "sample") === null).toBe(holds);
    expect(standingRefusal(entry, "p9", "sample") === null).toBe(stands);
  });
});

describe("rounds and the brief, in a repo", async () => {
  const git = (...a) => {
    const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file) => {
    writeFileSync(join(repo, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  const envHere = (own = {}) => {
    const env = {
      ...process.env,
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_MACHINE_CONFIG: "",
      RISA_HUB_URL: "",
      RISA_SKEPTIC_DIR: dir,
      BACKLOG_BY: "",
    };
    delete env.RISA_SESSION;
    delete env.RISA_SESSION_NAME;
    Object.assign(env, own);
    delete env.RISA_WATCH_DIR;
    return env;
  };
  const cli = (...args) => {
    const r = runGroup(process.execPath, [SKEPTIC, ...args], { cwd: repo, encoding: "utf8", env: envHere() });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  /** The same in this process, under that environment and in the repo. */
  const run = (...args) => runAs({}, ...args);
  const runAs = async (own, ...args) => {
    const { status, stdout, stderr } = await inProcess(() => skepticCommand(args), {
      env: envHere(own),
      cwd: repo,
      // Review's door loads its modules by require, so its SkepticError is another copy of the class here
      // than the one skepticCommand knows: the command's own runs (`cli`) prove how it ends each.
      refused: (e) => e?.constructor?.name === "SkepticError",
    });
    return { code: status, out: stdout, err: stderr };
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
  const record = (tip, round, verdict = "go", answer = evidence(`${verdict}\nw\n`), by = run) =>
    by(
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

  it("a yes is recorded only from its own giver's session, by Risa's record of it; an order that can't be read doesn't hold (RISA-5627)", async () => {
    const sessions = join(dir, "sessions");
    mkdirSync(sessions);
    writeRecord(sessions, "coordinator", { kind: "coordinator" });
    writeRecord(sessions, "prd-t", { kind: "prd", builder: true, model: "fable" });
    writeRecord(sessions, "backlog-lamp", { kind: "backlog", role: "researcher", model: "fable" });
    const words = ["record", "--kind", "land", "--action", "past-rounds", "--as", "coordinator"];
    const say = (own) =>
      runAs(
        { RISA_SESSIONS_DIR: sessions, ...own },
        ...[...words, "--topic", "t", "--tip", "a".repeat(40), "--verdict", "go", "--why", "it holds"],
      );
    for (const own of [{}, { RISA_SESSION: "coordinator (bakery)" }, { RISA_SESSION_NAME: "prd-t" }]) {
      const r = await say(own);
      expect(r).toMatchObject({ code: 1, out: "" });
      expect(r.err).toContain("coordinator's own session");
    }
    expect(listRecords(dir)).toEqual([]);
    expect(await say({ RISA_SESSION_NAME: "coordinator" })).toMatchObject({ code: 0 });
    expect(listRecords(dir)).toMatchObject([{ reader: "coordinator", verdict: "go" }]);
    const other = async (own, who, model) =>
      (
        await runAs(
          { RISA_SESSIONS_DIR: sessions, RISA_SESSION_NAME: own },
          ...["record", "--kind", "land", "--action", "past-rounds", "--as", who, "--model", model],
          ...["--topic", "t", "--tip", "a".repeat(40), "--verdict", "go", "--why", "it holds"],
        )
      ).code;
    expect(await other("prd-t", "skeptic", "fable")).toBe(1);
    expect(await other("prd-t", "opus", "opus")).toBe(1);
    expect(await other("coordinator", "skeptic", "fable")).toBe(1);
    expect(await other("backlog-lamp", "coordinator", "fable")).toBe(1);
    expect(await other("backlog-lamp", "skeptic", "fable")).toBe(1);
    expect(listRecords(dir).map((r) => r.reader)).toEqual(["coordinator"]);
    const held = await run("order", "p9");
    expect(held).toMatchObject({ code: 1, out: "" });
    expect(held.err).toContain("p9 can't be read");
  });

  it("a fix tip after blockers is round 2, and --round 1 on it is refused by record and brief", async () => {
    expect(codeNextRound(dir, "t", wave1, repo)).toBe(1);
    expect((await record(wave1, 2)).err).toMatch(/round 1, not 2/);
    const answer = evidence("blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\n");
    expect((await record(wave1, 1, "blockers", answer)).code).toBe(0);
    expect(codeNextRound(dir, "t", fix, repo)).toBe(2);
    const refused = record(fix, 1, "go", undefined, cli);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/--round 2/);
    expect((await brief(fix, 1)).err).toMatch(/--round 2/);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it("with landing.shortReviews the brief asks for the area line, and two reads are all (RISA-6229)", async () => {
    // The fixture project's folder whole: a config's rule docs are read beside it.
    const project = testTempDir("short-reviews-");
    cpSync(dirname(FIXTURE_CONFIG), project, { recursive: true });
    const config = join(project, basename(FIXTURE_CONFIG));
    const own = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, landing: { shortReviews: true } }));
    const short = (...args) => runAs({ RISA_CONFIG: config }, ...args);
    const part = async (by, name, tip, round) => {
      const asked = ["brief", "code", "--topic", "t", "--tip", tip, "--round", round, "--parts"];
      const { out } = await by(...asked, "--evidence", evidence("diff: /tmp/w.diff\n"));
      return JSON.parse(out).find((p) => p.part === name);
    };
    expect(await part(run, "job", wave1, "1")).toMatchObject({ short: false, namedOnly: false });
    expect(await part(short, "job", wave1, "1")).toMatchObject({
      short: true,
      namedOnly: false,
      keepsBar: false,
    });
    const answer = evidence("blockers\nwhy\narea: none\nblocker loops/x.mjs:1 slice 1: ONE\n");
    expect((await record(wave1, 1, "blockers", answer, short)).err).toBe("");
    expect(listRecords(dir)[0].rounds).toBe(2);
    expect(await part(short, "job", fix, "2")).toMatchObject({
      short: true,
      namedOnly: true,
      keepsBar: false,
    });
    expect((await record(fix, 2, "blockers", answer, short)).code).toBe(0);
    expect(codeNextRound(dir, "t", wave2, repo)).toBe(4);
    // One that named an area keeps its three rounds, and its later ones the full bar (RISA-6234).
    dir = mkdtempSync(join(root, "kept-"));
    const kept = evidence("blockers\nwhy\narea: deletes\nblocker loops/x.mjs:1 slice 1: ONE\n");
    expect((await record(wave1, 1, "blockers", kept, short)).err).toBe("");
    expect(await part(short, "job", fix, "2")).toMatchObject({
      short: true,
      namedOnly: false,
      keepsBar: true,
    });
  });

  it("record --findings keeps every finding line; a code go without it records nothing (RISA-2748)", async () => {
    const missing = await record(wave1, 1, "go", null);
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/--findings/);
    const answer = evidence(
      "blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\nfollow-up loops/y.mjs:2 TWO\n",
    );
    expect((await record(wave1, 1, "blockers", answer)).code).toBe(0);
    expect(listRecords(dir)[0].findings.map((f) => f.level)).toEqual(["blocker", "follow-up"]);
  });

  it("the brief asks for the answer as the final message, which the session saves and records; the agent writes no file (RISA-3377)", async () => {
    const r = await brief(wave1, 1);
    expect(r.err).toBe("");
    const answer = r.out.split("## Your answer")[1].split("\n## ")[0];
    expect(answer).toContain("your final message");
    expect(answer).toMatch(/`.*skeptic record .*--findings <that file>`/);
    expect(answer).not.toContain("your answer's file");
  });

  it("a final message saved byte for byte records every finding; a missing file records nothing and names it (RISA-3377)", async () => {
    const answers = testTempDir("skeptic-code-answer-");
    const gone = join(answers, "no-such-answer.md");
    const missing = await record(wave1, 1, "blockers", gone);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain(gone);
    expect(listRecords(dir)).toHaveLength(0);
    // As the agent returns it: no trailing newline, a finding with a range and a slice.
    const message =
      "blockers\nwhy it fails\nblocker loops/x.mjs:3-7 slice 1: ONE\nfollow-up loops/y.mjs:2 TWO\ntest-pruning loops/z.test.mjs:9 THREE";
    const saved = join(answers, "answer.md");
    writeFileSync(saved, message);
    expect(record(wave1, 1, "blockers", saved, cli).code).toBe(0);
    expect(listRecords(dir)[0].findings.map((f) => f.level)).toEqual([
      "blocker",
      "follow-up",
      "test-pruning",
    ]);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it("blockers on a sonnet and an opus slice print each one's slice and model, and one --redo line (RISA-2117)", async () => {
    const bare = evidence("blockers\nwhy\nblocker loops/x.mjs:1 ONE\n");
    expect((await record(wave1, 1, "blockers", bare)).err).toMatch(/names its slice/);
    const answer = evidence(
      "blockers\nwhy\nblocker loops/x.mjs:1 slice 1: ONE\nblocker loops/y.mjs:2 slice 2: TWO\nblocker loops/z.mjs:3 slice 2: THREE\n",
    );
    const r = await record(wave1, 1, "blockers", answer);
    expect(r.err).toBe("");
    const lines = r.out.trim().split("\n");
    expect(lines).toContain("blocker loops/x.mjs:1: slice 1, opus");
    expect(lines).toContain("blocker loops/y.mjs:2: slice 2, sonnet");
    expect(lines.filter((l) => l.includes("--redo"))).toEqual([
      expect.stringMatching(/ slice t 2 --redo code-blocker$/),
    ]);
  });

  it("a slice already rerun heads the brief as opus, and its blocker prints no --redo line (RISA-2117)", async () => {
    const watch = join(repo, ".loops/.watch/t");
    mkdirSync(watch, { recursive: true });
    writeFileSync(
      join(watch, "redo.jsonl"),
      `${JSON.stringify({ slice: 2, from: "sonnet", to: "opus", why: "code-blocker", tokens: 1, at: "2026-01-01T00:00:00Z" })}\n`,
    );
    try {
      expect((await brief(wave1, 1)).out).toContain(
        "## Slice 2: SLICE-TWO-HEADING\n\n**Model: opus (rerun)**",
      );
      const r = await record(
        wave1,
        1,
        "blockers",
        evidence("blockers\nwhy\nblocker loops/y.mjs:2 slice 2: TWO\n"),
      );
      expect(r.err).toBe("");
      expect(r.out).toContain("slice 2, opus, already rerun");
      expect(r.out).not.toContain("--redo");
    } finally {
      rmSync(join(repo, ".loops"), { recursive: true, force: true });
    }
  });

  it("the next wave's tip after the topic lands is round 1", () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    expect(codeNextRound(dir, "t", wave2, repo)).toBe(2);
    markLanded(dir, "t", Date.now() + 1);
    expect(codeNextRound(dir, "t", wave2, repo)).toBe(1);
  });

  it("refuses a third round-2 brief after two round-2 blockers, and briefs again once the topic lands", async () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    code({ tip: fix, round: 2, verdict: "blockers" });
    code({ tip: fix, round: 2, verdict: "blockers" });
    const third = await brief(wave2, 2);
    expect(third.code).toBe(1);
    expect(third.err).toMatch(/override/);
    markLanded(dir, "t", Date.now() + 1);
    expect((await brief(wave2, 1)).code).toBe(0);
  });

  it("the brief carries the card, the slice sections whole, the diff stat, the closed list and at most 10 hints", () => {
    const hints = Array.from({ length: 11 }, (_, i) => `hint: loops/f${i + 1}.mjs:${i + 1} a reason`).join(
      "\n",
    );
    const r = cli(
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
    expect(r.out).toEqual(lineWith(/\b1\b.*\bhint\b.*\bdropped\b/));
    expect(r.out).toContain("a live deploy");
  });

  it("the brief lists the cases a tip adds to test files the durations table has as slow; a table it can't read is said (RISA-6004)", async () => {
    git("checkout", "-q", "-b", "slow-cases", wave1);
    onTestFinished(() => void git("checkout", "-q", "-f", "prd/t"));
    mkdirSync(join(repo, "ci"));
    const table = join(repo, "ci/test-times.json");
    writeFileSync(table, JSON.stringify({ files: { "slow.test.mjs": 10, "fast.test.mjs": 9.9 } }));
    for (const name of ["slow", "fast"])
      writeFileSync(join(repo, `${name}.test.mjs`), `it("the ${name} lamp glows", () => {});\n`);
    git("add", ".");
    git("commit", "-q", "-m", "lamps");
    const tip = git("rev-parse", "HEAD");
    const listed = await brief(tip, 1);
    expect(listed.out).toContain("the slow lamp glows");
    expect(listed.out).not.toContain("the fast lamp glows");
    writeFileSync(table, "{}");
    const unread = await brief(tip, 1);
    expect(unread.code).toBe(0);
    expect(unread.out).not.toContain("the slow lamp glows");
    // The brief says why in the list's own part: the diff's stat names the table too.
    const parts = JSON.parse((await brief(tip, 1, "--parts")).out);
    expect(parts.find((p) => p.part === "new-cases")).toMatchObject({
      cases: null,
      why: expect.stringContaining("ci/test-times.json"),
    });
    expect(unread.err).toContain("ci/test-times.json");
  });

  it("a round-1 brief past a go diffs only from the go's tip, naming it; with no go, from the trunk (RISA-3089)", async () => {
    const stat = (r) => r.out.split("## The diff")[1].split("## ")[0];
    const whole = await brief(wave2, 1);
    expect(stat(whole)).toContain("wave1.txt");
    expect(whole.out).not.toContain(wave1);
    code({ tip: wave1, round: 1, verdict: "go" });
    const since = await brief(wave2, 1);
    expect(since.err).toBe("");
    expect(stat(since)).toContain("wave2.txt");
    expect(stat(since)).not.toContain("wave1.txt");
    expect(stat(since)).toContain(wave1);
  });

  it("a round-1 brief past a go inlines only the slices merged after it, and record takes a blocker on those only; with no go, every slice since the trunk (RISA-3099, RISA-3136)", async () => {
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
    const whole = await brief(second, 1);
    expect(whole.out).toContain("## Slice 1: SLICE-ONE-HEADING");
    expect(whole.out).toContain("## Slice 2: SLICE-TWO-HEADING");
    const blocker = (...n) =>
      evidence(`blockers\nwhy\n${n.map((s) => `blocker loops/x.mjs:${s} slice ${s}: X\n`).join("")}`);
    const both = await record(second, 1, "blockers", blocker(1, 2));
    expect(both.err).toBe("");
    expect(listRecords(dir)[0].findings.map((f) => f.slice)).toEqual([1, 2]);
    dir = mkdtempSync(join(root, "store-")); // a fresh store: no blockers below the go
    code({ tip: first, round: 1, verdict: "go" });
    const since = await brief(second, 1);
    expect(since.err).toBe("");
    expect(since.out).toContain("## Slice 2: SLICE-TWO-HEADING");
    expect(since.out).not.toContain("## Slice 1: SLICE-ONE-HEADING");
    const before = record(second, 1, "blockers", blocker(1), cli);
    expect(before.code).toBe(ANSWER_REFUSED_EXIT);
    expect(before.err).toMatch(/names slice 1/);
    expect((await record(second, 1, "blockers", blocker(2))).code).toBe(0);
  });

  it("a plan in parts: the brief holds the card and each part of the landing whole, the others named only, and a blocker needs no slice (RISA-4686)", async () => {
    const plan = (states) =>
      "# Plan: t\n\n| Part | Title | Wave | State | Merge |\n| ---- | ----- | ---- | ----- | ----- |\n" +
      states.map((s, i) => `| ${i + 1} | P | ${i < 2 ? 1 : 2} | ${s} | |\n`).join("") +
      "\n## Part 1: One\n\nACCEPT-ONE\n\n## Part 2: Two\n\nACCEPT-TWO\n\n## Part 3: Three\n\nACCEPT-THREE\n";
    const tipWith = (states) => {
      writeFileSync(join(repo, "plans/t-plan.md"), plan(states));
      git("commit", "-q", "-am", "the plan in parts");
      return git("rev-parse", "HEAD");
    };
    const partOf = async (tip, part) =>
      JSON.parse((await brief(tip, 1, "--parts")).out).find((p) => p.part === part);
    const partsOf = (tip) => partOf(tip, "parts");
    git("checkout", "-q", "-b", "parts", wave2);
    const none = tipWith(["to do", "to do", "to do"]);
    writeFileSync(join(repo, "plans/t-plan.md"), "");
    git("commit", "-q", "-am", "the plan emptied");
    const emptied = git("rev-parse", "HEAD");
    const tip = tipWith(["landed", "done", "to do"]);
    git("checkout", "-q", "prd/t");
    expect(await partsOf(none)).toMatchObject({ parts: [1, 2, 3], others: [] });
    expect(await partsOf(tip)).toMatchObject({ parts: [2], others: [1, 3] });
    // Only a plan in parts is asked for the card's goals.
    expect(await partOf(tip, "goals")).toMatchObject({ goals: 2, earlier: 0 });
    expect(await partOf(wave1, "goals")).toBeUndefined();
    expect(JSON.parse((await run("goals", "--topic", "t", "--tip", tip)).out)).toHaveLength(2);
    expect((await run("goals", "--topic", "no-such", "--tip", tip)).code).toBe(1);
    // An empty plan is none: no goals would hide it.
    expect((await run("goals", "--topic", "t", "--tip", emptied)).code).toBe(1);
    const { out } = await brief(tip, 1);
    expect(out).toContain("CARD-PROMISE");
    expect(out).toContain("ACCEPT-TWO");
    expect(out).not.toContain("ACCEPT-ONE");
    expect(out).not.toContain("ACCEPT-THREE");
    expect(out).toContain("wave1.txt"); // the whole diff from the trunk
    const r = await record(
      tip,
      1,
      "blockers",
      evidence("blockers\nwhy\ngoal 1 not-met: x\ngoal 2 after: y\nblocker loops/x.mjs:1 ONE\n"),
    );
    expect(r.err).toBe("");
    expect(r.out).toContain("blocker loops/x.mjs:1");
    expect(r.out).not.toMatch(/--redo|slice/);
  });

  it("a fix topic's parts: the items they name stand in the card's place, one that can't be read named; a topic with a PRD has none (RISA-4689)", async () => {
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
    const card = async (topic) => JSON.parse((await of(topic, "--parts")).out).find((p) => p.part === "card");
    expect(await card("fixes-lamp")).toEqual({
      part: "card",
      card: "none",
      items: ["B-1", "B-2", "B-99"],
      unread: ["B-99"],
    });
    expect((await card("t")).items).toBeUndefined();
    expect(JSON.parse((await of("fixes-lamp", "--parts")).out).some((p) => p.part === "goals")).toBe(false);
    const { out, err, code: status } = await of("fixes-lamp");
    expect(status).toBe(0);
    expect(err).toContain("B-99");
    expect(out).toContain("ITEM-TEXT-1");
    expect(out).toContain("ITEM-TEXT-2");
    expect(out).not.toContain("ITEM-TEXT-3");
    expect(out).toMatch(/B-99[^]*couldn't be read/);
    expect((await of("t")).out).not.toContain("ITEM-TEXT");
  });

  it("a topic named like a hotfix is briefed from its plan: the branch tells one, not the name", async () => {
    git("checkout", "-q", "-b", "prd/hotfix-path", wave2);
    writeFileSync(join(repo, "plans/hotfix-path-plan.md"), "# Plan\n\n## Slice 1: THE-PATH\n");
    git("add", ".");
    git("commit", "-q", "-m", "a plan");
    const tip = git("rev-parse", "HEAD");
    const r = await run(
      ...["brief", "code", "--topic", "hotfix-path", "--tip", tip, "--round", "1"],
      ...["--evidence", evidence("diff: /tmp/w.diff\n")],
    );
    git("checkout", "-q", "prd/t");
    expect(r.out).toContain("## Slice 1: THE-PATH");
  });

  it("a hotfix's brief has the words it was opened with, and the user's orders (RISA-4768, RISA-5776)", async () => {
    git("checkout", "-q", "-b", "hotfix/lamp", "dev");
    const tip = commit("lamp-fix.txt");
    // The brief is of the branch checked out here, so its worktree stands beside it on none.
    const worktree = join(repo, ".loops/hotfix-lamp");
    git("worktree", "add", "-q", "--detach", worktree);
    const partsOf = async () =>
      JSON.parse(
        (
          await runAs(
            {},
            ...["brief", "code", "--topic", "hotfix-lamp", "--tip", tip, "--round", "1", "--parts"],
            ...["--evidence", evidence("diff: /tmp/w.diff\n")],
          )
        ).out,
      );
    const cardOf = async () => (await partsOf()).find((p) => p.part === "card");
    try {
      expect(await cardOf()).not.toHaveProperty("opening");
      keepOpening(worktree, "Only the lamp");
      expect(await cardOf()).toMatchObject({ opening: true });
      expect((await partsOf()).find((p) => p.part === "orders")).toMatchObject({ projects: [], unread: [] });
    } finally {
      git("worktree", "remove", "--force", worktree);
      git("checkout", "-q", "prd/t");
    }
  });

  it("round 2's brief carries the earlier round", async () => {
    code({ tip: wave1, round: 1, verdict: "blockers" });
    const earlier = evidence("blocker loops/x.mjs:3 EARLIER-BLOCKER\n");
    const r = await brief(fix, 2, "--earlier", earlier);
    expect(r.err).toBe("");
    expect(r.out).toContain("EARLIER-BLOCKER");
    expect(r.out).toContain("round 2");
  });

  it("reads the plan's slice headings at the reviewed tip, not the main checkout's (RISA-2246)", async () => {
    git("checkout", "-q", "-b", "amended", wave2);
    writeFileSync(
      join(repo, "plans/t-plan.md"),
      "# Plan: t\n\n## Slice 1: SLICE-ONE-HEADING\n\n## Slice 3: AMENDED-ON-THE-BRANCH\n",
    );
    git("commit", "-q", "-am", "amend the plan");
    const amended = git("rev-parse", "HEAD");
    git("checkout", "-q", "prd/t");
    const r = await brief(amended, 1);
    expect(r.err).toBe("");
    expect(r.out).toContain("## Slice 3: AMENDED-ON-THE-BRANCH");
    expect(r.out).not.toContain("SLICE-TWO-HEADING");
  });
});
