// Stall questions held for a live tender (queue-tender slice 2): `risa ask` from the
// dispatcher's stall session files `for: tender` while a tender is live (ask-filing.ts
// itself, against throwaway asks and sessions folders), and relayPlan and fallbackPushes
// (asks.ts) leave a held question out until its window passes or the tender is gone.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { TENDER_LINE, relayPlan, createAsk, listAsks } from "../attention/door.ts";
import { STUCK_SESSION } from "../dispatch/names.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";
import { whoIsLive } from "../sessions/coordinator-live.ts";

/** SESSIONS as facts are handed in. */
const withLive = (/** @type {any} */ facts) => ({ ...facts, live: whoIsLive(facts.sessions ?? []) });

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const PUSH = /^Now send a PushNotification: /;

let root, dir, sessionsDir;
beforeEach(() => {
  root = testTempDir("ask-tender-test-");
  dir = join(root, ".loops", ".asks");
  sessionsDir = join(root, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
});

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
const prd = (args) =>
  spawnSync(process.execPath, [ASK, ...args], { cwd: root, encoding: "utf8", env: env() });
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
    expect(relayPlan(listAsks(dir, { owed: isLateCard }), withLive(facts), Date.now()).questions).toEqual([]);
    const r = prd(["asks", "--to-user", "a1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^a1 handed to the user/);
    expect(stored("a1").for).toBeUndefined();
    expect(stored("a1").push).toBe("go-between");
    expect(
      relayPlan(listAsks(dir, { owed: isLateCard }), withLive(facts), Date.now()).questions.map((a) => a.id),
    ).toEqual(["a1"]);
    const again = prd(["asks", "--to-user", "a1"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/a1 not handed: it isn't held/);
  });
});

const tender = { name: "tender", kind: "tender", live: true };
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
