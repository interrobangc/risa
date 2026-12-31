// Which commit a code review's brief starts from, and which rounds may run (code-brief.ts), in a throwaway
// repo with its records in a folder.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { codeGo } from "../landing/land-skeptic.ts";
import { runShort, tempDir } from "../test-support/test-temp.mjs";
import { codeBriefStart, codePart } from "./code-brief.ts";
import { recordAnswer } from "./record-answer.ts";
import { listRecords } from "./record-store.ts";
import { recordVerdict } from "./records.ts";
import { markLanded } from "./marks.ts";
import { codeBriefBase, codeNextRound, codeRoundRefusal } from "./rounds.ts";
import { SkepticError } from "./verdict-values.ts";

/** A code verdict's values as its flags would give them. */
const GIVEN = {
  ...{ kind: "code", why: "w", topic: "t", session: null, option: null, action: null, question: null },
  ...{ offers: [], askerClass: null, slice: null, trigger: null, pass: null },
};

let root, dir;
beforeAll(() => {
  root = tempDir("code-brief-");
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

/** The code FN is refused with (true for one that has none), or null. */
const refusal = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof SkepticError) return e.code ?? true;
    throw e;
  }
};

describe("a code review's round 3 (RISA-2916)", () => {
  let repo;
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
  const at = (tip) => ({ records: dir, topic: "t", tip, repo, trunk: "dev" });
  /** The code of what a brief of TIP in ROUND, or a go recorded of it, is refused for; null for none. */
  const brief = (tip, round) => refusal(() => codePart(at(tip), String(round), false));
  const record = (tip, round) =>
    refusal(() =>
      recordAnswer(
        { ...GIVEN, verdict: "go", tip, round: String(round), answer: () => "go\nw\n" },
        {
          records: () => dir,
          repo: () => repo,
          listed: () => ({ shown: [], parts: false }),
          goals: () => [],
          short: () => false,
        },
      ),
    );
  const blockers = (tip, round) =>
    recordVerdict(dir, { kind: "code", verdict: "blockers", why: "w", topic: "t", tip, round });
  const rounds = () => listRecords(dir).map((r) => [r.verdict, r.round]);
  const refused = (tip, round) => codeRoundRefusal(dir, "t", tip, repo, round)?.code ?? null;

  // A throwaway repo: the fixture's trunk is dev, with a topic branch off it.
  const initRepo = () => {
    repo = mkdtempSync(join(root, "round3-"));
    git("init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    writeFileSync(join(repo, "one.txt"), "one\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    git("checkout", "-q", "-b", "prd/t");
  };

  it("a tip past a go is a new round 1, and one past blockers still refuses round 1 (RISA-3079)", () => {
    initRepo();
    const wave1 = commit("wave1.txt");
    const fix = commit("fix.txt");
    const wave2 = commit("wave2.txt");
    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: wave1, round: 1 });
    // A later wave past a go is reviewed whole: round 1, not round 2's narrowed brief.
    expect(refused(wave2, 1)).toBeNull();
    expect(brief(wave2, 1)).toBeNull();
    blockers(wave2, 1);
    const past = commit("fix2.txt");
    expect(refused(past, 1)).toBe("round-mismatch");
    expect(codeRoundRefusal(dir, "t", past, repo, 1)?.message).toMatch(/--round 2/);
    expect(refused(past, 2)).toBeNull();
    // The fix between the go and the blocked wave is still a round 1 of its own.
    expect(refused(fix, 1)).toBeNull();
  });

  it("a fix past a go is its round 2, briefed from the go's tip; an unrelated tip is round 1 (RISA-3145)", () => {
    initRepo();
    const base = git("rev-parse", "HEAD");
    const a = commit("wave.txt");
    git("checkout", "-q", "-b", "side", base);
    const other = commit("other.txt");
    git("checkout", "-q", "prd/t");
    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: a, round: 1 });
    const b = commit("ci-fix.txt");
    expect(refused(b, 2)).toBeNull();
    expect(brief(b, 2)).toBeNull();
    expect(codeBriefBase(dir, "t", b, repo, "dev")).toBe(a);
    expect(record(b, 2)).toBeNull();
    // The go's own tip, and a tip not descending from it, are no fix past it.
    expect(refused(a, 2)).toBe("round-mismatch");
    expect(refused(other, 1)).toBeNull();
    expect(refused(other, 2)).toBe("round-mismatch");
  });

  it("takes a round-3 brief and go on a fix past round-2 blockers, and refuses one past none, and round 4", () => {
    initRepo();
    const wave = commit("wave.txt");
    const fix1 = commit("fix1.txt");
    const fix2 = commit("fix2.txt");
    const fix3 = commit("fix3.txt");

    blockers(wave, 1);
    // Past only round-1 blockers: no round 3.
    expect(refused(fix1, 3)).toBe("round-3-unblocked");
    expect(brief(fix1, 3)).not.toBeNull();
    expect(record(fix1, 3)).not.toBeNull();
    expect(rounds()).toEqual([["blockers", 1]]);

    blockers(fix1, 2);
    // The blocked tip itself is no fix past it.
    expect(refused(fix1, 3)).toBe("round-3-unblocked");
    expect(record(fix1, 3)).not.toBeNull();
    expect(refused(fix2, 3)).toBeNull();
    expect(brief(fix2, 3)).toBeNull();
    expect(record(fix2, 3)).toBeNull();
    expect(rounds()).toEqual([
      ["blockers", 1],
      ["blockers", 2],
      ["go", 3],
    ]);
    expect(codeGo(dir, "t", fix2, "dev", repo).ok).toBe(true);

    // Round 4 never runs: asked for, or a fix past round-3 blockers.
    expect(refused(fix2, 4)).toBe("round-4");
    expect(refusal(() => blockers(fix2, 4))).toBe("round-4");
    expect(brief(fix2, 4)).not.toBeNull();
    expect(record(fix2, 4)).not.toBeNull();
    blockers(fix2, 3);
    expect(refused(fix3, 3)).toBe("round-4");
    expect(refused(fix3, 2)).toBe("round-4");
    expect(refused(fix2, 3)).toBe("round-4");
    expect(brief(fix3, 2)).not.toBeNull();
    expect(record(fix3, 2)).not.toBeNull();
    expect(brief(fix3, 3)).not.toBeNull();
    expect(record(fix3, 3)).not.toBeNull();
    expect(listRecords(dir)).toHaveLength(4);
  });

  it("a short review sends work back twice, the second read for the named faults alone (RISA-6229)", () => {
    initRepo();
    const back = (tip, round, rounds) =>
      recordVerdict(dir, { kind: "code", verdict: "blockers", why: "w", topic: "t", tip, round, rounds });
    const [wave, fix1, fix2] = ["wave.txt", "fix1.txt", "fix2.txt"].map(commit);
    const next = (tip) => codeNextRound(dir, "t", tip, repo);
    const named = (tip, round) => codePart(at(tip), round, true).namedOnly;
    expect(named(wave, "1")).toBe(false);
    back(wave, 1, 2);
    expect(next(fix1)).toBe(2);
    expect(named(fix1, "2")).toBe(true);
    expect(codePart(at(fix1), "2", true).keepsBar).toBe(false);
    back(fix1, 2, 2);
    // No third read, on the blockers' own tip or a fix past it.
    expect([next(fix1), next(fix2)]).toEqual([4, 4]);
    for (const round of [2, 3]) expect(refused(fix2, round)).toBe("round-4");
    // Landed, the next work starts afresh; so does a fix past a go, whose blockers were answered.
    markLanded(dir, "t", Date.now() + 1);
    expect(next(fix2)).toBe(1);
  });

  it("a short review keeps three rounds once any read names an area that does, or came before the setting", () => {
    for (const [first, second] of [
      [3, 2],
      [2, 3],
      [undefined, 2],
    ]) {
      dir = mkdtempSync(join(root, "store-"));
      initRepo();
      const [wave, fix1, fix2] = ["wave.txt", "fix1.txt", "fix2.txt"].map(commit);
      const back = (tip, round, rounds) =>
        recordVerdict(dir, { kind: "code", verdict: "blockers", why: "w", topic: "t", tip, round, rounds });
      back(wave, 1, first);
      back(fix1, 2, second);
      expect(codeNextRound(dir, "t", fix2, repo)).toBe(2);
      expect(codePart(at(fix2), "2", true)).toMatchObject({ namedOnly: false, keepsBar: true });
    }
  });

  it("a short review past a go counts its reads afresh", () => {
    initRepo();
    const tips = ["wave.txt", "fix.txt", "ci-fix.txt", "fix2.txt", "fix3.txt"].map(commit);
    const say = (i, verdict, round) =>
      recordVerdict(dir, { kind: "code", verdict, why: "w", topic: "t", tip: tips[i], round, rounds: 2 });
    say(0, "blockers", 1);
    say(1, "go", 2);
    // Past a go the area isn't settled yet: the round picks its own bar.
    expect(codePart(at(tips[2]), "2", true)).toMatchObject({ namedOnly: false, keepsBar: false });
    say(2, "blockers", 1);
    expect(codeNextRound(dir, "t", tips[3], repo)).toBe(2);
    say(3, "blockers", 2);
    expect(codeNextRound(dir, "t", tips[4], repo)).toBe(4);
  });

  it("starts a brief of slices at the last go alone, and one of parts or a hotfix at the last review, blockers too", () => {
    initRepo();
    const first = commit("first.txt");
    const second = commit("second.txt");
    const third = commit("third.txt");
    const starts = (tip, round, whole) => {
      const { from, fromBlockers, start, diffStat } = codePart(at(tip), round, whole);
      const files = ["first.txt", "second.txt", "third.txt"].filter((f) => diffStat.includes(f));
      return { from, fromBlockers, start, files };
    };
    const trunk = { from: null, fromBlockers: false, start: "dev" };
    for (const whole of [false, true])
      expect(starts(first, "1", whole)).toEqual({ ...trunk, files: ["first.txt"] });

    blockers(first, 1);
    expect(starts(second, "2", false)).toEqual({ ...trunk, files: ["first.txt", "second.txt"] });
    const past = { from: first, fromBlockers: true, start: first, files: ["second.txt"] };
    expect(starts(second, "2", true)).toEqual(past);

    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: second, round: 2 });
    const since = { from: second, fromBlockers: false, start: second, files: ["third.txt"] };
    for (const whole of [false, true]) expect(starts(third, "1", whole)).toEqual(since);
    expect(codeBriefStart(at(third))).toEqual({ base: "dev", from: second, start: second });
  });

  it("tells the cases of the very diff it starts: from the trunk for slices past blockers, else only the later ones", () => {
    initRepo();
    const withCases = (...titles) => {
      const text = titles.map((t) => `it("${t}", () => {\n  bake("${t}");\n});\n`).join("");
      writeFileSync(join(repo, "oven.test.mjs"), text);
      git("add", ".");
      git("commit", "-q", "-m", "cases");
      return git("rev-parse", "HEAD");
    };
    const titles = (tip, round, whole) =>
      codePart(at(tip), round, whole)
        .added()
        ?.map((c) => c.title);
    const first = withCases("rye");
    expect(titles(first, "1", true)).toEqual(["rye"]);
    blockers(first, 1);
    const second = withCases("rye", "oat");
    expect(titles(second, "2", true)).toEqual(["oat"]);
    expect(titles(second, "2", false)).toEqual(["rye", "oat"]);
  });

  it("gives a whole brief the last review's goals, and refuses a diff git can't read", () => {
    initRepo();
    const first = commit("first.txt");
    const goals = [{ n: 1, goal: "it glows", state: "met", evidence: "first.txt:1" }];
    recordVerdict(dir, { kind: "code", verdict: "go", why: "w", topic: "t", tip: first, round: 1, goals });
    const second = commit("second.txt");
    expect(codePart(at(second), "1", true).earlierGoals).toEqual(goals);
    expect(codePart(at(second), "1", false).earlierGoals).toEqual([]);
    expect(() => codePart({ ...at(second), trunk: "gone", topic: "u" }, "1", false)).toThrow(
      /git diff --stat gone\.\.\./,
    );
  });
});
