// The courier's step (courier-pass.ts): when a session with mail waiting is woken, and what is never waked, told or
// refused. The sessions are fictional.
import { describe, expect, it } from "vitest";
import { beatRun, courierPass } from "./courier-pass.ts";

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
const ROW = { id: "m1", project: "bakery", to: "scout", queuedAt: "2026-12-26T10:00:00.000Z" };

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
});
