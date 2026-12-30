// Answers on the hub (fleet-state-2-2 slice 4): the answer operations called directly on one
// hub (freshHub: a test Postgres database, else a `pglite:` folder), and `risa fleet answer` (its CLI) and the answers step against a
// temp bare store standing in for the inbox store (its marker listing `answers` or not),
// that hub reached through hubCall's child, or a hub that doesn't answer. Temp HOMEs (the
// hub state file), clone folders, asks folders and machine configs per fixture; all
// projects, machines and asks are fictional.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { createAsk, getAsk, isUsers, listAsks } from "./door.ts";
import { KEEP_MS, answersFileFor, answersStep, parseAnswers } from "./answers.ts";
import { digestOf, digestText, statusFileFor } from "../fleet/fleet-digest.ts";
import { fleetOf } from "../commands/fleet-view.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { HUB_STATE, MARKER_FILE, markerText } from "../store/live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";

const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");
const at = (/** @type {number} */ ms) => new Date(ms).toISOString();
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const root = realpathSync(tempDir("hub-answers-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

/** The one hub for the file (a new PGlite folder takes about 2 s, far more under a loaded check). */
let hub = "";
let dropHub = async () => {};
afterAll(() => dropHub());
beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
});

/** FN on the hub, the connection closed after (a child opens the folder next). */
async function onDb(/** @type {(db: any) => Promise<any>} */ fn) {
  const db = await connect(hub);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

const BY = { machine: "galley", project: "orchard", session: "backlog" };
/** An answers file's entry for ask ID, its n and applied left to the hub. */
const entryOf = (/** @type {string} */ id, over = {}) => ({
  id,
  askedAt: "2026-12-01T08:50:00.000Z",
  kind: "answer",
  reply: "1",
  by: BY,
  at: at(NOW),
  ...over,
});
const addRow = (/** @type {any} */ db, /** @type {string} */ project, /** @type {any} */ entry, now = NOW) =>
  OPS["answers.add"](db, { project, entry, now: at(now), keepMs: KEEP_MS });
const listOf = async (/** @type {any} */ db, /** @type {string} */ project) =>
  (await OPS["answers.list"](db, { project }))[project];

describe("the answer operations", () => {
  it("number a project's entries 1, 2, …, refuse a second answer to an unapplied ask, and never reuse a number", () =>
    onDb(async (db) => {
      expect(await addRow(db, "pantry", entryOf("a1"))).toEqual({ n: 1 });
      expect(await addRow(db, "pantry", entryOf("a2"))).toEqual({ n: 2 });
      expect(await addRow(db, "larder", entryOf("a1"))).toEqual({ n: 1 });
      await expect(addRow(db, "pantry", entryOf("a1", { reply: "2" }))).rejects.toMatchObject({
        name: "AnswerRefused",
        message: expect.stringMatching(
          /^an answer \("1"\) for pantry a1 already waits to be applied \(entry 1/,
        ),
      });
      // Another ask under the same id (a new askedAt) is not the same ask.
      expect(await addRow(db, "pantry", entryOf("a1", { askedAt: "2026-12-01T08:55:00.000Z" }))).toEqual({
        n: 3,
      });
      await db.query("delete from answers where project = 'pantry' and n = 3");
      expect(await addRow(db, "pantry", entryOf("a9"))).toEqual({ n: 4 });
      // Once applied, the ask may be answered again.
      expect(
        await OPS["answers.applied"](db, {
          project: "pantry",
          marks: [{ n: 1, at: at(NOW), ok: true, line: "a1 answered: rye" }],
        }),
      ).toEqual({ marked: 1 });
      expect(await addRow(db, "pantry", entryOf("a1", { reply: "2" }))).toEqual({ n: 5 });
      const listed = await listOf(db, "pantry");
      expect(listed.seq).toBe(5);
      expect(listed.answers.map((/** @type {any} */ e) => e.n)).toEqual([1, 2, 4, 5]);
      expect(listed.answers[0]).toEqual({
        n: 1,
        ...entryOf("a1"),
        applied: { at: at(NOW), ok: true, line: "a1 answered: rye" },
      });
      expect(listed.answers[3].applied).toBeNull();
    }));

  it("delete rows applied longer ago than KEEP_MS at the next add", () =>
    onDb(async (db) => {
      await addRow(db, "cellar", entryOf("a1"));
      await addRow(db, "cellar", entryOf("a2"));
      await OPS["answers.applied"](db, {
        project: "cellar",
        marks: [
          { n: 1, at: at(NOW), ok: true, line: "a1 answered: rye" },
          { n: 2, at: at(NOW + 10_000), ok: false, line: "no ask a2" },
        ],
      });
      expect(await addRow(db, "cellar", entryOf("a3"), NOW + KEEP_MS + 5_000)).toEqual({ n: 3 });
      const listed = await listOf(db, "cellar");
      expect(listed.answers.map((/** @type {any} */ e) => e.n)).toEqual([2, 3]);
    }));

  it("import a file's entries with their n and applied, and set the counter from its seq", () =>
    onDb(async (db) => {
      const file = {
        v: 1,
        seq: 7,
        answers: [
          { n: 5, ...entryOf("a5"), applied: { at: at(NOW), ok: true, line: "a5 answered: rye" } },
          { n: 6, ...entryOf("a6", { kind: "done", reply: null }), applied: null },
        ],
      };
      expect(await OPS["answers.import"](db, { files: [{ project: "scullery", ...file }] })).toEqual({
        imported: 2,
      });
      expect(await listOf(db, "scullery")).toEqual(file);
      expect((await OPS["answers.list"](db, {})).scullery).toEqual(file);
      expect(await addRow(db, "scullery", entryOf("a8"))).toEqual({ n: 8 });
    }));
});

// ---- the command and the step --------------------------------------------------

let fixtures = 0;
/**
 * A fresh bare store (its marker listing KINDS, or none) holding a fictional project's
 * digest with one question from its asks folder, a writing clone, a checkout naming the
 * store as its inbox, and the env `risa fleet answer` runs with (its own HOME, so its own
 * hub state file) for the hub URL given. OLD: the digest is an older release's, which says of no ask whose it is or
 * whether it is a card.
 */
function fixture(/** @type {string[] | null} */ kinds, { old = false } = {}) {
  const n = ++fixtures;
  const project = `bakery${n}`;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, `writer-${n}`) },
  });
  if (kinds) store.write(MARKER_FILE, () => markerText(kinds), "fixture marker", { log: () => {} });
  const asksDir = join(root, `asks-${n}`);
  const ask = createAsk(asksDir, {
    kind: "question",
    topic: "pantry",
    session: "prd-pantry",
    text: "Which flour for the loaf?",
    options: ["rye", "spelt"],
    recommended: "rye",
    defaults: true,
    // Not the user's: a session may answer it with no word of theirs.
    push: "go-between",
  });
  const digest = digestOf({
    project,
    machine: "range",
    now: Date.now(),
    facts: {
      rows: [],
      asks: listAsks(asksDir, { owed: isLateCard }).map((a) => ({ ...a, users: isUsers(a) })),
    },
  });
  if (old) for (const a of /** @type {any[]} */ (digest.asks)) for (const k of ["card", "users"]) delete a[k];
  store.write(statusFileFor(project), () => digestText(digest), "digest", { log: () => {} });
  const main = join(root, `orchard-${n}`);
  mkdirSync(main, { recursive: true });
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...sample, name: "orchard", inbox: { repo: remote } }),
  );
  const machine = join(root, `machine-${n}.json`);
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  const home = join(root, `home-${n}`);
  const envFor = (/** @type {string} */ url) =>
    toolChildEnv({
      PATH: process.env.PATH ?? "",
      ...IDENTITY,
      HOME: home,
      RISA_MACHINE_NAME: "galley",
      RISA_MACHINE_CONFIG: machine,
      RISA_INBOX_STORE: join(root, `reader-${n}`),
      RISA_SESSION: "backlog",
      RISA_HUB_URL: url,
    });
  const answer = (/** @type {string} */ url, /** @type {string[]} */ words) =>
    runGroup("node", [FLEET, "--main", main, "answer", project, ask.id, ...words], {
      encoding: "utf8",
      env: envFor(url),
    });
  /** The home's step, its store's last fetched copy freshened first. */
  const step = (/** @type {Record<string, any>} */ over = {}) => {
    store.names();
    return answersStep({ store, project, asksDir, now: Date.now(), ...over });
  };
  const cacheHome = join(home, ".risa");
  return { project, store, asksDir, ask, main, head, envFor, answer, step, cacheHome, home };
}

