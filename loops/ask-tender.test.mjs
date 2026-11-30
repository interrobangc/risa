// Stall questions held for a live tender (queue-tender slice 2): `risa ask` from the
// dispatcher's stall session files `for: tender` while a tender is live (ask.mjs through
// prd.sh, against throwaway asks and sessions folders), and relayPlan and fallbackPushes
// (asks.mjs) leave a held question out until its window passes or the tender is gone.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RELAY_MIN,
  TENDER_LINE,
  TENDER_MIN,
  createAsk,
  fallbackPushes,
  heldForTender,
  listAsks,
  relayPlan,
  tenderLive,
} from "./asks.mjs";
import { STUCK_SESSION } from "./dispatch-stuck.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout) });

const PRD_SH = new URL("./prd.sh", import.meta.url).pathname;
const PUSH = /^Now send a PushNotification: /;
const MIN = 60_000;
const T0 = Date.parse("2026-11-29T10:00:00Z");

let root, dir, sessionsDir;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ask-tender-test-"));
  dir = join(root, ".loops", ".asks");
  sessionsDir = join(root, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const env = () => {
  const e = {
    ...process.env,
    RISA_ASKS_DIR: dir,
    RISA_SESSIONS_DIR: sessionsDir,
    RISA_ASK_NOTIFY_TIMEOUT: "10",
  };
  for (const k of [
    "RISA_ASK_NOTIFY",
    "RISA_SESSION",
    "RISA_SESSION_NAME",
    "RISA_TENDER_MIN",
    "RISA_ASK_RELAY_MIN",
  ])
    delete e[k];
  // No desktop notification from a test: stub notifiers first on the PATH.
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "osascript"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(bin, "notify-send"), "#!/bin/sh\n", { mode: 0o755 });
  e.PATH = `${bin}:${process.env.PATH}`;
  return e;
};
const prd = (args) => spawnSync("bash", [PRD_SH, ...args], { cwd: root, encoding: "utf8", env: env() });
const record = (name, fields) =>
  writeFileSync(join(sessionsDir, `${name}.json`), JSON.stringify({ topic: name, ...fields }));
/** A record live by isLive: this test's own pid, started when it did. */
const live = (name, kind) =>
  record(name, {
    kind,
    pid: process.pid,
    started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
  });
const stored = (id) => JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
const fileAs = (session) =>
  prd([
    "ask",
    "--topic",
    "demo",
    "--question",
    "prd-demo stalled: what now?",
    "--option",
    "wait",
    "--session",
    session,
  ]);
const lines = (r) => r.stdout.trim().split("\n");

describe("ask from the stall session", () => {
  it("with a live tender stores for: tender, push go-between, and prints the tender's line, no push line", () => {
    live("tender", "tender");
    const r = fileAs(STUCK_SESSION);
    expect(r.status, r.stderr).toBe(0);
    expect(lines(r)[1]).toBe(TENDER_LINE);
    expect(r.stdout).not.toMatch(/PushNotification: /);
    expect(stored("a1")).toMatchObject({ for: "tender", push: "go-between" });
  });

  it("with a live tender and a live go-between it is still the tender's", () => {
    live("tender", "tender");
    live("backlog", "backlog");
    const r = fileAs(STUCK_SESSION);
    expect(lines(r)[1]).toBe(TENDER_LINE);
    expect(stored("a1")).toMatchObject({ for: "tender", push: "go-between" });
  });

  it("without a live tender stores no for and prints the push line as today", () => {
    record("tender", { kind: "tender", pid: 999_999, started: new Date().toISOString() }); // not live
    const r = fileAs(STUCK_SESSION);
    expect(r.status, r.stderr).toBe(0);
    expect(lines(r)[1]).toMatch(PUSH);
    expect(stored("a1").for).toBeUndefined();
    expect(stored("a1").push).toBeUndefined();
  });

  it("a question from any other session never gets it", () => {
    live("tender", "tender");
    const r = fileAs("dispatch");
    expect(r.status, r.stderr).toBe(0);
    expect(lines(r)[1]).toMatch(PUSH);
    expect(stored("a1").for).toBeUndefined();
  });

  it("a report from the stall session is a report as today", () => {
    live("tender", "tender");
    const r = prd(["ask", "--topic", "demo", "--report", "Nudged prd-demo.", "--session", STUCK_SESSION]);
    expect(r.status, r.stderr).toBe(0);
    expect(stored("a1").for).toBeUndefined();
  });
});

