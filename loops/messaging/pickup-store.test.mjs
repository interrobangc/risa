// The store-moved wake-up, which stands in for a timed fetch (fleet-state-2-2 slice 5): the
// watcher's pure step (hubWatchStep's `moved`), the store's identity
// (storeIdOf), the store write's `store.moved` call (loops/store/private-store-write.ts, its hub call
// injected) and the hub-mode watcher fetching on a notification naming its store, on the
// file's one hub (test-support/hub-mailbox-fixture.ts), its ops called in this process; the
// watcher's checkout has its mailboxes there too, so its pickups take the moved checkout's path. Temp bare repos stand in for the inbox store; each test
// has its own clones folder and HOME, so the hub state file is the test's, never ~/.risa.
// The projects (sample) and machines (mac-a, mac-b) are fictional.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { storeIdOf } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { HUB_STATE, cacheDir } from "../store/live-backend.ts";
import { PICKUP_SEC } from "./pickup.ts";
import { WATCH_SEC, hubWatchStep, watch } from "./watcher.ts";
import { hubMailbox, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const PROJECT = "sample";
const quiet = () => {};

/** A bare store and an env for one machine (its own clones folder and HOME). */
function setup() {
  const dir = realpathSync(testTempDir("message-pickup-store-"));
  const remote = join(dir, "store.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  const envFor = (/** @type {string} */ machine) => ({
    ...process.env,
    ...IDENTITY,
    HOME: join(dir, `home-${machine}`),
    RISA_HUB_URL: "",
    RISA_MACHINE_NAME: machine,
    RISA_INBOX_STORE: join(dir, `clones-${machine}`),
    RISA_MESSAGES_DIR: join(dir, `box-${machine}`),
    RISA_MESSAGES_WATCH_SEC: "0.2",
  });
  return { dir, remote, envFor };
}

describe("hubWatchStep: the store's fetch", () => {
  const T = 1_000_000;
  const base = { project: PROJECT, every: WATCH_SEC };
  const up = (/** @type {any} */ state, /** @type {number} */ ms, over = {}) =>
    hubWatchStep(state, { ...base, listening: "up", now: T + ms, ...over });
  const { head, state: s } = hubWatchStep({}, { ...base, listening: "new", now: T });

  it("is due at the start, and never by time alone", () => {
    expect(head).toBe(true);
    expect(up({}, 0).head).toBe(true);
    for (const ms of [30_000, 300_000, 30_000_000]) expect(up(s, ms).head).toBe(false);
    expect(up(s, 1000).wait).toBe(PICKUP_SEC * 1000 - 1000);
  });

  it("is due at once on a notification naming the store or a new listen", () => {
    expect(up(s, 1000, { moved: true }).head).toBe(true);
    expect(up(s, 1000, { listening: "new" }).head).toBe(true);
  });
});

