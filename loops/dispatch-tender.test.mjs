// The tender's keep-alive (queue-tender): dispatch/keep-alive.mjs keptKinds and the decision for
// the `tender` kind, and dispatch.mjs's tick on dispatch-fixture.mjs's throwaway repo:
// the open through the stub opener, RISA_TENDER=off, and a stall question held for a
// live tender.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HELPER_SESSION } from "./dispatch.mjs";
import { STUCK_SESSION } from "./dispatch/dispatch-stuck.ts";
import { KEPT_KINDS, keepAliveDecision, keptKinds } from "./dispatch/keep-alive.mjs";
import { loops, sessions, asks, openCalls, ok, T0, askFile, useDispatchRepo } from "./dispatch-fixture.mjs";

useDispatchRepo();

const NOW = Date.parse("2026-11-29T12:00:00Z");

describe("keptKinds", () => {
  it("keeps the tender beside the others unless RISA_TENDER is off", () => {
    expect(keptKinds({})).toEqual([...KEPT_KINDS, "tender"]);
    expect(keptKinds({ RISA_TENDER: "on" })).toContain("tender");
    expect(keptKinds({ RISA_TENDER: "off" })).toEqual(KEPT_KINDS);
    expect(keptKinds({ RISA_TENDER: "off" })).not.toContain("tender");
  });
});

describe("keepAliveDecision for the tender", () => {
  const tender = (/** @type {Record<string, any>} */ facts = {}) =>
    keepAliveDecision({ kinds: keptKinds({}), processes: [], now: NOW, ...facts }).find(
      (d) => d.kind === "tender",
    );

  it("opens it with no live tender record", () => {
    expect(tender()).toEqual({ kind: "tender", action: "open", why: "no live tender session", deaths: 0 });
  });

  it("does nothing with a live one, by its record or its Remote Control process", () => {
    expect(tender({ sessions: [{ name: "tender", live: true }] })).toMatchObject({
      action: "none",
      why: "live",
    });
    expect(tender({ processes: ["claude --model sonnet --remote-control tender You are"] })).toMatchObject({
      action: "none",
      why: "live, opened by hand",
    });
  });

  it("opens nothing with the work switch off", () => {
    expect(tender({ work: { on: false, why: "work is off for this repo" } })).toMatchObject({
      action: "none",
      why: expect.stringContaining("the work switch is off"),
    });
  });

  it("is no kind at all under RISA_TENDER=off", () => {
    const ds = keepAliveDecision({ kinds: keptKinds({ RISA_TENDER: "off" }), processes: [], now: NOW });
    expect(ds.map((d) => d.kind)).toEqual(KEPT_KINDS);
  });
});

describe("the tender's keep-alive tick", () => {
  const on = { RISA_KEEP_SESSIONS: "on" };
  const tenderOpens = () => openCalls().filter((c) => c[0] === "tender");

  it("opens `open-session.sh tender` once, as a managed tender record", () => {
    expect(ok(["--once"], on)).toContain("keep-alive tender: open (no live tender session)");
    expect(tenderOpens()).toEqual([["tender", "--background"]]);
    ok(["--once"], on);
    expect(tenderOpens()).toHaveLength(1);
  });

  it("opens none under RISA_TENDER=off", () => {
    const out = ok(["--once"], { ...on, RISA_TENDER: "off" });
    expect(out).not.toContain("keep-alive tender");
    expect(tenderOpens()).toEqual([]);
    expect(existsSync(join(sessions, "tender.json"))).toBe(false);
  });

  it("--dry-run says it would open and opens nothing", () => {
    expect(ok(["--dry-run"], on)).toContain("keep-alive tender: would open (no live tender session)");
    expect(tenderOpens()).toEqual([]);
    expect(existsSync(join(sessions, "tender.json"))).toBe(false);
  });
});

describe("a stall question while a tender is live", () => {
  let procs = /** @type {import("node:child_process").ChildProcess[]} */ ([]);
  afterEach(() => {
    for (const c of procs)
      try {
        process.kill(-(/** @type {number} */ (c.pid)), "SIGKILL");
      } catch {
        /* gone */
      }
    procs = [];
    rmSync(join(loops, ".heartbeat"), { recursive: true, force: true });
  });

  it('logs "held for the tender" and starts no helper', () => {
    mkdirSync(sessions, { recursive: true });
    // A live tender: this test's own process, started when it did (sessions.mjs isLive).
    writeFileSync(
      join(sessions, "tender.json"),
      JSON.stringify({
        kind: "tender",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
    // A managed, run-through orchestrator whose last turn was 40 minutes ago.
    const child = spawn("bash", ["-c", "while :; do sleep 1; done"], { detached: true, stdio: "ignore" });
    procs.push(child);
    writeFileSync(
      join(sessions, "prd-x.json"),
      JSON.stringify({
        pid: child.pid,
        kind: "prd",
        topic: "x",
        managed: true,
        auto: true,
        started: new Date().toISOString(),
      }),
    );
    const last = new Date((T0 - 40 * 60) * 1000).toISOString();
    mkdirSync(join(loops, ".heartbeat", "prd-x"), { recursive: true });
    writeFileSync(
      join(loops, ".heartbeat", "prd-x", "session.json"),
      JSON.stringify({
        session: "prd-x",
        pid: child.pid,
        agent: null,
        lastStart: last,
        lastEnd: last,
        stoppedAt: null,
        running: {},
      }),
    );
    const out = ok();
    expect(out).toContain("stuck: prd-x asked (");
    expect(out).toContain(`${HELPER_SESSION}: none started: held for the tender`);
    expect(openCalls().filter((c) => c.includes(HELPER_SESSION))).toEqual([]);
    const [a] = readdirSync(asks)
      .map((f) => askFile(f.replace(/\.json$/, "")))
      .filter((x) => x.session === STUCK_SESSION);
    expect(a).toMatchObject({ kind: "question", for: "tender", push: "go-between" });
  });
});
