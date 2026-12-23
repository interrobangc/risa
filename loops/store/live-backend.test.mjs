// The switch (loops/store/live-backend.ts) and the claims routed on it (claims.ts): a
// temp bare repo standing in for the inbox store, a hub (freshHub: a test Postgres database,
// else a `pglite:` folder) reached through hubCall's child, and the degraded mode against a hub that doesn't answer. Temp HOMEs and
// cache folders; never ~/.risa. All projects, machines and topics are fictional.
//
// Where the time goes (RISA-1465): each hub call is a child that starts PGlite (about
// 0.7 s), and a new PGlite folder's first open about 1.5 s more. So the hub's schema is
// made once (a template hub each test copies), the hub tests share one marker store
// (none of them writes it), and a test seeds the rows it only needs as setup in this
// process rather than through a child.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "./private-store-write.ts";
import { CLAIMS_FILE } from "../scheduling/claim-rules.ts";
import { claimIn, claimsNow, dropIn, landIn, renewIn } from "../scheduling/claims.ts";
import { HubDown, connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import {
  FIRST_MARKER_RELEASE,
  MARKER_FILE,
  QUIET_MS,
  cachedOwnClaims,
  liveBackend,
  markerText,
  parseMarker,
  saveClaims,
} from "./live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-11-30T09:00:00.000Z";
const T1 = "2026-11-30T09:05:00.000Z";
const NOW = Date.parse(T0);
const OVEN = { project: "bakery", topic: "oven-timer" };

const root = realpathSync(tempDir("live-backend-"));
afterAll(() => removeTemp(root));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
let stores = 0;

/** A fresh bare store and a clone writing to it; MARKER: the marker's text, or none. */
function storeWith(/** @type {string | null} */ marker) {
  const n = ++stores;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, `clone-${n}`) },
  });
  store.write("README.md", () => "fleet store\n", "fixture", { log: () => {} });
  if (marker !== null) store.write(MARKER_FILE, () => marker, "fixture marker", { log: () => {} });
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  return { store, head };
}

/** The template hub's URL, migrated to the release's schema once (hubTemplate); every hub's drop, run after all. */
let TEMPLATE = "";
/** @type {(() => Promise<void>)[]} */
const drops = [];
afterAll(async () => {
  for (const drop of drops.reverse()) await drop();
});
async function hubTemplate() {
  const { url, drop } = await freshHub(join(root, "hub-template"));
  TEMPLATE = url;
  drops.push(drop);
}

/** A fresh hub at the release's schema (the template's copy); its URL. */
async function hubUrl() {
  const { url, drop } = await freshHub(join(testTempDir("live-backend-hub-"), "db"), undefined, {
    template: TEMPLATE,
  });
  drops.push(drop);
  return url;
}

/** Claim each [topic, machine] at T0 in the hub at URL, directly. @param {string} url @param {[string, string][]} claims */
async function seed(url, claims) {
  const db = await connect(url);
  try {
    for (const [topic, machine] of claims)
      await OPS["claims.edit"](db, {
        project: OVEN.project,
        edit: "claim",
        args: { topic, machine, at: T0 },
      });
  } finally {
    await db.end();
  }
}

/** The hub's rows, read directly. @param {string} url */
async function rows(url) {
  const db = await connect(url);
  try {
    return (await OPS["claims.list"](db)).claims;
  } finally {
    await db.end();
  }
}

const envFor = (/** @type {string} */ url) => ({ ...process.env, RISA_HUB_URL: url });
const cache = () => testTempDir("live-backend-cache-");
const noHub = () => {
  throw new Error("the hub was called");
};

