// The claims' way to the hub (loops/store/live-backend.ts, claims.ts): a hub (freshHub: a test Postgres database,
// else a `pglite:` folder) reached through hubCall's child, and the degraded mode against a hub that doesn't answer. Temp HOMEs and
// cache folders; never ~/.risa. All projects, machines and topics are fictional.
//
// Where the time goes (RISA-1465): each hub call is a child that starts PGlite (about
// 0.7 s), and a new PGlite folder's first open about 1.5 s more. So the hub's schema is
// made once (a template hub each test copies), and a test seeds the rows it only needs as setup in this
// process rather than through a child.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimIn, claimsNow, dropIn, landIn, renewIn } from "../scheduling/claims.ts";
import { HubDown, connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { QUIET_MS, cachedOwnClaims, saveClaims } from "./live-backend.ts";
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

describe("the claims cache", () => {
  it("keeps the last list and gives back one machine's own", () => {
    const dir = cache();
    expect(cachedOwnClaims("galley", { dir })).toEqual({ v: 1, claims: [] });
    const mine = { ...OVEN, machine: "galley", state: "running" };
    saveClaims({ v: 1, claims: [mine, { ...OVEN, topic: "proofer", machine: "pantry" }] }, { dir });
    expect(cachedOwnClaims("galley", { dir })).toEqual({ v: 1, claims: [mine] });
  });
});

describe("the claims on the hub", () => {
  const store = null;
  beforeAll(hubTemplate);

  it("the wrappers change the hub's rows, and claimsNow reads them", async () => {
    const url = await hubUrl();
    const opts = { env: envFor(url), dir: cache(), log: () => {} };
    const claimed = claimIn(store, { ...OVEN, machine: "galley", account: "crew", at: T0 }, opts);
    expect(claimed.holder).toMatchObject({ ...OVEN, machine: "galley", state: "running" });
    expect(claimed.written).toBe(1);
    expect(claimIn(store, { ...OVEN, machine: "pantry", at: T0 }, opts).holder?.machine).toBe("galley");
    renewIn(store, { ...OVEN, machine: "galley", at: T1 }, opts);
    expect((await rows(url))[0]).toMatchObject({ machine: "galley", renewedAt: T1, state: "running" });
    expect(claimsNow({ ...opts }).claims).toEqual(await rows(url));
    landIn(store, { ...OVEN, machine: "galley", at: T1 }, opts);
    expect((await rows(url))[0].state).toBe("landed");
    dropIn(store, { ...OVEN, by: "galley" }, opts);
    expect(await rows(url)).toEqual([]);
    expect(claimsNow({ ...opts })).toEqual({ v: 1, claims: [] });
  });

  it("with the hub unreachable: nothing written, only this machine's cached claims, one line each way", async () => {
    const url = await hubUrl();
    await seed(url, [
      [OVEN.topic, "galley"],
      ["proofer", "pantry"],
    ]);
    const dir = cache();
    /** @type {string[]} */
    const lines = [];
    const log = (/** @type {string} */ l) => void lines.push(l);
    const up = { env: envFor(url), dir, log, machine: "galley" };
    expect(claimsNow({ ...up, now: NOW }).claims).toHaveLength(2);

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
    const own = claimsNow({ ...down, now: t(3) });
    expect(own.claims.map((c) => c.topic)).toEqual(["oven-timer"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/hub can't serve the claims/);
    expect((await rows(url)).map((c) => c.topic)).toEqual(["oven-timer", "proofer"]);

    expect(claimsNow({ ...up, now: t(4) }).claims).toHaveLength(2);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/hub is back/);
  });

  it("right after a HubDown, a second call answers degraded without calling the hub", () => {
    let calls = 0;
    const hub = () => {
      calls++;
      throw new HubDown("no answer");
    };
    const opts = { hub, dir: cache(), log: () => {}, machine: "galley" };
    expect(claimIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW }).written).toBe(false);
    expect(calls).toBe(1);
    expect(claimsNow({ ...opts, now: NOW + 1000 })).toEqual({ v: 1, claims: [], ownOnly: true });
    expect(renewIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW + 2000 }).written).toBe(false);
    expect(calls).toBe(1);
    renewIn(store, { ...OVEN, machine: "galley" }, { ...opts, now: NOW + QUIET_MS + 1 });
    expect(calls).toBe(2);
  });
});

describe("without node_modules", () => {
  it("claims.ts and what it imports load in a bare folder, and claimsNow reads the hub", () => {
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
      const got = claimsNow({ hub: () => (${claims}) });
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
