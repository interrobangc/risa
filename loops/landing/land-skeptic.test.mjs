// --no-review on the code skeptic's go (RISA-2656): with Codex out of credits a code go
// for the tip stands in, found on its own or given by --skeptic; one for another tip is
// refused naming it; with credits a code verdict alone stays refused.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { codeDecision, codeGo, creditsDecision, creditsGo, landGo } from "./land-skeptic.ts";
import { surelyStale } from "./carry-past.ts";
import { carryReport } from "./carry.ts";
import { carried, testsRefusal } from "./carry-refusals.ts";
import { CODEX_LOGIN } from "./codex-query.ts";
import { verdictLine } from "./codex-review.ts";
import { FIX_FIRST, getRecord, recordVerdict } from "../review/door.ts";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

const TOPIC = "throwaway-x";

function setup() {
  const root = testTempDir("land-skeptic-");
  const repo = join(root, "repo");
  const store = join(root, "skeptic");
  mkdirSync(store);
  const git = (...a) => {
    const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(repo);
  git("init", "-q", "-b", "dev");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  const commit = (file, text) => {
    writeFileSync(join(repo, file), text);
    git("add", "-A");
    git("commit", "-qm", `change ${file}`);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(repo, "ci"));
  commit("a.ts", "base");
  git("checkout", "-qb", `prd/${TOPIC}`);
  const code = (tip, verdict = "go") =>
    recordVerdict(store, { kind: "code", verdict, why: "read the diff", topic: TOPIC, tip, round: 1 }).id;
  return { repo, store, git, commit, code };
}

const TIP = "a".repeat(40);
const OLD = "b".repeat(40);
const OLDER = "c".repeat(40);
/** A code record of VERDICT on TIP. */
const read = (id, verdict, tip = TIP) => ({ id, kind: "code", topic: TOPIC, tip, verdict, why: `why ${id}` });

describe("the code gate's walk, on values", () => {
  const plain = { why: null, map: false, pairs: false, lists: [], renames: [], context: false };
  /** The decision on RECORDS, newest first, with what it asked. CARRIES and TESTS: the tips that do. */
  const decide = (
    records,
    { carries = {}, tests = {}, refreshed = false, nothing = false, round = 1 } = {},
  ) => {
    const asked = [];
    const note = (what, answer) => (asked.push(what), answer);
    const r = codeDecision(
      { records, topic: TOPIC, tip: TIP },
      {
        carry: (from) =>
          note(
            `carry ${from[0]}`,
            from in carries ? { ...plain, ...carries[from] } : { ...plain, why: "no" },
          ),
        tests: (from) =>
          note(
            `tests ${from[0]}`,
            from in tests ? { why: null, tests: tests[from] } : { why: "no", tests: [] },
          ),
        refreshed: () => refreshed,
        nothingToReview: () => note("nothing", nothing),
        nextRound: () => note("round", round),
      },
    );
    return { ...r, asked };
  };

  it.each(["go", "override"])("a %s on the tip passes, and asks nothing of the checkout", (verdict) => {
    expect(decide([read("s1", verdict)])).toMatchObject({ ok: true, record: { id: "s1" }, asked: [] });
  });

  it("blockers on the tip refuse, naming them and the round to run", () => {
    const r = decide([read("s1", "blockers")], { round: 2 });
    expect(r).toMatchObject({ ok: false, record: { id: "s1" }, round: 2 });
    expect(r.line).toContain("s1 found blockers");
    expect(r.line).toContain("--round 2");
  });

  it("a go carries from an older tip, naming what came since", () => {
    const took = {
      map: true,
      pairs: true,
      lists: ["ci/list.txt"],
      renames: [{ from: "1-a.sql", to: "2-a.sql" }],
    };
    const r = decide([read("s1", "go", OLD)], { carries: { [OLD]: took }, refreshed: true });
    expect(r).toMatchObject({ ok: true, record: { id: "s1" } });
    for (const word of [
      OLD.slice(0, 7),
      "context-map",
      "context-pairs",
      "ci/list.txt",
      "2-a.sql",
      "test-times",
    ])
      expect(r.line).toContain(word);
  });

  it("a go carries past the reviewed diff's tests, where nothing else does", () => {
    const r = decide([read("s1", "go", OLD)], { tests: { [OLD]: ["x.test.mjs"] } });
    expect(r.ok).toBe(true);
    expect(r.line).toContain("x.test.mjs");
    expect(r.asked).toEqual(["carry b", "tests b"]);
  });

  it("blockers that carry stop the walk before an older go could", () => {
    const carries = { [OLD]: {}, [OLDER]: {} };
    const r = decide([read("s2", "blockers", OLD), read("s1", "go", OLDER)], { carries });
    expect(r).toMatchObject({ ok: false, record: { id: "s2" } });
    expect(r.asked).not.toContain("carry c");
  });

  it("walks past a record that doesn't carry to an older one that does", () => {
    const r = decide([read("s2", "blockers", OLD), read("s1", "go", OLDER)], { carries: { [OLDER]: {} } });
    expect(r).toMatchObject({ ok: true, record: { id: "s1" } });
  });

  it("no record passes a diff with nothing to review, and refuses any other", () => {
    expect(decide([], { nothing: true })).toMatchObject({ ok: true, asked: ["nothing"] });
    expect(decide([])).toMatchObject({ ok: false, record: null, round: 1 });
    // Blockers stand, whatever the diff is.
    expect(decide([read("s1", "blockers")], { nothing: true }).ok).toBe(false);
  });

  it("names no review to run at the blockers' own tip, nor past round 3", () => {
    for (const round of [0, 4]) {
      const r = decide([read("s1", "blockers")], { round });
      expect(r).toMatchObject({ ok: false, round });
      expect(r.line).not.toContain("prompt skeptic code");
    }
  });
});

describe("the credits gate, on values", () => {
  const own = (record, ok = true) => ({ ok, record, line: "own" });
  const decide = (given, mine) => creditsDecision({ given, topic: TOPIC, tip: TIP, own: mine });

  it("with no code record given, is the code gate's answer", () => {
    for (const mine of [own(read("s1", "go")), own(null, false)]) expect(decide([], mine)).toBe(mine);
  });

  it("passes on a given go or override of the tip, and on one that carries to it", () => {
    for (const verdict of ["go", "override"]) {
      const r = read("s1", verdict);
      expect(decide([r], own(r))).toMatchObject({ ok: true, record: r });
    }
    const old = read("s1", "go", OLD);
    expect(decide([old], own(old))).toMatchObject({ ok: true, record: old });
  });

  it.each([
    ["another topic's", { ...read("s1", "go"), topic: "other" }, own(null, false), "other's code review"],
    ["one that found blockers", read("s1", "blockers"), own(null, false), "s1 found blockers"],
    ["one a newer record overrules", read("s1", "go"), own(read("s2", "blockers"), false), "newer than s1"],
    ["one of another tip", read("s1", "go", OLD), own(null, false), "s1 judged bbbbbbb"],
  ])("refuses %s, and says so", (_, given, mine, says) => {
    const r = decide([given], mine);
    expect(r.ok).toBe(false);
    expect(r.line).toContain(says);
  });
});

describe("creditsGo: --no-review with Codex out of credits", () => {
  it("passes on a code go for the tip, found on its own or given by --skeptic", () => {
    const { repo, store, commit, code } = setup();
    const tip = commit("b.ts", "one");
    const id = code(tip);
    for (const ids of [[], [id]]) {
      const r = creditsGo(store, TOPIC, tip, "dev", repo, ids);
      expect(r.ok, r.line).toBe(true);
      expect(r.record.id).toBe(id);
    }
  });

  it("refuses a given code go for another tip, naming both tips", () => {
    const { repo, store, commit, code } = setup();
    const old = commit("b.ts", "one");
    const id = code(old);
    const tip = commit("b.ts", "two");
    const r = creditsGo(store, TOPIC, tip, "dev", repo, [id]);
    expect(r.ok).toBe(false);
    expect(r.line).toContain(`${id} judged ${old.slice(0, 7)}`);
    expect(r.line).toContain(tip.slice(0, 7));
  });

  it("refuses a given code go on the tip when a newer code record there found blockers, naming it", () => {
    const { repo, store, commit, code } = setup();
    const tip = commit("b.ts", "one");
    const go = code(tip);
    const blockers = code(tip, "blockers");
    const r = creditsGo(store, TOPIC, tip, "dev", repo, [go]);
    expect(r.ok, r.line).toBe(false);
    expect(r.line).toEqual(lineWith(blockers, `newer than ${go}`, "found blockers"));
  });
});

describe("landGo: --no-review with Codex's credits", () => {
  it("refuses a code verdict alone: it needs a land skeptic's go", () => {
    const { store, commit, code } = setup();
    const tip = commit("b.ts", "one");
    const id = code(tip);
    const r = landGo([getRecord(store, id)], { topic: TOPIC, tip, action: "no-review" });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(id);
  });
});

// A fix to the reviewed diff's own tests only (a baseline, say) keeps the code go, as it
// keeps Codex's clean (RISA-4056); anything else since needs its own review.
describe("codeGo: a go carries past a fix to the reviewed diff's own tests", () => {
  const reviewed = () => {
    const s = setup();
    s.commit("b.ts", "one");
    const from = s.commit("b.test.mjs", "expect one");
    s.code(from);
    return { ...s, from };
  };

  it("carries to a tip changing only test files the reviewed diff touched, naming them", () => {
    const { repo, store, commit, from } = reviewed();
    const tip = commit("b.test.mjs", "expect one, baseline fixed");
    const r = codeGo(store, TOPIC, tip, "dev", repo);
    expect(r.ok, r.line).toBe(true);
    expect(r.line).toContain(from.slice(0, 7));
    expect(r.line).toContain("b.test.mjs");
  });

  it("leaves the go stale past a code file or a test file new to the diff", () => {
    for (const file of ["b.ts", "c.test.mjs"]) {
      const { repo, store, commit } = reviewed();
      commit("b.test.mjs", "expect one, baseline fixed");
      const tip = commit(file, "more");
      const r = codeGo(store, TOPIC, tip, "dev", repo);
      expect(r.ok, `${file}: ${r.line}`).toBe(false);
    }
  });
});

// A docs wave that also refreshes the durations table has no code to review (RISA-4203).
describe("codeGo: a wave of Markdown and the durations table, with no code review recorded", () => {
  it("passes, and refuses once any other file changes too", () => {
    const { repo, store, commit } = setup();
    commit("notes.md", "a note");
    const docs = commit("ci/test-times.json", "{}");
    expect(codeGo(store, TOPIC, docs, "dev", repo).ok).toBe(true);
    const more = commit("ci/other.json", "{}");
    expect(codeGo(store, TOPIC, more, "dev", repo).ok).toBe(false);
  });
});

// Markdown agents act on is reviewed as code is (RISA-5872).
describe("codeGo: the round the gate needs next", () => {
  it("is 2 after round-1 blockers, none at two round-2 blockers' tip and 3 on a fix, none past round 3 (RISA-2975, RISA-3137)", () => {
    const { repo, store, commit } = setup();
    const asked = (tip) => codeGo(store, TOPIC, tip, "dev", repo);
    const blockers = (tip, round) =>
      recordVerdict(store, {
        kind: "code",
        verdict: "blockers",
        why: "read the diff",
        topic: TOPIC,
        tip,
        round,
      });
    let tip = commit("b.ts", "work");
    expect(asked(tip).round).toBe(1);
    blockers(tip, 1);
    expect(asked(tip).round).toBe(2);
    tip = commit("b.ts", "fix 1");
    blockers(tip, 2);
    expect(asked(tip).round).toBe(2);
    tip = commit("b.ts", "fix 2");
    blockers(tip, 2);
    // At the blockers' own tip no round runs: the refusal asks for a fix first.
    expect(asked(tip).round).toBe(0);
    expect(asked(tip).line).toContain(FIX_FIRST);
    tip = commit("b.ts", "fix 3");
    expect(asked(tip).round).toBe(3);
    blockers(tip, 3);
    expect(asked(commit("b.ts", "fix 4")).round).toBe(4);
  });
});

describe("codeGo: a change of a skill", () => {
  it("needs a review of its own, and one after the review too", () => {
    const { repo, store, commit, code } = setup();
    mkdirSync(join(repo, "skills"));
    const first = commit("skills/a.md", "a step");
    expect(codeGo(store, TOPIC, first, "dev", repo).ok).toBe(false);
    code(first);
    expect(codeGo(store, TOPIC, commit("notes.md", "a note"), "dev", repo).ok).toBe(true);
    expect(codeGo(store, TOPIC, commit("skills/a.md", "another"), "dev", repo).ok).toBe(false);
  });
});

// A standing topic keeps every review it had: the landed ones are told stale at once (RISA-5958).
describe("codeGo: a standing topic's landed reviews", () => {
  const DOCS = "\\.md$";
  /** A topic whose N waves were each reviewed and landed, then DO's commits on top. */
  const standing = (n) => {
    const s = setup();
    const waves = [];
    for (let i = 0; i < n; i++) {
      waves.push(s.commit(`wave-${i}.ts`, "code"));
      s.code(waves[i], i ? "go" : "blockers");
    }
    s.git("branch", "-f", "dev", "HEAD");
    return { ...s, waves };
  };
  /** The git commands codeGo starts for TIP, and its answer. */
  const asked = (s, tip) => {
    const trace = join(s.repo, "../trace");
    writeFileSync(trace, "");
    vi.stubEnv("GIT_TRACE", trace);
    try {
      const go = codeGo(s.store, TOPIC, tip, "dev", s.repo);
      return { go, starts: readFileSync(trace, "utf8").match(/built-in: git/g).length };
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it("cost the same however many there are, and none covers new code", () => {
    const [few, many] = [3, 9].map((n) => {
      const s = standing(n);
      return asked(s, s.commit("next.ts", "new"));
    });
    expect([few.go.ok, many.go.ok]).toEqual([false, false]);
    expect(many.starts).toBe(few.starts);
  });

  it("still cover a tip with only docs since", () => {
    const s = standing(3);
    // The newest review is of a tip this one doesn't build on: the older go is asked past it.
    s.git("checkout", "-q", "-b", "elsewhere");
    s.code(s.commit("else.ts", "x"), "blockers");
    s.git("checkout", "-q", `prd/${TOPIC}`);
    const { go } = asked(s, s.commit("notes.md", "a note"));
    expect(go).toMatchObject({ ok: true, record: { tip: s.waves[2] } });
  });

  it("are named only where both rules refuse them", () => {
    const s = standing(3);
    const [first, second, last] = s.waves;
    s.git("checkout", "-q", "-b", "aside", first);
    const aside = s.commit("aside.ts", "x");
    s.git("checkout", "-q", `prd/${TOPIC}`);
    const unlanded = s.commit("next.ts", "new");
    const all = [first, second, last, aside, unlanded, "d".repeat(40)];
    /** Those named of ALL at the tip, each of them checked against the two rules. */
    const named = (tip) => {
      const stale = surelyStale(s.repo, "dev", all, tip, DOCS, []);
      for (const from of stale) {
        expect(carryReport(s.repo, "dev", from, tip, DOCS, { overlap: true, lists: [] }).why).toBeTruthy();
        expect(testsRefusal(s.repo, "dev", from, tip, DOCS).why).toBeTruthy();
      }
      return all.filter((t) => stale.has(t));
    };
    expect(named(s.commit("café.ts", "é"))).toEqual([first, second, last, aside, all[5]]);
    // Docs and tests alone since the last landed one: that one is left to the rules.
    s.git("reset", "-q", "--hard", last);
    s.commit("a.test.mjs", "a test");
    expect(named(s.commit("café.md", "é"))).toEqual([first, second, aside, unlanded, all[5]]);
    // A PR of context pairs alone, whose counts the rules may take: only what it doesn't build on.
    s.git("reset", "-q", "--hard", last);
    mkdirSync(join(s.repo, "loops/checks"), { recursive: true });
    const pairs = s.commit("loops/checks/context-pairs.json", '{"allowed":{}}');
    expect(named(pairs)).toEqual([aside, unlanded, all[5]]);
  });

  it("are each left to the rules where git can't compare them at once", () => {
    const s = standing(2);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(surelyStale(s.repo, "no-such-trunk", s.waves, s.commit("n.ts", "n"), DOCS, []).size).toBe(0);
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});

// Another topic landed migration 0002 first; the branch merged the trunk and generated its own
// again as 0003 (RISA-4659). Only that, its SQL the same bytes, keeps the reviews.
describe("a trunk merge that renumbered the branch's migration", () => {
  const DIR = "db/migrations";
  const OLD = "0002_crews.sql";
  const NEW = "0003_crews.sql";
  const SQL = "create table crews (id int);\n";
  const entry = (idx, tag, when) => ({ idx, version: "7", when, tag, breakpoints: true });
  const snapshot = (id, prevId, ...tables) => ({
    id,
    prevId,
    version: "7",
    tables: Object.fromEntries(tables.map((t) => [t, { name: t }])),
  });
  const FIRST = entry(0, "0001_init", 100);
  const DOCKS = entry(1, "0002_docks", 300);

  /**
   * The branch reviewed with 0002_crews, the trunk with 0002_docks, and the merge renumbering
   * it: a function giving both verdicts on that merge with FILES over it (null removes one).
   */
  function renumber({ drizzle = true, branch = {} } = {}) {
    const s = setup();
    const write = (all) => {
      for (const [file, value] of Object.entries(all)) {
        const path = join(s.repo, file);
        if (value === null) rmSync(path, { force: true });
        else {
          if (!drizzle && file.includes("/meta/")) continue;
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
        }
      }
      s.git("add", "-A");
    };
    const journal = (...entries) => ({ version: "7", dialect: "postgresql", entries });
    const save = (all, what) => {
      write(all);
      s.git("commit", "-qm", what);
      return s.git("rev-parse", "HEAD");
    };
    s.git("checkout", "-q", "dev");
    save(
      {
        [`${DIR}/0001_init.sql`]: "create table ships (id int);\n",
        [`${DIR}/meta/_journal.json`]: journal(FIRST),
        [`${DIR}/meta/0001_snapshot.json`]: snapshot("s1", "s0", "ships"),
      },
      "init",
    );
    s.git("checkout", "-q", "-B", `prd/${TOPIC}`);
    const from = save(
      {
        "b.ts": "one",
        [`${DIR}/${OLD}`]: SQL,
        [`${DIR}/meta/_journal.json`]: journal(FIRST, entry(1, "0002_crews", 200)),
        [`${DIR}/meta/0002_snapshot.json`]: snapshot("mine", "s1", "ships", "crews"),
        ...branch,
      },
      "crews",
    );
    s.code(from);
    s.git("checkout", "-q", "dev");
    const trunk = {
      [`${DIR}/0002_docks.sql`]: "create table docks (id int);\n",
      [`${DIR}/meta/_journal.json`]: journal(FIRST, DOCKS),
      [`${DIR}/meta/0002_snapshot.json`]: snapshot("docks", "s1", "ships", "docks"),
    };
    save(trunk, "docks");
    s.git("checkout", "-q", `prd/${TOPIC}`);
    // Stops on the journal's conflict when there is one; the files below settle it.
    runGroup("git", ["-C", s.repo, "merge", "-q", "--no-ff", "--no-commit", "dev"], { encoding: "utf8" });
    const good = save(
      {
        ...trunk,
        [`${DIR}/${OLD}`]: null,
        [`${DIR}/${NEW}`]: SQL,
        [`${DIR}/meta/_journal.json`]: journal(FIRST, DOCKS, entry(2, "0003_crews", 400)),
        [`${DIR}/meta/0003_snapshot.json`]: snapshot("again", "docks", "ships", "docks", "crews"),
      },
      "merge dev",
    );
    const review = { status: "completed", commit_sha: from, has_unresolved_findings: false };
    const body = `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: review })} -->`;
    const comments = {
      nodes: [{ author: { login: CODEX_LOGIN }, body, updatedAt: "2026-01-01T00:00:00Z" }],
    };
    return (files) => {
      let tip = good;
      if (files) {
        s.git("reset", "-q", "--hard", good);
        write(files);
        s.git("commit", "-q", "--amend", "-m", "merge dev");
        tip = s.git("rev-parse", "HEAD");
      }
      const where = { repo: s.repo, trunk: "dev", docs: "\\.md$" };
      return {
        go: codeGo(s.store, TOPIC, tip, "dev", s.repo),
        codex: () => carried({ headRefOid: tip, comments }, where),
      };
    };
  }
  it.each([
    ["with drizzle's files", true],
    ["plain SQL", false],
  ])("carries the code go and Codex's clean, both lines naming both numbers: %s", (_what, drizzle) => {
    const { go, codex } = renumber({ drizzle })();
    expect(go.ok, go.line).toBe(true);
    expect(go.line).toContain(`${OLD} to ${NEW}`);
    const verdict = codex();
    expect(verdict.state, verdict.notCarried).toBe("clean");
    expect(verdictLine(verdict)).toContain(`${OLD} to ${NEW}`);
  });

  const journal = (...entries) => ({
    [`${DIR}/meta/_journal.json`]: { version: "7", dialect: "postgresql", entries },
  });
  const made = entry(2, "0003_crews", 400);
  const snap = (...args) => ({ [`${DIR}/meta/0003_snapshot.json`]: snapshot(...args) });
  const REFUSED = [
    ["one changed SQL byte", { [`${DIR}/${NEW}`]: SQL.replace("int", "Int") }],
    ["an edited trunk migration", { [`${DIR}/0002_docks.sql`]: "select 1;\n" }],
    ["an edited trunk journal entry", journal(FIRST, { ...DOCKS, when: 301 }, made)],
    ["a `when` older than the trunk's last", journal(FIRST, DOCKS, { ...made, when: 200 })],
    ["a snapshot not on the one before it", snap("again", "s1", "ships", "docks", "crews")],
    ["a snapshot with a table of its own", snap("again", "docks", "ships", "docks", "crews", "x")],
    ["an extra changed file", { "a.ts": "slipped in" }],
  ];
  it("refuses each other change in the merge", () => {
    const verdicts = renumber();
    for (const [what, files] of REFUSED) {
      const { go } = verdicts(files);
      expect(go.ok, `${what}: ${go.line}`).toBe(false);
    }
  });

  it("refuses when a file of the PR names the old number", () => {
    const { go, codex } = renumber({ branch: { "b.ts": `run("${OLD}")` } })();
    expect(go.ok, go.line).toBe(false);
    expect(codex().notCarried).toEqual(lineWith("b.ts", "renumbered"));
  });
});
