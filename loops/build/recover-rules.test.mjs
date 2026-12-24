// What down and recover decide, ./recover-rules.ts: which stale lock may go, when a cut-off migrate's marker
// stays, what keeps the dispatcher shut, what follows, and which failure is reported.
import { describe, expect, it } from "vitest";
import {
  afterInfrastructure,
  holdsDispatcher,
  mayClearLock,
  saysReport,
  stackUpChoice,
  waitUntil,
} from "./recover-rules.ts";

describe("a stale lock", () => {
  const loops = "/m/.loops";
  const facts = {
    loops,
    dispatchLock: `${loops}/the-lock`,
    backlogLock: "pantry-backlog.lock",
    intentKept: false,
  };
  const stays = (/** @type {string} */ path, more = {}) => mayClearLock({ ...facts, path, ...more });

  it("goes when it is a slot, a migrate marker or the project's backlog lock", () => {
    for (const path of [`${loops}/.slots/3`, `${loops}/.migrate/shelf`, "/m/.git/pantry-backlog.lock"])
      expect(stays(path), path).toBe("");
  });

  it("stays when it is anything else", () => {
    for (const path of [
      "",
      "/m",
      loops,
      `${loops}/shelf`,
      `${loops}/.slots`,
      `${loops}/.slotsy/3`,
      "/m/.git/other-backlog.lock",
      "pantry-backlog.lock",
    ])
      // prettier-ignore
      expect(stays(path), path).toContain("not a lock path");
  });

  it("stays when it is the dispatcher's and no intent to reopen it is kept: it is the only record", () => {
    expect(stays(facts.dispatchLock)).toContain("intent to reopen isn't kept");
    expect(stays(facts.dispatchLock, { intentKept: true })).toBe("");
  });
});

describe("a migrate marker", () => {
  it.each([
    [{ up: true, marked: true, migrating: "yes" }, "drop"],
    [{ up: true, marked: false, migrating: "" }, "drop"],
    [{ up: false, marked: false, migrating: "yes" }, "keep"],
    [{ up: false, marked: true, migrating: "" }, "keep"],
    [{ up: false, marked: false, migrating: "" }, "drop"],
    [{ up: false, marked: false, migrating: "no" }, "drop"],
  ])("%o: %s", (facts, choice) => expect(stackUpChoice(facts)).toBe(choice));
});

describe("what didn't recover", () => {
  // RISA-4409 (held): a dispatcher that is only slow to take its lock counts as well.
  it("keeps the dispatcher shut only when it is a lock, the intent or the dispatcher itself", () => {
    expect(holdsDispatcher([])).toBe(false);
    expect(holdsDispatcher(["test Postgres", "stack shelf", "server shelf", "stack lock x"])).toBe(false);
    for (const f of ["lock /m/.loops/.slots/3", "the dispatcher's intent", "dispatcher"])
      expect(holdsDispatcher(["stack shelf", f]), f).toBe(true);
  });

  // RISA-4410 (held): a failed stack still opens the agent here, so the agent's exit is recover's.
  it("decides whether the recovery agent starts, and where", () => {
    const next = (more = {}) =>
      afterInfrastructure({ sessions: 1, failed: [], agent: true, unattended: false, ...more });
    expect(next()).toBe("here");
    expect(next({ unattended: true })).toBe("background");
    expect(next({ failed: ["stack shelf"] })).toBe("here");
    expect(next({ agent: false })).toBe("list");
    expect(next({ agent: false, failed: ["dispatcher"] })).toBe("held");
    expect(next({ sessions: 0, failed: ["dispatcher"] })).toBe("none");
  });

  it("is reported unless the incident was already, or is the machine's own", () => {
    const quiet = (/** @type {string} */ mode, /** @type {string[]} */ failed, reason = "") =>
      saysReport({ mode, reason, failed }) !== "";
    expect(quiet("on", ["dispatcher"])).toBe(false);
    expect(quiet("off", ["stack shelf"])).toBe(true);
    expect(quiet("dispatcher", ["dispatcher"])).toBe(true);
    expect(quiet("dispatcher", ["dispatcher"], "its lock can't be taken")).toBe(false);
    expect(quiet("dispatcher", ["dispatcher", "stack shelf"])).toBe(false);
    expect(quiet("dispatcher", [])).toBe(false);
  });
});

describe("a wait until a time", () => {
  it("sleeps at most a step, what is left when that is less, and not at all once it is there", () => {
    expect([waitUntil(1000, 0, 300), waitUntil(1000, 900, 300)]).toEqual([300, 100]);
    expect([waitUntil(1000, 1000, 300), waitUntil(1000, 1200, 300)]).toEqual([0, 0]);
  });
});
