// `risa db cutover messages` (loops/store/db-cutover.ts, fleet-state-2 slice 6): a temp bare repo
// standing in for the inbox store, with two projects' message queues, and a `pglite:` hub
// folder shared by the tests (each test empties its tables). All projects, machines and
// messages are fictional.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { FIRST_MESSAGES_RELEASE, KINDS, cutover } from "./db-cutover.ts";
import { CLAIMS_FILE, renderClaims } from "../fleet-claims.mjs";
import { connect, migrate, versionBelow } from "../hub-db.mjs";
import { OPS } from "../hub-ops.mjs";
import { FIRST_MARKER_RELEASE, MARKER_FILE, markerText, parseMarker } from "../live-backend.mjs";
import { parseQueue, renderQueue, storeFileFor } from "../messages.mjs";
import { removeTemp, tempDir } from "../test-temp.mjs";

const T0 = "2026-11-30T09:00:00.000Z";
const NOW = Date.parse(T0);
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = { log: () => {} };

/** A queued message to TO, sent N minutes after T0. */
const message = (/** @type {string} */ to, /** @type {number} */ n) => ({
  id: `galley-${NOW + n * 60_000}-abc${n}00`,
  from: { project: "cellar", machine: "galley", session: null },
  to,
  text: `the proofing drawer is free (${n})`,
  sentAt: new Date(NOW + n * 60_000).toISOString(),
});
const BAKERY = [message("bakery", 1), message("bakery", 2)];
const PANTRY = [message("pantry", 3)];
const digest = (/** @type {string | null} */ release) => `${JSON.stringify({ v: 1, release })}\n`;

const root = realpathSync(tempDir("db-cutover-messages-"));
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
    await db.query("delete from messages");
    await OPS["claims.import"](db, { v: 1, claims: [] });
  });
/** Every message row: its id, project and whether it is taken, by id. */
const hubRows = () =>
  onHub(async (db) =>
    (await db.query("select id, to_project, taken_at from messages order by id")).map(
      (/** @type {any} */ r) => ({ id: r.id, to: r.to_project, taken: r.taken_at !== null }),
    ),
  );

/** A fresh bare store with the two queues, both projects on RELEASE, and MORE; the store and its head. */
/**
 * A stand-in for the release that first reads messages on the hub: FIRST_MESSAGES_RELEASE stays
 * `unreleased` until a ship stamps it (RISA-2537), so these runs pass this as `first`.
 */
const FIRST = "0.6.1";

function ready(/** @type {Record<string, string>} */ more = {}, release = FIRST) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, `clones-${n}`) },
  });
  const files = {
    "README.md": "fleet store\n",
    [storeFileFor("bakery")]: renderQueue(BAKERY),
    [storeFileFor("pantry")]: renderQueue(PANTRY),
    "bakery.status.json": digest(release),
    "pantry.status.json": digest(release),
    ...more,
  };
  for (const [file, text] of Object.entries(files)) store.write(file, () => text, "fixture", quiet);
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  return { store, head };
}

