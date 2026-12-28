// A status line's and a stop's run in a session's hook (limits.ts), its pid handed in: what each writes, and
// whose limit a stall is. Every reading here is made up; nothing reads or writes the real .loops.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN, NOW, STALE, input, isoAt, sec } from "./limits-fixture.ts";
import {
  clearStalled,
  markStalled,
  mergeReadings,
  readReadings,
  runStatusLine,
  runStopFailure,
  stallHolds,
} from "./limits.ts";
import { tempDir } from "../test-support/test-temp.mjs";

describe("a hook's run, its pid handed in", () => {
  const windows = JSON.stringify(input({ five: [42, NOW + 60 * MIN] }));
  /** A folder's env with SESSION's name, and the calls its pid's finder got. */
  const hook = (pid) => {
    const env = { RISA_USAGE_DIR: tempDir("usage-hook-"), RISA_SESSION_NAME: "prd-a" };
    const asked = [];
    const pidOf = (session, raw) => {
      asked.push([session, raw]);
      return pid;
    };
    return { env, asked, opts: { env, now: NOW, pidOf }, read: () => readReadings(env.RISA_USAGE_DIR) };
  };

  it("writes the reading under the pid it is given, unknown included, asking by name and input", () => {
    for (const pid of [77, null]) {
      const h = hook(pid);
      expect(runStatusLine(windows, h.opts)).toBe("5h 42%");
      expect(h.read()).toMatchObject([{ session: "prd-a", pid, windows: { fiveHour: { percent: 42 } } }]);
      expect(h.asked).toEqual([["prd-a", windows]]);
    }
  });

  it("asks by the input's own id when the env names no session", () => {
    const h = hook(null);
    delete h.env.RISA_SESSION_NAME;
    runStatusLine(windows, h.opts);
    expect(h.asked[0][0]).toBe("0000-fictional");
    expect(h.read().map((r) => r.session)).toEqual(["0000-fictional"]);
  });

  it("writes nothing for an input that isn't the session's, and still gives its text", () => {
    const h = hook(false);
    expect(runStatusLine(windows, h.opts)).toBe("5h 42%");
    expect(runStopFailure(JSON.stringify({ error: "rate_limit" }), h.opts)).toBe(false);
    expect(h.read()).toEqual([]);
  });

  it("marks a stall under the pid on a rate limit, and nothing on another failure", () => {
    const h = hook(77);
    expect(runStopFailure(JSON.stringify({ error: "server_error" }), h.opts)).toBe(false);
    expect(h.read()).toEqual([]);
    expect(runStopFailure(JSON.stringify({ error: "rate_limit" }), h.opts)).toBe(true);
    expect(h.read()[0].stalled).toMatchObject({ error: "rate_limit", pid: 77 });
  });

  /** What Claude Code 2.1.358 showed at a model's own limit, the account's week at 62% (RISA-5303). */
  const modelLimit = (family, resets = "resets 4am (America/New_York)") =>
    JSON.stringify({
      error: "rate_limit",
      last_assistant_message: `You've hit your ${family} limit · ${resets}. /model to switch models.`,
    });
  const week = NOW + 26 * 60 * MIN;

  it("holds only the session that met one model's own limit, until the reset it names, and the account goes on (RISA-5303, RISA-5622)", () => {
    const h = hook(77);
    runStatusLine(JSON.stringify(input({ five: [90, NOW + 60 * MIN], week: [62, week] })), h.opts);
    expect(runStopFailure(modelLimit("Fable"), h.opts)).toBe(true);
    // The message's own, not the account's week, which ends hours later.
    expect(h.read()[0].stalled).toMatchObject({ model: "fable", resetsAt: "2026-11-23T09:00:00.000Z" });
    expect(stallHolds(h.read()[0].stalled, NOW)).toBe(true);
    const u = mergeReadings(h.read(), { now: NOW, staleMs: STALE });
    expect(u).toMatchObject({ stalled: [], modelStalled: [{ session: "prd-a", model: "fable" }] });
    expect(u.resetsAt).toBe(NOW + 60 * MIN);
    // Its file as an older release reads it (`stalled` alone): no limit of the account's (RISA-5303).
    const filed = JSON.parse(readFileSync(join(h.opts.env.RISA_USAGE_DIR, "prd-a.json"), "utf8"));
    expect([filed.stalled, filed.modelStall.model]).toEqual([undefined, "fable"]);
    clearStalled(h.opts.env.RISA_USAGE_DIR, "prd-a");
    expect(h.read()[0].stalled).toBeUndefined();
  });

  it("takes a model's own reset over a time in the failure's details, which counts when its text can't be read", () => {
    const retry = NOW + 60 * MIN;
    const reset = (/** @type {string} */ resets) => {
      const h = hook(77);
      const said = { ...JSON.parse(modelLimit("Fable", resets)), error_details: `retry after ${sec(retry)}` };
      runStopFailure(JSON.stringify(said), h.opts);
      return h.read()[0].stalled.resetsAt;
    };
    expect(reset("resets 4am (America/New_York)")).toBe("2026-11-23T09:00:00.000Z");
    expect(reset("resets soon")).toBe(isoAt(retry));
  });

  it("takes the account's week for a model's limit whose reset can't be read, and never its text for the account's", () => {
    const reset = (/** @type {string} */ said) => {
      const h = hook(77);
      runStatusLine(JSON.stringify(input({ five: [90, NOW + 60 * MIN], week: [62, week] })), h.opts);
      runStopFailure(said, h.opts);
      return h.read()[0].stalled.resetsAt;
    };
    expect(reset(modelLimit("Fable", "resets soon"))).toBe(isoAt(week));
    expect(reset(modelLimit("weekly"))).toBe(isoAt(NOW + 60 * MIN));
  });

  it("takes a limit of the account's, or one it doesn't know, for the whole account's", () => {
    for (const what of ["session", "weekly", "Saga"]) {
      const h = hook(77);
      runStopFailure(modelLimit(what), h.opts);
      expect(h.read()[0].stalled.model, what).toBeUndefined();
      expect(mergeReadings(h.read(), { now: NOW, staleMs: STALE }).stalled, what).toHaveLength(1);
    }
  });

  it("reads a model's limit in its other wording, and none in a rate limit that names no model", () => {
    const said = (text) => {
      const h = hook(77);
      runStopFailure(JSON.stringify({ error: "rate_limit", last_assistant_message: text }), h.opts);
      return h.read()[0].stalled.model;
    };
    expect(said("Fable limit reached · continuing on Fable 5.1 uses usage credits")).toBe("fable");
    expect(said("API Error: Rate limit reached")).toBeUndefined();
  });

  it("keeps the account's own limit, never a model's, of an account its session left", () => {
    const h = hook(77);
    const mark = (over) =>
      markStalled(h.opts.env.RISA_USAGE_DIR, "prd-a", { pid: 77, now: NOW, resetsAt: week, ...over });
    mark({});
    mark({ account: "/acct/other", model: "fable" });
    mark({ model: "fable" });
    mark({ account: "/acct/other", model: "fable" });
    const [{ left }] = h.read();
    expect(left.map((l) => [l.account ?? null, l.stalled?.model])).toEqual([[null, undefined]]);
    expect(left[0].stalled).toMatchObject({ error: "rate_limit" });
  });

  it("ends a model's stall once its session runs on another, and no sooner", () => {
    const h = hook(77);
    runStopFailure(modelLimit("Fable"), h.opts);
    const on = (/** @type {string} */ id) =>
      runStatusLine(JSON.stringify({ ...input({ five: [42, NOW + 60 * MIN] }), model: { id } }), h.opts);
    for (const id of ["claude-fable-5-2", "a-gateway-name", "claude-octopus"]) {
      on(id);
      expect(h.read()[0].stalled, id).toMatchObject({ model: "fable" });
    }
    on("claude-opus-5-6");
    expect(h.read()[0].stalled).toBeUndefined();
  });
});
