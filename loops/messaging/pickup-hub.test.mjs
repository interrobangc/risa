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
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { liveSessions, pickupFacts } from "../commands/pickup-facts.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { publicKeyOf, signEnvelope } from "./envelope.ts";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { SESSION_KEEP_MS } from "./deliver-here.ts";
import { KEY_WAIT_MS, PICKUP_SEC, pickup } from "./pickup.ts";
import { CLAIM_MS } from "./hub-messages.ts";
import { BACKOFF_MAX_SEC, HEAD_SEC, WATCH_SEC, hubWatchStep, watch } from "./watcher.ts";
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
 * A project main (sample, with `inbox`) on MACHINE, a bare store holding MARKER (text, or none), a mailbox.
 * Its pickups read where the mail goes from WHERE (default: this machine alone, which leads).
 */
function project(machine = "mac-a", /** @type {string | null} */ marker = markerText(["messages"])) {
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
  if (marker !== null) store.write(MARKER_FILE, () => marker, "fixture marker", { log: quiet });
  const stateDir = join(dir, "state");
  const files = () => (existsSync(box) ? readdirSync(box).filter((f) => /^m\d+\.json$/.test(f)) : []);
  const run = (
    /** @type {any} */ via = hub,
    /** @type {import("./deliver-here.ts").Where | undefined} */ where = undefined,
  ) => pickup({ main, project: PROJECT, out: quiet, env, hub: via, stateDir, liveSessions, where });
  /** A live record for the session NAME on this machine: this test's own process. */
  const live = (/** @type {string} */ name) => {
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    const kind = name === "backlog" || name === "coordinator" ? name : "prd";
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind, pid: process.pid, started }));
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

  it.each(["coordinator", "backlog"])(
    "files a %s row once where the session is live on both machines, whoever comes first (RISA-5448)",
    async (session) => {
      const [old, lead] = [project("mac-a"), project("mac-c")];
      const where = whereOn("mac-c");
      old.live(session);
      lead.live(session);
      const a = rowFor(session);
      await sync([a]);
      // The lead's whole pickup runs after the old machine listed the row and before it claims it.
      const late = async (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "messages.claim") await lead.run(hub, where["mac-c"]);
        return hub(op, args);
      };
      const passed = await old.run(late, where["mac-a"]);
      expect([passed.delivered, passed.removed]).toEqual([[], []]);
      expect([boxOf(old, session), boxOf(lead, session)]).toEqual([[], [a.id]]);
      expect(await untaken()).toEqual([]);
    },
  );

  it("leaves a row another machine claimed and hasn't stamped yet, until that claim is old (RISA-5448)", async () => {
    const [first, second] = [project("mac-a"), project("mac-c")];
    const where = whereOn("mac-c");
    first.live("coordinator");
    second.live("coordinator");
    const a = rowFor("coordinator");
    await sync([a]);
    // The first machine copies it and loses the hub before the stamp.
    const lost = (/** @type {string} */ op, /** @type {any} */ args) =>
      op === "messages.taken" ? Promise.reject(new HubDown("gone")) : hub(op, args);
    await first.run(lost, where["mac-a"]);
    expect([boxOf(first, "coordinator"), await untaken()]).toEqual([[a.id], [a.id]]);
    await second.run(hub, where["mac-c"]);
    expect([boxOf(second, "coordinator"), await untaken()]).toEqual([[], [a.id]]);
    await db.query("update messages set claimed_at = now() - make_interval(secs => $1::float8)", [
      CLAIM_MS / 1000 + 60,
    ]);
    // Its machine never came back: the mail isn't lost.
    await second.run(hub, where["mac-c"]);
    expect([boxOf(second, "coordinator"), await untaken()]).toEqual([[a.id], []]);
  });

  it("copies nothing on a claim it slept through, which another machine may have taken over (RISA-5448)", async () => {
    const p = project("mac-a");
    p.live("coordinator");
    const a = rowFor("coordinator");
    await sync([a]);
    onTestFinished(() => void vi.useRealTimers());
    const slept = async (/** @type {string} */ op, /** @type {any} */ args) => {
      const r = await hub(op, args);
      if (op === "messages.claim") vi.setSystemTime(Date.now() + 10 * 60_000);
      return r;
    };
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    await p.run(slept);
    expect([boxOf(p, "coordinator"), await untaken()]).toEqual([[], [a.id]]);
    vi.useRealTimers();
    await p.run(hub);
    expect(boxOf(p, "coordinator")).toEqual([a.id]);
  });

  it("copies no more of a batch once it slept between two copies (RISA-5448)", async () => {
    const p = project("mac-a");
    p.live("coordinator");
    const [a, b] = [rowFor("coordinator"), rowFor("coordinator")];
    await sync([a, b]);
    onTestFinished(() => void vi.useRealTimers());
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    // The line that says the first is filed: the machine sleeps an hour on it.
    const out = (/** @type {string} */ line) => {
      if (line.startsWith(`pickup: ${a.id}`)) vi.setSystemTime(Date.now() + CLAIM_MS);
    };
    const { main, env, stateDir } = p;
    await pickup({ main, project: PROJECT, out, env, hub, stateDir, liveSessions });
    expect([boxOf(p, "coordinator"), await untaken()]).toEqual([[a.id], [b.id]]);
    vi.useRealTimers();
    await p.run(hub);
    expect(boxOf(p, "coordinator")).toEqual([a.id, b.id]);
  });

  it("copies nothing when the claim can't be made, and as before on a hub with no claims yet", async () => {
    const p = project("mac-a");
    p.live("coordinator");
    const a = rowFor("coordinator");
    await sync([a]);
    const on = (/** @type {() => any} */ claim) => (/** @type {string} */ op, /** @type {any} */ args) =>
      op === "messages.claim" ? claim() : hub(op, args);
    const r = await p.run(on(() => Promise.reject(new HubDown("gone"))));
    expect([r.hubDown, boxOf(p, "coordinator"), await untaken()]).toEqual([true, [], [a.id]]);
    const next = project("mac-a");
    next.live("coordinator");
    await next.run(on(() => ({ ready: false })));
    expect([boxOf(next, "coordinator"), await untaken()]).toEqual([[a.id], []]);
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
  it(
    "delivers a message synced for its project within 3 s, in one process on one PGlite",
    async () => {
      const p = project();
      const lock = join(p.main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      // The watcher's connection is the shared database; closing it must not close that.
      const opened = async () => ({ ...db, end: async () => {} });
      const running = watch({ main: p.main, facts: pickupFacts, env: p.env, connect: opened, hub });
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
