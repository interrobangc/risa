// The pick's words and what a claim, a hold or an outage makes of the choice (step-pick.ts, step-place.ts), and
// what a tick forgets of its counts and answers (step-memory.ts, step-asks.ts): the pure parts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { forgetAsked, holdTopic, settledWords } from "./step-asks.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { run, setOnRun } from "./run.ts";
import { pauseRuns, reopensOver, restartsOver } from "./step-memory.ts";
import { outagePick, pickWordsStep, withHolds } from "./step-pick.ts";
import { candidateOf, notStarted } from "./step-place.ts";
import { takeStep } from "./step.ts";

const open = /** @type {any} */ ({ type: "open", session: "prd-ebb", worktree: "/loops/ebb", why: "reset" });
const choice = (/** @type {any} */ more) => ({ action: "none", reasons: [], ...more });

it("with the hub down picks the resume alone, and with work off only a claimed lane's", () => {
  expect(outagePick(null, [], null)).toMatchObject({
    choice: { action: "none", why: "the hub is out" },
    laneCare: false,
  });
  expect(outagePick(open, [], null)).toMatchObject({
    choice: { action: "resume", session: "prd-ebb" },
    laneCare: false,
  });
  expect(outagePick(open, ["ebb"], "work is off here")).toMatchObject({
    choice: { action: "resume" },
    laneCare: true,
  });
  expect(outagePick(open, ["flow"], "work is off here").choice.action).toBe("none");
  // A planner's session is its topic's lane too.
  const plan = { ...open, session: "plan-flow" };
  expect(outagePick(plan, ["flow"], "work is off here")).toMatchObject({
    choice: { action: "resume", session: "plan-flow" },
    laneCare: true,
  });
});

it("names a hold's date beside it, and leaves a bare hold as it was", () => {
  const reasons = ["ebb", "flow"].map((topic) => ({ topic, why: "on hold" }));
  const rows = [{ topic: "ebb", held: { date: "2027-01-10", why: "the user" } }, { topic: "flow" }];
  const said = withHolds(choice({ reasons }), rows).reasons;
  expect(said[0]).toMatchObject({
    why: expect.stringMatching(/^on hold since .*2027-01-10/),
    held: rows[0].held,
  });
  expect(said[1]).toEqual(reasons[1]);
});

describe("the pick's words", () => {
  const words = (
    /** @type {any} */ {
      hubDown = false,
      dryRun = false,
      picked,
      gate = { busy: false },
      brake = { held: false, words: null },
    },
  ) => {
    const rows = [{ topic: "ebb" }];
    const items = [{ id: "TIDE-9", status: "triaged", prd: "gone" }];
    const g = { gate, brake, items, facts: { rows, drain: { state: "normal" } } };
    const mode = { dryRun, hubDown, paused: false, limited: false, notLead: null, workOff: null };
    const read = { caps: { prds: 4 } };
    return takeStep(
      pickWordsStep,
      /** @type {any} */ ({ g, mode }),
      /** @type {any} */ ({ choice: picked, read, auto: null }),
    );
  };
  const picked = choice({ why: "the lanes are full", reasons: [{ topic: "ebb", why: "waits" }] });

  it("say the load after the head, the reasons, and in a dry run the items with no row", () => {
    const gate = { busy: true, load: 9.04, threshold: 8 };
    const brake = { held: true, words: "the 5-minute load 9 is over 8; the CPU was 3% idle" };
    const { lines, result } = words({ picked, dryRun: true, gate, brake });
    expect(lines).toEqual([
      "nothing: the lanes are full",
      "  (the 5-minute load 9 is over 8; the CPU was 3% idle)",
      "  ebb: waits",
      "no row: TIDE-9 waits on gone",
    ]);
    expect(result).toMatchObject({
      pick: { action: "none" },
      caps: { prds: 4 },
      busy: { load: 9.04, threshold: 8 },
    });
    expect(words({ picked }).lines).toHaveLength(2);
    // Over the load, and a start may go all the same (RISA-6015).
    const open = words({ picked, gate, brake: { held: false, words: "a start may go" } });
    expect(open.lines[1]).toBe("  (a start may go)");
    expect(open.result).toMatchObject({ busy: null });
  });

  it("say a resume alone with the hub down, and give no summary", () => {
    expect(words({ picked, hubDown: true })).toEqual({ lines: [], result: null });
    const resume = choice({ action: "resume", session: "prd-ebb", why: "reset" });
    expect(words({ picked: resume, hubDown: true }).lines).toEqual(["resume prd-ebb: reset"]);
  });
});

it("claims for a start or a plan with a topic alone, and says why a start a claim refused waits", () => {
  const start = choice({ action: "start", topic: "ebb" });
  for (const action of ["start", "plan"]) {
    const c = choice({ action, topic: "ebb" });
    expect(candidateOf({ choice: c })).toBe(c);
  }
  expect(candidateOf({ choice: choice({}) })).toBeNull();
  expect(candidateOf({ choice: choice({ action: "resume", topic: "ebb" }) })).toBeNull();
  expect(candidateOf({ choice: choice({ action: "start" }) })).toBeNull();
  const reasons = [
    { topic: "ebb", why: "old" },
    { topic: "flow", why: "waits" },
  ];
  expect(notStarted({ ...start, reasons }, "ebb", "claimed elsewhere")).toEqual({
    action: "none",
    why: "ebb: claimed elsewhere",
    reasons: [{ topic: "ebb", why: "claimed elsewhere" }, reasons[1]],
  });
  expect(notStarted(choice({ why: "the lanes are full" }), "ebb", "the machine is busy").why).toBe(
    "ebb: the machine is busy",
  );
});

