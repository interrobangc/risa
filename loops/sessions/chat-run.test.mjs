// The run file (chat-run.ts): what a launch's hand, the courier and an end agree on. Sessions are
// fictional; a live one's record names this test's own process.
import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { STALE_MS, withLock } from "../shared/lock.ts";
import { processOf } from "../shared/processes.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { closeDue, closeRun, endWaits, endsWaiting, reopenRun } from "./chat-close.ts";
import * as chat from "./chat-run.ts";
import { readRecord, writeRecord } from "./record.ts";

const MINUTE = 60_000;
const CASE = { timeout: scaledWait(40_000) };
const NOW = Date.now();
const started = new Date(processOf(process.pid)?.startedMs ?? NOW).toISOString();

/** A background session scout, its launch reserved, and with RECORD its record written. */
function scout({ record = true, launch = "launch-1" } = {}) {
  const sessions = join(testTempDir("chat-run"), ".loops", ".sessions");
  const run = { sessions, name: "scout", launch };
  const write = (/** @type {any} */ over = {}) =>
    writeRecord(sessions, "scout", {
      pid: process.pid,
      started,
      kind: "prd",
      headless: true,
      launchId: launch,
      sessionId: "talk-1",
      ...over,
    });
  if (record) write();
  chat.reserveRun(run, { now: NOW });
  const env = { RISA_SESSIONS_DIR: sessions, RISA_SESSION_NAME: "scout", RISA_SESSION_ID: launch };
  /** An event of CONVERSATION from SOCKET. @param {any} [over] */
  const bind = (conversation = "talk-1", socket = "/s/1.sock", over = {}) =>
    chat.bindRun(run, { conversation, socket }, { session_id: conversation }, { ...env, ...over });
  /** The hand's take in one step: begun, claimed on the hub, printed. */
  const take = (/** @type {string} */ token, /** @type {string[]} */ ...ids) => {
    const began = chat.beginTake(run, token, NOW);
    if (began !== "ok") return began;
    chat.settleTake(run, token, ids);
    chat.gaveTake(run, token);
    return began;
  };
  const left = (/** @type {any} */ opts = {}) => chat.leftOf(sessions, "scout", { now: NOW, ...opts });
  const close = (after = 0) => closeRun(sessions, "scout", NOW + after);
  return { sessions, run, env, write, bind, take, left, close, file: () => chat.readRun(run) };
}
/** A scout bound, with turn t1 open. */
function inTurn() {
  const s = scout();
  s.bind();
  chat.openTurn(s.run, "t1", NOW);
  return s;
}

describe("a run reserved while a killed session's lock stands (RISA-6043)", () => {
  /** A lock made AGE ms ago, naming nobody. */
  const lockOf = (s, age) => {
    const lock = join(dirname(s.sessions), ".chat", "scout", "lock");
    mkdirSync(lock);
    const at = (Date.now() - age) / 1000;
    utimesSync(lock, at, at);
  };

  it("needs no lock where its file is there", () => {
    const s = scout();
    const before = s.file();
    lockOf(s, 0);
    chat.atOnce(() => chat.reserveRun(s.run));
    expect(s.file()).toEqual(before);
  });

  it("is made once that lock is stale, past the usual wait, where the wait allows it", CASE, () => {
    const s = scout();
    const other = { ...s.run, launch: "launch-2" };
    lockOf(s, STALE_MS - 7_000);
    chat.reserveRun(other, { waitMs: chat.PAST_STALE_MS });
    expect(chat.readRun(other)).toMatchObject({ conversation: null });
  });
});

