// --no-review on the code skeptic's go (RISA-2656): with Codex out of credits a code go
// for the tip stands in, found on its own or given by --skeptic; one for another tip is
// refused naming it; with credits a code verdict alone stays refused.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { codeGo, creditsGo, landGo } from "./land-skeptic.ts";
import { CODEX_LOGIN, carried, verdictLine } from "./codex-review.ts";
import { getRecord, recordVerdict } from "../asks/skeptics.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const TOPIC = "throwaway-x";

function setup() {
  const root = testTempDir("land-skeptic-");
  const repo = join(root, "repo");
  const store = join(root, "skeptic");
  mkdirSync(store);
  const git = (...a) => {
    const r = runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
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
    expect(r.line).toContain(`${blockers}, newer than ${go}, found blockers`);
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
    expect(codex().notCarried).toContain("b.ts names a renumbered migration's old number");
  });
});
