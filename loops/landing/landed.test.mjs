// A prd/ branch's last landing and what it carries past it (landed.ts), in a
// throwaway repo: the landing found through a later dev sync, each tail kind,
// the dispatcher's landed topics (B-431), and the items left.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import {
  blockedOf,
  inProgressOf,
  itemsLeft,
  landedTopics,
  triagedOf,
  workItemsLeft,
} from "./landed-items.ts";
import { landedWithCode, tailOf } from "./landed-slices.ts";
import { lastLanding } from "./trunk-facts.ts";

let root, repo;
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const commit = (files, msg) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    writeFileSync(join(repo, f), text);
  }
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};
const plan = (rows) =>
  `# Plan: T\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n`;
const DONE = "| 1 | 1 | merged | abc |";

/** prd/<topic> from dev with FILES, landed in dev with a --no-ff merge; returns the merge. */
const landed = (topic, files) => {
  git("checkout", "-qb", `prd/${topic}`, "dev");
  commit(files, `feat(${topic}): work`);
  git("checkout", "-q", "dev");
  git("merge", "-q", "--no-ff", "-m", `feat(${topic}): land`, `prd/${topic}`);
  return git("rev-parse", "HEAD");
};
/** A commit on BRANCH, back on dev after. */
const onBranch = (branch, files, msg = "docs: landed") => {
  git("checkout", "-q", branch);
  commit(files, msg);
  git("checkout", "-q", "dev");
};

beforeAll(() => {
  root = realpathSync(tempDir("landed-test-"));
  repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "dev", repo]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ])
    git("config", k, v);
  commit({ "README.md": "r\n" }, "chore: init");
});
afterAll(() => removeTemp(root));

