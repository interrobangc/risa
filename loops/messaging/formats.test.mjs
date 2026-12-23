// What older releases and risa-console read (PAGE.md, "Formats that must not change"), field by
// field: a mailbox file as release v0.39.0 wrote it is read, marked and done here, this release's
// files hold the same fields, and so does a hub row's record.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  createMessage,
  listMessages,
  markDelivered,
  markDone,
  markReadSent,
  markShown,
  unsentReads,
} from "./messages.ts";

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
