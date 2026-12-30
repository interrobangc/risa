// The login step (step-login.ts): what a logged-out account holds, which sessions are on it, and the filing of
// its question on a fake door. The question's own life is login-check.test.mjs's.
import { describe, expect, it } from "vitest";
import { LOGIN_SESSION, fileLoginAsk, holdStarts, sessionsOn } from "./step-login.ts";
import { fakeDoor } from "./step-door-fixture.ts";

/** Sessions open on harbor, which is logged out; lantern isn't. FOLLOWS: no folder is pinned. */
const loginsOf = (follows = true) =>
  /** @type {any} */ ({
    all: [
      { name: "harbor", loggedIn: false, line: "log in to harbor" },
      { name: "lantern", loggedIn: true, line: "log in to lantern" },
    ],
    loggedOut: new Set(["harbor"]),
    of: () => ({ name: "harbor", out: true, follows, record: follows }),
  });
/** @param {Record<string, any>} record @param {boolean} [live] */
const rec = (record, live = false) => ({ name: `${record.kind}-${record.topic}`, record, live });
/** @param {any[]} records @param {any} [ownKinds] @returns {any} */
const gathered = (records, ownKinds = {}) => ({
  records,
  facts: { ownKinds, sessions: records.map(({ name, live }) => ({ name, live })) },
});

describe("what a logged-out account holds", () => {
  const none = () => null;

  it("holds a start only where no other account is logged in, a hotfix always", () => {
    const alone = gathered([]);
    holdStarts(alone, loginsOf(), none);
    expect(Object.keys(alone.facts.loginHeld)).toEqual(["prd", "plan", "hotfix"]);
    const other = gathered([]);
    holdStarts(other, loginsOf(), () => ({ account: "lantern" }));
    expect(Object.keys(other.facts.loginHeld)).toEqual(["hotfix"]);
  });

  it("leaves a kind that runs on a program's own account to that one", () => {
    const g = gathered([], { prd: "codex" });
    holdStarts(g, loginsOf(), none);
    expect(g.facts.loginHeld.prd).toBeUndefined();
    // But a topic of it that opens on these accounts is still held by them (RISA-5425).
    const one = gathered([], { prd: "codex" });
    Object.assign(one.facts, { ownTopics: { "prd-dawn": null } });
    holdStarts(one, loginsOf(), none);
    expect(one.facts.loginHeld.prd).toContain("logged out");
    // A planner's that opens here holds plans, and no orchestrator.
    const plan = gathered([], { prd: "codex", plan: "codex" });
    Object.assign(plan.facts, { ownTopics: { "plan-dawn": null } });
    holdStarts(plan, loginsOf(), none);
    expect(plan.facts.loginHeld.plan).toContain("logged out");
    expect(plan.facts.loginHeld.prd).toBeUndefined();
  });

  it("judges one that starts afresh by the program its topic starts on now, not its record's", () => {
    const g = gathered([rec({ kind: "prd", topic: "dawn", cli: "codex" })]);
    holdStarts(g, loginsOf(), none);
    expect(g.facts.sessions[0].loginHeld).toContain("logged out");
    Object.assign(g.facts, { ownTopics: { "prd-dawn": "codex" } });
    holdStarts(g, loginsOf(), none);
    expect(g.facts.sessions[0].loginHeld).toBeNull();
  });

  it("judges a dead session's reopen on its own account, and no live one", () => {
    const g = gathered([
      rec({ kind: "prd", topic: "dawn", account: "lantern" }),
      rec({ kind: "prd", topic: "noon", account: "harbor" }),
      rec({ kind: "plan", topic: "dusk" }, true),
      rec({ kind: "side", topic: "reef" }),
    ]);
    holdStarts(g, loginsOf(), none);
    const [dawn, noon, dusk, reef] = g.facts.sessions.map((/** @type {any} */ s) => s.loginHeld);
    expect([dawn, dusk, reef]).toEqual([null, undefined, undefined]);
    expect(noon).toContain("harbor is logged out");
  });

  it("holds nothing when no login was read", () => {
    const g = gathered([rec({ kind: "prd", topic: "dawn" })]);
    holdStarts(g, null, none);
    expect([g.facts.loginHeld, g.facts.sessions[0].loginHeld]).toEqual([undefined, undefined]);
  });
});

describe("the login question", () => {
  it("names the live sessions on the account, a record's own first unless its folder is pinned", () => {
    const records = [
      rec({ kind: "prd", topic: "dawn" }, true),
      rec({ kind: "prd", topic: "noon", account: "lantern" }, true),
      rec({ kind: "prd", topic: "dusk" }),
    ];
    const on = (/** @type {any} */ logins) => sessionsOn(logins.all[0], /** @type {any} */ (records), logins);
    expect(on(loginsOf())).toEqual(["prd-dawn"]);
    expect(on(loginsOf(false))).toEqual(["prd-dawn", "prd-noon"]);
  });

  /** @param {Parameters<typeof fakeDoor>[0]} [answers] */
  const file = (answers) => {
    const { door, calls } = fakeDoor(answers);
    /** @type {string[]} */ const lines = [];
    const id = fileLoginAsk("harbor is out", ["yes", "no"], door, (l) => lines.push(l));
    return { id, calls, lines };
  };

  it("waits for its answer, and is left to the push step", () => {
    const { id, calls } = file();
    expect(id).toBe("a7");
    expect(calls[0]).toEqual([
      "ask",
      { topic: "login", text: "harbor is out", session: LOGIN_SESSION, options: ["yes", "no"], pinned: true },
    ]);
    expect(calls[1]).toEqual(["queuePush", "a7"]);
  });

  it("isn't pushed where a go-between relays it, and is no id when the filing failed", () => {
    const relayed = file({ asked: { id: "a8", push: null, noPush: "the backlog session relays it" } });
    expect([relayed.id, relayed.calls.length]).toEqual(["a8", 1]);
    expect(relayed.lines.join()).toContain("the backlog session relays it");
    const failed = file({ asked: { failed: "no hub", exit: 1, said: "failed (exit 1): no hub" } });
    expect([failed.id, failed.lines.length]).toEqual([null, 1]);
  });
});
