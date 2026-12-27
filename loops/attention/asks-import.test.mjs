// The move (fleet-state-3 slice 4): moveAsks and the store called in process on one hub
// (freshHub: a test Postgres database or a `pglite:` folder) through hubCall's child
// (RISA_HUB_URL), a synchronous fake hub for the hub that throws and the hub without the
// table; the creates and changes racing a move run in child
// processes, steered by the store's test hooks and files in the test's folder. A child and
// the move never call the hub at once (a PGlite folder opens in one process at a time). The
// homes file is a temp bare repo's. All projects, machines and asks are fictional.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storeFor as inboxStoreFor } from "../store/private-store-write.ts";
import { beginMove } from "./asks-aside.ts";
import { moveAsks, moveNote, restartList, strayAsks } from "./asks-import.ts";
import { ASIDE, IMPORTING, ON_HUB } from "./asks-store.ts";
import { answerAsk, createAsk, getAsk, listAsks, markMoved } from "./door.ts";
import { readMarker } from "./asks-store.ts";
import { toolCmd } from "../config/config.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { leadScene } from "../test-support/test-lead.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { isLateCard } from "../planning/door.ts";

const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASKS_MODULE = new URL("./tidy.ts", import.meta.url).href;
const DOOR_MODULE = new URL("./door.ts", import.meta.url).href;
const STORE_MODULE = new URL("./asks-store.ts", import.meta.url).href;
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const DAY = 86_400_000;
// Each hub call is a child opening the PGlite folder (about a second, more under load).
// Its slowest case took 4.2 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(30_000);

const root = realpathSync(tempDir("asks-import-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const inbox = join(root, "inbox.git");
const broken = join(root, "broken.git");
let hub = "";
let dropHub = async () => {};

/** The store REPO's FILE as TEXT, written from a writer clone of its own. */
const put = (/** @type {string} */ repo, /** @type {string} */ file, /** @type {string} */ text) =>
  inboxStoreFor(repo, { env: { RISA_INBOX_STORE: join(root, "writer") } }).write(
    file,
    () => text,
    `edit ${file}`,
    {
      log: () => {},
    },
  );

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  for (const repo of [inbox, broken]) execFileSync("git", ["init", "-q", "--bare", "-b", "main", repo]);
  // The claims are on the hub, so the lease is in use: galley leads orchard and pantry.
  put(inbox, MARKER_FILE, markerText(["claims"]));
  for (const project of ["orchard", "pantry"]) await leadScene(hub, { project, machine: "galley" });
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("RISA_MACHINE_CONFIG", join(root, "home", "machine.json"));
  vi.stubEnv("RISA_HUB_URL", hub);
  vi.stubEnv("RISA_MACHINE_NAME", "galley");
  vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
  vi.stubEnv("RISA_SESSIONS_DIR", "");
  vi.stubEnv("RISA_INBOX_STORE", join(root, "clones"));
}, scaledWait(120_000));
afterAll(() => dropHub());
afterAll(() => {
  vi.unstubAllEnvs();
  removeTemp(root);
});

/** A hub call of the test's own. */
const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });
/** PROJECT's rows on the hub, archived too, as [id, text]. */
const rows = (/** @type {string} */ project) =>
  call("asks.list", { project, archived: true }).map((/** @type {any} */ r) => [r.ask.id, r.ask.text]);
/** No watchdog job: restart names no job unless a case asks. */
const noJob = () => null;

/**
 * A fixture checkout at root/DIR with a config named NAME, its inbox (a store file, which
 * names the project) on REPO when FILE is given; returns its unmarked asks folder.
 */
function checkout(dir, { name = dir, file = /** @type {string | null} */ (null), repo = inbox } = {}) {
  const main = join(root, dir);
  mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
  const config = { ...sample, name, ...(file ? { inbox: { repo, file } } : {}) };
  writeFileSync(join(main, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  return join(main, ".loops", ".asks");
}

/** A question in DIR's files (the folder unmarked). */
const question = (/** @type {string} */ dir, /** @type {string} */ text, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "move",
    session: "prd-move",
    text,
    options: ["yes", "no"],
    ...extra,
  });

/** The ask files in an asks folder (not its archive). */
const askFiles = (/** @type {string} */ dir) =>
  readdirSync(dir)
    .filter((n) => /^a\d+\.json$/.test(n))
    .sort();
/** An ask's file as it is. */
const fileAsk = (/** @type {string} */ dir, /** @type {string} */ id) =>
  JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));

const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Wait (blocking) until FILE exists, at most MS. */
function until(/** @type {() => boolean} */ ok, ms = 120_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    pause(20);
  }
}

