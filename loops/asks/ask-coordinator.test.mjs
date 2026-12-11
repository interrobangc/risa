// Questions held for a live coordinator (agent-roles-tender slice 1): the tender hands a
// stall question on (`asks --to-coordinator`, asks.mjs handToCoordinator), and heldFor keeps
// it from the go-between and the dispatcher's fallback for COORDINATOR_MIN minutes from its
// `handedAt`, then it reaches the user by itself. Pure checks against asks.mjs; command
// checks through the front door against throwaway asks, sessions and mailbox folders.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COORDINATOR_MIN,
  RELAY_MIN,
  TENDER_MIN,
  answerAsk,
  createAsk,
  fallbackPushes,
  getAsk,
  handToCoordinator,
  heldFor,
  heldForTender,
  markAskerPush,
  relayOverdue,
  relayPlan,
} from "../asks.mjs";
import { STUCK_SESSION } from "../dispatch/dispatch-stuck.ts";
import { listMessages } from "../messages.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout) });

const FRONT = new URL("../commands/cli.ts", import.meta.url).pathname;
const MIN = 60_000;
const T0 = Date.parse("2026-11-29T10:00:00Z");

let root, dir, sessionsDir, box;
beforeEach(() => {
  root = testTempDir("ask-coordinator-test-");
  dir = join(root, ".loops", ".asks");
  sessionsDir = join(root, ".loops", ".sessions");
  box = join(root, "box");
  mkdirSync(dir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
});

const env = (extra = {}) => {
  const e = {
    ...process.env,
    RISA_ASKS_DIR: dir,
    RISA_SESSIONS_DIR: sessionsDir,
    RISA_MESSAGES_DIR: box,
    RISA_MACHINE_NAME: "test-machine",
    RISA_ASK_NOTIFY_TIMEOUT: "10",
  };
  for (const k of [
    "RISA_ASK_NOTIFY",
    "RISA_SESSION",
    "RISA_SESSION_NAME",
    "RISA_TENDER_MIN",
    "RISA_COORDINATOR_MIN",
    "RISA_ASK_RELAY_MIN",
    "RISA_CLOCK_FILE",
  ])
    delete e[k];
  // No desktop notification from a test: stub notifiers first on the PATH.
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "osascript"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(bin, "notify-send"), "#!/bin/sh\n", { mode: 0o755 });
  e.PATH = `${bin}:${process.env.PATH}`;
  return { ...e, ...extra };
};
const prd = (args, extra) =>
  spawnSync(process.execPath, [FRONT, ...args], { cwd: root, encoding: "utf8", env: env(extra) });
/** A record live by isLive: this test's own pid, started when it did. */
const live = (name, kind) =>
  writeFileSync(
    join(sessionsDir, `${name}.json`),
    JSON.stringify({
      topic: name,
      kind,
      pid: process.pid,
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    }),
  );
const stored = (id) => JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));

const tender = { name: "tender", kind: "tender", live: true };
const coordinator = { name: "coordinator", kind: "coordinator", live: true };
const goBetween = { name: "backlog", kind: "backlog", live: true };
/** A stall question filed for the tender at NOW (Date.now() unless given). */
const stall = (now = Date.now(), fields = {}) => ({
  kind: "question",
  topic: "demo",
  text: "prd-demo stalled: what now?",
  session: STUCK_SESSION,
  options: ["wait", "rotate it now"],
  push: "go-between",
  for: "tender",
  now,
  ...fields,
});
/** A question handed to the coordinator at HANDED (filed at T0). */
const handed = (handedAt = T0 + 40 * MIN) => ({
  ...createAsk(dir, stall(T0)),
  for: "coordinator",
  handedAt: new Date(handedAt).toISOString(),
});
const ids = (list) => list.map((a) => a.id);

