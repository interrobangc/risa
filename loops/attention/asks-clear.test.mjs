// The delete of a moved folder's sent ask files (fleet-state-3-5 slice 3): clearableAsks and
// clearSentAsks on folders the move itself marks, against one hub (freshHub: a test Postgres
// database or a `pglite:` folder) through hubCall's child (RISA_HUB_URL), and a dead one. Rows
// are deleted or changed on the hub directly between calls (a PGlite folder opens in one
// process at a time). Clocks are passed as `now`;
// a file written after its send has its mtime set. All projects and asks are fictional.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clearSentAsks, clearableAsks, moveAsks } from "./asks-import.ts";
import { IMPORTING, ON_HUB, storeHooks } from "./asks-store.ts";
import { createAsk } from "./door.ts";
import { readMarker, updateMarker } from "./asks-store.ts";
import { connect } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const DAY = 86_400_000;
// Its slowest case took 2.9 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(30_000);

const root = realpathSync(tempDir("asks-clear-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("RISA_MACHINE_CONFIG", join(root, "home", "machine.json"));
  vi.stubEnv("RISA_HUB_URL", hub);
  vi.stubEnv("RISA_MACHINE_NAME", "galley");
  vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
  vi.stubEnv("RISA_SESSIONS_DIR", "");
  vi.stubEnv("RISA_INBOX_STORE", join(root, "clones"));
}, scaledWait(120_000));
afterEach(() => {
  delete storeHooks.beforeLink;
});
afterAll(() => dropHub());
afterAll(() => {
  vi.unstubAllEnvs();
  removeTemp(root);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });

/** Run SQL with ARGS on the test hub. */
async function sql(/** @type {string} */ text, /** @type {any[]} */ args) {
  const db = await connect(hub);
  try {
    await db.query(text, args);
  } finally {
    await db.end();
  }
}

/** A fixture checkout at root/NAME (its project NAME, no store); returns its asks folder. */
function checkout(/** @type {string} */ name) {
  const main = join(root, name);
  mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  return join(main, ".loops", ".asks");
}

let sessions = 0;
/** A question in DIR's files, each from a session of its own (so no two are the same ask). */
const question = (/** @type {string} */ dir, /** @type {string} */ text) =>
  createAsk(dir, {
    kind: "question",
    topic: "clear",
    session: `prd-clear-${++sessions}`,
    text,
    options: ["yes"],
  });

/** An ask file an older release writes by hand, as ID. */
function handWritten(/** @type {string} */ dir, /** @type {string} */ id, /** @type {string} */ text) {
  const ask = {
    id,
    kind: "report",
    topic: "clear",
    session: `old-${++sessions}`,
    text,
    askedAt: new Date().toISOString(),
  };
  writeFileSync(join(dir, `${id}.json`), `${JSON.stringify(ask, null, 2)}\n`);
}

const move = (/** @type {string} */ dir) => moveAsks(dir, { home: true, jobRelease: () => null });
const askFiles = (/** @type {string} */ dir) =>
  readdirSync(dir)
    .filter((n) => /^a\d+\.json$/.test(n))
    .sort((x, y) => Number(x.slice(1, -5)) - Number(y.slice(1, -5)));
/** Set DIR's file ID as last written MS after the marker's time. */
function writtenAfterMark(/** @type {string} */ dir, /** @type {string} */ id, ms = 60_000) {
  const t = new Date(Date.parse(readMarker(dir).at) + ms);
  utimesSync(join(dir, `${id}.json`), t, t);
}
const dayLater = () => Date.now() + DAY + 120_000;
const NONE = { at: null, go: [], kept: [] };

describe("what may go", () => {
  it(
    "is nothing for an unmarked folder, a mark under a day old, a stray waiting, or no files",
    () => {
      const dir = checkout("bakery");
      question(dir, "Rye?");
      expect(clearableAsks(dir, { now: dayLater() })).toEqual(NONE);
      expect(clearSentAsks(dir, { now: dayLater() })).toEqual({ deleted: 0, kept: [] });

      const mark = (/** @type {number} */ at, /** @type {string[]} */ sent) =>
        writeFileSync(
          join(dir, ON_HUB),
          `${JSON.stringify({ v: 1, project: "bakery", at: new Date(at).toISOString(), renumbered: [], sent })}\n`,
        );
      const at = Date.now() + 1000;
      mark(at, ["a1"]);
      expect(clearableAsks(dir, { now: at + DAY - 60_000 })).toEqual(NONE);
      const now = at + DAY + 60_000;
      expect(clearableAsks(dir, { now }).go).toEqual(["a1"]);
      handWritten(dir, "a7", "Stray.");
      expect(clearableAsks(dir, { now })).toEqual(NONE);

      const empty = checkout("cellar");
      writeFileSync(
        join(empty, ON_HUB),
        `${JSON.stringify({ v: 1, at: new Date(now - 2 * DAY).toISOString(), sent: ["a1"] })}\n`,
      );
      expect(clearableAsks(empty, { now })).toMatchObject({ go: [], kept: [] });
    },
    CASE_MS,
  );
});

