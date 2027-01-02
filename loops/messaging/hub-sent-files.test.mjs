// The files agents sent the user, on the hub (hub-sent-files.ts), on one freshHub for the file, which says it had the
// migration a year ago. Each test has a project of its own; the files are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { lineWith } from "../test-support/line-with.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { png, sentFile, switchedProject } from "./console-fixture.ts";
import { PICTURES_SINCE } from "./hub-pictures.ts";
import { MAX_ALL_BYTES, MAX_FILE_BYTES, sentFileId } from "./hub-sent-files.ts";

const DAY = 86_400_000;
const ago = (/** @type {number} */ days) => new Date(Date.now() - days * DAY).toISOString();

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-sent-files");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
  await db.query(
    "update schema_migrations set applied_at = now() - interval '1 year' where name = 'sent-files'",
  );
  await db.query("alter table sent_file_bytes alter column data set storage extended");
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});
beforeEach(async () => {
  await db.query("delete from sent_file_bytes");
  await db.query("delete from sent_files where session = 'cook'");
});

const put = (/** @type {any} */ file, on = db) => OPS["files.put"](on, file);
const rowOf = async (/** @type {any} */ file) =>
  (await db.query("select * from fleet_read.sent_files where id = $1", [sentFileId(file)]))[0];
/** FILE's bytes as a reader gets them, or null. */
const bytesOf = async (/** @type {any} */ file) => {
  const sql = "select encode(bytes, 'hex') as hex from fleet_read.sent_file_bytes where id = $1";
  const [r] = await db.query(sql, [sentFileId(file)]);
  return r ? Buffer.from(r.hex, "hex") : null;
};
/**
 * Files of PROJECT sent AT whose copies take all but ROOM bytes of the limit.
 * Zeros, which the table packs for this file, each piece copied as it is packed.
 */
async function fillBut(/** @type {string} */ project, /** @type {number} */ room, at = ago(0)) {
  const MB = 1024 * 1024;
  const pieces = MAX_ALL_BYTES / (10 * MB);
  const row = (/** @type {number} */ i) => `filler-${i}`;
  await db.query(
    `insert into sent_files (id, project, session, conversation, entry, n, at, machine, name, state)
     select 'filler-' || i, $1, 'cook', 'filler', 'filler', i, $2, 'galley', 'flour', 'kept' from generate_series(1, $3::int) i`,
    [project, at, pieces],
  );
  const zeros = "insert into sent_file_bytes values ($1, decode(repeat('00', $2::int), 'hex'))";
  await db.query(zeros, [row(1), 10 * MB - room]);
  await db.query(zeros, [row(2), 10 * MB]);
  await db.query(
    `insert into sent_file_bytes select 'filler-' || i, data from generate_series(3, $1::int) i,
       sent_file_bytes where id = 'filler-2'`,
    [pieces],
  );
}

