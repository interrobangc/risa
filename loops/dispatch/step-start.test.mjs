// A start's act (step-start.ts) and the other acts on the pick (step-act.ts) on a fake door: no worktree, no
// session. A whole tick of each is dispatch.test.mjs's.
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { actOnAsk, actOnReopen } from "./step-act.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnStart, goSpent, orderFailed } from "./step-start.ts";
import { jobOf, startDoor } from "./start-door.ts";
import { pathsOf } from "./state.ts";
import { lineWith } from "../test-support/line-with.ts";

const NOW = Date.parse("2027-01-15T08:00:00Z");
const row = (/** @type {string} */ topic, more = {}) => ({ topic, state: "planned", flags: [], ...more });
const GO = { by: "coordinator", why: "ebb first", at: "2027-01-15T07:00:00Z" };
const said = (/** @type {boolean} */ ok, words = "ok") => ({ ok, said: words });

/** Starts CHOICE's topic, the door answering HOW. @param {any} how */
function start({ kind = "prd", topic = "ebb", state = {}, read = {}, picked, ...how } = {}) {
  const fake = fakeDoor({ midCall: how.midCall }, state);
  /** @type {string[]} */ const did = [];
  /** @type {string[]} */ const lines = [];
  const noted = (/** @type {string} */ what, /** @type {unknown} */ result) => (did.push(what), result);
  const door = /** @type {any} */ ({
    ...fake.door,
    folder: () => how.folder ?? { state: "none" },
    refusedBefore: (/** @type {string} */ dir) => (fake.state.strayFolders ?? []).includes(dir),
    make: () => noted("make", how.made ?? said(true, "made")),
    hasTree: () => how.half === true,
    undo: (/** @type {any} */ _job, /** @type {boolean} */ force) =>
      noted(`undo${force ? " forced" : ""}`, "ebb removed"),
    unplace: () => noted("unplace", "; its claim dropped"),
    spendGo: () => noted("spend", true),
    keepGo: () => noted("keep go", undefined),
    launch: () =>
      noted("launch", { why: "no such model", cli: "claude", ...(how.launched ?? said(true, "up")) }),
    adopt: () => noted("adopt", how.left ?? "none"),
  });
  const facts = { now: NOW, rows: [row(topic)], reopens: {}, ...read };
  const account = {
    of: () => noted("account", picked ?? null),
    picked: () => picked,
    planMoves: () => how.moves === true,
    nameOf: () => how.claimed ?? null,
  };
  const job = jobOf(/** @type {any} */ (kind), topic, "/loops");
  const from = /** @type {any} */ ({ read: facts, account });
  actOnStart(job, from, door, (l) => lines.push(l));
  return { did, lines, state: fake.state, calls: fake.calls };
}

