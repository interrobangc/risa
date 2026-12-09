// The outbox (loops/outbox.mjs) and a send through the hub (loops/message.mjs send with
// `messages` in the store's marker): a temp bare repo standing in for the inbox store, a
// sender project with `inbox`, a `pglite:` hub folder reached through hubCall's child, and
// a temp HOME, so the outbox and the hub state file are the test's, never ~/.risa. The
// projects (bakery, faraway) and machines (mac-a, mac-b, mac-c) are fictional; mac-a signs
// with one key file across the tests, as the hub holds one key per machine.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { verifyEnvelope } from "./envelope.mjs";
import { connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { HOMES_FILE } from "./home.mjs";
import { MARKER_FILE, QUIET_MS, defaultHub, markerText } from "./live-backend.mjs";
import { consoleTo, send } from "./message.mjs";
import { MAX_QUEUED, MessageError, consoleSig, storeFileFor } from "./messages.mjs";
import { KEEP_MS, drain, entries, outboxDir, put } from "./outbox.mjs";
import { removeTemp, tempDir, testTempDir } from "./test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.mjs", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const DAY = 24 * 60 * 60_000;

const root = realpathSync(tempDir("message-outbox-"));
afterAll(() => removeTemp(root));
// One machine key for mac-a across the tests: the hub holds one key per machine.
const MAC_A_KEY = join(root, "mac-a.key");

/** A migrated PGlite folder's URL; one per hub (a new folder takes about 2 s). */
async function newHub(/** @type {string} */ name) {
  const folder = join(root, name);
  const db = await connect(`pglite:${folder}`);
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
  return `pglite:${folder}`;
}

/** FN on the hub at URL, its connection closed after (PGlite serves one process at a time). */
async function onHub(/** @type {string} */ url, /** @type {(db: any) => Promise<any>} */ fn) {
  const db = await connect(url);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
const hubIds = (/** @type {string} */ url) =>
  onHub(url, async (db) => (await db.query("select id from messages order by id")).map((r) => r.id));

let hub = "";
let emptyHub = "";
beforeAll(async () => {
  hub = await newHub("hub");
  emptyHub = await newHub("empty-hub");
}, 60_000);

let n = 0;
/** A fictional outbox record to faraway, sent at AT. */
const record = (at = new Date().toISOString(), text = "the proofer is fixed") => ({
  id: `mac-a-${Date.parse(at)}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "bakery", machine: "mac-a", session: null },
  to: "faraway",
  text,
  sentAt: at,
});

/**
 * A sender (bakery, with `inbox`) on mac-a, a bare store whose homes put faraway on mac-b,
 * and MARKER in the store (its text, or none). Returns the CLI runner and the store probes.
 */
function sender(
  /** @type {string | null} */ marker,
  homes = {},
  /** @type {(remote: string) => string[]} */ repos = () => [],
  ownInbox = true,
) {
  const dir = testTempDir("message-outbox-sender-");
  const remote = join(dir, "store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const main = join(dir, "bakery");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "bakery", ...(ownInbox ? { inbox: { repo: remote } } : {}) }),
  );
  const machineFile = join(dir, "machine.json");
  writeFileSync(
    machineFile,
    JSON.stringify({ repos: [{ path: main }, ...repos(remote).map((path) => ({ path }))] }),
  );
  const home = join(dir, "home");
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: home,
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "mac-a",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: join(dir, "box"),
    RISA_SESSION: "backlog",
    RISA_HUB_URL: hub,
    RISA_MACHINE_KEY: MAC_A_KEY,
  };
  const store = storeFor(remote, { env });
  store.write(
    HOMES_FILE,
    () => `${JSON.stringify({ faraway: { machine: "mac-b", since: "2026-11-28T10:00:00Z" }, ...homes })}\n`,
    "home: faraway on mac-b",
    { log: () => {} },
  );
  if (marker !== null) store.write(MARKER_FILE, () => marker, "fixture marker", { log: () => {} });
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  const probe = () =>
    storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(dir, `probe-${n++}`) } }).read(
      storeFileFor("faraway"),
    );
  const run = (/** @type {string} */ text, extra = {}, /** @type {string[]} */ args = []) =>
    spawnSync(process.execPath, [CLI, "message", "faraway", text, "--main", main, ...args], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  return { env, main, remote, run, head, probe, outbox: outboxDir(env), state: join(home, ".risa") };
}

describe("send with no marker", () => {
  it("writes the store's queue file as today and makes no outbox file", () => {
    const s = sender(null);
    const r = s.run("tell me when the fix ships", { RISA_HUB_URL: DEAD });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent to faraway through the inbox store (home: mac-b)");
    expect(JSON.parse(s.probe() ?? "[]")).toMatchObject([
      { to: "faraway", text: "tell me when the fix ships" },
    ]);
    expect(existsSync(s.outbox)).toBe(false);
  });
});

describe("send with messages in the marker", () => {
  it("leaves the store's queue file untouched; the hub holds the row and the outbox the entry until it's taken", async () => {
    const s = sender(markerText(["messages"]));
    const before = s.head();
    const r = s.run("the oven timer is back");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent to faraway through the inbox store (home: mac-b)");
    expect(s.head()).toBe(before);
    expect(s.probe()).toBeNull();
    // Stamped synced (never sent): the hub's row is the record without it.
    const [{ syncedAt, ...entry }] = entries({ dir: s.outbox });
    expect(syncedAt).toEqual(expect.any(String));
    expect(entry).toMatchObject({
      to: "faraway",
      text: "the oven timer is back",
      from: { project: "bakery", machine: "mac-a", session: "backlog" },
    });
    expect(readdirSync(s.outbox)).toEqual([`${entry.id}.json`]);
    const rows = await onHub(hub, (db) => OPS["messages.untaken"](db, { project: "faraway" }));
    expect(rows.records).toContainEqual(entry);

    // Taken on the hub, the next drain removes it.
    await onHub(hub, (db) => OPS["messages.taken"](db, { ids: [entry.id] }));
    expect(drain({ dir: s.outbox, env: s.env, log: () => {} })).toEqual({ sent: true });
    expect(entries({ dir: s.outbox })).toEqual([]);
  });

  it("with the hub unreachable exits 0 and says queued; a later drain with the hub back inserts it", async () => {
    const s = sender(markerText(["messages"]));
    const r = s.run("the glaze recipe changed", { RISA_HUB_URL: DEAD });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(
      "queued to faraway in this machine's outbox: the hub isn't answering, and it is sent when it does (home: mac-b)",
    );
    expect(r.stderr).toMatch(/fleet: the hub can't serve the messages/);
    const [entry] = entries({ dir: s.outbox });
    expect(entry).toMatchObject({ to: "faraway", text: "the glaze recipe changed" });
    expect(await hubIds(hub)).not.toContain(entry.id);

    /** @type {string[]} */
    const lines = [];
    const back = drain({
      dir: s.outbox,
      env: s.env,
      log: (l) => void lines.push(l),
      now: Date.now() + QUIET_MS + 1000,
    });
    expect(back).toEqual({ sent: true });
    expect(lines).toEqual(["fleet: the hub is back: the outbox is sent to it again"]);
    expect(await hubIds(hub)).toContain(entry.id);
    expect(entries({ dir: s.outbox })).toEqual([{ ...entry, syncedAt: expect.any(String) }]);
  });

  it("refuses a send past MAX_QUEUED outbox entries for the project, writing nothing", () => {
    const s = sender(markerText(["messages"]));
    const at = new Date().toISOString();
    for (let i = 0; i < MAX_QUEUED; i++) put(record(at), { dir: s.outbox });
    const r = s.run("one too many", { RISA_HUB_URL: DEAD });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`the outbox for faraway already holds ${MAX_QUEUED} messages`);
    expect(entries({ dir: s.outbox })).toHaveLength(MAX_QUEUED);
  });
});

/** MACHINE's public key on the hub, or undefined. @param {string} machine */
const keyOn = (machine) =>
  onHub(hub, async (db) => (await OPS["keys.get"](db, { machines: [machine] })).keys[machine]);

/**
 * A peer checkout NAME on this machine with a backlog session record, its `inbox` REMOTE (none:
 * no inbox), its inbox FILE (none: `<name>.md`).
 */
function peerCheckout(
  /** @type {string} */ name,
  /** @type {string | null} */ remote = null,
  /** @type {string | null} */ file = null,
) {
  const peer = join(testTempDir("message-outbox-peer-"), name);
  mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(peer, "risa.json"),
    JSON.stringify({
      ...fixture,
      name,
      ...(remote ? { inbox: { repo: remote, ...(file ? { file } : {}) } } : {}),
    }),
  );
  writeFileSync(join(peer, ".loops", ".sessions", "backlog.json"), JSON.stringify({ kind: "backlog" }));
  return peer;
}

describe("the signed send, messages on the hub", () => {
  it("signs the record with the published key; a changed to or session no longer verifies", async () => {
    const s = sender(markerText(["messages"]));
    const r = s.run("the starter needs feeding", {}, ["--to", "coordinator"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(statSync(MAC_A_KEY).mode & 0o777).toBe(0o600);
    const [entry] = entries({ dir: s.outbox });
    expect(entry).toMatchObject({ to: "faraway", session: "coordinator", from: { machine: "mac-a" } });
    const rows = await onHub(hub, (db) => OPS["messages.untaken"](db, { project: "faraway" }));
    const row = rows.records.find((/** @type {any} */ m) => m.id === entry.id);
    const key = await keyOn("mac-a");
    expect(verifyEnvelope(row, key)).toBe(true);
    expect(verifyEnvelope({ ...row, to: "bakery" }, key)).toBe(false);
    expect(verifyEnvelope({ ...row, session: "backlog" }, key)).toBe(false);
    expect(verifyEnvelope({ ...row, from: { ...row.from, project: "faraway" } }, key)).toBe(false);
  });

  it("publishes the machine key once over two sends", async () => {
    const s = sender(markerText(["messages"]));
    const env = { ...s.env, RISA_MACHINE_NAME: "mac-c", RISA_MACHINE_KEY: join(s.state, "mac-c.key") };
    /** @type {string[]} */
    const ops = [];
    const real = defaultHub(env);
    const spy = (/** @type {string} */ op, /** @type {any} */ args) => {
      ops.push(op);
      return real(op, args);
    };
    for (const text of ["the first loaf is out", "the second loaf is out"])
      send({ main: s.main, project: "faraway", text, env, hub: spy, log: () => {} });
    expect(ops.filter((op) => op === "keys.publish")).toHaveLength(1);
    const key = await keyOn("mac-c");
    expect(key).toBeTypeOf("string");
    expect(entries({ dir: s.outbox }).every((e) => verifyEnvelope(e, key))).toBe(true);
  });

  it("sends to its own project, on this machine, through the outbox and files no mailbox", () => {
    const s = sender(markerText(["messages"]), {
      bakery: { machine: "mac-a", since: "2026-11-28T10:00:00Z" },
    });
    const line = send({
      main: s.main,
      project: "bakery",
      text: "the flour order is in",
      to: "backlog",
      env: s.env,
      log: () => {},
    });
    expect(line).toBe("sent to bakery through the inbox store (home: mac-a)");
    expect(entries({ dir: s.outbox })).toMatchObject([
      { to: "bakery", session: "backlog", text: "the flour order is in", sig: expect.any(String) },
    ]);
    expect(existsSync(join(s.main, ".loops"))).toBe(false);
    expect(existsSync(s.env.RISA_MESSAGES_DIR)).toBe(false);
  });

  it("files a send to a same-machine peer with no inbox store in its mailbox, not the outbox", () => {
    const peer = peerCheckout("pantry");
    const s = sender(markerText(["messages"]), {}, () => [peer]);
    const line = send({
      main: s.main,
      project: "pantry",
      text: "the yeast is low",
      env: s.env,
      log: () => {},
    });
    expect(line).toMatch(/^sent \S+ to pantry \(this machine\)$/);
    expect(readdirSync(join(peer, ".loops", ".messages")).length).toBeGreaterThan(0);
    expect(entries({ dir: s.outbox })).toEqual([]);
  });

  it("files a send to its own project with no inbox of its own in its mailbox, though the machine's store is on the hub", () => {
    const s = sender(
      markerText(["messages"]),
      { bakery: { machine: "mac-a", since: "2026-11-28T10:00:00Z" } },
      (remote) => [peerCheckout("pantry", remote)],
      false,
    );
    const line = send({
      main: s.main,
      project: "bakery",
      text: "the flour order is in",
      env: s.env,
      log: () => {},
    });
    expect(line).toMatch(/^sent \S+ to bakery \(this machine\)$/);
    expect(readdirSync(s.env.RISA_MESSAGES_DIR ?? "").length).toBeGreaterThan(0);
    expect(entries({ dir: s.outbox })).toEqual([]);
    // The fallback store is the live one: a send through it goes to the hub.
    send({ main: s.main, project: "faraway", text: "the oven is free", env: s.env, log: () => {} });
    expect(entries({ dir: s.outbox })).toMatchObject([{ to: "faraway" }]);
  });

  it("sends to a same-machine peer whose own inbox is the live store signed through the outbox", async () => {
    let peer = "";
    const s = sender(
      markerText(["messages"]),
      { pantry: { machine: "mac-a", since: "2026-11-28T10:00:00Z" } },
      (remote) => [(peer = peerCheckout("pantry", remote))],
    );
    send({ main: s.main, project: "pantry", text: "the yeast is low", env: s.env, log: () => {} });
    const [entry] = entries({ dir: s.outbox });
    expect(entry).toMatchObject({ to: "pantry", text: "the yeast is low" });
    expect(verifyEnvelope(entry, await keyOn("mac-a"))).toBe(true);
    expect(existsSync(join(peer, ".loops", ".messages"))).toBe(false);
  });

  it("queues a store-routed send to a project whose checkout here has no inbox in the store, not the hub (RISA-2441)", () => {
    const peer = peerCheckout("pantry");
    const s = sender(
      markerText(["messages"]),
      {
        pantry: { machine: "mac-b", since: "2026-11-28T10:00:00Z" },
        bakery: { machine: "mac-b", since: "2026-11-28T10:00:00Z" },
      },
      () => [peer],
      false,
    );
    for (const project of ["pantry", "bakery"])
      send({ main: s.main, project, text: "the yeast is low", env: s.env, log: () => {} });
    expect(entries({ dir: s.outbox })).toEqual([]);
    const queued = (/** @type {string} */ p) =>
      storeFor(s.remote, {
        env: { ...s.env, RISA_INBOX_STORE: join(s.state, `probe-${p}`) },
      }).read(storeFileFor(p));
    expect(queued("pantry")).toContain("the yeast is low");
    expect(queued("bakery")).toContain("the yeast is low");
  });

  it("fetches a peer's own inbox store whose clone here predates its cutover before judging it (RISA-2442)", () => {
    const dir = testTempDir("message-outbox-pantry-store-");
    const pantryStore = join(dir, "pantry.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", pantryStore]);
    let peer = "";
    const s = sender(
      markerText(["messages"]),
      { pantry: { machine: "mac-a", since: "2026-11-28T10:00:00Z" } },
      () => [(peer = peerCheckout("pantry", pantryStore))],
    );
    // This machine's clone of pantry's store is made before the store moves to the hub.
    expect(storeFor(pantryStore, { env: s.env }).read(MARKER_FILE)).toBeNull();
    storeFor(pantryStore, { env: { ...s.env, RISA_INBOX_STORE: join(dir, "elsewhere") } }).write(
      MARKER_FILE,
      () => markerText(["messages"]),
      "cutover",
      { log: () => {} },
    );
    send({ main: s.main, project: "pantry", text: "the yeast is low", env: s.env, log: () => {} });
    expect(entries({ dir: s.outbox })).toMatchObject([{ to: "pantry", text: "the yeast is low" }]);
    expect(existsSync(join(peer, ".loops", ".messages"))).toBe(false);
  });

  it("says so when a peer's own inbox store can't be read, and files the send in its mailbox", () => {
    let peer = "";
    const s = sender(
      markerText(["messages"]),
      { pantry: { machine: "mac-a", since: "2026-11-28T10:00:00Z" } },
      () => [(peer = peerCheckout("pantry", join(testTempDir("message-outbox-gone-"), "gone.git")))],
    );
    /** @type {string[]} */
    const lines = [];
    send({
      main: s.main,
      project: "pantry",
      text: "the yeast is low",
      env: s.env,
      log: (l) => lines.push(l),
    });
    expect(lines).toHaveLength(1);
    expect(readdirSync(join(peer, ".loops", ".messages")).length).toBeGreaterThan(0);
    expect(entries({ dir: s.outbox })).toEqual([]);
  });

  it("sends to a peer by its config name where its store name sends (RISA-2429)", () => {
    const s = sender(
      markerText(["messages"]),
      { larder: { machine: "mac-a", since: "2026-11-28T10:00:00Z" } },
      (remote) => [peerCheckout("pantry", remote, "larder.md")],
    );
    for (const project of ["larder", "pantry"])
      send({ main: s.main, project, text: `the yeast is low (${project})`, env: s.env, log: () => {} });
    expect(entries({ dir: s.outbox }).map((e) => e.to)).toEqual(["larder", "larder"]);
  });

  it("queues a store-routed send in the recipient's own unhubbed store, never the sender's (RISA-3039)", () => {
    const dir = testTempDir("message-outbox-other-store-");
    const pantryStore = join(dir, "pantry.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", pantryStore]);
    const s = sender(
      markerText(["messages"]),
      {
        pantry: { machine: "mac-b", since: "2026-11-28T10:00:00Z" },
        cellar: { machine: "mac-b", since: "2026-11-28T10:00:00Z" },
      },
      () => [peerCheckout("pantry", pantryStore), peerCheckout("cellar", join(dir, "gone.git"))],
    );
    send({ main: s.main, project: "pantry", text: "the yeast is low", env: s.env, log: () => {} });
    const read = (/** @type {string} */ remote, /** @type {string} */ p) =>
      storeFor(remote, { env: { ...s.env, RISA_INBOX_STORE: join(dir, `probe-${n++}`) } }).read(
        storeFileFor(p),
      );
    expect(read(pantryStore, "pantry")).toContain("the yeast is low");
    expect(read(s.remote, "pantry")).toBeNull();
    expect(entries({ dir: s.outbox })).toEqual([]);
    // Its own store unreadable: refused, never filed in the sender's.
    expect(() =>
      send({ main: s.main, project: "cellar", text: "the yeast is low", env: s.env, log: () => {} }),
    ).toThrow(MessageError);
    expect(read(s.remote, "cellar")).toBeNull();
  });

  it("republishes the machine key once the hub or the key changes after a publish (RISA-2434)", async () => {
    const rebuilt = await newHub("rebuilt-hub");
    const s = sender(markerText(["messages"]));
    const env = { ...s.env, RISA_MACHINE_NAME: "mac-d", RISA_MACHINE_KEY: join(s.state, "mac-d.key") };
    /** @type {string[]} */
    const ops = [];
    const spy = (/** @type {Record<string, string | undefined>} */ e) => {
      const real = defaultHub(e);
      return (/** @type {string} */ op, /** @type {any} */ args) => {
        ops.push(op);
        return real(op, args);
      };
    };
    const publishes = () => ops.filter((op) => op === "keys.publish").length;
    send({ main: s.main, project: "faraway", text: "the first loaf", env, hub: spy(env), log: () => {} });
    expect(publishes()).toBe(1);
    // A new hub URL: published there before the send.
    const moved = { ...env, RISA_HUB_URL: rebuilt };
    send({
      main: s.main,
      project: "faraway",
      text: "the second loaf",
      env: moved,
      hub: spy(moved),
      log: () => {},
    });
    expect(publishes()).toBe(2);
    expect(
      await onHub(rebuilt, async (db) => (await OPS["keys.get"](db, { machines: ["mac-d"] })).keys["mac-d"]),
    ).toBeTypeOf("string");
    // A new key: published again, and the hub's refusal of it is loud.
    unlinkSync(env.RISA_MACHINE_KEY);
    expect(() =>
      send({
        main: s.main,
        project: "faraway",
        text: "the third loaf",
        env: moved,
        hub: spy(moved),
        log: () => {},
      }),
    ).toThrow(MessageError);
    expect(publishes()).toBe(3);
  });

  it("signs a console message queued for another machine and keeps its console HMAC", async () => {
    const s = sender(markerText(["messages"]));
    const consoleKey = Buffer.alloc(32, 7);
    const fields = {
      id: "console-oven-1",
      to: "slice-oven-2",
      text: "how is the oven slice?",
      sentAt: "2026-12-06T09:00:00.000Z",
    };
    const signed = { ...fields, sig: consoleSig(consoleKey, fields) };
    const line = consoleTo(s.main, JSON.stringify(signed), { env: s.env, log: () => {} });
    expect(line).toContain("queued console message console-oven-1 for slice-oven-2");
    const [entry] = entries({ dir: s.outbox });
    expect(entry).toMatchObject({ to: "bakery", session: "slice-oven-2", via: "console", console: signed });
    expect(entry.console.sig).toBe(consoleSig(consoleKey, entry.console));
    expect(verifyEnvelope(entry, await keyOn("mac-a"))).toBe(true);
  });
});

describe("drain", () => {
  const box = () => join(testTempDir("message-outbox-box-"), "outbox");

  it("inserts again an entry the hub lacks (a new, empty hub)", async () => {
    const dir = box();
    const entry = record();
    put(entry, { dir });
    const env = { ...process.env, RISA_HUB_URL: emptyHub };
    expect(drain({ dir, env, log: () => {} })).toEqual({ sent: true });
    expect(await hubIds(emptyHub)).toContain(entry.id);
    expect(entries({ dir })).toEqual([{ ...entry, syncedAt: expect.any(String) }]);
  });

  it("removes an entry over 7 days old the hub doesn't hold with one log line and never sends it", async () => {
    const dir = box();
    const now = Date.now();
    const old = record(new Date(now - KEEP_MS - DAY).toISOString(), "a week too late");
    put(old, { dir });
    /** @type {string[]} */
    const lines = [];
    const log = (/** @type {string} */ l) => void lines.push(l);
    // The hub is asked only which stale ids it holds: none.
    const noneHeld = (/** @type {string} */ op, /** @type {any} */ args) => {
      expect([op, args]).toEqual(["messages.sync", { entries: [], check: [old.id], accepted: true }]);
      return { taken: [], held: [] };
    };
    expect(drain({ dir, hub: noneHeld, log, now })).toEqual({ sent: true });
    expect(entries({ dir })).toEqual([]);
    // Today's line, beside the one saying its notice can't be filed (message-drops.test.mjs).
    expect(
      lines.filter((l) => l.includes(`message ${old.id} to faraway was not sent within 7 days`)),
    ).toHaveLength(1);

    // Beside a fresh one, into the empty hub: only the fresh one goes in.
    const stale = record(new Date(now - KEEP_MS - DAY).toISOString(), "also too late");
    const fresh = record(new Date(now).toISOString(), "still in time");
    put(stale, { dir });
    put(fresh, { dir });
    lines.length = 0;
    expect(drain({ dir, env: { ...process.env, RISA_HUB_URL: emptyHub }, log, now })).toEqual({ sent: true });
    expect(lines.filter((l) => l.includes("was not sent within 7 days"))).toHaveLength(1);
    expect(lines.every((l) => l.includes(stale.id))).toBe(true);
    const ids = await hubIds(emptyHub);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain(stale.id);
    expect(ids).not.toContain(old.id);
    expect(entries({ dir })).toEqual([{ ...fresh, syncedAt: expect.any(String) }]);
  });

  it("with the hub down returns down and keeps every entry", () => {
    const dir = box();
    const entry = record();
    put(entry, { dir });
    const r = drain({ dir, env: { ...process.env, RISA_HUB_URL: DEAD }, log: () => {} });
    expect(r).toEqual({ sent: false, down: true });
    expect(entries({ dir })).toEqual([entry]);
  });
});

describe("without node_modules", () => {
  it("outbox.mjs and what it imports load in a bare folder", () => {
    const repo = resolve(fileURLToPath(new URL("..", import.meta.url)));
    const bare = testTempDir("message-outbox-bare-");
    /** @type {Set<string>} */
    const seen = new Set();
    const copy = (/** @type {string} */ file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const to = join(bare, relative(repo, file));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(file, to);
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"(\.{1,2}\/[^"]+)"/gms))
        copy(resolve(dirname(file), m[1]));
    };
    copy(join(repo, "loops/outbox.mjs"));
    expect([...seen].map((f) => relative(repo, f))).toContain("loops/live-backend.mjs");
    const code = `
      const { entries, put } = await import(${JSON.stringify(join(bare, "loops/outbox.mjs"))});
      put({ id: "mac-a-1-aaaaaa", to: "faraway", sentAt: "2026-11-30T09:00:00.000Z" }, { dir: "box" });
      console.log(JSON.stringify(entries({ dir: "box" }).map((e) => e.id)));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: bare,
      env: { PATH: process.env.PATH ?? "", HOME: bare },
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(["mac-a-1-aaaaaa"]);
  });
});
