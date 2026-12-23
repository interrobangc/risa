// The trunk-brake notice (brake-notice.mjs): its text, how it is read back, one worded with `dev`
// included, which trunk verdict clears it, and the sweep of the live ones on a throwaway repo. The
// commands that post and clear one are in blame.test.mjs and ci.test.mjs.
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { backlogIds } from "../loops/config/config.ts";
import { removeTemp, runShort, tempDir } from "../loops/test-support/test-temp.mjs";
import {
  brakeNotice,
  clearFixedNotices,
  clearsBrakeNotice,
  noticeKey,
  parseBrakeNotice,
} from "./brake-notice.mjs";
import { findingKey, keyMark } from "./finding-key.mjs";

const TIP = "d".repeat(40);
const NARROWED = "e".repeat(40);
const UNIT = "scripts/loops/a.test.mjs";
const UNIT2 = "scripts/loops/b.test.mjs";
const INT = "lib/x.int.test.ts";
const test1 = { job: "unit", file: UNIT, name: "one" };
const test2 = { job: "unit", file: UNIT2, name: "two" };
/** A verdict file the project's CI wrote (verdict.fixtures/). @param {string} name */
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./verdict.fixtures/${name}.json`, import.meta.url), "utf8"));

/** A failure as blame places a brake. @param {{ job?: string, file?: string, name?: string | null }} f */
const placed = (f) => ({ ...f, key: findingKey(f), brake: true });
const T1 = placed(test1);
const T2 = placed(test2);
const job = placed({ job: "static" });
const id = (/** @type {number} */ n) => backlogIds().id(n);
const notice = (/** @type {number} */ n, /** @type {any} */ f, trunk = "main") => ({
  id: `n${n}`,
  text: brakeNotice(id(n), f, trunk),
});

/** A whole green unit verdict on the trunk's tip, with O's fields over it. @param {any} [o] */
const green = ({ tests = [], infra = [], brakeJobs = [], ...o } = {}) => ({
  version: 1,
  commit: TIP,
  target: o.commit ?? TIP,
  tier: "unit",
  narrowed: false,
  narrowedFiles: [],
  kind: "green",
  failed: {
    jobs: [...new Set(tests.map((/** @type {any} */ t) => t.job))],
    files: [...new Set(tests.map((/** @type {any} */ t) => t.file))],
    tests,
    truncated: false,
    unnamedJobs: [],
  },
  afterRerun: null,
  flaky: [],
  brake: { jobs: brakeJobs, tests: [], files: [] },
  infra: { jobs: infra },
  quarantined: [],
  quarantineList: [],
  ...o,
});
const narrowed = (/** @type {string[]} */ files) =>
  green({ commit: NARROWED, target: TIP, narrowed: true, narrowedFiles: files });

describe("a brake notice's text", () => {
  const KEY = "KEY";
  const LONG = `${"long ".repeat(50)}end`;
  // Taken from the code before the move (RISA-4931): a live notice outlasts a release.
  it.each([
    ["a test", test1, "main", `main brake ${id(9)} [ci-key ${KEY}]: ${UNIT}: one`, `${UNIT}: one`],
    [
      "a test, worded with dev",
      test1,
      "dev",
      `dev brake ${id(9)} [ci-key ${KEY}]: ${UNIT}: one`,
      `${UNIT}: one`,
    ],
    [
      "a whole file",
      { file: UNIT, name: null },
      "main",
      `main brake ${id(9)} [ci-key ${KEY}]: ${UNIT}`,
      UNIT,
    ],
    [
      "a job",
      { job: "static" },
      "main",
      `main brake ${id(9)} [ci-key job-static]: the static job`,
      "the static job",
    ],
    [
      "spaces in a name",
      { file: UNIT, name: "a\n  b" },
      "main",
      `main brake ${id(9)} [ci-key ${KEY}]: ${UNIT}: a b`,
      `${UNIT}: a b`,
    ],
  ])("of %s is as it was, and reads back", (_what, f, trunk, text, label) => {
    const key = findingKey(f);
    const made = brakeNotice(id(9), placed(f), trunk);
    expect(made).toBe(text.replace(KEY, key));
    // A trunk named main reads one worded with dev too.
    expect(parseBrakeNotice(made, "main")).toEqual({ id: id(9), key, label });
    expect(noticeKey(made, "main")).toBe(key);
  });

  it("is cut at 200 characters, its key whole", () => {
    const made = brakeNotice(id(9), placed({ file: UNIT, name: LONG }), "main");
    expect(made).toHaveLength(200);
    expect(made.endsWith("…")).toBe(true);
    expect(noticeKey(made, "main")).toBe(findingKey({ file: UNIT, name: LONG }));
  });

  it("names the config's trunk when none is given", () => {
    expect(brakeNotice(id(9), T1)).toBe(`dev brake ${id(9)} ${keyMark(T1.key)}: ${UNIT}: one`);
    expect(noticeKey(brakeNotice(id(9), T1))).toBe(T1.key);
  });

  it("is no other text: another trunk's, one with no key, someone else's", () => {
    for (const text of [
      `staging brake ${id(7)} ${keyMark("k")}: x`,
      `main brake ${id(7)}: x`,
      `a main brake ${id(7)} ${keyMark("k")}: x`,
      "someone else's notice",
    ])
      expect(parseBrakeNotice(text, "main"), text).toBeNull();
  });

  it("escapes a trunk name the pattern would read as a pattern", () => {
    expect(noticeKey(brakeNotice(id(9), T1, "release.1"), "release.1")).toBe(T1.key);
    expect(noticeKey(`releaseX1 brake ${id(9)} ${keyMark(T1.key)}: x`, "release.1")).toBeNull();
  });
});

describe("the verdict that clears a brake notice (RISA-1113)", () => {
  const listed = { quarantineList: [{ file: UNIT, name: "one" }] };
  const T3 = placed({ ...test1, name: "three" });
  const LONG = placed({ ...test1, name: "long ".repeat(50) });
  const wholeFile = placed({ file: UNIT, name: null });

  // The answers of the code before the move (RISA-4931), its item's commit on the tip each time.
  it.each(
    /** @type {[string, any, any, boolean][]} */ ([
      ["a whole green run", T1, green(), true],
      ["a whole green run, the notice a whole file's", wholeFile, green(), true],
      ["a whole green run, the test's name cut short", LONG, green(), true],
      ["a run that failed another file", T1, green({ kind: "file", tests: [test2] }), true],
      [
        "a run that failed another test of the file",
        T1,
        green({ kind: "file", tests: [{ ...test1, name: "other" }] }),
        false,
      ],
      ["a run it flaked in", T1, green({ kind: "flake", flaky: [test1] }), false],
      ["a brake on it", T1, green({ kind: "brake", brake: { jobs: [], tests: [], files: [UNIT] } }), false],
      ["an infra verdict", T1, green({ kind: "infra" }), false],
      ["a run with an infra job", T1, green({ infra: ["unit-1"] }), false],
      ["a cut list", T1, green({ kind: "file", failed: { ...green().failed, truncated: true } }), false],
      ["a proof run", T1, green({ forcedFlake: "x" }), false],
      ["a run that didn't build", T1, green({ notBuilt: ["unit"] }), false],
      ["a lower tier", T1, green({ tier: "static" }), false],
      ["a lower tier than the one asked for", T1, green({ ranTier: "static" }), false],
      ["a verdict of an unknown tier", T1, green({ tier: "nope" }), false],
      ["a narrowed run of the file", T1, narrowed([UNIT]), true],
      ["a narrowed run of another file", T1, narrowed([INT]), false],
      ["a listed test's run with no result", T1, green(listed), false],
      [
        "a listed test's own pass",
        T1,
        green({ ...listed, quarantined: [{ ...test1, status: "passed" }] }),
        true,
      ],
      [
        "a listed test's own failure",
        T1,
        green({ ...listed, quarantined: [{ ...test1, status: "failed" }] }),
        false,
      ],
      [
        "the project CI's own verdict, the test listed and skipped",
        T1,
        fixture("dev-quarantined-skipped"),
        false,
      ],
      ["the same verdict, for a test beside it", T3, fixture("dev-quarantined-skipped"), true],
      [
        "the project CI's own verdict, the test listed and failed",
        T1,
        fixture("dev-quarantined-failed"),
        false,
      ],
      [
        "the project CI's own verdict, the test listed and passed",
        T1,
        fixture("dev-quarantined-passed"),
        true,
      ],
      ["a whole run of the job", job, green(), true],
      ["a run that failed the job", job, green({ kind: "brake", brakeJobs: ["static"] }), false],
      ["a narrowed run, for a job", job, narrowed([UNIT]), false],
      ["no verdict", T1, null, false],
    ]),
  )("%s", (_what, f, verdict, cleared) => {
    for (const trunk of ["main", "dev"])
      expect(
        clearsBrakeNotice(notice(1, f, trunk), { commit: "c1", verdict, onTip: () => true, trunk: "main" }),
        `worded with ${trunk}`,
      ).toBe(cleared);
  });

  const clears = (/** @type {any} */ o) =>
    clearsBrakeNotice(notice(1, T1), {
      commit: "c1",
      verdict: green(),
      onTip: () => true,
      trunk: "main",
      ...o,
    });

  it("asks whether the item's commit is on the tip the verdict ran, a narrowed run's its target", () => {
    /** @type {string[][]} */ const asked = [];
    const onTip = (/** @type {string} */ c, /** @type {string} */ tip) => (asked.push([c, tip]), true);
    expect(clears({ onTip })).toBe(true);
    expect(clears({ onTip, verdict: narrowed([UNIT]) })).toBe(true);
    expect(asked).toEqual([
      ["c1", TIP],
      ["c1", TIP],
    ]);
  });

  it("keeps one whose commit isn't on the tip, or whose item has no commit", () => {
    expect(clears({ onTip: () => false })).toBe(false);
    let asked = false;
    const onTip = () => (asked = true);
    expect(clears({ commit: "", onTip })).toBe(false);
    expect(clears({ commit: undefined, onTip })).toBe(false);
    expect(asked).toBe(false);
  });

  it("another notice never clears", () => {
    const other = { text: `staging brake ${id(1)} ${keyMark(T1.key)}: ${UNIT}: one` };
    expect(
      clearsBrakeNotice(other, { commit: "c1", verdict: green(), onTip: () => true, trunk: "main" }),
    ).toBe(false);
  });
});

describe("the sweep, on a throwaway repo", () => {
  const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ args) => {
    const r = runShort("git", ["-C", dir, ...args], { encoding: "utf8" });
    return { ok: r.status === 0, out: String(r.stdout).trim() };
  };
  /** A repo with base → fix → tip on main, and a side commit off base. */
  const repo = () => {
    const dir = tempDir("risa-sweep-");
    const git = (/** @type {string[]} */ ...args) => gitIn(dir, args).out;
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.test");
    git("config", "user.name", "Test");
    const commit = (/** @type {string} */ m) => (
      git("commit", "--quiet", "--allow-empty", "-m", m),
      git("rev-parse", "HEAD")
    );
    const base = commit("base");
    const fix = commit("fix");
    const tip = commit("tip");
    git("checkout", "--quiet", "-b", "side", base);
    const side = commit("side");
    return { dir, fix, tip, side };
  };
  // Built once: a sweep only reads it.
  /** @type {ReturnType<typeof repo>} */ let r;
  beforeAll(() => void (r = repo()));
  afterAll(() => removeTemp(r.dir));
  /** @param {{ dir: string }} r @param {any} o */
  function sweepWorld(
    r,
    { notices = /** @type {any[]} */ ([]), items = /** @type {any} */ ([]), list = null } = {},
  ) {
    /** @type {string[]} */ const lines = [];
    const board = [...notices];
    const io = /** @type {any} */ ({
      git: (/** @type {string[]} */ args) => gitIn(r.dir, args),
      log: (/** @type {string} */ l) => lines.push(l),
      backlogItems: () => items,
      board: () => ({
        list: list ?? (() => board),
        post: () => {},
        withdraw: (/** @type {string} */ id) =>
          void board.splice(
            board.findIndex((n) => n.id === id),
            1,
          ),
      }),
    });
    return { io, lines, board };
  }

  it("withdraws a notice whose fix is on the tip, and keeps the rest", () => {
    const T3 = placed({ ...test1, name: "three" });
    const other = { id: "x", text: "someone else's notice" };
    const notices = [notice(1, T1), notice(2, T2), notice(3, T3), { ...notice(4, job, "dev") }, other];
    const items = [
      { id: id(1), commit: r.fix },
      { id: id(2), commit: r.side },
      { id: id(3), commit: "" },
      { id: id(4), commit: r.fix },
    ];
    const w = sweepWorld(r, { notices, items });
    const gone = clearFixedNotices(w.io, green({ commit: r.tip }), "main");
    expect(gone).toEqual(["n1", "n4"]);
    expect(w.board.map((n) => n.id)).toEqual(["n2", "n3", "x"]);
    expect(w.lines.filter((l) => l.startsWith("withdrew "))).toHaveLength(2);

    const narrowed = sweepWorld(r, { notices, items });
    const other3 = green({ commit: NARROWED, target: r.tip, narrowed: true, narrowedFiles: [INT] });
    expect(clearFixedNotices(narrowed.io, other3, "main")).toEqual([]);
    expect(narrowed.board).toHaveLength(notices.length);
  });

  it("a failing board or backlog read withdraws nothing and warns", () => {
    const items = [{ id: id(1), commit: r.fix }];
    const broken = sweepWorld(r, {
      items,
      list: () => {
        throw new Error("board unreadable");
      },
    });
    expect(clearFixedNotices(broken.io, green({ commit: r.tip }), "main")).toEqual([]);
    expect(broken.lines).toEqual(["warning: the notice board: board unreadable"]);

    const noBacklog = sweepWorld(r, { notices: [notice(1, T1)], items: null });
    expect(clearFixedNotices(noBacklog.io, green({ commit: r.tip }), "main")).toEqual([]);
    expect(noBacklog.board).toHaveLength(1);
    expect(noBacklog.lines).toEqual([
      "warning: could not read the backlog, so no main brake notice is cleared",
    ]);
  });
});
