// The claims through the store and the hub (claims.ts, claims-view.ts, claim-release.ts): two fictional
// machines racing claimIn on a temp bare repo standing in for the inbox store, and `risa fleet claims` after the claims cutover (RISA-1350): with the marker naming "claims"
// (live-backend.ts) the view lists the hub's claims, not the store's frozen
// fleet-claims.json; with the hub down, the dispatcher's cached list and its age; before
// the cutover, the store's file. The hub is faked as the dispatcher's tests fake it (an
// injected call), and the CLI runs once against a hub that doesn't answer.
import { mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { CLAIMS_FILE, ClaimsError, renderClaims } from "./claim-rules.ts";
import { claimsNow } from "./claims.ts";
import { cacheNote, claimsListed } from "./claims-view.ts";
import { releaseClaim } from "./claim-release.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { CLAIMS_CACHE, MARKER_FILE, cacheDir, defaultHub, markerText } from "../store/live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const AT = "2026-11-30T09:00:00.000Z";
const claim = (/** @type {string} */ topic, /** @type {string} */ machine, extra = {}) => ({
  project: "bakery",
  topic,
  machine,
  account: null,
  at: AT,
  renewedAt: AT,
  state: "running",
  ...extra,
});
/** The store's frozen file: what the claims were at the cutover. */
const FROZEN = { v: 1, claims: [claim("oven-timer", "galley")] };
/** The hub's list: the frozen claim gone, two others since. */
const LIVE = {
  v: 1,
  claims: [claim("bread-log", "pantry", { fence: 18 }), claim("planner-slots", "galley", { fence: 19 })],
};

/** A fake store: FILES by name, read from its last fetched copy. */
const fakeStore = (/** @type {Record<string, string>} */ files) => ({
  names: () => Object.keys(files),
  read: (/** @type {string} */ f) => files[f] ?? null,
});
const before = fakeStore({ [CLAIMS_FILE]: renderClaims(FROZEN) });
const after = fakeStore({ [CLAIMS_FILE]: renderClaims(FROZEN), [MARKER_FILE]: markerText(["claims"]) });
const noHub = () => {
  throw new Error("the hub was called");
};
const down = () => {
  throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
};

describe("claimsListed", () => {
  it("before the cutover lists the store's file and never calls the hub", () => {
    const got = claimsListed(before, { hub: noHub, dir: testTempDir("claims-live-") });
    expect(got).toEqual({ from: "git", claims: FROZEN });
  });

  it("lets a file that doesn't read through as a ClaimsError naming it, for the command to word", () => {
    const bad = fakeStore({ [CLAIMS_FILE]: '{"v":2}' });
    expect(() => claimsListed(bad, { hub: noHub })).toThrow(ClaimsError);
    expect(() => claimsListed(bad, { hub: noHub })).toThrow(/^fleet-claims\.json: version 2/);
  });

  it("after the cutover lists the hub's claims, not the frozen file, and saves them to the cache", () => {
    const dir = testTempDir("claims-live-");
    const got = claimsListed(after, { hub: (op) => (op === "claims.list" ? LIVE : noHub()), dir });
    expect(got).toEqual({ from: "hub", claims: LIVE });
    expect(got.claims.claims.map((c) => c.topic)).not.toContain("oven-timer");
    expect(JSON.parse(readFileSync(join(dir, CLAIMS_CACHE), "utf8"))).toEqual(LIVE);
  });

  it("with the hub down lists the dispatcher's cached list (every machine's) and its age", () => {
    const dir = testTempDir("claims-live-");
    writeFileSync(join(dir, CLAIMS_CACHE), JSON.stringify(LIVE));
    const savedAt = Date.parse("2026-11-30T09:00:00.000Z");
    utimesSync(join(dir, CLAIMS_CACHE), savedAt / 1000, savedAt / 1000);
    const got = claimsListed(after, { hub: down, dir });
    expect(got).toMatchObject({ from: "cache", claims: LIVE, cachedAt: savedAt });
    expect(cacheNote(got, { now: savedAt + 7 * 60_000 })).toBe(
      "the hub can't serve the claims (connect ECONNREFUSED 127.0.0.1:1): the dispatcher's last list, saved 7m ago",
    );
  });

  it("with the hub down and no cache says none was saved, and lists none", () => {
    const got = claimsListed(after, { hub: down, dir: testTempDir("claims-live-") });
    expect(got.claims).toEqual({ v: 1, claims: [] });
    expect(cacheNote(got, { now: Date.now() })).toMatch(/last list, none saved on this machine$/);
    expect(cacheNote({ from: "hub", claims: LIVE }, { now: 0 })).toBeNull();
  });
});

// ---- the CLI, against a hub that doesn't answer ----------------------------------

const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-claims-live-"));
afterAll(() => removeTemp(root));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const CLAIMS = fileURLToPath(new URL("./claims.ts", import.meta.url));
const STORE = fileURLToPath(new URL("../store/private-store-write.ts", import.meta.url));
const raceRemote = join(root, "race.git");
runGroup("git", ["init", "-q", "--bare", "-b", "main", raceRemote]);

/** One machine's claimIn in its own process and clone. */
const racer = (/** @type {string} */ name) =>
  new Promise((resolve, reject) => {
    const code = `
      import { storeFor } from ${JSON.stringify(STORE)};
      import { claimIn } from ${JSON.stringify(CLAIMS)};
      const r = claimIn(storeFor(${JSON.stringify(raceRemote)}), { project: "orchard", topic: "cider-press", machine: ${JSON.stringify(name)} });
      console.log(JSON.stringify(r.holder));`;
    const child = spawnGroup("node", ["--input-type=module", "-e", code], {
      env: toolChildEnv({
        RISA_CONFIG: SAMPLE_CONFIG,
        PATH: process.env.PATH ?? "",
        HOME: join(root, name, "home"),
        ...IDENTITY,
        RISA_INBOX_STORE: join(root, name, "race"),
      }),
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (status) => (status === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  });

describe("claimIn through the store", () => {
  it("two writers racing: one holds, the other is refused naming it", async () => {
    const [a, b] = /** @type {any[]} */ (await Promise.all([racer("mac-a"), racer("mac-b")]));
    expect(a.machine).toBe(b.machine);
    const reader = storeFor(raceRemote, { env: { ...process.env, RISA_INBOX_STORE: join(root, "reader") } });
    reader.names();
    const got = claimsNow({ store: reader });
    expect(got.claims).toHaveLength(1);
    expect(got.claims[0]).toMatchObject({ project: "orchard", topic: "cider-press", machine: a.machine });
  });
});

describe("risa fleet claims after the cutover", () => {
  it("--json prints the cache with its age on stderr when the hub is down; drop refuses naming the hub", () => {
    const remote = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const writer = storeFor(remote, {
      env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "writer") },
    });
    writer.write(CLAIMS_FILE, () => renderClaims(FROZEN), "fixture", { log: () => {} });
    writer.write(MARKER_FILE, () => markerText(["claims"]), "fixture marker", { log: () => {} });

    const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    const dir = join(root, "checkout", "bakery");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
    );
    const config = join(root, "checkout", "machine.json");
    writeFileSync(config, JSON.stringify({ repos: [{ path: dir }] }));
    const home = join(root, "checkout", "home");
    const cache = cacheDir({ HOME: home });
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, CLAIMS_CACHE), JSON.stringify(LIVE));
    const env = toolChildEnv({
      RISA_CONFIG: SAMPLE_CONFIG,
      PATH: process.env.PATH ?? "",
      HOME: home,
      ...IDENTITY,
      RISA_MACHINE_CONFIG: config,
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: join(root, "checkout", "clones"),
      RISA_HUB_URL: DEAD,
    });
    const fleet = (/** @type {string[]} */ args) =>
      runGroup("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env });

    const r = fleet(["claims", "--json"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).map((/** @type {any} */ c) => c.topic)).toEqual([
      "bread-log",
      "planner-slots",
    ]);
    expect(r.stderr).toMatch(
      /^the hub can't serve the claims \(.*\): the dispatcher's last list, saved \d+s ago\n$/,
    );

    const text = fleet(["claims", "--no-fetch"]);
    expect(text.status).toBe(0);
    expect(text.stdout.split("\n")[0]).toMatch(/^the hub can't serve the claims/);
    expect(text.stdout).toContain("bakery/planner-slots: running on galley");
    expect(text.stdout).not.toContain("oven-timer");

    const drop = fleet(["claims", "drop", "bakery/bread-log"]);
    expect(drop.status).toBe(1);
    expect(drop.stderr).toMatch(
      /the claims live on the hub and it can't serve them: nothing dropped; see `risa db status`/,
    );
    expect(JSON.parse(readFileSync(join(cache, CLAIMS_CACHE), "utf8"))).toEqual(LIVE);
  });
});

// ---- rm's release of a parked topic's claim (claim-release.ts, RISA-1769) ----------

describe("releaseClaim on a hub", () => {
  const base = join(root, "release");
  let url = "";
  let dropHub = async () => {};
  afterAll(() => dropHub());
  /** @type {Record<string, any>} */
  let config;
  /** @type {NodeJS.ProcessEnv} */
  let env;
  beforeAll(async () => {
    // Its folder is there for the hub that opens when the test Postgres doesn't answer.
    mkdirSync(base, { recursive: true });
    ({ url, drop: dropHub } = await freshHub(join(base, "hub")));
    const remote = join(base, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const clones = join(base, "clones");
    storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: clones } }).write(
      MARKER_FILE,
      () => markerText(["claims"]),
      "fixture marker",
      { log: () => {} },
    );
    config = { ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), name: "bakery", inbox: { repo: remote } };
    env = toolChildEnv({
      RISA_CONFIG: SAMPLE_CONFIG,
      PATH: process.env.PATH ?? "",
      HOME: join(base, "home"),
      ...IDENTITY,
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: clones,
      RISA_HUB_URL: url,
    });
  }, scaledWait(60_000));
  /** Runs FN on the hub, closed after (one process opens a PGlite folder at a time). */
  const onHub = async (/** @type {(db: any) => Promise<any>} */ fn) => {
    const db = await connect(url);
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  };
  const topicsOnHub = async () =>
    (await onHub((db) => OPS["claims.list"](db, { project: "bakery" }))).claims.map(
      (/** @type {any} */ c) => `${c.topic}:${c.machine}:${c.state}`,
    );
  const setClaims = (/** @type {any[]} */ claims) =>
    onHub((db) => OPS["claims.import"](db, { v: 1, claims }));

  it("drops this machine's running claim on the topic, and only that one", async () => {
    await setClaims([claim("bread-log", "galley"), claim("oven-timer", "galley")]);
    const got = releaseClaim(base, "bread-log", { env, config });
    expect(got.err).toEqual([]);
    expect(got.out).toEqual(["fleet: released bakery/bread-log's claim: rm parked the topic"]);
    expect(await topicsOnHub()).toEqual(["oven-timer:galley:running"]);
  });

  it("leaves another machine's running claim, and a landed one, as they were", async () => {
    await setClaims([claim("bread-log", "pantry"), claim("oven-timer", "galley", { state: "landed" })]);
    const before = await topicsOnHub();
    for (const topic of ["bread-log", "oven-timer"])
      expect(releaseClaim(base, topic, { env, config })).toEqual({ out: [], err: [] });
    expect(await topicsOnHub()).toEqual(before);
  });

  it("leaves another machine's claim taken between the read and the drop, printing nothing", async () => {
    await setClaims([claim("bread-log", "pantry")]);
    const real = defaultHub(env);
    // The read still sees this machine's claim; the hub has pantry's newer one by the edit.
    const hub = (/** @type {string} */ op, /** @type {any} */ args) =>
      op === "claims.list" ? { v: 1, claims: [claim("bread-log", "galley", { fence: 1 })] } : real(op, args);
    expect(releaseClaim(base, "bread-log", { env, config, hub })).toEqual({ out: [], err: [] });
    expect(await topicsOnHub()).toEqual(["bread-log:pantry:running"]);
  });

  it("fleet claims drop still removes another machine's running claim", async () => {
    await setClaims([claim("bread-log", "pantry")]);
    const dir = join(base, "checkout", "bakery");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "risa.json"), JSON.stringify(config));
    const machine = join(base, "checkout", "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: dir }] }));
    const r = runGroup("node", [FLEET, "--main", dir, "claims", "drop", "bakery/bread-log"], {
      encoding: "utf8",
      env: { ...env, RISA_MACHINE_CONFIG: machine },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(await topicsOnHub()).toEqual([]);
  });

  it("with no fleet target writes nothing and prints nothing, never asking the hub", async () => {
    await setClaims([claim("bread-log", "galley")]);
    const { inbox: _, ...noFleet } = config;
    expect(releaseClaim(base, "bread-log", { env, config: noFleet, hub: noHub })).toEqual({
      out: [],
      err: [],
    });
    expect(await topicsOnHub()).toEqual(["bread-log:galley:running"]);
  });
});

