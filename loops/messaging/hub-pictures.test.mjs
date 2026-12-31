// The pictures of phone chat's messages on the hub (hub-pictures.ts), through the operations hub-console.ts serves, on
// one freshHub for the file. Each test has a project of its own; the pictures are fictional files.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { lineWith } from "../test-support/line-with.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { envelope, pictured, png, switchedProject, takeAsk } from "./console-fixture.ts";
import { MAX_PICTURE_BYTES, MAX_WAITING_BYTES, PICTURES_SINCE } from "./hub-pictures.ts";

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-pictures");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
/** @typedef {ReturnType<typeof pictured>} Pictured */
const send = ({ e, data }, over = {}) => call("console.send", { ...e, data, ...over });
/** The places of message ID's pictures on the hub. */
const kept = async (/** @type {string} */ id) =>
  (await db.query("select n from console_pictures where message = $1 order by n", [id])).map((r) => r.n);
const ids = (/** @type {any} */ taken) => taken.messages.map((/** @type {any} */ m) => m.id);

describe("a message with pictures", () => {
  it("is queued with them once, tells their number, and gives each back by its place", async () => {
    const project = await switchedProject(db);
    const files = [png("a loaf"), png("a bun")];
    const m = pictured(files, { project, text: "" });
    const first = await send(m);
    expect(first.state).toBe("queued");
    expect(await send(m)).toEqual(first);
    expect(await kept(m.e.id)).toEqual([0, 1]);
    const { data, size } = await call("console.picture", { id: m.e.id, n: 1 });
    expect([Buffer.from(data, "base64"), size]).toEqual([files[1], files[1].length]);
    const rest = await call("console.picture", { id: m.e.id, n: 1, from: 8 });
    expect(Buffer.from(rest.data, "base64")).toEqual(files[1].subarray(8));
    expect(await call("console.picture", { id: m.e.id, n: 2 })).toBeNull();
    const { rows } = await call("console.queued", { projects: [project] });
    expect(rows).toMatchObject([{ id: m.e.id, pictures: m.e.pictures }]);
    const [row] = await db.query("select text, pictures from fleet_read.console_mail where id = $1", [
      m.e.id,
    ]);
    expect(row).toEqual({ text: "", pictures: 2 });
    const other = pictured([png("a pie")], { project, id: m.e.id, text: "", sentAt: m.e.sentAt });
    expect((await send(other)).state).toBe("conflict");
  });

  it.each([
    ["too big a picture", [png("a loaf", MAX_PICTURE_BYTES + 1)], {}, ["picture 1", "too big"]],
    ["a file of another type", [png(), Buffer.from("%PDF-1.7")], {}, ["picture 2", "image/png"]],
    ["another file than was signed", [png()], { data: [png("a bun").toString("base64")] }, ["signed"]],
    ["fewer files than were signed", [png(), png()], { data: [png().toString("base64")] }, ["1", "2"]],
    ["a list in a file's place", [png()], { data: [[png().toString("base64")]] }, ["base64"]],
    ["none of its files", [png()], { data: undefined }, ["0", "1"]],
  ])("is refused for %s, which leaves none on the hub", async (_, files, over, why) => {
    const project = await switchedProject(db);
    const m = pictured(files, { project });
    const { state, reason } = await send(m, over);
    expect([state, [reason]]).toEqual(["refused", lineWith(...why)]);
    expect(await kept(m.e.id)).toEqual([]);
  });

  it.each([
    [
      "project mill",
      "insert into records (kind, key, record, at) values ('digest', 'mill', $1::text::jsonb, now())",
      "update records set record = $1::text::jsonb where key = 'mill'",
    ],
    [
      "machine pantry",
      "insert into machine_facts values ('pantry', 'tender', 'tender', $1::text::jsonb, now(), now() + interval '1 hour')",
      "update machine_facts set fact = $1::text::jsonb where machine = 'pantry'",
    ],
    [
      "risa link of pantry",
      "insert into machine_facts values ('pantry', 'dispatcher', '/mill', $1::text::jsonb || '{\"pin\": \"9.0.0\"}', now(), now() + interval '1 hour')",
      "delete from machine_facts where kind = 'dispatcher' and $1::text is not null",
    ],
    [
      "worktree plan-a of pantry",
      "insert into machine_facts values ('pantry', 'dispatcher', '/mill', jsonb_build_object('pin', '9.0.0', 'worktrees', jsonb_build_array($1::text::jsonb || '{\"name\": \"plan-a\"}')), now(), now() + interval '1 hour')",
      "delete from machine_facts where kind = 'dispatcher' and $1::text is not null",
    ],
  ])(
    "is refused while %s runs a release whose dump copies pictures; a text isn't",
    async (who, add, move) => {
      const project = await switchedProject(db);
      const on = (/** @type {string} */ release) => [
        JSON.stringify({ release, pin: release, linked: release }),
      ];
      await db.query(add, on("0.64.9"));
      const m = pictured([png()], { project });
      const { state, reason } = await send(m);
      const text = await call("console.send", envelope({ project }));
      await db.query(move, on(PICTURES_SINCE));
      expect([state, [reason]]).toEqual(["refused", lineWith(who, "0.64.9", PICTURES_SINCE)]);
      expect([await kept(m.e.id), text.state]).toEqual([[], "queued"]);
      expect((await send(pictured([png()], { project }))).state).toBe("queued");
    },
  );

  it("is refused for a session whose courier doesn't say it gives pictures", async () => {
    const project = await switchedProject(db);
    const run = { project, name: "scout", program: "Claude", chat: true, mayTake: true };
    const beat = (/** @type {object} */ more) =>
      call("courier.beat", { machine: project, runs: [{ ...run, ...more }] });
    await beat({});
    const { state, reason } = await send(pictured([png()], { project }));
    expect([state, [reason]]).toEqual(["refused", lineWith("too old")]);
    await beat({ pictures: true });
    expect((await send(pictured([png()], { project }))).state).toBe("queued");
  });

  it("comes after what was sent and could be taken while its pictures came in", async () => {
    const project = await switchedProject(db);
    const other = await connect(hub.url);
    const [m, text] = [pictured([png()], { project }), envelope({ project })];
    await db.tx(async (t) => {
      // Its send's transaction, open as the text is sent.
      await t.query("select now()");
      await OPS["console.send"](other, text);
      const inside = { query: t.query, exec: t.exec, tx: (/** @type {any} */ fn) => fn(t) };
      await OPS["console.send"](/** @type {any} */ (inside), { ...m.e, data: m.data });
    });
    await other.end();
    expect(ids(await call("console.take", takeAsk(project, { ready: [m.e.id] })))).toEqual([text.id, m.e.id]);
  });

  it.each([
    ["image/jpeg", "ffd8ffe0"],
    ["image/webp", "524946460000000057454250"],
    ["image/gif", "474946383961"],
  ])("may have one of the type %s, and not with another's first bytes", async (type, start) => {
    const project = await switchedProject(db);
    const as = /** @type {any} */ (type);
    expect((await send(pictured([Buffer.from(start, "hex")], { project }, as))).state).toBe("queued");
    expect((await send(pictured([png()], { project }, as))).state).toBe("refused");
  });

  it("is refused while the hub has no room for its pictures, and taken once it has", async () => {
    const project = await switchedProject(db);
    const waits = pictured([png()], { project });
    await send(waits);
    const fill = "update console_pictures set data = decode(repeat('00', $2::int), 'hex') where message = $1";
    await db.query(fill, [waits.e.id, MAX_WAITING_BYTES]);
    const m = pictured([png()], { project });
    expect(await send(m)).toMatchObject({ state: "refused", reason: expect.stringContaining("too many") });
    expect((await call("console.send", envelope({ project }))).state).toBe("queued");
    await call("console.cancel", waits.e);
    expect((await send(pictured([png()], { project }))).state).toBe("queued");
  });
});

