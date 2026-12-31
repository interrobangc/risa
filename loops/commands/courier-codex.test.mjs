// Phone chat with a Codex session, whole: the phone's message on the hub, this machine's courier (`courier-facts.ts`), the session's real
// driver and companion on the fake app-server, and its replies back on the hub. All of it is fictional.
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { png } from "../messaging/console-fixture.ts";
import { takeMark } from "../messaging/door.ts";
import { closeRun } from "../sessions/chat-close.ts";
import { noteStop } from "../sessions/chat-logs.ts";
import * as chat from "../sessions/chat-run.ts";
import { writeRecord } from "../sessions/door.ts";
import {
  NAME,
  completed,
  endSessions,
  said,
  startSession,
  wait,
} from "../test-support/codex-session-fixture.ts";
import { OPS } from "../store/hub-ops.ts";
import { db, machine, soon, stateOf, useCourierHub } from "../test-support/courier-fixture.ts";
import { logOf, rowsOf } from "../test-support/talk-fixture.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

useCourierHub();
afterEach(endSessions);

const CASE = { timeout: scaledWait(60_000) };
const ENV = ["HOME", "RISA_MACHINE_CONFIG", "RISA_MACHINE_NAME", "RISA_CONSOLE_DIR"];

let threads = 0;

/**
 * M's Codex session, recorded as its launch would be, on a thread of its own, as the hub gives a conversation one
 * session. ENDS: its prompt's turn ends at once; FIRST: other cues for it.
 */