describe("releaseClaim on a git store", () => {
  it("leaves another machine's claim pushed between the read and the write, printing nothing", () => {
    const base = join(root, "release-git");
    const remote = join(base, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const writer = storeFor(remote, {
      env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(base, "writer") },
    });
    const put = (/** @type {any[]} */ claims) =>
      writer.write(CLAIMS_FILE, () => renderClaims({ v: 1, claims }), "fixture", { log: () => {} });
    put([claim("bread-log", "galley")]);
    const config = {
      ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")),
      name: "bakery",
      inbox: { repo: remote },
    };
    const env = toolChildEnv({
      RISA_CONFIG: SAMPLE_CONFIG,
      PATH: process.env.PATH ?? "",
      HOME: join(base, "home"),
      ...IDENTITY,
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_HUB_URL: DEAD,
    });
    // This machine's last fetched copy has its own claim; pantry's lands on the remote after.
    storeFor(remote, { env }).names({ fetch: true });
    put([claim("bread-log", "pantry")]);
    expect(releaseClaim(base, "bread-log", { env, config, hub: noHub })).toEqual({ out: [], err: [] });
    const left = JSON.parse(/** @type {string} */ (writer.read(CLAIMS_FILE, { fetch: true })));
    expect(left.claims.map((/** @type {any} */ c) => `${c.topic}:${c.machine}`)).toEqual([
      "bread-log:pantry",
    ]);
  });
});