let runs = 0;
/**
 * Start BODY (a function body returning a value; `asks`, `store`, `fs`, `until` and `signal`
 * in scope) in a child; returns a reader of its result (blocking until it is written):
 * { value } or { error, name }. `signal(name)` writes a file the test waits on (seen(name)).
 */
function child(/** @type {string} */ body) {
  const n = ++runs;
  const out = join(root, `child-${n}.json`);
  const script = `
const asks = { ...(await import(${JSON.stringify(ASKS_MODULE)})), ...(await import(${JSON.stringify(DOOR_MODULE)})) };
const store = await import(${JSON.stringify(STORE_MODULE)});
const fs = await import("node:fs");
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const until = (ok, ms = 120000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error("timed out"); pause(20); } };
const signal = (name) => fs.writeFileSync(${JSON.stringify(join(root, `sig-${n}-`))} + name, "");
const seen = (name) => fs.existsSync(${JSON.stringify(join(root, `sig-${n}-`))} + name);
let result;
try { result = { value: (() => { ${body} })() }; } catch (e) { result = { error: e.message, name: e.name }; }
fs.writeFileSync(${JSON.stringify(`${out}.tmp`)}, JSON.stringify(result));
fs.renameSync(${JSON.stringify(`${out}.tmp`)}, ${JSON.stringify(out)});
`;
  spawnGroup(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    env: { ...process.env },
    stdio: "ignore",
    limit: 200,
  });
  return {
    /** Whether the child signalled NAME. */
    seen: (/** @type {string} */ name) => existsSync(join(root, `sig-${n}-${name}`)),
    /** Signal NAME to the child. */
    signal: (/** @type {string} */ name) => writeFileSync(join(root, `sig-${n}-${name}`), ""),
    done: () => existsSync(out),
    result: () => {
      until(() => existsSync(out));
      return JSON.parse(readFileSync(out, "utf8"));
    },
  };
}

describe("a home folder's move", () => {
  it(
    "keeps the ids, numbers the next create above the archive, marks the folder, keeps the files, and does nothing again",
    () => {
      const dir = checkout("pantry-galley", { name: "pantry-site", file: "pantry.md" });
      question(dir, "Rye or spelt?");
      question(dir, "Which oven?");
      mkdirSync(join(dir, "archive"));
      writeFileSync(
        join(dir, "archive", "a9.json"),
        `${JSON.stringify({ id: "a9", kind: "report", topic: "move", text: "Old.", doneAt: "2026-11-01T00:00:00.000Z" })}\n`,
      );
      const got = moveAsks(dir, { jobRelease: noJob });
      expect(got).toEqual({ moved: true, imported: 2, renumbered: [], strays: 0, restart: [] });
      expect(rows("pantry")).toEqual([
        ["a1", "Rye or spelt?"],
        ["a2", "Which oven?"],
      ]);
      expect(call("asks.get", { project: "pantry", id: "a1" })?.machine).toBe("galley");
      expect(readMarker(dir)).toMatchObject({ v: 1, project: "pantry", renumbered: [], sent: ["a1", "a2"] });
      expect(askFiles(dir)).toEqual(["a1.json", "a2.json"]);
      expect(existsSync(join(dir, IMPORTING))).toBe(false);
      expect(createAsk(dir, { kind: "report", topic: "move", text: "Bread is up." }).id).toBe("a10");
      expect(askFiles(dir)).toEqual(["a1.json", "a2.json"]);
      expect(moveAsks(dir, { jobRelease: noJob })).toEqual({
        moved: false,
        imported: 0,
        renumbered: [],
        strays: 0,
        restart: [],
      });
      expect(moveNote(dir)).toBeNull();

      // An older release's create, after the move: a file the hub doesn't hold (a10 is taken).
      writeFileSync(
        join(dir, "a10.json"),
        `${JSON.stringify({ id: "a10", kind: "report", topic: "move", text: "Stray.", askedAt: "2026-12-02T00:00:00.000Z" })}\n`,
      );
      expect(listAsks(dir, { owed: isLateCard }).map((a) => a.text)).not.toContain("Stray.");
      expect(strayAsks(dir)).toEqual(["a10"]);
      expect(moveNote(dir)).toEqual({ strays: ["a10"] });
      expect(moveAsks(dir, { jobRelease: noJob })).toEqual({
        moved: false,
        imported: 1,
        renumbered: [{ from: "a10", to: "a11" }],
        strays: 1,
        restart: [],
      });
      expect(getAsk(dir, "a11").text).toBe("Stray.");
      expect(moveNote(dir)).toBeNull();
      expect(moveAsks(dir, { jobRelease: noJob })).toMatchObject({ imported: 0, strays: 0 });
      expect(rows("pantry")).toHaveLength(4);
    },
    CASE_MS,
  );

  it(
    "moves a config with no inbox as home under its name, and the next create goes there",
    () => {
      const dir = checkout("medlar");
      question(dir, "Pick now?");
      expect(moveNote(dir)).toEqual({ unmoved: true });
      expect(moveAsks(dir, { jobRelease: noJob })).toMatchObject({ moved: true, imported: 1 });
      expect(createAsk(dir, { kind: "report", topic: "move", text: "Picked." }).id).toBe("a2");
      expect(rows("medlar")).toEqual([
        ["a1", "Pick now?"],
        ["a2", "Picked."],
      ]);
      expect(askFiles(dir)).toEqual(["a1.json"]);
    },
    CASE_MS,
  );
});

