// A message waiting for a project whose pickup watcher isn't running (its dispatcher is
// stopped: a drain): `risa messages` runs one pickup pass itself (messaging/pickup.ts
// pickupPass, from the hub: its only route), and `message --sent` names the stopped watcher
// (RISA-2567). A temp bare repo stands in for the inbox store (its homes file), a fake call
// (op, args) for the hub. The project (sample) and machines (alpha, beta) are fictional. The store
// and its fetched clone are written once, each case taking a copy (RISA-4433: its two writes were
// twenty git calls a case). The two pickup cases file into a mailbox of files, so they stay on
// files (marked); the --sent cases touch no mailbox.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { cloneName } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { HUB_STATE, MARKER_FILE, markerText } from "../store/live-backend.ts";
import { sentList } from "./message.ts";
import { PICKUP_DOWN_SEC, PICKUP_SEC, nextPassSec, pickupPass } from "../messaging/pickup.ts";
import { watchLockOf } from "../messaging/watch-lock.ts";
import { listMessages, mailboxDir } from "../messaging/messages.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const quiet = () => {};

/** The store every case copies: its folder and bare repo, sample's home alpha and messages on the hub. */
/** @type {{ dir: string, remote: string }} */ let template;
beforeAll(() => {
  const dir = tempDir("messages-no-watcher-store-");
  const remote = join(dir, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const store = storeFor(remote, {
    env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(dir, "clones") },
  });
  store.write(HOMES_FILE, () => `${JSON.stringify({ sample: { machine: "alpha" } })}\n`, "homes", {
    log: quiet,
  });
  // --sent reads the marker until every send goes through the hub.
  store.write(MARKER_FILE, () => markerText(["messages"]), "marker", { log: quiet });
  template = { dir, remote };
});
afterAll(() => template && removeTemp(template.dir));

/** The template's store copied into DIR (store.git), its clone into DIR/clones as the copy's: its URL. */
function copyStore(/** @type {string} */ dir) {
  const remote = join(dir, "store.git");
  cpSync(template.remote, remote, { recursive: true });
  const clone = join(dir, "clones", cloneName(remote));
  cpSync(join(template.dir, "clones", cloneName(template.remote)), clone, { recursive: true });
  const config = join(clone, "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll(template.remote, remote));
  return remote;
}

/** Project sample on machine alpha, its home, its store's marker listing messages; a peer
 * project (fleetpeer) with its main here too. */
function project() {
  const dir = testTempDir("messages-no-watcher-");
  const remote = copyStore(dir);
  const main = join(dir, "sample");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample.md" } }),
  );
  const peerMain = join(dir, "fleetpeer");
  mkdirSync(join(peerMain, ".loops"), { recursive: true });
  writeFileSync(
    join(peerMain, "risa.json"),
    JSON.stringify({ ...fixture, name: "fleetpeer", inbox: { repo: remote, file: "fleetpeer.md" } }),
  );
  const machineFile = join(dir, "machine.json");
  writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }, { path: peerMain }] }));
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "alpha",
    RISA_INBOX_STORE: join(dir, "clones"),
    RISA_SESSION: "",
    RISA_SESSION_NAME: "",
    RISA_SESSIONS_DIR: "",
    RISA_MESSAGES_DIR: "",
    RISA_MESSAGES_WATCH: "",
    RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
  };
  const store = storeFor(remote, { env });
  /** Rewrites the homes file. @param {Record<string, { machine: string }>} homes */
  const setHomes = (homes) =>
    store.write(HOMES_FILE, () => `${JSON.stringify(homes)}\n`, "homes", { log: quiet });
  /** A live watcher: the lock names this (live) test process. */
  const watcherUp = () => writeFileSync(watchLockOf(main), `${process.pid}\n`);
  return { dir, main, peerMain, env, watcherUp, setHomes, stateDir: join(dir, "state") };
}

const row = (/** @type {string} */ id, /** @type {string} */ text) => ({
  id,
  from: { project: "other", machine: "beta", session: "backlog" },
  to: "sample",
  text,
  sentAt: new Date().toISOString(),
});