describe("storeIdOf", () => {
  it("gives one id for an ssh and an https spelling of one remote, another for another", () => {
    const id = storeIdOf("git@github.com:example/ideas.git");
    expect(storeIdOf("https://github.com/example/ideas.git")).toBe(id);
    expect(storeIdOf("https://github.com/example/ideas")).toBe(id);
    expect(storeIdOf("ssh://git@github.com/example/ideas.git")).toBe(id);
    expect(storeIdOf("https://github.com/example/other.git")).not.toBe(id);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("the store write's wake-up", () => {
  /** A store for mac-a with HUB injected, on a machine whose hub is set to URL. */
  const storeWith = (/** @type {any} */ hub, url = "postgres://fleet@127.0.0.1:1/fleet") => {
    const s = setup();
    const env = { ...s.envFor("mac-a"), RISA_HUB_URL: url };
    const store = storeFor(s.remote, { env, hub });
    const stateFile = join(cacheDir(env), HUB_STATE);
    return { ...s, env, store, stateFile };
  };
  const note = (/** @type {any} */ store, /** @type {string} */ text) =>
    store.write("note.md", () => text, "a note", { log: quiet });

  it("calls the hub once with store.moved and the store's id", () => {
    /** @type {any[]} */
    const calls = [];
    const s = storeWith((/** @type {string} */ op, /** @type {any} */ args) => calls.push([op, args]));
    expect(typeof note(s.store, "one\n")).toBe("string");
    expect(calls).toEqual([["store.moved", { store: storeIdOf(s.remote) }]]);
  });

  it("never calls the hub on a machine with none set", () => {
    // Its own call: one made would find no hub, and say so in the hub's state.
    const s = storeWith(undefined, "");
    expect(typeof note(s.store, "one\n")).toBe("string");
    expect(existsSync(s.stateFile)).toBe(false);
  });

  it("a hub call that throws leaves the write done and writes no hub state", () => {
    const s = storeWith(() => {
      throw new HubDown("the hub at pglite:nowhere doesn't answer");
    });
    const commit = note(s.store, "kept\n");
    expect(typeof commit).toBe("string");
    expect(s.store.read("note.md", { fetch: false })).toBe("kept\n");
    expect(existsSync(s.stateFile)).toBe(false);
  });

  it("does not call the hub while the hub state says down", () => {
    let calls = 0;
    const s = storeWith(() => calls++);
    mkdirSync(join(s.stateFile, ".."), { recursive: true });
    writeFileSync(s.stateFile, JSON.stringify({ down: true, why: "HubDown", at: 0, message: "gone" }));
    calls = 0;
    note(s.store, "quiet\n");
    expect(calls).toBe(0);
  });
});

describe("the watcher on the hub, woken by the store", () => {
  /** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let mailHub;
  /** @type {any} */ let db;
  beforeAll(async () => {
    mailHub = await mailboxHub("message-pickup-store-hub-");
    db = await connect(mailHub.url);
  }, scaledWait(60_000));
  afterAll(async () => {
    try {
      await db?.end();
    } finally {
      await mailHub?.drop();
    }
  });

  it(
    "fetches the store on store.moved naming its store, not another's",
    async () => {
      const s = setup();
      // The checkout's own mailboxes, on the hub.
      const { RISA_MESSAGES_DIR: _box, ...envA } = s.envFor("mac-a");
      const main = join(s.dir, "main");
      mkdirSync(join(main, ".loops"), { recursive: true });
      hubMailbox(main, { ...mailHub, project: PROJECT, machine: "mac-a" });
      const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      writeFileSync(
        join(main, "risa.json"),
        JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: s.remote, file: `${PROJECT}.md` } }),
      );
      const theirs = storeFor(s.remote, { env: s.envFor("mac-b"), hub: () => null });
      const ours = storeFor(s.remote, { env: envA });
      theirs.write("first.md", () => "there before\n", "a note from mac-b", { log: quiet });
      const hub = (/** @type {string} */ op, /** @type {any} */ args) =>
        /** @type {any} */ (OPS)[op](db, args);
      const lock = join(main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      const opened = async () => ({ ...db, end: async () => {} });
      const running = watch({ main, facts: pickupFacts, env: envA, connect: opened, hub });
      const fetched = () => ours.read("note.md", { fetch: false });
      try {
        // Started: its first fetch has the note there before; listening on both channels.
        const by = Date.now() + scaledWait(5000);
        while (ours.read("first.md", { fetch: false }) === null && Date.now() < by)
          await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, scaledWait(500)));
        theirs.write("note.md", () => "moved\n", "a note from mac-b", { log: quiet });
        await OPS["store.moved"](db, { store: storeIdOf("git@example.invalid:someone/else.git") });
        await new Promise((r) => setTimeout(r, scaledWait(1000)));
        expect(fetched()).toBe(null);
        await OPS["store.moved"](db, { store: storeIdOf(s.remote) });
        const until = Date.now() + scaledWait(3000);
        while (fetched() === null && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
        expect(fetched()).toBe("moved\n");
      } finally {
        unlinkSync(lock);
        await running;
        for (const l of process.listeners("SIGTERM")) if (!term.includes(l)) process.off("SIGTERM", l);
        for (const l of process.listeners("exit")) if (!exits.includes(l)) process.off("exit", l);
      }
    },
    scaledWait(30_000),
  );
});
