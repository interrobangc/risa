// `risa db cutover digests | machines | answers` (loops/store/db-cutover.ts, fleet-state-2-2 slice
// 6): a temp bare repo standing in for the inbox store, with two projects' digests and
// answers files and two machines' records, and a `pglite:` hub folder shared by the tests
// (each test empties its tables). The first release is injected (`first`): no test reads
// the module's constant, which the ship stamps. All projects, machines and asks are
// fictional.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { cutover } from "./db-cutover.ts";
import { CLAIMS_FILE, renderClaims } from "../fleet/fleet-claims.mjs";
import { HubDown, connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { MARKER_FILE, markerText, parseMarker } from "./live-backend.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-11-30T09:00:00.000Z";
const NOW = Date.parse(T0);
const FIRST = "0.9.0";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = { log: () => {} };
const json = (/** @type {unknown} */ v) => `${JSON.stringify(v, null, 2)}\n`;

const digest = (/** @type {string | null} */ release) => ({ v: 1, release, at: T0, rows: [] });
const machine = (/** @type {string} */ name) => ({ v: 1, machine: name, at: T0, lanes: 2 });
const entry = (/** @type {number} */ n, /** @type {string} */ id, applied = null) => ({
  n,
  id,
  kind: "answer",
  reply: "yes",
  by: { machine: "galley", project: "cellar", session: null },
  at: T0,
  applied,
});
const BAKERY_ANSWERS = {
  v: 1,
  seq: 3,
  answers: [entry(2, "a7", { at: T0, ok: true, line: "answered" }), entry(3, "a9")],
};
const PANTRY_ANSWERS = { v: 1, seq: 1, answers: [entry(1, "a2")] };

/** The store's files of each kind. */
const FILES = {
  digests: ["bakery.status.json", "pantry.status.json"],
  machines: ["galley.machine.json", "scullery.machine.json"],
  answers: ["bakery.answers.json", "pantry.answers.json"],
};

const root = realpathSync(tempDir("db-cutover-records-"));
afterAll(() => removeTemp(root));
let stores = 0;
/** @type {string} */
let HUB;

beforeAll(async () => {
  HUB = `pglite:${join(root, "hub")}`;
  const db = await connect(HUB);
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
});

/** The hub's db for one step. @template T @param {(db: any) => Promise<T>} fn */
async function onHub(fn) {
  const db = await connect(HUB);
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
const resetHub = () =>
  onHub(async (db) => {
    await db.query("delete from records");
    await db.query("delete from answers");
    await db.query("delete from answer_seq");
  });
const recordRows = (/** @type {string} */ kind) => onHub((db) => OPS["records.list"](db, { kind }));
const answerRows = () => onHub((db) => OPS["answers.list"](db, {}));
/** Whether the hub holds nothing of the three kinds. */
const hubEmpty = async () =>
  (await recordRows("digest")).length === 0 &&
  (await recordRows("machine")).length === 0 &&
  Object.keys(await answerRows()).length === 0;

/**
 * A fresh bare store: claims in the marker, both projects on RELEASE, both machines'
 * records, both answers files, and MORE. The store, its head and its commit count.
 */
function ready(/** @type {Record<string, string>} */ more = {}, release = FIRST) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, `clones-${n}`) },
  });
  const files = {
    "README.md": "fleet store\n",
    [MARKER_FILE]: markerText(["claims"]),
    "bakery.status.json": json(digest(release)),
    "pantry.status.json": json(digest(release)),
    "galley.machine.json": json(machine("galley")),
    "scullery.machine.json": json(machine("scullery")),
    "bakery.answers.json": json(BAKERY_ANSWERS),
    "pantry.answers.json": json(PANTRY_ANSWERS),
    ...more,
  };
  for (const [file, text] of Object.entries(files)) store.write(file, () => text, "fixture", quiet);
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", args, { cwd: remote, encoding: "utf8" }).trim();
  return {
    store,
    head: () => git(["rev-parse", "main"]),
    commits: () => Number(git(["rev-list", "--count", "main"])),
  };
}

/** The texts of FILES in STORE. @param {any} store @param {string[]} files */
const textsOf = (store, files) => files.map((f) => store.read(f));

