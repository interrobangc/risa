// What older releases and risa-console read (PAGE.md, "Formats that must not change"), field by
// field: a mailbox file as release v0.39.0 wrote it is read, marked and done here, this release's
// files hold the same fields, and so do a hub row's record and a message sent.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { hereCall, listHere } from "../test-support/hub-mailbox-fixture.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { machineKey, signEnvelope } from "./envelope.ts";
import {
  createMessage,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  markReadSent,
  markShown,
  sessionMailbox,
  unsentReads,
  writeMarker,
} from "./messages.ts";
import { drain, put } from "./outbox.ts";
import { pickup } from "./pickup.ts";
import { send, sendResultHere } from "./send.ts";
import { factsOf, sender } from "./send-fixture.ts";
import { releaseWatchLock, takeWatchLock, watchLockOf } from "./watch-lock.ts";
import { inboxKey, recordWatchedInbox } from "./watch-record.ts";
import { startWatch } from "./watch-start.ts";

const T = Date.parse("2026-11-30T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T + s * 1000).toISOString();
const from = { project: "bakery", machine: "galley", session: "backlog" };
const signed = { id: "c1", to: "backlog", sentAt: at(0), sig: "00" };
const WHO = { session: "miller", started: at(0) };

/** Every field a message may carry, as createMessage takes them. */
const FULL = {
  from,
  to: "mill",
  text: "All fields",
  storeId: "s1",
  via: "console",
  console: signed,
  session: "miller",
  inReplyTo: "p1",
  hubId: "h2",
  verified: true,
  now: T,
};
/** The files v0.39.0 wrote for a plain message once delivered, and for FULL undelivered. */
const PLAIN_FILE = {
  id: "m1",
  storeId: null,
  from,
  to: "mill",
  text: "The flour is in",
  sentAt: at(0),
  deliveredAt: at(1),
  doneAt: null,
  shown: 1,
};
const FULL_FILE = {
  id: "m2",
  storeId: "s1",
  from,
  to: "mill",
  text: "All fields",
  sentAt: at(0),
  deliveredAt: null,
  doneAt: null,
  via: "console",
  console: signed,
  session: "miller",
  inReplyTo: "p1",
  hubId: "h2",
  verified: true,
};
const fileOf = (/** @type {string} */ dir, /** @type {string} */ id) =>
  JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));

describe("a mailbox file", () => {
  it("the last release wrote is listed, shown, done and numbered on from here", () => {
    const dir = join(testTempDir("formats-old"), "box");
    mkdirSync(join(dir, ".seq.d"), { recursive: true });
    writeFileSync(join(dir, ".seq.d", "2"), "");
    for (const m of [PLAIN_FILE, FULL_FILE]) writeFileSync(join(dir, `${m.id}.json`), JSON.stringify(m));
    expect(listMessages(dir, { now: T })).toEqual([PLAIN_FILE, FULL_FILE]);
    expect(markShown(dir, ["m1"], WHO, T + 2000)).toEqual([{ ...PLAIN_FILE, shown: 2, shownTo: [WHO] }]);
    markDone(dir, "m2", T + 3000);
    expect(unsentReads(dir, T + 3000)).toEqual(["h2"]);
    expect(createMessage(dir, { from, to: "mill", text: "Next", now: T })?.id).toBe("m3");
  });

  it("this release writes holds what the last release's does", () => {
    const dir = join(testTempDir("formats-new"), "box");
    createMessage(dir, { from, to: "mill", text: "The flour is in", now: T });
    createMessage(dir, FULL);
    markDelivered(dir, ["m1"], T + 1000);
    expect(fileOf(dir, "m1")).toEqual(PLAIN_FILE);
    expect(fileOf(dir, "m2")).toEqual(FULL_FILE);
    markShown(dir, ["m1"], WHO, T + 2000);
    markDone(dir, "m1", T + 3000);
    expect(fileOf(dir, "m1")).toEqual({ ...PLAIN_FILE, shown: 2, shownTo: [WHO], doneAt: at(3) });
    markDone(dir, "m2", T + 3000);
    markReadSent(dir, ["h2"], T + 4000);
    expect(fileOf(dir, "m2")).toEqual({ ...FULL_FILE, doneAt: at(3), readSent: at(4) });
    expect([readdirSync(dir).sort(), readdirSync(join(dir, ".seq.d"))]).toEqual([
      [".seq.d", "m1.json", "m2.json"],
      ["2"],
    ]);
  });
});

describe("a hub row", () => {
  it("is listed as a mailbox record with the fields the last release gives", async () => {
    const { url, drop } = await freshHub(testTempDir("formats-hub"));
    const db = await connect(url);
    try {
      const { hubId: _, verified, storeId: _s, now: _n, ...sent } = FULL;
      const box = { project: "mill", machine: "galley", box: "miller" };
      await OPS["messages.sync"](db, { entries: [{ ...sent, id: "h2", sentAt: at(0) }] });
      await OPS["mailbox.file"](db, { ...box, entries: [{ id: "h2", box: "miller", verified }], now: at(0) });
      const listed = await OPS["mailbox.list"](db, { ...box, now: at(0) });
      expect(listed).toEqual([{ ...FULL_FILE, id: "m1", storeId: "h2", shown: 0, shownTo: [] }]);
    } finally {
      await db.end();
      await drop();
    }
  });
});

