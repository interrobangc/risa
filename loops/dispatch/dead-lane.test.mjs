// The dead lanes (RISA-4392): the pick's `down` reasons, how long each has stood, and the one
// message to the coordinator.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEAD_LANE_MIN, deadLanes } from "./dead-lane.ts";
import { inHandOf, leftIn } from "./finish-facts.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { pick } from "../scheduling/pick.ts";
import { readState } from "./state.ts";
import { deadLaneStep } from "./step-calls-fixture.ts";
import { branchKinds, loadConfig } from "../config/config.ts";
import { planFile } from "../planning/door.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-01T12:00:00Z");
const later = (min) => NOW + min * 60_000;
const facts = (session = {}, over = {}) => ({
  now: NOW,
  rows: [{ topic: "a", state: "running", flags: [], open: 1, waiting: 1, ...over.row }],
  worktrees: [{ name: "a", branch: "prd/a" }],
  sessions: [{ name: "prd-a", live: false, managed: true, ...session }],
  ...over.facts,
});
const landed = { landed: { a: { sha: "aaaaaaaa" } } };
const downOf = (f) =>
  pick(f)
    .reasons.filter((r) => r.down)
    .map((r) => r.topic);

describe("the pick's down reasons", () => {
  it.each([
    ["landed", facts({}, { facts: landed })],
    ["signed off", facts({ bye: NOW })],
    ["ended in its rm", facts({ removing: "2026-03-01T11:00:00Z" })],
    ["done with its worktree left", facts({}, { row: { state: "done" } })],
    ["standing with nothing open", facts({}, { row: { flags: ["standing"], open: 0, waiting: 0 } })],
  ])("marks a lane whose orchestrator is gone: %s", (_, f) => {
    expect(downOf(f)).toEqual(["a"]);
  });

  it.each([
    ["live", facts({ live: true }, { facts: landed })],
    ["of unknown liveness", facts({ unknown: true }, { facts: landed })],
    ["to be reopened", facts()],
    ["waiting on the resume", facts({ resuming: true })],
    ["held by the user", facts({}, { row: { flags: ["hold"] }, facts: landed })],
  ])("marks none whose orchestrator is %s", (_, f) => {
    expect(downOf(f)).toEqual([]);
  });
});

describe("deadLanes", () => {
  const down = [{ topic: "a", why: "landed", down: true }];

  it("is due once the lane has been dead for the whole window, keeping its first time", () => {
    const first = deadLanes(undefined, down, NOW);
    expect(first.due).toEqual([]);
    expect(deadLanes(first.since, down, later(DEAD_LANE_MIN - 1)).due).toEqual([]);
    const at = deadLanes(first.since, down, later(DEAD_LANE_MIN));
    expect(at.due).toMatchObject([{ topic: "a", minutes: DEAD_LANE_MIN }]);
    expect(at.since).toEqual(first.since);
  });

  it("forgets a lane that is no longer down", () => {
    const { since } = deadLanes(undefined, down, NOW);
    expect(deadLanes(since, [{ topic: "a", why: "running" }], later(60))).toEqual({ since: {}, due: [] });
  });
});