describe("the launch a hook's event is from", () => {
  it("is a reserved one's first event, with no record written yet, and never a child's that inherited its environment", () => {
    const s = scout({ record: false });
    expect(s.take("k", "m1")).toBe("unbound");
    expect(s.bind()).toBe(true);
    expect(s.bind("child-talk", "/s/2.sock")).toBe(false);
    expect(s.bind()).toBe(true);
    expect(s.file()?.conversation).toBe("talk-1");
  });

  it("with no reservation is known by its record alone", () => {
    const s = scout({ launch: "launch-2" });
    const run = { ...s.run, launch: "launch-9" };
    const env = { ...s.env, RISA_SESSION_ID: "launch-9" };
    const event = { conversation: "talk-1", socket: "/s/1.sock" };
    const input = { session_id: "talk-1" };
    expect(chat.bindRun(run, event, input, env)).toBe(false);
    s.write({ launchId: "launch-9" });
    expect(chat.bindRun(run, event, input, env)).toBe(true);
  });

  it("binds /clear's new conversation, unasked whose it is, and leaves the old turn's message untold", () => {
    const s = inTurn();
    chat.setOwner(s.run, "talk-1", { project: "bakery", name: "scout" }, true);
    s.take("k", "m1");
    expect(s.bind("talk-2")).toBe(true);
    expect(s.file()).toMatchObject({ conversation: "talk-2", owner: null, claimed: {}, turn: null });
    expect(s.left()).toEqual(["m1"]);
  });

  it("knows a process started again by its new socket: the old one's message is told, none of its own", () => {
    const s = inTurn();
    s.take("k", "m1");
    expect(s.bind("talk-1", "/s/2.sock")).toBe(true);
    chat.openTurn(s.run, "t2", NOW);
    s.take("k2", "m2");
    expect(s.left()).toEqual(["m1"]);
    // Claude Code may start it again on a copy, which the record then names.
    s.write({ sessionId: "talk-3", pid: process.ppid });
    expect(s.bind("talk-3", "/s/3.sock")).toBe(true);
    expect(s.left()).toEqual(["m1", "m2"]);
  });

  it("is never a child's on the conversation from before a /clear, which the record still names", () => {
    const s = scout();
    s.bind();
    s.bind("talk-2");
    chat.openTurn(s.run, "t1", NOW);
    s.take("k", "m1");
    s.close();
    expect(s.bind("talk-1", "/s/2.sock")).toBe(false);
    expect(s.file()).toMatchObject({ conversation: "talk-2", closing: NOW, left: [] });
  });

  it("is a tab's by its pid, whatever background session's id the tab's shell has", () => {
    const env = { RISA_SESSIONS_DIR: "/x", RISA_SESSION_NAME: "scout", RISA_SESSION_ID: "opener" };
    expect(chat.runOf({ ...env, RISA_SESSION_PID: "12" })?.launch).toBe("12");
    expect(chat.runOf({ ...env, RISA_SESSION_PID: "" })?.launch).toBe("opener");
    expect(chat.runOf({ ...env, RISA_SESSION_ID: "../up" })).toBeNull();
  });
});

