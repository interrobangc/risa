// The courier's step (courier-pass.ts): when a session with mail waiting is woken, and what is never waked, told or
// refused; and how long the courier's publisher (run-publish.ts) takes to stop. The sessions are fictional.
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { beatRun, courierPass } from "./courier-pass.ts";
import { startPublisher } from "./run-publish.ts";

/** scout of the bakery, idle and free to take; OVER changes it. */
const scout = (over = {}) => ({
  project: "bakery",
  folder: "/bakery",
  name: "scout",
  launch: "l1",
  program: "Claude",
  chat: true,
  conversation: "talk",
  owner: /** @type {const} */ ("ours"),
  socket: "/s/1.sock",
  turnAt: null,
  asking: false,
  closed: null,
  mayTake: true,
  ...over,
});
const ROW = { id: "m1", project: "bakery", to: "scout", queuedAt: "2026-12-26T10:00:00.000Z", pictures: [] };

/** The seconds, of the first 700, at which RUN is woken with a pass each second and a message waiting from 0. */
function wokenAt(run = {}) {
  let waiting = {};
  const at = [];
  for (let s = 0; s <= 700; s++) {
    const step = courierPass(waiting, { now: s * 1000, runs: [scout(run)], queued: [ROW] });
    waiting = step.waiting;
    if (step.wakes.length) at.push(s);
  }
  return at;
}

describe("a wake", () => {
  it("goes to an idle session at once, then ever later while the message waits", () => {
    expect(wokenAt()).toEqual([0, 5, 20, 80, 380, 680]);
  });

  it("goes to one in a turn only after a minute, as a turn cut off never says so", () => {
    expect(wokenAt({ turnAt: 1 })).toEqual([60, 120, 180, 240, 540]);
  });

  it.each([
    ["on an open question", { asking: true }],
    ["being replaced", { closed: "rotating" }],
    ["another name's conversation", { owner: { project: "bakery", name: "cook" } }],
    ["a name another machine's claim holds", { mayTake: false }],
    ["with nowhere to be woken at", { socket: null }],
  ])("never goes to a session %s", (_, run) => {
    expect(wokenAt(run)).toEqual([]);
  });

  it("starts over for a later message, once none waited", () => {
    const at = (/** @type {number} */ now, /** @type {any} */ waiting, queued = [ROW]) =>
      courierPass(waiting, { now, runs: [scout()], queued });
    const first = at(0, {});
    const none = at(1000, first.waiting, []);
    expect(none.flags).toMatchObject([{ up: false }]);
    expect(at(2000, none.waiting).wakes).toHaveLength(1);
    expect(at(2000, first.waiting).wakes).toHaveLength(0);
  });
});

describe("a message with pictures", () => {
  const row = (/** @type {string} */ id, n = 1) => ({
    ...ROW,
    id,
    pictures: Array(n).fill({ type: /** @type {const} */ ("image/png"), sha256: "ab".repeat(32) }),
  });
  /** Whether scout's flag is up, and it is woken, with QUEUED waiting and those READY fetched. */
  const told = (/** @type {any[]} */ queued, /** @type {string[]} */ ready = []) => {
    const step = courierPass({}, { now: 0, runs: [scout()], queued, ready });
    return [step.flags[0].up, step.wakes.length > 0];
  };

  it("raises the flag and wakes only once its pictures are settled, unless an older message can be given", () => {
    expect(told([row("m1")])).toEqual([false, false]);
    expect(told([row("m1")], ["m1"])).toEqual([true, true]);
    expect(told([row("m1"), row("m2", 0)], ["m2"])).toEqual([false, false]);
    expect(told([row("m1", 0), row("m2")])).toEqual([true, true]);
  });

  it("is fetched for a session that may take it, and for no other", () => {
    const pictured = (run = {}) =>
      courierPass({}, { now: 0, runs: [scout(run)], queued: [ROW, row("m2")] }).pictured.map((q) => q.id);
    expect(pictured()).toEqual(["m2"]);
    for (const run of [{ mayTake: false }, { closed: "rotating" }, { chat: false }])
      expect(pictured(run)).toEqual([]);
  });
});

