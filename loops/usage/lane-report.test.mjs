// usage/lane-report.ts: what each lane built and its idle time over a span, on fixture rows,
// and the landed ids read from a throwaway repo's trunk. Every topic and id is made up.
import { describe, expect, it, onTestFinished } from "vitest";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { formatLanes, landedBetween, laneReport } from "./lane-report.ts";

const at = (/** @type {string} */ hm) => Date.parse(`2026-03-10T${hm}:00.000Z`);
const MIN = 60e3;
/** A worktree made before every span here. */
const OLD = 0;
/** @param {string} topic @param {string[]} times @param {object} [extra] */
const rows = (topic, times, extra = {}) =>
  times.map((t) => ({ topic, line: "builder", at: new Date(at(t)).toISOString(), ...extra }));
const isHotfix = (/** @type {string} */ line) => line.startsWith("hotfix-");
/** @param {object} facts */
const report = (facts) =>
  laneReport({
    rows: [],
    landed: [],
    itemTopic: {},
    unlanded: {},
    open: {},
    isHotfix,
    from: at("00:00"),
    to: at("08:00"),
    ...facts,
  });
const lane = (/** @type {ReturnType<typeof report>} */ r, /** @type {string} */ name) =>
  r.lanes.find((l) => l.lane === name);

describe("laneReport", () => {
  it("counts an open lane idle from its last message to the span's end", () => {
    const r = report({ rows: rows("garden", ["01:00", "01:04", "01:08"]), open: { garden: at("01:00") } });
    expect(lane(r, "garden")).toMatchObject({
      open: true,
      workedMs: 8 * MIN,
      spanMs: 7 * 60 * MIN,
      idleMs: (7 * 60 - 8) * MIN,
    });
  });

  it("starts an open lane's span at the span's start when it worked before it", () => {
    const r = report({
      rows: rows("garden", ["02:00", "02:05"]),
      open: { garden: OLD },
      from: at("03:00"),
    });
    expect(lane(r, "garden")).toMatchObject({ workedMs: 0, spanMs: 5 * 60 * MIN, idleMs: 5 * 60 * MIN });
  });

  it("clips a run crossing the span's start", () => {
    const r = report({
      rows: rows("garden", ["02:56", "03:00", "03:04"]),
      open: { garden: OLD },
      from: at("03:00"),
    });
    expect(lane(r, "garden")).toMatchObject({ workedMs: 4 * MIN, idleMs: (5 * 60 - 4) * MIN });
  });

  it("counts a closed lane to its last message only, and the gaps between its runs as idle", () => {
    const r = report({ rows: rows("orchard", ["01:00", "01:03", "02:00", "02:02"]) });
    expect(lane(r, "orchard")).toMatchObject({
      open: false,
      workedMs: 5 * MIN,
      spanMs: 62 * MIN,
      idleMs: 57 * MIN,
    });
  });

  it("starts an old lane that resumed in the span at the span's start, a new one at its worktree's making", () => {
    const worked = rows("garden", ["07:00", "07:04"]);
    const old = report({ rows: worked, open: { garden: OLD } });
    expect(lane(old, "garden")).toMatchObject({ workedMs: 4 * MIN, idleMs: (8 * 60 - 4) * MIN });
    const fresh = report({ rows: worked, open: { garden: at("06:50") } });
    expect(lane(fresh, "garden")).toMatchObject({ workedMs: 4 * MIN, idleMs: 66 * MIN });
  });

  it("counts no idle time between an earlier worktree's last work and the present one's making (RISA-5285)", () => {
    const early = ["01:00", "01:04", "01:20", "01:24"];
    const at7 = { open: { garden: at("05:00") }, to: at("07:00") };
    const r = report({ rows: rows("garden", early), ...at7 });
    // The 16 minutes between its two early runs, and the two hours since the making.
    expect(lane(r, "garden")).toMatchObject({ workedMs: 8 * MIN, spanMs: 144 * MIN, idleMs: 136 * MIN });
    const back = report({ rows: rows("garden", [...early, "06:00", "06:05"]), ...at7 });
    expect(lane(back, "garden")).toMatchObject({ workedMs: 13 * MIN, idleMs: 131 * MIN });
    // Its earlier life before the span asked for: the present one alone.
    const late = report({ rows: rows("garden", early), ...at7, from: at("03:00") });
    expect(lane(late, "garden")).toMatchObject({ workedMs: 0, spanMs: 120 * MIN });
    // A run crossing the making is counted once.
    const over = report({ rows: rows("garden", ["04:56", "05:00", "05:04"]), ...at7 });
    expect(lane(over, "garden")).toMatchObject({ workedMs: 8 * MIN, spanMs: 124 * MIN });
  });

  it("counts an open lane with no message idle the whole span", () => {
    const r = report({ open: { meadow: OLD } });
    expect(lane(r, "meadow")).toMatchObject({ workedMs: 0, idleMs: 8 * 60 * MIN });
  });

  it("gives a landed item to its item's topic, and one with no topic to its own line", () => {
    const r = report({
      landed: [
        { id: "DEMO-2", at: at("04:00") },
        { id: "DEMO-1", at: at("05:00") },
        { id: "DEMO-3", at: at("06:00") },
        { id: "DEMO-9", at: at("09:00") },
      ],
      itemTopic: { "DEMO-1": "garden", "DEMO-2": "garden", "DEMO-9": "garden" },
    });
    expect(lane(r, "garden")?.items).toEqual(["DEMO-1", "DEMO-2"]);
    expect(lane(r, "")?.items).toEqual(["DEMO-3"]);
    expect(r.total.items).toBe(3);
  });

  it("gives a lane what a landing in its name brought, wherever the item is filed now, and no item still open (RISA-5931)", () => {
    const by = { at: at("04:00"), scope: "garden", sha: "abc1234" };
    const landed = ["DEMO-1", "DEMO-2", null].map((id) => ({ id, ...by }));
    const facts = {
      rows: rows("garden", ["01:00", "01:04"]),
      landed: [...landed, { id: null, at: at("05:00"), scope: "parser", sha: "def5678" }],
      itemTopic: { "DEMO-1": "pond", "DEMO-2": "garden" },
      unfinished: new Set(["DEMO-2"]),
    };
    const r = report(facts);
    expect(r.lanes).toHaveLength(1);
    expect(lane(r, "garden")).toMatchObject({ items: ["DEMO-1"], landings: ["abc1234"] });
    // With no item to name it built something all the same.
    const bare = report({ ...facts, unfinished: new Set(["DEMO-1", "DEMO-2"]) });
    const [, line] = formatLanes(bare);
    expect(line).toContain("abc1234");
    expect(line).not.toContain("DEMO-2");
  });

  it("lists a lane with only unlanded commits, and none that neither worked nor is open", () => {
    const r = report({
      rows: rows("old", ["01:00", "01:02"]),
      unlanded: { pond: 3, dry: 0 },
      from: at("03:00"),
    });
    expect(r.lanes.map((l) => l.lane)).toEqual(["pond"]);
    expect(lane(r, "pond")).toMatchObject({ unlanded: 3, idleMs: 0 });
  });

  it("makes a hotfix's rows its line's lane", () => {
    const r = report({
      rows: rows("hotfix", ["01:00", "01:04"], { kind: "hotfix", line: "hotfix-leak" }),
      open: { "hotfix-leak": OLD },
    });
    expect(lane(r, "hotfix-leak")).toMatchObject({ workedMs: 4 * MIN });
  });

  it("orders the lanes by idle time, longest first, and sums them", () => {
    const r = report({
      rows: [...rows("busy", ["00:00", "00:04"]), ...rows("idle", ["04:00"])],
      open: { busy: OLD, idle: at("04:00"), never: OLD },
    });
    expect(r.lanes.map((l) => l.lane)).toEqual(["never", "busy", "idle"]);
    expect(r.total.idleMs).toBe(r.lanes.reduce((n, l) => n + l.idleMs, 0));
    expect(r.total.workedMs).toBe(4 * MIN);
  });
});