function codex(
  /** @type {any} */ m,
  ends = false,
  /** @type {(thread: string) => object[]} */ first = () => [],
) {
  const thread = `thread-${m.project}-${++threads}`;
  const env = {
    ...Object.fromEntries(ENV.map((k) => [k, String(m.env[k])])),
    FAKE_THREAD_ID: thread,
  };
  const over = (/** @type {string} */ turn) => completed(turn, "completed", thread);
  const cues = ends ? [{ on: "turn/start", send: [over("turn-1")] }] : first(thread);
  const s = startSession({ main: join(m.home, "bakery"), cues, env });
  const launch = String(s.env.RISA_SESSION_ID);
  const started = new Date().toISOString();
  s.writeRecord({ launchId: launch, sessionId: thread, chat: 1, started });
  const run = { sessions: s.sessions, name: NAME, launch };
  const talk = join(s.sessions, ".headless", `${NAME}.codex.chat-${launch}.jsonl`);
  return {
    ...s,
    run,
    talk,
    thread,
    /** Its next WORD brings ANSWERS, each an item of TURN, and then the turn's end. */
    answers: (/** @type {string} */ word, /** @type {string} */ turn, /** @type {string[]} */ ...texts) =>
      s.cue([{ on: word, send: [...texts.map((t, i) => said(turn, `a${i + 1}`, t, thread)), over(turn)] }]),
    file: () => chat.readRun(run),
    lines: () =>
      readFileSync(talk, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    given: (/** @type {string} */ text) =>
      [...s.texts("turn/steer"), ...s.texts("turn/start")].filter((t) => t.includes(text)).length,
  };
}
const rolesOf = async (/** @type {any} */ m) =>
  (await rowsOf(m)).map((/** @type {any} */ r) => [r.role, r.text]);

describe("a phone message to a Codex session", CASE, () => {
  it.each(["idle", "busy"])(
    "%s is one text there, seen, and its reply on the hub in 2 seconds, once",
    async (how) => {
      const m = await machine();
      const idle = how === "idle";
      const s = codex(m, idle);
      if (idle) await s.idle();
      const turn = idle ? "turn-2" : "turn-1";
      s.answers(idle ? "turn/start" : "turn/steer", turn, "very hot");
      await m.start();
      const id = await m.send("is the oven hot?", { to: NAME });
      await soon(async () => (await stateOf(id)).seenAt).toBeTruthy();
      await soon(() => rolesOf(m)).toEqual([
        ["mail", id],
        ["assistant", "very hot"],
      ]);
      const [, reply] = await rowsOf(m);
      expect(new Date(reply.added_at).getTime() - Date.parse(s.lines()[1].at)).toBeLessThan(2_000);
      expect(s.given("is the oven hot?")).toBe(1);
      // Its turn's end settles it: nothing is told as unanswered, and no answer as missing.
      await wait(() => !s.file()?.turn && !s.file()?.claimed.length, "the turn's end");
      expect([(await stateOf(id)).unansweredAt, s.file()?.left]).toEqual([null, []]);
    },
  );

  it("with a picture names a file that holds it", async () => {
    const m = await machine();
    const s = codex(m, true);
    await s.idle();
    await m.start();
    const id = await m.sendPictures([png("a loaf")], { text: "is it burnt?", to: NAME });
    await soon(async () => (await stateOf(id)).seenAt).toBeTruthy();
    const given = s.texts("turn/start").find((/** @type {string} */ t) => t.includes("is it burnt?"));
    const [path] = /\/\S+\.png/.exec(given) ?? [];
    expect(readFileSync(String(path))).toEqual(png("a loaf"));
  });

  it("while it is being replaced holds its end, and the next one is its successor's", async () => {
    const m = await machine();
    const s = codex(m);
    let ahead = 0;
    await m.start({ now: () => Date.now() + ahead });
    const first = await m.send("is the oven hot?", { to: NAME });
    await soon(async () => (await stateOf(first)).seenAt).toBeTruthy();
    writeRecord(s.sessions, NAME, { rotating: true });
    expect(closeRun(s.sessions, NAME)).toBe("wait");
    const late = await m.send("and the bread?", { to: NAME });
    s.answers("turn/steer", "turn-1", "very hot");
    s.send("finish up");
    await wait(() => closeRun(s.sessions, NAME) === "clear", "its turn over");
    expect(s.stop().ok).toBe(true);
    writeRecord(s.sessions, NAME, { ended: new Date().toISOString(), rotating: undefined });
    expect((await stateOf(late)).state).toBe("queued");
    const next = codex(m);
    await soon(async () => (await stateOf(late)).seenAt).toBeTruthy();
    expect([s.given("and the bread?"), next.given("and the bread?")]).toEqual([0, 1]);
    expect(await stateOf(first)).toMatchObject({ run: s.run.launch, unansweredAt: null });
    expect(await stateOf(late)).toMatchObject({ run: next.run.launch });
    // Published, and its session over: neither of its files is needed, once its last answer has had its time.
    ahead = 60_000;
    await soon(() => [s.file(), existsSync(s.talk)]).toEqual([null, false]);
  });
});

it(
  "a reply of a launch whose first turn never got its answer is on the hub in 2 seconds, with no companion up",
  CASE,
  async () => {
    const m = await machine();
    // The courier's own look is far off: the publisher finds it.
    await m.start({ passMs: 60_000 });
    const s = codex(m, false, (thread) => [
      { on: "turn/start", before: [said("turn-1", "a1", "ready", thread)], raw: [] },
    ]);
    chat.reserveRun(s.run, { program: "codex" });
    await soon(() => rolesOf(m)).toEqual([["assistant", "ready"]]);
    const [reply] = await rowsOf(m);
    expect(new Date(reply.added_at).getTime() - Date.parse(s.lines()[0].at)).toBeLessThan(2_000);
    expect(s.logged("turn started")).toEqual([]);
    expect(s.file()).toMatchObject({ conversation: s.thread, transcript: s.talk, pid: s.pid });
  },
);

it(
  "an answer that couldn't be saved, a turn's last or an earlier one, is told as missing, once",
  CASE,
  async () => {
    const m = await machine();
    const s = codex(m);
    let ahead = 0;
    await m.start({ now: () => Date.now() + ahead });
    await soon(() => s.file()?.conversation).toBe(s.thread);
    chmodSync(s.talk, 0o444);
    s.answers("turn/steer", "turn-1", "one moment", "very hot");
    s.send("is it hot?");
    await wait(() => s.file()?.stops?.length === 2, "both noted");
    await wait(() => s.logged("message not saved").length === 2, "both given up");
    chmodSync(s.talk, 0o644);
    ahead = 60_000;
    await soon(() => rolesOf(m)).toEqual([
      ["uncaptured", null],
      ["uncaptured", null],
    ]);
    await soon(() => s.file()?.stops?.every((x) => x.entry === null)).toBe(true);
    expect(await rowsOf(m)).toHaveLength(2);
  },
);

describe("a Codex launch that is over", CASE, () => {
  const line = (/** @type {string} */ item, /** @type {string} */ text, over = {}) => ({
    thread: "th-1",
    turn: "t1",
    item,
    client: null,
    role: "assistant",
    text,
    at: new Date().toISOString(),
    ...over,
  });
  /** M's launch of NAME with LINES in its conversation file. */
  const launched = (/** @type {any} */ m, pid = 41, ...lines) => {
    const run = { sessions: m.sessions, name: "scout", launch: "codex-1" };
    const conversation = `th-${m.project}`;
    const talk = join(m.home, "scout.codex.chat-codex-1.jsonl");
    writeFileSync(talk, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    // Long ago: a file made just now is a launch's that is starting.
    chat.reserveRun(run, { program: "codex", now: Date.now() - 86_400_000 });
    chat.bindRun(run, { conversation, transcript: talk, socket: null, pid }, "", {});
    return { run, talk, conversation, file: () => chat.readRun(run) };
  };

  it("is read as Codex's though a Claude launch has its name, and its files go; resumed, all it says anew comes", async () => {
    const m = await machine();
    const old = launched(m, 41, line("a1", "one"), line("a2", "two"));
    const transcript = join(m.home, "claude.jsonl");
    writeFileSync(transcript, "");
    const claude = await m.session("scout", { transcript });
    let ahead = 0;
    await m.start({ now: () => Date.now() + ahead });
    await soon(() => rolesOf(m)).toEqual([
      ["assistant", "one"],
      ["assistant", "two"],
    ]);
    ahead = 60_000;
    // Its session is over by now: it was made before the record in its place.
    await soon(() => [old.file(), existsSync(old.talk)]).toEqual([null, false]);
    expect((await logOf(old.conversation)).closed_at).toBeTruthy();
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    await soon(() => claude.file()).toBeNull();
    expect(existsSync(transcript)).toBe(true);
    // Resumed under the same launch, its file made anew and longer than the old one was.
    const before = Number((await logOf(old.conversation)).position);
    writeRecord(m.sessions, "scout", { cli: "codex", launchId: "codex-1", chat: 1, ended: undefined });
    const again = launched(m, 42, line("a3", "three ".repeat(100)), line("a4", "four"));
    expect(statSync(again.talk).size).toBeGreaterThan(before);
    await soon(async () => (await rowsOf(m)).map((/** @type {any} */ r) => r.text.slice(0, 5))).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
  });

  it("whose companion was never up is read by what its driver left: its replies, and one it couldn't write", async () => {
    const m = await machine();
    const run = { sessions: m.sessions, name: "scout", launch: "codex-1" };
    // Neither its record nor a binding: its caller and its driver died in the first turn.
    chat.reserveRun(run, { program: "codex", now: Date.now() - 86_400_000 });
    const file = join(m.sessions, ".headless", "scout.codex.chat-codex-1.jsonl");
    mkdirSync(dirname(file));
    const thread = `th-${m.project}`;
    writeFileSync(file, `${JSON.stringify(line("a1", "one", { thread }))}\n`);
    const at = Date.now() - 60_000;
    const lost = { conversation: thread, turnId: "t1", id: `${thread}/t1/a2`, said: "a-hash", at };
    writeFileSync(`${file}.lost-1`, JSON.stringify(lost));
    await m.start({ now: () => Date.now() + 60_000 });
    await soon(() => rolesOf(m)).toEqual([
      ["assistant", "one"],
      ["uncaptured", null],
    ]);
    await soon(() => [chat.readRun(run), readdirSync(dirname(file))]).toEqual([null, []]);
  });

  it.each([true, false])(
    "whose conversation can't be asked for yet is kept, and told, project on: %s",
    async (on) => {
      const m = await machine({ on });
      const run = { sessions: m.sessions, name: "scout", launch: "codex-1" };
      const { called, lines } = await m.start({ now: () => Date.now() + 60_000 });
      const file = join(m.sessions, ".headless", "scout.codex.chat-codex-1.jsonl");
      mkdirSync(dirname(file));
      writeFileSync(file, `${JSON.stringify(line("a1", "one", { thread: `th-${m.project}` }))}\n`, {
        mode: 0o000,
      });
      chat.reserveRun(run, { program: "codex", now: Date.now() - 86_400_000 });
      const passes = () => called.filter((op) => op === "console.queued").length;
      await soon(passes).toBeGreaterThan(3);
      expect(chat.readRun(run)).not.toBeNull();
      await soon(() => lines.join("\n")).toContain("isn't taken in: EACCES");
      // Told once, not at each pass.
      expect(lines.filter((l) => l.includes("isn't taken in"))).toHaveLength(1);
      chmodSync(file, 0o600);
      if (on) await soon(() => rolesOf(m)).toEqual([["assistant", "one"]]);
      else await soon(() => [chat.readRun(run), existsSync(file)]).toEqual([null, false]);
    },
  );

  it("whose conversation file could never be made has its answer told as missing, once, and is done with", async () => {
    const m = await machine();
    const old = launched(m);
    rmSync(old.talk);
    const answer = { turn: "t1", said: "a-hash", id: "th-1/t1/a1" };
    noteStop(old.run, old.conversation, answer, Date.now() - 60_000);
    await m.session("scout");
    const { lines } = await m.start({ now: () => Date.now() + 60_000 });
    await soon(() => rolesOf(m)).toEqual([["uncaptured", null]]);
    await soon(() => old.file()).toBeNull();
    expect((await logOf(old.conversation)).closed_at).toBeTruthy();
    expect(lines.join()).not.toContain("ENOENT");
  });

  it("in a project switched off goes, and resumed once it is on again it isn't told as all there", async () => {
    const m = await machine();
    const old = launched(m, 41, line("a1", "one"));
    await m.session("scout");
    let ahead = 0;
    await m.start({ now: () => Date.now() + ahead });
    await soon(async () => (await logOf(old.conversation))?.caught_up_at).toBeTruthy();
    await OPS["console.switch"](db, { project: m.project, on: false });
    // It answers a message it had, and ends.
    appendFileSync(old.talk, `${JSON.stringify(line("a2", "said while off"))}\n`);
    await soon(() => [old.file(), existsSync(old.talk)]).toEqual([null, false]);
    await OPS["console.switch"](db, { project: m.project });
    writeRecord(m.sessions, "scout", { cli: "codex", launchId: "codex-1", chat: 1, ended: undefined });
    launched(m, 42, line("a3", "three"));
    await soon(() => rolesOf(m)).toEqual([
      ["assistant", "one"],
      ["assistant", "three"],
    ]);
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    ahead = 60_000;
    await soon(() => old.file()).toBeNull();
    expect(await logOf(old.conversation)).toMatchObject({ caught_up_at: null, closed_at: expect.any(Date) });
  });

  it("in a project not switched on goes with its conversation file at once", async () => {
    const m = await machine({ on: false });
    const old = launched(m, 41, line("a1", `${takeMark("k", ["m1"])} x`));
    await m.session("scout");
    await m.start();
    await soon(() => [old.file(), existsSync(old.talk)]).toEqual([null, false]);
  });
});