describe("a move refused", () => {
  it(
    "by a hub down, a dead URL, a hub without the table and no hub, storing nothing",
    () => {
      const dir = checkout("quince");
      question(dir, "Frost cover?");
      const untouched = () => {
        expect(existsSync(join(dir, ON_HUB))).toBe(false);
        expect(readdirSync(dir).filter((n) => n.startsWith("."))).toEqual([]);
      };
      const down = moveAsks(dir, {
        hub: () => {
          throw new HubDown("no answer");
        },
        jobRelease: noJob,
      });
      expect(down).toEqual({ refused: expect.stringContaining("can't be reached") });
      untouched();
      const dead = moveAsks(dir, { env: { ...process.env, RISA_HUB_URL: DEAD }, jobRelease: noJob });
      expect(dead).toEqual({ refused: expect.stringContaining("can't be reached") });
      untouched();
      expect(
        moveAsks(dir, {
          hub: () => {
            throw new HubOld(10, 11);
          },
        }),
      ).toEqual({ refused: `the hub has no asks table yet: run ${toolCmd.prd} db migrate` });
      expect(moveAsks(dir, { env: { ...process.env, RISA_HUB_URL: "" } })).toEqual({
        refused: "no hub is configured: the asks stay in files",
      });
      expect(moveNote(dir, { env: { ...process.env, RISA_HUB_URL: "" } })).toBeNull();
      untouched();
      expect(createAsk(dir, { kind: "report", topic: "move", text: "Covered." }).id).toBe("a2");
      expect(askFiles(dir)).toEqual(["a1.json", "a2.json"]);
      expect(rows("quince")).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "lets go when the hub throws after the first import, and the next run moves everything once",
    () => {
      const dir = checkout("sorrel");
      question(dir, "Cut back?");
      question(dir, "Water?");
      let calls = 0;
      const flaky = (/** @type {string} */ op, /** @type {any} */ args) => {
        const r = call(op, args);
        if (op === "asks.import" && ++calls === 1) throw new HubDown("the answer was lost");
        return r;
      };
      expect(moveAsks(dir, { hub: flaky, jobRelease: noJob })).toEqual({
        refused: expect.stringContaining("can't be reached"),
      });
      expect(existsSync(join(dir, ON_HUB))).toBe(false);
      expect(existsSync(join(dir, IMPORTING))).toBe(false);
      expect(readdirSync(dir).filter((n) => n.endsWith(".lock"))).toEqual([]);
      expect(moveAsks(dir, { hub: flaky, jobRelease: noJob })).toMatchObject({ moved: true, renumbered: [] });
      expect(rows("sorrel")).toEqual([
        ["a1", "Cut back?"],
        ["a2", "Water?"],
      ]);
    },
    CASE_MS,
  );

  it(
    "a project nobody leads yet, and one whose store has no lease in use, each move as the lead's",
    () => {
      const dir = checkout("fennel", { file: "fennel.md", repo: broken });
      question(dir, "Seed?");
      expect(moveAsks(dir, { jobRelease: noJob })).toMatchObject({ moved: true, imported: 1 });
      const unclaimed = checkout("chicory", { file: "chicory.md" });
      question(unclaimed, "Force?");
      expect(moveAsks(unclaimed, { jobRelease: noJob })).toMatchObject({ moved: true, imported: 1 });
      expect(rows("chicory")).toEqual([["a1", "Force?"]]);
    },
    CASE_MS,
  );
});

describe("a checkout of a project that moved from another one (RISA-5641)", () => {
  /** The asks set aside in DIR, by file name. */
  const asideIn = (/** @type {string} */ dir) => readdirSync(join(dir, ASIDE)).sort();
  /** FN run as the machine NAME. */
  const on = (/** @type {string} */ name, /** @type {() => void} */ fn) => {
    vi.stubEnv("RISA_MACHINE_NAME", name);
    try {
      fn();
    } finally {
      vi.stubEnv("RISA_MACHINE_NAME", "galley");
    }
  };

  it(
    "is refused before the lead moves, then sends nothing: its files are set aside, and its old ids refused for a day",
    () => {
      const away = checkout("orchard-larder", { name: "orchard-site", file: "orchard.md" });
      const home = checkout("orchard-galley", { name: "orchard-site", file: "orchard.md" });
      on("larder", () => {
        question(away, "Ladder east?");
        question(away, "Ladder west?");
        answerAsk(away, "a2", "1");
        expect(moveAsks(away, { jobRelease: noJob })).toEqual({
          refused: "this machine is not orchard's lead: move the asks on galley first",
        });
        expect(existsSync(join(away, ON_HUB))).toBe(false);
        // One that can't be parsed is set aside like the rest.
        writeFileSync(join(away, "a3.json"), "{ half a fi");
      });
      question(home, "Prune now?");
      expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ moved: true, imported: 1 });
      on("larder", () => {
        const unread = [{ id: "a3", why: expect.stringContaining("JSON") }];
        const aside = {
          ids: ["a1", "a2", "a3"],
          open: ["a1"],
          unread,
          unsent: [],
          folder: join(away, ASIDE),
        };
        const got = moveAsks(away, { jobRelease: noJob });
        expect(got).toEqual({ moved: true, imported: 0, renumbered: [], strays: 0, restart: [], aside });
        expect(rows("orchard")).toEqual([["a1", "Prune now?"]]);
        expect(askFiles(away)).toEqual([]);
        expect(asideIn(away)).toEqual(["a1.json", "a2.json", "a3.json"]);
        expect(moveNote(away)).toBeNull();
        expect(moveAsks(away, { jobRelease: noJob })).toMatchObject({ moved: false, imported: 0 });
        expect(listAsks(away, { owed: isLateCard }).map((a) => a.text)).toEqual(["Prune now?"]);
        // A session that filed a1 here never reads or answers the project's own a1.
        expect(() => getAsk(away, "a1")).toThrow(/a1 was this checkout's own, set aside/);
        expect(() => answerAsk(away, "a1", "1")).toThrow(/set aside/);
        const marker = readMarker(away);
        writeFileSync(
          join(away, ON_HUB),
          JSON.stringify({ ...marker, at: new Date(Date.parse(marker.at) - DAY - 1).toISOString() }),
        );
        expect(getAsk(away, "a1")).toMatchObject({ text: "Prune now?", machine: "galley" });
      });
    },
    CASE_MS,
  );

  it(
    "on the lead's machine too, where the hub holds none of its asks, naming what a run cut short set aside too",
    () => {
      const [home, second] = ["one", "two"].map((n) => checkout(`damson-${n}`, { name: "damson" }));
      question(second, "Old stake?");
      question(home, "Stake?");
      expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ imported: 1 });
      question(second, "Older stake?");
      mkdirSync(join(second, ASIDE));
      renameSync(join(second, "a1.json"), join(second, ASIDE, "a1.json"));
      // What is left to set aside keeps it from being marked by itself.
      expect(markMoved(second)).toBe(false);
      const aside = { ids: ["a1", "a2"], open: ["a1", "a2"] };
      expect(moveAsks(second, { jobRelease: noJob })).toMatchObject({ imported: 0, aside });
      expect(rows("damson")).toEqual([["a1", "Stake?"]]);
      expect(asideIn(second)).toEqual(["a1.json", "a2.json"]);
    },
    CASE_MS,
  );

  it(
    "goes on from a run cut short with what that one began with, over no name taken, and names what couldn't be sent",
    () => {
      const [home, second] = ["one", "two"].map((n) => checkout(`medlars-${n}`, { name: "medlars" }));
      question(home, "Blet?");
      for (const text of ["Old one?", "Old two?"]) question(second, text);
      expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ imported: 1 });
      mkdirSync(join(second, ASIDE));
      writeFileSync(join(second, ASIDE, "a1.json"), "kept");
      // The first run was cut short once it had moved a2; then a3 is filed.
      writeFileSync(join(second, ".move-began.json"), JSON.stringify(["a1", "a2"]));
      renameSync(join(second, "a2.json"), join(second, ASIDE, "a2.json"));
      const late = {
        id: "a3",
        kind: "question",
        topic: "move",
        text: "New?",
        askedAt: "2026-12-02T00:00:00.000Z",
      };
      writeFileSync(join(second, "a3.json"), JSON.stringify(late));
      writeFileSync(join(second, "a4.json"), "{ half");
      writeFileSync(join(second, "a5.json"), "{}");
      const got = /** @type {any} */ (
        moveAsks(second, {
          jobRelease: noJob,
          hub: (/** @type {string} */ op, /** @type {any} */ args) => {
            if (op === "asks.import" && args.asks[0].id) throw new HubDown("no answer");
            return call(op, args);
          },
        })
      );
      expect(got.aside).toMatchObject({
        ids: ["a1", "a1.2", "a2"],
        open: ["a1.2", "a2"],
        unread: [{ id: "a1" }],
        unsent: [
          { id: "a3", why: "no answer" },
          { id: "a4", why: expect.stringContaining("JSON") },
          { id: "a5", why: expect.stringContaining("needs an id") },
        ],
      });
      expect(readFileSync(join(second, ASIDE, "a1.json"), "utf8")).toBe("kept");
      expect(asideIn(second)).toEqual(["a1.2.json", "a1.json", "a2.json"]);
      // The next run names the one that can't be read; with it gone, the other is sent.
      expect(moveAsks(second, { jobRelease: noJob })).toEqual({
        refused: expect.stringContaining("a4.json"),
      });
      for (const id of ["a4", "a5"]) rmSync(join(second, `${id}.json`));
      expect(moveAsks(second, { jobRelease: noJob })).toMatchObject({ moved: false, strays: 1, imported: 1 });
      expect(rows("medlars").map(([, text]) => text)).toEqual(["Blet?", "New?"]);
    },
    CASE_MS,
  );

  it("keeps the ids it began with when it is refused with some set aside, and drops them when none was", () => {
    const dir = checkout("bletted");
    const file = (/** @type {string} */ id) => writeFileSync(join(dir, `${id}.json`), "{}");
    const kept = () => existsSync(join(dir, ".move-began.json"));
    file("a1");
    beginMove(dir).over(false);
    expect(kept()).toBe(false);
    const cut = beginMove(dir);
    mkdirSync(join(dir, ASIDE));
    cut.over(false);
    file("a2");
    const next = beginMove(dir);
    expect(next.old).toEqual(["a1"]);
    next.over(true);
    expect(kept()).toBe(false);
  });

  it(
    "is set aside though it is a copy of the folder that moved, on another machine",
    () => {
      const [home, copy] = ["one", "two"].map((n) => checkout(`sloe-${n}`, { name: "sloe" }));
      question(home, "Pick after frost?");
      writeFileSync(join(copy, "a1.json"), readFileSync(join(home, "a1.json")));
      question(copy, "Only here?");
      expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ imported: 1 });
      on("larder", () =>
        expect(moveAsks(copy, { jobRelease: noJob })).toMatchObject({ aside: { ids: ["a1", "a2"] } }),
      );
      expect(rows("sloe")).toEqual([["a1", "Pick after frost?"]]);
    },
    CASE_MS,
  );

  it(
    "sends what is filed there meanwhile, passes over what is archived meanwhile, and nothing old if the lead's move comes first",
    () => {
      const [home, away, late, empty] = ["one", "two", "three", "four"].map((n) =>
        checkout(`cob-${n}`, { name: "cob" }),
      );
      question(home, "Net the cobs?");
      question(late, "Old here?");
      for (const text of ["Archived now?", "Old?"]) question(away, text);
      // The lead's first move lands after this one has asked whether there was one.
      const beaten = (/** @type {string} */ op, /** @type {any} */ args) => {
        const got = call(op, args);
        if (op === "asks.state") expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ imported: 1 });
        return got;
      };
      expect(moveAsks(late, { hub: beaten, jobRelease: noJob })).toMatchObject({ aside: { ids: ["a1"] } });
      /** The hub, WHAT done as it is asked whether the project has moved. */
      const meanwhile =
        (/** @type {() => void} */ what) => (/** @type {string} */ op, /** @type {any} */ args) => {
          if (op === "asks.state") what();
          return call(op, args);
        };
      const filed = (/** @type {string} */ dir, /** @type {string} */ id, /** @type {string} */ text) =>
        writeFileSync(
          join(dir, `${id}.json`),
          JSON.stringify({
            id,
            kind: "question",
            topic: "move",
            text,
            session: dir,
            askedAt: "2026-12-01T00:00:00.000Z",
          }),
        );
      const hubOf = meanwhile(() => {
        // Written down by now, should the move die here.
        const began = JSON.parse(readFileSync(join(away, ".move-began.json"), "utf8"));
        expect(began).toEqual(["a1", "a2"]);
        mkdirSync(join(away, "archive"));
        renameSync(join(away, "a1.json"), join(away, "archive", "a1.json"));
        // Begun before the move, by its time.
        filed(away, "a3", "Filed now?");
      });
      expect(moveAsks(away, { hub: hubOf, jobRelease: noJob })).toMatchObject({ aside: { ids: ["a2"] } });
      expect(readdirSync(away).filter((n) => n.startsWith("."))).toEqual([ON_HUB]);
      expect(markMoved(empty, { hub: meanwhile(() => filed(empty, "a1", "Filed now too?")) })).toBe(true);
      expect(rows("cob").map(([, text]) => text)).toEqual(["Net the cobs?", "Filed now?", "Filed now too?"]);
      expect(existsSync(join(empty, ASIDE))).toBe(false);
    },
    CASE_MS,
  );

  it(
    "with no ask of its own is marked by its first ask, which goes to the hub; not before the project moves, nor with the hub down",
    () => {
      const home = checkout("bullace-one", { name: "bullace" });
      question(home, "Hedge?");
      const empty = checkout("bullace-two", { name: "bullace" });
      /** @type {string[]} */
      const said = [];
      const say = (/** @type {string} */ line) => void said.push(line);
      expect(markMoved(empty, { say })).toBe(false);
      expect(moveAsks(home, { jobRelease: noJob })).toMatchObject({ imported: 1 });
      const down = { ...process.env, RISA_HUB_URL: DEAD };
      expect(markMoved(empty, { env: down, say })).toBe(false);
      expect(said).toEqual([expect.stringContaining("can't tell whether bullace's asks are on the hub")]);
      expect(existsSync(join(empty, ON_HUB))).toBe(false);
      expect(question(empty, "Gate?").id).toBe("a2");
      expect(askFiles(empty)).toEqual([]);
      expect(rows("bullace")).toEqual([
        ["a1", "Hedge?"],
        ["a2", "Gate?"],
      ]);
      // One with old asks, archived ones alone too, waits for the command.
      const old = checkout("bullace-three", { name: "bullace" });
      mkdirSync(join(old, "archive"));
      writeFileSync(join(old, "archive", "a4.json"), "{}");
      expect(markMoved(old, { say })).toBe(false);
    },
    CASE_MS,
  );
});