describe("the flag and a refusal", () => {
  const step = (run = {}) => courierPass({}, { now: 0, runs: [scout(run)], queued: [ROW] });

  it("raises the flag only for a session that may take, one on a question among them", () => {
    expect(step({ asking: true }).flags).toMatchObject([{ up: true }]);
    for (const run of [
      { closed: "closing" },
      { mayTake: false },
      { owner: { project: "bakery", name: "cook" } },
      { name: "cook" },
    ])
      expect(step(run).flags).toMatchObject([{ up: false }]);
  });

  it("refuses only what this machine would take for a program without phone chat", () => {
    const codex = { chat: false, program: "Codex" };
    expect(step(codex)).toMatchObject({
      flags: [],
      refuse: [{ id: "m1", reason: "Codex agents can't take chat yet" }],
    });
    expect(step({ ...codex, mayTake: false }).refuse).toEqual([]);
    expect(step().refuse).toEqual([]);
  });

  it("tells the hub whose conversation a session is on when it isn't its own", () => {
    expect(beatRun(scout({ owner: { project: "bakery", name: "cook" } })).otherOwner).toBe("bakery/cook");
    expect(beatRun(scout())).not.toHaveProperty("otherOwner");
  });

  it("tells the hub why a session may take no mail, and nothing of one that may (RISA-6112)", () => {
    expect(beatRun(scout({ closed: "its chat file can't be read" })).closed).toBe(
      "its chat file can't be read",
    );
    expect(beatRun(scout())).not.toHaveProperty("closed");
  });
});

describe("the publisher told to stop", () => {
  afterEach(() => void vi.useRealTimers());

  /** A publisher with one conversation to ask the hub about, on CONNECTTO; ASKED: what the hub was asked. */
  function publisher(/** @type {() => Promise<any>} */ connectTo) {
    const stop = new AbortController();
    const asked = /** @type {string[]} */ ([]);
    const run = {
      folder: "/bakery",
      name: "scout",
      launch: "l1",
      held: true,
      transcript: "/bakery/talk.jsonl",
    };
    const log = { conversation: "talk", runs: [run], stops: [] };
    const facts = /** @type {any} */ ({ machine: "oven", logs: () => ({ logs: [log], faults: [] }) });
    const { done } = startPublisher(facts, {
      env: { RISA_HUB_URL: "postgres://hub.example/risa" },
      signal: stop.signal,
      log: () => {},
      connect: /** @type {any} */ (connectTo),
      // No answer comes until the connection is cut.
      call: (db, op) => {
        asked.push(op);
        return /** @type {any} */ (db).cut;
      },
      projects: () => [{ project: "bakery", folder: "/bakery" }],
      passMs: 5_000,
      takeFiles: () => {},
    });
    let stopped = false;
    void done.then(() => (stopped = true));
    return { stop: () => stop.abort(), asked, isStopped: () => stopped };
  }
  /** A connection that is told of its end in ENDS, a call under way on it failing then. */
  const connection = (/** @type {string[]} */ ends) => {
    let fail = (/** @type {Error} */ _e) => {};
    const cut = new Promise((_, no) => (fail = no));
    cut.catch(() => {});
    const end = async () => {
      ends.push("closed");
      fail(new HubDown("cut"));
    };
    return { cut, end };
  };

  it("gives a call under way two seconds, then cuts it (RISA-5682)", async () => {
    vi.useFakeTimers();
    const ends = /** @type {string[]} */ ([]);
    const p = publisher(async () => connection(ends));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.asked).toEqual(["run_turns.positions"]);
    p.stop();
    await vi.advanceTimersByTimeAsync(1_999);
    expect([p.isStopped(), ends]).toEqual([false, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect([p.isStopped(), ends]).toEqual([true, ["closed"]]);
  });

  it("gives a connection still opening the same two seconds, asks it nothing and closes it if it comes (RISA-5682)", async () => {
    vi.useFakeTimers();
    const ends = /** @type {string[]} */ ([]);
    let come = (/** @type {any} */ _db) => {};
    const p = publisher(() => new Promise((yes) => (come = yes)));
    await vi.advanceTimersByTimeAsync(0);
    p.stop();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(p.isStopped()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(p.isStopped()).toBe(true);
    come(connection(ends));
    await vi.advanceTimersByTimeAsync(0);
    expect([p.asked, ends]).toEqual([[], ["closed"]]);
  });
});