describe("risa messages with no pickup watcher", () => {
  // file form: goes with direct-messaging-5 (a pickup into a mailbox of files: the fake hub serves
  // messages.untaken and taken only; a moved box is filed by mailbox.file)
  it("on the hub: files the row and stamps it taken once; a hub that can't serve says so", async () => {
    const p = project();
    const rows = [row("beta-1-bbbbbb", "is the fictional wave landed?")];
    /** @type {string[][]} */
    const taken = [];
    let down = false;
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (down) throw new HubDown("connection refused");
      if (op === "messages.untaken") {
        const gone = new Set(taken.flat());
        return { records: rows.filter((m) => !gone.has(m.id)), imported: rows.map((m) => m.id) };
      }
      if (op === "messages.taken") {
        taken.push(args.ids);
        return { taken: args.ids.length };
      }
      throw new Error(`fake hub: no ${op}`);
    };
    /** @type {string[]} */
    const err = [];
    const pass = () =>
      pickupPass({
        main: p.main,
        facts: pickupFacts,
        env: p.env,
        hub,
        stateDir: p.stateDir,
        err: (l) => err.push(l),
      });

    p.watcherUp();
    expect(await pass()).toBeNull();
    expect(taken).toEqual([]);

    writeFileSync(watchLockOf(p.main), "999999999\n");
    await pass();
    await pass();
    expect(taken).toEqual([["beta-1-bbbbbb"]]);
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-1-bbbbbb"]);
    const filed = err.length;

    rows.push(row("beta-2-cccccc", "and the next one?"));
    down = true;
    expect((await pass())?.hubDown).toBe(true);
    expect(err.length).toBeGreaterThan(filed);
    // One outage, said once: in the quiet period, and past it with the hub asked again (RISA-4183).
    const past = () => rmSync(join(p.stateDir, HUB_STATE), { force: true });
    const said = err.length;
    expect((await pass())?.hubDown).toBe(true);
    expect((await pass())?.hubDown).toBe(true);
    expect(err.length).toBe(said);
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-1-bbbbbb"]);
    // Again only after a recovery.
    past();
    down = false;
    expect((await pass())?.hubDown).toBeFalsy();
    const back = err.length;
    down = true;
    expect((await pass())?.hubDown).toBe(true);
    expect(err.length).toBeGreaterThan(back + 1);
  });

  // file form: goes with direct-messaging-5 (a pickup into a mailbox of files: the fake hub serves
  // messages.untaken and taken only; a moved box is filed by mailbox.file)
  it("on the hub: one failed connect is tried again and the pass files the row (RISA-3446)", async () => {
    const p = project();
    const rows = [row("beta-3-dddddd", "is the fictional hull sealed?")];
    let untaken = 0;
    let always = false;
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "messages.untaken") {
        if (always || ++untaken === 1)
          throw new HubDown(
            "the hub at postgres://fleet:***@127.0.0.1:1/fleet doesn't answer: write CONNECT_TIMEOUT",
          );
        return { records: rows, imported: rows.map((m) => m.id) };
      }
      if (op === "messages.taken") return { taken: args.ids.length };
      throw new Error(`fake hub: no ${op}`);
    };
    const pass = () =>
      pickupPass({
        main: p.main,
        facts: pickupFacts,
        env: p.env,
        hub,
        stateDir: p.stateDir,
        err: () => {},
        retry: { sleep: () => {} },
      });

    const r = await pass();
    expect(r?.hubDown).toBeFalsy();
    expect(listMessages(mailboxDir(p.main)).map((m) => m.storeId)).toEqual(["beta-3-dddddd"]);

    always = true;
    expect((await pass())?.hubDown).toBe(true);
  });

  it("after a pass the hub couldn't serve, the next comes sooner (RISA-3446)", () => {
    expect(nextPassSec({ hubDown: true })).toBe(PICKUP_DOWN_SEC);
    expect(PICKUP_DOWN_SEC).toBeLessThan(PICKUP_SEC);
    expect(nextPassSec({ hubDown: false })).toBe(PICKUP_SEC);
    expect(nextPassSec(null)).toBe(PICKUP_SEC);
  });
});

describe("message --sent for a project with no pickup watcher", () => {
  it("notes the stopped watcher on a row still queued, and not beside a live one", async () => {
    const p = project();
    const sent = (/** @type {string} */ id, /** @type {string} */ state) => ({
      record: { ...row(id, id), from: { project: "sample", machine: "alpha", session: null } },
      seq: 1,
      state,
      dropReason: null,
    });
    const hub = (/** @type {string} */ op) => {
      if (op === "messages.sent") return { rows: [sent("h1", "queued"), sent("h2", "delivered")] };
      throw new Error(`fake hub: no ${op}`);
    };
    const opts = {
      main: p.main,
      env: p.env,
      hub,
      log: () => {},
      outbox: join(p.dir, "outbox"),
      stateDir: p.stateDir,
    };
    const notes = async () => (await sentList(opts)).rows.map((r) => [r.id, r.note]);
    expect(await notes()).toEqual([
      ["h1", expect.any(String)],
      ["h2", null],
    ]);
    p.watcherUp();
    expect(await notes()).toEqual([
      ["h1", null],
      ["h2", null],
    ]);
  });

  it("notes a queued row only for a project whose home is this machine, or has none (RISA-2595)", async () => {
    const p = project();
    const queued = (/** @type {string} */ id, /** @type {string} */ to) => ({
      record: { ...row(id, id), to, from: { project: "sample", machine: "alpha", session: null } },
      seq: 1,
      state: "queued",
      dropReason: null,
    });
    const hub = (/** @type {string} */ op) => {
      if (op === "messages.sent") return { rows: [queued("s1", "sample"), queued("p1", "fleetpeer")] };
      throw new Error(`fake hub: no ${op}`);
    };
    const notes = async () => {
      const { rows } = await sentList({
        main: p.main,
        env: p.env,
        hub,
        log: () => {},
        outbox: join(p.dir, "outbox"),
        stateDir: p.stateDir,
      });
      return rows.map((r) => [r.id, r.note]);
    };

    p.setHomes({ sample: { machine: "beta" }, fleetpeer: { machine: "beta" } });
    expect(await notes()).toEqual([
      ["s1", null],
      ["p1", null],
    ]);
    p.setHomes({ sample: { machine: "alpha" }, fleetpeer: { machine: "alpha" } });
    expect(await notes()).toEqual([
      ["s1", expect.any(String)],
      ["p1", expect.any(String)],
    ]);
    p.setHomes({});
    expect(await notes()).toEqual([
      ["s1", expect.any(String)],
      ["p1", expect.any(String)],
    ]);
  });
});
