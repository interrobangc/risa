// The start watch's plan and act (step-watch.ts) from values and a fake door. What the watch decides of one
// request is sessions/session-watch.test.mjs's, and so is the step on real folders.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnWatch, watchPlan } from "./step-watch.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const at = (/** @type {number} */ minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
/** @returns {any} */
const request = (id, session, extra = {}) => ({
  id,
  kind: "backlog",
  session,
  name: session,
  from: "backlog",
  state: "opened",
  openingAt: at(4),
  ...extra,
});
/** @returns {any} */
const live = (name, started, extra = {}) => ({
  name,
  live: true,
  record: { kind: "backlog", interactive: false, started, ...extra },
});
const facts = (more = {}) => ({ requests: [], sessions: [], claims: [], inspected: true, now: NOW, ...more });
const ids = (/** @type {any[]} */ due) => due.map((d) => `${d.action} ${d.request.id}`);

describe("the start watch's plan", () => {
  const requests = [
    request("r1", "backlog-ebb"),
    request("r2", "backlog-flow"),
    request("r3", "backlog-neap", { retried: 1 }),
  ];
  const sessions = [live("backlog-ebb", at(3))];

  it("confirms, reopens and fails; without a retry the reopen waits", () => {
    const f = facts({ requests, sessions });
    expect(ids(watchPlan(f, { retry: true }).due)).toEqual(["confirm r1", "retry r2", "fail r3"]);
    expect(ids(watchPlan(f, { retry: false }).due)).toEqual(["confirm r1", "fail r3"]);
  });

  it("only confirms when no process can be read", () => {
    const f = facts({ requests, sessions, inspected: false });
    expect(ids(watchPlan(f, { retry: true }).due)).toEqual(["confirm r1"]);
  });

  it("finds the coordinator's refused request whose session is live since the open, not yet told", () => {
    const refused = { state: "refused", from: "coordinator" };
    const { up, due } = watchPlan(
      facts({
        requests: [
          request("r1", "backlog-ebb", refused),
          request("r2", "backlog-flow", refused),
          request("r3", "backlog-ebb", { ...refused, liveToldAt: at(1) }),
          request("r4", "backlog-ebb", { ...refused, from: "backlog" }),
        ],
        sessions: [live("backlog-ebb", at(3)), live("backlog-flow", at(9))],
      }),
      { retry: true },
    );
    expect([up.map((r) => r.id), due]).toEqual([["r1"], []]);
  });

  it("a later request's session under the name, of another mark or role, is not the refused one come up", () => {
    const refused = { state: "refused", from: "coordinator" };
    const requests = [
      request("r1", "researcher-ebb", { ...refused, role: "researcher", interactive: true }),
      request("r2", "researcher-ebb", { ...refused, role: "researcher" }),
      request("r3", "researcher-ebb", refused),
    ];
    const sessions = [live("researcher-ebb", at(3), { role: "researcher" })];
    expect(watchPlan(facts({ requests, sessions }), { retry: true }).up.map((r) => r.id)).toEqual(["r2"]);
  });

  it("a lead refused is up after all only in the session it opened, and not once it was closed", () => {
    const refused = { role: "lead", state: "refused", from: "coordinator" };
    const requests = [
      request("r1", "lead-ebb", refused),
      request("r2", "lead-flow", refused),
      request("r3", "lead-neap", { ...refused, closed: true }),
    ];
    const up = (/** @type {string} */ name, /** @type {string} */ leadRequest) =>
      live(name, at(3), { role: "lead", leadRequest });
    const sessions = [up("lead-ebb", "r1"), up("lead-flow", "r9"), up("lead-neap", "r3")];
    expect(watchPlan(facts({ requests, sessions }), { retry: true }).up.map((r) => r.id)).toEqual(["r1"]);
  });

  it("knows a confirmed one that is over already from one that is up", () => {
    const ended = { ...live("backlog-ebb", at(4)), live: false };
    ended.record = { ...ended.record, ended: at(3), exit: 0 };
    const due = (/** @type {any} */ s) =>
      watchPlan(facts({ requests: [request("r1", "backlog-ebb")], sessions: [s] }), { retry: true }).due;
    expect(due(ended)).toMatchObject([{ action: "confirm", ended: true }]);
    expect(due(live("backlog-ebb", at(3)))[0]).not.toHaveProperty("ended");
  });
});