describe("landedBetween", () => {
  it("reads each id's newest landing commit on the trunk, never a release's or a merge's, in the span only", () => {
    const repo = tempDir("lane-report-");
    onTestFinished(() => removeTemp(repo));
    const git = (/** @type {string[]} */ args, when = "") =>
      runGroup("git", ["-C", repo, ...args], {
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.invalid",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.invalid",
          ...(when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {}),
        },
      });
    git(["init", "-q", "-b", "main"]);
    const commit = (/** @type {string} */ subject, /** @type {string} */ hm) =>
      git(["commit", "-q", "--allow-empty", "-m", subject], `2026-03-10T${hm}:00Z`);
    commit("fix(garden): the gate (DEMO-1)", "00:30");
    commit("feat(garden): the path (DEMO-2, DEMO-1)", "01:30");
    commit("refactor(garden): the beds (DEMO-3)", "02:00");
    commit("chore(release): v0.0.1 (DEMO-5)", "02:30");
    commit("Merge the hedge (DEMO-6)", "02:40");
    commit("fix(pond): the pump (DEMO-4)", "09:00");
    const ids = { lookupPattern: "DEMO-\\d+", normalize: (/** @type {string} */ s) => s.toUpperCase() };
    const got = landedBetween(repo, "main", {
      from: at("01:00"),
      to: at("08:00"),
      ids: /** @type {any} */ (ids),
    });
    expect(got.filter((l) => l.id)).toMatchObject([
      { id: "DEMO-1", at: at("01:30"), scope: "garden" },
      { id: "DEMO-2", at: at("01:30") },
      { id: "DEMO-3", at: at("02:00") },
    ]);
    expect(got.filter((l) => !l.id).map((l) => l.at)).toEqual([at("01:30"), at("02:00")]);
  });
});
