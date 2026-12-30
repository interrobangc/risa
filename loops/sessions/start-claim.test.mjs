// The start claim (start-claim.ts): one wrapper at a time starts a name.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { processOf } from "../shared/processes.ts";
import { isLive } from "./liveness.ts";
import { processIdOf, writeRecord } from "./record.ts";
import {
  claimPending as claim,
  holdStart,
  letGoStart,
  pendingPid,
  readPending,
  releasePending,
} from "./start-claim.ts";

describe("the start claim (RISA-1961)", () => {
  const now = Date.parse("2026-12-03T19:10:00Z");
  /** A process table: pid → its start (ISO), else none. */
  const procs = (/** @type {Record<number, string>} */ t) => (/** @type {number} */ pid) =>
    t[pid] ? { startedMs: Date.parse(t[pid]) } : null;
  /**
   * claimPending with a holder's state read from the case's own process table PS too: the default asks the
   * machine's, where a real process may have the pid (RISA-5803). STATEOF: a case's own answer.
   * @param {string} dir @param {string} name @param {number} pid @param {ReturnType<typeof procs>} ps
   * @param {number} at @param {{ begun?: number, stateOf?: (pid: number) => any }} [more]
   */
  const claimPending = (dir, name, pid, ps, at, { begun, stateOf } = {}) => {
    const inTable = (/** @type {number} */ p) => {
      const proc = ps(p);
      return proc ? { state: "running", proc } : { state: "gone" };
    };
    const state = /** @type {any} */ (stateOf ?? inTable);
    return claim(dir, name, pid, ps, at, undefined, begun, undefined, state);
  };

  it("one wrapper holds it; a second gets the holder's pid until it is released", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 100: "2026-12-03T19:07:24Z", 200: "2026-12-03T19:08:06Z" });
    expect(claimPending(dir, "coordinator", 100, ps, now)).toEqual({ ok: true });
    expect(readPending(dir, "coordinator")).toEqual({ pid: 100, started: "2026-12-03T19:07:24.000Z" });
    expect(pendingPid(dir, "coordinator", ps, now)).toBe(100);
    expect(claimPending(dir, "coordinator", 200, ps, now)).toEqual({ held: 100 });
    // Its own claim again is fine; another's release leaves it.
    expect(claimPending(dir, "coordinator", 100, ps, now)).toEqual({ ok: true });
    expect(releasePending(dir, "coordinator", 200)).toBe(false);
    expect(releasePending(dir, "coordinator", 100)).toBe(true);
    expect(pendingPid(dir, "coordinator", ps, now)).toBeNull();
    expect(claimPending(dir, "coordinator", 200, ps, now)).toEqual({ ok: true });
  });

  it("takes over a dead wrapper's claim, or one whose pid another process reuses", () => {
    const dir = testTempDir("sessions-claim-");
    expect(claimPending(dir, "prd-t", 100, procs({ 100: "2026-12-03T19:00:00Z" }), now)).toEqual({
      ok: true,
    });
    expect(claimPending(dir, "prd-t", 200, procs({ 200: "2026-12-03T19:05:00Z" }), now)).toEqual({
      ok: true,
    });
    expect(readPending(dir, "prd-t")?.pid).toBe(200);
    const reused = procs({ 200: "2026-12-03T19:09:00Z", 300: "2026-12-03T19:09:30Z" });
    expect(pendingPid(dir, "prd-t", reused, now)).toBeNull();
    expect(claimPending(dir, "prd-t", 300, reused, now)).toEqual({ ok: true });
  });

  it("is never taken from a holder ps couldn't read (RISA-5723)", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 100: "2026-12-03T19:00:00Z" });
    expect(claimPending(dir, "prd-hold", 100, ps, now)).toEqual({ ok: true });
    const take = (/** @type {any} */ state) =>
      claimPending(dir, "prd-hold", 200, () => null, now, { stateOf: () => state });
    expect(take({ state: "unknown", cause: "ps failed" })).toEqual({ held: 100 });
    const proc = { startedMs: Date.parse("2026-12-03T19:00:00Z") };
    expect(take({ state: "running", proc })).toEqual({ held: 100 });
    expect(take({ state: "gone" })).toEqual({ ok: true });
  });

  it("replaces a dead claim under the takeover guard, dropping a guard whose holder is gone", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 300: "2026-12-03T19:09:00Z" });
    writeFileSync(join(dir, "prd-t.pending"), JSON.stringify({ pid: 100, started: "2026-12-03T19:00:00Z" }));
    writeFileSync(
      join(dir, "prd-t.pending.takeover"),
      JSON.stringify({ pid: 200, started: "2026-12-03T19:01:00Z" }),
    );
    expect(claimPending(dir, "prd-t", 300, ps, now)).toEqual({ ok: true });
    expect(readPending(dir, "prd-t")?.pid).toBe(300);
    expect(existsSync(join(dir, "prd-t.pending.takeover"))).toBe(false);
  });

  it("refuses a wrapper whose name's live session started after it began; one already running when it began is no bar", () => {
    const dir = testTempDir("sessions-claim-");
    // Both wrappers stalled before the claim; the other got through first and exec'd its claude (pid 300).
    writeRecord(dir, "coordinator", { pid: 300, started: "2026-12-03T19:15:28Z" });
    const ps = procs({ 200: "2026-12-03T19:08:06Z", 300: "2026-12-03T19:15:28Z" });
    expect(claimPending(dir, "coordinator", 200, ps, Date.parse("2026-12-03T19:15:29Z"))).toEqual({
      held: 300,
    });
    // Refused with the claim taken: the claim goes again.
    expect(readPending(dir, "coordinator")).toBeNull();
    // A session that was already running when this wrapper began (a second start by hand) isn't refused.
    const later = procs({ 400: "2026-12-03T19:16:00Z", 300: "2026-12-03T19:15:28Z" });
    expect(claimPending(dir, "coordinator", 400, later, Date.parse("2026-12-03T19:16:01Z"))).toEqual({
      ok: true,
    });
  });

  it("with the wrapper's own begin in ms, refuses a session started under a second after it (RISA-1973)", () => {
    const dir = testTempDir("sessions-claim-");
    writeRecord(dir, "coordinator", { pid: 300, started: "2026-12-03T19:15:28.700Z" });
    // ps reads both to the second, rounded late: without the begin, 200 would pass.
    const ps = procs({ 200: "2026-12-03T19:15:29Z", 300: "2026-12-03T19:15:29Z" });
    const at = Date.parse("2026-12-03T19:15:30Z");
    const begun = (/** @type {string} */ iso) => Date.parse(`2026-12-03T${iso}Z`);
    expect(claimPending(dir, "coordinator", 200, ps, at, { begun: begun("19:15:28.200") })).toEqual({
      held: 300,
    });
    expect(readPending(dir, "coordinator")).toBeNull();
    // The record began before this wrapper did: no bar.
    expect(claimPending(dir, "coordinator", 200, ps, at, { begun: begun("19:15:28.900") })).toEqual({
      ok: true,
    });
  });

  it("reads a record's or claim's start to the ms as live as its seconds form", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 100: "2026-12-03T19:07:25Z" });
    for (const started of ["2026-12-03T19:07:24.613Z", "2026-12-03T19:07:24Z"]) {
      expect(isLive({ pid: 100, started }, ps(100), now)).toBe(true);
      writeFileSync(join(dir, "coordinator.pending"), JSON.stringify({ pid: 100, started }));
      expect(pendingPid(dir, "coordinator", ps, now)).toBe(100);
    }
  });
});

