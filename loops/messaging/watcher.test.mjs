// The message watcher (watcher.ts): its interval, how long it stays up with the facts it needs as
// plain values, and its process, the front `commands/message-pickup.ts`, on a temp store and no hub:
// the lock it holds and what ends it. Every one started is killed after its test. All fictional.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { slowTurn, watchSec, watch } from "./watcher.ts";

const SCRIPT = fileURLToPath(new URL("../commands/message-pickup.ts", import.meta.url));
const PROJECT = "pier";

/** @type {string} */ let root;
/** @type {string} */ let main;

/** The checkout's config, with the inbox store in the test's folder, or with none. */
const config = (/** @type {boolean} */ stored) => {
  const { inbox: _none, ...fixture } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const inbox = { repo: join(root, "store.git"), file: `${PROJECT}.md` };
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: PROJECT, ...(stored ? { inbox } : {}) }),
  );
};

beforeEach(() => {
  root = realpathSync(tempDir("watcher-"));
  runGroup("git", ["init", "-q", "--bare", join(root, "store.git")]);
  main = join(root, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  config(true);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const log = () => {
  try {
    return readFileSync(join(main, ".loops/.messages-watch.log"), "utf8");
  } catch {
    return "";
  }
};

describe("how long it stays up", () => {
  /** Runs the watcher with no inbox store; DISPATCHER and SESSIONS answer its facts, turn by turn. */
  const run = async (
    /** @type {() => boolean} */ dispatcher,
    /** @type {() => string[]} */ sessions,
    /** @type {() => void} */ swept = () => {},
    /** @type {(() => boolean) | undefined} */ anyNow = undefined,
  ) => {
    config(false);
    await watch({
      main,
      env: { HOME: join(root, "home"), RISA_MESSAGES_WATCH_SEC: "0.01" },
      hub: () => {
        throw new Error("no hub here");
      },
      sessionsSec: 0,
      facts: {
        where: () => ({ lead: true, holderOf: () => null }),
        shared: () => false,
        dispatcherLive: dispatcher,
        liveSessions: () => new Set(sessions()),
        ...(anyNow && { liveNow: () => ({ has: () => false, any: anyNow }) }),
        sweep: async () => swept(),
      },
    });
  };

  it("tells the sessions their mail at each turn while the dispatcher runs, then while a session lives, then ends", async () => {
    let turns = 0;
    await run(
      () => turns < 2,
      () => (turns < 5 ? ["prd-tarts"] : []),
      () => void turns++,
    );
    expect(turns).toBe(5);
    expect(log()).toMatch(/no session here is live: stopping/);
  });

  it("asks for no session while the dispatcher runs, and ends at once with neither", async () => {
    let asked = 0;
    let turns = 0;
    await run(
      () => turns < 3,
      () => (asked++, []),
      () => void turns++,
    );
    expect([turns, asked]).toEqual([3, 1]);
  });

  it("stays up on a session live as asked now, whatever a look from a while ago said (RISA-6127)", async () => {
    let turns = 0;
    await run(
      () => false,
      () => [],
      () => void turns++,
      () => turns < 3,
    );
    expect(turns).toBe(3);
  });
});

it("a slow turn says what each step took, a quick one nothing (RISA-6127)", () => {
  const steps = /** @type {[string, number][]} */ ([
    ["pickup", 700],
    ["sweep", 1600],
  ]);
  expect(slowTurn(100, steps)).toMatch(/1500.*pickup\D*600.*sweep\D*900/);
  expect(slowTurn(100, steps.slice(0, 1))).toBeNull();
  expect(slowTurn(100, [])).toBeNull();
});

describe("watchSec", () => {
  it("reads its interval from RISA_MESSAGES_WATCH_SEC, fractions allowed", () => {
    expect(watchSec({})).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0.05" })).toBe(0.05);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "nope" })).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0" })).toBe(2);
  });
});

// No mail: the watcher's own lock and log (`.messages-watch.lock`, `.log`), on no hub.
describe("the watcher", () => {
  const dispatchLock = () => join(main, ".loops/.dispatch.lock");
  const watchLock = () => join(main, ".loops/.messages-watch.lock");
  /** Starts a watcher on the temp store and no hub; resolves its exit code when it ends. */
  function start(extra = {}) {
    const childEnv = {
      ...process.env,
      HOME: join(root, "home"),
      RISA_HUB_URL: "",
      RISA_INBOX_STORE: join(root, "clones-home"),
      RISA_MESSAGES_WATCH_SEC: "0.05",
      ...extra,
    };
    delete childEnv.RISA_MESSAGES_DIR;
    if (!("RISA_MESSAGES_WATCH" in extra)) delete childEnv.RISA_MESSAGES_WATCH;
    const child = spawnGroup(process.execPath, [SCRIPT, "watch", "--main", main], {
      env: childEnv,
      stdio: "ignore",
    });
    const exited = new Promise((r) => child.on("exit", (code) => r(code)));
    return { child, exited };
  }
  const until = async (what, ms = scaledWait(10_000)) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (what()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return what();
  };
  const within = (p, ms = scaledWait(10_000)) =>
    Promise.race([p, new Promise((r) => setTimeout(() => r("timeout"), ms))]);
  /** A pid that was alive and has ended. */
  const deadPid = () => runGroup(process.execPath, ["-e", "process.pid"]).pid;

  it("holds its lock while it runs, and exits once the dispatcher's lock is removed", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { child, exited } = start();
    expect(await until(() => log().includes(`watching ${PROJECT}'s messages`))).toBe(true);
    expect(readFileSync(watchLock(), "utf8").trim()).toBe(String(child.pid));
    rmSync(dispatchLock());
    expect(await within(exited)).toBe(0);
    expect(log()).toMatch(/dispatcher's lock is gone/);
    expect(existsSync(watchLock())).toBe(false);
  });

  it("exits once the dispatcher's lock names a dead pid", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { exited } = start();
    expect(await until(() => /watching/.test(log()))).toBe(true);
    writeFileSync(dispatchLock(), `${deadPid()}\n`);
    expect(await within(exited)).toBe(0);
  });

  it("exits at once beside a live watcher, or with RISA_MESSAGES_WATCH=off", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    writeFileSync(watchLock(), `${process.pid}\n`);
    expect(await within(start().exited)).toBe(0);
    expect(readFileSync(watchLock(), "utf8").trim()).toBe(String(process.pid));
    rmSync(watchLock());
    expect(await within(start({ RISA_MESSAGES_WATCH: "off" }).exited)).toBe(0);
    expect(existsSync(watchLock())).toBe(false);
    expect(log()).toBe("");
  });

  it("stops on TERM, releasing its lock", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { child, exited } = start();
    expect(await until(() => /watching/.test(log()))).toBe(true);
    child.kill("SIGTERM");
    expect(await within(exited)).toBe(0);
    expect(existsSync(watchLock())).toBe(false);
    expect(log()).toMatch(/stopped \(TERM\)/);
  });
});
