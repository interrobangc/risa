// `risa db cutover` (loops/store/db-cutover.ts, and its verb in db-cli.ts): a temp bare repo
// standing in for the inbox store, one hub of the file's own (freshHub: each test resets its
// rows), and a hub that doesn't answer. All projects, machines and topics are
// fictional.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { storeFor } from "./private-store-write.ts";
import { KINDS, cutover, dispatchersHere, tooOld } from "./db-cutover.ts";
import { CLAIMS_FILE, parseClaims, renderClaims } from "../scheduling/claim-rules.ts";
import { connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { FIRST_MARKER_RELEASE, MARKER_FILE, markerText, parseMarker } from "./live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const DB_CLI = fileURLToPath(new URL("./db-cli.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-11-30T09:00:00.000Z";
const NOW = Date.parse(T0);
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = { log: () => {} };
const claim = (/** @type {string} */ topic, /** @type {string} */ machine) => ({
  project: "bakery",
  topic,
  machine,
  account: "crew",
  at: T0,
  renewedAt: T0,
  state: "running",
});
const TWO = { v: 1, claims: [claim("oven-timer", "galley"), claim("proofer", "pantry")] };
const digest = (/** @type {string | null} */ release) => `${JSON.stringify({ v: 1, release })}\n`;

const root = realpathSync(tempDir("db-cutover-"));
let stores = 0;
/** @type {string} */
let HUB;
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: HUB, drop: dropHub } = await freshHub(join(root, "hub")));
});
afterAll(async () => {
  await dropHub();
  removeTemp(root);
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
const hubRows = () => onHub(async (db) => (await OPS["claims.list"](db)).claims);
const resetHub = () => onHub((db) => OPS["claims.import"](db, { v: 1, claims: [] }));

/**
 * A fresh bare store with FILES written in one commit; the store, its head and its clone root.
 * @param {Record<string, string>} files
 */
function storeWith(files) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const clones = join(root, `clones-${n}`);
  const store = storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: clones } });
  const all = { "README.md": "fleet store\n", ...files };
  store.writeFiles(Object.keys(all), () => all, "fixture", quiet);
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  return { store, head, clones };
}

/** A store at the cutover's start: two claims, two projects on the first marker release. */
const ready = (/** @type {Record<string, string>} */ more = {}) =>
  storeWith({
    [CLAIMS_FILE]: renderClaims(TWO),
    "bakery.status.json": digest(FIRST_MARKER_RELEASE),
    "pantry.status.json": digest("0.6.3"),
    ...more,
  });

