// Phone chat in a Codex session (codex-chat.ts): beside a stand-in for the courier on the real socket, over the real
// driver and companion on the fake app-server, killed at each step of a hand-over; and, its driver played by the test,
// its waits. The session and its messages are fictional.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { listenCourier } from "../messaging/courier-socket.ts";
import {
  NAME,
  THREAD,
  completed,
  endSessions,
  said,
  startSession,
  wait,
} from "../test-support/codex-session-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import * as chat from "./chat-run.ts";
import { UNSURE_MS, codexChat } from "./codex-chat.ts";

const CASE = { timeout: scaledWait(60_000) };
const ENDS = [{ on: "turn/start", send: [completed("turn-1")] }];
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

afterEach(endSessions);

/** The courier of ENV's machine for RUN alone: `send` puts a message in wait, and an ask takes all that waits. */
async function courierFor(/** @type {chat.Run} */ run, /** @type {any} */ env) {
  const flag = chat.mailFlag(run.sessions, run.name);
  /** @type {{ id: string, text: string }[]} */
  const waiting = [];
  const server = await listenCourier(
    async (/** @type {any} */ request) => {
      const messages = waiting.splice(0);
      rmSync(flag, { force: true });
      chat.settleTake(
        run,
        request.token,
        messages.map((m) => m.id),
      );
      return { messages, word: "user" };
    },
    { env, log: () => {} },
  );
  onTestFinished(server.close);
  return {
    waiting,
    send(/** @type {string} */ id) {
      waiting.push({ id, text: `message ${id}` });
      writeFileSync(flag, "");
    },
  };
}