describe("heldFor", () => {
  const H = T0 + 40 * MIN;

  it("holds a coordinator's question 14 minutes after handedAt with a coordinator live, not at 16 or with none", () => {
    const a = handed(H);
    expect(heldFor(a, { sessions: [coordinator] }, H + 14 * MIN)).toBe(true);
    expect(heldFor(a, { sessions: [coordinator] }, H + 16 * MIN)).toBe(false);
    expect(heldFor(a, { sessions: [] }, H + MIN)).toBe(false);
    expect(heldFor(a, { sessions: [{ ...coordinator, live: false }] }, H + MIN)).toBe(false);
    // The tender alone holds nothing of the coordinator's.
    expect(heldFor(a, { sessions: [tender] }, H + MIN)).toBe(false);
    expect(heldFor(a, { sessions: [coordinator] }, H + 3 * MIN, { coordinatorMin: 2 })).toBe(false);
  });

  it("equals heldForTender for a tender's question", () => {
    const a = createAsk(dir, stall(T0));
    for (const facts of [{ sessions: [tender] }, { sessions: [coordinator] }, {}])
      for (const at of [T0 + MIN, T0 + 29 * MIN, T0 + 31 * MIN])
        expect(heldFor(a, facts, at)).toBe(heldForTender(a, facts, at));
    expect(heldFor(a, { sessions: [tender] }, T0 + 6 * MIN, { tenderMin: 5 })).toBe(false);
  });

  it("holds one with no handedAt from askedAt, never an invalid date", () => {
    const a = createAsk(dir, stall(T0, { for: "coordinator" }));
    expect(a.handedAt).toBeUndefined();
    expect(heldFor(a, { sessions: [coordinator] }, T0 + 14 * MIN)).toBe(true);
    expect(heldFor(a, { sessions: [coordinator] }, T0 + 16 * MIN)).toBe(false);
    expect(relayOverdue(a, T0 + (COORDINATOR_MIN + RELAY_MIN - 1) * MIN)).toBe(false);
    expect(relayOverdue(a, T0 + (COORDINATOR_MIN + RELAY_MIN) * MIN)).toBe(true);
  });
});

describe("the relay and the fallback", () => {
  const H = T0 + 40 * MIN;

  it("relayPlan skips a held one and lists it once the window passed", () => {
    const a = handed(H);
    const facts = { sessions: [tender, coordinator, goBetween] };
    expect(ids(relayPlan([a], facts, H + 14 * MIN).questions)).toEqual([]);
    expect(ids(relayPlan([a], facts, H + 16 * MIN).questions)).toEqual(["a1"]);
    expect(ids(relayPlan([a], facts, H + 3 * MIN, { coordinatorMin: 2 }).questions)).toEqual(["a1"]);
  });

  it("fallbackPushes skips a held one and takes it once the window passed", () => {
    const a = handed(H);
    // No go-between: handed to the dispatcher as soon as the hold ends.
    expect(fallbackPushes([a], { sessions: [coordinator] }, H + 14 * MIN)).toEqual([]);
    expect(ids(fallbackPushes([a], { sessions: [coordinator] }, H + 16 * MIN))).toEqual(["a1"]);
    // A go-between live: once its relay is overdue, counted from the window's end.
    const facts = { sessions: [coordinator, goBetween] };
    const end = H + COORDINATOR_MIN * MIN;
    expect(fallbackPushes([a], facts, end + (RELAY_MIN - 1) * MIN)).toEqual([]);
    expect(ids(fallbackPushes([a], facts, end + RELAY_MIN * MIN))).toEqual(["a1"]);
  });

  it("relayOverdue and markAskerPush count from the window's end", () => {
    createAsk(dir, stall(T0));
    expect(handToCoordinator(dir, "a1", { now: H }).handed).toBe(true);
    const a = getAsk(dir, "a1");
    const end = H + COORDINATOR_MIN * MIN;
    // Filed long ago: a tender's window would have ended, the coordinator's hasn't.
    expect(relayOverdue(a, end + (RELAY_MIN - 1) * MIN)).toBe(false);
    expect(relayOverdue(a, end + RELAY_MIN * MIN)).toBe(true);
    expect(relayOverdue(a, H + 3 * MIN, 1, TENDER_MIN, 2)).toBe(true);
    expect(markAskerPush(dir, "a1", { now: end + (RELAY_MIN - 1) * MIN }).pushed).toBe(false);
    expect(markAskerPush(dir, "a1", { now: end + RELAY_MIN * MIN }).pushed).toBe(true);
  });
});

