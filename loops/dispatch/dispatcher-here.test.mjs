// What a dispatcher here says of itself (dispatcher-here.ts, RISA-5063), read from a temp checkout's lock and
// state file, the process stood in for; how a pid's life is told is sessions/tend-pid.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { dispatcherHere } from "./dispatcher-here.ts";

const none = { pid: null, alive: false, paused: false, drain: null };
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

  it("gives a gone one's pid, its state left unread", () => {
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
});
