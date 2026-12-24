// Machine records on the hub (fleet-state-2-2 slice 3): fleet-machine.ts machineStep and
// machinesNow, and fleet-verbs.ts machineFiles and `risa fleet machines`, against a temp bare
// repo standing in for the inbox store and a hub (freshHub: a test Postgres database, else a
// `pglite:` folder) reached through hubCall's child. HOME, RISA_HUB_URL and RISA_MACHINE_CONFIG are the test's own; the machines
// (galley, pantry) and the project (bakery) are fictional.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "./private-store-write.ts";
import {
  HEARTBEAT_MS,
  STALE_MS,
  machineFileFor,
  machineRecordOf,
  machineStep,
  machinesNow,
} from "../fleet/fleet-machine.ts";
import { machineFiles } from "../commands/fleet-verbs.ts";
import { HubDown, connect } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { MARKER_FILE, markerText } from "./live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const NOW = Date.now();
const MIN = 60_000;

const root = realpathSync(tempDir("hub-machines-"));
afterAll(() => removeTemp(root));

/** The hub: one migrated hub for the file (a new PGlite folder takes about 2 s). */
let hubUrl = "";
let dropHub = async () => {};
afterAll(() => dropHub());
beforeAll(async () => {
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(root, "hub")));
});

/** The hub's machine rows' keys (PGlite serves one process at a time: closed after). */
async function hubKeys() {
  const db = await connect(hubUrl);
  try {
    return (await OPS["records.list"](db, { kind: "machine" })).map((/** @type {any} */ r) => r.key);
  } finally {
    await db.end();
  }
}

let n = 0;
/** A bare store with MARKER's kinds listed (null: no marker), a clone of it, and its probes. */
function storeWith(/** @type {string[] | null} */ kinds) {
  const dir = testTempDir("hub-machines-store-");
  const remote = join(dir, "store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const env = { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(dir, "clones") };
  const store = storeFor(remote, { env });
  if (kinds) store.write(MARKER_FILE, () => markerText(kinds), "fixture marker", { log: () => {} });
  else store.write("README", () => "the fixture store\n", "fixture", { log: () => {} });
  store.names(); // the fetch: the marker is read from the last fetched copy
  const commits = () =>
    Number(execFileSync("git", ["-C", remote, "rev-list", "--count", "--all"], { encoding: "utf8" }));
  const fresh = () => storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(dir, `probe-${n++}`) } });
  return { dir, remote, store, commits, fresh };
}

/** The env a hub call runs with: the test's HOME (the hub state file) and URL. */
const hubEnvFor = (/** @type {string} */ url) => ({
  ...process.env,
  HOME: testTempDir("hub-machines-home-"),
  RISA_HUB_URL: url,
});

const facts = (/** @type {string} */ machine, /** @type {number} */ now) =>
  machineRecordOf({
    machine,
    now,
    load: { load: 1.5, cores: 8, busy: false },
    lanes: { cap: 3, running: 1 },
    accounts: [],
    tags: ["oven"],
    projects: [{ project: "bakery", ready: true, why: [] }],
  });

/** One machine step for MACHINE at NOW, due (no state). */
const step = (
  /** @type {any} */ store,
  /** @type {string} */ machine,
  /** @type {number} */ now,
  opts = {},
) => machineStep({ store, machine, build: () => facts(machine, now), now, ...opts });

