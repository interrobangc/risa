// The pickup and the watcher with `messages` on the hub (loops/message-pickup.mjs,
// fleet-state-2 slice 5): a temp bare repo stands in for the inbox store (its marker
// naming `messages`), one in-memory PGlite hub serves the whole file (a hub call here runs
// OPS on it in this process, as the watcher's injectable hub call allows), and each test
// has its own mailbox folder, clones folder and HOME, so viaHub's state file is the
// test's, never ~/.risa. The projects (sample, other) and machine (mac-b) are fictional.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { HubDown, connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { MARKER_FILE, markerText } from "./live-backend.mjs";
import {
  BACKOFF_MAX_SEC,
  HEAD_SEC,
  PICKUP_SEC,
  WATCH_SEC,
  hubWatchStep,
  pickup,
  watch,
} from "./message-pickup.mjs";
import { appendQueue, createMessage, listMessages, parseQueue, storeFileFor } from "./messages.mjs";
import { scaledWait } from "./test-limits.mjs";
import { testTempDir } from "./test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const PROJECT = "sample";
const quiet = () => {};

/** @type {any} */ let db;
/** The hub call this file's pickups make: OPS on the one PGlite, counted. */
let calls = 0;
const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
  calls++;
  return /** @type {any} */ (OPS)[op](db, args);
};
const down = () => {
  calls++;
  throw new HubDown("the hub at pglite:nowhere doesn't answer");
};

beforeAll(async () => {
  db = await connect("pglite:");
  await migrate(db);
}, 60_000);
afterAll(async () => {
  await db?.end();
});
beforeEach(async () => {
  calls = 0;
  await db.query("delete from messages");
});

