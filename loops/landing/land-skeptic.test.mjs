// --no-review on the code skeptic's go (RISA-2656): with Codex out of credits a code go
// for the tip stands in, found on its own or given by --skeptic; one for another tip is
// refused naming it; with credits a code verdict alone stays refused.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { codeGo, creditsGo, landGo } from "./land-skeptic.ts";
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
  return { repo, store, commit, code };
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