describe("the delete", () => {
  it(
    "deletes the sent files written by the mark's time, keeps a later-written one, leaves the rest, finishes a half delete, and keeps a reused number",
    () => {
      const dir = checkout("pantry");
      for (const t of ["One?", "Two?", "Three?", "Four?"]) question(dir, t);
      expect(move(dir)).toMatchObject({ moved: true, imported: 4 });
      mkdirSync(join(dir, "archive"));
      writeFileSync(join(dir, "archive", "a1.json"), '{"id":"a1","text":"Old."}\n');
      mkdirSync(join(dir, ".queue"));
      writeFileSync(join(dir, ".queue", "q1.json"), '{"key":"k"}\n');
      writeFileSync(join(dir, "notes.json"), "{}\n");
      writtenAfterMark(dir, "a4");
      const kept = ["archive/a1.json", ".queue/q1.json", "notes.json", ON_HUB];
      const before = kept.map((f) => readFileSync(join(dir, f)));
      const now = dayLater();

      expect(clearableAsks(dir, { now })).toEqual({
        at: readMarker(dir).at,
        go: ["a1", "a2", "a3"],
        kept: ["a4"],
      });
      rmSync(join(dir, "a1.json")); // a delete that stopped part-way
      expect(clearSentAsks(dir, { now })).toEqual({ deleted: 2, kept: ["a4"] });
      expect(askFiles(dir)).toEqual(["a4.json"]);
      expect(kept.map((f) => readFileSync(join(dir, f)))).toEqual(before);

      handWritten(dir, "a2", "Under a freed number.");
      writtenAfterMark(dir, "a2", 120_000);
      expect(clearableAsks(dir, { now }).kept).toEqual(["a2", "a4"]);
      expect(clearSentAsks(dir, { now })).toEqual({ deleted: 0, kept: ["a2", "a4"] });
      expect(askFiles(dir)).toEqual(["a2.json", "a4.json"]);
    },
    CASE_MS,
  );

  it(
    "deletes a stray a rerun sent and a create that raced the move, by their own send times; keeps one with no send time written after the mark",
    () => {
      const dir = checkout("larder");
      question(dir, "First?");
      let raced = false;
      storeHooks.beforeLink = (d) => {
        if (d !== dir || raced) return;
        raced = true;
        expect(move(dir)).toMatchObject({ moved: true, imported: 1 });
      };
      expect(question(dir, "Raced?").id).toBe("a2");
      delete storeHooks.beforeLink;
      expect(readMarker(dir).sent).toEqual(["a1", "a2"]);
      expect(Object.keys(readMarker(dir).sentAt)).toEqual(["a2"]);

      handWritten(dir, "a3", "Stray.");
      writtenAfterMark(dir, "a3", 1);
      handWritten(dir, "a4", "Older stray.");
      writtenAfterMark(dir, "a4", 1);
      expect(clearableAsks(dir, { now: dayLater() })).toEqual(NONE);
      expect(move(dir)).toMatchObject({ moved: false, strays: 2 });
      // An earlier release sent a4: no send time of its own. Then that release's withSent
      // callers rewrite the mark, spreading it.
      updateMarker(dir, (m) => {
        const { a4: _, ...sentAt } = m.sentAt;
        return { ...m, sentAt };
      });
      updateMarker(dir, (m) => ({
        ...m,
        renumbered: [...(m.renumbered ?? [])],
        sent: [...new Set([...m.sent])],
      }));
      expect(Object.keys(readMarker(dir).sentAt).sort()).toEqual(["a2", "a3"]);

      expect(clearSentAsks(dir, { now: dayLater() })).toEqual({ deleted: 3, kept: ["a4"] });
      expect(askFiles(dir)).toEqual(["a4.json"]);
    },
    CASE_MS,
  );

  it(
    "goes only for files whose same ask the hub holds, a renumbered one under its new number only",
    async () => {
      const dir = checkout("dairy");
      const theirs = (/** @type {string} */ id) => ({
        id,
        kind: "question",
        topic: "clear",
        text: "Theirs.",
        session: `away-${id}`,
        askedAt: "2026-11-01T00:00:00.000Z",
      });
      call("asks.import", {
        project: "dairy",
        machine: "range",
        home: true,
        asks: [theirs("a1"), theirs("a2")],
        highest: 0,
      });
      // An older release's files in the marked folder: sent as strays, under a free id.
      move(dir);
      const texts = ["Renumbered?", "Renumbered, row gone?", "Row gone?", "Another ask?", "Kept as is?"];
      texts.forEach((t, i) => handWritten(dir, `a${i + 1}`, t));
      expect(move(dir).renumbered).toEqual([
        { from: "a1", to: "a6" },
        { from: "a2", to: "a7" },
      ]);
      await sql("delete from asks where project = 'dairy' and id = any($1)", [["a7", "a3"]]);
      await sql(
        `update asks set ask = jsonb_set(ask, '{askedAt}', '"2026-11-02T00:00:00.000Z"') where project = 'dairy' and id = 'a4'`,
        [],
      );
      expect(clearSentAsks(dir, { now: dayLater() })).toEqual({ deleted: 2, kept: ["a2", "a3", "a4"] });
      expect(askFiles(dir)).toEqual(["a2.json", "a3.json", "a4.json"]);
    },
    CASE_MS,
  );

  it(
    "deletes nothing while a live move holds the folder or the hub is down, and takes over a dead holder's lock",
    () => {
      const dir = checkout("scullery");
      question(dir, "Mop?");
      move(dir);
      const now = dayLater();
      writeFileSync(join(dir, IMPORTING), `${process.pid} live`);
      expect(clearSentAsks(dir, { now })).toEqual({ deleted: 0, kept: [], moving: true });
      rmSync(join(dir, IMPORTING));
      expect(clearSentAsks(dir, { now, env: { ...process.env, RISA_HUB_URL: DEAD } })).toEqual({
        deleted: 0,
        kept: [],
        hub: "down",
      });
      expect(askFiles(dir)).toEqual(["a1.json"]);
      const dead = runGroup(process.execPath, ["-e", ""]).pid;
      writeFileSync(join(dir, IMPORTING), `${dead} gone`);
      expect(clearSentAsks(dir, { now })).toEqual({ deleted: 1, kept: [] });
      expect(readdirSync(dir).filter((n) => n === IMPORTING || /^a\d+\.json$/.test(n))).toEqual([]);
    },
    CASE_MS,
  );
});
