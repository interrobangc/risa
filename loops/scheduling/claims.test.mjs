// The claims on the hub (claims.ts, claims-view.ts, claim-release.ts): two fictional machines racing claimIn,
// whatever the inbox store's old marker says, and `risa fleet claims` (RISA-1350): the view lists the hub's
// claims, never the store's leftover fleet-claims.json; with the hub down, the dispatcher's cached list and its
// age. The hub is faked as the dispatcher's tests fake it (an injected call) or a test's own (freshHub), and
// the CLI runs once against a hub that doesn't answer.
import { mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { CLAIMS_FILE } from "./claim-rules.ts";
import { claimIn, claimsNow } from "./claims.ts";
import { cacheNote, claimsListed } from "./claims-view.ts";
import { releaseClaim } from "./claim-release.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { MARKER_FILE } from "../store/db-clear.ts";
import { OPS } from "../store/hub-ops.ts";
import { CLAIMS_CACHE, cacheDir, defaultHub } from "../store/live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub, setClaims as claimsOn } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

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
/** The store's leftover file: what the claims were when they moved to the hub. */
const FROZEN = { v: 1, claims: [claim("oven-timer", "galley")] };
/** The hub's list: the leftover claim gone, two others since. */
const LIVE = {
  v: 1,
  claims: [claim("bread-log", "pantry", { fence: 18 }), claim("planner-slots", "galley", { fence: 19 })],
};

const noHub = () => {
  throw new Error("the hub was called");
};
const down = () => {
  throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
};

describe("claimsListed", () => {
  it("lists the hub's claims and saves them to the cache", () => {
    const dir = testTempDir("claims-live-");
    const got = claimsListed({ hub: (op) => (op === "claims.list" ? LIVE : noHub()), dir });
    expect(got).toEqual({ from: "hub", claims: LIVE });
    expect(JSON.parse(readFileSync(join(dir, CLAIMS_CACHE), "utf8"))).toEqual(LIVE);
  });

  it("with the hub down lists the dispatcher's cached list (every machine's) and its age", () => {
    const dir = testTempDir("claims-live-");
    writeFileSync(join(dir, CLAIMS_CACHE), JSON.stringify(LIVE));
    const savedAt = Date.parse("2026-11-30T09:00:00.000Z");
    utimesSync(join(dir, CLAIMS_CACHE), savedAt / 1000, savedAt / 1000);
    const got = claimsListed({ hub: down, dir });
    expect(got).toMatchObject({ from: "cache", claims: LIVE, cachedAt: savedAt });
    expect(cacheNote(got, { now: savedAt + 7 * 60_000 })).toEqual(lineWith("hub", "127.0.0.1:1", "7m ago"));
  });

  it("with the hub down and no cache says none was saved, and lists none", () => {
    const got = claimsListed({ hub: down, dir: testTempDir("claims-live-") });
    expect(got.claims).toEqual({ v: 1, claims: [] });
    expect(cacheNote(got, { now: Date.now() })).toContain("none");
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

describe("claimIn", () => {
  let url = "";
  let dropHub = async () => {};
  afterAll(() => dropHub());
  beforeAll(async () => {
    ({ url, drop: dropHub } = await freshHub(join(root, "claim-hub")));
  }, scaledWait(60_000));
  const envOf = (/** @type {string} */ name) =>
    toolChildEnv({
      PATH: process.env.PATH ?? "",
      HOME: join(root, name, "home"),
      RISA_CONFIG: SAMPLE_CONFIG,
      RISA_HUB_URL: url,
    });

  /** One machine's claimIn in its own process. */
  const racer = (/** @type {string} */ name) =>
    new Promise((resolve, reject) => {
      const code = `
      import { claimIn } from ${JSON.stringify(CLAIMS)};
      const r = claimIn(null, { project: "orchard", topic: "cider-press", machine: ${JSON.stringify(name)} });
      console.log(JSON.stringify(r.holder));`;
      const child = spawnGroup("node", ["--input-type=module", "-e", code], {
        env: envOf(name),
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", reject);
      child.on("close", (status) => (status === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    });

  // A PGlite folder is one process's: two racing on it exclude nothing.
  it.skipIf(!process.env.RISA_TEST_PG_URL)(
    "two machines racing: one holds, the other is refused naming it",
    async () => {
      const [a, b] = /** @type {any[]} */ (await Promise.all([racer("mac-a"), racer("mac-b")]));
      expect(a.machine).toBe(b.machine);
      const got = claimsNow({ env: envOf("reader") });
      expect(got.claims).toHaveLength(1);
      expect(got.claims[0]).toMatchObject({ project: "orchard", topic: "cider-press", machine: a.machine });
    },
  );

  it.each([
    ["absent", null],
    ["not JSON", "{ v: 1, <<<<<<<"],
    ["a newer version's", '{"v":2,"kinds":["claims"]}'],
    ["empty of kinds", '{"v":1,"kinds":[]}'],
  ])("goes to the hub, a topic held there not taken, with the store's old marker %s", async (_, marker) => {
    await claimsOn(url, [claim("oven-timer", "pantry")]);
    // Whatever a store says, by any read of it, is no part of the answer.
    const store = { names: () => [MARKER_FILE], read: () => marker };
    const at = { project: "bakery", machine: "galley" };
    const opts = { env: envOf("galley"), log: () => {} };
    expect(claimIn(store, { ...at, topic: "oven-timer" }, opts).holder?.machine).toBe("pantry");
    expect(claimIn(store, { ...at, topic: "bread-log" }, opts).holder?.machine).toBe("galley");
    const listed = claimsNow({ store, ...opts }).claims.map((c) => `${c.topic}:${c.machine}`);
    expect(listed.sort()).toEqual(["bread-log:galley", "oven-timer:pantry"]);
  });

  it("with the hub down claims nothing, and the machine's own cached claims are still read", () => {
    const dir = testTempDir("claims-live-");
    writeFileSync(join(dir, CLAIMS_CACHE), JSON.stringify(LIVE));
    const opts = { hub: down, dir, machine: "galley", log: () => {} };
    const r = claimIn(null, { project: "bakery", topic: "oven-timer", machine: "galley" }, opts);
    expect(r).toMatchObject({ holder: null, written: false });
    expect(claimsNow(opts).claims.map((c) => c.topic)).toEqual(["planner-slots"]);
  });
});

it("with no hub set knows this machine's own claims alone, as with the hub down (RISA-6190)", () => {
  const dir = testTempDir("claims-no-hub-");
  const hub = () => {
    throw new HubDown("no hub is set");
  };
  expect(claimsNow({ hub, env: {}, dir, log: () => {}, machine: "galley" }).ownOnly).toBe(true);
  // The hub call by default, with no hub in the environment.
  const env = { HOME: dir, RISA_MACHINE_CONFIG: join(dir, "none.json") };
  expect(claimsNow({ env, dir: join(dir, "own"), log: () => {}, machine: "galley" }).ownOnly).toBe(true);
});

describe("risa fleet claims", () => {
  it("--json prints the cache with its age on stderr when the hub is down; drop refuses naming the hub", () => {
    const remote = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const writer = storeFor(remote, {
      env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "writer") },
    });
    writer.write(CLAIMS_FILE, () => JSON.stringify(FROZEN), "fixture", { log: () => {} });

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
    expect(r.stderr).toMatch(/^[^\n]*hub[^\n]*\b\d+s ago\n$/);

    const text = fleet(["claims", "--no-fetch"]);
    expect(text.status).toBe(0);
    expect(text.stdout.split("\n")[0]).toContain("hub");
    expect(text.stdout).toEqual(lineWith("bakery/planner-slots", "galley"));
    expect(text.stdout).not.toContain("oven-timer");

    const drop = fleet(["claims", "drop", "bakery/bread-log"]);
    expect(drop.status).toBe(1);
    expect(drop.stderr).toEqual(lineWith("hub", "`risa db status`"));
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
  const setClaims = (/** @type {any[]} */ claims) => claimsOn(url, claims);

  it("drops this machine's running claim on the topic, and only that one", async () => {
    await setClaims([claim("bread-log", "galley"), claim("oven-timer", "galley")]);
    const got = releaseClaim(base, "bread-log", { env, config });
    expect(got.err).toEqual([]);
    expect(got.out).toEqual([lineWith("bakery/bread-log", /\brm\b/)]);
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
