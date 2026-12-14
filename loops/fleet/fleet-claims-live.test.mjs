// `risa fleet claims` after the claims cutover (RISA-1350): with the marker naming "claims"
// (live-backend.mjs) the view lists the hub's claims, not the store's frozen
// fleet-claims.json; with the hub down, the dispatcher's cached list and its age; before
// the cutover, the store's file. The hub is faked as the dispatcher's tests fake it (an
// injected call), and the CLI runs once against a hub that doesn't answer.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { CLAIMS_FILE, renderClaims } from "./fleet-claims.mjs";
import { cacheNote, claimsListed } from "./fleet.mjs";
import { HubDown } from "../store/hub-db.mjs";
import { CLAIMS_CACHE, MARKER_FILE, cacheDir, markerText } from "../store/live-backend.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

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

const FLEET = fileURLToPath(new URL("./fleet.mjs", import.meta.url));
const root = realpathSync(tempDir("fleet-claims-live-"));
afterAll(() => removeTemp(root));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

describe("risa fleet claims after the cutover", () => {
  it("--json prints the cache with its age on stderr when the hub is down; drop refuses naming the hub", () => {
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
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
    const env = childEnv({
      PATH: process.env.PATH ?? "",
      HOME: home,
      ...IDENTITY,
      RISA_MACHINE_CONFIG: config,
      RISA_MACHINE_NAME: "galley",
      RISA_INBOX_STORE: join(root, "checkout", "clones"),
      RISA_HUB_URL: DEAD,
    });
    const fleet = (/** @type {string[]} */ args) =>
      spawnSync("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env });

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