describe("a start", () => {
  it("makes the worktree, picks the account, writes the record and launches", () => {
    const picked = { account: { name: "spare" }, why: "most room" };
    const { did, lines, calls } = start({ picked });
    expect(did).toEqual(["account", "make", "launch"]);
    expect(lines).toEqual([
      lineWith("new.sh prd ebb", "made"),
      lineWith("prd-ebb", "spare", "most room"),
      lineWith("prd-ebb", "headless", "up"),
    ]);
    const record = {
      kind: "prd",
      topic: "ebb",
      managed: true,
      account: "spare",
      accountAt: "2027-01-15T08:00:00.000Z",
    };
    expect(calls).toEqual([
      ["supersede", "prd-ebb"],
      ["writeRecord", "prd-ebb", expect.objectContaining(record)],
    ]);
  });

  it("holds a wave with no account that has room: no worktree, no record, no launch (RISA-1782)", () => {
    const held = start({ picked: { none: "work at its budget's 3 lanes" } });
    expect(held.did).toEqual(["account"]);
    expect(held.calls).toEqual([]);
    expect(held.lines).toEqual([lineWith("prd-ebb", "work at its budget's 3 lanes")]);
    // A planner's start asks for none, unless it leaves its usual account; it is held as a wave is then.
    const plan = start({ kind: "plan", picked: { none: "work logged out" } });
    expect(plan.did).toEqual(["make", "launch"]);
    const out = start({ kind: "plan", picked: { none: "work logged out" }, moves: true });
    expect([out.did, out.calls]).toEqual([["account"], []]);
  });

  it("takes a worktree that is there, clears a stray one, and refuses any other once", () => {
    expect(start({ folder: { state: "worktree" } }).did).toEqual(["account", "launch"]);
    const stray = start({ folder: { state: "stray", clear: () => "cleared" } });
    expect([stray.lines[0], stray.did]).toEqual(["  prd-ebb: cleared", ["account", "make", "launch"]]);
    const folder = { state: "refused", line: "it holds notes.md" };
    const first = start({ folder });
    expect([first.lines, first.did, first.state.strayFolders]).toEqual([
      ["  prd-ebb: it holds notes.md"],
      [],
      ["/loops/ebb"],
    ]);
    expect(start({ folder, state: { strayFolders: ["/loops/ebb"] } }).lines).toEqual([]);
  });

  it("waits a tick while the session it supersedes is mid-call", () => {
    expect(start({ midCall: true })).toMatchObject({ did: ["account"], lines: [] });
  });

  it("undoes a half-made worktree, counts it, gives the claim back and tells who ordered it", () => {
    const read = { waveGo: { ebb: GO } };
    const { did, lines, state, calls } = start({
      made: said(false, "failed (exit 3): disk"),
      half: true,
      read,
    });
    expect(did).toEqual(["account", "make", "undo forced", "unplace"]);
    expect(lines).toEqual([lineWith("new.sh prd ebb", "failed (exit 3): disk", "1 of 2")]);
    expect(state).toMatchObject({
      reopens: { "prd-ebb": 1 },
      codexFailed: { "prd-ebb": lineWith("new.sh prd ebb", "failed (exit 3): disk") },
    });
    expect(calls.find(([name]) => name === "tellOnce")?.slice(1)).toEqual([
      "start:ebb",
      lineWith("ebb", "new.sh prd ebb"),
    ]);
  });

  it("undoes a start whose launch failed: counted, its go kept and no parking on it", () => {
    const read = {
      waveGo: { ebb: GO },
      rows: [row("ebb", { flags: ["standing"], waitingIds: ["TIDE-1"], waiting: 1 })],
    };
    const { did, lines, state } = start({ launched: said(false, "failed (exit 1): no such model"), read });
    expect(did).toEqual(["account", "make", "spend", "launch", "adopt", "undo", "unplace", "keep go"]);
    expect(lines.at(-1)).toEqual(lineWith("prd-ebb", "failed (exit 1): no such model", "1 of 2"));
    expect(state.standing).toEqual({});
  });

  it("leaves the worktree of a failed launch whose session came up, or may have", () => {
    const launched = said(false, "failed (exit timeout)");
    const failed = { "prd-ebb": "an earlier one" };
    const state = { codexFailed: { ...failed }, reopens: { "prd-ebb": 1 } };
    const live = start({ launched, left: "live", state, read: { codexFailed: failed } });
    expect(live.did).toEqual(["account", "make", "launch", "adopt"]);
    expect(live.state).toMatchObject({ codexFailed: {}, reopens: {} });
    const unknown = start({ launched, left: "unknown" });
    expect(unknown.did).not.toContain("undo");
    expect(unknown.state.reopens).toEqual({ "prd-ebb": 1 });
  });

  it("counts a draft's plan as its planner's restart, and picks an account for one only when it moves", () => {
    const read = { rows: [row("ebb", { state: "draft" })] };
    const plan = start({ kind: "plan", read });
    expect([plan.did, plan.state.planRestarts]).toEqual([["make", "launch"], { ebb: 1 }]);
    expect(start({ kind: "plan", read, moves: true }).did).toContain("account");
  });

  it("launches a planner on the account its claim names, and records none after (RISA-5612)", () => {
    const accounts = (/** @type {any} */ how) => {
      const { calls } = start({ kind: "plan", claimed: "spare", ...how });
      const written = calls.filter(([what]) => what === "writeRecord").map(([, , fields]) => fields);
      return written.filter((fields) => "account" in fields).map((fields) => fields.account);
    };
    expect(accounts({})).toEqual([undefined, "spare", undefined]);
    expect(accounts({ launched: said(false, "no") })).toEqual([undefined, "spare", undefined]);
    // One that moved keeps the picked account, as a wave does.
    const picked = { account: { name: "other" }, why: "most room" };
    expect(accounts({ moves: true, picked })).toEqual(["other"]);
  });

  it("drops its own claim alone, never one another machine took since", () => {
    const main = testTempDir("start-door-");
    const dropped = (/** @type {string} */ holder) => {
      /** @type {any[]} */
      const asked = [];
      const dropIn = (/** @type {any} */ _store, /** @type {any} */ args) => (
        asked.push(args),
        { holder: { machine: holder } }
      );
      const facts = { p: pathsOf(main, {}), g: { facts: { now: NOW } }, env: { RISA_MACHINE_CONFIG: "" } };
      const placed = { fleet: { dropIn }, target: { project: "bakery", store: {} }, machine: "galley" };
      const text = startDoor(/** @type {any} */ (facts), /** @type {any} */ (placed)).unplace("ebb");
      expect(asked).toMatchObject([{ project: "bakery", topic: "ebb", machine: "galley" }]);
      return text;
    };
    expect(dropped("galley")).toContain("dropped");
    expect(dropped("pantry")).toContain("pantry's now");
  });

  it("opens a plan that leaves its usual account on the picked one (RISA-5612)", () => {
    const picked = { account: { name: "spare" }, why: "most room" };
    const moved = start({ kind: "plan", picked, moves: true });
    expect(moved.did).toEqual(["account", "make", "launch"]);
    expect(moved.calls).toContainEqual([
      "writeRecord",
      "plan-ebb",
      expect.objectContaining({ account: "spare" }),
    ]);
  });
});

