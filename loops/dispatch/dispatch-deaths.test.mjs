// The dispatcher's deaths and the reopen ask, its defaults on silence, and the
// pickup: dispatch.mjs on dispatch-fixture.mjs's throwaway repo.
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, getAsk } from "../attention/door.ts";
import { HELPER_SESSION, REOPEN_RESET_MS } from "../dispatch.mjs";
import { REOPEN_OPTIONS } from "../scheduling/pick-facts.ts";
import {
  git,
  main,
  loops,
  sessions,
  asks,
  env,
  scripts,
  calls,
  openCalls,
  helperStarts,
  ok,
  dstate,
  logText,
  setRows,
  setClock,
  T0,
  deadRecord,
  worktree,
  answer,
  askFile,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

const updateReopens = (reopens) => {
  const s = dstate();
  writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ ...s, reopens }));
};

describe("deaths and the reopen ask", () => {
  const dying = () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
  };
  /** Two reopens already counted, written directly: the first test counts them tick by tick (RISA-1262). */
  const reopenedTwice = () => {
    dying();
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ reopens: { "prd-a": 2 } }));
  };
  /** Where the first test leaves it (two reopens, ask a1 open), written directly. */
  const asked = () => {
    dying();
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ reopens: { "prd-a": 2 }, asked: { "prd-a": { id: "a1", topic: "a" } } }),
    );
    createAsk(asks, {
      kind: "question",
      topic: "a",
      session: "dispatch",
      text: "prd-a died again after 2 reopens",
      options: REOPEN_OPTIONS,
      now: T0 * 1000,
    });
  };

  it("the third death files one ask and pushes it, with no fourth reopen", () => {
    dying();
    ok();
    ok();
    expect(openCalls()).toEqual([["a"], ["a"]]);
    const out = ok();
    expect(out).toContain("ask prd-a: prd-a died again after 2 reopens");
    expect(out).toContain("filed ask a1");
    const ask = askFile("a1");
    expect(ask).toMatchObject({ kind: "question", topic: "a", session: "dispatch" });
    expect(ask.options).toEqual(REOPEN_OPTIONS);
    // The helper starts in the background (the stub claude's --bg launch), not through the opener.
    expect(openCalls()).toHaveLength(2);
    const [helper] = helperStarts();
    expect(helper[helper.indexOf("--model") + 1]).toBe("haiku");
    expect(helper[helper.indexOf("--remote-control") + 1]).toBe(HELPER_SESSION);
    expect(helper.at(-1)).toContain("a: prd-a (a) died again after 2 reopens");
    expect(dstate().asked).toEqual({ "prd-a": { id: "a1", topic: "a" } });
    // While it's open: no fourth reopen and no second ask.
    expect(ok()).toContain("a: its orchestrator died after 2 reopens; waits on ask a1");
    expect(openCalls()).toHaveLength(2);
    expect(helperStarts()).toHaveLength(1);
    expect(readdirSync(asks).filter((f) => f.endsWith(".json"))).toEqual(["a1.json"]);
  });

  // From where the test above leaves it (two reopens, ask a1 open), written directly:
  // its ticks again would double this one's time under load (RISA-1262).
  it("each answer to the ask is acted on: reopen again, then hold the topic", () => {
    asked();

    // "reopen again": the count resets, and it reopens on that tick.
    answer("a1", "1");
    const again = ok();
    expect(again).toContain('ask a1 answered "reopen again": prd-a may be reopened again');
    expect(again).toContain("reopen prd-a: prd-a died (reopen 1 of 2)");
    expect(dstate()).toMatchObject({ reopens: { "prd-a": 1 }, asked: {} });

    // Two more deaths, a new ask; "hold the topic" flags the row and nothing reopens.
    ok();
    expect(ok()).toContain("filed ask a2");
    answer("a2", "hold the topic");
    const held = ok();
    expect(held).toContain('ask a2 answered "hold the topic": a flagged hold');
    expect(calls("backlog")).toEqual(["prd set a flags+=hold"]);
    expect(held).toContain("a: on hold; its orchestrator isn't live (not reopened)");
    // Two reopens, and the helper's background start for a2.
    expect(openCalls()).toHaveLength(2);
    expect(helperStarts()).toHaveLength(1);
    expect(ok()).not.toContain("filed ask");
  });

  it("a helper that can't start changes nothing", () => {
    reopenedTwice();
    const out = ok(["--once"], { STUB_BG_FAIL: HELPER_SESSION });
    expect(out).toContain("filed ask a1");
    expect(out).toContain(`${HELPER_SESSION} didn't start (ignored)`);
    expect(dstate().asked).toEqual({ "prd-a": { id: "a1", topic: "a" } });
    expect(ok()).toContain("waits on ask a1");
  });

  it("forgets the count once the session has stayed live, or its worktree is gone", async () => {
    worktree("a", "prd/a");
    setRows([{ topic: "a", state: "running" }]);
    deadRecord("prd-a");
    ok();
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
    // A live session (a sleep standing in) started over REOPEN_RESET_MS ago by the clock.
    const live = spawn("sleep", ["30"]);
    try {
      writeFileSync(
        join(sessions, "prd-a.json"),
        JSON.stringify({ pid: live.pid, started: new Date().toISOString(), managed: true }),
      );
      setClock(Math.ceil((Date.now() + REOPEN_RESET_MS) / 1000));
      ok();
      expect(dstate().reopens).toEqual({});
    } finally {
      live.kill();
    }
    // Its worktree gone, a count is stale.
    git(main, "worktree", "remove", "--force", join(loops, "a"));
    updateReopens({ "prd-a": 1, "prd-gone": 2 });
    ok();
    expect(dstate().reopens).toEqual({});
  });

  it("a failed hold write keeps the answer and the count, skips the topic, and is retried next tick", () => {
    asked();
    answer("a1", "hold the topic");
    const failed = ok(["--once"], { STUB_BACKLOG_FAIL: "1" });
    expect(failed).toContain(
      'ask a1 answered "hold the topic", but flagging a hold failed (retried next tick)',
    );
    expect(failed).toContain("registry locked");
    expect(failed).toContain("a: its orchestrator died after 2 reopens; waits on ask a1");
    expect(failed).not.toContain("filed ask");
    expect(dstate()).toMatchObject({ reopens: { "prd-a": 2 }, asked: { "prd-a": { id: "a1", topic: "a" } } });
    // Nothing opened on the failed tick.
    expect(openCalls()).toEqual([]);

    const held = ok();
    expect(held).toContain('ask a1 answered "hold the topic": a flagged hold');
    expect(calls("backlog")).toEqual(["prd set a flags+=hold", "prd set a flags+=hold"]);
    expect(held).toContain("a: on hold; its orchestrator isn't live (not reopened)");
    expect(dstate()).toMatchObject({ reopens: {}, asked: {} });
    expect(openCalls()).toEqual([]);
  });

  // RISA-1571: rm marks the record (removing) before its teardown; a session that ended with its
  // worktree still there was closed on purpose, not a death.
  it("a session ended through rm (its record marked removing, the worktree still there) is never reopened or asked about; one dead without it is", () => {
    worktree("a", "prd/a");
    worktree("b", "prd/b");
    deadRecord("prd-a", { removing: "2026-01-01T00:59:00Z" });
    deadRecord("prd-b");
    setRows([
      { topic: "a", state: "running" },
      { topic: "b", state: "running" },
    ]);
    const first = ok();
    expect(first).toMatch(
      /a: its orchestrator ended through .* rm, its worktree left: not reopened \(.* rm a finishes it\)/,
    );
    expect(first).toContain("reopen prd-b: prd-b died (reopen 1 of 2)");
    expect(openCalls()).toEqual([["b"]]);
    // Its second reopen, written.
    updateReopens({ "prd-b": 2 });
    const second = ok();
    expect(second).toContain("filed ask a1");
    expect(second).toMatch(/a: its orchestrator ended through .* rm/);
    expect(openCalls()).toEqual([["b"]]);
    expect(askFile("a1")).toMatchObject({ topic: "b" });
    expect(readdirSync(asks).filter((f) => f.endsWith(".json"))).toEqual(["a1.json"]);
    expect(dstate().reopens).toEqual({ "prd-b": 2 });
  });
  // RISA-3188: a standing orchestrator that ended itself with nothing sliceable was counted as a death.
  it("a self-ended standing orchestrator is neither reopened nor counted until a new item; a crash is both", () => {
    worktree("fx", "prd/fx");
    worktree("fy", "prd/fy");
    deadRecord("prd-fx", { selfEnded: "2026-01-01T00:59:00Z" });
    deadRecord("prd-fy");
    const standing = (topic, ids) => ({
      topic,
      state: "running",
      flags: ["standing"],
      waiting: ids.length,
      waitingIds: ids,
    });
    setRows([standing("fx", ["X-1"]), standing("fy", ["Y-1"])]);
    expect(ok()).toMatch(/fx: its orchestrator ended itself with nothing sliceable/);
    expect(openCalls().map(([wt]) => wt)).toEqual(["fy"]);
    expect(dstate().reopens).toEqual({ "prd-fy": 1 });
    expect(dstate().selfEnds).toEqual({
      "prd-fx": { at: "2026-01-01T00:59:00Z", items: ["X-1"], by: [], waited: [] },
    });
    // New items to the wave minimum are sliceable work: the usual reopen, counted.
    setRows([standing("fx", ["X-1", "X-2", "X-3"]), standing("fy", ["Y-1"])]);
    expect(ok()).toContain("reopen prd-fx: prd-fx died (reopen 1 of 2)");
    expect(dstate().reopens).toMatchObject({ "prd-fx": 1 });
    // The reopened one ends itself again, X-2 and X-3 unsliceable, before any tick saw it restarted:
    // a new end, its own snapshot (X-2 in it), so neither reopened nor counted (Codex, PR #807).
    deadRecord("prd-fx", { started: "2026-01-01T02:00:00Z", selfEnded: "2026-01-01T02:05:00Z" });
    expect(ok()).toMatch(/fx: its orchestrator ended itself with nothing sliceable/);
    expect(ok()).not.toContain("reopen prd-fx");
    expect(dstate().reopens).toMatchObject({ "prd-fx": 1 });
    expect(dstate().selfEnds?.["prd-fx"]).toEqual({
      at: "2026-01-01T02:05:00Z",
      items: ["X-1", "X-2", "X-3"],
      by: [],
      waited: [],
    });
  });
});

