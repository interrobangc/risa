// What a dispatcher here says of itself (dispatcher-here.ts, RISA-5063), read from a temp checkout's lock and
// state file, the process stood in for; how a pid's life is told is dispatcher-pid.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { dispatcherHere } from "./dispatcher-here.ts";

const none = {
  ...{ pid: null, alive: false, paused: false, drain: null },
  ...{ start: null, tickAge: null, stale: false, cap: null, stopped: null, stuck: {} },
};
const alive = (/** @type {number} */ pid) => pid === 4242;

/** A checkout with LOCK and STATE as those files' text; null: not there. @param {string | null} lock @param {string | null} [state] */
const checkout = (lock, state = null) => {
  const main = testTempDir("dispatcher-here-");
  mkdirSync(join(main, ".loops"));
  if (lock !== null) writeFileSync(join(main, ".loops", ".dispatch.lock"), lock);
  if (state !== null) writeFileSync(join(main, ".loops", ".dispatch.json"), state);
  return main;
};

describe("dispatcherHere", () => {
  it("finds none with no lock, or a lock that holds no pid", () => {
    for (const lock of [null, "", "soon\n", "-3\n"])
      expect(dispatcherHere(checkout(lock), { alive }), String(lock)).toEqual(none);
  });

  it("gives a gone one's pid, never paused", () => {
    const main = checkout("999\n", JSON.stringify({ paused: true }));
    expect(dispatcherHere(main, { alive })).toEqual({ ...none, pid: 999 });
  });

  it("gives a live one's pause and drain, and neither with no state file or a broken one", () => {
    const live = { ...none, pid: 4242, alive: true };
    const said = (/** @type {string | null} */ state) => dispatcherHere(checkout("4242\n", state), { alive });
    for (const state of [null, "{", "null", "{}"]) expect(said(state), String(state)).toEqual(live);
    expect(said(JSON.stringify({ paused: true }))).toEqual({ ...live, paused: true });
    for (const drain of ["normal", "draining", "limited"])
      expect(said(JSON.stringify({ drain: { state: drain } }))).toEqual({ ...live, drain });
  });

  it("gives its last tick's age, stale past the limit but not inside a busy command's", () => {
    const now = 100 * 60_000;
    const said = (/** @type {number} */ pid, /** @type {any} */ state, env = {}) => {
      const { tickAge, stale } = dispatcherHere(checkout(`${pid}\n`, JSON.stringify(state)), {
        alive,
        now,
        env,
      });
      return { tickAge, stale };
    };
    const lastTickAt = now - 20 * 60_000;
    expect(said(4242, { lastTickAt })).toEqual({ tickAge: 1200, stale: true });
    expect(said(999, { lastTickAt })).toEqual({ tickAge: 1200, stale: false }); // gone, not stuck
    expect(said(4242, { stuck: { lastTickAt } })).toEqual({ tickAge: 1200, stale: true }); // an older release's
    expect(said(4242, { lastTickAt }, { RISA_DISPATCH_STALE: "1800" }).stale).toBe(false);
    const busy = { what: "x", at: lastTickAt, until: now + 1000 };
    expect(said(4242, { lastTickAt, busy })).toEqual({ tickAge: 0, stale: false });
    // One started since is judged from its start, not by the tick of the one before it, and still ends up stuck.
    const from = (/** @type {number} */ min) => ({
      at: new Date(now - min * 60_000).toISOString(),
      pid: 4242,
    });
    expect(said(4242, { lastTickAt, code: from(2) })).toEqual({ tickAge: 120, stale: false });
    expect(said(4242, { lastTickAt, code: from(16) })).toEqual({ tickAge: 960, stale: true });
    expect(said(4242, { lastTickAt, code: from(90) })).toEqual({ tickAge: 1200, stale: true });
    // One that never ticked is stuck from its start; one that has only the lock yet isn't judged by another's.
    expect(said(4242, { started: from(16) })).toEqual({ tickAge: 960, stale: true });
    expect(said(4242, { lastTickAt, started: { ...from(90), pid: 999 } })).toEqual({
      tickAge: null,
      stale: false,
    });
    const start = (/** @type {any} */ state) =>
      dispatcherHere(checkout("4242\n", JSON.stringify(state)), { alive, now }).start;
    expect(start({ started: from(2), code: from(16) })).toBe(from(2).at);
    expect(start({ code: from(16) })).toBe(from(16).at);
    // An older release run after this one writes its `code` alone.
    expect(said(4242, { lastTickAt, started: { ...from(90), pid: 999 }, code: from(60) }).stale).toBe(true);
  });

  it("gives the stop mark and the stuck sessions, with no lock too, and the stored cap", () => {
    const stopped = { pid: 7, stoppedAt: "2026-01-01T00:00:00.000Z", why: "SIGTERM" };
    const sessions = { "prd-notes": { pid: 8, since: 1 } };
    const main = checkout(null, JSON.stringify({ stopped, stuck: { sessions } }));
    writeFileSync(join(main, ".loops", ".prd-cap"), "3\n");
    expect(dispatcherHere(main, { alive })).toEqual({ ...none, stopped, stuck: sessions, cap: 3 });
  });

  it("tells who asks of a state file it can't read, not of a missing one", () => {
    /** @type {string[]} */
    const told = [];
    const unread = (/** @type {string} */ file) => void told.push(file);
    dispatcherHere(checkout("4242\n"), { alive, unread });
    expect(told).toEqual([]);
    const main = checkout("4242\n", "{");
    dispatcherHere(main, { alive, unread });
    expect(told).toEqual([join(main, ".loops", ".dispatch.json")]);
  });

  it("tells who asks of a lock it can't read, which is no dispatcher, and not of a missing one", () => {
    const main = checkout(null);
    /** @type {string[]} */
    const told = [];
    const unread = (/** @type {string} */ file) => void told.push(file);
    expect(dispatcherHere(main, { alive, unread })).toEqual(none);
    expect(told).toEqual([]);
    const lock = join(main, ".loops", ".dispatch.lock");
    mkdirSync(lock); // there, and no file to read
    expect(dispatcherHere(main, { alive, unread })).toEqual(none);
    expect(told).toEqual([lock]);
  });

  it("tells of a cap file it can't read once the cap is asked for, and not before", () => {
    const main = checkout("4242\n");
    const cap = join(main, ".loops", ".prd-cap");
    mkdirSync(cap); // there, and no file to read
    /** @type {string[]} */
    const told = [];
    const here = dispatcherHere(main, { alive, unread: (file) => void told.push(file) });
    expect(told).toEqual([]);
    expect(here.cap).toBeNull();
    expect(told).toEqual([cap]);
  });
});
