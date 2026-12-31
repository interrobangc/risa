// How an ask reaches the user (reach.ts, reach-text.ts), on values alone (the marks on a stored
// one are reach-marks.test.mjs's): a row of the
// old-against-new table of RISA-4986's Part 3 a test or more, each with the outcome the code before it gave.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { toolCmd } from "../config/config.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import {
  COORDINATOR_MIN,
  RELAY_MIN,
  TENDER_ASKER,
  TENDER_MIN,
  createAsk,
  filedReach,
  formatRelay,
  heldFor,
  rankAsks,
  rankedQuestions,
  relayFrom,
  relayOverdue,
  relayPlan,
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
/** Each way an ask is no longer the user's to be told of. */
const SETTLED = [{ answeredAt: iso(T), answer: "rye" }, { doneAt: iso(T) }];

describe("as it is filed", () => {
  const there = ({ coordinator = false, tender = false, attending = false } = {}) => ({
    coordinator: vi.fn(() => coordinator),
    tender: vi.fn(() => tender),
    attending: vi.fn(() => attending),
  });
  const question = { open: true, session: "prd-oven", topic: "oven" };

  it("goes to a go-between that attends; with none it is nobody's", () => {
    expect(filedReach(question, there({ attending: true }))).toEqual({ push: "go-between" });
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
    expect(relayOverdue(held, end - 1)).toBe(false);
    expect(relayed([held], up, end)).toEqual(["a1"]);
    // Dead inside its window: at once.
    expect(relayed([held], facts({ goBetween: true }), T)).toEqual(["a1"]);
  });

  it("a report, and one the skeptic decided, reads nobody and is nobody's to relay", () => {
    const facts = there({ coordinator: true, tender: true, attending: true });
    expect(filedReach({ open: false, session: TENDER_ASKER, topic: "oven" }, facts)).toEqual({ push: null });
    for (const read of Object.values(facts)) expect(read).not.toHaveBeenCalled();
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

  it("lists an open notice of an older release, which rings nothing", () => {
    const notice = ask({ kind: "report", notice: true, blocks: undefined, verdict: "now" });
    expect(relayPlan([notice], facts({ goBetween: true }), T).questions[0]).toMatchObject({
      push: false,
      urgency: null,
    });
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

  it("lists the standing reports, oldest first, stale past a day", () => {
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
      push: false,
    });
  });

  it("rings for each judged now, relayed or not, and for no other", () => {
    const now = list.map((a) => ({ ...a, verdict: "now" }));
    const rung = (/** @type {any[]} */ asks, /** @type {any} */ f, opts = {}) =>
      ids(rankedQuestions(asks, f, T, { ...here, ...opts }).filter((q) => q.push)).toSorted();
    expect(rung(list, there)).toEqual([]);
    const all = ["a1", "a2", "a3", "a4", "a5", "a6", "a8", "a9", "a10"].toSorted();
    expect(rung(now, there)).toEqual(all);
    // The tender's, once its window ends or it has gone.
    expect(rung(now, there, { tenderMin: 0 })).toContain("a7");
    expect(rung(now, facts({}))).toContain("a7");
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
    // Nobody holds it but the one it is for.
    const others = facts({ tender: holder !== "tender", coordinator: holder !== "coordinator" });
    expect(heldFor(a, others, from)).toBe(false);
    expect(relayed([a], others, from)).toEqual(["a1"]);
  });

  it("its relay is overdue the relay minutes after its window, held or not", () => {
    for (const [a, end] of [
      [stall, T + TENDER_MIN * MIN],
      [handed, T + (40 + COORDINATOR_MIN) * MIN],
    ]) {
      expect(relayOverdue(a, end + RELAY_MIN * MIN - 1)).toBe(false);
      expect(relayOverdue(a, end + RELAY_MIN * MIN)).toBe(true);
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
  });
});

describe("judged by the backlog session (RISA-6249)", () => {
  const live = facts({ goBetween: true });
  const rings = (/** @type {any} */ fields, now = T + 5 * MIN) =>
    rankedQuestions([ask(fields)], live, now, { machine: "galley" })[0]?.push;
  const waits = { showAt: iso(T + 10 * MIN) };

  it("rings once judged now, whatever it blocks, however it was filed and whoever told the user", () => {
    const now = { verdict: "now" };
    for (const fields of [
      { ...waits, blocks: "no" },
      { relayedAt: iso(T) },
      { pushedAt: iso(T) },
      { push: null },
      { push: "dispatcher" },
    ])
      expect(rings({ ...now, ...fields }), JSON.stringify(fields)).toBe(true);
    for (const settled of SETTLED) expect(rings({ ...now, ...settled })).toBeUndefined();
  });

  it("never rings unjudged, past its time and blocking now too, nor judged able to wait", () => {
    expect(rings(waits, T + DAY)).toBe(false);
    expect(rings({}, T + DAY)).toBe(false);
    expect(rings({ verdict: "later" }, T + DAY)).toBe(false);
  });

  it("rings nothing while the user types to the go-between, and again once they are quiet", () => {
    const at = (/** @type {any} */ promptAt, /** @type {number} */ now, opts = {}) =>
      rankedQuestions([ask({ verdict: "now" })], facts({ goBetween: true }, { promptAt }), now, opts)[0].push;
    expect(at(iso(T), T + 9 * MIN)).toBe(false);
    expect(at(iso(T), T + 10 * MIN)).toBe(true);
    expect(at(iso(T), T + 3 * MIN, { idleMin: 2 })).toBe(true);
    expect(at(null, T)).toBe(true);
    expect(at("no time", T)).toBe(true);
  });

  it("is filed with the time it is shown unjudged: later for one a backlog session takes, sooner when it blocks now", () => {
    const dir = testTempDir("reach-verdict-");
    const shown = (/** @type {any} */ fields) =>
      createAsk(dir, { kind: "question", topic: "oven", text: "Rye?", now: T, ...fields }).showAt;
    expect(shown({ push: "go-between", blocks: "soon" })).toBe(iso(T + 10 * MIN));
    expect(shown({ push: "go-between" })).toBe(iso(T + 2 * MIN));
    expect(shown({})).toBe(iso(T));
    // Held for another first: from the end of its hold, when the backlog session is offered it.
    expect(shown({ push: "go-between", for: "coordinator" })).toBe(iso(T + (COORDINATOR_MIN + 2) * MIN));
    expect(shown({ push: "go-between", for: "tender" })).toBe(iso(T + (TENDER_MIN + 2) * MIN));
    expect(createAsk(dir, { kind: "report", topic: "oven", text: "Baked", now: T }).showAt).toBeUndefined();
  });

  it("the list says the verdict, and offers an order's answer for any but a card", () => {
    const text = (/** @type {any} */ fields) =>
      formatRelay(relayPlan([ask(fields)], live, T, { machine: "galley" }), T);
    expect(text({ verdict: "later" })).toContain("can wait");
    expect(text({ verdict: "now" })).toContain("needs the user now");
    expect(text(waits)).toContain("not judged");
    expect(text({ defaults: false })).toContain("--order");
    expect(text({ card: true })).not.toContain("--order");
  });
});

describe("overdue", () => {
  it("is one left with the go-between the relay minutes, neither relayed nor pushed nor settled", () => {
    expect(relayOverdue(ask(), T + RELAY_MIN * MIN - 1)).toBe(false);
    expect(relayOverdue(ask(), T + RELAY_MIN * MIN)).toBe(true);
    expect(relayOverdue(ask({ kind: "report", notice: true }), T + RELAY_MIN * MIN)).toBe(true);
    // An older release left it with its dispatcher, which no longer pushes.
    expect(relayOverdue(ask({ push: "dispatcher" }), T + RELAY_MIN * MIN)).toBe(true);
    for (const no of [
      { relayedAt: iso(T) },
      { pushedAt: iso(T) },
      { push: null },
      { kind: "report" },
      ...SETTLED,
    ])
      expect(relayOverdue(ask(no), T + DAY), JSON.stringify(no)).toBe(false);
  });
});

describe("the words", () => {
  it("the go-between's list: each question in full, its reports counted, or as a digest", () => {
    const list = [
      ask({ needsUser: true, recommended: "rye", verdict: "now" }),
      ask({ id: "a2", kind: "report", text: "Loaves out", askedAt: iso(T - 60 * MIN) }),
      ask({ id: "a3", kind: "report", text: "Oven cold", askedAt: iso(T - 2 * DAY) }),
    ];
    const plan = relayPlan(list, facts({}, { rows: [{ topic: "shop", after: ["oven"] }] }), T);
    const count = `reports: 2 (1 stale): ${toolCmd.prd} asks --relay --reports to read them`;
    expect(formatRelay(plan, T).split("\n")).toEqual([
      "a1  oven  0s ago, prd-oven, blocks now (shop waits on it), rings their phone, needs you, judged: needs the user now",
      "    Rye or spelt?",
      "    1. rye  (recommended)",
      "    2. spelt",
      `    If an order of the user's plainly covers it: ${toolCmd.prd} answer a1 "<option>" --order <p-id>`,
      "",
      count,
    ]);
    const digest = formatRelay({ ...plan, questions: [] }, T, { reports: true });
    expect(digest.split("\n")).toEqual([
      "REPORTS (2; a digest)",
      "a3  oven  2d ago, stale: re-check before passing on: Oven cold",
      "a2  oven  1h ago: Loaves out",
    ]);
    expect(formatRelay({ ...plan, questions: [] }, T)).toBe(count);
    expect(formatRelay({ questions: [], reports: [] }, T)).toBe("Nothing to relay.");
    const notice = relayPlan([ask({ kind: "report", notice: true })], facts(), T);
    expect(formatRelay(notice, T)).toMatch(/^a1 {2}oven {2}0s ago, prd-oven, notice\n/);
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
      reports: ["m1"],
      areas: [],
    });
  });
});