describe("asks filed during a move", () => {
  it(
    "a create that waited on the folder lock goes to the hub",
    () => {
      const dir = checkout("thyme");
      question(dir, "Dry it?");
      /** @type {ReturnType<typeof child> | null} */
      let c = null;
      const got = moveAsks(dir, {
        jobRelease: noJob,
        hooks: {
          afterLock: () => {
            c = child(
              `signal("start"); return asks.createAsk(${JSON.stringify(dir)}, { kind: "report", topic: "move", text: "Hung." });`,
            );
            until(() => /** @type {any} */ (c).seen("start"));
            pause(300);
          },
        },
      });
      expect(got).toMatchObject({ moved: true, imported: 1 });
      const made = /** @type {any} */ (c).result();
      expect(made.value).toMatchObject({ id: "a2", machine: "galley" });
      expect(askFiles(dir)).toEqual(["a1.json"]);
      expect(rows("thyme")).toEqual([
        ["a1", "Dry it?"],
        ["a2", "Hung."],
      ]);
    },
    CASE_MS,
  );

  it(
    "an answer that waited on the folder lock goes to the hub",
    () => {
      const dir = checkout("basil");
      question(dir, "Pinch it?");
      /** @type {ReturnType<typeof child> | null} */
      let c = null;
      moveAsks(dir, {
        jobRelease: noJob,
        hooks: {
          afterLock: () => {
            c = child(`signal("start"); return asks.answerAsk(${JSON.stringify(dir)}, "a1", "1");`);
            until(() => /** @type {any} */ (c).seen("start"));
            pause(300);
          },
        },
      });
      expect(/** @type {any} */ (c).result().value).toMatchObject({ id: "a1", answer: "yes" });
      expect(fileAsk(dir, "a1").answer).toBeFalsy();
      expect(getAsk(dir, "a1")).toMatchObject({ answer: "yes" });
    },
    CASE_MS,
  );

  it(
    "a create that links after the first listing is sent by the second, under its id",
    () => {
      const dir = checkout("chive");
      question(dir, "Snip?");
      const c = child(`store.storeHooks.beforeLink = () => { signal("checked"); until(() => seen("go")); };
        return asks.createAsk(${JSON.stringify(dir)}, { kind: "report", topic: "move", text: "Late." });`);
      until(() => c.seen("checked"));
      const got = moveAsks(dir, {
        jobRelease: noJob,
        hooks: {
          afterFirstImport: () => {
            c.signal("go");
            until(c.done);
          },
        },
      });
      expect(c.result().value).toMatchObject({ id: "a2", text: "Late." });
      expect(got).toMatchObject({ moved: true, imported: 2 });
      expect(rows("chive")).toEqual([
        ["a1", "Snip?"],
        ["a2", "Late."],
      ]);
      expect(strayAsks(dir)).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "a change past the check that waited on the ask's lock the move held writes to the hub",
    () => {
      const dir = checkout("dill");
      question(dir, "Seed head?");
      const c =
        child(`store.storeHooks.changeChecked = (d, id) => { signal("checked"); until(() => fs.existsSync(d + "/." + id + ".lock")); };
        return asks.answerAsk(${JSON.stringify(dir)}, "a1", "2", { lockWaitMs: 120000 });`);
      until(() => c.seen("checked"));
      expect(moveAsks(dir, { jobRelease: noJob })).toMatchObject({ moved: true });
      expect(c.result().value).toMatchObject({ id: "a1", answer: "no" });
      expect(fileAsk(dir, "a1").answer).toBeFalsy();
      expect(getAsk(dir, "a1")).toMatchObject({ answer: "no" });
    },
    CASE_MS,
  );

  it(
    "a change holding the ask's lock before the move reaches it: the move waits, and the write is on the hub",
    () => {
      const dir = checkout("mint");
      question(dir, "Contain it?");
      const c =
        child(`store.storeHooks.changeLocked = (d) => { store.storeHooks.changeLocked = undefined; signal("locked"); until(() => fs.existsSync(d + "/.importing")); };
        return asks.answerAsk(${JSON.stringify(dir)}, "a1", "1");`);
      until(() => c.seen("locked"));
      expect(moveAsks(dir, { jobRelease: noJob })).toMatchObject({ moved: true, imported: 1 });
      expect(c.result()).toEqual({ value: expect.objectContaining({ id: "a1", answer: "yes" }) });
      expect(fileAsk(dir, "a1").answer).toBeFalsy();
      expect(getAsk(dir, "a1")).toMatchObject({ answer: "yes" });
    },
    CASE_MS,
  );

  it(
    "the same change with the move failing: in the file, nothing on the hub, the folder unmarked",
    () => {
      const dir = checkout("lovage");
      question(dir, "Stake it?");
      const c =
        child(`store.storeHooks.changeLocked = (d) => { store.storeHooks.changeLocked = undefined; signal("locked"); until(() => fs.existsSync(d + "/.importing")); };
        return asks.answerAsk(${JSON.stringify(dir)}, "a1", "1");`);
      until(() => c.seen("locked"));
      const down = (/** @type {string} */ op) => {
        if (op === "asks.import") throw new HubDown("no answer");
      };
      expect(moveAsks(dir, { hub: down, jobRelease: noJob })).toEqual({
        refused: expect.stringContaining("can't be reached"),
      });
      expect(c.result()).toEqual({ value: expect.objectContaining({ id: "a1", answer: "yes" }) });
      expect(fileAsk(dir, "a1").answer).toBe("yes");
      expect(existsSync(join(dir, ON_HUB))).toBe(false);
      expect(rows("lovage")).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "a create that links after the marker and the second listing sends itself, with the folder lock gone or standing",
    () => {
      const dir = checkout("borage");
      question(dir, "Bees?");
      const after =
        child(`store.storeHooks.beforeLink = () => { signal("checked"); until(() => seen("go")); };
        return asks.createAsk(${JSON.stringify(dir)}, { kind: "report", topic: "move", text: "After." });`);
      until(() => after.seen("checked"));
      const standing =
        child(`store.storeHooks.beforeLink = () => { signal("checked"); until(() => seen("go")); };
        return asks.createAsk(${JSON.stringify(dir)}, { kind: "report", topic: "move", text: "Beside." });`);
      until(() => standing.seen("checked"));
      const got = moveAsks(dir, {
        jobRelease: noJob,
        hooks: {
          afterSecondListing: () => {
            standing.signal("go");
            until(standing.done);
          },
        },
      });
      expect(got).toMatchObject({ moved: true, imported: 1 });
      // Both chose a2 in the files: the one beside the lock linked it, the later one the next.
      const beside = standing.result().value;
      expect(beside).toMatchObject({ id: "a2", text: "Beside.", machine: "galley" });
      after.signal("go");
      const late = after.result().value;
      expect(late).toMatchObject({ text: "After.", machine: "galley" });
      expect(late.id).not.toBe("a2");
      expect(rows("borage").sort()).toEqual(
        [
          ["a1", "Bees?"],
          ["a2", "Beside."],
          [late.id, "After."],
        ].sort(),
      );
      expect(strayAsks(dir)).toEqual([]);
    },
    CASE_MS,
  );
});

describe("what still runs an older release", () => {
  it(
    "names an older release's wait under a live session and its watchdog job, and moves all the same",
    () => {
      const dir = checkout("sage");
      question(dir, "Prune?");
      question(dir, "Feed?");
      const sessions = join(dirname(dir), ".sessions");
      mkdirSync(sessions, { recursive: true });
      const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
      writeFileSync(
        join(sessions, "prd-sage.json"),
        JSON.stringify({ pid: process.pid, kind: "prd", started }),
      );
      const other = join(root, "release-0.6.9", "loops");
      const table = new Map([
        [900001, { ppid: process.pid, args: `node ${join(other, "ask.mjs")} ask --wait a2` }],
        [900002, { ppid: process.pid, args: `node ${join(LOOPS, "ask.mjs")} ask --wait a1` }],
        [900003, { ppid: 1, args: `node ${join(other, "tend.mjs")} --watch` }],
        [900004, { ppid: process.pid, args: `node ${join(other, "asks", "ask.ts")} ask --wait a3` }],
        [900006, { ppid: process.pid, args: `node ${join(other, "commands", "ask-front.ts")} asks --watch` }],
        [
          900007,
          { ppid: process.pid, args: `node ${join(LOOPS, "commands", "ask-front.ts")} ask --wait a4` },
        ],
        [900005, { ppid: process.pid, args: `node ${join(LOOPS, "asks", "ask.ts")} ask --wait a4` }],
      ]);
      const got = moveAsks(dir, { table, jobRelease: noJob });
      expect(got).toMatchObject({ moved: true, imported: 2 });
      expect(/** @type {any} */ (got).restart).toEqual([
        expect.objectContaining({ pid: 900001, ask: "a2", what: "ask --wait a2" }),
        expect.objectContaining({ pid: 900004, ask: "a3", what: "ask --wait a3" }),
        expect.objectContaining({ pid: 900006, ask: null, what: "asks --watch" }),
      ]);
      const job = restartList(dir, {
        env: process.env,
        table: new Map(),
        jobRelease: () => join(other, "prd.sh"),
      });
      expect(job).toEqual([
        expect.objectContaining({ line: expect.stringContaining(`${toolCmd.prd} autostart install`) }),
      ]);
      expect(
        restartList(dir, { env: process.env, table: new Map(), jobRelease: () => join(LOOPS, "prd.sh") }),
      ).toEqual([]);
      expect(restartList(dir, { env: process.env, table: new Map(), jobRelease: noJob })).toEqual([]);
    },
    CASE_MS,
  );

  /** A checkout NAME with this process as its live session; returns its asks folder. */
  const liveCheckout = (/** @type {string} */ name) => {
    const dir = checkout(name);
    const sessions = join(dirname(dir), ".sessions");
    mkdirSync(sessions, { recursive: true });
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeFileSync(
      join(sessions, `prd-${name}.json`),
      JSON.stringify({ pid: process.pid, kind: "prd", started }),
    );
    return dir;
  };
  /** restartList over DIR with one waiting command ARGS under the live session. */
  const listed = (/** @type {string} */ dir, /** @type {string} */ args) =>
    restartList(dir, {
      env: process.env,
      table: new Map([[900011, { ppid: process.pid, args }]]),
      jobRelease: noJob,
    });

  it("a current release's sessions/tend.ts --watch is not listed for restart", () => {
    const dir = liveCheckout("thyme");
    expect(listed(dir, `node ${join(LOOPS, "sessions", "tend.ts")} --watch`)).toEqual([]);
  });

  it("an older release's sessions/tend.ts --watch is listed as tend --watch, naming its script", () => {
    const dir = liveCheckout("basil");
    const script = join(root, "release-0.7.0", "loops", "sessions", "tend.ts");
    expect(listed(dir, `node ${script} --watch`)).toEqual([
      expect.objectContaining({
        pid: 900011,
        what: "tend --watch",
        script,
        line: expect.stringContaining(`(${script})`),
      }),
    ]);
  });

  it("an older release's tend.mjs --watch is listed as before", () => {
    const dir = liveCheckout("dill");
    const script = join(root, "release-0.6.9", "loops", "tend.mjs");
    expect(listed(dir, `node ${script} --watch`)).toEqual([
      expect.objectContaining({ pid: 900011, what: "tend --watch", script }),
    ]);
  });
});