describe("answers routed by the marker", () => {
  it("with answers in the marker, answer files a row and no store commit; the step applies it once", async () => {
    const f = fixture(["answers"]);
    const before = f.head();
    const r = f.answer(hub, ["2"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(
      new RegExp(`^filed the answer "spelt" for ${f.project} ${f.ask.id} \\(entry 1\\)`),
    );
    expect(r.status).toBe(0);
    expect(f.head()).toBe(before);
    expect(f.store.read(answersFileFor(f.project))).toBeNull();
    const listed = await onDb((db) => listOf(db, f.project));
    expect(listed.answers).toEqual([
      expect.objectContaining({
        n: 1,
        id: f.ask.id,
        reply: "2",
        wordAskedAt: f.ask.askedAt,
        applied: null,
      }),
    ]);

    // The view lists it from the hub.
    expect(fleetOf({ main: f.main, env: f.envFor(hub) }).answers?.[f.project]).toEqual(listed);

    const env = f.envFor(hub);
    const s = f.step({ env });
    expect(s.applied).toBe(1);
    expect(s.lines).toEqual([
      `fleet: answer of ${f.ask.id} from galley (orchard, backlog): ${f.ask.id} answered: spelt`,
    ]);
    expect(getAsk(f.asksDir, f.ask.id)?.answer).toBe("spelt");
    const marked = await onDb((db) => listOf(db, f.project));
    expect(marked.answers[0].applied).toMatchObject({ ok: true, line: `${f.ask.id} answered: spelt` });
    expect(f.step({ env })).toEqual({ lines: [], applied: 0, marks: [] });
    expect(f.head()).toBe(before);
  });

  it("an older release's question takes the user's words, though the hub says it isn't theirs now", async () => {
    const f = fixture(["answers"], { old: true });
    await onDb((db) =>
      OPS["asks.import"](db, { project: f.project, machine: "range", home: true, asks: [f.ask], highest: 1 }),
    );
    const r = f.answer(hub, ["2"]);
    expect([r.status, r.stderr]).toEqual([1, expect.stringContaining("give the user's words")]);
    expect((await onDb((db) => listOf(db, f.project))).answers).toEqual([]);
  });

  it("hub down: answer refuses naming the hub, writing nothing; the step applies nothing and says so", async () => {
    const f = fixture(["answers"]);
    const before = f.head();
    const r = f.answer(DEAD, ["2"]);
    expect(r.stdout).toBe("");
    const lines = String(r.stderr).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ fleet: the hub is down, and nothing was filed: answers are filed on it \(/);
    expect(r.status).toBe(1);
    expect(f.head()).toBe(before);
    expect(await onDb((db) => listOf(db, f.project))).toEqual({ v: 1, seq: 0, answers: [] });
    expect(existsSync(f.cacheHome) ? readdirSync(f.cacheHome) : []).toEqual([HUB_STATE]);

    /** @type {string[]} */
    const log = [];
    const s = f.step({ env: f.envFor(DEAD), log: (/** @type {string} */ l) => log.push(l) });
    expect(s).toEqual({
      lines: ["fleet: the hub can't serve the answers; no answer applied"],
      applied: 0,
      marks: [],
    });
    expect(getAsk(f.asksDir, f.ask.id)?.answer).toBeNull();
  });

  it("with no marker, answer and the step use the store file and never call the hub", () => {
    const f = fixture(null);
    const before = f.head();
    const r = f.answer(DEAD, ["2"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(f.head()).not.toBe(before);
    expect(existsSync(join(f.cacheHome, HUB_STATE))).toBe(false);
    const calls = [];
    const fake = (/** @type {string} */ op) => {
      calls.push(op);
      throw new Error("the hub was called");
    };
    const s = f.step({ hub: fake, env: f.envFor(DEAD) });
    expect(s.applied).toBe(1);
    expect(calls).toEqual([]);
    expect(getAsk(f.asksDir, f.ask.id)?.answer).toBe("spelt");
    const file = parseAnswers(f.store.read(answersFileFor(f.project)));
    expect(file.answers).toEqual([
      expect.objectContaining({ n: 1, applied: expect.objectContaining({ ok: true }) }),
    ]);
  });
});
