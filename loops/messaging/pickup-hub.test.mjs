// The pickup and the watcher with `messages` on the hub (loops/messaging/pickup.ts and watcher.ts,
// fleet-state-2 slice 5): a temp bare repo stands in for the inbox store (its marker
// naming `messages`), one in-memory PGlite hub serves the whole file (a hub call here runs
// OPS on it in this process, as the watcher's injectable hub call allows), and each test
// has its own mailbox folder, clones folder and HOME, so viaHub's state file is the
// test's, never ~/.risa. The projects (sample, other) and machines (mac-a, mac-b, mac-c, alpha, beta) are
// fictional; two fixtures on the one hub, each under its own machine's name, stand for two machines. Rows are signed (loops/messaging/envelope.ts) by keys made here, published on the PGlite.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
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
import { liveSessions, pickupFacts } from "../commands/pickup-facts.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { publicKeyOf, signEnvelope } from "./envelope.ts";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { SESSION_KEEP_MS } from "./deliver-here.ts";
import { KEY_WAIT_MS, PICKUP_SEC, pickup, pickupPass } from "./pickup.ts";
import { BACKOFF_MAX_SEC, WATCH_SEC, hubWatchStep, watch } from "./watcher.ts";
import { backlogMailbox, createMessage, listMessages, markDone, sessionMailbox } from "./messages.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const PROJECT = "sample";
const quiet = () => {};

/** @type {any} */ let db;
/** The hub call this file's pickups make: OPS on the one PGlite, counted, each op named in OPSMADE. */
let calls = 0;
/** @type {string[]} */
let opsMade = [];
const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
  calls++;
  opsMade.push(op);
  return /** @type {any} */ (OPS)[op](db, args);
};
/** A machine's key pair, made here. */
const keyPair = () => generateKeyPairSync("ed25519").privateKey;
/** @type {Record<string, any>} */
const KEYS = { "mac-b": keyPair(), beta: keyPair(), alpha: keyPair() };
const down = () => {
  calls++;
  throw new HubDown("the hub at pglite:nowhere doesn't answer");
};

beforeAll(async () => {
  db = await connect("pglite:", { cache: true });
  await migrate(db);
  for (const machine of ["mac-b", "beta"])
    await OPS["keys.publish"](db, { machine, publicKey: publicKeyOf(KEYS[machine]) });
});
afterAll(async () => {
  await db?.end();
});
beforeEach(async () => {
  calls = 0;
  opsMade = [];
  await db.query("delete from messages");
});