it("spends a go on a start below the wave minimum, naming who gave it", () => {
  const facts = /** @type {any} */ ({
    rows: [row("fixes-tide", { waiting: 1 })],
    waveGo: { "fixes-tide": GO },
  });
  expect(goSpent(facts, "fixes-tide")?.line).toEqual(lineWith("fixes-tide", "coordinator", "ebb first"));
  expect(goSpent({ ...facts, waveGo: {} }, "fixes-tide")).toBeNull();
  expect(orderFailed("ebb", "no disk", "fix it")).toMatch(/\bebb\b.*no disk\.\n.*fix it/);
});

describe("a reopen", () => {
  /** @param {any} choice @param {any} [answers] @param {any} [state] */
  const reopen = (choice, answers = {}, state = {}) => {
    const fake = fakeDoor(answers, state);
    /** @type {string[]} */ const lines = [];
    const picked = {
      action: "reopen",
      topic: "ebb",
      session: "prd-ebb",
      worktree: "/loops/ebb",
      reasons: [],
      ...choice,
    };
    actOnReopen(picked, { ...state.codexFailed }, fake.door, (l) => lines.push(l));
    return { lines, state: fake.state, calls: fake.calls.map(([name]) => name) };
  };

  it("counts one that came up afresh, and one that didn't toward the ask", () => {
    const up = reopen({}, {}, { codexFailed: { "prd-ebb": "x" }, reopens: { "prd-ebb": 1 } });
    expect([up.lines, up.state]).toEqual([["  prd-ebb: ok"], { codexFailed: {}, reopens: { "prd-ebb": 1 } }]);
    const down = reopen(
      {},
      { outcome: said(false, "failed (exit 1): untrusted") },
      { reopens: { "prd-ebb": 1 } },
    );
    expect(down.lines).toEqual([lineWith("prd-ebb", "failed (exit 1): untrusted", "2 of 2")]);
    expect(down.state.reopens).toEqual({ "prd-ebb": 2 });
  });

  it("counts a planner's against its topic, and a lander topic's closer not at all", () => {
    expect(reopen({ session: "plan-ebb" }).state).toEqual({ planRestarts: { ebb: 1 } });
    const closer = reopen({ counted: false });
    expect([closer.state, closer.calls]).toEqual([{}, ["supersede", "writeRecord", "reopen"]]);
  });

  it("of a parked topic takes its lane back before the launch, which it keeps though that fails (RISA-6014)", () => {
    const was = () => ({ parkedLanes: ["ebb", "flow"] });
    const down = reopen({ returns: true }, { outcome: said(false, "no") }, was());
    expect(down.state).toMatchObject({
      parkedLanes: ["flow"],
      codexFailed: { "prd-ebb": expect.any(String) },
    });
    // The machine's slot stays marked for the retry.
    expect(down.calls).toEqual(["supersede", "reopen"]);
    // Not launched at all: still parked, and the machine's slot is given back.
    const not = reopen({ returns: true }, { midCall: true }, was());
    expect([not.state, not.calls]).toEqual([was(), ["supersede", "writeRecord"]]);
  });

  it("waits while the session it supersedes is mid-call", () => {
    expect(reopen({}, { midCall: true }).calls).toEqual(["supersede"]);
  });
});

it("files the question about a session, keeps its id and starts its push, saying how each went", () => {
  const choice = /** @type {any} */ ({
    action: "ask",
    topic: "ebb",
    session: "prd-ebb",
    text: "again?",
    options: ["yes"],
    reasons: [],
  });
  const ask = (/** @type {any} */ answers) => {
    const fake = fakeDoor(answers);
    /** @type {string[]} */ const lines = [];
    actOnAsk(choice, fake.door, (l) => lines.push(l));
    return [lines, fake.state.asked];
  };
  const asked = { "prd-ebb": { id: "a7", topic: "ebb" } };
  expect(ask({})).toEqual([["  filed ask a7", "  dispatch-push: ok"], asked]);
  expect(ask({ outcome: said(false, "failed (exit 1)") })[0]).toEqual(
    lineWith("dispatch-push", "failed (exit 1)"),
  );
  expect(ask({ asked: { id: "a7", push: null, noPush: "nobody to push to" } })[0]).toEqual(
    lineWith("dispatch-push", "nobody to push to"),
  );
  expect(ask({ asked: { failed: "x", exit: 1, said: "failed (exit 1): x" } })).toEqual([
    [lineWith("failed (exit 1): x")],
    undefined,
  ]);
});