describe("a file put on the hub", () => {
  it("is there whole, under its base name alone, and told of once however often it is put", async () => {
    const project = await switchedProject(db);
    /** @type {string[]} */
    const told = [];
    const ear = await connect(hub.url);
    const stop = await ear.listen("run_turns", (/** @type {string} */ p) => told.push(p));
    const bytes = png("a loaf");
    const file = sentFile(project, bytes, { file: "/mill/tmp/the \u0007loaf.png", caption: "fresh" });
    expect(await put(file)).toEqual({ state: "kept" });
    expect(await put({ ...file, caption: "stale", data: png("a bun").toString("base64") })).toEqual({
      state: "kept",
    });
    const row = await rowOf(file);
    expect(row).toMatchObject({
      project,
      session: "scout",
      conversation: file.conversation,
      entry: file.entry,
      n: 0,
      name: "the loaf.png",
      type: "image/png",
      caption: "fresh",
      state: "kept",
    });
    expect([Number(row.size), new Date(row.at).toISOString()]).toEqual([bytes.length, file.at]);
    expect(await bytesOf(file)).toEqual(bytes);
    await db.query("select pg_notify('run_turns', 'the end')");
    await expect.poll(() => told).toContain("the end");
    expect(told.filter((p) => p === project)).toEqual([project]);
    await stop?.();
    await ear.end();
  });

  it("with no bytes in it is kept as it is, and one sent ahead of the hub's clock is of now", async () => {
    const project = await switchedProject(db);
    const empty = sentFile(project, Buffer.alloc(0), { at: ago(-1) });
    expect(await put(empty)).toEqual({ state: "kept" });
    const row = await rowOf(empty);
    expect([row.state, Number(row.size), await bytesOf(empty)]).toEqual(["kept", 0, Buffer.alloc(0)]);
    expect(new Date(row.at).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("one byte over the limit has a row and no copy; at the limit it has one", async () => {
    const project = await switchedProject(db);
    const over = sentFile(project, png("a loaf", MAX_FILE_BYTES + 1));
    const full = sentFile(project, png("a loaf", MAX_FILE_BYTES));
    expect([await put(over), await put(full)]).toEqual([{ state: "too-big" }, { state: "kept" }]);
    expect([(await rowOf(over)).state, await bytesOf(over)]).toEqual(["too-big", null]);
    expect((await bytesOf(full))?.length).toBe(MAX_FILE_BYTES);
  });

  it("past the limit on all of them has no room, and no older copy goes for it", async () => {
    const project = await switchedProject(db);
    const first = sentFile(project);
    await put(first);
    await fillBut(project, 20 + png().length);
    const [big, small] = [sentFile(project, png("a loaf", 21)), sentFile(project, png("a loaf", 20))];
    expect([await put(big), await put(small)]).toEqual([{ state: "no-room" }, { state: "kept" }]);
    expect([(await rowOf(big)).state, await bytesOf(big)]).toEqual(["no-room", null]);
    expect((await rowOf(first)).state).toBe("kept");
  });

  it("finds the room of those past their days", async () => {
    const project = await switchedProject(db);
    await fillBut(project, 0, ago(15));
    expect(await put(sentFile(project))).toEqual({ state: "kept" });
  });

  it.each([
    ["image/jpeg", "ffd8ffe0"],
    ["image/webp", "524946460000000057454250"],
    ["image/gif", "474946383961"],
    [null, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("hex")],
    [null, Buffer.from("<!doctype html><script>bake()</script>").toString("hex")],
  ])("is of the type %s by its bytes, whatever its name says", async (type, hex) => {
    const file = sentFile(await switchedProject(db), Buffer.from(hex, "hex"), { file: "loaf.png" });
    await put(file);
    expect((await rowOf(file)).type).toBe(type);
  });

  it("with its state told has a row with that and no copy", async () => {
    const project = await switchedProject(db);
    for (const state of ["too-big", "unreadable"]) {
      const file = sentFile(project, png(), { state, data: null, size: 77 });
      expect(await put(file)).toEqual({ state });
      const row = await rowOf(file);
      expect([row.state, Number(row.size), row.type]).toEqual([state, 77, null]);
    }
  });

  it("is refused where it may never be shown, and leaves nothing", async () => {
    const project = await switchedProject(db);
    const others = sentFile(project);
    await OPS["console.bind"](db, { project, name: "cook", conversation: others.conversation });
    for (const [why, file] of /** @type {const} */ ([
      ["off", sentFile(`${project}-off`)],
      ["conversation", others],
      ["before", sentFile(project, png(), { at: ago(700), conversation: `${project}-2` })],
      ["old", sentFile(project, png(), { at: ago(31), conversation: `${project}-2` })],
    ])) {
      expect(await put(file)).toEqual({ refused: why });
      expect([await rowOf(file), await bytesOf(file)]).toEqual([undefined, null]);
    }
  });

  it("waits while a release that would dump its copy is in use; one with no copy doesn't", async () => {
    const project = await switchedProject(db);
    const on = (/** @type {string} */ release) =>
      db.query(
        `insert into records (kind, key, record, at) values ('digest', 'mill', $1::text::jsonb, now())
         on conflict (kind, key) do update set record = excluded.record`,
        [JSON.stringify({ release })],
      );
    await on("0.64.9");
    const file = sentFile(project);
    const answer = await put(file);
    const bare = await put(sentFile(project, png(), { state: "unreadable", data: null }));
    const late = await put(sentFile(project, png(), { at: ago(15) }));
    await on(PICTURES_SINCE);
    expect([answer.wait]).toEqual([lineWith("mill", "0.64.9", PICTURES_SINCE)]);
    expect([bare, late]).toEqual([{ state: "unreadable" }, { state: "kept" }]);
    expect(await rowOf(file)).toBeUndefined();
    expect(await put(file)).toEqual({ state: "kept" });
  });
});

describe("a copy's days", () => {
  it("are 14 by the view before any clean-up, which then drops it, and its row after 30", async () => {
    const project = await switchedProject(db);
    const [young, old, gone] = [sentFile(project), sentFile(project), sentFile(project)];
    for (const file of [young, old, gone]) await put(file);
    const age = (/** @type {any} */ file, /** @type {number} */ days) =>
      db.query("update sent_files set at = $2 where id = $1", [sentFileId(file), ago(days)]);
    await age(young, 13.9);
    await age(old, 14.1);
    await age(gone, 30.1);
    expect([(await rowOf(old)).state, await bytesOf(old)]).toEqual(["expired", null]);
    expect(await OPS["files.stale"](db)).toBe(2);
    expect(await OPS["files.expire"](db)).toBe(2);
    const left = await db.query("select id from sent_file_bytes");
    expect(left).toEqual([{ id: sentFileId(young) }]);
    expect([(await rowOf(young)).state, (await rowOf(old)).state]).toEqual(["kept", "expired"]);
    expect(await rowOf(gone)).toBeUndefined();
    expect(await OPS["files.stale"](db)).toBe(0);
  });

  it("over when it is first put, leave its row alone, which reads expired", async () => {
    const file = sentFile(await switchedProject(db), png(), { at: ago(15), data: null, size: 9 });
    expect(await put(file)).toEqual({ state: "kept" });
    expect(await rowOf(file)).toMatchObject({ state: "expired" });
  });

  it("cut short by a crash of the database, which empties their table, read lost", async () => {
    const file = sentFile(await switchedProject(db));
    await put(file);
    await db.query("truncate sent_file_bytes");
    expect((await rowOf(file)).state).toBe("lost");
  });
});

describe("two puts at once", () => {
  it("never pass the limit on all of them, and of one file make one row", async () => {
    const project = await switchedProject(db);
    await fillBut(project, 20);
    const other = await connect(hub.url);
    const [a, b] = [sentFile(project, png("a loaf", 20)), sentFile(project, png("a loaf", 20))];
    const states = (await Promise.all([put(a), put(b, other)])).map((r) => r.state).sort();
    expect(states).toEqual(["kept", "no-room"]);
    const same = sentFile(project, png("a bun"));
    await db.query("delete from sent_file_bytes");
    expect(await Promise.all([put(same), put(same, other)])).toEqual([{ state: "kept" }, { state: "kept" }]);
    const rows = await db.query("select 1 from sent_files where entry = $1", [same.entry]);
    expect(rows).toHaveLength(1);
    await other.end();
  });
});