describe("the start watch's act", () => {
  const plan = {
    up: [request("r1", "backlog-ebb", { from: "coordinator", state: "refused" })],
    due: /** @type {any[]} */ ([
      { action: "retry", request: request("r2", "backlog-flow"), why: "no session" },
      { action: "fail", request: request("r3", "backlog-neap", { from: "coordinator" }), why: "twice" },
      { action: "fail", request: request("r4", "backlog-tide"), why: "twice" },
    ]),
  };
  const act = (/** @type {any} */ given, { dryRun = false, inspected = true, answers = {} } = {}) => {
    const { door, calls } = fakeDoor(answers);
    /** @type {string[]} */ const lines = [];
    const acted = actOnWatch({ left: [], untold: [], ...given }, { inspected, now: NOW, dryRun }, door, (l) =>
      lines.push(l),
    );
    return { acted, lines, calls };
  };

  it("tells the coordinator of its own alone, and leaves a notice for each failure", () => {
    const { acted, calls } = act(plan);
    expect(acted).toBe(true);
    expect(calls.map(([name, id]) => (name === "notice" ? name : `${name} ${id}`))).toEqual([
      "markRequest r1",
      "tell r1",
      "applyWatch r2,r3,r4",
      "tell r3",
      "notice",
      "notice",
    ]);
  });

  it("tells the asker of one asked of the coordinator that it is up, and that it failed (RISA-5728)", () => {
    const asked = { askedAt: at(9) };
    const { calls } = act({
      up: [],
      due: [
        { action: "confirm", request: request("r5", "backlog-ebb", asked) },
        { action: "confirm", request: request("r6", "backlog-flow") },
        { action: "confirm", request: request("r8", "backlog-tide", asked), ended: true },
        { action: "fail", request: request("r7", "backlog-neap", asked), why: "twice" },
      ],
    });
    const told = calls.filter(([name]) => name === "tell");
    expect(told.map(([, id]) => id)).toEqual(["r5", "r8", "r7"]);
    expect(told.map(([, , text]) => ["opened"].includes(/** @type {any} */ (text).outcome))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("takes back the row of a lead given up, keeps one opened again, and puts one that came up after all (RISA-1427)", () => {
    const own = { role: "lead" };
    const up = { ...own, from: "coordinator", state: "refused" };
    const plan = {
      up: [request("r1", "lead-ebb", up)],
      due: [
        { action: "retry", request: request("r2", "lead-flow", own), why: "no session" },
        { action: "fail", request: request("r3", "lead-neap", own), why: "twice" },
      ],
    };
    const { calls } = act(plan);
    const rows = calls.filter(([name]) => name === "putLead" || name === "dropLead");
    expect(rows).toEqual([
      ["putLead", "r1"],
      ["dropLead", "r3"],
    ]);
  });

  it("a lead's row that can't be put again is tried the next tick, and nobody is told it is up before", () => {
    const up = [request("r1", "lead-ebb", { role: "lead", from: "coordinator", state: "refused" })];
    const { calls } = act({ up, due: [] }, { answers: { unput: "the hub is down" } });
    expect(calls).toEqual([["putLead", "r1"]]);
  });

  it("tells again of an outcome an earlier tick was cut off from telling", () => {
    const left = request("r1", "backlog-ebb", { askedAt: at(9), confirmedAt: at(1), untold: "opened" });
    const { untold, due } = watchPlan(facts({ requests: [left] }), { retry: true });
    expect([untold.map((r) => r.id), due]).toEqual([["r1"], []]);
    const { calls, acted } = act({ untold, up: [], due });
    expect([calls, acted]).toEqual([[["tell", "r1", { outcome: "opened", why: undefined }]], true]);
    expect(act({ untold, up: [], due }, { dryRun: true }).calls).toEqual([]);
  });

  it("tells of what another machine left untold, once it has taken it", () => {
    const left = [request("r1", "lead-ebb", { askedAt: at(30), machine: "skiff", untold: "opened" })];
    expect(act({ left, up: [], due: [] }).calls.map(([name]) => name)).toEqual(["takeUntold", "tell"]);
    expect(act({ left, up: [], due: [] }, { answers: { taken: true } }).calls).toHaveLength(1);
  });

  it("notes a notice that failed on its request", () => {
    const { calls } = act({ up: [], due: [plan.due[2]] }, { answers: { notice: "no board" } });
    expect(calls.at(-1)).toEqual([
      "settleRequest",
      "r4",
      { state: "failed", why: "twice", noticeFailed: "no board", now: NOW },
    ]);
  });

  it("on a dry run says what it would do and touches nothing", () => {
    const { acted, lines, calls } = act(plan, { dryRun: true });
    expect([acted, lines.length, calls]).toEqual([false, 4, []]);
  });

  it("does nothing with nothing due, and says so when no process could be read", () => {
    expect(act({ up: [], due: [] })).toEqual({ acted: false, lines: [], calls: [] });
    expect(act({ up: [], due: [] }, { inspected: false }).lines).toHaveLength(1);
  });
});