describe("machine records with machines on the hub", () => {
  it(
    "the step writes a row and no store commit; machinesNow returns it and drops one past 60 minutes",
    async () => {
      const { store, commits } = storeWith(["claims", "machines"]);
      const env = hubEnvFor(hubUrl);
      const before = commits();
      const r = step(store, "galley", NOW, { env, log: () => {} });
      expect(r.lines).toEqual(["fleet: wrote galley.machine.json (changed) on the hub"]);
      expect(r.state.at).toBe(NOW);
      const old = step(store, "pantry", NOW - STALE_MS - MIN, { env, log: () => {} });
      expect(old.lines).toEqual(["fleet: wrote pantry.machine.json (changed) on the hub"]);
      expect(commits()).toBe(before);
      expect(store.names()).not.toContain(machineFileFor("galley"));

      const now = machinesNow({ store, now: NOW, env, log: () => {} });
      expect(Object.keys(now)).toEqual(["galley"]);
      expect(now.galley).toMatchObject({ machine: "galley", lanes: { cap: 3, running: 1 }, tags: ["oven"] });
      expect((await hubKeys()).sort()).toEqual(["galley", "pantry"]);
    },
    scaledWait(60_000),
  );

  it(
    "risa fleet machines lists a hub row",
    () => {
      const { remote } = storeWith(["claims", "machines"]);
      const dir = testTempDir("hub-machines-cli-");
      const main = join(dir, "bakery");
      mkdirSync(main, { recursive: true });
      const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      writeFileSync(
        join(main, "risa.json"),
        JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
      );
      const machineConfig = join(dir, "machine.json");
      writeFileSync(machineConfig, JSON.stringify({ repos: [{ path: main }] }));
      const fleet = (/** @type {string} */ url, /** @type {string[]} */ args) =>
        spawnSync(process.execPath, [FLEET, "--main", main, "machines", ...args], {
          encoding: "utf8",
          env: toolChildEnv({
            PATH: process.env.PATH ?? "",
            HOME: testTempDir("hub-machines-cli-home-"),
            ...IDENTITY,
            RISA_MACHINE_CONFIG: machineConfig,
            RISA_MACHINE_NAME: "galley",
            RISA_INBOX_STORE: join(dir, "clones"),
            RISA_SESSION: "backlog",
            RISA_HUB_URL: url,
          }),
        });

      const text = fleet(hubUrl, []);
      expect(text.stderr).toBe("");
      expect(text.status).toBe(0);
      expect(text.stdout).toMatch(/^galley {2}\(/m);
      expect(text.stdout).toMatch(/tags: oven/);
      const json = fleet(hubUrl, ["--json"]);
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout).map((/** @type {any} */ r) => r.machine)).toContain("galley");

      const down = fleet(DEAD, []);
      expect(down.status).toBe(1);
      expect(down.stdout).toBe("");
      expect(down.stderr.trim().split("\n").at(-1)).toMatch(
        /fleet: the hub is down, and the machine records are read from it/,
      );
    },
    scaledWait(60_000),
  );
});

describe("machine records before the cutover", () => {
  it("the step writes the store file and never calls the hub", () => {
    const { store, commits, fresh } = storeWith(null);
    const calls = [];
    const hub = (/** @type {string} */ op) => {
      calls.push(op);
      throw new Error("the hub was called");
    };
    const before = commits();
    const r = step(store, "galley", NOW, { hub, env: hubEnvFor(DEAD), log: () => {} });
    expect(r.lines).toEqual(["fleet: wrote galley.machine.json (changed)"]);
    expect(commits()).toBe(before + 1);
    const reader = fresh();
    expect(reader.names()).toContain(machineFileFor("galley"));
    expect(Object.keys(machinesNow({ store: reader, now: NOW, hub }))).toEqual(["galley"]);
    expect(machineFiles(reader, false, { hub }).map((f) => f.file)).toEqual(["galley.machine.json"]);
    expect(calls).toEqual([]);
  });
});

describe("machine records with the hub down", () => {
  it(
    "the step is its failed-write line and the same state; the reads throw",
    () => {
      const { store, commits } = storeWith(["claims", "machines"]);
      const env = hubEnvFor(DEAD);
      const lines = [];
      const log = (/** @type {string} */ l) => lines.push(l);
      const state = { at: NOW - HEARTBEAT_MS, hash: "fictional" };
      const before = commits();
      const r = machineStep({
        store,
        machine: "galley",
        state,
        build: () => facts("galley", NOW),
        now: NOW,
        env,
        log,
      });
      expect(r.lines).toEqual([
        expect.stringMatching(
          /^fleet: couldn't write galley\.machine\.json \(.*hub.*\); tried again next due tick$/,
        ),
      ]);
      expect(r.state).toBe(state);
      expect(commits()).toBe(before);

      expect(() => machinesNow({ store, now: NOW, env, log })).toThrow(HubDown);
      let err;
      try {
        machineFiles(store, false, { env, log, fresh: 0 });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(HubDown);
      expect(/** @type {Error} */ (err).message).toMatch(
        /^the hub is down, and the machine records are read from it/,
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/machines/);
    },
    scaledWait(60_000),
  );
});