describe("handToCoordinator", () => {
  it("hands a tender's awaiting question on with handedAt", () => {
    createAsk(dir, stall(T0));
    const r = handToCoordinator(dir, "a1", { now: T0 + 40 * MIN });
    expect(r.handed).toBe(true);
    expect(stored("a1")).toMatchObject({
      for: "coordinator",
      handedAt: new Date(T0 + 40 * MIN).toISOString(),
    });
  });

  it("leaves an answered one, one with no for and one already the coordinator's", () => {
    createAsk(dir, stall(T0));
    answerAsk(dir, "a1", "wait");
    const { for: _f, ...plain } = stall(T0);
    createAsk(dir, plain);
    createAsk(dir, stall(T0));
    handToCoordinator(dir, "a3", { now: T0 + MIN });
    const before = ["a1", "a2", "a3"].map(stored);
    for (const id of ["a1", "a2", "a3"])
      expect(handToCoordinator(dir, id, { now: T0 + 5 * MIN }).handed, id).toBe(false);
    expect(["a1", "a2", "a3"].map(stored)).toEqual(before);
  });
});

describe("asks --to-coordinator", () => {
  it("with a coordinator live writes the hold and one mailbox message naming the id and both commands", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    const r = prd(["asks", "--to-coordinator", "a1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
    expect(r.stdout).toMatch(/^a1 handed to the coordinator/);
    expect(stored("a1").for).toBe("coordinator");
    expect(Date.parse(stored("a1").handedAt)).toBeGreaterThan(0);
    const box_ = listMessages(box);
    expect(box_).toHaveLength(1);
    const [m] = box_;
    expect(m.text).toMatch(/^The tender: /);
    expect(m.text).toContain("a1");
    expect(m.text).toContain("prd-demo stalled: what now?");
    expect(m.text).toContain(STUCK_SESSION);
    expect(m.text).toMatch(/answer a1 "<option>"/);
    expect(m.text).toMatch(/asks --to-user a1/);
    expect(m.from).toMatchObject({ machine: "test-machine", session: "tender" });
    expect(m.to).toBe(m.from.project);
    // Again: not handed, no second message.
    const again = prd(["asks", "--to-coordinator", "a1"]);
    expect(again.stdout).toMatch(/^a1 not handed: it is the coordinator's already/);
    expect(listMessages(box)).toHaveLength(1);
  });

  it("with none live exits non-zero, changes nothing and names --to-user", () => {
    createAsk(dir, stall());
    const before = stored("a1");
    const r = prd(["asks", "--to-coordinator", "a1"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/asks --to-user a1/);
    expect(stored("a1")).toEqual(before);
    expect(listMessages(box)).toEqual([]);
  });

  it("asks --to-user on the handed question drops for", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    expect(prd(["asks", "--to-coordinator", "a1"]).status).toBe(0);
    const r = prd(["asks", "--to-user", "a1"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^a1 handed to the user/);
    expect(stored("a1").for).toBeUndefined();
  });

  it("RISA_COORDINATOR_MIN=0 makes the handed question relay at once", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    expect(prd(["asks", "--to-coordinator", "a1"]).status).toBe(0);
    const relay = (extra) =>
      JSON.parse(prd(["asks", "--relay", "--json"], extra).stdout).questions.map((a) => a.id);
    expect(relay()).toEqual([]);
    expect(relay({ RISA_COORDINATOR_MIN: "0" })).toEqual(["a1"]);
  });

  it("ask --wait on a held question doesn't exit 76 inside the window", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    expect(prd(["asks", "--to-coordinator", "a1"]).status).toBe(0);
    const wait = (extra) =>
      prd(["ask", "--wait", "a1", "--timeout", "1"], {
        RISA_ASK_RELAY_MIN: "0",
        RISA_ASK_POLL: "0.2",
        ...extra,
      });
    expect(wait().status).toBe(75);
    // Past the window (none), the relay is overdue at once: the asker pushes it.
    expect(wait({ RISA_COORDINATOR_MIN: "0" }).status).toBe(76);
  });
});