/** A Codex session that takes phone chat, its courier up. */
async function phoned(/** @type {any} */ opts = {}) {
  const s = startSession(opts);
  const launch = String(s.env.RISA_SESSION_ID);
  const run = { sessions: s.sessions, name: NAME, launch };
  chat.reserveRun(run, { program: "codex" });
  const courier = await courierFor(run, childEnv({ ...s.env }));
  s.writeRecord({ launchId: launch, chat: 1 });
  const file = () => chat.readRun(run);
  const lines = () =>
    readFileSync(join(s.sessions, ".headless", `${NAME}.codex.chat-${launch}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return {
    ...s,
    ...courier,
    file,
    /** How often the text of message ID was given to the thread, and is in it. */
    given: (/** @type {string} */ id) =>
      [...s.texts("turn/steer"), ...s.texts("turn/start")].filter((t) => t.includes(`message ${id}`)).length,
    entered: (/** @type {string} */ id) => lines().filter((l) => l.text.includes(`message ${id}`)).length,
    left: (/** @type {boolean} */ live = true) => chat.leftOf(s.sessions, NAME, { live: () => live }),
    claimed: () => file()?.claimed.map((c) => c.id) ?? [],
  };
}

describe("a phone message to a Codex session", CASE, () => {
  it("goes into the running turn, which holds it until its end; mail beside it goes its own way", async () => {
    const s = await phoned();
    s.send("m1");
    const { id } = s.mail("the lander is waiting");
    await wait(() => s.entered("m1") === 1 && s.message(id).shownTo, "both in the thread");
    expect(s.claimed()).toEqual(["m1"]);
    expect(chat.isClosing(/** @type {any} */ (s.file()))).toBe(false);
    s.cue([{ on: "turn/steer", send: [said("turn-1", "a1", "very hot"), completed("turn-1")] }]);
    s.send("m2");
    await wait(() => s.file()?.turn === null, "the turn's end");
    expect([s.claimed(), s.left()]).toEqual([[], []]);
    expect([s.given("m1"), s.given("m2")]).toEqual([1, 1]);
    expect(s.file()?.stops).toMatchObject([{ id: `${THREAD}/turn-1/a1`, turn: "turn-1" }]);
    expect(s.texts("turn/steer").filter((t) => t.includes("the lander"))).toHaveLength(1);
  });

  it("starts a turn on an idle thread", async () => {
    const s = await phoned({ cues: ENDS });
    await s.idle();
    s.cue([{ on: "turn/start", send: [completed("turn-2")] }]);
    s.send("m1");
    await wait(() => s.entered("m1") === 1 && !s.file()?.turn && !s.claimed().length, "its turn's end");
    expect([s.given("m1"), s.left()]).toEqual([1, []]);
  });

  it("refused at a turn's end goes into the next, and isn't left by the end of the one before", async () => {
    const s = await phoned({
      cues: [
        {
          on: "turn/steer",
          before: [completed("turn-1")],
          error: { code: -32600, message: "no active turn to steer" },
        },
      ],
    });
    s.send("m1");
    await wait(() => s.entered("m1") === 1, "it in the next turn");
    await wait(() => s.file()?.turn?.id === "turn-2", "that turn open");
    expect([s.claimed(), s.left()]).toEqual([["m1"], []]);
    expect(s.texts("turn/start")).toHaveLength(2);
  });

  it("refused before the end of the turn before is told isn't left by that end either", async () => {
    const s = await phoned();
    await wait(() => s.file()?.turn?.id === "turn-1", "the prompt's turn");
    s.cue([
      { on: "turn/steer", error: { code: -32600, message: "no active turn to steer" } },
      { on: "turn/start", send: [completed("turn-1")] },
    ]);
    s.send("m1");
    await wait(() => s.entered("m1") === 1 && s.file()?.turn?.id === "turn-2", "it in the next turn");
    await sleep(300);
    expect([s.claimed(), s.left(), s.given("m1")]).toEqual([["m1"], [], 2]);
  });

  it("in a turn that is cut off is left, though it was in the conversation", async () => {
    const s = await phoned({ cues: [{ on: "turn/steer", send: [completed("turn-1", "interrupted")] }] });
    s.send("m1");
    await wait(() => s.left().length > 0, "it left");
    expect([s.left(), s.entered("m1"), s.given("m1")]).toEqual([["m1"], 1, 1]);
  });

  it.each([
    ["its driver is killed", [{ on: "turn/steer", raw: [] }]],
    ["app-server dies before its answer", [{ on: "turn/steer", exit: 5 }]],
  ])("is left, and not given again, when %s", async (how, cues) => {
    const s = await phoned({ cues });
    s.send("m1");
    await wait(() => s.given("m1") === 1, "it given");
    if (how.includes("driver")) process.kill(-s.pid, "SIGKILL");
    await wait(s.gone, "the driver's end");
    expect(s.left(false)).toEqual(["m1"]);
    expect(s.given("m1")).toBe(1);
  });
});

describe("a companion killed while it hands a phone message over", CASE, () => {
  // The real companion, which kills itself once: just before, or just after, it says STEP of a phone message.
  const DYING = `
import { existsSync, writeFileSync, writeSync } from "node:fs";
const [module, mark, step, when, ...args] = process.argv.slice(1);
const { main } = await import(module);
main(["--cli", "codex", ...args], (s) => {
  const die = s.say === step && !existsSync(mark);
  if (die) writeFileSync(mark, "");
  if (die && when === "before") process.kill(process.pid, "SIGKILL");
  writeSync(1, JSON.stringify(s) + "\\n");
  if (die) process.kill(process.pid, "SIGKILL");
});
`;
  it.each([
    ["before the take", "hold", "after", 1, []],
    ["with it claimed, its text not handed over", "take", "before", 0, ["m1"]],
    ["with its text handed over", "take", "after", 1, []],
    ["with its text in the conversation, not settled", "settled", "before", 1, []],
  ])("%s, gives it at most once and never drops it unsaid", async (_, step, when, times, left) => {
    const mark = join(testTempDir("cd-"), "died");
    const module = new URL("./codex-companion.ts", import.meta.url).href;
    const s = await phoned({
      companion: [process.execPath, "--input-type=module", "-e", DYING, module, mark, step, when],
    });
    s.send("m1");
    await wait(() => s.logged("companion died").length === 1, "the companion's death");
    await wait(() => (times ? s.entered("m1") === 1 : s.left().length > 0), "what became of it");
    expect(existsSync(mark)).toBe(true);
    // The next one goes its way: the companion started again has dealt with m1 by then.
    s.send("m2");
    await wait(() => s.entered("m2") === 1, "the next message");
    expect([s.given("m1"), s.entered("m1"), s.left()]).toEqual([times, times, left]);
  });
});

describe("its waits, the driver played by the test", CASE, () => {
  /** Phone chat of a driver whose thread runs turn-1, `told` what it says. HELLO: over its own. */
  async function played(/** @type {any} */ hello = {}, /** @type {any} */ before = () => {}, mine = true) {
    const root = testTempDir("codex-chat");
    const run = { sessions: join(root, ".loops", ".sessions"), name: NAME, launch: "launch-1" };
    const env = childEnv({
      HOME: root,
      RISA_SESSIONS_DIR: run.sessions,
      RISA_SESSION_NAME: NAME,
      RISA_SESSION_ID: run.launch,
      RISA_SESSION_PID: "",
    });
    chat.reserveRun(run, { program: "codex" });
    const courier = await courierFor(run, env);
    before(run);
    const time = { ahead: 0 };
    /** @type {any[]} */
    const told = [];
    const c = codexChat({
      hello: {
        tell: "hello",
        session: NAME,
        pid: 41,
        startedMs: 0,
        idle: false,
        due: false,
        texts: [],
        thread: THREAD,
        turnId: "turn-1",
        chatFile: join(root, "chat.jsonl"),
        ...hello,
      },
      env,
      cli: "codex",
      mine: () => mine,
      say: (s) => told.push(s),
      log: () => {},
      pollMs: 20,
      now: () => Date.now() + time.ahead,
    });
    onTestFinished(() => c.end());
    const of = (/** @type {string} */ kind) => told.filter((s) => s.say === kind);
    return {
      ...courier,
      c,
      run,
      of,
      time,
      own: (/** @type {boolean} */ is) => (mine = is),
      file: () => /** @type {chat.RunFile} */ (chat.readRun(run)),
      /** The next text handed over: its token. */
      taken: async (/** @type {number} */ n) => {
        await wait(() => of("take").length === n, `text ${n} handed over`);
        return of("take")[n - 1].id;
      },
      end: (/** @type {string} */ turnId, texts = [], /** @type {any} */ over = {}) =>
        c.turnEnd({ tell: "turn-end", turnId, status: "completed", texts, last: null, ...over }),
    };
  }

  it("a text taken is waited for past the 10 seconds of a hand, no other one meanwhile, and given once it enters", async () => {
    const p = await played();
    p.send("m1");
    const token = await p.taken(1);
    p.c.heard(token, "taken");
    p.send("m2");
    p.time.ahead = 30 * 60_000;
    await sleep(200);
    expect(p.of("take")).toHaveLength(1);
    // One time of its handing over, for the driver, the run file and this wait.
    expect(p.of("take")[0].at).toBe(p.file().claimed[0]?.held);
    expect(p.of("take")[0]).toMatchObject({ once: true, text: expect.stringContaining("message m1") });
    expect(chat.leftOf(p.run.sessions, NAME, { live: () => true, now: Date.now() + 30_000 })).toEqual([]);
    p.c.heard(token, "entered");
    await p.taken(2);
    expect(p.file().left).toEqual([]);
  });

  it.each([
    ["taken", chat.HELD_MS],
    ["unsure", UNSURE_MS],
  ])("a text %s that never enters is left past its wait, and the next is taken", async (was, ms) => {
    const p = await played();
    p.send("m1");
    const token = await p.taken(1);
    p.c.heard(token, /** @type {any} */ (was));
    p.send("m2");
    p.time.ahead = ms - 10_000;
    await sleep(200);
    expect(p.file().left).toEqual([]);
    p.time.ahead = ms + 1_000;
    await p.taken(2);
    expect(p.file().left).toEqual(["m1"]);
    expect(p.of("settled").map((s) => s.id)).toContain(token);
  });

  it.each([
    ["taken", chat.HELD_MS],
    ["unsure", UNSURE_MS],
  ])("a companion started again waits for a text %s only as long as is left", async (state, ms) => {
    const at = Date.now() - ms + 60_000 * (ms > 60_000 ? 1 : 0.5);
    // Codex's answer may come long after it was handed over: a wait for a text taken runs since then.
    const text = {
      id: "k1",
      note: { chat: "k1" },
      state,
      since: at,
      at: state === "taken" ? Date.now() : at,
    };
    const p = await played({ texts: [text] }, (/** @type {chat.Run} */ run) => {
      chat.bindRun(run, { conversation: THREAD, transcript: "/chat.jsonl", socket: null, pid: 41 }, "", {});
      chat.openTurn(run, "turn-1");
      chat.beginTake(run, "k1");
      chat.settleTake(run, "k1", ["m1"]);
      chat.holdTake(run, "k1", state === "taken" ? at : Date.now());
    });
    p.send("m2");
    await sleep(200);
    expect(p.file().left).toEqual([]);
    p.time.ahead = 61_000;
    await p.taken(1);
    expect(p.file().left).toEqual(["m1"]);
  });

  it("a text Codex has said it has, its line still to be written, isn't left as its wait ends", async () => {
    const p = await played();
    p.send("m1");
    const token = await p.taken(1);
    p.c.heard(token, "unsure");
    p.time.ahead = UNSURE_MS - 1_000;
    p.c.heard(token, "confirmed");
    p.time.ahead = UNSURE_MS + 1_000;
    await sleep(200);
    expect(p.of("settled")).toEqual([]);
    p.c.heard(token, "entered");
    p.end("turn-1", [{ id: token, entered: true }]);
    await wait(() => p.of("ended").length === 1, "the turn's end");
    expect(p.file()).toMatchObject({ left: [], claimed: [] });
  });

  it("a text confirmed while no companion ran isn't left by a look before the next one hears of it", async () => {
    const at = Date.now() - chat.HELD_MS - 500;
    const text = { id: "k1", note: { chat: "k1" }, state: "confirmed", since: at, at: Date.now() - 1_000 };
    const looked = (/** @type {chat.Run} */ run) => chat.leftOf(run.sessions, NAME, { live: () => true });
    const p = await played({ texts: [text] }, (/** @type {chat.Run} */ run) => {
      chat.bindRun(run, { conversation: THREAD, transcript: "/chat.jsonl", socket: null, pid: 41 }, "", {});
      chat.openTurn(run, "turn-1");
      chat.beginTake(run, "k1");
      chat.settleTake(run, "k1", ["m1"]);
      chat.holdTake(run, "k1", at);
      expect(looked(run)).toEqual([]);
    });
    await wait(() => p.file().claimed[0]?.held === text.at, "its word taken in");
    p.c.heard("k1", "entered");
    p.end("turn-1", [{ id: "k1", entered: true }]);
    await wait(() => p.of("ended").length === 1, "the turn's end");
    expect([looked(p.run), p.file().claimed]).toEqual([[], []]);
  });

  it("an unsure text that never entered is left at its turn's end", async () => {
    const p = await played();
    p.send("m1");
    const token = await p.taken(1);
    p.c.heard(token, "unsure");
    p.end("turn-1", [{ id: token, entered: false }]);
    await wait(() => p.of("ended").length === 1, "the end dealt with");
    expect(p.file()).toMatchObject({ left: ["m1"], claimed: [], turn: null });
  });

  it("each message is settled by its own turn, though the ends of turns were told late, and twice", async () => {
    // A companion before this one gave k1 to turn-1 and k2 to turn-2, which runs.
    const p = await played(
      { turnId: "turn-2", texts: [{ id: "k2", note: { chat: "k2" }, state: "entered" }] },
      (/** @type {chat.Run} */ run) => {
        const bound = { conversation: THREAD, transcript: "/chat.jsonl", socket: null, pid: 41 };
        chat.bindRun(run, bound, "", {});
        chat.openTurn(run, "turn-1");
        for (const [token, id] of [
          ["k1", "m1"],
          ["k2", "m2"],
        ]) {
          chat.beginTake(run, String(token));
          chat.settleTake(run, String(token), [String(id)]);
          chat.holdTake(run, String(token));
        }
      },
    );
    const last = { id: `${THREAD}/turn-1/a1`, said: "a-hash" };
    p.end("turn-1", [{ id: "k1", entered: true }], { last });
    p.end("turn-1", [{ id: "k1", entered: true }], { last });
    await wait(() => p.of("ended").length === 2 && p.file().turn, "the running turn open");
    expect(p.file()).toMatchObject({ turn: { id: "turn-2" }, claimed: [{ id: "m2" }], left: [] });
    expect(p.file().stops).toHaveLength(1);
    // A short turn's start may be told after its end.
    p.end("turn-2", [{ id: "k2", entered: true }]);
    p.c.turnStart("turn-2");
    p.c.unsaved({ tell: "unsaved", turnId: "turn-2", id: `${THREAD}/turn-2/a1`, said: "b-hash", at: 0 });
    await wait(() => p.of("noted").length === 1, "the lost answer noted");
    expect(p.file()).toMatchObject({ turn: null, claimed: [], left: [] });
    expect(p.file().stops).toHaveLength(2);
  });

  it("binds, and deals with a turn's end, only once the record names its driver", async () => {
    const p = await played({ turnId: null }, undefined, false);
    p.send("m1");
    p.end("turn-1");
    await sleep(200);
    expect([p.file().conversation, p.of("ended"), p.of("take")]).toEqual([null, [], []]);
    p.own(true);
    await p.taken(1);
    expect(p.file()).toMatchObject({ conversation: THREAD, pid: 41, program: "codex" });
    expect(p.of("ended")).toHaveLength(1);
  });

  it("is off for a driver of an older release, whose turns' ends are done with at once", async () => {
    const p = await played({ thread: undefined, chatFile: undefined });
    p.send("m1");
    p.end("turn-1");
    await sleep(200);
    expect([p.file().conversation, p.of("take").length, p.of("ended").length]).toEqual([null, 0, 1]);
  });
});
