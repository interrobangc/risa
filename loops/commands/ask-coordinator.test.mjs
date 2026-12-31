// Questions held for a live coordinator (agent-roles-tender slice 1): the tender hands a
// stall question on (`asks --to-coordinator`, asks.ts handToCoordinator), and heldFor keeps
// it from the go-between and the dispatcher's fallback for COORDINATOR_MIN minutes from its
// `handedAt`, then it reaches the user by itself. Pure checks against asks.ts; command
// checks through ask-front.ts itself (ask-front.test.mjs runs the front door) against throwaway asks, sessions and mailbox folders;
// the mailbox is on the file's one hub (hub-mailbox-fixture.ts, direct-messaging-4), which the
// cases' own pickup and lists reach in this process (RISA-4546).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COORDINATOR_LINE, handToCoordinator, answerAsk, createAsk, setVerdict } from "../attention/door.ts";
import { STUCK_SESSION } from "../dispatch/names.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { hubMailbox, listHere, mailboxHub, pickupHere } from "../test-support/hub-mailbox-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
// The node starts of ask-front.ts, and the hub children they run, share one compile cache (RISA-4566).
const compileCache = useCompileCache();

const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const MIN = 60_000;
const T0 = Date.parse("2026-11-29T10:00:00Z");

let root, dir, sessionsDir, box, moved, hub;
beforeAll(async () => {
  hub = await mailboxHub("ask-coordinator-hub-");
  // The first hand-over fills the compile cache: here, not in a case.
  const warm = tempDir("ask-coordinator-warm-");
  setup(warm);
  live("coordinator", "coordinator");
  createAsk(dir, stall());
  const r = prd(["asks", "--to-coordinator", "a1"]);
  removeTemp(warm);
  expect(r.status, r.stderr).toBe(0);
});
afterAll(async () => {
  await hub?.drop();
});
const setup = (at = testTempDir("ask-coordinator-test-")) => {
  root = at;
  dir = join(root, ".loops", ".asks");
  sessionsDir = join(root, ".loops", ".sessions");
  // A fresh project per test (the default): the hub is the file's, so no case sees another's mail.
  moved = hubMailbox(root, { ...hub, machine: "test-machine" });
  box = moved.box;
  mkdirSync(dir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
};
beforeEach(() => setup());

const env = (extra = {}) => {
  const e = {
    ...process.env,
    RISA_ASKS_DIR: dir,
    RISA_SESSIONS_DIR: sessionsDir,
    RISA_MESSAGES_DIR: box,
    RISA_MACHINE_NAME: "test-machine",
    RISA_ASK_NOTIFY_TIMEOUT: "10",
    ...moved.env,
    ...compileCache(root),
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
  spawnSync(process.execPath, [ASK, ...args], { cwd: root, encoding: "utf8", env: env(extra) });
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

describe("handToCoordinator", () => {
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
  it("with a coordinator live writes the hold and one mailbox message naming the id and both commands", async () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    const r = prd(["asks", "--to-coordinator", "a1"]);
    expect(r.status, r.stderr).toBe(0);
    // The message is a row on the hub; the pickup files it in the box.
    await pickupHere(root, env());
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
    expect(r.stdout).toMatch(/^a1 handed to the coordinator/);
    expect(stored("a1").for).toBe("coordinator");
    expect(Date.parse(stored("a1").handedAt)).toBeGreaterThan(0);
    const box_ = await listHere(box);
    expect(box_).toHaveLength(1);
    const [m] = box_;
    expect(m.text).toMatch(/^The tender: /);
    expect(m.text).toContain("a1");
    expect(m.text).toContain("prd-demo stalled: what now?");
    expect(m.text).toContain(STUCK_SESSION);
    expect(m.text).toMatch(/answer a1 "<option>"/);
    expect(m.text).toMatch(/asks --to-user a1/);
    expect(m.from).toMatchObject({ machine: "test-machine", session: "tender" });
    // To its own project: the one its mailbox is on the hub as.
    expect(m.to).toBe(moved.project);
    // Again: not handed, no second message.
    const again = prd(["asks", "--to-coordinator", "a1"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/a1 not handed: it is the coordinator's already/);
    expect(await listHere(box)).toHaveLength(1);
  });

  it("with none live exits non-zero, changes nothing and names --to-user", async () => {
    createAsk(dir, stall());
    const before = stored("a1");
    const r = prd(["asks", "--to-coordinator", "a1"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/asks --to-user a1/);
    expect(stored("a1")).toEqual(before);
    expect(await listHere(box)).toEqual([]);
  });

  it("RISA_COORDINATOR_MIN=0 makes the handed question relay at once", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    handToCoordinator(dir, "a1");
    const relay = (extra) =>
      JSON.parse(prd(["asks", "--relay", "--json"], extra).stdout).questions.map((a) => a.id);
    expect(relay()).toEqual([]);
    expect(relay({ RISA_COORDINATOR_MIN: "0" })).toEqual(["a1"]);
  });

  it("ask --wait on a held question doesn't exit 76 inside the window", () => {
    live("coordinator", "coordinator");
    createAsk(dir, stall());
    handToCoordinator(dir, "a1");
    const wait = (extra) =>
      prd(["ask", "--wait", "a1", "--timeout", "1"], {
        RISA_ASK_RELAY_MIN: "0",
        RISA_ASK_POLL: "0.2",
        ...extra,
      });
    expect(wait().status).toBe(75);
    // Past the window (none), the relay is overdue at once: the asker pushes it, once judged.
    setVerdict(dir, "a1", "now");
    expect(wait({ RISA_COORDINATOR_MIN: "0" }).status).toBe(76);
  });
});

describe("a stuck or context question filed with a coordinator live (RISA-5231)", () => {
  const file = (session, extra = {}, topic = "demo") =>
    prd(
      ["ask", "--topic", topic, "--question", "prd-demo: what now?", "--option", "rotate it now"].concat([
        "--option",
        "leave it",
        "--waits",
        "--session",
        session,
      ]),
      extra,
    );
  const answer = (id, name) => prd(["answer", id, "leave it", "--settled"], { RISA_SESSION_NAME: name });

  it.each([STUCK_SESSION, "dispatch-context"])(
    "%s: it is the coordinator's by a message, unmarked, with no push and no notification, and it settles it",
    async (session) => {
      live("coordinator", "coordinator");
      live("tender", "tender");
      live("backlog", "backlog");
      const seen = join(root, "seen");
      const r = file(session, { RISA_ASK_NOTIFY: `touch ${seen};:` });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.split("\n")[1]).toBe(COORDINATOR_LINE);
      expect(existsSync(seen)).toBe(false);
      expect(stored("a1")).toMatchObject({ for: "coordinator", push: "go-between" });
      expect(stored("a1").needsUser).toBeUndefined();
      await pickupHere(root, env());
      const mail = await listHere(box);
      expect(mail).toHaveLength(1);
      expect(mail[0].text).toMatch(/^The dispatcher: .*a1 .*answer a1 "<option>" --settled/);
      expect(JSON.parse(prd(["asks", "--relay", "--json"]).stdout).questions).toEqual([]);
      const done = answer("a1", "coordinator");
      expect(done.status, done.stderr).toBe(0);
      expect(stored("a1")).toMatchObject({ answer: "leave it", settled: true });
    },
  );

  it("with none live it is marked and pushed as before, and the backlog session settles it only once one is", async () => {
    const r = file("dispatch-context");
    expect(r.stdout).toMatch(/^Now send a PushNotification: /m);
    expect(stored("a1").for).toBeUndefined();
    expect(stored("a1").needsUser).toBe(true);
    expect(await listHere(box)).toEqual([]);
    expect(answer("a1", "backlog").status).not.toBe(0);
    live("coordinator", "coordinator");
    expect(answer("a1", "prd-demo").status).not.toBe(0);
    expect(answer("a1", "backlog").status).toBe(0);
  });

  it("one about the coordinator's own session isn't sent to it", async () => {
    live("coordinator", "coordinator");
    expect(file("dispatch-context", {}, "coordinator").status).toBe(0);
    expect(stored("a1").for).toBeUndefined();
    expect(await listHere(box)).toEqual([]);
  });
});
