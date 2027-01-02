// A mailbox's state on the hub (loops/messaging/hub-mailbox.ts, the mailbox.* operations in
// hub-ops.ts, and what messages.taken prunes of filed rows), on one freshHub for the file:
// a database of its own on the test Postgres, else a PGlite folder. Each test has a project
// of its own; projects, machines and sessions are fictional.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { mailboxSchema } from "./hub-mailbox.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const T0 = "2026-11-30T09:00:00.000Z";
const DAY = 24 * 60 * 60_000;
const after = (/** @type {number} */ days) => new Date(Date.parse(T0) + days * DAY).toISOString();
const FROM = { project: "bakery", machine: "galley", session: "bakery-backlog" };
const ANNA = { session: "pantry-coordinator", started: T0 };
const NEXT = { session: "pantry-coordinator", started: after(1) };

/** @type {any} */
let db;
/** @type {any} a second connection on the test Postgres, else the same one (a PGlite folder opens once) */
let other;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-mailbox");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
  other = SERVER ? await connect(hub.url) : db;
});
afterAll(async () => {
  if (other !== db) await other?.end();
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

let n = 0;
/** A mailbox on machine alpha of a project no other test uses: its operations, PROJECT and MACHINE given. */
function boxes(project = `pantry-${n++}`, machine = "alpha") {
  const call = (/** @type {string} */ op, /** @type {any} */ args, on = db) =>
    OPS[`mailbox.${op}`](on, { project, machine, now: T0, ...args });
  return {
    project,
    call,
    on: (/** @type {string} */ m) => boxes(project, m),
    list: (box = "", extra = {}) => call("list", { box, ...extra }),
    /** Send messages with these ids on the hub, a minute apart, and file them in BOX. */
    mail: async (/** @type {string[]} */ ids, box = "") => {
      await send(project, ids);
      return (await call("file", { entries: ids.map((id) => ({ id, box, verified: true })) })).filed;
    },
  };
}

const message = (/** @type {string} */ to, /** @type {string} */ id, extra = {}) => ({
  id,
  from: FROM,
  to,
  text: `about ${id}`,
  sentAt: T0,
  ...extra,
});
const send = (/** @type {string} */ project, /** @type {string[]} */ ids) =>
  OPS["messages.sync"](db, {
    entries: ids.map((id, i) =>
      message(project, id, { sentAt: new Date(Date.parse(T0) + i * 60_000).toISOString() }),
    ),
  });
const ids = (/** @type {any[]} */ records) => records.map((r) => r.id);

/** A mailbox file's contents, open and never shown. */
const file = (/** @type {string} */ project, /** @type {number} */ num, extra = {}) => {
  const { id: _, ...rest } = message(project, "");
  return { ...rest, id: `m${num}`, storeId: null, deliveredAt: null, doneAt: null, ...extra };
};

describe("a hub mailbox", () => {
  it("files a row once, and counts and lists boxes and machines apart", async () => {
    const a = boxes();
    const p = a.project;
    const filed = await a.mail([`${p}-1`, `${p}-2`]);
    expect(filed).toEqual([
      { id: `${p}-1`, box: "", num: 1 },
      { id: `${p}-2`, box: "", num: 2 },
    ]);
    const beta = a.on("beta");
    const again = { entries: [{ id: `${p}-1`, box: "", verified: true }] };
    expect(await a.call("file", again)).toEqual({ filed: [] });
    expect(await beta.call("file", again)).toEqual({ filed: [] });
    expect(await a.mail([`${p}-3`], "backlog")).toEqual([{ id: `${p}-3`, box: "backlog", num: 1 }]);
    expect(await beta.mail([`${p}-4`])).toEqual([{ id: `${p}-4`, box: "", num: 1 }]);
    const hubIds = async (/** @type {Promise<any[]>} */ l) => (await l).map((r) => r.hubId);
    expect(await hubIds(a.list())).toEqual([`${p}-1`, `${p}-2`]);
    expect(await hubIds(a.list("backlog"))).toEqual([`${p}-3`]);
    expect(await hubIds(beta.list())).toEqual([`${p}-4`]);
    expect((await OPS["messages.untaken"](db, { project: p })).records).toEqual([]);
    await a.call("shown", { box: "", entries: [{ num: 1 }], who: ANNA });
    expect(await a.call("summary", {})).toEqual({
      "": { open: 2, last: 2, unshown: [2] },
      backlog: { open: 1, last: 1, unshown: [1] },
    });
  });

  it("leaves a dropped or read row, and another project's, unfiled", async () => {
    const a = boxes();
    const p = a.project;
    await send(p, [`${p}-drop`, `${p}-read`]);
    await send(`${p}-else`, [`${p}-else`]);
    await OPS["messages.drop"](db, { id: `${p}-drop`, reason: "unknown name" });
    await OPS["messages.read"](db, { ids: [`${p}-read`] });
    expect(await a.mail([`${p}-drop`, `${p}-read`, `${p}-else`])).toEqual([]);
    expect(await a.list("", { done: true })).toEqual([]);
  });

  it("gives two pickups filing at once numbers apart", async () => {
    const a = boxes();
    const p = a.project;
    const all = Array.from({ length: 8 }, (_, i) => `${p}-${i}`);
    await send(p, all);
    const entries = all.map((id) => ({ id, box: "", verified: true }));
    const [x, y] = await Promise.all([
      a.call("file", { entries }),
      a.call("file", { entries: entries.toReversed() }, other),
    ]);
    const nums = [...x.filed, ...y.filed].map((f) => f.num).sort((i, j) => i - j);
    expect(nums).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("lists a record with a mailbox file's fields, a wait's under its own store id, filed or moved", async () => {
    const a = boxes();
    const p = a.project;
    const signed = { id: "c-1", to: "pantry", sentAt: T0, sig: "ab" };
    const wait = { via: "wait", storeId: "wait:job-7:0a1b" };
    const full = { via: "console", console: signed, session: "pantry-baker", inReplyTo: "galley-1" };
    await OPS["messages.sync"](db, {
      entries: [message(p, `${p}-full`, full), message(p, `${p}-wait`, wait)],
    });
    await a.call("file", {
      entries: [
        { id: `${p}-full`, box: "pantry-baker", verified: false },
        { id: `${p}-wait`, box: "pantry-baker", verified: true },
      ],
    });
    await a.call("move", {
      entries: [
        {
          id: `${p}-full-2`,
          box: "moved",
          record: file(p, 1, { ...full, text: `about ${p}-full-2`, verified: false }),
        },
        {
          id: `${p}-wait-2`,
          box: "moved",
          record: file(p, 2, { ...wait, text: `about ${p}-wait-2`, verified: true }),
        },
      ],
    });
    const unseen = { deliveredAt: null, shownTo: [], shown: 0, doneAt: null };
    for (const [box, tail] of [
      ["pantry-baker", ""],
      ["moved", "-2"],
    ]) {
      const [f, w] = [`${p}-full${tail}`, `${p}-wait${tail}`];
      const { id: _f, ...fullBody } = message(p, f, full);
      const { id: _w, ...waitBody } = message(p, w, wait);
      expect(await a.list(box)).toEqual([
        { ...fullBody, id: "m1", hubId: f, storeId: f, verified: false, ...unseen },
        { ...waitBody, id: "m2", hubId: w, verified: true, ...unseen },
      ]);
    }
  });

  it("stamps once between two readers that listed one count, and each session once", async () => {
    const a = boxes();
    await a.mail([`${a.project}-1`]);
    const shown = (/** @type {any} */ gen, /** @type {any} */ who, on = db) =>
      a.call("shown", { box: "", entries: [{ num: 1, gen }], who }, on);
    const both = await Promise.all([shown(0, ANNA), shown(0, NEXT, other)]);
    expect(both.map((r) => r.length).sort()).toEqual([0, 1]);
    const [first] = both.flat();
    expect(first).toMatchObject({ id: "m1", shown: 1, deliveredAt: T0 });
    const [late] = [ANNA, NEXT].filter((w) => w.started !== first.shownTo[0].started);
    expect(await shown(null, first.shownTo[0])).toEqual([]);
    expect(await shown(1, first.shownTo[0])).toEqual([]);
    expect(await shown(null, null)).toEqual([]);
    expect(await shown(1, late)).toMatchObject([{ shown: 2, shownTo: [first.shownTo[0], late] }]);
  });

  it("stamps an unshown row for a reader with no session, once", async () => {
    const a = boxes();
    await a.mail([`${a.project}-1`]);
    const shown = () => a.call("shown", { box: "", entries: [{ num: 1 }], who: null });
    expect(await shown()).toMatchObject([{ deliveredAt: T0, shownTo: [], shown: 1 }]);
    expect(await shown()).toEqual([]);
  });

  it("takes a done row off the list, and gives it with `done` for 5 days", async () => {
    const a = boxes();
    await a.mail([`${a.project}-1`, `${a.project}-2`]);
    const done = (/** @type {number} */ num) => a.call("done", { box: "", num });
    expect(await done(1)).toMatchObject({ record: { id: "m1", doneAt: T0 } });
    expect(await done(1)).toEqual({ missing: true });
    expect(await done(9)).toEqual({ missing: true });
    expect(ids(await a.list())).toEqual(["m2"]);
    expect(ids(await a.list("", { done: true, now: after(4.9) }))).toEqual(["m1", "m2"]);
    expect(ids(await a.list("", { done: true, now: after(5.1) }))).toEqual(["m2"]);
  });

  it("moves a file with its number and state, renumbers a clash, and moves nothing twice", async () => {
    const a = boxes();
    const p = a.project;
    await a.mail([`${p}-held`]);
    await send(p, [`${p}-copied`]);
    await OPS["messages.taken"](db, { ids: [`${p}-copied`], now: T0 });
    const seen = { deliveredAt: T0, shownTo: [ANNA] };
    const entries = [
      { id: `${p}-clash`, box: "", record: file(p, 1) },
      { id: `${p}-copied`, box: "", record: file(p, 5, { ...seen, verified: true }) },
      { id: `${p}-local`, box: "", record: file(p, 6, { ...seen, shown: 3 }) },
    ];
    expect(await a.call("move", { entries })).toEqual({
      moved: [
        { id: `${p}-clash`, box: "", num: 7 },
        { id: `${p}-copied`, box: "", num: 5 },
        { id: `${p}-local`, box: "", num: 6 },
      ],
      untaken: [],
    });
    const before = await a.list();
    const byId = Object.fromEntries(before.map((/** @type {any} */ r) => [r.id, r]));
    expect(Object.keys(byId).sort()).toEqual(["m1", "m5", "m6", "m7"]);
    expect(byId.m5).toMatchObject({ hubId: `${p}-copied`, ...seen, shown: 1, verified: true });
    expect(byId.m6).toMatchObject({ hubId: `${p}-local`, ...seen, shown: 3 });
    expect(await a.call("move", { entries })).toEqual({ moved: [], untaken: [] });
    expect(await a.list()).toEqual(before);
    expect((await a.mail([`${p}-new`]))[0].num).toBe(8);
  });

  it("keeps open a moved file whose row the hub holds as dropped", async () => {
    const a = boxes();
    const id = `${a.project}-1`;
    await send(a.project, [id]);
    await OPS["messages.drop"](db, { id, reason: "its session ended" });
    await a.call("move", { entries: [{ id, box: "", record: file(a.project, 2) }] });
    expect(ids(await a.list())).toEqual(["m2"]);
  });

  it("names an entry the hub holds under another project, and moves the rest", async () => {
    const a = boxes();
    const [held, free] = [`${a.project}-held`, `${a.project}-free`];
    await send(`${a.project}-else`, [held]);
    const entries = [held, free].map((id, i) => ({ id, box: "", record: file(a.project, i + 1) }));
    expect(await a.call("move", { entries })).toEqual({
      moved: [{ id: free, box: "", num: 2 }],
      untaken: [held],
    });
    expect(ids(await a.list())).toEqual(["m2"]);
  });

  it("stamps a moved row taken at the move, a row taken long before it too", async () => {
    const a = boxes();
    const id = `${a.project}-1`;
    await send(a.project, [id]);
    await OPS["messages.taken"](db, { ids: [id], now: T0 });
    await a.call("move", { entries: [{ id, box: "", record: file(a.project, 1) }], now: after(80) });
    const [row] = await db.query("select taken_at from messages where id = $1", [id]);
    expect(new Date(row.taken_at).toISOString()).toBe(after(80));
  });

  it("numbers on from a box's floor, which never lowers it", async () => {
    const a = boxes();
    const floors = (/** @type {number} */ num) => a.call("move", { floors: { "": num }, entries: [] });
    expect(await floors(60)).toEqual({ moved: [], untaken: [] });
    await floors(12);
    expect((await a.mail([`${a.project}-1`]))[0].num).toBe(61);
  });

  it("prunes a filed row 90 days after it is done or dropped, never while open", async () => {
    const a = boxes();
    const p = a.project;
    await a.mail([`${p}-open`, `${p}-done`, `${p}-late`, `${p}-dropped`]);
    await a.call("done", { box: "", num: 2 });
    await a.call("done", { box: "", num: 3, now: after(2) });
    await OPS["messages.drop"](db, { id: `${p}-dropped`, reason: "bad signature", now: T0 });
    await OPS["messages.taken"](db, { ids: [], now: after(91) });
    const left = await db.query("select id from messages where to_project = $1 order by num", [p]);
    expect(ids(left)).toEqual([`${p}-open`, `${p}-late`]);
  });

  it("gives a sender the time its message was shown, in sent and thread", async () => {
    const a = boxes();
    const p = a.project;
    const from = { ...FROM, project: `${p}-sender` };
    await OPS["messages.sync"](db, {
      entries: [message(p, `${p}-1`, { from }), message(p, `${p}-2`, { from, inReplyTo: `${p}-1` })],
    });
    await a.call("file", { entries: [{ id: `${p}-1`, box: "", verified: true }] });
    await a.call("shown", { box: "", entries: [{ num: 1 }], who: ANNA });
    const { rows } = await OPS["messages.sent"](db, { project: from.project });
    expect(rows.map((/** @type {any} */ r) => r.shownAt)).toEqual([T0, null]);
    const thread = await OPS["messages.thread"](db, { id: `${p}-2` });
    expect(thread.rows.map((/** @type {any} */ r) => r.shownAt)).toEqual([T0, null]);
  });
});

describe("the mail of a role whose seat moves (lead-handover)", () => {
  const READS = /** @type {const} */ ({ coordinator: "", backlog: "backlog", tender: "tender" });
  const take = (/** @type {string} */ project, /** @type {string} */ role, /** @type {string} */ machine) =>
    OPS["seats.take"](db, { project, role, machine, launch: `${project}-${role}-${machine}` });
  const retire = (/** @type {string} */ project, /** @type {string} */ role) =>
    OPS["seats.retire"](db, { project, role });
  const entry = (/** @type {string} */ id, /** @type {string} */ role) => ({
    ...{ id, box: READS[/** @type {keyof typeof READS} */ (role)] ?? "", verified: true, role },
  });
  const untaken = async (/** @type {string} */ project) =>
    (await OPS["messages.untaken"](db, { project })).records.map((/** @type {any} */ r) => r.id);

  it("is filed once, for the seat's machine, though the role is live on two", async () => {
    const a = boxes();
    const p = a.project;
    await take(p, "coordinator", "beta");
    await send(p, [`${p}-1`, `${p}-2`]);
    const entries = [`${p}-1`, `${p}-2`].map((id) => entry(id, "coordinator"));
    expect(await a.call("file", { entries })).toEqual({ filed: [], elsewhere: [`${p}-1`, `${p}-2`] });
    expect(ids((await a.on("beta").call("file", { entries })).filed)).toEqual([`${p}-1`, `${p}-2`]);
  });

  it.each(Object.keys(READS))(
    "goes to the next %s's machine when it is open, and stays when done",
    async (role) => {
      const a = boxes();
      const p = a.project;
      const box = READS[/** @type {keyof typeof READS} */ (role)];
      await take(p, role, "alpha");
      await send(p, [`${p}-open`, `${p}-done`, `${p}-other`]);
      await a.call("file", { entries: [entry(`${p}-open`, role), entry(`${p}-done`, role)] });
      await a.call("file", { entries: [{ id: `${p}-other`, box: "prd-rye", verified: true }] });
      await a.call("shown", { box, entries: [{ num: 1 }], who: ANNA });
      await a.call("done", { box, num: 2 });
      await retire(p, role);
      await take(p, role, "beta");
      expect(await untaken(p)).toEqual([`${p}-open`]);
      expect(await a.list(box)).toEqual([]);
      expect(await a.list("prd-rye")).toHaveLength(1);
      const beta = a.on("beta");
      await beta.call("file", { entries: [entry(`${p}-open`, role)] });
      expect(await beta.list(box)).toMatchObject([
        { id: "m1", hubId: `${p}-open`, deliveredAt: null, shown: 0 },
      ]);
    },
  );

  it("filed while no coordinator sat goes to the machine that takes the seat, and a retake here moves none", async () => {
    const a = boxes();
    const p = a.project;
    await take(p, "dispatcher", "alpha");
    await send(p, [`${p}-1`]);
    await a.call("file", { entries: [entry(`${p}-1`, "dispatcher")] });
    // With nobody above it, the backlog chat reads that box; with a coordinator it doesn't.
    await take(p, "backlog", "beta");
    expect(await untaken(p)).toEqual([`${p}-1`]);
    await a.on("beta").call("file", { entries: [{ ...entry(`${p}-1`, "backlog"), box: "" }] });
    await take(p, "coordinator", "beta");
    expect(await untaken(p)).toEqual([]);
    await retire(p, "backlog");
    await take(p, "backlog", "alpha");
    expect(await untaken(p)).toEqual([]);
  });
});

describe("mail nobody is named for while the coordinator only went quiet (lead-handover)", () => {
  const quiet = (/** @type {string} */ project) =>
    db.query("update seats set beat_at = beat_at - interval '9 minutes' where project = $1", [project]);

  it("comes back to it from whoever stood in, once it beats again with no takeover", async () => {
    const a = boxes();
    const p = a.project;
    const launch = `${p}-c`;
    await OPS["seats.take"](db, { project: p, role: "coordinator", machine: "beta", launch });
    const beat = () =>
      OPS["seats.beat"](db, { machine: "beta", seats: [{ project: p, role: "coordinator", launch }] });
    await quiet(p);
    await send(p, [`${p}-1`]);
    const entries = [{ id: `${p}-1`, box: "", verified: true, role: "dispatcher" }];
    expect((await a.call("file", { entries })).filed).toHaveLength(1);
    await beat();
    expect(await a.list("")).toEqual([]);
    // Judged before the beat and filed after it: refused, as it reads that box first again.
    expect(await a.call("file", { entries })).toEqual({ filed: [], elsewhere: [`${p}-1`] });
    expect((await a.on("beta").call("file", { entries })).filed).toHaveLength(1);
    // A beat in time moves nothing.
    await beat();
    expect(await a.on("beta").list("")).toHaveLength(1);
  });

  it("comes back when its own machine opens it anew under another launch", async () => {
    const a = boxes();
    const p = a.project;
    const seat = { project: p, role: "coordinator", machine: "beta" };
    await OPS["seats.take"](db, { ...seat, launch: `${p}-c1` });
    await quiet(p);
    await send(p, [`${p}-1`]);
    const entries = [{ id: `${p}-1`, box: "", verified: true, role: "dispatcher" }];
    await a.call("file", { entries });
    expect((await OPS["seats.take"](db, { ...seat, launch: `${p}-c2` })).refused).toBeNull();
    expect(await a.list("")).toEqual([]);
    expect((await a.on("beta").call("file", { entries })).filed).toHaveLength(1);
  });

  it("stays in its box while it is quiet, whoever below it beats again first", async () => {
    const a = boxes();
    const p = a.project;
    const below = { project: p, role: "backlog", launch: `${p}-b` };
    await OPS["seats.take"](db, { project: p, role: "coordinator", machine: "beta", launch: `${p}-c` });
    await OPS["seats.take"](db, { ...below, machine: "alpha" });
    await send(p, [`${p}-1`]);
    const entries = [{ id: `${p}-1`, box: "", verified: true, role: "coordinator" }];
    await a.on("beta").call("file", { entries });
    await quiet(p);
    await OPS["seats.beat"](db, { machine: "alpha", seats: [below] });
    expect(await a.on("beta").list("")).toHaveLength(1);
  });
});

describe("a hub below the mailbox migration", () => {
  it("answers HubOld to every mailbox operation, and still prunes and reports sent mail", async () => {
    const old = join(dir, "migrations");
    mkdirSync(old);
    for (const f of migrationFiles())
      if (f.n < mailboxSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(old, f.file));
    const below = await connect("pglite:");
    try {
      await migrate(below, { dir: old });
      for (const op of Object.keys(OPS).filter((o) => o.startsWith("mailbox.")))
        await expect(
          OPS[op](below, { project: "pantry", machine: "alpha", box: "", num: 1 }),
        ).rejects.toThrow(HubOld);
      await OPS["messages.sync"](below, { entries: [message("pantry", "g-1"), message("pantry", "g-2")] });
      await OPS["messages.taken"](below, { ids: ["g-1"], now: T0 });
      expect(await OPS["messages.taken"](below, { ids: [], now: after(91) })).toEqual({
        stamped: 0,
        deleted: 1,
      });
      const { rows } = await OPS["messages.sent"](below, { project: "bakery" });
      expect(rows.map((/** @type {any} */ r) => [r.record.id, r.shownAt])).toEqual([["g-2", null]]);
      expect((await OPS["messages.thread"](below, { id: "g-2" })).rows).toHaveLength(1);
    } finally {
      await below.end();
    }
  });
});
