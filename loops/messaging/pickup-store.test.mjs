// The store-moved wake-up and the end of the 30 s fetch (fleet-state-2-2 slice 5): the
// watcher's pure step (hubWatchStep's `moved` and `quiet`), the store's identity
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
import { HUB_STATE, MARKER_FILE, cacheDir, markerText } from "../store/live-backend.ts";
import { PICKUP_SEC } from "./pickup.ts";
import { HEAD_SEC, QUIET_KINDS, WATCH_SEC, hubWatchStep, watch } from "./watcher.ts";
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
const ALL = ["messages", ...QUIET_KINDS];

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

describe("hubWatchStep: the store's head check", () => {
  const T = 1_000_000;
  const base = { project: PROJECT, every: WATCH_SEC };
  const started = (/** @type {boolean} */ q) =>
    hubWatchStep({}, { ...base, listening: "new", now: T, quiet: q }).state;

  it("not quiet: due every 30 s, as today", () => {
    const s = started(false);
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + HEAD_SEC * 1000 - 1 }).head).toBe(false);
    expect(hubWatchStep(s, { ...base, listening: "up", now: T + HEAD_SEC * 1000 }).head).toBe(true);
    expect(HEAD_SEC).toBe(30);
  });

  it("quiet: never by time alone, but at the start", () => {
    expect(hubWatchStep({}, { ...base, listening: "up", now: T, quiet: true }).head).toBe(true);
    const s = started(true);
    for (const later of [HEAD_SEC * 1000, 10 * HEAD_SEC * 1000, 1000 * HEAD_SEC * 1000])
      expect(hubWatchStep(s, { ...base, listening: "up", now: T + later, quiet: true }).head).toBe(false);
  });

  it("quiet: at once on a notification naming the store or a new listen", () => {
    const s = started(true);
    const moved = hubWatchStep(s, { ...base, listening: "up", now: T + 1000, quiet: true, moved: true });
    expect(moved.head).toBe(true);
    expect(moved.state.lastHead).toBe(T + 1000);
    expect(hubWatchStep(s, { ...base, listening: "new", now: T + 1000, quiet: true }).head).toBe(true);
  });

  it("quiet: the wait no longer counts the head interval", () => {
    const s = started(true);
    const step = hubWatchStep(s, { ...base, listening: "up", now: T + 1000, quiet: true });
    expect(step.wait).toBe(PICKUP_SEC * 1000 - 1000);
    const loud = hubWatchStep(started(false), { ...base, listening: "up", now: T + 1000 });
    expect(loud.wait).toBe(HEAD_SEC * 1000 - 1000);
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
  /** A store for mac-a with HUB injected, its marker (KINDS, or none) written first. */
  const storeWith = (/** @type {string[] | null} */ kinds, /** @type {any} */ hub) => {
    const s = setup();
    const env = s.envFor("mac-a");
    const store = storeFor(s.remote, { env, hub });
    if (kinds) store.write(MARKER_FILE, () => markerText(kinds), "fixture marker", { log: quiet });
    const stateFile = join(cacheDir(env), HUB_STATE);
    return { ...s, env, store, stateFile };
  };
  const note = (/** @type {any} */ store, /** @type {string} */ text) =>
    store.write("note.md", () => text, "a note", { log: quiet });

  it("calls the hub once with store.moved and the store's id when the marker lists messages", () => {
    /** @type {any[]} */
    const calls = [];
    const s = storeWith(["claims", "messages"], (/** @type {string} */ op, /** @type {any} */ args) =>
      calls.push([op, args]),
    );
    calls.length = 0;
    expect(typeof note(s.store, "one\n")).toBe("string");
    expect(calls).toEqual([["store.moved", { store: storeIdOf(s.remote) }]]);
  });

  it("never calls the hub with no marker, or one without messages", () => {
    let calls = 0;
    const hub = () => calls++;
    const none = storeWith(null, hub);
    note(none.store, "one\n");
    const claims = storeWith(["claims"], hub);
    note(claims.store, "one\n");
    expect(calls).toBe(0);
  });

  it("a hub call that throws leaves the write done and writes no hub state", () => {
    const s = storeWith(["messages"], () => {
      throw new HubDown("the hub at pglite:nowhere doesn't answer");
    });
    const commit = note(s.store, "kept\n");
    expect(typeof commit).toBe("string");
    expect(s.store.read("note.md", { fetch: false })).toBe("kept\n");
    expect(existsSync(s.stateFile)).toBe(false);
  });

  it("does not call the hub while the hub state says down", () => {
    let calls = 0;
    const s = storeWith(["messages"], () => calls++);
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
      // Every quiet kind: the watcher has no timed fetch.
      const theirs = storeFor(s.remote, { env: s.envFor("mac-b"), hub: () => null });
      theirs.write(MARKER_FILE, () => markerText(ALL), "fixture marker", { log: quiet });
      const ours = storeFor(s.remote, { env: envA });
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
        // Started: its first fetch has the marker; listening on both channels.
        const by = Date.now() + scaledWait(5000);
        while (ours.read(MARKER_FILE, { fetch: false }) === null && Date.now() < by)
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