describe("what a tick forgets", () => {
  it("is a reopen count whose session recovered or has no worktree, never a failed start's", () => {
    const now = Date.parse("2027-01-15T08:00:00Z");
    const live = (/** @type {string} */ name, /** @type {string} */ started) => ({
      name,
      live: true,
      record: { started },
    });
    const facts = {
      now,
      reopens: { "prd-old": 1, "prd-new": 1, "prd-gone": 1, "prd-failed": 1, "plan-det": 1 },
      codexFailed: { "prd-failed": "no such model" },
      worktrees: [
        { name: "old", branch: "prd/old" },
        { name: "new", branch: "prd/new" },
        { name: "plan-det", branch: "", detached: true },
      ],
    };
    const records = [live("prd-old", "2027-01-14T08:00:00Z"), live("prd-new", "2027-01-15T07:59:00Z")];
    expect(reopensOver(/** @type {any} */ ({ facts, records }))).toEqual(["prd-old", "prd-gone"]);
  });

  it("is a planner's restarts once its row's draft cleared", () => {
    const rows = /** @type {any} */ ([
      { topic: "ebb", state: "planned" },
      { topic: "flow", state: "draft" },
    ]);
    expect(restartsOver({ ebb: 1, flow: 1, gone: 1 }, rows)).toEqual(["ebb", "gone"]);
  });

  it("is what was counted against a session whose question got a clear answer, a planner's topic's too", () => {
    const state = {
      asked: { "plan-ebb": { id: "a1", topic: "ebb" } },
      planRestarts: { ebb: 2 },
      codexFailed: { "plan-ebb": "x" },
    };
    const read = /** @type {any} */ ({
      reopens: {},
      planRestarts: { ebb: 2 },
      codexFailed: { "plan-ebb": "x" },
    });
    const fake = fakeDoor({}, structuredClone(state));
    forgetAsked("plan-ebb", true, read, fake.door);
    expect([fake.state, read]).toEqual([
      { asked: {}, planRestarts: {}, codexFailed: {} },
      { reopens: {}, planRestarts: {}, codexFailed: {} },
    ]);
    const unclear = fakeDoor({}, structuredClone(state));
    forgetAsked("plan-ebb", false, read, unclear.door);
    expect(unclear.state).toEqual({ ...state, asked: {} });
  });
});

describe("an answer to the dispatcher's question", () => {
  const about = (/** @type {any} */ ask) => ({ session: "prd-ebb", id: "a1", topic: "ebb", ask });

  it("asks again when it is unclear, dismissed or gone", () => {
    const answered = about({ answeredAt: "x", answer: "perhaps" });
    expect(settledWords(answered)).toEqual({
      reset: false,
      line: 'ask a1 answered "perhaps" (unclear): asking again',
    });
    expect(settledWords(about({ doneAt: "x" })).line).toBe("ask a1 dismissed: asking again");
    expect(settledWords(about(null)).line).toBe("ask a1 is gone: asking again");
  });

  it("holds the topic; one that couldn't be flagged leaves the question open for the next tick", () => {
    const ask = { id: "a1", answeredAt: "x", answer: "hold ebb" };
    const read = () => /** @type {any} */ ({ rows: [{ topic: "ebb", flags: ["lander"] }], asks: [ask] });
    /** @type {string[]} */ const lines = [];
    const [held, failed] = [read(), read()];
    expect(
      holdTopic(
        about(ask),
        held,
        () => ({ lines: ["B-2 waits there"] }),
        (l) => lines.push(l),
      ),
    ).toBe(true);
    expect(lines[1]).toBe("B-2 waits there");
    expect(held.rows[0].flags).toEqual(["lander", "hold"]);
    expect(
      holdTopic(
        about(ask),
        failed,
        () => ({ failed: "no hub" }),
        (l) => lines.push(l),
      ),
    ).toBe(false);
    expect(failed.asks).toEqual([{ ...ask, answeredAt: null, doneAt: null, defaulted: false }]);
    expect(lines[2]).toContain("flagging ebb hold failed (retried next tick): no hub");
  });
});

describe("a command waited on before the facts are gathered (RISA-4750)", () => {
  afterEach(() => setOnRun(null));

  it("moves the last tick on by its own time only, so failing gathers still add up to stuck", () => {
    const dir = testTempDir("pause-runs-");
    const [state, clock] = [join(dir, "state.json"), join(dir, "clock")];
    writeFileSync(state, JSON.stringify({ lastTickAt: 1_000_000 }));
    writeFileSync(clock, "2000");
    pauseRuns(/** @type {any} */ ({ p: { state }, env: { RISA_CLOCK_FILE: clock } }));
    // Ten minutes go by while the first runs, none while the second does, and some between them.
    run("sh", ["-c", `echo 2600 > "${clock}"`]);
    writeFileSync(clock, "3000");
    run("true", []);
    const after = JSON.parse(readFileSync(state, "utf8"));
    expect(after).toEqual({ lastTickAt: 1_000_000 + 600_000 });
  });
});