describe("defaults on silence", () => {
  const defaulting = (topic, session) =>
    createAsk(asks, {
      kind: "question",
      topic,
      session,
      text: "Land now?",
      options: ["yes", "no"],
      recommended: "yes",
      defaults: true,
      now: T0 * 1000,
    });

  it("a tick settles a due ask of a dead session, and its reopened session finds the answer", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    defaulting("a", "prd-a");
    setClock(T0 + 60);
    expect(ok()).not.toContain("defaulted");
    expect(getAsk(asks, "a1").answeredAt).toBe(null);
    setClock(T0 + 31 * 60);
    expect(ok()).toContain('ask a1 (a) defaulted to "yes": no answer came');
    expect(getAsk(asks, "a1")).toMatchObject({ answer: "yes", defaulted: true });
    const waited = execFileSync("node", [scripts("commands/ask-front.ts"), "ask", "--wait", "a1"], {
      env: { ...env, RISA_ASKS_DIR: asks },
      encoding: "utf8",
    });
    expect(waited.split("\n")[0]).toBe("yes");
    expect(waited).toContain("(defaulted: no answer in 30m");
  });

  it("a topic whose only ask was defaulted is started on the same tick; a dry run settles nothing", () => {
    setRows([{ topic: "b", state: "planned" }]);
    defaulting("b", "plan-b");
    setClock(T0 + 31 * 60);
    const dry = ok(["--dry-run"]);
    expect(dry).toContain("has an open question (a1)");
    expect(getAsk(asks, "a1").answeredAt).toBe(null);
    const out = ok();
    expect(out).toContain('ask a1 (b) defaulted to "yes"');
    expect(out).toContain("start b");
  });

  it("files its own reopen question as waiting: it never settles", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    // Two reopens already counted, written directly.
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ reopens: { "prd-a": 2 } }));
    expect(ok()).toContain("filed ask a1");
    expect(askFile("a1")).toMatchObject({ defaults: false, defaultAt: null });
    setClock(T0 + 24 * 3600);
    expect(ok()).toContain("waits on ask a1");
    expect(askFile("a1").answeredAt).toBe(null);
  });
});

