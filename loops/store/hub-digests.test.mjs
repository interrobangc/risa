// Digests on the hub (fleet-state-2-2 slice 2): the digest step, digestsNow, fleetOf, the
// queue command and the migrate's pins, each against a temp bare store standing in for the
// inbox store (its marker listing `digests` or not) and one hub (freshHub: a test Postgres
// database, else a `pglite:` folder) reached through hubCall's child, or a hub that doesn't answer. Temp HOMEs (the hub state file),
// clone folders and machine configs per fixture; all projects and machines are fictional.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../../backlog/inbox-store.mjs";
import { dbMain, storePins } from "./db-cli.ts";
import { digestsNow } from "../fleet/fleet-budget.mjs";
import { digestOf, digestStep, digestText, statusFileFor } from "../fleet/fleet-digest.mjs";
import { FleetError, fleetOf } from "../fleet/fleet.mjs";
import { HubDown, connect } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { MARKER_FILE, markerText } from "./live-backend.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const FLEET = fileURLToPath(new URL("../fleet/fleet.mjs", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

const root = realpathSync(tempDir("hub-digests-"));
afterAll(() => removeTemp(root));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));

/** The one hub for the file (a new PGlite folder takes about 2 s, far more under a loaded check). */
let hub = "";
let dropHub = async () => {};
afterAll(() => dropHub());
beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
}, 60_000);

/** A fictional project's digest at NOW. */
const digestFor = (/** @type {string} */ project, release = "0.9.1") =>
  digestOf({
    project,
    machine: "galley",
    account: "crew",
    release,
    now: NOW,
    facts: { rows: [{ topic: `${project}-1`, state: "running" }], asks: [], caps: { prds: 2 } },
  });

let fixtures = 0;
/**
 * A fresh bare store (its marker listing KINDS, or none), a writing clone, a project
 * checkout naming it as its inbox, and the env a reader on this machine runs with (its own
 * HOME, so its own hub state file) for the hub URL given.
 */