/** cutover with the shared hub, its output caught. @param {Record<string, any>} opts */
async function run(opts) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await cutover({
    kind: "claims",
    hub: () => connect(HUB),
    machine: "galley",
    now: NOW,
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
    ...opts,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("cutover, forward", () => {
  it("moves both claims to the hub with fences, lists claims in the marker, leaves the claims file", async () => {
    await resetHub();
    const { store } = ready();
    const before = store.read(CLAIMS_FILE);
    const r = await run({ store });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const rows = await hubRows();
    expect(rows.map(({ fence: _, ...c }) => c)).toEqual(TWO.claims);
    for (const c of rows) expect(c.fence).toBeGreaterThan(0);
    expect(new Set(rows.map((c) => c.fence)).size).toBe(2);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims"]);
    expect(store.read(CLAIMS_FILE)).toBe(before);
    expect(r.out).toMatch(
      /moved 2 claims to the hub \(bakery\/oven-timer fence \d+, bakery\/proofer fence \d+\)/,
    );

    // Run again: already there, nothing changes.
    const again = await run({ store });
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/already live on the hub/);
    expect((await hubRows()).map((c) => c.fence)).toEqual(rows.map((c) => c.fence));
  });

  it("names the other machines whose dispatchers to stop, from their records", async () => {
    await resetHub();
    const record = (/** @type {string} */ m) => `${JSON.stringify({ v: 1, machine: m, at: T0 })}\n`;
    const { store } = ready({
      "pantry.machine.json": record("pantry"),
      "galley.machine.json": record("galley"),
    });
    const r = await run({ store, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/stop the dispatchers on pantry first/);
    expect(r.out).not.toMatch(/galley first/);
  });

  it("--dry-run prints the plan and changes neither side", async () => {
    await resetHub();
    const { store, head } = ready();
    const before = head();
    const r = await run({ store, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/would move 2 claims from the store's fleet-claims\.json to the hub/);
    expect(r.out).toMatch(/dry run: nothing changed/);
    expect(head()).toBe(before);
    expect(await hubRows()).toEqual([]);
  });
});

describe("cutover refuses, changing nothing", () => {
  /** Runs OPTS on a ready store (with MORE files) and checks nothing moved; the result. */
  async function refused(/** @type {Record<string, any>} */ opts, more = {}) {
    await resetHub();
    const { store, head } = ready(more);
    const before = head();
    const r = await run({ store, ...opts });
    expect(r.code).not.toBe(0);
    expect(head()).toBe(before);
    expect(await hubRows()).toEqual([]);
    return r;
  }

  it("for a project pinning an older release, a 0.5.x one too", async () => {
    expect(FIRST_MARKER_RELEASE).toBe("0.6.0");
    const r = await refused({}, { "pantry.status.json": digest("0.5.9") });
    expect(r.err).toMatch(/every project must pin 0\.6\.0 or later/);
    expect(r.err).toMatch(/pantry \(pins 0\.5\.9\)/);
    expect(r.err).not.toMatch(/bakery/);
  });

  it("for a digest with no release and one with an unreadable release, naming each project", async () => {
    const r = await refused({}, { "bakery.status.json": digest(null), "pantry.status.json": digest("next") });
    expect(r.err).toMatch(/bakery \(no release in its digest\)/);
    expect(r.err).toMatch(/pantry \(pins "next", not a version\)/);
  });

  it("for a hub with pending migrations", async () => {
    const fresh = await freshHub(join(testTempDir("db-cutover-fresh-"), "hub"), undefined, {
      migrate: false,
    });
    onTestFinished(fresh.drop);
    const r = await refused({ hub: () => connect(fresh.url) });
    expect(r.err).toMatch(/pending migrations? \(001-schema-migrations\.sql/);
    expect(r.err).toMatch(/risa db migrate/);
  });

  it("for a hub that can't be reached, without its password", async () => {
    const r = await refused({ hub: () => connect(DEAD) });
    expect(r.err).toMatch(/the hub can't be reached/);
    expect(r.err).not.toContain("secret");
  });

  it("while the dispatcher runs here", async () => {
    const r = await refused({ dispatcherLive: ["/fleet/bakery"] });
    expect(r.err).toMatch(/the dispatcher runs here \(\/fleet\/bakery\): stop it first/);
  });

  it("for an unknown kind", async () => {
    const r = await refused({ kind: "asks" });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no kind "asks" \(claims, digests, machines, answers\)/);
    expect(Object.keys(KINDS)).toEqual(["claims", "digests", "machines", "answers"]);
  });
});

describe("cutover --back", () => {
  it("after a hub-side claim, the store's file holds it and the marker drops claims", async () => {
    await resetHub();
    const { store } = ready({ [MARKER_FILE]: markerText(["claims"]) });
    await onHub((db) => OPS["claims.import"](db, TWO));
    await onHub((db) =>
      OPS["claims.edit"](db, {
        project: "bakery",
        edit: "claim",
        args: { topic: "glaze", machine: "pantry", account: "crew", at: T0 },
      }),
    );
    const r = await run({ store, back: true });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const file = parseClaims(store.read(CLAIMS_FILE));
    expect(file.claims.map((c) => c.topic)).toEqual(["glaze", "oven-timer", "proofer"]);
    expect(file.claims.find((c) => c.topic === "glaze")).toMatchObject({
      machine: "pantry",
      state: "running",
    });
    expect(file.claims.every((c) => !("fence" in c))).toBe(true);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual([]);
    expect(r.out).toMatch(/moved 3 claims to fleet-claims\.json/);

    const again = await run({ store, back: true });
    expect(again.out).toMatch(/already live on git/);
  });

  it("--back --dry-run changes nothing", async () => {
    await resetHub();
    const { store, head } = ready({ [MARKER_FILE]: markerText(["claims"]) });
    await onHub((db) => OPS["claims.import"](db, TWO));
    const before = head();
    const r = await run({ store, back: true, dryRun: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/would move 2 claims from the hub/);
    expect(head()).toBe(before);
  });
});

describe("the parts", () => {
  it("tooOld names each project below the first marker release, sorted", () => {
    expect(
      tooOld({
        pantry: { release: "0.5.9" },
        bakery: { release: "0.6.0" },
        cellar: { release: "v0.7.1" },
        attic: {},
      }),
    ).toEqual(["attic (no release in its digest)", "pantry (pins 0.5.9)"]);
  });

  it("dispatchersHere finds a live pid in a checkout's dispatch lock", () => {
    const dir = testTempDir("db-cutover-mains-");
    const mains = ["bakery", "pantry", "cellar"].map((n) => join(dir, n));
    for (const m of mains.slice(0, 2)) mkdirSync(join(m, ".loops"), { recursive: true });
    writeFileSync(join(mains[0], ".loops", ".dispatch.lock"), "4242\n");
    writeFileSync(join(mains[1], ".loops", ".dispatch.lock"), "4343\n");
    expect(dispatchersHere(mains, { alive: (pid) => pid === 4242 })).toEqual([mains[0]]);
  });

  it("dispatchersHere says which lock it can't read, and nothing of a missing one or of the state file", () => {
    const dir = testTempDir("db-cutover-unread-");
    const [bakery, pantry, cellar] = ["bakery", "pantry", "cellar"].map((n) => join(dir, n));
    mkdirSync(join(bakery, ".loops", ".dispatch.lock"), { recursive: true }); // there, and no file to read
    mkdirSync(join(pantry, ".loops"), { recursive: true });
    writeFileSync(join(pantry, ".loops", ".dispatch.lock"), "4242\n");
    writeFileSync(join(pantry, ".loops", ".dispatch.json"), "{");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    expect(dispatchersHere([bakery, pantry, cellar], { alive: () => true })).toEqual([pantry]);
    expect(said).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0][0])).toContain(
      `the dispatch lock in ${bakery} could not be read: EISDIR`,
    );
  });
});

describe("risa db cutover", () => {
  it("the verb moves the claims, and status names the marker's kinds", async () => {
    await resetHub();
    const { store, clones } = ready();
    const env = {
      ...process.env,
      ...IDENTITY,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: HUB,
    };
    const db = (/** @type {string[]} */ args) => {
      const r = runGroup(process.execPath, [DB_CLI, ...args], { encoding: "utf8", env, limit: 60 });
      return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
    };
    expect(db(["status"]).out).toContain("live on the hub: none (all on git)\n");
    expect(db(["cutover"]).status).toBe(2);
    const r = db(["cutover", "claims"]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/moved 2 claims to the hub/);
    expect(parseMarker(store.read(MARKER_FILE)).kinds).toEqual(["claims"]);
    expect(db(["status"]).out).toContain("live on the hub: claims\n");
  });
});