// RISA-5225: rest and forgotten work read the same in the coordinator's note.
describe("what a lane holds", () => {
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
    const r = runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
    expect(r.status, String(r.stderr)).toBe(0);
  };
  const row = (/** @type {number} */ open) => [{ topic: "a", open, waiting: 1 }];

  it("tells a lane at rest from one with commits, edits and claims, and says what it can't read", () => {
    const main = testTempDir("dead-lane-left-");
    const loops = join(main, ".loops");
    const lane = join(loops, "a");
    mkdirSync(loops);
    git(main, "init", "-q", "-b", branchKinds().trunk);
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "prd/a", lane);
    const p = { main, loops };
    const write = (/** @type {string} */ name, text = "1\n") => {
      mkdirSync(dirname(join(lane, name)), { recursive: true });
      writeFileSync(join(lane, name), text);
    };
    const commit = (/** @type {string} */ name) => {
      git(lane, "add", ".");
      git(lane, "commit", "-q", "-m", name);
    };
    const trunk = branchKinds().trunk;
    expect(leftIn("a", p, row(1))).toContain("commits not landed: 0, uncommitted files: 0, items claimed: 0");
    expect(inHandOf("a", p)).toEqual({});
    // Its own plan is no work, before its first landing too; two of its three parts are still to build.
    const part = (/** @type {number} */ n, /** @type {string} */ state) =>
      `| ${n} | Part ${n} | 1 | ${state} | |`;
    const table = ["| Part | Title | Wave | State | Merge |", "| ---- | ----- | ---- | ----- | ----- |"];
    const rows = [part(1, "landed"), part(2, "to do"), part(3, "to do")];
    const parts = [1, 2, 3].map((n) => `## Part ${n}: Part ${n}\n\nBuild.\n`);
    const plan = planFile(loadConfig().config, "a", "plan");
    write(plan, ["# Plan: a", "", "## Status", "", ...table, ...rows, "", ...parts].join("\n"));
    commit("plan");
    expect(inHandOf("a", p)).toEqual({});
    expect(leftIn("a", p, row(1))).toContain("commits not landed: 0");
    expect(leftIn("a", p, row(1))).toContain("plan parts not built: 2");
    // Each new file counts, whatever git is set to show.
    git(main, "config", "status.showUntrackedFiles", "no");
    write("yard/fence.js");
    write("yard/gate.js");
    expect(inHandOf("a", p)).toEqual({ left: "files not committed" });
    expect(leftIn("a", p, row(3))).toContain("uncommitted files: 2, items claimed: 2");
    commit("yard");
    expect(inHandOf("a", p)).toEqual({ left: "commits not landed" });
    // Work known to be there says more than a mailbox nobody could read.
    expect(inHandOf("a", p, true)).toEqual({ left: "commits not landed" });
    // Landed on origin's trunk, the one here not brought level yet.
    git(main, "update-ref", `refs/remotes/origin/${trunk}`, "prd/a");
    expect(inHandOf("a", p)).toEqual({});
    expect(inHandOf("a", p, true)).toEqual({ unread: "its mailbox can't be read" });
    // Past a landing a page counts as code does, in the note as in the rule.
    write("docs/yard.md");
    commit("page");
    expect(inHandOf("a", p)).toEqual({ left: "commits not landed" });
    expect(leftIn("a", p, row(1))).toContain("commits not landed: 1");
    const none = testTempDir("dead-lane-none-");
    const unread = leftIn("a", { main: none, loops: none });
    expect(unread.match(/can't be read/g)).toHaveLength(4);
    expect(inHandOf("a", { main: none, loops: none })).toHaveProperty("unread");
  });
});

describe("deadLaneStep", () => {
  const setup = () => {
    const main = testTempDir("dead-lane-");
    const state = join(main, "dispatch.json");
    writeFileSync(state, "{}");
    const told = [];
    const tick = (reasons, min, dryRun = false) =>
      deadLaneStep({ state, main, loops: main }, reasons, {
        dryRun,
        tell: (t) => told.push(t),
        out: () => {},
        now: later(min),
      });
    return { state, told, tick };
  };
  const { reasons } = pick(facts({}, { facts: landed }));

  it("tells the coordinator once, the key outliving the tick's other tells", () => {
    const { state, told, tick } = setup();
    for (const min of [0, 29, 30, 31, 90]) tick(reasons, min);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/a's lane is dead/);
    expect(told[0]).toMatch(/^Left in it: /m);
    const kept = coordinatorTells(readState(state).coordinatorTold, facts({}, { facts: landed }));
    expect(Object.keys(kept.told)).toEqual(["dead:a"]);
  });

  it("tells again only after the lane was freed in between", () => {
    const { state, told, tick } = setup();
    for (const min of [0, 30]) tick(reasons, min);
    tick([], 31);
    expect(readState(state).deadLanes).toBeUndefined();
    for (const min of [40, 69]) tick(reasons, min);
    expect(told).toHaveLength(1);
    tick(reasons, 70);
    expect(told).toHaveLength(2);
  });

  it("writes and tells nothing on a dry run", () => {
    const { state, told, tick } = setup();
    tick(reasons, 0, true);
    tick(reasons, 60, true);
    expect(told).toEqual([]);
    expect(readState(state).deadLanes).toBeUndefined();
  });
});
