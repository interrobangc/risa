// How an ask reaches the user (reach.ts, reach-marks.ts, reach-text.ts), on values alone: a row of the
// old-against-new table of RISA-4986's Part 3 a test or more, each with the outcome the code before it gave.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toolCmd } from "../config/config.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  AskError,
  COORDINATOR_MIN,
  RELAY_MIN,
  TENDER_ASKER,
  TENDER_MIN,
  answerAsk,
  createAsk,
  fallbackPushes,
  filedReach,
  formatRelay,
  getAsk,
  handToCoordinator,
  handToDispatcher,
  handToUser,
  heldFor,
  markAskerPush,
  markPushed,
  markRelayed,
  pushText,
  rankAsks,
  rankedQuestions,
  queuePush,
  relayFrom,
  relayOverdue,
  relayPlan,
  toPush,
} from "./door.ts";

const MIN = 60_000;
const DAY = 86_400_000;
const T = Date.parse("2026-12-20T09:00:00.000Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/** An ask as stored, filed at T for the go-between by a tab session. @returns {any} */
const ask = (/** @type {any} */ fields = {}) => ({
  id: "a1",
  kind: "question",
  session: "prd-oven",
  topic: "oven",
  text: "Rye or spelt?",
  options: ["rye", "spelt"],
  recommended: null,
  defaults: false,
  defaultAt: null,
  askedAt: iso(T),
  blocks: "now",
  push: "go-between",
  relayedAt: null,
  answer: null,
  answeredAt: null,
  doneAt: null,
  ...fields,
});
const NOBODY = { goBetween: false, tender: false, coordinator: false };
/** What is handed in: who is live, and the rest. @returns {any} */
const facts = (/** @type {any} */ live = {}, rest = {}) => ({ live: { ...NOBODY, ...live }, ...rest });
const ids = (/** @type {any[]} */ asks) => asks.map((a) => a.id);
const relayed = (/** @type {any[]} */ asks, /** @type {any} */ f, /** @type {number} */ now, opts = {}) =>
  ids(relayPlan(asks, f, now, { machine: "galley", ...opts }).questions);
const handedBack = (/** @type {any[]} */ asks, /** @type {any} */ f, /** @type {number} */ now, opts = {}) =>
  ids(fallbackPushes(asks, f, now, { machine: "galley", ...opts }));

/** Each way an ask is no longer the user's to be told of. */
const SETTLED = [{ answeredAt: iso(T), answer: "rye" }, { doneAt: iso(T) }];

describe("as it is filed", () => {
  const there = ({ headless = false, coordinator = false, tender = false, attending = false } = {}) => ({
    coordinator: vi.fn(() => coordinator),
    headless: vi.fn(() => headless),
    tender: vi.fn(() => tender),
    attending: vi.fn(() => attending),
  });
  const question = { open: true, session: "prd-oven", topic: "oven" };

  it("goes to a go-between that attends, a headless asker's too; else a headless asker's to the dispatcher", () => {
    expect(filedReach(question, there({ attending: true }))).toEqual({ push: "go-between" });
    expect(filedReach(question, there({ attending: true, headless: true }))).toEqual({ push: "go-between" });
    expect(filedReach(question, there({ headless: true }))).toEqual({ push: "dispatcher" });
    expect(filedReach(question, there())).toEqual({ push: null });
  });

  it("a stall question is held for a live tender, a go-between there or not; no other asker's is", () => {
    const stall = { open: true, session: TENDER_ASKER, topic: "oven" };
    expect(filedReach(stall, there({ tender: true }))).toEqual({ push: "go-between", for: "tender" });
    expect(filedReach(stall, there())).toEqual({ push: null });
    const facts = there({ tender: true });
    expect(filedReach(question, facts)).toEqual({ push: null });
    expect(facts.tender).not.toHaveBeenCalled();
  });

  it("a stuck or context question is a live coordinator's, before a tender's or a go-between's (RISA-5231)", () => {
    const all = { coordinator: true, tender: true, attending: true };
    for (const session of ["dispatch-stuck", "dispatch-context"])
      expect(filedReach({ open: true, session, topic: "oven" }, there(all))).toEqual({
        push: "go-between",
        for: "coordinator",
      });
    // No other asker's, the dispatcher's other sessions among them, and none about the coordinator itself.
    for (const session of ["prd-oven", "dispatch", "dispatch-login", null])
      expect(filedReach({ open: true, session, topic: "oven" }, there(all))).toEqual({ push: "go-between" });
    expect(filedReach({ open: true, session: "dispatch-context", topic: "coordinator" }, there(all))).toEqual(
      { push: "go-between" },
    );
  });

  it("with no live coordinator a context question goes the way of any other", () => {
    const context = { open: true, session: "dispatch-context", topic: "oven" };
    expect(filedReach(context, there({ tender: true, attending: true }))).toEqual({ push: "go-between" });
    expect(filedReach(context, there({ tender: true }))).toEqual({ push: null });
  });

  it("one filed for the coordinator reaches the user once it dies, or its window ends", () => {
    const held = ask({ session: "dispatch-context", for: "coordinator" });
    const up = facts({ coordinator: true, goBetween: true });
    const end = T + COORDINATOR_MIN * MIN;
    expect(relayed([held], up, end - 1)).toEqual([]);
    expect(handedBack([held], facts({ coordinator: true }), end - 1)).toEqual([]);
    expect(relayOverdue(held, end - 1)).toBe(false);
    expect(relayed([held], up, end)).toEqual(["a1"]);
    expect(handedBack([held], facts({ coordinator: true }), end)).toEqual(["a1"]);
    // Dead inside its window: at once.
    expect(relayed([held], facts({ goBetween: true }), T)).toEqual(["a1"]);
    expect(handedBack([held], facts(), T)).toEqual(["a1"]);
  });

  it("a report, and one the skeptic decided, reads nobody and is nobody's to push", () => {
    const facts = there({ headless: true, coordinator: true, tender: true, attending: true });
    expect(filedReach({ open: false, session: TENDER_ASKER, topic: "oven" }, facts)).toEqual({ push: null });
    for (const read of Object.values(facts)) expect(read).not.toHaveBeenCalled();
  });
});

describe("pushed by the dispatcher", () => {
  it("lists the open unpushed ones marked for it, oldest first, by id at one time", () => {
    const mine = (/** @type {string} */ id, /** @type {number} */ min, extra = {}) =>
      ask({ id, push: "dispatcher", askedAt: iso(T + min * MIN), ...extra });
    const list = [
      mine("a10", 5),
      mine("a9", 5),
      mine("a2", 1),
      ...SETTLED.map((s, i) => mine(`a${i + 3}`, 0, s)),
      mine("a5", 0, { pushedAt: iso(T) }),
      mine("a6", 0, { push: null }),
      mine("a7", 0, { push: "go-between" }),
      mine("a8", 0, { kind: "report" }),
    ];
    expect(ids(toPush(list, { machine: "galley" }))).toEqual(["a2", "a9", "a10"]);
  });

  it("another machine's question is left to that machine, one with no machine is ours", () => {
    const list = [ask({ push: "dispatcher", machine: "pantry" }), ask({ id: "a2", push: "dispatcher" })];
    expect(ids(toPush(list, { machine: "galley" }))).toEqual(["a2"]);
    expect(ids(toPush(list, { machine: "pantry" }))).toEqual(["a1", "a2"]);
  });

  it("an open notice is pushed like a question", () => {
    const notice = ask({ kind: "report", notice: true, push: "dispatcher" });
    expect(ids(toPush([notice, { ...notice, id: "a2", doneAt: iso(T) }], { machine: "galley" }))).toEqual([
      "a1",
    ]);
  });
});

describe("relayed by the go-between", () => {
  it("lists the awaiting questions nobody relayed, by urgency", () => {
    const list = [
      ask({ blocks: "soon" }),
      ask({ id: "a2" }),
      ask({ id: "a3", relayedAt: iso(T) }),
      ...SETTLED.map((s, i) => ask({ id: `a${i + 4}`, ...s })),
      ask({ id: "a6", push: null }),
    ];
    expect(relayed(list, facts({ goBetween: true }), T)).toEqual(["a2", "a6", "a1"]);
  });

  it("another machine's asker is ranked as live, never as ended", () => {
    const gone = facts({}, { sessions: [{ name: "prd-oven", kind: "prd", live: false }] });
    const reasons = (/** @type {any} */ a) =>
      relayPlan([a], gone, T, { machine: "galley" }).questions[0].reasons;
    expect(reasons(ask({ machine: "galley" }))).toEqual(["its session has ended"]);
    expect(reasons(ask({ machine: "pantry" }))).toEqual([]);
  });

  it("asks for a push of a question blocking now that nobody pushed, with its asker's label", () => {
    const plan = (/** @type {any} */ fields) =>
      relayPlan([ask(fields)], facts({ goBetween: true }), T, { label: () => "Captain Sisko · " })
        .questions[0];
    expect(plan({})).toMatchObject({
      push: true,
      pushLine: "Now send a PushNotification: Captain Sisko · oven: Rye or spelt?",
      needsUser: false,
    });
    for (const no of [
      { blocks: "soon" },
      { blocks: "no" },
      { pushedAt: iso(T) },
      { push: null },
      { push: "dispatcher" },
    ])
      expect(plan(no), JSON.stringify(no)).toMatchObject({ push: false, pushLine: null });
    expect(plan({ kind: "report", notice: true, blocks: undefined })).toMatchObject({
      push: true,
      urgency: null,
    });
    expect(plan({ needsUser: true })).toMatchObject({ needsUser: true });
  });

  it("asks for none while the user is typing to the go-between: within the idle minutes of the last prompt", () => {
    const push = (/** @type {any} */ promptAt, /** @type {number} */ now, opts = {}) =>
      relayPlan([ask()], facts({ goBetween: true }, { promptAt }), now, opts).questions[0].push;
    expect(push(iso(T), T + 9 * MIN)).toBe(false);
    expect(push(iso(T), T + 10 * MIN)).toBe(true);
    expect(push(iso(T), T + 3 * MIN, { idleMin: 2 })).toBe(true);
    expect(push(null, T)).toBe(true);
    expect(push("no time", T)).toBe(true);
  });

  it("gives a default's time as if told now, once: not again for one already told", () => {
    const due = (/** @type {any} */ fields) =>
      relayPlan(
        [ask({ recommended: "rye", defaults: true, defaultAt: iso(T + 30 * MIN), ...fields })],
        facts({ goBetween: true }),
        T + 7 * MIN,
      ).questions[0].defaultAt;
    expect(due({})).toBe(iso(T + 37 * MIN));
    expect(due({ pushedAt: iso(T + MIN) })).toBe(iso(T + 30 * MIN));
    expect(due({ push: null })).toBe(iso(T + 30 * MIN));
  });

  it("lists the standing reports, oldest first, stale past a day, and never pushes one", () => {
    const report = (/** @type {string} */ id, /** @type {number} */ at, extra = {}) =>
      ask({ id, kind: "report", blocks: undefined, askedAt: iso(at), ...extra });
    const plan = relayPlan(
      [
        report("a1", T),
        report("a2", T - 2 * DAY),
        report("a3", T, { doneAt: iso(T) }),
        report("a4", T - DAY),
      ],
      facts({ goBetween: true }),
      T,
    );
    expect(plan.questions).toEqual([]);
    expect(plan.reports.map((r) => [r.id, r.stale === true])).toEqual([
      ["a2", true],
      ["a4", false],
      ["a1", false],
    ]);
  });
});

describe("ranked for a reader elsewhere", () => {
  const here = { machine: "galley" };
  const stall = ask({ id: "a7", session: TENDER_ASKER, for: "tender" });
  const list = [
    ask({ blocks: "no" }),
    ask({ id: "a2", blocks: "soon", topic: "flour" }),
    ask({ id: "a3" }),
    ask({ id: "a4", session: "plan-gone", askedAt: iso(T - MIN) }),
    ask({ id: "a5", relayedAt: iso(T) }),
    ask({ id: "a6", pushedAt: iso(T) }),
    stall,
    ask({ id: "a8", push: null }),
    ask({ id: "a9", push: "dispatcher" }),
    ask({ id: "a10", machine: "pantry" }),
    ...SETTLED.map((s, i) => ask({ id: `a${i + 11}`, ...s })),
    ask({ id: "a13", kind: "report", blocks: undefined }),
    ask({ id: "a14", kind: "report", notice: true, blocks: undefined }),
  ];
  const there = facts(
    { goBetween: true, tender: true },
    {
      sessions: [
        { name: "prd-oven", kind: "prd", live: true },
        { name: "plan-gone", kind: "plan", live: false },
      ],
      rows: [{ topic: "bread", after: ["flour"] }],
    },
  );

  it("keeps rankAsks' order, urgency and reasons, with no report, notice or settled question", () => {
    const ranked = rankedQuestions(list, there, T, here);
    const want = rankAsks(list, there, here).filter((a) => a.urgency !== null);
    expect(ranked.map(({ push: _push, ...q }) => q)).toEqual(
      want.map(({ id, urgency, reasons }) => ({ id, urgency, reasons })),
    );
    expect(ids(ranked).toSorted()).toEqual(
      ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10"].toSorted(),
    );
    expect(ranked.find((q) => q.id === "a2")).toEqual({
      id: "a2",
      urgency: "now",
      reasons: ["holds a slot", "bread waits on it"],
      push: true,
    });
  });

  it("marks a push exactly where the relay does: not one relayed, held, pushed or another's to push", () => {
    const pushes = (/** @type {any} */ f, opts = {}) =>
      ids(rankedQuestions(list, f, T, { ...here, ...opts }).filter((q) => q.push)).toSorted();
    const byRelay = (/** @type {any} */ f, opts = {}) =>
      ids(
        relayPlan(list, f, T, { ...here, ...opts }).questions.filter((a) => a.push && a.kind === "question"),
      ).toSorted();
    expect(pushes(there)).toEqual(["a10", "a2", "a3", "a4"]);
    for (const [f, opts] of [
      [there, {}],
      [there, { tenderMin: 0 }],
      [facts({}), {}],
      [{ ...there, promptAt: iso(T) }, {}],
      [{ ...there, promptAt: iso(T) }, { idleMin: 0 }],
    ])
      expect(pushes(f, opts)).toEqual(byRelay(f, opts));
    expect(pushes({ ...there, promptAt: iso(T) })).toEqual([]);
    expect(pushes(there, { tenderMin: 0 })).toContain("a7");
  });
});

describe("held for the tender or the coordinator first", () => {
  const stall = ask({ session: TENDER_ASKER, for: "tender" });
  const handed = ask({ session: TENDER_ASKER, for: "coordinator", handedAt: iso(T + 40 * MIN) });

  it.each([
    ["the tender's, from when it was asked", stall, "tender", T, TENDER_MIN],
    ["the coordinator's, from when it was handed on", handed, "coordinator", T + 40 * MIN, COORDINATOR_MIN],
    ["the coordinator's with no time", { ...handed, handedAt: undefined }, "coordinator", T, COORDINATOR_MIN],
    [
      "the coordinator's with an unreadable one",
      { ...handed, handedAt: "then" },
      "coordinator",
      T,
      COORDINATOR_MIN,
    ],
  ])("%s, to the end of its window, while its holder is live", (_, a, holder, from, window) => {
    const end = from + window * MIN;
    const live = facts({ [holder]: true, goBetween: true });
    expect(relayFrom(a)).toBe(end);
    expect(heldFor(a, live, end - 1)).toBe(true);
    expect(heldFor(a, live, end)).toBe(false);
    expect(relayed([a], live, end - 1)).toEqual([]);
    expect(relayed([a], live, end)).toEqual(["a1"]);
    expect(handedBack([a], facts({ [holder]: true }), end - 1)).toEqual([]);
    expect(handedBack([a], facts({ [holder]: true }), end)).toEqual(["a1"]);
    // Nobody holds it but the one it is for.
    const others = facts({ tender: holder !== "tender", coordinator: holder !== "coordinator" });
    expect(heldFor(a, others, from)).toBe(false);
    expect(relayed([a], others, from)).toEqual(["a1"]);
    expect(handedBack([a], others, from)).toEqual(["a1"]);
  });

  it("its relay is overdue the relay minutes after its window, held or not", () => {
    for (const [a, end] of [
      [stall, T + TENDER_MIN * MIN],
      [handed, T + (40 + COORDINATOR_MIN) * MIN],
    ]) {
      expect(relayOverdue(a, end + RELAY_MIN * MIN - 1)).toBe(false);
      expect(relayOverdue(a, end + RELAY_MIN * MIN)).toBe(true);
      const live = facts({ goBetween: true, tender: true, coordinator: true });
      expect(handedBack([a], live, end + RELAY_MIN * MIN - 1)).toEqual([]);
      expect(handedBack([a], live, end + RELAY_MIN * MIN)).toEqual(["a1"]);
    }
  });

  it("the windows are the caller's to set", () => {
    const live = facts({ tender: true, coordinator: true });
    const windows = { relayMin: 1, tenderMin: 5, coordinatorMin: 2 };
    expect(heldFor(stall, live, T + 5 * MIN, windows)).toBe(false);
    expect(heldFor(handed, live, T + 42 * MIN, windows)).toBe(false);
    expect(relayed([stall], live, T + 5 * MIN, windows)).toEqual(["a1"]);
    expect(relayOverdue(stall, T + 6 * MIN, windows)).toBe(true);
    expect(relayOverdue(handed, T + 43 * MIN, windows)).toBe(true);
    expect(handedBack([stall], facts({ tender: true, goBetween: true }), T + 6 * MIN, windows)).toEqual([
      "a1",
    ]);
  });
});

describe("overdue", () => {
  it("is one left with the go-between the relay minutes, neither relayed nor pushed nor settled", () => {
    expect(relayOverdue(ask(), T + RELAY_MIN * MIN - 1)).toBe(false);
    expect(relayOverdue(ask(), T + RELAY_MIN * MIN)).toBe(true);
    expect(relayOverdue(ask({ kind: "report", notice: true }), T + RELAY_MIN * MIN)).toBe(true);
    for (const no of [
      { relayedAt: iso(T) },
      { pushedAt: iso(T) },
      { push: null },
      { push: "dispatcher" },
      { kind: "report" },
      ...SETTLED,
    ])
      expect(relayOverdue(ask(no), T + DAY), JSON.stringify(no)).toBe(false);
  });
});

describe("handed back to the dispatcher", () => {
  const session = (/** @type {string} */ name, live = true, headless = false) => ({
    name,
    kind: "prd",
    live,
    headless,
  });
  const from = (/** @type {string | null} */ name) => [ask({ session: name })];

  it("an asker's that can't push: the dispatcher's own, a headless, an ended, one with no record or no name", () => {
    const sessions = [session("prd-headless", true, true), session("prd-ended", false), session("dispatch")];
    const gone = facts({}, { sessions });
    for (const name of ["dispatch", "prd-headless", "prd-ended", "prd-unknown", null])
      expect(handedBack(from(name), gone, T), String(name)).toEqual(["a1"]);
  });

  it("only once overdue while a go-between is live, at once when none is", () => {
    expect(handedBack(from("prd-ended"), facts({ goBetween: true }), T + 9 * MIN)).toEqual([]);
    expect(handedBack(from("prd-ended"), facts({ goBetween: true }), T + 10 * MIN)).toEqual(["a1"]);
    expect(handedBack(from("prd-ended"), facts(), T)).toEqual(["a1"]);
  });

  it("never a live attended asker's, another machine's, or one told, settled or not the go-between's", () => {
    const live = facts({}, { sessions: [session("prd-oven")] });
    expect(handedBack([ask()], live, T + DAY)).toEqual([]);
    for (const no of [
      { machine: "pantry" },
      { relayedAt: iso(T) },
      { pushedAt: iso(T) },
      { push: "dispatcher" },
      { push: null },
      { kind: "report" },
      ...SETTLED,
    ])
      expect(handedBack([ask(no)], facts(), T + DAY), JSON.stringify(no)).toEqual([]);
  });

  it("with no records read, nobody is live and nothing is held", () => {
    const list = [ask(), ask({ id: "a2", for: "tender" }), ask({ id: "a3", for: "coordinator" })];
    expect(handedBack(list, facts(), T)).toEqual(["a1", "a2", "a3"]);
    expect(relayed(list, facts(), T)).toEqual(["a1", "a2", "a3"]);
  });
});

describe("the marks", () => {
  /** @type {string} */ let dir;
  beforeEach(() => (dir = join(testTempDir("reach-"), "asks")));
  /** File an ask at T; its id. */
  const file = (/** @type {any} */ fields = {}) =>
    createAsk(dir, {
      kind: "question",
      session: "prd-oven",
      topic: "oven",
      text: "Rye or spelt?",
      options: ["rye", "spelt"],
      push: "go-between",
      now: T,
      ...fields,
    }).id;
  const notice = () => file({ kind: "report", notice: true, options: [], text: "Loaves out" });
  const defaulting = { recommended: "rye", defaults: true, waitMin: 30 };

  it("pushed: its time, the needs-you mark and the default moved; a notice is done with it", () => {
    const id = file(defaulting);
    expect(markPushed(dir, id, T + 5 * MIN)).toMatchObject({
      pushedAt: iso(T + 5 * MIN),
      needsUser: true,
      needsUserAt: iso(T + 5 * MIN),
      defaultAt: iso(T + 35 * MIN),
    });
    const told = markPushed(dir, notice(), T + MIN);
    expect(told).toMatchObject({ pushedAt: iso(T + MIN), doneAt: iso(T + MIN) });
    expect(told.needsUser).toBeUndefined();
  });

  it("relayed, and pushed with it: the first time of each stands, and the default moves once", () => {
    const id = file(defaulting);
    const first = {
      relayedAt: iso(T + 5 * MIN),
      needsUserAt: iso(T + 5 * MIN),
      defaultAt: iso(T + 35 * MIN),
    };
    expect(markRelayed(dir, id, { now: T + 5 * MIN })).toMatchObject(first);
    expect(getAsk(dir, id)?.pushedAt).toBeUndefined();
    expect(markRelayed(dir, id, { now: T + 6 * MIN, pushed: true })).toMatchObject({
      ...first,
      pushedAt: iso(T + 6 * MIN),
    });
    expect(markRelayed(dir, id, { now: T + 9 * MIN, pushed: true })).toMatchObject({
      pushedAt: iso(T + 6 * MIN),
    });
    expect(markRelayed(dir, notice(), { now: T + MIN })).toMatchObject({ doneAt: iso(T + MIN) });
    const report = file({ kind: "report", options: [], push: null });
    expect(() => markRelayed(dir, report)).toThrow(AskError);
  });

  it("the asker's own push: once, only while overdue, and never past a relay in between", () => {
    const id = file(defaulting);
    expect(markAskerPush(dir, id, { now: T + 9 * MIN }).pushed).toBe(false);
    expect(markAskerPush(dir, id, { now: T + 10 * MIN })).toMatchObject({
      pushed: true,
      ask: { push: "asker", pushedAt: iso(T + 10 * MIN), needsUser: true, defaultAt: iso(T + 40 * MIN) },
    });
    expect(markAskerPush(dir, id, { now: T + 20 * MIN }).pushed).toBe(false);
    const other = file();
    markRelayed(dir, other, { now: T + 10 * MIN });
    expect(markAskerPush(dir, other, { now: T + 10 * MIN })).toMatchObject({
      pushed: false,
      ask: { push: "go-between" },
    });
    expect(markAskerPush(dir, file(), { now: T + 2 * MIN, relayMin: 2 }).pushed).toBe(true);
  });

  it("handed to the dispatcher: while left with the go-between; queued for it: while nobody's to push", () => {
    const id = file();
    expect(handToDispatcher(dir, id)).toMatchObject({ handed: true, ask: { push: "dispatcher" } });
    expect(handToDispatcher(dir, id).handed).toBe(false);
    const relayedOne = file();
    markRelayed(dir, relayedOne, { now: T });
    expect(handToDispatcher(dir, relayedOne)).toMatchObject({ handed: false, ask: { push: "go-between" } });
    const nobodys = file({ push: null });
    queuePush(dir, nobodys);
    expect(getAsk(dir, nobodys)?.push).toBe("dispatcher");
    queuePush(dir, relayedOne);
    expect(getAsk(dir, relayedOne)?.push).toBe("go-between");
  });

  it("handed on: the tender's to the coordinator, either's to the user; no other, and none once answered", () => {
    const STALL = { for: "tender", session: TENDER_ASKER };
    const id = file(STALL);
    expect(handToCoordinator(dir, id, { now: T + MIN })).toMatchObject({
      handed: true,
      ask: { for: "coordinator", handedAt: iso(T + MIN) },
    });
    expect(handToCoordinator(dir, id, { now: T + 2 * MIN })).toMatchObject({
      handed: false,
      ask: { handedAt: iso(T + MIN) },
    });
    const { handed, ask: given } = handToUser(dir, id, { now: T + 3 * MIN });
    expect(handed).toBe(true);
    expect(given).toMatchObject({ needsUser: true, needsUserAt: iso(T + 3 * MIN) });
    expect(given.for).toBeUndefined();
    expect(handToUser(dir, id).handed).toBe(false);
    expect(handToUser(dir, file(STALL), { now: T }).handed).toBe(true);
    const answered = file(STALL);
    answerAsk(dir, answered, "rye", { now: T });
    const before = getAsk(dir, answered);
    expect(handToCoordinator(dir, answered)).toEqual({ handed: false, ask: before });
    expect(handToUser(dir, answered)).toEqual({ handed: false, ask: before });
    // A question about the coordinator's own session is never handed to it.
    expect(handToCoordinator(dir, file({ ...STALL, topic: "coordinator" })).handed).toBe(false);
  });
});

describe("the words", () => {
  it("a push says the topic, the question cut short and a default's time", () => {
    expect(pushText(ask({ text: "Rye? ".repeat(60) }), "Sisko · ")).toMatch(/^Sisko · oven: (Rye\? )+.*…$/);
    expect(pushText(ask({ recommended: "rye", defaults: true, defaultAt: iso(T) }))).toMatch(
      /^oven: Rye or spelt\? \(takes "rye" at .+ unless answered\)$/,
    );
  });

  it("the go-between's list: each question in full, its reports counted, or as a digest", () => {
    const list = [
      ask({ needsUser: true, recommended: "rye" }),
      ask({ id: "a2", kind: "report", text: "Loaves out", askedAt: iso(T - 60 * MIN) }),
      ask({ id: "a3", kind: "report", text: "Oven cold", askedAt: iso(T - 2 * DAY) }),
    ];
    const plan = relayPlan(list, facts({}, { rows: [{ topic: "shop", after: ["oven"] }] }), T);
    const count = `reports: 2 (1 stale): ${toolCmd.prd} asks --relay --reports to read them`;
    expect(formatRelay(plan, T).split("\n")).toEqual([
      "a1  oven  0s ago, prd-oven, blocks now (shop waits on it), push yes, needs you",
      "    Rye or spelt?",
      "    1. rye  (recommended)",
      "    2. spelt",
      "    Now send a PushNotification: oven: Rye or spelt?",
      "",
      count,
    ]);
    const digest = formatRelay({ ...plan, questions: [] }, T, { reports: true });
    expect(digest.split("\n")).toEqual([
      "REPORTS (2; a digest, never pushed)",
      "a3  oven  2d ago, stale: re-check before passing on: Oven cold",
      "a2  oven  1h ago: Loaves out",
    ]);
    expect(formatRelay({ ...plan, questions: [] }, T)).toBe(count);
    expect(formatRelay({ questions: [], reports: [] }, T)).toBe("Nothing to relay.");
    const notice = relayPlan([ask({ kind: "report", notice: true })], facts(), T);
    expect(formatRelay(notice, T)).toMatch(/^a1 {2}oven {2}0s ago, prd-oven, notice, push yes\n/);
  });
});

describe("on what it is handed alone", () => {
  it("plans the relay and each hold with no session's record, heartbeat or process to read, and loads nothing that reads one", () => {
    const main = realpathSync(testTempDir("reach-alone-"));
    mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
    const script = join(main, "run.mjs");
    const list = [
      ask(),
      ask({ id: "a2", for: "tender" }),
      ask({ id: "a3", for: "coordinator", handedAt: iso(T) }),
    ];
    const report = { id: "m1", text: "Report (fault) from oven: cold", sentAt: iso(T) };
    writeFileSync(
      script,
      `import { registerHooks } from "node:module";
      process.env.PATH = "";
      const loaded = [];
      registerHooks({ load: (url, context, next) => (loaded.push(url), next(url, context)) });
      const door = await import(${JSON.stringify(new URL("./door.ts", import.meta.url).href)});
      const live = { goBetween: true, tender: true, coordinator: true };
      const list = ${JSON.stringify(list)};
      const held = door.heldReports([${JSON.stringify(report)}], { live: () => live, now: ${T} }).held;
      console.log(JSON.stringify({
        relayed: door.relayPlan(list, { live }, ${T}).questions.map((a) => a.id),
        held: list.filter((a) => door.heldFor(a, { live }, ${T})).map((a) => a.id),
        back: door.fallbackPushes(list, { live }, ${T + DAY}).map((a) => a.id),
        reports: held.map((m) => m.id),
        areas: [...new Set(loaded.map((u) => /\\/(?:loops\\/)?(sessions|dispatch|backlog|landing|jobs|fleet|asks)\\/[^/]+$/.exec(u)?.[1]).filter(Boolean))],
      }));`,
    );
    const r = runGroup(process.execPath, [script], {
      cwd: main,
      env: childEnv({ HOME: main }),
      encoding: "utf8",
    });
    expect(r.status, String(r.stderr)).toBe(0);
    expect(JSON.parse(String(r.stdout))).toEqual({
      relayed: ["a1"],
      held: ["a2", "a3"],
      back: ["a1", "a2", "a3"],
      reports: ["m1"],
      areas: [],
    });
  });
});
