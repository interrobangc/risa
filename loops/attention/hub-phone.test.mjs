// The phone notices on a test hub (hub-phone.ts): who may send one, when it lapses, and one open alarm per outage.
// Time is moved by changing the stored times. All projects, machines and words are fictional.
// Tests ./hub-phone.ts
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { join } from "node:path";
import { createReader } from "../../types/hub-read.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { CLAIM_SECONDS } from "./hub-asks.ts";

/** @type {string} */ let folder;
/** Two machines' own connections. @type {any} */ let db;
/** @type {any} */ let other;
/** @type {() => Promise<void>} */ let drop;
beforeAll(async () => {
  folder = tempDir("hub-phone-");
  const hub = await freshHub(join(folder, "hub"));
  drop = hub.drop;
  db = await connect(hub.url);
  // A PGlite folder opened twice is two databases: there both machines are the one connection's.
  other = process.env.RISA_TEST_PG_URL ? await connect(hub.url) : db;
});
afterAll(async () => {
  await Promise.all([...new Set([db, other])].map((each) => each?.end()));
  await drop?.();
  removeTemp(folder);
});

const file = (/** @type {any} */ n = {}, on = db) =>
  OPS["phone.file"](on, {
    kind: "ping",
    project: "bakery",
    title: "ovens",
    text: "the bread is out",
    machine: "galley",
    ...n,
  });
const alarm = (/** @type {string} */ tag, /** @type {any} */ n = {}, on = db) =>
  file({ kind: "alarm", tag, text: "the oven is out", ...n }, on);
const claim = (/** @type {string} */ id, machine = "galley", on = db) =>
  OPS["phone.claim"](on, { id, machine });
const sent = (/** @type {string} */ id) => OPS["phone.sent"](db, { id });
const over = (/** @type {any} */ which) =>
  OPS["phone.over"](db, { text: "the oven is back", machine: "galley", ...which });
const back = (/** @type {string} */ id, /** @type {string} */ column, /** @type {number} */ seconds) =>
  db.query(
    `update phone_notices set ${column} = ${column} - make_interval(secs => ${seconds}) where id = $1`,
    [id],
  );
const seen = async () => createReader((text) => db.query(text)).phone_notices();
const tagged = async (/** @type {string} */ tag) =>
  (await seen()).filter((r) => r.tag === tag).map((r) => [r.kind, r.text]);
const GIVEN = { claimed: true, seconds: CLAIM_SECONDS };
const no = (/** @type {string} */ reason) => ({ claimed: false, reason });

it("gives one of two machines claiming at once the notice, and the other once an unsent claim lapsed", async () => {
  const { id } = await file();
  const got = await Promise.all([claim(id, "galley"), claim(id, "pantry", other)]);
  expect(got).toEqual(expect.arrayContaining([GIVEN, no("held")]));
  const [holder, waiting] = got[0].claimed ? ["galley", "pantry"] : ["pantry", "galley"];
  await back(id, "claimed_at", CLAIM_SECONDS - 20);
  expect(await claim(id, waiting)).toEqual(no("held"));
  // Claimed again by its holder, its time runs anew.
  expect(await claim(id, holder)).toEqual(GIVEN);
  await back(id, "claimed_at", CLAIM_SECONDS + 1);
  expect(await claim(id, waiting)).toEqual(GIVEN);
});

it("gives nobody a notice that was sent, failed, lapsed, ended or never was", async () => {
  const ids = [];
  for (const n of [1, 2, 3]) ids.push((await file({ text: `loaf ${n}` })).id);
  const [took, failed, lapsed] = ids;
  const ended = (await alarm("ended")).id;
  expect(await sent(took)).toEqual({ sent: true });
  expect(await OPS["phone.failed"](db, { id: failed, why: "no device" })).toEqual({ failed: true });
  await back(lapsed, "expires_at", 3600);
  await over({ tag: "ended" });
  expect(await Promise.all([took, failed, lapsed, ended, "nobody"].map((id) => claim(id)))).toEqual(
    ["sent", "failed", "closed", "closed", "closed"].map(no),
  );
  // A phone that took it is not undone by a sender that gave up, and one that is gone has no mark.
  expect(await OPS["phone.failed"](db, { id: took, why: "late" })).toEqual({ failed: false });
  expect(await sent("nobody")).toEqual({ sent: false });
  // A reader sees the sent and the failed, not the lapsed or the ended unsent.
  const all = (await seen()).map((r) => r.id);
  expect([took, failed, lapsed, ended].map((id) => all.includes(id))).toEqual([true, true, false, false]);
});

it("lapses each kind in its own time", async () => {
  const hours = async (/** @type {any} */ n) => {
    const { id } = await file(n);
    const row = (await seen()).find((r) => r.id === id);
    return (Date.parse(String(row?.expires_at)) - Date.parse(String(row?.created_at))) / 3_600_000;
  };
  expect([
    await hours({}),
    await hours({ kind: "usage" }),
    await hours({ kind: "alarm", tag: "lapse" }),
  ]).toEqual([1, 12, 24]);
});