function fixture(/** @type {string[] | null} */ kinds) {
  const n = ++fixtures;
  const remote = join(root, `store-${n}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, `writer-${n}`) },
  });
  store.write("README.md", () => "fleet store\n", "fixture", { log: () => {} });
  if (kinds) store.write(MARKER_FILE, () => markerText(kinds), "fixture marker", { log: () => {} });
  const main = join(root, `bakery-${n}`);
  mkdirSync(main, { recursive: true });
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
  );
  const machine = join(root, `machine-${n}.json`);
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  // The reader's clone, fetched once: the queue and the pins read its last fetched copy.
  const fetchReader = () =>
    storeFor(remote, { env: { ...process.env, RISA_INBOX_STORE: join(root, `reader-${n}`) } }).read(
      MARKER_FILE,
    );
  fetchReader();
  const head = () => execFileSync("git", ["rev-parse", "main"], { cwd: remote, encoding: "utf8" }).trim();
  const envFor = (/** @type {string} */ url) =>
    childEnv({
      PATH: process.env.PATH ?? "",
      ...IDENTITY,
      HOME: join(root, `home-${n}`),
      RISA_MACHINE_NAME: "galley",
      RISA_MACHINE_CONFIG: machine,
      RISA_INBOX_STORE: join(root, `reader-${n}`),
      RISA_HUB_URL: url,
    });
  return { remote, store, main, head, envFor, fetchReader };
}

/** The digest step for PROJECT at NOW, through STORE. */
const step = (/** @type {any} */ store, /** @type {string} */ project, /** @type {any} */ extra = {}) =>
  digestStep({ store, project, now: NOW, build: () => digestFor(project), ...extra });

describe("digests on the hub", () => {
  it("writes a row and no store commit; digestsNow and fleetOf return it and ignore a store file", () => {
    const f = fixture(["digests"]);
    // A digest file left in the store from before the cutover.
    f.store.write(statusFileFor("orchard"), () => digestText(digestFor("orchard")), "old", { log: () => {} });
    const env = f.envFor(hub);
    const before = f.head();
    const r = step(f.store, "bakery", { env });
    expect(r.lines).toEqual([expect.stringMatching(/^fleet: wrote bakery\.status\.json .* to the hub$/)]);
    expect(r.state.at).toBe(NOW);
    expect(f.head()).toBe(before);

    const digests = digestsNow({ store: f.store, env });
    expect(Object.keys(digests)).toContain("bakery");
    expect(digests.bakery).toEqual(digestFor("bakery"));
    expect(digests.orchard).toBeUndefined();

    const fleet = fleetOf({ main: f.main, env });
    expect(fleet.projects.bakery).toEqual(digestFor("bakery"));
    expect(fleet.projects.orchard).toBeUndefined();
  });

  it("with no marker, writes the store file and never calls the hub", () => {
    const f = fixture(null);
    const calls = [];
    const fake = (/** @type {string} */ op) => {
      calls.push(op);
      throw new Error("the hub was called");
    };
    const before = f.head();
    const r = step(f.store, "bakery", { hub: fake, env: f.envFor(DEAD) });
    expect(r.lines).toEqual([expect.stringMatching(/^fleet: wrote bakery\.status\.json \(/)]);
    expect(r.lines[0]).not.toMatch(/hub/);
    expect(f.head()).not.toBe(before);
    expect(JSON.parse(String(f.store.read(statusFileFor("bakery"), { fetch: false })))).toEqual(
      digestFor("bakery"),
    );
    expect(Object.keys(digestsNow({ store: f.store, hub: fake, env: f.envFor(DEAD) }))).toEqual(["bakery"]);
    expect(calls).toEqual([]);
  });

  it("hub down: the step's failed-write line and the same state; digestsNow and fleetOf throw", () => {
    const f = fixture(["digests"]);
    const env = f.envFor(DEAD);
    const state = { at: NOW - 3_600_000, urgent: "u", all: "a" };
    const before = f.head();
    const r = step(f.store, "bakery", { env, state, log: () => {} });
    expect(r.lines).toEqual([
      expect.stringMatching(/^fleet: couldn't write bakery\.status\.json \(.*\); tried again next due tick$/),
    ]);
    expect(r.state).toBe(state);
    expect(f.head()).toBe(before);
    expect(() => digestsNow({ store: f.store, env, log: () => {} })).toThrow(HubDown);
    expect(() => fleetOf({ main: f.main, env })).toThrow(FleetError);
    expect(() => fleetOf({ main: f.main, env })).toThrow(
      /^the hub is down, and the digests are read from it/,
    );
  });

  it("hub down: risa fleet queue prints one line naming the hub, no stack, and exits 1", () => {
    const f = fixture(["digests"]);
    const r = runGroup("node", [FLEET, "--main", f.main, "queue"], { encoding: "utf8", env: f.envFor(DEAD) });
    expect(r.stdout).toBe("");
    const lines = String(r.stderr).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/ fleet: the hub is down or too old \(the hub at .* doesn't answer/);
    expect(r.status).toBe(1);
  });

  it("hub down: storePins throws rather than returning no pins, and migrate refuses; no marker: the store's pins", async () => {
    const down = fixture(["digests"]);
    const env = down.envFor(DEAD);
    expect(() => storePins(down.main, env, { log: () => {} })).toThrow(HubDown);
    /** @type {string[]} */
    const err = [];
    // A machine whose hub state is fresh: the hub's own why is in the one line.
    const fresh = fixture(["digests"]);
    const code = await dbMain(["migrate", "--main", fresh.main], {
      env: fresh.envFor(DEAD),
      out: () => {},
      err: (l) => err.push(l),
    });
    expect(code).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(
        /^db migrate: the hub is down or too old, so the pins .*nothing migrated \(the hub at postgres:\/\/fleet:\*\*\*@.* doesn't answer/,
      ),
    ]);

    const git = fixture(null);
    git.store.write(statusFileFor("bakery"), () => digestText(digestFor("bakery", "0.8.4")), "d", {
      log: () => {},
    });
    git.fetchReader();
    expect(storePins(git.main, git.envFor(DEAD))).toEqual(["0.8.4"]);
  });

  it("a row that doesn't parse is skipped by digestsNow and a problem under its file's name in fleetOf", async () => {
    const db = await connect(hub);
    try {
      await OPS["records.put"](db, {
        kind: "digest",
        key: "cellar",
        record: { v: 2, project: "cellar" },
        at: new Date(NOW).toISOString(),
      });
    } finally {
      await db.end();
    }
    const f = fixture(["digests"]);
    const env = f.envFor(hub);
    expect(digestsNow({ store: f.store, env }).cellar).toBeUndefined();
    const fleet = fleetOf({ main: f.main, env });
    expect(fleet.projects.cellar).toBeUndefined();
    expect(fleet.problems).toContainEqual(expect.stringMatching(/^cellar\.status\.json: version 2/));
  });
});