/** cutover with the shared hub, FIRST injected, its output caught. @param {Record<string, any>} opts */
async function run(opts) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await cutover({
    hub: () => connect(HUB),
    machine: "galley",
    now: NOW,
    first: FIRST,
    records: { env: { HOME: testTempDir("db-cutover-records-home-") }, log: () => {} },
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    ...opts,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** What the hub holds of KIND after a forward run. */
const EXPECTED = {
  digests: async () =>
    expect(await recordRows("digest")).toEqual([
      { key: "bakery", record: digest(FIRST) },
      { key: "pantry", record: digest(FIRST) },
    ]),
  machines: async () =>
    expect(await recordRows("machine")).toEqual([
      { key: "galley", record: machine("galley") },
      { key: "scullery", record: machine("scullery") },
    ]),
  answers: async () => {
    expect(await answerRows()).toEqual({ bakery: BAKERY_ANSWERS, pantry: PANTRY_ANSWERS });
    // The seq goes on from the file's: the next answer is n 4.
    expect(
      await onHub((db) => OPS["answers.add"](db, { project: "bakery", entry: entry(0, "a11") })),
    ).toEqual({ n: 4 });
  },
};
const COUNTS = { digests: "2 digests", machines: "2 machine records", answers: "3 answers" };

describe.each(/** @type {const} */ (["digests", "machines", "answers"]))("cutover %s", (kind) => {
  it("forward: imports the store's files and lists the kind in the marker in one store write, the files unchanged", async () => {
    await resetHub();
    const { store, commits } = ready();
    const before = textsOf(store, FILES[kind]);
    const at = commits();
    const r = await run({ store, kind });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`moving ${COUNTS[kind]} from the store's`);
    expect(r.out).toContain(FILES[kind].join(", "));
    expect(r.out).toMatch(new RegExp(`moved ${COUNTS[kind]} to the hub: ${kind} is live on the hub`));
    await EXPECTED[kind]();
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims", kind].sort());
    expect(commits()).toBe(at + 1);
    expect(textsOf(store, FILES[kind])).toEqual(before);
  });

  it("--dry-run prints the plan and changes nothing", async () => {
    await resetHub();
    const { store, head } = ready();
    const before = head();
    const r = await run({ store, kind, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`would move ${COUNTS[kind]}`);
    expect(r.out).toMatch(/dry run: nothing changed/);
    expect(head()).toBe(before);
    expect(await hubEmpty()).toBe(true);
  });

  it("--back refuses, naming the kind one-way, and changes nothing", async () => {
    await resetHub();
    const { store, head } = ready({ [MARKER_FILE]: markerText(["claims", kind]) });
    const before = head();
    const r = await run({ store, kind, back: true });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(
      new RegExp(`^db cutover ${kind} --back: refused, nothing changed: ${kind} is one-way`),
    );
    expect(head()).toBe(before);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims", kind].sort());
  });

  it("refuses while a digest pins a release below the first, naming it", async () => {
    await resetHub();
    const { store, head } = ready({ "pantry.status.json": json(digest("0.8.1")) });
    const before = head();
    const r = await run({ store, kind });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`every project must pin ${FIRST} or later`);
    expect(r.err).toContain("pantry (pins 0.8.1)");
    expect(r.err).not.toMatch(/bakery/);
    expect(head()).toBe(before);
    expect(await hubEmpty()).toBe(true);
  });

  it("refuses while the marker lacks claims", async () => {
    await resetHub();
    const { store, head } = ready({ [MARKER_FILE]: markerText([]) });
    const before = head();
    const r = await run({ store, kind });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(new RegExp(`refused, nothing changed: ${kind} needs claims on the hub first`));
    expect(head()).toBe(before);
    expect(await hubEmpty()).toBe(true);
  });

  it("refuses while the first release is not a version: the code is in no release yet", async () => {
    await resetHub();
    const { store, head } = ready();
    const before = head();
    const r = await run({ store, kind, first: "unreleased" });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/is not in a release yet \(its first release is "unreleased"\)/);
    expect(head()).toBe(before);
    expect(await hubEmpty()).toBe(true);
  });
});

describe("after cutover digests", () => {
  it("the pins for the next cutover are read from the hub", async () => {
    await resetHub();
    const { store, head } = ready();
    expect((await run({ store, kind: "digests" })).code).toBe(0);
    // The hub's row for pantry now pins an old release; its git file still pins FIRST.
    await onHub((db) =>
      OPS["records.put"](db, { kind: "digest", key: "pantry", record: digest("0.8.4"), at: T0 }),
    );
    const rows = await recordRows("digest");
    /** @type {string[]} */
    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      calls.push(`${op} ${args.kind}`);
      return rows;
    };
    const before = head();
    const r = await run({
      store,
      kind: "machines",
      records: { hub, env: { HOME: testTempDir("h-") }, log: () => {} },
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("pantry (pins 0.8.4)");
    expect(calls).toEqual(["records.list digest"]);
    expect(head()).toBe(before);
  });
});

describe("cutover claims --back", () => {
  it("refuses with digests in the marker, naming digests, and changes nothing", async () => {
    await resetHub();
    const claim = {
      project: "bakery",
      topic: "oven-timer",
      machine: "galley",
      account: "crew",
      at: T0,
      renewedAt: T0,
      state: "running",
    };
    const { store, head } = ready({
      [MARKER_FILE]: markerText(["claims", "digests"]),
      [CLAIMS_FILE]: renderClaims({ v: 1, claims: [claim] }),
    });
    const before = head();
    const r = await run({ store, kind: "claims", back: true });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^db cutover claims --back: refused, nothing changed: digests is on the hub/);
    expect(head()).toBe(before);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims", "digests"]);
  });
});

describe("a hub that can't serve the cutover's own reads", () => {
  const down = () => {
    throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
  };
  /** One line naming the hub, nothing changed. */
  async function refusesOnce(/** @type {string[]} */ marker, /** @type {string} */ kind) {
    await resetHub();
    const { store, head } = ready({ [MARKER_FILE]: markerText(marker) });
    const before = head();
    /** @type {string[]} */
    const logged = [];
    const r = await run({
      store,
      kind,
      records: {
        hub: down,
        env: { HOME: testTempDir("db-cutover-records-down-") },
        log: (l) => logged.push(l),
      },
    });
    expect(r.code).toBe(1);
    expect(r.err.split("\n")).toHaveLength(1);
    expect(r.err).toMatch(
      new RegExp(`^db cutover ${kind}: refused, nothing changed: the hub is down or too old`),
    );
    expect(r.out).toBe("");
    expect(head()).toBe(before);
    expect(await hubEmpty()).toBe(true);
    return r;
  }

  it("with digests on the hub, cutover machines refuses in one line (the pins)", async () => {
    const r = await refusesOnce(["claims", "digests"], "machines");
    expect(r.err).toContain("the pins");
  });

  it("with machines on the hub, cutover answers refuses in one line (the other machines' records)", async () => {
    const r = await refusesOnce(["claims", "machines"], "answers");
    expect(r.err).toContain("the other machines' records");
  });
});
