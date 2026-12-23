// `risa message --thread` (direct-messaging-2 slice 9): the hub op messages.thread and
// message.ts threadLines on one hub (freshHub), rows filed through messages.sync. The
// projects (sample, other) and machines (alpha, beta) are fictional.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { threadLines } from "../commands/message-send.ts";
import { createMessage, listMessages, ownMailbox } from "../messaging/messages.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./message.ts", import.meta.url));
const root = tempDir("message-thread-");
const main = join(root, "sample");
/** @type {any} */ let db;
let url = "";
let drop = async () => {};

const env = {
  ...process.env,
  HOME: join(root, "home"),
  RISA_MESSAGES_DIR: join(root, "box"),
  RISA_SESSION: "",
  RISA_SESSION_NAME: "",
};
const hub = (/** @type {string} */ op, /** @type {any} */ args) => /** @type {any} */ (OPS)[op](db, args);
const from = (/** @type {string} */ project, /** @type {string} */ session, machine = "alpha") => ({
  project,
  session,
  machine,
});
/** File one row on the hub. */
const file = (/** @type {any} */ e) => OPS["messages.sync"](db, { entries: [e] });
const lines = async (/** @type {string} */ id) =>
  threadLines({ main, id, env, hub, log: () => {}, stateDir: root });

beforeAll(async () => {
  mkdirSync(main, { recursive: true });
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
  await file({
    id: "h1",
    from: from("sample", "prd-a"),
    to: "other",
    text: "first",
    sentAt: "2026-12-01T10:00:00Z",
  });
  await file({
    id: "h2",
    from: from("other", "backlog", "beta"),
    to: "sample",
    session: "prd-a",
    text: "second",
    sentAt: "2026-12-01T10:05:00Z",
    inReplyTo: "h1",
  });
  await file({
    id: "h3",
    from: from("sample", "prd-a"),
    to: "other",
    text: "third",
    sentAt: "2026-12-01T10:10:00Z",
    inReplyTo: "h2",
  });
  await file({
    id: "h2b",
    from: from("sample", "prd-b"),
    to: "other",
    text: "side reply",
    sentAt: "2026-12-01T10:12:00Z",
    inReplyTo: "h2",
  });
  await file({
    id: "g2",
    from: from("other", "backlog", "beta"),
    to: "sample",
    text: "orphan",
    sentAt: "2026-12-02T10:00:00Z",
    inReplyTo: "gone",
  });
  await file({
    id: "g3",
    from: from("sample", "prd-a"),
    to: "other",
    text: "orphan reply",
    sentAt: "2026-12-02T10:05:00Z",
    inReplyTo: "g2",
  });
  // A loop of replies (c1 and c2 answer each other) and a row answering itself.
  for (const [id, parent] of [
    ["c1", "c2"],
    ["c2", "c1"],
    ["s1", "s1"],
  ])
    await file({
      id,
      from: from("sample", "prd-a"),
      to: "other",
      text: `loop ${id}`,
      sentAt: "2026-12-03T10:00:00Z",
      inReplyTo: parent,
    });
}, scaledWait(60_000));
afterAll(async () => {
  await db?.end();
  await drop();
  removeTemp(root);
});

describe("message --thread", () => {
  it("asked from the middle of a chain across two projects, prints it oldest first with a reply to the second after it", async () => {
    const out = (await lines("h2")).split("\n");
    expect(out.map((l) => l.match(/first|second|third|side reply/)?.[0])).toEqual([
      "first",
      "second",
      "third",
      "side reply",
    ]);
    expect(out[1]).toContain("other/backlog on beta");
    expect(out[1]).toContain("reply to h1");
  });

  it("names a first message gone from the hub, then prints the rest", async () => {
    const out = (await lines("g3")).split("\n");
    expect(out[0]).toBe("first message gone is not on the hub");
    expect(out.slice(1).map((l) => l.match(/orphan reply|orphan/)?.[0])).toEqual(["orphan", "orphan reply"]);
  });

  it("ends the walk of a loop of replies, returning its rows with no missing first message", async () => {
    const texts = (/** @type {any} */ r) => r.rows.map((/** @type {any} */ x) => x.record.text).sort();
    const loop = await hub("messages.thread", { id: "c1" });
    expect(texts(loop)).toEqual(["loop c1", "loop c2"]);
    expect(loop.missing).toBeNull();
    const self = await hub("messages.thread", { id: "s1" });
    expect(texts(self)).toEqual(["loop s1"]);
    expect(self.missing).toBeNull();
    expect(await lines("c2")).not.toContain("not on the hub");
  });

  it("resolves a mailbox id to its hub id", async () => {
    createMessage(ownMailbox(main, env), {
      from: from("other", "backlog", "beta"),
      to: "sample",
      text: "second",
      storeId: "h2",
    });
    const box = ownMailbox(main, env);
    const id = /** @type {any} */ (listMessages(box))[0].id;
    expect(await lines(id)).toBe(await lines("h2"));
  });

  it("refuses an unknown id, and the hub down, by exiting non-zero", async () => {
    await expect(lines("nope")).rejects.toThrow(/nope/);
    const cli = (/** @type {string} */ hubUrl) =>
      runGroup(process.execPath, [CLI, "message", "--thread", "nope", "--main", main], {
        encoding: "utf8",
        env: { ...env, RISA_HUB_URL: hubUrl },
      });
    expect(cli(url).status).not.toBe(0);
    expect(cli("postgres://fleet:secret@127.0.0.1:1/fleet").stderr).toMatch(/hub is down/);
  });
});
