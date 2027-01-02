// The seats' fence (seat-fence.ts) at the hub's one entry: every operation is an act or open, a replaced launch's act
// is refused with nothing written, and a takeover and an act never cross. On a real hub; the machines (galley,
// pantry) and the project (bakery) are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { hubCall, hubCallHere } from "./hub.ts";
import { heldHub } from "./hub-worker.ts";
import { FENCED, OPEN, SeatLost, fencedDb } from "./seat-fence.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { replace, sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const root = tempDir("seat-fence-");
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await drop();
  removeTemp(root);
});

/** @param {(db: any) => Promise<any>} run */
async function onDb(run) {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}
const envOf = (/** @type {Record<string, string>} */ extra = {}) => ({ RISA_HUB_URL: url, ...extra });
const notes = () => hubCallHere("notes.list", { project: "bakery" }, { env: envOf() });
const note = (/** @type {Record<string, string>} */ as, text = "a note") =>
  hubCallHere("notes.add", { project: "bakery", text }, { env: envOf(as) });

it("lists every operation as an act or as open, and none twice", () => {
  const listed = [...FENCED, ...OPEN].sort();
  expect(listed).toEqual(Object.keys(OPS).sort());
  expect(new Set(listed).size).toBe(listed.length);
});

describe("a launch replaced in its seat", () => {
  beforeEach(async () => {
    await onDb(async (db) => {
      for (const t of ["seats", "seat_launches", "coordinator_notes", "claims", "session_requests", "asks"])
        await db.query(`delete from ${t}`);
    });
    await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
    await replace(url, { role: "coordinator", machine: "pantry", launch: "p1" });
  });

  const ACTS = /** @type {[string, any][]} */ ([
    ["asks.create", { project: "bakery", machine: "galley", ask: { topic: "ovens", text: "Which one?" } }],
    ["asks.update", { project: "bakery", id: "a1", ask: {}, rev: 1 }],
    ["answers.add", { project: "bakery", id: "a1", answer: "yes" }],
    ["messages.read", { ids: ["x"] }],
    ["mailbox.done", { project: "bakery", machine: "galley", box: "", num: 1 }],
    ["requests.create", { project: "bakery", machine: "galley", record: { kind: "hotfix" } }],
    ["backlog.write", { project: "bakery", rev: 0, put: [{ id: "B-1", title: "An oven" }] }],
    ["claims.edit", { project: "bakery", edit: "claim", args: { topic: "ovens", machine: "galley" } }],
    ["notes.add", { project: "bakery", text: "mine" }],
    ["records.put", { kind: "fleet-brief", key: "bakery", record: {} }],
    ["skeptic.use", { project: "bakery", id: "s1" }],
  ]);

  it("is refused in every family of acts, naming who has the seat, and writes nothing", async () => {
    for (const [op, args] of ACTS) {
      expect(FENCED.has(op), op).toBe(true);
      const said = await hubCallHere(op, args, { env: envOf({ RISA_SEAT_LAUNCH: "g1" }) }).catch((e) => e);
      expect(said, op).toBeInstanceOf(SeatLost);
      expect(said.message).toMatch(/coordinator of bakery.*number 1, now 3, on pantry/);
    }
    const left = await onDb(async (db) => [
      ...(await db.query("select 1 from asks")),
      ...(await db.query("select 1 from claims")),
      ...(await db.query("select 1 from backlog_projects where project = 'bakery'")),
      ...(await db.query("select 1 from coordinator_notes")),
    ]);
    expect(left).toEqual([]);
  });

  it("still marks the claim of a landing that merged before it was replaced", async () => {
    const env = envOf({ RISA_SEAT_LAUNCH: "g1" });
    const args = { topic: "ovens", machine: "galley" };
    const edit = (/** @type {string} */ what) =>
      hubCallHere("claims.edit", { project: "bakery", edit: what, args }, { env }).catch((e) => e);
    expect(await edit("land")).not.toBeInstanceOf(SeatLost);
    expect(await edit("drop")).toBeInstanceOf(SeatLost);
  });

  it("is refused by its session's id too, through a child and through the held hub, and still reads", async () => {
    const env = { ...process.env, ...envOf({ RISA_SESSION_ID: "g1" }) };
    const held = heldHub();
    try {
      for (const call of [hubCall, held.call])
        expect(() => call("notes.add", { project: "bakery", text: "mine" }, { env })).toThrow(SeatLost);
      expect(held.call("notes.list", { project: "bakery" }, { env })).toEqual([]);
    } finally {
      held.drop();
    }
  });

  it("isn't the one that sits there, one the hub doesn't know, nor none at all: those pass", async () => {
    await note({ RISA_SEAT_LAUNCH: "p1" }, "sits");
    await note({ RISA_SESSION_ID: "a-builder" }, "unknown");
    await note({}, "a terminal");
    // The process's word on whose act this is goes before its session's.
    await note({ RISA_SEAT_LAUNCH: "p1", RISA_SESSION_ID: "g1" }, "acts as");
    expect((await notes()).map((/** @type {any} */ n) => n.text).sort()).toEqual([
      "a terminal",
      "acts as",
      "sits",
      "unknown",
    ]);
  });

  it("keeps its number over a restart on its own machine", async () => {
    await sit(url, { role: "coordinator", machine: "pantry", launch: "p2" });
    await note({ RISA_SEAT_LAUNCH: "p1" }, "a landing it had begun");
    expect(await notes()).toHaveLength(1);
  });
});

// Two connections at once: PGlite's folder has one.
describe.skipIf(!process.env.RISA_TEST_PG_URL)("a takeover and an act at once", () => {
  beforeEach(() =>
    onDb(async (db) => {
      for (const t of ["seats", "seat_launches", "coordinator_notes"]) await db.query(`delete from ${t}`);
      await sit(url, { role: "coordinator", machine: "galley", launch: "g1" });
    }),
  );
  const add = "insert into coordinator_notes (project, text) values ('bakery', 'in flight')";
  /** A promise and its opener. */
  const gate = () => {
    let open = () => {};
    return { shut: new Promise((r) => (open = () => r(undefined))), open: () => open() };
  };

  it("lets an act in flight end first, and the takeover comes after it", async () => {
    await onDb(async (db) => {
      const inside = gate();
      const go = gate();
      const act = fencedDb(db, "g1").tx(async (t) => {
        inside.open();
        await go.shut;
        await t.query(add);
      });
      await inside.shut;
      let taken = false;
      const takeover = replace(url, { role: "coordinator", machine: "pantry", launch: "p1" }).then(
        () => (taken = true),
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(taken).toBe(false);
      go.open();
      await act;
      await takeover;
      expect(await notes()).toHaveLength(1);
    });
  });

  it("refuses an act that waited on a takeover", async () => {
    await onDb(async (db) => {
      const locked = gate();
      const go = gate();
      const takeover = db.tx(async (t) => {
        await t.query("update seats set number = number + 1, machine = 'pantry', launch = 'p1'");
        locked.open();
        await go.shut;
      });
      await locked.shut;
      const act = note({ RISA_SEAT_LAUNCH: "g1" }).catch((e) => e);
      await new Promise((r) => setTimeout(r, 300));
      go.open();
      await takeover;
      expect(await act).toBeInstanceOf(SeatLost);
      expect(await notes()).toEqual([]);
    });
  });
});