describe("lastLanding and tailOf", () => {
  it("finds no landing for a branch that never landed", () => {
    git("checkout", "-qb", "prd/fresh", "dev");
    git("checkout", "-q", "dev");
    expect(lastLanding(repo, "prd/fresh", "dev")).toBeNull();
    expect(tailOf(repo, "prd/fresh", "dev", "fresh")).toMatchObject({ kind: "merged", landing: null });
    onBranch("prd/fresh", { "a.ts": "1" }, "feat: a");
    expect(tailOf(repo, "prd/fresh", "dev", "fresh")).toMatchObject({ kind: "unlanded", commits: 1 });
  });

  it("names the landing merge, and each kind of tail past it", () => {
    const merge = landed("one", { "one.ts": "1", "plans/one-plan.md": plan(DONE) });
    expect(lastLanding(repo, "prd/one", "dev")?.sha).toBe(merge);
    expect(tailOf(repo, "prd/one", "dev", "one")).toMatchObject({
      kind: "merged",
      landing: merge,
      commits: 0,
    });
    onBranch("prd/one", { "plans/one-plan.md": `${plan(DONE)}\nLanded.\n` });
    expect(tailOf(repo, "prd/one", "dev", "one")).toMatchObject({ kind: "plan", landing: merge, commits: 1 });
    onBranch("prd/one", { "docs/one.md": "# One\n" });
    expect(tailOf(repo, "prd/one", "dev", "one")).toMatchObject({ kind: "docs", commits: 2 });
    onBranch("prd/one", { "one.ts": "2" }, "fix: more");
    expect(tailOf(repo, "prd/one", "dev", "one")).toMatchObject({ kind: "code", commits: 3 });
  });

  it("calls a tail of the plan alone plan with paths.plans elsewhere, and docs where the config names another folder", () => {
    landed("east", { "east.ts": "1" });
    onBranch("prd/east", { "work/plans/east-plan.md": plan(DONE) });
    vi.stubEnv("RISA_CONFIG", SAMPLE_CONFIG);
    try {
      expect(tailOf(repo, "prd/east", "dev", "east")).toMatchObject({ kind: "plan", commits: 1 });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(tailOf(repo, "prd/east", "dev", "east")).toMatchObject({ kind: "docs", commits: 1 });
  });

  it("still finds its own landing after a dev sync brings another topic's, and reads only its own tail", () => {
    const merge = landed("two", { "two.ts": "1" });
    const other = landed("other", { "other.ts": "1" });
    git("checkout", "-q", "prd/two");
    git("merge", "-q", "--no-ff", "-m", "chore(two): merge dev into prd/two", "dev");
    git("checkout", "-q", "dev");
    expect(lastLanding(repo, "prd/two", "dev")?.sha).toBe(merge);
    expect(lastLanding(repo, "prd/other", "dev")?.sha).toBe(other);
    expect(tailOf(repo, "prd/two", "dev", "two")).toMatchObject({ kind: "empty", landing: merge });
    onBranch("prd/two", { "plans/two-plan.md": plan(DONE) });
    expect(tailOf(repo, "prd/two", "dev", "two")).toMatchObject({
      kind: "plan",
      files: ["plans/two-plan.md"],
    });
  });
});

describe("landedTopics, the dispatcher's guard", () => {
  it("names a topic landed with only docs past it and no slice left, and no other", () => {
    const merge = landed("fin", { "fin.ts": "1", "plans/fin-plan.md": plan(DONE) });
    onBranch("prd/fin", { "plans/fin-plan.md": `${plan(DONE)}\nLanded in dev.\n` });
    landed("open", { "open.ts": "1", "plans/open-plan.md": plan(`${DONE}\n| 2 | 2 | not started | |`) });
    landed("coded", { "coded.ts": "1", "plans/coded-plan.md": plan(DONE) });
    onBranch("prd/coded", { "coded.ts": "2" }, "fix: after");
    landed("notable", { "notable.ts": "1", "plans/notable-plan.md": "# Plan\n\n## Status\n\nAll in.\n" });
    git("checkout", "-qb", "prd/unlanded", "dev");
    commit({ "plans/unlanded-plan.md": plan(DONE) }, "docs: plan");
    git("checkout", "-q", "dev");
    // A landing of the plan alone, with no table yet: its work hasn't started.
    landed("planonly", { "plans/planonly-plan.md": "# Plan\n\n## Status\n\nPlanned.\n" });
    expect(
      landedTopics(repo, ["fin", "open", "coded", "notable", "unlanded", "planonly", "nobranch"], "dev"),
    ).toEqual({
      fin: { sha: merge },
      notable: { sha: expect.any(String) },
    });
  });

  // RISA-3559: the words of a prompt are work, landed or not; a doc beside them isn't.
  it("reads a prompt's Markdown as code, past the landing and in it", () => {
    const words = { "loops/roles/words/tidy.md": "Tidy.\n" };
    const noTable = { "plans/worded-plan.md": "# Plan\n\n## Status\n\nAll in.\n" };
    const worded = landed("worded", { ...words, ...noTable });
    onBranch("prd/worded", { "docs/worded.md": "# Worded\n" });
    expect(landedTopics(repo, ["worded"], "dev")).toEqual({ worded: { sha: worded } });
    onBranch("prd/worded", { "loops/roles/words/tidy.md": "Tidy up.\n" }, "fix: words");
    expect(tailOf(repo, "prd/worded", "dev", "worded").kind).toBe("code");
    expect(landedTopics(repo, ["worded"], "dev")).toEqual({});
  });

  // RISA-1197: med-intervals landed every wave, then its orchestrator committed a
  // docs-only close-out ("Topic closed" in _Status_) and the dispatcher restarted it.
  it("names a topic whose docs-only close-out dropped its slice table or kept it all merged", () => {
    const status = (body) => `# Plan: T\n\n## Status\n\n${body}\n\n## Architectural decisions\n\nNone.\n`;
    const two = `${DONE}\n| 2 | 2 | todo | |`;
    const dropped = landed("dropped", { "dropped.ts": "1", "plans/dropped-plan.md": status(plan(two)) });
    onBranch("prd/dropped", {
      "plans/dropped-plan.md": status("**Topic closed:** every wave landed; `risa rm dropped` next."),
    });
    const kept = landed("kept", { "kept.ts": "1", "plans/kept-plan.md": plan(two) });
    onBranch("prd/kept", {
      "plans/kept-plan.md": `${plan(`${DONE}\n| 2 | 2 | landed | def |`)}\n**Topic closed.**\n`,
    });
    landed("todo", { "todo.ts": "1", "plans/todo-plan.md": plan(DONE) });
    onBranch("prd/todo", { "plans/todo-plan.md": `${plan(two)}\n**Topic closed.**\n` });
    landed("tailcode", { "tailcode.ts": "1", "plans/tailcode-plan.md": plan(two) });
    onBranch("prd/tailcode", { "plans/tailcode-plan.md": status("**Topic closed.**"), "tailcode.ts": "2" });
    expect(landedTopics(repo, ["dropped", "kept", "todo", "tailcode"], "dev")).toEqual({
      dropped: { sha: dropped },
      kept: { sha: kept },
    });
  });

  // RISA-4519: rm deleted the landed branch with the row left planned, and the dispatcher
  // started the topic again on a fresh branch off the trunk.
  it("reads a restarted topic's landing from the trunk, unless work or a standing row is left", () => {
    const row = (n, state) => `| ${n} | 1 | ${state} | |`;
    /** TOPIC landed with slice 1 merged on its branch, then started again at the trunk's tip. */
    const restarted = (topic, planText) => {
      git("checkout", "-qb", `prd/${topic}`, "dev");
      commit({ [`plans/${topic}-plan.md`]: planText }, `docs(${topic}): plan`);
      git("checkout", "-qb", `slice/${topic}/1`);
      commit({ [`${topic}.ts`]: "1" }, `feat(${topic}): work`);
      git("checkout", "-q", `prd/${topic}`);
      git("merge", "-q", "--no-ff", "-m", `feat(${topic}): work (slice 1, B-1)`, `slice/${topic}/1`);
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", `${topic} wave 1: the work (B-1)`, `prd/${topic}`);
      const sha = git("rev-parse", "HEAD");
      git("branch", "-qD", `prd/${topic}`, `slice/${topic}/1`);
      return sha;
    };
    // `again`'s row lags its landing; `lost`'s slice 2 merged into a branch that never landed.
    const again = restarted("again", plan(row(1, "in progress")));
    restarted("more", plan(`${DONE}\n${row(2, "planned")}`));
    restarted("lost", plan(`${DONE}\n${row(2, "merged")}`));
    restarted("headed", `${plan("")}\n## Slice 1: a\n\n## Slice 2: b\n`);
    commit({ "plans/never-plan.md": plan(DONE), "later.ts": "1" }, "docs(never): plan (slice 1, B-2)");
    const topics = ["again", "more", "lost", "headed", "never"];
    for (const t of topics) git("branch", `prd/${t}`, "dev");
    const rows = topics.map((topic) => ({ topic, flags: [] }));
    const item = (status) => () => [{ id: "B-1", status }];
    const read = (opts) => landedTopics(repo, topics, "dev", { rows, items: item("landed"), ...opts });

    expect(read({})).toEqual({ again: { sha: again } });
    for (const status of ["triaged", "ready", "in-progress"])
      expect(read({ items: item(status) })).toEqual({});
    expect(read({ items: () => null })).toEqual({});
    expect(read({ rows: [{ topic: "again", flags: ["standing"] }] })).toEqual({});
    // A commit of its own is new work.
    onBranch("prd/again", { "again.ts": "2" }, "feat(again): more");
    expect(read({})).toEqual({});
  });

  it("gives nothing for no topics or a repo it can't read", () => {
    expect(landedTopics(repo, [], "dev")).toEqual({});
    expect(landedTopics(join(root, "nowhere"), ["fin"], "dev")).toEqual({});
  });
});

describe("many topics' reads with bounds (RISA-5617)", () => {
  /** What landedTopics and landedWithCode make of TOPICS in REPO, and what each tells as unread. */
  const judged = (repo, topics, topicMs) => {
    const unread = [];
    const bounds = { ms: scaledWait(60_000), topicMs, unread: (why, topic) => unread.push([topic, why]) };
    return {
      plain: Object.keys(landedTopics(repo, topics, "dev", { bounds })),
      code: Object.keys(landedWithCode(repo, topics, "dev", bounds)),
      unread,
    };
  };

  it("a hung git costs its own topic alone, neither landed nor with code past it", () => {
    for (const t of ["b1", "b2", "b3"]) landed(t, { [`${t}.ts`]: "1", [`plans/${t}-plan.md`]: plan(DONE) });
    onBranch("prd/b3", { "b3.ts": "2" }, "fix: after");
    const topics = ["b1", "b2", "b3"];
    const whole = { plain: ["b1", "b2"], code: ["b3"], unread: [] };
    expect(judged(repo, topics, scaledWait(20_000))).toEqual(whole);

    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    const real = String(runGroup("sh", ["-c", "command -v git"]).stdout).trim();
    const hangs = `#!/bin/sh\ncase " $* " in *" prd/b1 "*) exec sleep 600;; esac\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, "git"), hangs, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const why = expect.stringContaining("gave no answer in time");
      expect(judged(repo, topics, scaledWait(2_000))).toEqual({
        plain: ["b2"],
        code: ["b3"],
        unread: [
          ["b1", why],
          ["b1", why],
        ],
      });
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("says what git said of a plan it can't show", () => {
    landed("b4", { "b4.ts": "1", "plans/b4-plan.md": plan(DONE) });
    const bin = join(root, "bin-show");
    mkdirSync(bin, { recursive: true });
    const real = String(runGroup("sh", ["-c", "command -v git"]).stdout).trim();
    const fails = `#!/bin/sh\ncase " $* " in *" show "*) echo 'fatal: the oven is cold' >&2; exit 128;; esac\nexec '${real}' "$@"\n`;
    writeFileSync(join(bin, "git"), fails, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { unread } = judged(repo, ["b4"], scaledWait(20_000));
      expect(unread[0]).toEqual(["b4", expect.stringMatching(/plan can't be read: fatal: the oven is cold/)]);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("a repo it can't read is told once, for them all", () => {
    const why = expect.any(String);
    expect(judged(join(root, "nowhere"), ["b1", "b2"], 1_000)).toEqual({
      plain: [],
      code: [],
      unread: [
        [undefined, why],
        [undefined, why],
      ],
    });
  });
});

describe("itemsLeft", () => {
  it("names the items that aren't landed, staging, live or dropped", () => {
    const items = ["landed", "staging", "live", "dropped", "ready", "in-progress", "triaged"].map(
      (status, i) => ({
        id: `B-${i + 1}`,
        status,
      }),
    );
    expect(itemsLeft(items)).toEqual(["B-5", "B-6", "B-7"]);
    expect(itemsLeft([])).toEqual([]);
  });
});

// RISA-2504: rm closes a topic whose only items left are triaged follow-ups.
describe("workItemsLeft", () => {
  const item = (id, status) => ({ id, status });
  const base = [item("A", "triaged"), item("B", "blocked"), item("C", "in-progress")];
  const work = (items, slices, withTriaged = true) =>
    workItemsLeft(
      itemsLeft(items),
      inProgressOf(items),
      slices,
      blockedOf(items),
      ...(withTriaged ? [triagedOf(items)] : []),
    );

  it("drops triaged items with no slice left, never inbox or open ones", () => {
    expect(triagedOf([...base, item("D", "inbox")])).toEqual(["A"]);
    expect(work(base, [])).toEqual([]);
    expect(work([...base, item("D", "inbox")], [])).toEqual(["D"]);
    expect(work([...base, item("E", "ready")], [])).toEqual(["E"]);
  });

  it("keeps triaged items left while a slice is left, no table is read, or none are passed", () => {
    expect(work(base, ["3"])).toContain("A");
    expect(work(base, null)).toContain("A");
    expect(work(base, [], false)).toEqual(["A"]);
  });

  const cli = (items) =>
    runGroup(process.execPath, [join(import.meta.dirname, "landed.ts"), "work-left"], {
      input: JSON.stringify(items),
      encoding: "utf8",
      limit: 30,
    });

  it("work-left passes a topic with only triaged items and names an open one", () => {
    const clear = cli([item("A", "triaged")]);
    expect([clear.status, clear.stdout.trim()]).toEqual([0, ""]);
    const open = cli([item("A", "triaged"), item("E", "ready")]);
    expect([open.status, open.stdout.trim()]).toEqual([1, "E"]);
  });
});