/** cutover of messages with the shared hub, its output caught. @param {Record<string, any>} opts */
async function run(opts) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await cutover({
    kind: "messages",
    hub: () => connect(HUB),
    machine: "galley",
    now: NOW,
    first: FIRST,
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    ...opts,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const queueOf = (/** @type {any} */ store, /** @type {string} */ project) =>
  parseQueue(store.read(storeFileFor(project)));

describe("cutover messages", () => {
  it("the table holds both kinds, messages with a first release past the claims'", () => {
    expect(Object.keys(KINDS)).toEqual(["claims", "messages", "digests", "machines", "answers"]);
    expect(KINDS.claims.firstRelease).toBe(FIRST_MARKER_RELEASE);
    expect(KINDS.messages.firstRelease).toBe(FIRST_MESSAGES_RELEASE);
    expect(versionBelow(FIRST_MARKER_RELEASE, FIRST)).toBe(true);
  });

  it("refuses, changing nothing, while its first release is still unreleased: no release signs messages yet (RISA-2537)", async () => {
    expect(FIRST_MESSAGES_RELEASE).toBe("unreleased");
    await resetHub();
    const { store, head } = ready({ [MARKER_FILE]: markerText(["claims"]) });
    const before = head();
    const r = await run({ store, first: undefined });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(
      /messages on the hub is not in a release yet \(its first release is "unreleased"\)/,
    );
    expect(head()).toBe(before);
    expect(await hubRows()).toEqual([]);
  });

  it("forward: three untaken rows on the hub, the marker lists messages beside claims, the queues unchanged", async () => {
    await resetHub();
    const { store } = ready({ [MARKER_FILE]: markerText(["claims"]) });
    const before = [store.read(storeFileFor("bakery")), store.read(storeFileFor("pantry"))];
    const r = await run({ store });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      /moving 3 messages from the store's queue files \(bakery\.messages\.json, pantry\.messages\.json\) to the hub/,
    );
    expect(r.out).toMatch(/moved 3 messages to the hub: messages is live on the hub/);
    expect(await hubRows()).toEqual([
      { id: BAKERY[0].id, to: "bakery", taken: false },
      { id: BAKERY[1].id, to: "bakery", taken: false },
      { id: PANTRY[0].id, to: "pantry", taken: false },
    ]);
    expect(await onHub((db) => OPS["messages.untaken"](db, { project: "bakery" }))).toEqual({
      records: BAKERY,
      imported: BAKERY.map((m) => m.id),
    });
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims", "messages"]);
    expect([store.read(storeFileFor("bakery")), store.read(storeFileFor("pantry"))]).toEqual(before);

    const again = await run({ store });
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/messages already live on the hub/);
  });

  it("refuses, changing nothing, for a project pinning a release that reads the marker but not messages", async () => {
    await resetHub();
    const { store, head } = ready({ "pantry.status.json": digest(FIRST_MARKER_RELEASE) });
    const before = head();
    const r = await run({ store });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`every project must pin ${FIRST} or later`);
    expect(r.err).toContain(`pantry (pins ${FIRST_MARKER_RELEASE})`);
    expect(r.err).not.toMatch(/bakery/);
    expect(head()).toBe(before);
    expect(await hubRows()).toEqual([]);
  });

  it("the release gate passes a project pinned 0.6.3 and refuses one pinned 0.6.0 (RISA-1475)", async () => {
    await resetHub();
    const passed = await run({ store: ready({}, "0.6.3").store });
    expect(passed.err).toBe("");
    expect(passed.code).toBe(0);
    await resetHub();
    const { store, head } = ready({ "pantry.status.json": digest("0.6.0") }, "0.6.3");
    const before = head();
    const refused = await run({ store });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("pantry (pins 0.6.0)");
    expect(head()).toBe(before);
  });

  it("--back after one was taken: the queues hold the two untaken, the marker drops messages", async () => {
    await resetHub();
    const { store } = ready();
    expect((await run({ store })).code).toBe(0);
    await onHub((db) => OPS["messages.taken"](db, { ids: [BAKERY[0].id], now: T0 }));
    const r = await run({ store, back: true });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(queueOf(store, "bakery")).toEqual([BAKERY[1]]);
    expect(queueOf(store, "pantry")).toEqual(PANTRY);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual([]);
    expect(r.out).toMatch(
      /moved 2 messages to queue files \(bakery\.messages\.json, pantry\.messages\.json\)/,
    );

    const again = await run({ store, back: true });
    expect(again.out).toMatch(/already live on git/);
  });

  it("--back writes a queue for a project with untaken rows and no file, and empties one whose rows were all taken", async () => {
    await resetHub();
    const { store } = ready({ [MARKER_FILE]: markerText(["messages"]) });
    const larder = message("larder", 4);
    await onHub((db) => OPS["messages.sync"](db, { entries: [...BAKERY, ...PANTRY, larder] }));
    await onHub((db) => OPS["messages.taken"](db, { ids: [PANTRY[0].id], now: T0 }));
    const r = await run({ store, back: true });
    expect(r.code).toBe(0);
    expect(queueOf(store, "bakery")).toEqual(BAKERY);
    expect(queueOf(store, "pantry")).toEqual([]);
    expect(queueOf(store, "larder")).toEqual([larder]);
  });

  it("--dry-run prints the plan and changes neither side, both ways", async () => {
    await resetHub();
    const { store, head } = ready();
    const before = head();
    const r = await run({ store, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/would move 3 messages from the store's queue files/);
    expect(r.out).toMatch(/dry run: nothing changed/);
    expect(head()).toBe(before);
    expect(await hubRows()).toEqual([]);

    const live = ready({ [MARKER_FILE]: markerText(["messages"]) });
    await onHub((db) => OPS["messages.sync"](db, { entries: PANTRY }));
    const at = live.head();
    const back = await run({ store: live.store, back: true, dryRun: true });
    expect(back.code).toBe(0);
    expect(back.out).toMatch(/would move 1 message from the hub/);
    expect(live.head()).toBe(at);
    expect(await hubRows()).toEqual([{ id: PANTRY[0].id, to: "pantry", taken: false }]);
  });

  it("cutover claims on the same fixture still moves the claims alone", async () => {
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
    const { store } = ready({ [CLAIMS_FILE]: renderClaims({ v: 1, claims: [claim] }) });
    const r = await run({ store, kind: "claims" });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      /moved 1 claim to the hub \(bakery\/oven-timer fence \d+\): claims is live on the hub; fleet-claims\.json stays as it was \(risa db clear claims removes them\)/,
    );
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims"]);
    expect(await hubRows()).toEqual([]);
  });
});