describe("a turn that holds a message", () => {
  it("ends with its Stop, and one cut off leaves the message to tell, which no later Stop clears", () => {
    const s = inTurn();
    s.take("k", "m1");
    chat.endTurn(s.run);
    expect(s.left()).toEqual([]);
    chat.openTurn(s.run, "t2", NOW);
    s.take("k2", "m2");
    chat.cutTurn(s.run);
    chat.openTurn(s.run, "t3", NOW);
    chat.endTurn(s.run);
    expect(s.left()).toEqual(["m2"]);
    chat.clearLeft(s.sessions, "scout", ["m2"]);
    expect(s.left()).toEqual([]);
  });

  it("goes on through a prompt with its own id, and is over at another's, or at one with none", () => {
    const s = inTurn();
    s.take("k", "m1");
    chat.openTurn(s.run, "t1", NOW);
    expect(s.left()).toEqual([]);
    chat.openTurn(s.run, "t2", NOW);
    expect(s.left()).toEqual(["m1"]);
    s.take("k2", "m2");
    chat.openTurn(s.run, null, NOW);
    expect(s.left()).toEqual(["m1", "m2"]);
  });

  it("doesn't count a message its hand never got to print", () => {
    const s = inTurn();
    chat.beginTake(s.run, "k", NOW);
    chat.settleTake(s.run, "k", ["m1"]);
    chat.endTurn(s.run);
    expect(s.left()).toEqual(["m1"]);
  });

  it("whose session is gone, or was replaced, is told, and the empty file goes", () => {
    const s = inTurn();
    s.take("k", "m1");
    expect(s.left({ live: () => false })).toEqual(["m1"]);
    s.write({ launchId: "launch-2" });
    expect(s.left()).toEqual(["m1"]);
    chat.clearLeft(s.sessions, "scout", ["m1"]);
    s.left();
    // Made after this process began, so it may still be starting; ten minutes on it isn't.
    expect(s.left({ now: NOW + 11 * MINUTE })).toEqual([]);
    expect(s.file()).toBeNull();
    const dir = join(dirname(s.sessions), chat.CHAT_FOLDER, "scout");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("isn't taken for one that is over while its launch has no record yet", () => {
    const s = scout({ record: false });
    s.left();
    expect(s.file()).not.toBeNull();
  });
});

describe("a take whose hand gave up", () => {
  it("leaves its ids to tell, settled before or after, and its token until the hub has spoken", () => {
    for (const settleFirst of [true, false]) {
      const s = inTurn();
      chat.beginTake(s.run, "k", NOW);
      if (settleFirst) chat.settleTake(s.run, "k", ["m1"]);
      chat.dropTake(s.run, "k", NOW);
      if (!settleFirst) chat.settleTake(s.run, "k", ["m1"]);
      expect(s.left()).toEqual(["m1"]);
      expect(chat.openTakes(s.sessions, NOW)).toMatchObject([{ token: "k", at: NOW }]);
      expect(chat.beginTake(s.run, "k", NOW)).toBe("gave up");
      chat.forgetTake(s.run, "k");
      expect(chat.openTakes(s.sessions, NOW)).toEqual([]);
    }
  });

  it("is asked about once nobody can be waiting for it, though the hand never said so", () => {
    const s = inTurn();
    chat.beginTake(s.run, "k", NOW);
    expect(chat.openTakes(s.sessions, NOW + 5_000)).toEqual([]);
    expect(chat.openTakes(s.sessions, NOW + 10_000)).toHaveLength(1);
  });
});

describe("a launch told by its pid, as its program has no socket", () => {
  const at = (/** @type {any} */ s, /** @type {number} */ pid) =>
    chat.bindRun(s.run, { conversation: "talk-1", transcript: "/logs/talk-1", socket: null, pid }, "", s.env);

  it("is the same one at every event; another pid is the process started again, which takes mail", () => {
    const s = scout();
    expect(at(s, 41)).toBe(true);
    chat.openTurn(s.run, "t1", NOW);
    s.take("k", "m1");
    expect(at(s, 41)).toBe(true);
    expect(s.file()).toMatchObject({ turn: { id: "t1" }, claimed: [{ id: "m1" }], left: [], pid: 41 });
    expect(s.close()).toBe("wait");
    expect(at(s, 42)).toBe(true);
    expect(s.file()).toMatchObject({ turn: null, claimed: [], left: ["m1"], closing: null, pid: 42 });
    expect(chat.beginTake(s.run, "k2", NOW)).toBe("ok");
  });

  it("waits an hour for a text its program has, and a minute for a hand to come back; its turn's end and its own leave it at once", () => {
    const held = () => {
      const s = scout();
      at(s, 41);
      chat.openTurn(s.run, "t1", NOW);
      chat.beginTake(s.run, "k", NOW);
      chat.settleTake(s.run, "k", ["m1"], NOW);
      chat.holdTake(s.run, "k", NOW);
      return s;
    };
    const s = held();
    expect(s.left({ now: NOW + chat.HAND_GONE_MS })).toEqual([]);
    expect(s.left({ now: NOW + chat.HELD_MS + chat.HAND_BACK_MS - 1 })).toEqual([]);
    expect(s.left({ now: NOW + chat.HELD_MS + chat.HAND_BACK_MS })).toEqual(["m1"]);
    const ended = held();
    chat.endTurnOf(ended.run, "t1", { answered: [], left: ["k"] });
    expect(ended.left()).toEqual(["m1"]);
    expect(held().left({ live: () => false })).toEqual(["m1"]);
  });

  it("hears an earlier turn's end late, which touches neither the open turn nor its message", () => {
    const s = scout();
    at(s, 41);
    chat.openTurn(s.run, "t2", NOW);
    s.take("k1", "m1");
    s.take("k2", "m2");
    chat.endTurnOf(s.run, "t1", { answered: ["k1"], left: [] });
    expect(s.file()).toMatchObject({ turn: { id: "t2" }, claimed: [{ id: "m2" }], left: [] });
    chat.endTurnOf(s.run, "t2", { answered: ["k2"], left: [] });
    expect(s.file()).toMatchObject({ turn: null, claimed: [], left: [] });
  });
});

it("a run file whose program's own can't go first stays, and is tried again", () => {
  const s = scout();
  const gone = { live: () => false };
  expect(
    s.left({
      ...gone,
      discard: () => {
        throw new Error("the folder is closed");
      },
    }),
  ).toEqual([]);
  expect(s.file()).not.toBeNull();
  s.left(gone);
  expect(s.file()).toBeNull();
});

describe("closing a run", () => {
  it("is over for the process started again on the conversation, not for a /clear in the same one", () => {
    const s = inTurn();
    s.close();
    s.bind("talk-2");
    expect(s.take("k1", "m1")).toBe("closing");
    s.bind("talk-2", "/s/2.sock");
    expect(s.take("k2", "m2")).toBe("ok");
    expect(s.close(4 * MINUTE)).toBe("wait");
  });

  it("is clear with no message, and waits for the turn that holds one, or for a take begun before it", () => {
    expect(closeRun(join(testTempDir("no-run"), ".sessions"), "scout")).toBe("clear");
    expect(inTurn().close()).toBe("clear");
    const s = inTurn();
    chat.beginTake(s.run, "k", NOW);
    expect(s.close()).toBe("wait");
    expect(s.take("k2", "m2")).toBe("closing");
    chat.settleTake(s.run, "k", ["m1"]);
    chat.gaveTake(s.run, "k");
    expect(s.close()).toBe("wait");
    expect(closeDue(s.sessions, "scout", NOW)).toBe(false);
    chat.endTurn(s.run);
    // Put off, whether or not its turn is over by the time it is asked.
    expect(endsWaiting(s.sessions, NOW)).toEqual(["scout"]);
    expect(endsWaiting(s.sessions, NOW + 1)).toEqual([]);
    expect(s.close()).toBe("clear");
    expect(endsWaiting(s.sessions, NOW)).toEqual([]);
    expect(closeDue(s.sessions, "scout", NOW)).toBe(true);
  });

  it("is late after 3 minutes, and no later ask waits again, though mail is taken again after 5", () => {
    const s = inTurn();
    s.take("k", "m1");
    expect(s.close()).toBe("wait");
    expect(s.close(3 * MINUTE - 1)).toBe("wait");
    for (const minutes of [3, 6, 20]) expect(s.close(minutes * MINUTE)).toBe("late");
    expect(closeDue(s.sessions, "scout", NOW + 3 * MINUTE)).toBe(true);
    expect(chat.beginTake(s.run, "k2", NOW + 4 * MINUTE)).toBe("closing");
    expect(chat.beginTake(s.run, "k2", NOW + 5 * MINUTE)).toBe("ok");
    expect(s.close(61 * MINUTE)).toBe("wait");
  });

  it("asked for one process leaves another under its name alone, its own launch resumed too", () => {
    const s = inTurn();
    s.take("k", "m1");
    expect(closeRun(s.sessions, "scout", NOW, "launch-0.1")).toBe("clear");
    expect(closeRun(s.sessions, "scout", NOW, "launch-1.1")).toBe("clear");
    expect(s.file()?.closing).toBeNull();
    expect(endWaits(s.sessions, "scout", "launch-1.1")).toBe(false);
    expect(s.file()?.closing).toBeNull();
    const own = chat.processIdOf(/** @type {any} */ (readRecord(s.sessions, "scout")));
    expect(closeRun(s.sessions, "scout", NOW, own)).toBe("wait");
  });

  it("takes mail again once its session goes on after all, asked for its own process", () => {
    const s = inTurn();
    s.take("k", "m1");
    expect(s.close()).toBe("wait");
    reopenRun(s.sessions, "scout", "launch-0.1");
    expect(s.file()?.closing).toBe(NOW);
    reopenRun(s.sessions, "scout", chat.processIdOf(/** @type {any} */ (readRecord(s.sessions, "scout"))));
    expect(s.file()).toMatchObject({ closing: null, waited: null });
    expect(s.take("k2", "m2")).toBe("ok");
  });

  it.each([
    ["closeRun", null],
    ["reopenRun", NOW],
  ])("leaves alone a process that took over while %s waited for the lock", async (fn, closing) => {
    const s = inTurn();
    s.take("k", "m1");
    if (closing) s.close();
    const asked = join(testTempDir("chat-close"), "asked");
    const script = `
      const [module, run, asked, fn] = process.argv.slice(1);
      import(module).then((m) => {
        const r = JSON.parse(run);
        require("node:fs").writeFileSync(asked, "");
        console.log(m[fn](r.sessions, r.name));
      });`;
    const args = ["-e", script, join(import.meta.dirname, "chat-close.ts"), JSON.stringify(s.run), asked, fn];
    const pause = (/** @type {number} */ ms) =>
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    let out = "";
    const done = withLock(
      join(dirname(s.sessions), chat.CHAT_FOLDER, "scout", "lock"),
      () => {
        const child = spawnGroup(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
        child.stdout?.on("data", (d) => (out += d));
        const limit = Date.now() + scaledWait(10_000);
        while (!existsSync(asked) && Date.now() < limit) pause(20);
        // Past its read of the record, at the lock.
        pause(500);
        s.write({ pid: process.ppid });
        return new Promise((ended) => child.on("close", ended));
      },
      { what: "the test", waitMs: 1_000 },
    );
    await done;
    expect(existsSync(asked)).toBe(true);
    expect(out).toBe(fn === "closeRun" ? "clear\n" : "undefined\n");
    expect(s.file()?.closing).toBe(closing);
  });

  it("is clear for a session that is over", () => {
    const s = inTurn();
    s.take("k", "m1");
    s.write({ ended: new Date(NOW).toISOString() });
    expect(s.close()).toBe("clear");
  });

  it("raced by a take from another process never has both win", () => {
    const modules = ["chat-run.ts", "chat-close.ts"].map((f) => join(import.meta.dirname, f)).join();
    const script = `
      const [modules, run, what] = process.argv.slice(1);
      Promise.all(modules.split(",").map((m) => import(m))).then(([m, closing]) => {
        const r = JSON.parse(run);
        while (Date.now() % 1000 > 20) ;
        console.log(what === "take" ? m.beginTake(r, "k") : closing.closeRun(r.sessions, r.name));
      });`;
    for (let i = 0; i < 3; i++) {
      const s = inTurn();
      const line = ["take", "close"]
        .map((what) => `"$0" -e "$1" "$2" "$3" ${what} > "$4/${what}" &`)
        .join("\n");
      const out = testTempDir("chat-race");
      const args = ["-c", `${line}\nwait`, process.execPath, script, modules, JSON.stringify(s.run), out];
      const r = runGroup("bash", args, { encoding: "utf8", env: childEnv({ PATH: process.env.PATH }) });
      expect(r.stderr).toBe("");
      const said = runGroup("cat", [join(out, "take"), join(out, "close")], { encoding: "utf8" });
      expect(["ok\nwait\n", "closing\nclear\n"]).toContain(said.stdout);
    }
  });
});

describe("a message claimed", () => {
  it("whose text never went out is left once its hand must be gone, in a session that goes on", () => {
    const s = inTurn();
    chat.beginTake(s.run, "k1", NOW);
    chat.settleTake(s.run, "k1", ["lost"], NOW);
    s.take("k2", "given");
    expect(s.left({ now: NOW + chat.HAND_GONE_MS - 1 })).toEqual([]);
    expect(s.left({ now: NOW + chat.HAND_GONE_MS })).toEqual(["lost"]);
    chat.endTurn(s.run);
    expect(s.left()).toEqual(["lost"]);
  });

  it("is held and left whatever its id says", () => {
    const s = inTurn();
    s.take("k", "__proto__");
    expect(s.close()).toBe("wait");
    chat.cutTurn(s.run);
    expect(s.left()).toEqual(["__proto__"]);
  });
});

it("takes no mail in a session that signed off", () => {
  const s = scout();
  s.write({ bye: new Date(NOW).toISOString() });
  expect(chat.closedToMail(s.sessions, "scout", /** @type {any} */ (readRecord(s.sessions, "scout")))).toBe(
    "signed off",
  );
});

it("keeps what the hook's shell reads beside the file: bound, and on an open question", () => {
  const s = scout();
  const has = (/** @type {string} */ ext) =>
    existsSync(join(dirname(s.sessions), chat.CHAT_FOLDER, "scout", `launch-1.${ext}`));
  expect(has("bound")).toBe(false);
  s.bind();
  chat.asks(s.run, "call-1", NOW);
  expect([has("bound"), has("asking")]).toEqual([true, true]);
  chat.inTurn(s.run, "t1", "call-2", NOW);
  expect(has("asking")).toBe(true);
  chat.inTurn(s.run, "t1", "call-1", NOW);
  expect(has("asking")).toBe(false);
  chat.continueTurn(s.run);
  chat.continueTurn(s.run);
  expect(chat.stopsOf(s.run)).toBe(2);
  chat.endTurn(s.run);
  expect(chat.stopsOf(s.run)).toBe(0);
});
