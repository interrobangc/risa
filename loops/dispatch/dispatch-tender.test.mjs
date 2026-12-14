// The tender's keep-alive (queue-tender): dispatch/keep-alive.mjs keptKinds and the decision for
// the `tender` kind, and dispatch.mjs's tick on dispatch-fixture.mjs's throwaway repo:
// the open through the stub opener, RISA_TENDER=off, and a stall question held for a
// live tender; and the tender's own wait on the user (tender-wait-step.ts, RISA-2530), alone
// and in the tick.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HELPER_SESSION } from "../dispatch.mjs";
import { STUCK_SESSION } from "./dispatch-stuck.ts";
import { KEPT_KINDS, keepAliveDecision, keptKinds } from "./keep-alive.mjs";
import { KEEP_SESSION } from "./dispatch-pick.mjs";
import { pathsOf, readState } from "./state.ts";
import { tenderWaitStep } from "./tender-wait-step.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  loops,
  sessions,
  asks,
  env,
  main,
  openCalls,
  ok,
  T0,
  askFile,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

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

/** A live record for SESSION in DIR: this test's own process, started when it did. */
const liveRecord = (/** @type {string} */ dir, session = "tender", extra = {}) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${session}.json`),
    JSON.stringify({
      kind: session,
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      ...extra,
    }),
  );
};
/** SESSION's heartbeat beside sessions folder DIR, waiting since WAITINGAT (null: not waiting). */
const heartbeat = (/** @type {string} */ dir, /** @type {string | null} */ waitingAt, session = "tender") => {
  const hb = join(dir, "..", ".heartbeat", session);
  mkdirSync(hb, { recursive: true });
  writeFileSync(
    join(hb, "session.json"),
    JSON.stringify({ session, pid: process.pid, agent: null, running: {}, waitingAt }),
  );
};
/** The report asks filed in folder DIR. */
const reports = (/** @type {string} */ dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
        .filter((a) => a.session === KEEP_SESSION)
    : [];

describe("tenderWaitStep", () => {
  const at = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
  /** Paths in a fresh folder of its own: sessions, heartbeats, state and asks. */
  const fresh = () => {
    const d = testTempDir("tender-wait-");
    return {
      ...pathsOf(main, env),
      sessions: join(d, ".sessions"),
      state: join(d, "state.json"),
      asks: join(d, ".asks"),
    };
  };
  const step = (/** @type {any} */ p, dryRun = false) => {
    /** @type {string[]} */
    const lines = [];
    const filed = tenderWaitStep(p, { dryRun, env, out: (l) => lines.push(l), now: NOW });
    return { filed, lines };
  };

  it("reports a tender waiting 6 minutes once, and again for a new waitingAt", () => {
    const p = fresh();
    liveRecord(p.sessions);
    heartbeat(p.sessions, at(6));
    expect(step(p).filed).toBe(true);
    const [r] = reports(p.asks);
    expect(reports(p.asks)).toHaveLength(1);
    expect(r.text).toContain("tender");
    expect(r.text).toContain("11:54 UTC");
    expect(readState(p.state).tenderWaitReported).toBe(at(6));
    expect(step(p).filed).toBe(false);
    expect(reports(p.asks)).toHaveLength(1);
    heartbeat(p.sessions, at(5.5));
    expect(step(p).filed).toBe(true);
    expect(reports(p.asks)).toHaveLength(2);
    expect(readState(p.state).tenderWaitReported).toBe(at(5.5));
  });

  it("files nothing under WAIT_MIN, and clears the record once the wait or the tender is gone", () => {
    const p = fresh();
    liveRecord(p.sessions);
    heartbeat(p.sessions, at(2));
    expect(step(p).filed).toBe(false);
    heartbeat(p.sessions, at(6));
    expect(step(p).filed).toBe(true);
    heartbeat(p.sessions, null);
    expect(step(p).filed).toBe(false);
    expect(readState(p.state).tenderWaitReported).toBeUndefined();
    heartbeat(p.sessions, at(6));
    expect(step(p).filed).toBe(true);
    liveRecord(p.sessions, "tender", { ended: true });
    expect(step(p).filed).toBe(false);
    expect(readState(p.state).tenderWaitReported).toBeUndefined();
    expect(reports(p.asks)).toHaveLength(2);
  });

  it("leaves another session's wait to the tender's own tend", () => {
    const p = fresh();
    liveRecord(p.sessions, "prd-x");
    heartbeat(p.sessions, at(30), "prd-x");
    expect(step(p).filed).toBe(false);
    expect(reports(p.asks)).toEqual([]);
  });

  it("a dry run files and writes nothing; a failed filing writes no record, so the next files", () => {
    const p = fresh();
    liveRecord(p.sessions);
    heartbeat(p.sessions, at(6));
    expect(step(p, true)).toMatchObject({ filed: false, lines: [expect.stringContaining("would report")] });
    expect(existsSync(p.state)).toBe(false);
    expect(reports(p.asks)).toEqual([]);
    // The asks folder a file: the ask tool exits non-zero.
    writeFileSync(join(p.asks, "..", "not-a-folder"), "");
    const failed = step({ ...p, asks: join(p.asks, "..", "not-a-folder", "asks") });
    expect(failed.filed).toBe(false);
    expect(failed.lines).toHaveLength(1);
    expect(readState(p.state).tenderWaitReported).toBeUndefined();
    expect(step(p).filed).toBe(true);
    expect(reports(p.asks)).toHaveLength(1);
  });
});

describe("the tick with a waiting tender", () => {
  afterEach(() => rmSync(join(loops, ".heartbeat"), { recursive: true, force: true }));
  const waiting = () => {
    liveRecord(sessions);
    heartbeat(sessions, new Date((T0 - 6 * 60) * 1000).toISOString());
  };

  it("reports it once across two ticks", () => {
    waiting();
    expect(ok()).toContain("keep-alive tender: reported its wait");
    ok();
    expect(reports(asks)).toHaveLength(1);
  });

  it("reports nothing under RISA_TENDER=off", () => {
    waiting();
    ok(["--once"], { RISA_TENDER: "off" });
    expect(reports(asks)).toEqual([]);
  });
});