describe("a sent message", () => {
  const HANDED = { to: "mill", session: "miller", inReplyTo: "p1", text: "Two sacks" };

  it("holds the fields the last release sends, and no other", () => {
    const s = sender("down");
    const args = { project: "mill", text: "Two sacks", to: "miller", inReplyTo: "p1", session: "backlog" };
    send({ ...args, now: T, ...s.opts }, factsOf());
    expect(s.waiting()).toEqual([
      {
        ...HANDED,
        id: expect.stringMatching(/^alpha-\d+-\w+$/),
        from: { project: "bakery", machine: "alpha", session: "backlog" },
        sentAt: at(0),
        sig: expect.any(String),
      },
    ]);
  });

  it("by the last release reaches its session here, its signature checked", async () => {
    const { url, drop } = await freshHub(testTempDir("formats-sent"));
    try {
      const main = testTempDir("formats-reader");
      writeMarker(mailboxDir(main), { project: "mill", machine: "galley" });
      const env = {
        RISA_HUB_URL: url,
        RISA_MACHINE_KEY: join(main, "galley.key"),
        RISA_MACHINE_NAME: "galley",
      };
      const key = machineKey(env);
      const now = new Date().toISOString();
      const record = signEnvelope(
        { ...HANDED, id: `galley-${Date.now()}-aa`, from, sentAt: now },
        key.privateKey,
      );
      await hereCall(env)("keys.publish", { machine: "galley", publicKey: key.publicKey });
      await hereCall(env)("messages.sync", { entries: [record] });
      const hub = hereCall(env);
      const liveSessions = () => new Set(["miller"]);
      await pickup({ main, project: "mill", env, hub, out: () => {}, liveSessions });
      expect(await listHere(sessionMailbox(main, "miller", {}), {}, env)).toMatchObject([
        { id: "m1", storeId: record.id, from, text: "Two sacks", inReplyTo: "p1", verified: true },
      ]);
      // And back: what a send here leaves on the hub has the same fields.
      const s = sender();
      const args = { project: "mill", text: "Thanks", to: "miller", inReplyTo: "h1", session: "backlog" };
      const { line } = await sendResultHere({ ...args, ...s.opts, hub }, factsOf());
      expect(line).toMatch(/^sent to mill/);
      const { rows } = await hub("messages.sent", { project: "bakery" });
      const sent = rows.find((/** @type {any} */ r) => r.record.text === "Thanks").record;
      expect(Object.keys(sent).sort()).toEqual(Object.keys(record).sort());
    } finally {
      await drop();
    }
  });
});

describe("the files a release beside this one reads", () => {
  it("an outbox entry is the message, with syncedAt once the hub has it", async () => {
    const dir = testTempDir("formats-outbox");
    const message = { id: "galley-1-aa", from, to: "mill", text: "Two sacks", sentAt: at(0), sig: "00" };
    put(message, { dir });
    expect(readdirSync(dir)).toEqual(["galley-1-aa.json"]);
    expect(fileOf(dir, "galley-1-aa")).toEqual(message);
    const hub = () => ({ accepted: [message.id], taken: [], held: [] });
    await drain({ dir, stateDir: dir, hub, log: () => {}, now: T + 5000, env: {} });
    expect(fileOf(dir, "galley-1-aa")).toEqual({ ...message, syncedAt: expect.any(String) });
  });

  it("the watcher's lock is a pid and a line's end, its start stamp too, its record the inbox and mode", () => {
    const main = testTempDir("formats-watcher");
    const loops = join(main, ".loops");
    const read = (/** @type {string} */ f) => readFileSync(join(loops, f), "utf8");
    startWatch(main, {}, T, { launch: () => 7 });
    expect(takeWatchLock(watchLockOf(main))).toBe(true);
    expect(read(".messages-watch-start")).toBe(`${process.pid}\n`);
    expect(read(".messages-watch.lock")).toBe(`${process.pid}\n`);
    releaseWatchLock(watchLockOf(main));
    const store = { repo: "git@example.com:bakery/inbox.git", file: "mill.md" };
    recordWatchedInbox({ loops }, inboxKey(store, false));
    expect(JSON.parse(read(".messages-watch.json"))).toEqual(store);
    recordWatchedInbox({ loops }, inboxKey(store, true));
    expect(JSON.parse(read(".messages-watch.json"))).toEqual({ ...store, away: true });
    expect(readdirSync(loops).sort()).toEqual([".messages-watch-start", ".messages-watch.json"]);
  });
});
