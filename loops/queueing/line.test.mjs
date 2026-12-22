// The landing line: its pure rules (line.ts) directly, and the hub's landing.edit and
// landing.list (line-hub.ts, as loops/store/hub-ops.ts serves them) on a PGlite migrated from the
// real folder.
import { copyFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { KEEP_MINUTES, LEASE_MS, capMs, join, keepMs, leave, order, renew, sweep } from "./line.ts";
import { landingSchema, lineOps } from "./line-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const at = (ms) => new Date(T0 + ms).toISOString();
const MIN = 60_000;

describe("the queue's rules", () => {
  it("reads the cap from RISA_LAND_QUEUE_CAP in minutes, else 30", () => {
    expect(capMs({})).toBe(30 * MIN);
    expect(capMs({ RISA_LAND_QUEUE_CAP: "2" })).toBe(2 * MIN);
    expect(capMs({ RISA_LAND_QUEUE_CAP: "soon" })).toBe(30 * MIN);
  });

  // RISA-2274: how long a landing that left the head on a conflict keeps its place.
  it("reads the kept place's time from RISA_LAND_QUEUE_KEEP in minutes, else KEEP_MINUTES", () => {
    expect(keepMs({})).toBe(KEEP_MINUTES * MIN);
    expect(keepMs({ RISA_LAND_QUEUE_KEEP: "0.5" })).toBe(0.5 * MIN);
    expect(keepMs({ RISA_LAND_QUEUE_KEEP: "never" })).toBe(KEEP_MINUTES * MIN);
  });

  it("orders merging, then hot, then the rest, each by id", () => {
    const e = (id, more = {}) => ({ id, branch: `b${id}`, ...more });
    const got = order([e(1), e(2, { hot: true }), e(3), e(4, { mergingAt: at(0) }), e(5, { hot: true })]);
    expect(got.map((x) => x.id)).toEqual([4, 2, 5, 1, 3]);
  });

  it("joins without an id at the back, and stamps the head", () => {
    const one = join([], { project: "bakery", branch: "prd/rye", machine: "galley" }, T0);
    expect(one.result).toEqual({ id: null, place: 0 });
    expect(one.entries[0]).toMatchObject({ id: null, headAt: at(0), enqueuedAt: at(0), hot: false });
  });

  it("drops an unrenewed entry and stamps the next head", () => {
    const a = { id: 1, branch: "prd/rye", renewedAt: at(0), headAt: at(0) };
    const b = { id: 2, branch: "prd/spelt", renewedAt: at(LEASE_MS), headAt: null };
    const s = sweep([a, b], T0 + LEASE_MS + 1, { cap: 30 * MIN });
    expect(s.dropped).toEqual([{ entry: a, why: "expired" }]);
    expect(s.notes).toEqual([]);
    expect(s.entries).toEqual([{ ...b, headAt: at(LEASE_MS + 1) }]);
    expect(renew(s.entries, { id: 1 }, T0).result).toEqual({ gone: true });
  });

  // RISA-2274: x left the head on a conflict at 0 min, and a (queued at 1 min) became the
  // head; x's kept place stands behind a, even while a hot entry has passed a, and a stays
  // next and regains the head once the hot one leaves.
  it.each(["before", "after"])("keeps a kept rejoin behind a head a hot entry passed %s it", (when) => {
    let ids = 0;
    /** @param {any[]} list @param {string} branch @param {object} more @param {number} t */
    const add = (list, branch, more, t) => {
      const args = { project: "bakery", branch: `prd/${branch}`, machine: "galley", ...more };
      const r = join(list, args, t, { hotBy: ["user"], kinds: ["land"] });
      const entries = r.entries.map((e) => (e.id == null ? { ...e, id: ++ids } : e));
      return { entries, id: r.result.id ?? ids };
    };
    const keep = { since: at(0), keptUntil: at(60 * MIN) };
    const hot = { hot: true, hotBy: "user" };
    let q = add([], "a", {}, T0 + MIN).entries;
    const steps =
      when === "before"
        ? [() => add(q, "h", hot, T0 + 2 * MIN), () => add(q, "x", keep, T0 + 3 * MIN)]
        : [() => add(q, "x", keep, T0 + 2 * MIN), () => add(q, "h", hot, T0 + 3 * MIN)];
    let hotId = 0;
    for (const step of steps) {
      const r = step();
      q = r.entries;
      if (q.find((e) => e.id === r.id)?.hot) hotId = r.id;
    }
    q = add(q, "c", {}, T0 + 4 * MIN).entries;
    const names = (list) => order(list).map((e) => e.branch.slice(4));
    expect(names(q)).toEqual(["h", "a", "x", "c"]);
    q = leave(q, { id: hotId }, T0 + 5 * MIN).entries;
    expect(names(q)).toEqual(["a", "x", "c"]);
    // Past the bound, a rejoin joins at the back.
    const late = join(q, { project: "bakery", branch: "prd/y", machine: "galley", ...keep }, T0 + 61 * MIN);
    expect(late.result.place).toBe(3);
  });

  it("gives a hot place only to those its owner lists, and to nobody without a list", () => {
    const ask = { project: "bakery", branch: "hotfix/oven", machine: "galley", hot: true, hotBy: "baker" };
    expect(join([], ask, T0, { hotBy: ["baker"] }).entries[0]).toMatchObject({ hot: true, hotBy: "baker" });
    expect(() => join([], ask, T0, { hotBy: ["miller"] })).toThrow(/needs hotBy \(miller\)/);
    expect(() => join([], ask, T0)).toThrow(/needs hotBy/);
    // What an entry may be is its owner's too, the first when it doesn't say.
    const kinds = ["bake", "deliver"];
    expect(join([], { ...ask, hot: false }, T0, { kinds }).entries[0].kind).toBe("bake");
    expect(() => join([], { ...ask, kind: "mill" }, T0, { kinds })).toThrow(
      /no kind "mill" \(bake, deliver\)/,
    );
  });
});

describe("landing.edit and landing.list on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());
  beforeEach(async () => {
    await db.query("delete from landing_queue");
    await db.query("delete from coordinator_notes");
  });

  const edit = (project, kind, args, ms = 0) =>
    OPS["landing.edit"](db, { project, edit: kind, args, now: at(ms) });
  const enter = (branch, ms = 0, more = {}) =>
    edit("bakery", "join", { branch, machine: "galley", session: "loop-1", ...more }, ms);
  const list = (project, ms = 0) => OPS["landing.list"](db, { project, now: at(ms) });
  const branches = async (project = "bakery", ms = 0) => (await list(project, ms)).map((e) => e.branch);
  const notes = (project = "bakery") => OPS["notes.list"](db, { project });
  const rows = async () =>
    (await db.query("select branch from landing_queue order by id")).map((r) => r.branch);

  it("gives three joins places 0, 1, 2; keeps projects apart; gives a rejoin its entry back", async () => {
    const a = await enter("prd/rye");
    const b = await enter("prd/spelt");
    const c = await enter("plan/oats");
    expect([a.place, b.place, c.place]).toEqual([0, 1, 2]);
    expect(a.id < b.id && b.id < c.id).toBe(true);

    const other = await edit("cellar", "join", { branch: "prd/rye", machine: "pantry" });
    expect(other.place).toBe(0);
    expect(await branches("cellar")).toEqual(["prd/rye"]);
    expect(await branches()).toEqual(["prd/rye", "prd/spelt", "plan/oats"]);

    expect(await enter("prd/spelt", 1000)).toEqual({ id: b.id, place: 1 });
    const refused = await edit("bakery", "join", { branch: "prd/spelt", machine: "larder" });
    expect(refused.refused).toMatch(/prd\/spelt .*galley/);
    expect(refused.holder).toMatchObject({ id: b.id, machine: "galley" });
  });

  it("puts a hot join ahead of waiting entries and an unmerged head, behind earlier hot ones", async () => {
    const a = await enter("prd/rye");
    await enter("prd/spelt");
    const h1 = await enter("hotfix/oven", 0, { hot: true, hotBy: "user" });
    expect(h1.place).toBe(0);
    const h2 = await enter("hotfix/flour", 0, { hot: true, hotBy: "coordinator" });
    expect(h2.place).toBe(1);
    const got = await list("bakery");
    expect(got.map((e) => e.branch)).toEqual(["hotfix/oven", "hotfix/flour", "prd/rye", "prd/spelt"]);
    expect(got[0].headAt).not.toBeNull();
    expect(got.find((e) => e.id === a.id).headAt).toBeNull();

    // A head that has begun its merge is never passed.
    await edit("bakery", "leave", { id: h1.id });
    await edit("bakery", "leave", { id: h2.id });
    expect(await edit("bakery", "commit", { id: a.id })).toEqual({ id: a.id, place: 0 });
    const h3 = await enter("hotfix/salt", 0, { hot: true, hotBy: "user" });
    expect(h3.place).toBe(1);
    expect(await branches()).toEqual(["prd/rye", "hotfix/salt", "prd/spelt"]);
  });

  it("lets only the head commit, and refuses a gone id", async () => {
    const a = await enter("prd/rye");
    const b = await enter("prd/spelt");
    expect((await edit("bakery", "commit", { id: b.id })).refused).toMatch(/not the head/);
    expect(await edit("bakery", "commit", { id: a.id })).toEqual({ id: a.id, place: 0 });
    expect((await list("bakery"))[0].mergingAt).toBe(at(0));
    await edit("bakery", "leave", { id: a.id });
    const gone = await edit("bakery", "commit", { id: a.id });
    expect(gone).toMatchObject({ gone: true });
    expect(gone.refused).toBeTruthy();
  });

  it("drops an entry not renewed for the lease; the next becomes head; its old id is gone", async () => {
    const a = await enter("prd/rye");
    const b = await enter("prd/spelt");
    const later = LEASE_MS + 1000;
    expect(await edit("bakery", "renew", { id: b.id }, LEASE_MS / 2)).toEqual({ id: b.id, place: 1 });
    expect(await edit("bakery", "renew", { id: b.id }, later)).toEqual({ id: b.id, place: 0 });
    const [head] = await list("bakery", later);
    expect(head).toMatchObject({ id: b.id, headAt: at(later) });
    expect(await edit("bakery", "renew", { id: a.id }, later)).toEqual({ gone: true });
    expect(await rows()).toEqual(["prd/spelt"]);
    expect(await notes()).toEqual([]);
  });

  /** Keep ID renewed every minute from FROM to TO (minutes). */
  const keep = async (id, from, to) => {
    for (let m = from; m <= to; m++) await edit("bakery", "renew", { id }, m * MIN);
  };

  it("keeps a renewed head past the cap, noting it again each cap interval until its lease lapses", async () => {
    const a = await enter("prd/rye");
    const b = await enter("prd/spelt");
    // Both renewed in step, so neither lease lapses.
    const both = async (from, to) => {
      for (let m = from; m <= to; m++) {
        await keep(a.id, m, m);
        await keep(b.id, m, m);
      }
    };
    await both(1, 31);
    expect(await branches("bakery", 31 * MIN)).toEqual(["prd/rye", "prd/spelt"]);
    await both(32, 32);
    const first = await notes();
    expect(first).toHaveLength(1);
    // Names the holder; the branch is its only slash, so no path or command line.
    expect(first[0].text).toContain("galley (loop-1)");
    expect(first[0].text.replace("prd/rye", "")).not.toContain("/");
    expect((await edit("bakery", "renew", { id: b.id }, 32 * MIN)).place).toBe(1);

    await both(33, 62);
    expect(await notes()).toHaveLength(2);

    // The head's holder is gone: only the next entry is renewed, past the head's lease.
    await keep(b.id, 63, 65);
    expect(await edit("bakery", "renew", { id: b.id }, 65 * MIN)).toEqual({ id: b.id, place: 0 });
    expect(await rows()).toEqual(["prd/spelt"]);
    expect(await notes()).toHaveLength(2);
  });

  it("gives a kept head that later starts merging the merging note once", async () => {
    const a = await enter("prd/rye");
    await keep(a.id, 1, 31);
    await edit("bakery", "commit", { id: a.id }, 31 * MIN);
    await keep(a.id, 32, 65);
    await edit("bakery", "commit", { id: a.id }, 65 * MIN);
    await keep(a.id, 66, 66);
    const merging = (await notes()).filter((n) => /still merging/.test(n.text));
    expect(merging).toHaveLength(1);
    expect(await notes()).toHaveLength(2);
  });

  it("keeps a merging head past the cap and notes it once", async () => {
    const a = await enter("prd/rye");
    await edit("bakery", "commit", { id: a.id });
    await keep(a.id, 1, 33);
    expect(await branches("bakery", 33 * MIN)).toEqual(["prd/rye"]);
    const n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0].text).toMatch(/prd\/rye.*merging/);
    const [{ noted_at }] = await db.query("select noted_at from landing_queue");
    expect(noted_at).not.toBeNull();
  });

  it("drops an entry that expires while merging, with a note", async () => {
    const a = await enter("prd/rye");
    await enter("prd/spelt", 0);
    await edit("bakery", "commit", { id: a.id });
    const b = await enter("prd/spelt", LEASE_MS);
    expect(b.place).toBe(1);
    expect(await edit("bakery", "renew", { id: b.id }, LEASE_MS + 1000)).toEqual({ id: b.id, place: 0 });
    const n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0].text).toMatch(/prd\/rye.*merging.*head now: prd\/spelt/);
  });

  it("undoes an edit, and its note, when the note's writer fails: both are one transaction", async () => {
    const a = await enter("prd/rye");
    await edit("bakery", "commit", { id: a.id });
    const failing = lineOps({
      kinds: ["land"],
      note: async (tx, project, { why }) => {
        await tx.query("insert into coordinator_notes (project, text) values ($1, $2)", [project, why]);
        throw new Error("no ink");
      },
    });
    const join = { project: "bakery", edit: "join", args: { branch: "prd/spelt", machine: "galley" } };
    await expect(failing["landing.edit"](db, { ...join, now: at(LEASE_MS + 1000) })).rejects.toThrow(
      "no ink",
    );
    expect(await rows()).toEqual(["prd/rye"]);
    expect(await notes()).toEqual([]);
    await OPS["landing.edit"](db, { ...join, now: at(LEASE_MS + 1000) });
    expect(await rows()).toEqual(["prd/spelt"]);
    expect(await notes()).toHaveLength(1);
  });

  it("lists without writing; leave deletes the row", async () => {
    const a = await enter("prd/rye");
    await enter("prd/spelt", LEASE_MS);
    expect(await branches("bakery", LEASE_MS + 1000)).toEqual(["prd/spelt"]);
    expect(await rows()).toEqual(["prd/rye", "prd/spelt"]);
    const [{ head_at }] = await db.query("select head_at from landing_queue where branch = 'prd/spelt'");
    expect(head_at).toBeNull();

    expect(await edit("bakery", "leave", { id: a.id }, 1000)).toEqual({ left: true });
    expect(await rows()).toEqual(["prd/spelt"]);
  });

  it("refuses a landing op called with no project", async () => {
    await expect(OPS["landing.list"](db, {})).rejects.toThrow(/no project/);
    await expect(OPS["landing.edit"](db, { edit: "join", args: {} })).rejects.toThrow(/no project/);
  });
});

describe("the landing operations on a hub below the landing-queue migration", () => {
  it("answer HubOld, and notes.add still works", async () => {
    const dir = testTempDir("line-old-");
    for (const f of migrationFiles())
      if (f.n < landingSchema()) copyFileSync(joinPath(MIGRATIONS_DIR, f.file), joinPath(dir, f.file));
    const db = await connect("pglite:");
    try {
      await migrate(db, { dir });
      await expect(
        OPS["landing.edit"](db, { project: "bakery", edit: "join", args: { branch: "b", machine: "m" } }),
      ).rejects.toThrow(HubOld);
      await expect(OPS["landing.list"](db, { project: "bakery" })).rejects.toThrow(HubOld);
      expect(await OPS["notes.add"](db, { project: "bakery", text: "still here" })).toBeGreaterThan(0);
    } finally {
      await db.end();
    }
  });
});