let n = 0;
/** A fictional message record to sample from other on mac-b. */
const record = (text = "the proofer is fixed", to = PROJECT) => ({
  id: `mac-b-${Date.now()}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "other", machine: "mac-b", session: "backlog" },
  to,
  text,
  sentAt: new Date(Date.now() - 60_000 + n).toISOString(),
});
const sync = (/** @type {any[]} */ entries) => OPS["messages.sync"](db, { entries });
const untaken = async () =>
  (await db.query("select id from messages where taken_at is null order by id")).map((r) => r.id);

/** A project main (sample, with `inbox`), a bare store holding MARKER (text, or none), a mailbox. */
function project(/** @type {string | null} */ marker = markerText(["messages"])) {
  const dir = realpathSync(testTempDir("message-pickup-hub-"));
  const remote = join(dir, "store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const main = join(dir, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: remote, file: `${PROJECT}.md` } }),
  );
  const box = join(dir, "box");
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, "home"),
    RISA_HUB_URL: "",
    RISA_MACHINE_NAME: "mac-a",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: box,
    RISA_MESSAGES_WATCH_SEC: "0.2",
  };
  const store = storeFor(remote, { env });
  if (marker !== null) store.write(MARKER_FILE, () => marker, "fixture marker", { log: quiet });
  const stateDir = join(dir, "state");
  const files = () => (existsSync(box) ? readdirSync(box).filter((f) => /^m\d+\.json$/.test(f)) : []);
  const run = (/** @type {any} */ via = hub) =>
    pickup({ main, store, project: PROJECT, out: quiet, env, hub: via, stateDir });
  return { dir, main, box, env, store, stateDir, files, run };
}

describe("pickup on the hub", () => {
  it("makes a mailbox file for each untaken row and stamps both taken; again, it makes none", async () => {
    const p = project();
    const [a, b] = [record("first"), record("second")];
    await sync([a, b]);
    const r = await p.run();
    expect(r.delivered).toHaveLength(2);
    expect(r.removed.sort()).toEqual([a.id, b.id].sort());
    expect(p.files()).toHaveLength(2);
    expect(listMessages(p.box).map((m) => m.storeId)).toEqual([a.id, b.id]);
    expect(await untaken()).toEqual([]);
    const again = await p.run();
    expect(again.delivered).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(p.files()).toHaveLength(2);
  });

  it("stamps a row the mailbox already holds taken and makes no second file", async () => {
    const p = project();
    const a = record("already here");
    createMessage(p.box, { from: a.from, to: a.to, text: a.text, sentAt: a.sentAt, storeId: a.id });
    await sync([a]);
    const r = await p.run();
    expect(r.delivered).toEqual([]);
    expect(r.already).toEqual([a.id]);
    expect(r.removed).toEqual([a.id]);
    expect(p.files()).toHaveLength(1);
    expect(await untaken()).toEqual([]);
  });

  it("leaves a row the mailbox refuses untaken", async () => {
    const p = project();
    const good = record("fine");
    const bad = record("x".repeat(100_000));
    await sync([good, bad]);
    const r = await p.run();
    expect(r.removed).toEqual([good.id]);
    expect(await untaken()).toEqual([bad.id]);
  });

  it("changes nothing and does not throw with the hub unreachable", async () => {
    const p = project();
    const a = record("waiting");
    await sync([a]);
    const r = p.run(down);
    expect(r).toEqual({ delivered: [], already: [], removed: [], dropped: [], commit: null });
    expect(p.files()).toEqual([]);
    expect(await untaken()).toEqual([a.id]);
    // Within the quiet period the next pickup answers down without calling the hub.
    const before = calls;
    expect(p.run(down)).toEqual({ delivered: [], already: [], removed: [], dropped: [], commit: null });
    expect(calls).toBe(before);
  });

  it("reads the store's queue file as today and never calls the hub with no marker", async () => {
    const p = project(null);
    const a = record("through git");
    await sync([record("on the hub, unread")]);
    const file = storeFileFor(PROJECT);
    p.store.write(file, (t) => appendQueue(t, a, file), "a message", { log: quiet });
    const r = p.run();
    expect(r.delivered).toHaveLength(1);
    expect(r.removed).toEqual([a.id]);
    expect(typeof r.commit).toBe("string");
    expect(parseQueue(p.store.read(file), file)).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe("hubWatchStep", () => {
  const T = 1_000_000;
  const base = { project: PROJECT, every: WATCH_SEC };
  /** The state after a new listen at T: picked up, head checked. */
  const started = () => hubWatchStep({}, { ...base, listening: "new", now: T }).state;

  it("picks up on a notification naming this project, not on another's", () => {
    const s = started();
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + 1000, notified: ["other"] }).pickup).toBe(
      false,
    );
    const named = hubWatchStep(s, { ...base, listening: "up", now: T + 1000, notified: ["other", PROJECT] });
    expect(named.pickup).toBe(true);
    expect(named.state.lastPickup).toBe(T + 1000);
  });

  it("picks up on a new listen", () => {
    const s = started();
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + 1000 }).pickup).toBe(false);
    expect(hubWatchStep(s, { ...base, listening: "new", now: T + 1000 }).pickup).toBe(true);
  });

  it("picks up after 60 s of silence", () => {
    const s = started();
    const quietUntil = hubWatchStep(s, { ...base, listening: "up", now: T + PICKUP_SEC * 1000 - 1 });
    expect(quietUntil.pickup).toBe(false);
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + PICKUP_SEC * 1000 }).pickup).toBe(true);
    expect(PICKUP_SEC).toBe(60);
  });

  it("is due for the head check after 30 s", () => {
    const s = started();
    expect(hubWatchStep({}, { ...base, listening: "up", now: T }).head).toBe(true);
    const early = hubWatchStep(s, { ...base, listening: "up", now: T + HEAD_SEC * 1000 - 1 });
    expect(early.head).toBe(false);
    expect(early.wait).toBe(1);
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + HEAD_SEC * 1000 }).head).toBe(true);
    expect(HEAD_SEC).toBe(30);
  });

  it("doubles the wait after a lost connection, up to the cap", () => {
    let s = started();
    let now = T;
    const waits = [];
    for (let i = 0; i < 8; i++) {
      const step = hubWatchStep(s, { ...base, listening: "down", now });
      expect(step.connect).toBe(true);
      s = step.state;
      waits.push((Number(s.retryAt) - now) / 1000);
      // Before the wait is over, no connect.
      expect(hubWatchStep(s, { ...base, listening: "down", now: now + 1 }).connect).toBe(false);
      now = /** @type {number} */ (s.retryAt);
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60, 60].map((w) => Math.min(w, BACKOFF_MAX_SEC)));
    const back = hubWatchStep(s, { ...base, listening: "new", now });
    expect(back.state.failures).toBe(0);
    expect(back.line).toMatch(/again/);
  });
});

describe("the watcher on the hub", () => {
  it("delivers a message synced for its project within 3 s, in one process on one PGlite", async () => {
    const p = project();
    const lock = join(p.main, ".loops", ".dispatch.lock");
    writeFileSync(lock, `${process.pid}\n`);
    const term = process.listeners("SIGTERM");
    const exits = process.listeners("exit");
    // The watcher's connection is the shared database; closing it must not close that.
    const opened = async () => ({ ...db, end: async () => {} });
    const running = watch({ main: p.main, env: p.env, connect: opened, hub });
    try {
      // Let it start and listen before the send.
      await new Promise((r) => setTimeout(r, 500));
      const a = record("ring the bell");
      await sync([a, record("for someone else", "other")]);
      const by = Date.now() + scaledWait(3000);
      while (!p.files().length && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
      expect(listMessages(p.box).map((m) => m.storeId)).toEqual([a.id]);
      expect(await untaken()).not.toContain(a.id);
    } finally {
      unlinkSync(lock);
      await running;
      for (const l of process.listeners("SIGTERM")) if (!term.includes(l)) process.off("SIGTERM", l);
      for (const l of process.listeners("exit")) if (!exits.includes(l)) process.off("exit", l);
    }
  }, 30_000);
});
