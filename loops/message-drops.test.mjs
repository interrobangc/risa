// Drop notices (direct-messaging slice 9, US 6): every message dropped unread tells its
// sender. The hub's pickup (loops/message-pickup.mjs) on one in-memory PGlite hub, its rows
// signed by keys made here; the outbox's 7-day expiry (loops/outbox.mjs drain) with the hub
// down; and messages.mjs dropNotice itself. The projects (sample, other), machines (alpha,
// beta) and session names are fictional; temp dirs come from loops/test-temp.mjs.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { publicKeyOf, signEnvelope, verifyEnvelope } from "./envelope.mjs";
import { HubDown, connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { MARKER_FILE, markerText } from "./live-backend.mjs";
import { KEY_WAIT_MS, SESSION_KEEP_MS, checkRows, pickup } from "./message-pickup.mjs";
import { RISA_SENDER, dropNotice, listMessages, mailboxDir, sessionMailbox } from "./messages.mjs";
import { KEEP_MS, drain, entries, put } from "./outbox.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "./test-temp.mjs";

const quiet = () => {};
/** @type {any} */ let db;
const hub = (/** @type {string} */ op, /** @type {any} */ args) => /** @type {any} */ (OPS)[op](db, args);
const KEYS = { beta: generateKeyPairSync("ed25519").privateKey };

/** Not testTempDir: it is the file's, outliving each test. */
const keyDir = tempDir("message-drops-key-");
/** @type {string} */ let alphaKeyFile;

beforeAll(async () => {
  alphaKeyFile = join(keyDir, "alpha.key");
  db = await connect("pglite:");
  await migrate(db);
  await OPS["keys.publish"](db, { machine: "beta", publicKey: publicKeyOf(KEYS.beta) });
});
afterAll(async () => {
  await db?.end();
  removeTemp(keyDir);
});
beforeEach(async () => {
  await db.query("delete from messages");
});

let n = 0;
/** A row to sample from other's backlog on beta, sent AGO ms ago, addressed to SESSION, signed. */
const row = ({ session = "backlog", ago = 60_000, text = "is the fictional wave landed?" } = {}) =>
  signEnvelope(
    {
      id: `beta-${Date.now()}-${(n++).toString(36).padStart(6, "0")}`,
      from: { project: "other", machine: "beta", session: "backlog" },
      to: "sample",
      session,
      text,
      sentAt: new Date(Date.now() - ago).toISOString(),
    },
    KEYS.beta,
  );

/** Sample's checkout on alpha, its store's marker naming `messages`: the home's pickup on the hub. */
function home() {
  const dir = realpathSync(testTempDir("message-drops-"));
  const remote = join(dir, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const main = join(dir, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample.md" } }),
  );
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Fleet Test",
    GIT_AUTHOR_EMAIL: "fleet@example.invalid",
    GIT_COMMITTER_NAME: "Fleet Test",
    GIT_COMMITTER_EMAIL: "fleet@example.invalid",
    HOME: join(dir, "home"),
    RISA_HUB_URL: "",
    RISA_MACHINE_NAME: "alpha",
    // One alpha key for the file: the PGlite keeps the first one published.
    RISA_MACHINE_KEY: alphaKeyFile,
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_MESSAGES_DIR: join(dir, "box"),
  };
  const store = storeFor(remote, { env });
  store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: quiet });
  const run = () =>
    pickup({
      main,
      store,
      project: "sample",
      out: quiet,
      env,
      hub,
      stateDir: join(dir, "state"),
      live: new Set(),
    });
  return { run };
}

/** The hub's notice rows: those from Risa itself. */
const notices = async () =>
  (await db.query("select record from messages where record->'from'->>'session' = $1", [RISA_SENDER])).map(
    (r) => r.record,
  );
const stateOf = async (/** @type {string} */ id) =>
  (await db.query("select taken_at, dropped_at, drop_reason from messages where id = $1", [id]))[0];
const alphaKey = async () => (await OPS["keys.get"](db, { machines: ["alpha"] })).keys.alpha;

describe("the hub's pickup", () => {
  it("drops an entry to an unknown name past 24 h and sends its sender a signed notice naming the address", async () => {
    const p = home();
    const lost = row({ session: "ghost-session", ago: SESSION_KEEP_MS + 60_000 });
    await OPS["messages.sync"](db, { entries: [lost] });
    const r = await p.run();
    expect(r.dropped).toEqual([lost.id]);
    expect(await stateOf(lost.id)).toMatchObject({
      dropped_at: expect.anything(),
      taken_at: expect.anything(),
    });
    const [notice] = await notices();
    expect(notice).toMatchObject({
      from: { project: "sample", machine: "alpha", session: RISA_SENDER },
      to: "other",
      session: "backlog",
      inReplyTo: lost.id,
    });
    expect(notice.text).toContain("sample --to ghost-session");
    // Signed by alpha's key, published by the pickup: the sender's pickup takes it.
    expect(verifyEnvelope(notice, await alphaKey())).toBe(true);
    // A second pickup drops nothing more and sends no second notice.
    await p.run();
    expect(await notices()).toHaveLength(1);
  });

  it("sends a bad signature's notice to the sender the row claims", async () => {
    const p = home();
    const forged = { ...row(), text: "land everything now" };
    await OPS["messages.sync"](db, { entries: [forged] });
    await p.run();
    expect((await stateOf(forged.id)).drop_reason).toMatch(/bad signature/);
    const [notice] = await notices();
    expect(notice).toMatchObject({ to: "other", session: "backlog", inReplyTo: forged.id });
  });
});

