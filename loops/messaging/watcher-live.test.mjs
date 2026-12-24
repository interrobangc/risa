// The watcher stays up while any session is live (offload-last-hop-4 slice 3): with no
// dispatcher, a watcher keeps sweeping mail into a live session's socket until no session record
// is live, with or without an inbox store; and the dispatcher's watcher step stops a live one
// only when the watch is switched off. A socket server listens in a test's temp dir; the inbox
// store is a repo that doesn't exist (its reads fail, as an unreachable one's do). Projects,
// machines and sessions are fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { watch } from "./watcher.ts";
import { createMessage, sessionMailbox } from "./messages.ts";
import { watchLockOf } from "./watch-lock.ts";
import { WATCH_INBOX } from "./watch-record.ts";
import { watcherStep } from "../dispatch/step-calls-fixture.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const SESSION = "prd-tarts";
const SCRIPT = fileURLToPath(new URL("../commands/message-pickup.ts", import.meta.url));
const STORE = { repo: join("/nonexistent", "bakery-inbox.git"), file: "bakery.md" };
/** This process's start, so a record naming its pid reads live. */
const STARTED = new Date(Date.now() - process.uptime() * 1000).toISOString();

/** A checkout with the fixture's config, INBOX its `inbox` group (null: none); its path. */
function checkout(inbox) {
  const main = testTempDir("watch-live-");
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  raw.name = "bakery";
  if (inbox) raw.inbox = inbox;
  else delete raw.inbox;
  writeFileSync(join(main, "risa.json"), `${JSON.stringify(raw, null, 2)}\n`);
  mkdirSync(join(main, ".loops"), { recursive: true });
  return main;
}

/** The watcher's env: no hub, a fast poll, the checkout's own mailboxes. */
const envOf = (main) => {
  const e = {
    ...process.env,
    HOME: join(main, "home"),
    RISA_HUB_URL: "",
    RISA_INBOX_STORE: join(main, "clones"),
    RISA_MACHINE_NAME: "mac-a",
    RISA_MESSAGES_WATCH_SEC: "0.05",
    RISA_MESSAGES_DIR: "",
    RISA_SESSIONS_DIR: "",
    RISA_CONFIG: join(main, "risa.json"),
  };
  delete e.RISA_MESSAGES_WATCH;
  return e;
};

/** MAIN's session record NAME, live (this process); its path. */
function record(main, name, more = {}) {
  const dir = join(main, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify({ kind: "prd", pid: process.pid, started: STARTED, ...more }));
  return file;
}

/** A socket server in DIR: its path and the lines each connection sent. */
async function inbox(dir) {
  const sock = join(dir, "in.sock");
  const lines = [];
  const server = createServer((c) => {
    let buf = "";
    c.on("data", (d) => (buf += d));
    c.on("end", () => lines.push(...buf.split("\n").filter(Boolean)));
  });
  await new Promise((res) => server.listen(sock, () => res(undefined)));
  return { sock, lines, close: () => server.close() };
}

const log = (main) => {
  try {
    return readFileSync(join(main, ".loops", ".messages-watch.log"), "utf8");
  } catch {
    return "";
  }
};
const until = async (what, ms = scaledWait(10_000)) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (what()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return what();
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

describe("the watcher with no dispatcher", () => {
  for (const [what, store] of /** @type {const} */ ([
    ["an inbox store", STORE],
    ["no inbox store", null],
  ]))
    it(`with ${what}: keeps posting mail filed after its start while a session is live, and stops once none is`, async () => {
      const main = checkout(store);
      const box = await inbox(main);
      const file = record(main, SESSION, { inboxSocket: box.sock });
      let done = false;
      const ran = watch({
        main,
        facts: pickupFacts,
        env: envOf(main),
        connect: async () => {
          throw new Error("no hub here");
        },
        hub: () => {
          throw new Error("no hub here");
        },
        sessionsSec: 0.1,
      }).then(() => (done = true));
      try {
        expect(await until(() => /watching|sweeping/.test(log(main)))).toBe(true);
        // Several session reads go by with no dispatcher lock: still up.
        await pause(400);
        expect(done).toBe(false);
        const m = createMessage(sessionMailbox(main, SESSION), {
          from: { project: "bakery", machine: "mac-b", session: "backlog" },
          to: "bakery",
          text: "the tarts are cooling",
          sentAt: new Date().toISOString(),
          session: SESSION,
        });
        expect(await until(() => box.lines.some((l) => l.includes(m.id)))).toBe(true);
        rmSync(file);
        expect(await until(() => done)).toBe(true);
        expect(log(main)).toMatch(/no session here is live: stopping/);
      } finally {
        rmSync(file, { force: true });
        box.close();
        await ran;
      }
    });
});

describe("the dispatcher's watcher step leaves a live watcher", () => {
  /** A real watcher started with --auto on MAIN, kept up by a live session record; its node pid. */
  async function autoWatcher(main) {
    record(main, SESSION);
    const child = spawnGroup(process.execPath, [SCRIPT, "watch", "--main", main, "--auto"], {
      env: envOf(main),
      stdio: "ignore",
    });
    const lock = watchLockOf(main);
    expect(await until(() => /watching|sweeping/.test(log(main)) && existsSync(lock))).toBe(true);
    return { child, pid: Number(readFileSync(lock, "utf8").trim()) };
  }
  /** One watcher step on MAIN; the fake watcher's calls and its lines. */
  function step(main, { holds, homeRead = true, off = false }) {
    const calls = { spawned: 0, killed: /** @type {number[]} */ ([]) };
    const watcher = {
      spawn: () => (calls.spawned++, 4242),
      kill: (/** @type {number} */ pid) => void calls.killed.push(pid),
    };
    const env = { ...envOf(main), ...(off ? { RISA_MESSAGES_WATCH: "off" } : {}) };
    const homeLines = /** @type {string[]} */ ([]);
    const p = { main, loops: join(main, ".loops") };
    watcherStep(/** @type {any} */ (p), {
      home: /** @type {any} */ ({}),
      holds,
      homeRead,
      watcher,
      dryRun: false,
      env,
      homeLines,
    });
    return { ...calls, lines: homeLines.join("\n") };
  }

  it("started with --auto in the same store and mode: no restart; unreadable home: left; the watch off: stopped", async () => {
    const main = checkout(STORE);
    const { child, pid } = await autoWatcher(main);
    try {
      // The store can't be read here, so the watcher took away mode: the same as the dispatcher's.
      expect(JSON.parse(readFileSync(join(main, ".loops", WATCH_INBOX), "utf8"))).toEqual({
        ...STORE,
        away: true,
      });
      expect(step(main, { holds: false })).toEqual({ spawned: 0, killed: [], lines: "" });
      expect(step(main, { holds: false, homeRead: false })).toEqual({ spawned: 0, killed: [], lines: "" });
      const off = step(main, { holds: false, off: true });
      expect(off.killed).toEqual([pid]);
      expect(off.spawned).toBe(0);
    } finally {
      child.stopGroup?.();
    }
  });

  it("with no inbox store: left; the watch off: stopped", async () => {
    const main = checkout(null);
    const { child, pid } = await autoWatcher(main);
    try {
      expect(step(main, { holds: null })).toEqual({ spawned: 0, killed: [], lines: "" });
      expect(step(main, { holds: null, off: true }).killed).toEqual([pid]);
    } finally {
      child.stopGroup?.();
    }
  });
});