let n = 0;
/** A fictional message record to sample from other on mac-b, signed by mac-b's key. */
const record = (text = "the proofer is fixed", to = PROJECT) => signed(unsigned(text, to));
/** The record before signing: from MACHINE, sent AGO ms before now, addressed to SESSION. */
const unsigned = (
  text = "the proofer is fixed",
  to = PROJECT,
  { machine = "mac-b", session = /** @type {string | undefined} */ (undefined), ago = 60_000 } = {},
) => ({
  id: `${machine}-${Date.now()}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "other", machine, session: "backlog" },
  to,
  ...(session ? { session } : {}),
  text,
  sentAt: new Date(Date.now() - ago + n).toISOString(),
});
/** R signed by its machine's key. @param {ReturnType<typeof unsigned>} r */
const signed = (r) => signEnvelope(r, KEYS[r.from.machine]);
const sync = (/** @type {any[]} */ entries, imported = false) =>
  OPS["messages.sync"](db, { entries, ...(imported ? { imported } : {}) });
/** The hub's own state of row ID. @param {string} id */
const rowOf = async (/** @type {string} */ id) =>
  (await db.query("select taken_at, read_at, dropped_at, drop_reason from messages where id = $1", [id]))[0];
const untaken = async () =>
  (await db.query("select id from messages where taken_at is null order by id")).map((r) => r.id);

/**
 * A project main (sample, with `inbox`) on MACHINE, a bare store, a mailbox.
 * Its pickups read where the mail goes from WHERE (default: this machine alone, which leads).
 */
function project(machine = "mac-a") {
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
    RISA_MACHINE_NAME: machine,
    RISA_SESSIONS_DIR: "",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: box,
    RISA_MESSAGES_WATCH_SEC: "0.2",
  };
  const store = storeFor(remote, { env });
  const stateDir = join(dir, "state");
  const files = () => (existsSync(box) ? readdirSync(box).filter((f) => /^m\d+\.json$/.test(f)) : []);
  const run = (
    /** @type {any} */ via = hub,
    /** @type {import("./deliver-here.ts").Where | undefined} */ where = undefined,
  ) => pickup({ main, project: PROJECT, out: quiet, env, hub: via, stateDir, liveSessions, where });
  /** A live record for the session NAME on this machine: this test's own process. */
  const live = (/** @type {string} */ name, more = {}) => {
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    const kind = name === "backlog" || name === "coordinator" ? name : "prd";
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ kind, pid: process.pid, started, ...more }),
    );
  };
  return { dir, main, box, env, store, stateDir, files, run, live };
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
    expect(r).toEqual({ delivered: [], already: [], removed: [], dropped: [], commit: null, hubDown: true });
    expect(p.files()).toEqual([]);
    expect(await untaken()).toEqual([a.id]);
    // Within the quiet period the next pickup answers down without calling the hub.
    const before = calls;
    expect(p.run(down)).toEqual({
      delivered: [],
      already: [],
      removed: [],
      dropped: [],
      commit: null,
      hubDown: true,
    });
    expect(calls).toBe(before);
  });
});

describe("pickup on the hub: verified, by address, marked read", () => {
  it("files a signed row from beta for the backlog in its folder, verified, and stamps it taken", async () => {
    const p = project();
    p.live("backlog");
    const a = signed({
      ...unsigned("for the backlog", PROJECT, { machine: "beta", session: "backlog" }),
      inReplyTo: "alpha-1-000001",
    });
    await sync([a]);
    await p.run();
    const [m] = listMessages(backlogMailbox(p.main));
    expect(m).toMatchObject({
      storeId: a.id,
      hubId: a.id,
      from: a.from,
      inReplyTo: "alpha-1-000001",
      verified: true,
      session: "backlog",
    });
    expect(p.files()).toEqual([]);
    expect((await rowOf(a.id)).taken_at).not.toBeNull();
  });

  it("leaves a coordinator row on the hub with no live coordinator, and files it in the project mailbox once one is", async () => {
    const p = project();
    const a = signed(unsigned("for the coordinator", PROJECT, { machine: "beta", session: "coordinator" }));
    await sync([a]);
    const r = await p.run();
    expect([r.delivered, r.dropped, p.files()]).toEqual([[], [], []]);
    expect(await untaken()).toEqual([a.id]);
    p.live("coordinator");
    await p.run();
    expect(listMessages(p.box).map((m) => [m.storeId, m.verified])).toEqual([[a.id, true]]);
    expect(await untaken()).toEqual([]);
  });

  it("drops a tampered row and an unsigned one with their reasons, filing neither", async () => {
    const p = project();
    const tampered = { ...signed(unsigned("pay 5", PROJECT, { machine: "beta" })), text: "pay 500" };
    const bare = unsigned("no signature", PROJECT, { machine: "beta" });
    await sync([tampered, bare]);
    const r = await p.run();
    expect(r.dropped.sort()).toEqual([tampered.id, bare.id].sort());
    expect((await rowOf(tampered.id)).drop_reason).toMatch(/^bad signature/);
    expect((await rowOf(bare.id)).drop_reason).toMatch(/^unsigned/);
    expect(p.files()).toEqual([]);
    expect(listMessages(backlogMailbox(p.main))).toEqual([]);
    // Their drop notices to other wait untaken (message-drops.test.mjs); the two are taken.
    expect(await untaken()).toEqual([tampered.id, bare.id].map((id) => `${id}-dropped`).sort());
  });

  it("files an imported unsigned row", async () => {
    const p = project();
    const a = unsigned("from the git queue", PROJECT, { machine: "alpha" });
    await sync([a], true);
    await p.run();
    expect(listMessages(p.box).map((m) => [m.storeId, m.verified])).toEqual([[a.id, false]]);
    expect(opsMade).not.toContain("keys.get");
    expect(await untaken()).toEqual([]);
  });

  it("leaves a row whose machine has no key yet untaken, files it once published, drops a stale one (RISA-2435)", async () => {
    const p = project();
    const early = signed(unsigned("before the key", PROJECT, { machine: "alpha" }));
    const stale = signed(unsigned("long ago", PROJECT, { machine: "alpha", ago: KEY_WAIT_MS + 60_000 }));
    await sync([early, stale]);
    await p.run();
    expect(await untaken()).toEqual([early.id]);
    expect((await rowOf(stale.id)).drop_reason).toMatch(/^unknown key/);
    expect(p.files()).toEqual([]);
    await OPS["keys.publish"](db, { machine: "alpha", publicKey: publicKeyOf(KEYS.alpha) });
    try {
      await p.run();
      expect(listMessages(p.box).map((m) => [m.storeId, m.verified])).toEqual([[early.id, true]]);
      expect(await untaken()).toEqual([]);
    } finally {
      await db.query("delete from machine_keys where machine = 'alpha'");
    }
  });

  it("marks a done hub-borne message read once", async () => {
    const p = project();
    const a = record("read me");
    await sync([a]);
    await p.run();
    const [m] = listMessages(p.box);
    markDone(p.box, m.id);
    await p.run();
    expect((await rowOf(a.id)).read_at).not.toBeNull();
    expect(listMessages(p.box, { done: true })[0].readSent).toEqual(expect.any(String));
    opsMade = [];
    await p.run();
    expect(opsMade).not.toContain("messages.read");
  });
});

describe("pickup on the hub, two machines of one project", () => {
  /** A row to sample from beta for SESSION, sent AGO ms before now. */
  const rowFor = (/** @type {string} */ session, ago = 60_000) =>
    signed(unsigned(`for ${session}`, PROJECT, { machine: "beta", session, ago }));
  /** What each machine reads of where the mail goes: LEAD leads, and HOLDS (session to machine) are the running claims. */
  const whereOn = (/** @type {string} */ lead, /** @type {Record<string, string>} */ holds = {}) => {
    const of = (/** @type {string} */ machine) => ({
      lead: machine === lead,
      holderOf: (/** @type {string} */ session) => holds[session] ?? null,
    });
    return { "mac-a": of("mac-a"), "mac-c": of("mac-c") };
  };
  const boxOf = (/** @type {ReturnType<typeof project>} */ p, /** @type {string} */ session) =>
    listMessages(sessionMailbox(p.main, session, p.env)).map((m) => m.storeId);

  it.each([
    ["the lead", "mac-c"],
    ["not the lead", "mac-a"],
  ])(
    "files a row for a topic's orchestrator on the machine holding the topic, %s, and not on the other",
    async (_what, lead) => {
      const [other, holder] = [project("mac-a"), project("mac-c")];
      const where = whereOn(lead, { "prd-kiln": "mac-c" });
      const a = rowFor("prd-kiln");
      await sync([a]);
      const passed = await other.run(hub, where["mac-a"]);
      expect([passed.delivered, passed.dropped]).toEqual([[], []]);
      expect(await untaken()).toEqual([a.id]);
      const taken = await holder.run(hub, where["mac-c"]);
      expect(taken.removed).toEqual([a.id]);
      expect(boxOf(holder, "prd-kiln")).toEqual([a.id]);
      expect(await untaken()).toEqual([]);
      await other.run(hub, where["mac-a"]);
      expect([boxOf(other, "prd-kiln"), other.files(), holder.files()]).toEqual([[], [], []]);
    },
  );

  it("keeps a row for an open lead that is down, and files it on whichever machine it comes back on (RISA-1427)", async () => {
    const [lead, other] = [project("mac-a"), project("mac-c")];
    const where = whereOn("mac-a");
    const leadOpen = (/** @type {string} */ session) => session === "lead-tides" && "r1";
    const a = rowFor("lead-tides", 2 * SESSION_KEEP_MS);
    await sync([a]);
    expect((await lead.run(hub, { ...where["mac-a"], leadOpen })).dropped).toEqual([]);
    expect(await untaken()).toEqual([a.id]);
    other.live("lead-tides");
    expect((await other.run(hub, where["mac-c"])).removed).toEqual([a.id]);
    expect(boxOf(other, "lead-tides")).toEqual([a.id]);
  });

  it("files the open lead's mail where that lead is up, a console's too, never with the closed one still up (RISA-5970)", async () => {
    const [closed, open] = [project("mac-a"), project("mac-c")];
    const pass = async (/** @type {ReturnType<typeof project>} */ p, /** @type {boolean} */ lead) => {
      const where = () => ({ lead, holderOf: () => null, leadOpen: () => /** @type {const} */ ("r2") });
      const facts = { ...pickupFacts, where, shared: () => false, sweep: async () => {} };
      return (await pickupPass({ main: p.main, facts, env: p.env, hub, stateDir: p.stateDir, err: quiet }))
        ?.removed;
    };
    closed.live("lead-tides", { role: "lead", leadRequest: "r1" });
    open.live("lead-tides", { role: "lead", leadRequest: "r2" });
    const named = signed({
      ...unsigned("for r2", PROJECT, { machine: "beta", session: "lead-tides" }),
      lead: "r2",
    });
    // Sent by the console on the machine where the closed one is up.
    const console = {
      ...unsigned("kept", PROJECT, { machine: "mac-a", session: "lead-tides" }),
      keep: true,
    };
    const ids = [named.id, console.id].toSorted();
    await sync([named]);
    await sync([console], true);
    expect(await pass(closed, true)).toEqual([]);
    expect(await untaken()).toEqual(ids);
    expect((await pass(open, false))?.toSorted()).toEqual(ids);
    expect([boxOf(closed, "lead-tides"), boxOf(open, "lead-tides").toSorted()]).toEqual([[], ids]);
  });

  it("leaves a backlog row on the hub while no backlog is live, then files it on the first machine where one is", async () => {
    const [lead, other] = [project("mac-a"), project("mac-c")];
    const where = whereOn("mac-a");
    const a = rowFor("backlog");
    await sync([a]);
    for (const r of [await lead.run(hub, where["mac-a"]), await other.run(hub, where["mac-c"])])
      expect([r.delivered, r.removed, r.dropped]).toEqual([[], [], []]);
    expect(await untaken()).toEqual([a.id]);
    other.live("backlog");
    await lead.run(hub, where["mac-a"]);
    expect(await untaken()).toEqual([a.id]);
    const taken = await other.run(hub, where["mac-c"]);
    expect(taken.removed).toEqual([a.id]);
    expect(boxOf(other, "backlog")).toEqual([a.id]);
    expect([boxOf(lead, "backlog"), lead.files(), other.files()]).toEqual([[], [], []]);
    expect(await untaken()).toEqual([]);
  });

  it("keeps a backlog row nobody took in a day, while the lead alone drops a named session's", async () => {
    const [lead, other] = [project("mac-a"), project("mac-c")];
    const where = whereOn("mac-a");
    const old = SESSION_KEEP_MS + 60 * 60_000;
    const [standing, named] = [rowFor("backlog", old), rowFor("prd-oven", old)];
    await sync([standing, named]);
    const passed = await other.run(hub, where["mac-c"]);
    expect([passed.delivered, passed.dropped]).toEqual([[], []]);
    expect((await untaken()).sort()).toEqual([standing.id, named.id].sort());
    const swept = await lead.run(hub, where["mac-a"]);
    expect([swept.delivered, swept.dropped]).toEqual([[], [named.id]]);
    expect((await rowOf(named.id)).dropped_at).not.toBeNull();
    const kept = await rowOf(standing.id);
    expect([kept.taken_at, kept.dropped_at]).toEqual([null, null]);
    expect(await untaken()).toContain(standing.id);
    expect([boxOf(lead, "backlog"), boxOf(lead, "prd-oven"), boxOf(other, "prd-oven")]).toEqual([[], [], []]);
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

  it("fetches the store at the start, on a listen and when told; one that failed again with the next pickup (RISA-1827)", () => {
    const s = started();
    const up = { ...base, listening: /** @type {const} */ ("up") };
    const later = T + PICKUP_SEC * 1000;
    expect(hubWatchStep(s, { ...up, now: later }).head).toBe(false);
    expect(hubWatchStep(s, { ...up, now: T + 1, moved: true }).head).toBe(true);
    const failed = { ...s, fetched: false };
    const between = hubWatchStep(failed, { ...up, now: T + 1 });
    expect(between.head).toBe(false);
    expect(hubWatchStep(between.state, { ...up, now: later }).head).toBe(true);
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
  it(
    "with the lead and the claims unread leaves a lead's rows on the hub, and files another live session's (RISA-5969)",
    async () => {
      const p = project();
      for (const name of ["lead-tides", "prd-kiln"]) p.live(name);
      const lock = join(p.main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      const where = () => {
        throw new Error("the lease can't be read");
      };
      const row = (/** @type {string} */ session, more = {}) =>
        signed({ ...unsigned(`for ${session}`, PROJECT, { machine: "beta", session }), ...more });
      const [led, unnamed, other] = [row("lead-tides", { lead: "r1" }), row("lead-tides"), row("prd-kiln")];
      await sync([led, unnamed, other]);
      const opened = async () => ({ ...db, end: async () => {} });
      const running = watch({
        main: p.main,
        facts: { ...pickupFacts, where },
        env: p.env,
        connect: opened,
        hub,
      });
      try {
        const by = Date.now() + scaledWait(5000);
        while (!(await untaken()).every((id) => id !== other.id) && Date.now() < by)
          await new Promise((r) => setTimeout(r, 50));
        expect(await untaken()).toEqual([led.id, unnamed.id].toSorted());
      } finally {
        unlinkSync(lock);
        // The watcher stays up while a session here is live.
        for (const name of ["lead-tides", "prd-kiln"])
          unlinkSync(join(p.main, ".loops", ".sessions", `${name}.json`));
        await running;
        for (const l of process.listeners("SIGTERM")) if (!term.includes(l)) process.off("SIGTERM", l);
        for (const l of process.listeners("exit")) if (!exits.includes(l)) process.off("exit", l);
      }
    },
    scaledWait(30_000),
  );

  it(
    "delivers a message synced for its project within 3 s, in one process on one PGlite",
    async () => {
      const p = project();
      const lock = join(p.main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      // This machine leads the project: a message naming no session is its.
      const facts = { ...pickupFacts, where: () => ({ lead: true, holderOf: () => null }) };
      // The watcher's connection is the shared database; closing it must not close that.
      const opened = async () => ({ ...db, end: async () => {} });
      const running = watch({ main: p.main, facts, env: p.env, connect: opened, hub });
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
    },
    scaledWait(30_000),
  );
});