describe("the marker", () => {
  it("round-trips, and reads absent as no kinds", () => {
    expect(MARKER_FILE).toBe("fleet-live.json");
    expect(parseMarker(null)).toEqual({ v: 1, kinds: [] });
    expect(parseMarker(markerText(["claims", "claims"]))).toEqual({ v: 1, kinds: ["claims"] });
    expect(FIRST_MARKER_RELEASE).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("reads git with no marker, a marker without the kind, or one that doesn't parse", () => {
    const at = (/** @type {string | null} */ text) => ({ read: () => text });
    expect(liveBackend(at(null), "claims")).toBe("git");
    expect(liveBackend(at(markerText([])), "claims")).toBe("git");
    expect(liveBackend(at(markerText(["claims"])), "claims")).toBe("hub");
    expect(liveBackend(at("{ not json"), "claims")).toBe("git");
    expect(liveBackend(at('{"v":2,"kinds":["claims"]}'), "claims")).toBe("git");
    expect(liveBackend(at('{"v":1,"kinds":"claims"}'), "claims")).toBe("git");
    expect(
      liveBackend(
        {
          read: () => {
            throw new Error("no store");
          },
        },
        "claims",
      ),
    ).toBe("git");
  });
});

describe("the claims cache", () => {
  it("keeps the last list and gives back one machine's own", () => {
    const dir = cache();
    expect(cachedOwnClaims("galley", { dir })).toEqual({ v: 1, claims: [] });
    const mine = { ...OVEN, machine: "galley", state: "running" };
    saveClaims({ v: 1, claims: [mine, { ...OVEN, topic: "proofer", machine: "pantry" }] }, { dir });
    expect(cachedOwnClaims("galley", { dir })).toEqual({ v: 1, claims: [mine] });
  });
});

describe("with no marker", () => {
  it("claimIn and claimsNow write and read the store's file and never call the hub", () => {
    const { store } = storeWith(null);
    const dir = cache();
    const r = claimIn(store, { ...OVEN, machine: "galley", at: T0 }, { hub: noHub, dir });
    expect(r.holder).toMatchObject({ machine: "galley" });
    expect(typeof r.written).toBe("string");
    expect(JSON.parse(store.read(CLAIMS_FILE, { fetch: false }) ?? "null").claims).toHaveLength(1);
    expect(claimsNow({ store, hub: noHub, dir }).claims).toEqual([r.holder]);
  });
});

describe("with claims in the marker", () => {
  /** @type {ReturnType<typeof storeWith>} */
  let marked;
  beforeAll(async () => {
    marked = storeWith(markerText(["claims"]));
    await hubTemplate();
  });

  it("the wrappers change the hub's rows, the store's file stays untouched, and claimsNow reads the hub", async () => {
    const url = await hubUrl();
    const { store, head } = marked;
    const before = head();
    const opts = { env: envFor(url), dir: cache(), log: () => {} };
    const claimed = claimIn(store, { ...OVEN, machine: "galley", account: "crew", at: T0 }, opts);
    expect(claimed.holder).toMatchObject({ ...OVEN, machine: "galley", state: "running" });
    expect(claimed.written).toBe(1);
    expect(claimIn(store, { ...OVEN, machine: "pantry", at: T0 }, opts).holder?.machine).toBe("galley");
    renewIn(store, { ...OVEN, machine: "galley", at: T1 }, opts);
    expect((await rows(url))[0]).toMatchObject({ machine: "galley", renewedAt: T1, state: "running" });
    expect(claimsNow({ store, ...opts }).claims).toEqual(await rows(url));
    landIn(store, { ...OVEN, machine: "galley", at: T1 }, opts);
    expect((await rows(url))[0].state).toBe("landed");
    dropIn(store, { ...OVEN, by: "galley" }, opts);
    expect(await rows(url)).toEqual([]);
    expect(claimsNow({ store, ...opts })).toEqual({ v: 1, claims: [] });
    expect(store.read(CLAIMS_FILE, { fetch: false })).toBeNull();
    expect(head()).toBe(before);
  });

  it("with the hub unreachable: nothing written, only this machine's cached claims, one line each way", async () => {
    const url = await hubUrl();
    const { store } = marked;
    await seed(url, [
      [OVEN.topic, "galley"],
      ["proofer", "pantry"],
    ]);
    const dir = cache();
    /** @type {string[]} */
    const lines = [];
    const log = (/** @type {string} */ l) => void lines.push(l);
    const up = { env: envFor(url), dir, log, machine: "galley" };
    expect(claimsNow({ store, ...up, now: NOW }).claims).toHaveLength(2);

    const down = { ...up, env: envFor(DEAD) };
    const t = (/** @type {number} */ k) => NOW + k * (QUIET_MS + 1000);
    expect(claimIn(store, { ...OVEN, topic: "glaze", machine: "galley" }, { ...down, now: t(1) })).toEqual({
      holder: null,
      written: false,
    });
    expect(renewIn(store, { ...OVEN, machine: "galley" }, { ...down, now: t(2) })).toEqual({
      holder: null,
      written: false,
    });
    const own = claimsNow({ store, ...down, now: t(3) });
    expect(own.claims.map((c) => c.topic)).toEqual(["oven-timer"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/hub can't serve the claims/);
    expect((await rows(url)).map((c) => c.topic)).toEqual(["oven-timer", "proofer"]);

    expect(claimsNow({ store, ...up, now: t(4) }).claims).toHaveLength(2);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/hub is back/);
  });

  it("right after a HubDown, a second call answers degraded without calling the hub", () => {
    const { store } = marked;
    let calls = 0;
    const hub = () => {
      calls++;
      throw new HubDown("no answer");
    };
    const opts = { hub, dir: cache(), log: () => {}, machine: "galley" };
    expect(claimIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW }).written).toBe(false);
    expect(calls).toBe(1);
    expect(claimsNow({ store, ...opts, now: NOW + 1000 })).toEqual({ v: 1, claims: [] });
    expect(renewIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW + 2000 }).written).toBe(false);
    expect(calls).toBe(1);
    renewIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW + QUIET_MS + 1 });
    expect(calls).toBe(2);
  });
});

describe("without node_modules", () => {
  it("claims.ts and what it imports load in a bare folder, and claimsNow reads a store with no marker", () => {
    const repo = resolve(fileURLToPath(new URL("../..", import.meta.url)));
    const bare = testTempDir("live-backend-bare-");
    /** @type {Set<string>} */
    const seen = new Set();
    const copy = (/** @type {string} */ file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const to = join(bare, relative(repo, file));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(file, to);
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+"(\.{1,2}\/[^"]+)"/gms))
        copy(resolve(dirname(file), m[1]));
    };
    copy(join(repo, "loops/scheduling/claims.ts"));
    // The names config/names.ts reads by listing the folders.
    copy(join(repo, "loops/roles/names.json"));
    expect([...seen].map((f) => relative(repo, f))).toContain("loops/store/live-backend.ts");
    const claims = JSON.stringify({ v: 1, claims: [{ ...OVEN, machine: "galley", state: "running" }] });
    const code = `
      const { claimsNow } = await import(${JSON.stringify(join(bare, "loops/scheduling/claims.ts"))});
      const files = { ${JSON.stringify(CLAIMS_FILE)}: ${JSON.stringify(claims)} };
      const got = claimsNow({ store: { read: (f) => files[f] ?? null }, hub: () => { throw new Error("hub"); } });
      console.log(JSON.stringify(got));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: bare,
      env: childEnv({ PATH: process.env.PATH ?? "", HOME: bare }),
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(JSON.parse(claims));
  });
});