it("keeps one open alarm per tag, whichever of two machines files first, and rings anew once it is over", async () => {
  const both = await Promise.all([alarm("hub"), alarm("hub", { machine: "pantry" }, other)]);
  expect(both.map((r) => r.filed).sort()).toEqual([false, true]);
  expect(both[0].id).toBe(both[1].id);
  const second = both.find((r) => !r.filed);
  expect(second?.open).toMatchObject({ kind: "alarm", tag: "hub", text: "the oven is out", sent_at: null });
  expect((await alarm("dispatcher:bakery")).filed).toBe(true);
  await over({ tag: "hub" });
  const next = await alarm("hub");
  expect([next.filed, next.id === both[0].id]).toEqual([true, false]);
});

it("says an outage is over only where a phone took its alarm", async () => {
  await alarm("quiet");
  expect((await over({ tag: "quiet" })).over).toBeNull();
  expect(await tagged("quiet")).toEqual([]);
  const { id } = await alarm("loud");
  await sent(id);
  const end = await over({ tag: "loud" });
  expect(end).toMatchObject({ ended: id, over: expect.any(String) });
  expect(await tagged("loud")).toEqual([
    ["alarm", "the oven is out"],
    ["over", "the oven is back"],
  ]);
  expect(await over({ tag: "loud" })).toEqual({ ended: null, over: null });
});

it("says so too for an alarm that a phone took just as it ended, once", async () => {
  const { id } = await alarm("late");
  await claim(id);
  expect((await over({ tag: "late" })).over).toBeNull();
  for (const _ of [1, 2]) expect(await sent(id)).toEqual({ sent: true });
  expect((await tagged("late")).map(([kind]) => kind)).toEqual(["alarm", "over"]);
});

it("takes one that rang while the hub was down as sent, once, and marks another machine's open one so", async () => {
  const rang = { id: "galley-1", createdAt: new Date(Date.now() - 600_000).toISOString() };
  const sentAt = rang.createdAt;
  for (const _ of [1, 2])
    expect(await alarm("outage", { ...rang, sentAt })).toEqual({ id: "galley-1", filed: true });
  expect(await claim("galley-1")).toEqual(no("sent"));
  const unsent = await alarm("outage-2");
  expect(await alarm("outage-2", { id: "pantry-1", sentAt })).toMatchObject({ id: unsent.id, filed: false });
  expect(await claim(unsent.id)).toEqual(no("sent"));
});

it("ends with another machine's one that rang from here for the same outage, so it is over once", async () => {
  const made = new Date(Date.now() - 600_000).toISOString();
  const rang = (/** @type {string} */ id) => alarm("twice", { id, createdAt: made, sentAt: made });
  await rang("galley-2");
  await over({ tag: "twice" });
  expect(await rang("pantry-2")).toEqual({ id: "pantry-2", filed: true });
  expect(await over({ id: "pantry-2" })).toEqual({ ended: null, over: null });
  expect((await tagged("twice")).filter(([kind]) => kind === "over")).toHaveLength(1);
});

it("forgets an agent's alarm after its day, no other's, and no notice under 30 days old", async () => {
  const open = async () => (await OPS["phone.open"](db, {})).map((/** @type {any} */ r) => r.tag);
  const old = { createdAt: new Date(Date.now() - 25 * 3_600_000).toISOString() };
  await alarm("agent", old);
  await alarm("machine:pantry", old);
  expect(await open()).toEqual(expect.arrayContaining(["machine:pantry"]));
  expect(await open()).not.toContain("agent");
  expect((await alarm("agent")).filed).toBe(true);
  const count = async () => Number((await db.query("select count(*) as n from phone_notices"))[0].n);
  const { id } = await file({ createdAt: new Date(Date.now() - 31 * 86_400_000).toISOString() });
  const before = await count();
  await file();
  expect(await count()).toBe(before);
  expect(await db.query("select 1 from phone_notices where id = $1", [id])).toEqual([]);
});

it("lists for another sender only alarms and overs left unsent, that nobody holds", async () => {
  await db.exec("delete from phone_notices");
  await file();
  const waits = (await alarm("a")).id;
  const held = (await alarm("b")).id;
  await claim(held);
  for (const id of [waits, held]) await back(id, "created_at", 130);
  await alarm("fresh");
  const unsent = async () =>
    (await OPS["phone.unsent"](db, { seconds: 120 })).map((/** @type {any} */ r) => r.id);
  expect(await unsent()).toEqual([waits]);
  await back(held, "claimed_at", CLAIM_SECONDS + 1);
  expect(await unsent()).toEqual([waits, held]);
});

it("lets a new outage ring where an alarm of its tag was never ended, its time past", async () => {
  const lost = await alarm("machine:cellar");
  await sent(lost.id);
  expect(await alarm("machine:cellar", {}, other)).toMatchObject({ filed: false });
  await back(lost.id, "expires_at", 24 * 3600 + 1);
  // Another tag's filing leaves it: its machine may still end it.
  await alarm("machine:attic");
  expect(await alarm("machine:cellar", { id: "again" })).toEqual({ id: "again", filed: true });
  expect(await over({ id: lost.id })).toEqual({ ended: null, over: null });
});

it("takes one that rang with the hub down for the outage of its tag that is open, however old", async () => {
  const old = await alarm("hub-gone");
  await sent(old.id);
  await back(old.id, "expires_at", 24 * 3600 + 1);
  const late = await alarm("hub-gone", { id: "late", sentAt: new Date().toISOString() }, other);
  expect(late).toMatchObject({ filed: false, id: old.id });
  expect((await over({ id: old.id })).over).toBeTruthy();
  expect((await tagged("hub-gone")).filter(([kind]) => kind === "over")).toHaveLength(1);
});