describe("a start held for the removal of its worktree (RISA-5882)", () => {
  /** A process that runs, as a record names it, up since before this file's own process where OLD. */
  const up = (old = false) => {
    const { pid } = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    const started = new Date(Date.now() - (old ? 50_000 : 0)).toISOString();
    return { pid: Number(pid), started };
  };
  const judgedAs = (/** @type {{ pid: number, started: string }} */ r) => ({
    process: processIdOf(r),
    pid: r.pid,
  });
  /** A holder that began just now, as an rm does: a record from before it is no late start to it. */
  const holder = () => Number(spawnGroup("sleep", ["600"], { stdio: "ignore" }).pid);

  it("is held beside the session that was judged, and refused, let go, where another took its name, however old", () => {
    const dir = testTempDir("sessions-hold-");
    const [was, other] = [up(true), up(true)];
    const rm = holder();
    writeRecord(dir, "prd-t", was);
    expect(holdStart(dir, "prd-t", rm, { judged: judgedAs(was) })).toEqual({ live: true });
    expect(pendingPid(dir, "prd-t")).toBe(rm);
    letGoStart(dir, "prd-t", rm);
    writeRecord(dir, "prd-t", other);
    for (const judged of [judgedAs(was), null]) {
      const got = holdStart(dir, "prd-t", rm, { judged });
      expect(got).toEqual({ why: `prd-t has another session since (pid ${other.pid})` });
      expect(readPending(dir, "prd-t")).toBeNull();
    }
    // Judged under a pid its program's service has moved it from.
    const moved = { ...judgedAs(other), pid: was.pid };
    expect(holdStart(dir, "prd-t", rm, { judged: moved })).toHaveProperty("why");
  });

  it("is refused while the judged one is being rotated, and beside one that came up as the holder began", () => {
    const dir = testTempDir("sessions-hold-");
    const was = up(true);
    const rm = holder();
    writeRecord(dir, "prd-t", { ...was, rotating: "true", rotatingAt: new Date().toISOString() });
    expect(holdStart(dir, "prd-t", rm, { judged: judgedAs(was) })).toEqual({ why: "prd-t is being rotated" });
    writeRecord(dir, "prd-u", up());
    expect(holdStart(dir, "prd-u", rm)).toHaveProperty("why");
    expect([readPending(dir, "prd-t"), readPending(dir, "prd-u")]).toEqual([null, null]);
  });

  it("is handed over by the caller that holds it, no other's, and given back to it while it runs", () => {
    const dir = testTempDir("sessions-hold-");
    const [close, rm, stranger] = [holder(), holder(), holder()];
    expect(claim(dir, "prd-t", close)).toEqual({ ok: true });
    expect(holdStart(dir, "prd-t", rm)).toHaveProperty("why");
    expect(holdStart(dir, "prd-t", rm, { from: stranger })).toHaveProperty("why");
    expect(holdStart(dir, "prd-t", rm, { from: close })).toEqual({ live: false });
    expect(pendingPid(dir, "prd-t")).toBe(rm);
    // Its caller's own release takes nothing from it.
    expect(releasePending(dir, "prd-t", close)).toBe(false);
    letGoStart(dir, "prd-t", rm, close);
    expect(pendingPid(dir, "prd-t")).toBe(close);
    expect(holdStart(dir, "prd-t", rm, { from: close })).toEqual({ live: false });
    process.kill(close, "SIGKILL");
    const until = Date.now() + 10_000;
    while (processOf(close) && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    letGoStart(dir, "prd-t", rm, close);
    expect(readPending(dir, "prd-t")).toBeNull();
  });
});
