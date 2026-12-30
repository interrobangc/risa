// The resume's acts (step-resume.ts) on a fake door: no folder, no process. Its decision is
// resume-decision.test.mjs's, its landing journals resume-journal.test.mjs's.
import { describe, expect, it } from "vitest";
import { DRAIN_SESSION } from "./step-end.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnResume, actsHere, claimResumes, nothingResumed } from "./step-resume.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const claim = { at: NOW, since: NOW - 1000, pid: 41, error: "limited" };
const open = /** @type {const} */ ({ type: "open", session: "prd-a", worktree: "a", why: "reset" });
const end = /** @type {const} */ ({ type: "end", session: "prd-b", pid: 42, why: "live" });
const kill = /** @type {const} */ ({ type: "kill", session: "prd-b", pid: 42, why: "ignored" });

/** @param {any} decision @param {{ claimed?: Record<string, any>, answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const claims = (decision, { claimed = {}, answers = {} } = {}) => {
  const fake = fakeDoor(answers, /** @type {any} */ ({ resume: { claimed: structuredClone(claimed) } }));
  /** @type {string[]} */ const lines = [];
  claimResumes({ ...nothingResumed().decision, ...decision }, fake.door, (l) => lines.push(l));
  return { lines, calls: fake.calls, claimed: /** @type {any} */ (fake.state.resume).claimed };
};
/** @param {any[]} acts @param {{ headless?: string[], answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const acted = (acts, { headless = [], answers = {} } = {}) => {
  const claimed = { "prd-a": { ...claim }, "prd-b": { ...claim } };
  const fake = fakeDoor(answers, /** @type {any} */ ({ resume: { claimed } }));
  /** @type {string[]} */ const lines = [];
  const did = actOnResume(acts, { now: NOW, headless: new Set(headless) }, fake.door, (l) => lines.push(l));
  return { did, lines, calls: fake.calls, claimed: /** @type {any} */ (fake.state.resume).claimed };
};

describe("the resume's claims", () => {
  it("writes the claims and drops, then clears each claimed session's mark and each spent one", () => {
    const { calls, claimed } = claims(
      { claim: [{ session: "prd-a", claim }], drop: [{ session: "prd-c", why: "gone" }], clear: ["prd-d"] },
      { claimed: { "prd-c": claim } },
    );
    expect(claimed).toEqual({ "prd-a": claim });
    expect(calls).toEqual([
      ["clearStalled", "prd-a"],
      ["clearStalled", "prd-d"],
    ]);
  });

  it("clears a lead's mark only once it was told (RISA-1427)", () => {
    const wake = ["lead-tides"];
    expect(claims({ wake }).calls).toEqual([
      ["mail", expect.any(String), "lead-tides"],
      ["clearStalled", "lead-tides"],
    ]);
    const failed = claims({ wake }, { answers: { mail: "the hub is down" } });
    expect(failed.calls.map(([name]) => name)).not.toContain("clearStalled");
    expect(failed.lines.join()).toContain("the hub is down");
  });

  it("reports the sessions opened by hand, and keeps their marks when it couldn't", () => {
    const report = { sessions: ["prd-e"], text: "by hand" };
    const filed = claims({ report });
    expect(filed.calls).toEqual([
      ["report", { topic: "dispatch", text: "by hand", session: DRAIN_SESSION }],
      ["clearStalled", "prd-e"],
    ]);
    const failed = claims({ report }, { answers: { report: "the hub is down" } });
    expect(failed.calls.map(([name]) => name)).toEqual(["report"]);
    expect(failed.lines).toEqual(["resume: filing the report failed: the hub is down"]);
  });

  it("notes a dead landing journal once its report is filed", () => {
    const journal = { branch: "prd/a", started: "t" };
    const reports = [{ session: "prd-a", text: "land it", journal }];
    expect(claims({ reports }, { claimed: { "prd-a": claim } }).claimed["prd-a"].journalReported).toEqual(
      journal,
    );
    const answers = { report: "the hub is down" };
    const failed = claims({ reports }, { claimed: { "prd-a": claim }, answers });
    expect(failed.claimed["prd-a"]).toEqual(claim);
  });
});

describe("the resume's acts", () => {
  it("wakes a session and drops its claim; one that didn't start keeps it", () => {
    const woken = acted([open]);
    expect([woken.did, woken.calls]).toEqual([true, [["wake", "a"]]]);
    expect(Object.keys(woken.claimed)).toEqual(["prd-b"]);
    const not = acted([open], { answers: { outcome: { ok: false, said: "no conversation" } } });
    expect(Object.keys(not.claimed)).toEqual(["prd-a", "prd-b"]);
    expect(not.lines.join()).toContain("no conversation");
  });

  it("ends a live one and stamps when, then kills it, a headless one by its own stop", () => {
    const ended = acted([end], { headless: ["prd-b"] });
    expect(ended.calls).toEqual([["end", { name: "prd-b", pid: 42, headless: true, signal: "SIGTERM" }]]);
    expect(ended.claimed["prd-b"]).toEqual({ ...claim, termPid: 42, termAt: NOW });
    const killed = acted([kill]);
    expect(killed.calls).toEqual([["end", { name: "prd-b", pid: 42, headless: false, signal: "SIGKILL" }]]);
    expect(killed.claimed["prd-b"]).toEqual(claim);
  });

  it("runs every act with work on, and with work off only the wake the tick took (a claimed lane's)", () => {
    expect(actsHere([end, open], null, null)).toEqual([end, open]);
    expect(actsHere([end, open], "work is off here", "prd-a")).toEqual([open]);
    expect(actsHere([end, open], "work is off here", null)).toEqual([]);
    expect(acted([]).did).toBe(false);
  });
});