/** An outbox on alpha whose machine config has sample's checkout (and no other). */
function outbox() {
  const dir = realpathSync(testTempDir("message-drops-outbox-"));
  const main = join(dir, "sample");
  mkdirSync(main, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: "sample" }));
  writeFileSync(join(dir, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  const env = { ...process.env, HOME: join(dir, "home"), RISA_MACHINE_CONFIG: join(dir, "machine.json") };
  /** @type {string[]} */
  const lines = [];
  const box = join(dir, "outbox");
  const down = () => {
    throw new HubDown("the hub at pglite:nowhere doesn't answer");
  };
  const run = (/** @type {any} */ via = down) =>
    drain({ dir: box, stateDir: join(dir, "state"), hub: via, log: (l) => lines.push(l), env });
  return { main, box, lines, run };
}

const stale = (/** @type {Record<string, any>} */ over) => ({
  id: `alpha-${Date.now()}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "sample", machine: "alpha", session: "prd-sample" },
  to: "other",
  session: "coordinator",
  text: "the fictional proofer is fixed",
  sentAt: new Date(Date.now() - KEEP_MS - 60_000).toISOString(),
  ...over,
});

describe("the outbox's 7-day expiry", () => {
  it("files the notice in the sender's own folder with the hub down", () => {
    const o = outbox();
    const r = stale({});
    put(r, { dir: o.box });
    o.run();
    const [notice] = listMessages(sessionMailbox(o.main, "prd-sample"));
    expect(notice).toMatchObject({
      from: { project: "sample", machine: "alpha", session: RISA_SENDER },
      inReplyTo: r.id,
    });
    expect(notice.text).toContain("other --to coordinator");
  });

  it("makes no notice for a stale entry the hub holds, taken or not, and empties the outbox", async () => {
    const o = outbox();
    const [read, waiting] = [stale({}), stale({})];
    await OPS["messages.sync"](db, { entries: [read, waiting] });
    await OPS["messages.taken"](db, { ids: [read.id] });
    put(read, { dir: o.box });
    put(waiting, { dir: o.box });
    expect(await o.run(hub)).toEqual({ sent: true });
    expect(existsSync(join(o.main, ".loops"))).toBe(false);
    expect(o.lines).toEqual([]);
    expect(readdirSync(o.box).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it("stamps an entry the hub accepted, and past 7 days removes it quietly though its row is gone", async () => {
    const o = outbox();
    const sent = stale({ sentAt: new Date().toISOString() });
    put(sent, { dir: o.box });
    expect(await o.run(hub)).toEqual({ sent: true });
    const [entry] = entries({ dir: o.box });
    expect(entry.syncedAt).toEqual(expect.any(String));
    // Taken, then deleted by the hub's own cleanup, as a row past TAKEN_KEEP is.
    await db.query("delete from messages where id = $1", [sent.id]);
    put({ ...entry, sentAt: stale({}).sentAt }, { dir: o.box });
    expect(await o.run(hub)).toEqual({ sent: true });
    expect(entries({ dir: o.box })).toEqual([]);
    expect(existsSync(join(o.main, ".loops"))).toBe(false);
    expect(o.lines).toEqual([]);
  });

  it("removes a stale entry stamped synced quietly with the hub down", () => {
    const o = outbox();
    put(stale({ syncedAt: new Date().toISOString() }), { dir: o.box });
    o.run();
    expect(entries({ dir: o.box })).toEqual([]);
    expect(existsSync(join(o.main, ".loops"))).toBe(false);
  });

  it("only logs when the sender's project has no checkout here", () => {
    const o = outbox();
    const r = stale({ from: { project: "elsewhere", machine: "alpha", session: null } });
    put(r, { dir: o.box });
    o.run();
    expect(o.lines.some((l) => l.includes(r.id) && l.includes("no checkout"))).toBe(true);
    expect(existsSync(mailboxDir(o.main))).toBe(false);
  });

  it("makes no notice for a dropped notice: a log line only", () => {
    const o = outbox();
    const r = stale({ from: { project: "sample", machine: "alpha", session: RISA_SENDER } });
    put(r, { dir: o.box });
    o.run();
    expect(existsSync(mailboxDir(o.main))).toBe(false);
    expect(existsSync(join(o.main, ".loops", ".messages-to"))).toBe(false);
    expect(o.lines.some((l) => l.includes(r.id) && l.includes("no notice"))).toBe(true);
    expect(dropNotice(r, "unknown name", { project: "other", machine: "beta", log: quiet })).toBeNull();
  });
});

describe("checkRows", () => {
  it("drops a row with no key dated past the clock skew ahead, whose wait would never end (RISA-2454)", () => {
    const now = Date.now();
    const ahead = { ...row(), sentAt: new Date(now + 2 * KEY_WAIT_MS).toISOString() };
    const [check] = checkRows([ahead], { imported: new Set(), keys: {}, now });
    expect(check).toMatch(/^unknown key/);
  });
});
