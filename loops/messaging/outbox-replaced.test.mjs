// Messages queued in an outage by a session that was replaced before the hub was back (outbox.ts, hub-messages.ts):
// each is judged by the launch that wrote it, whoever sends the outbox. The machines and projects are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { replace, sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { drain, entries, put, tellReplaced } from "./outbox.ts";
import { factsOf, sender } from "./send-fixture.ts";
import { sendResult } from "./send.ts";

const root = tempDir("outbox-replaced-");
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await drop();
  removeTemp(root);
});
/** @type {string} */ let dir;
beforeEach(async () => {
  dir = join(testTempDir("outbox-"), "outbox");
  const db = await connect(url);
  try {
    for (const t of ["seats", "seat_launches", "messages"]) await db.query(`delete from ${t}`);
  } finally {
    await db.end();
  }
});

const env = () => ({ ...process.env, RISA_HUB_URL: url, HOME: root });
const hub = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env: env() });
const queue = (/** @type {string} */ id, /** @type {string} */ launch) =>
  put(
    {
      id,
      from: { project: "bakery", machine: "galley", session: "coordinator" },
      to: "mill",
      text: `order ${id}`,
      sentAt: new Date().toISOString(),
      launch,
    },
    { dir },
  );
const go = () => drain({ dir, hub, env: env(), log: () => {} });
const onHub = () => hub("messages.untaken", { project: "mill" }).records;

it("sets a replaced launch's message aside and tells of it once, and delivers a live one's", async () => {
  await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
  await sit(url, { role: "tender", machine: "galley", launch: "t1" });
  queue("old", "g1");
  queue("live", "t1");
  await replace(url, { role: "coordinator", machine: "pantry", launch: "p1" });
  expect(await go()).toMatchObject({ sent: true, replaced: [{ id: "old" }] });
  expect(onHub().map((/** @type {any} */ r) => r.id)).toEqual(["live"]);
  // Who wrote it stays on the machine.
  expect(onHub()[0]).not.toHaveProperty("launch");
  expect(entries({ dir }).map((e) => e.id)).toEqual(["live"]);

  /** @type {{ project: string, text: string }[]} */
  const told = [];
  const tell = (/** @type {boolean} */ ok) =>
    tellReplaced(dir, async (project, { text }) => {
      told.push({ project, text });
      return ok;
    });
  await tell(false);
  await tell(true);
  await tell(true);
  expect(told).toHaveLength(2);
  expect(told[1].project).toBe("bakery");
  expect(told[1].text).toContain("order old");
});

it("leaves a message the hub had before the takeover as it is", async () => {
  await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
  queue("sent", "g1");
  await go();
  await replace(url, { role: "coordinator", machine: "pantry", launch: "p1" });
  expect(await go()).toEqual({ sent: true });
  expect(onHub()).toHaveLength(1);
});

it("tells the replaced session itself that its message wasn't sent, and files no report of it", async () => {
  await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
  await replace(url, { role: "coordinator", machine: "pantry", launch: "p1" });
  const s = sender();
  const o = { ...s.opts, hub, env: { ...s.opts.env, RISA_SEAT_LAUNCH: "g1" } };
  expect(() => sendResult({ project: "faraway", text: "go", ...o }, factsOf())).toThrow(
    /not sent: coordinator of bakery was taken over/,
  );
  expect(s.waiting()).toEqual([]);
  await tellReplaced(o.outbox, async () => {
    throw new Error("nothing to tell");
  });
});
