// Each console send's delivery state (fleet_read.console_delivery, 022-console-delivery.sql),
// on one freshHub for the file: a send written and moved through the hub's own ops reads
// queued, delivered, shown, read or dropped, at each step the state its sender's own read
// (messages.sent) gives the same row. Projects, machines and sessions are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";
const T2 = "2026-12-01T09:10:00.000Z";
const FROM = { project: "console", machine: "deck", session: "console" };

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("console-delivery");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

/** A console send ID to PROJECT, signed with console id CID. */
const send = (/** @type {string} */ id, /** @type {string} */ project, /** @type {string} */ cid) => ({
  id,
  from: FROM,
  to: project,
  text: `about ${id}`,
  sentAt: T0,
  via: "console",
  console: { id: cid, to: project, sentAt: T0, sig: "ab" },
});

/** The view's row for message ID (by its console id CID), or undefined. */
async function delivery(/** @type {string} */ cid) {
  const rows = await db.query("select * from fleet_read.console_delivery where console_id = $1", [cid]);
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0];
}

/** The state the sender's own read gives message ID. */
async function senderState(/** @type {string} */ id) {
  const { rows } = await OPS["messages.sent"](db, { project: FROM.project });
  return rows.find((/** @type {any} */ r) => r.record.id === id)?.state;
}

/** The view's state for CID, checked against the sender's read of ID. */
async function stateOf(/** @type {string} */ id, /** @type {string} */ cid) {
  const row = await delivery(cid);
  expect(row.state).toBe(await senderState(id));
  return row;
}

describe("console_delivery", () => {
  it("a console send reads queued, delivered once filed, shown, then read, as its sender reads it", async () => {
    const at = { project: "pantry", machine: "galley", box: "pantry-baker" };
    await OPS["messages.sync"](db, { entries: [send("cd-1", "pantry", "c-1")] });
    const queued = await stateOf("cd-1", "c-1");
    expect(queued).toMatchObject({
      project: "pantry",
      box: null,
      num: null,
      state: "queued",
      taken_at: null,
    });

    await OPS["mailbox.file"](db, {
      project: "pantry",
      machine: "galley",
      entries: [{ id: "cd-1", box: "pantry-baker", verified: true }],
      now: T1,
    });
    const filed = await stateOf("cd-1", "c-1");
    expect(filed).toMatchObject({ box: "pantry-baker", num: 1, state: "delivered", shown_at: null });
    expect(new Date(filed.taken_at).toISOString()).toBe(T1);
    expect(Number(filed.seq)).toBeGreaterThan(0);
    expect(new Date(filed.sent_at).toISOString()).toBe(T0);

    await OPS["mailbox.shown"](db, {
      ...at,
      entries: [{ num: 1 }],
      who: { session: "pantry-baker", started: T0 },
      now: T1,
    });
    const shown = await stateOf("cd-1", "c-1");
    expect(shown.state).toBe("delivered");
    expect(new Date(shown.shown_at).toISOString()).toBe(T1);

    await OPS["mailbox.done"](db, { ...at, num: 1, now: T2 });
    const read = await stateOf("cd-1", "c-1");
    expect(read.state).toBe("read");
    expect(new Date(read.read_at).toISOString()).toBe(T2);
  });

  it("a dropped console send reads dropped, as its sender reads it", async () => {
    await OPS["messages.sync"](db, { entries: [send("cd-2", "cellar", "c-2")] });
    await OPS["messages.drop"](db, { id: "cd-2", reason: "no such session", now: T1 });
    const row = await stateOf("cd-2", "c-2");
    expect(row.state).toBe("dropped");
    expect(new Date(row.dropped_at).toISOString()).toBe(T1);
  });

  it("lists no message that isn't a console send to a project", async () => {
    await OPS["messages.sync"](db, {
      entries: [
        { id: "cd-plain", from: FROM, to: "attic", text: "plain", sentAt: T0, console: { id: "c-plain" } },
        { ...send("cd-back", "console", "c-back") },
      ],
    });
    const rows = await db.query(
      "select console_id from fleet_read.console_delivery where project in ('attic', 'console')",
    );
    expect(rows).toEqual([]);
  });
});