describe("asks --to-user", () => {
  it("drops for, and the next relayPlan lists it", () => {
    createAsk(dir, held());
    const facts = { sessions: [tender] };
    expect(relayPlan(listAsks(dir), facts, Date.now()).questions).toEqual([]);
    const r = prd(["asks", "--to-user", "a1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^a1 handed to the user/);
    expect(stored("a1").for).toBeUndefined();
    expect(stored("a1").push).toBe("go-between");
    expect(relayPlan(listAsks(dir), facts, Date.now()).questions.map((a) => a.id)).toEqual(["a1"]);
    expect(prd(["asks", "--to-user", "a1"]).stdout).toMatch(/^a1 not handed: it isn't held/);
  });
});

const tender = { name: "tender", kind: "tender", live: true };
const deadTender = { ...tender, live: false };
const goBetween = { name: "backlog", kind: "backlog", live: true };
/** A stall question filed for the tender at T0 (now is Date.now() unless given). */
const held = (now = Date.now()) => ({
  kind: "question",
  topic: "demo",
  text: "prd-demo stalled: what now?",
  session: STUCK_SESSION,
  options: ["wait"],
  push: "go-between",
  for: "tender",
  now,
});

describe("held for the tender", () => {
  const ask = () => createAsk(dir, held(T0));
  const ids = (plan) => plan.questions.map((a) => a.id);

  it("tenderLive needs a live record named tender of kind tender", () => {
    expect(tenderLive({ sessions: [tender] })).toBe(true);
    expect(tenderLive({ sessions: [deadTender] })).toBe(false);
    expect(tenderLive({ sessions: [{ ...tender, kind: "backlog" }] })).toBe(false);
    expect(tenderLive({})).toBe(false);
  });

  it("relayPlan leaves it out at 25 minutes and lists it at 31", () => {
    const a = ask();
    const facts = { sessions: [tender, goBetween] };
    expect(heldForTender(a, facts, T0 + 25 * MIN)).toBe(true);
    expect(ids(relayPlan([a], facts, T0 + 25 * MIN))).toEqual([]);
    expect(ids(relayPlan([a], facts, T0 + 31 * MIN))).toEqual(["a1"]);
  });

  it("relayPlan lists it at once when the tender's record is dead", () => {
    const a = ask();
    expect(ids(relayPlan([a], { sessions: [deadTender, goBetween] }, T0 + MIN))).toEqual(["a1"]);
  });

  it("an ask with no for reads as today", () => {
    const { for: _f, ...plain } = held(T0);
    const a = createAsk(dir, plain);
    expect(ids(relayPlan([a], { sessions: [tender, goBetween] }, T0 + MIN))).toEqual(["a1"]);
  });

  it("fallbackPushes with no go-between leaves it out at 25 minutes and hands it over at 31", () => {
    const a = ask();
    const facts = { sessions: [tender] };
    expect(fallbackPushes([a], facts, T0 + 25 * MIN)).toEqual([]);
    expect(fallbackPushes([a], facts, T0 + 31 * MIN).map((x) => x.id)).toEqual(["a1"]);
    // A dead tender holds nothing: handed over at once.
    expect(fallbackPushes([a], { sessions: [deadTender] }, T0 + MIN).map((x) => x.id)).toEqual(["a1"]);
  });

  it("with a go-between live, fallbackPushes leaves it out until RISA_ASK_RELAY_MIN after the window's end", () => {
    const a = ask();
    const facts = { sessions: [tender, goBetween] };
    const end = T0 + TENDER_MIN * MIN;
    expect(fallbackPushes([a], facts, end + MIN)).toEqual([]);
    expect(fallbackPushes([a], facts, end + (RELAY_MIN - 1) * MIN)).toEqual([]);
    expect(fallbackPushes([a], facts, end + RELAY_MIN * MIN).map((x) => x.id)).toEqual(["a1"]);
    // The relay min and the tender's window are knobs.
    expect(fallbackPushes([a], facts, T0 + 7 * MIN, { relayMin: 2, tenderMin: 5 }).map((x) => x.id)).toEqual([
      "a1",
    ]);
  });
});