describe("the pickup", () => {
  const every = { RISA_PICKUP_EVERY: "300" };
  const pickups = () => calls("prd");

  it("runs dev-sync once a period, not every tick, and says nothing when there was nothing", () => {
    expect(ok(["--once"], every)).not.toContain("pickup");
    expect(pickups()).toEqual(["dev-sync the dispatcher's pickup"]);
    setClock(T0 + 299);
    ok(["--once"], every);
    expect(pickups()).toHaveLength(1);
    setClock(T0 + 300);
    expect(ok(["--once"], { ...every, STUB_PICKUP: "moved" })).toContain(
      "pickup: dev-sync: fast-forwarded dev to abc1234",
    );
    expect(pickups()).toHaveLength(2);
    expect(dstate().lastPickup).toBe((T0 + 300) * 1000);
  });

  it("a refused pickup logs one line and the tick still picks", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], { ...every, STUB_PICKUP: "refused" });
    expect(out).toMatch(/pickup: failed \(exit 1\): dev-sync: .*\(MERGE_HEAD\)/);
    expect(out.match(/pickup/g)).toHaveLength(1);
    expect(out).toContain("start a:");
    expect(calls("new")).toEqual(["prd a"]);
    expect(logText()).toContain("pickup: failed (exit 1)");
    // Not retried on the next tick: once a period, failed or not.
    setClock(T0 + 60);
    ok(["--once"], { ...every, STUB_PICKUP: "refused" });
    expect(pickups()).toHaveLength(1);
  });

  it("runs by default, never paused, off or in a dry run", () => {
    ok(["--once"], { RISA_PICKUP_EVERY: "" });
    expect(pickups()).toHaveLength(1);
    rmSync(join(loops, ".dispatch.json"), { force: true });
    // As --pause leaves the state (the command's own test is pause-command.test.mjs).
    const paused = { at: new Date(T0 * 1000).toISOString(), why: "t" };
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused }));
    expect(ok(["--once"], every)).toContain("paused");
    rmSync(join(loops, ".dispatch.json"), { force: true });
    ok(["--once"]);
    expect(pickups()).toHaveLength(1);
    expect(ok(["--dry-run"], every)).toContain("pickup: would run pnpm prd dev-sync");
    expect(pickups()).toHaveLength(1);
    expect(dstate().lastPickup).toBeUndefined();
  });
});