describe("the hub's copy", () => {
  it("goes as its message is taken, cancelled, refused, expired or switched off, and no other's does", async () => {
    const project = await switchedProject(db);
    const other = await switchedProject(db);
    const waits = pictured([png()], { project: other });
    await send(waits);
    const one = async (/** @type {(e: any) => Promise<unknown>} */ end) => {
      const m = pictured([png(), png("a bun")], { project });
      expect((await send(m)).state).toBe("queued");
      await end(m.e);
      expect(await kept(m.e.id)).toEqual([]);
      return (await call("console.lookup", m.e)).state;
    };
    const states = [
      await one((e) => call("console.take", takeAsk(project, { ready: [e.id] }))),
      await one((e) => call("console.cancel", e)),
      await one((e) => call("console.refuse", { id: e.id, machine: "galley", reason: "no" })),
      await one(async (e) => {
        await db.query("update console_mail set sent_at = now() - interval '25 hours' where id = $1", [e.id]);
        await call("console.expire", null);
      }),
      await one(() => call("console.switch", { project, on: false })),
    ];
    expect(states).toEqual(["claimed", "cancelled", "refused", "expired", "refused"]);
    expect(await kept(waits.e.id)).toEqual([0]);
  });

  it("of a message an older release ended, or that has no row, is a stray the sweep drops", async () => {
    const project = await switchedProject(db);
    const [waits, ended, gone] = [1, 2, 3].map((n) => pictured([png(`loaf ${n}`)], { project }));
    await call("console.sweep", null);
    for (const m of [waits, ended, gone]) await send(m);
    expect(await call("console.strays", null)).toBe(0);
    await db.query("update console_mail set state = 'expired' where id = $1", [ended.e.id]);
    await db.query("delete from console_mail where id = $1", [gone.e.id]);
    expect(await call("console.strays", null)).toBe(2);
    expect(await call("console.sweep", null)).toBe(2);
    expect([await kept(waits.e.id), await kept(ended.e.id), await kept(gone.e.id)]).toEqual([[0], [], []]);
  });
});

describe("console.take", () => {
  it("stops at the first message whose pictures aren't ready, and gives it once they are", async () => {
    const project = await switchedProject(db);
    const [first, last] = [envelope({ project }), envelope({ project })];
    const m = pictured([png()], { project });
    await call("console.send", first);
    await send(m);
    await call("console.send", last);
    expect(ids(await call("console.take", takeAsk(project)))).toEqual([first.id]);
    expect(ids(await call("console.take", takeAsk(project, { ready: ["another"] })))).toEqual([]);
    expect(ids(await call("console.take", takeAsk(project, { ready: [m.e.id] })))).toEqual([m.e.id, last.id]);
  });
});
