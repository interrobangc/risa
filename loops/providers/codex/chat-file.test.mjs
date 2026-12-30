// The conversation file of a launch (chat-file.ts), written on the real disk: what a fault of it costs.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { completed, start, wait, withCompanion } from "../../test-support/codex-driver-fixture.ts";
import { scaledWait } from "../../test-support/test-limits.mjs";
import { testTempDir } from "../../test-support/test-temp.mjs";
import { saidHash } from "../said.ts";
import { chatFileOf } from "./chat-file.ts";
import { entriesAfter, isWhole } from "./chat-read.ts";
import { wrote } from "./wrote.ts";
import { codexAsideSession, codexChatFile, codexTurnsSession } from "./files.ts";

const CASE = { timeout: scaledWait(40_000) };
const say = (id, text, turnId = "turn-1") => ({
  threadId: "th",
  turnId,
  item: { type: "agentMessage", id, text },
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A launch's file in a folder that `shut` closes to writing. */
function launch() {
  const root = testTempDir("chat-file");
  const dir = join(root, ".headless");
  mkdirSync(dir);
  const file = join(dir, "scout.codex.chat-l1.jsonl");
  const lost = [];
  const kept = [];
  /** What happens as a text's line is in the file. */
  const on = { saved: () => {} };
  const make = (resumed = false) =>
    chatFileOf({
      file,
      resumed,
      log: () => {},
      unsaved: (u) => lost.push(u),
      saved: (id, isIn) => {
        kept.push([id, isIn]);
        on.saved();
      },
    });
  const lines = () => readFileSync(file, "utf8").trimEnd().split("\n");
  const texts = () => lines().map((l) => JSON.parse(l).text);
  const shut = (is) => chmodSync(file, is ? 0o444 : 0o644);
  return { root, dir, file, lost, kept, on, make, lines, texts, shut };
}

it("made for a thread that had begun before says so in its first line, which is no message; one still there doesn't", () => {
  const l = launch();
  l.make().completed(say("a1", "one"));
  l.make(true).completed(say("a2", "two"));
  expect([isWhole(l.file), l.texts()]).toEqual([true, ["one", "two"]]);
  rmSync(l.file);
  // Not to be made at first: the first line comes with the first message.
  chmodSync(l.dir, 0o555);
  const chat = l.make(true);
  chmodSync(l.dir, 0o755);
  chat.completed(say("a3", "three"));
  expect(isWhole(l.file)).toBe(false);
  expect(entriesAfter(l.file).entries.map((e) => [e.role, e.text])).toEqual([["assistant", "three"]]);
  l.make(true).completed(say("a4", "four"));
  expect([isWhole(l.file), l.lines().length]).toEqual([false, 3]);
});

it("is made at the start, and keeps what comes while it can't be written, in order", () => {
  const l = launch();
  const chat = l.make();
  expect(readFileSync(l.file, "utf8")).toBe("");
  chat.completed(say("a1", "one"));
  l.shut(true);
  chat.completed(say("a2", "two"));
  chat.completed(say("a3", "three"));
  vi.advanceTimersByTime(3_000);
  l.shut(false);
  chat.completed(say("a4", "four"));
  vi.advanceTimersByTime(1_000);
  expect(l.texts()).toEqual(["one", "two", "three", "four"]);
  // Told at once, so that a driver killed meanwhile leaves word of them: whoever hears it looks in the file first.
  expect(l.lost.map((u) => u.id)).toEqual(["th/turn-1/a2", "th/turn-1/a3", "th/turn-1/a4"]);
});

it("tries a last time as the 5 seconds are over, but for a process held up long past them", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chat.completed(say("a1", "one"));
  vi.advanceTimersByTime(4_500);
  l.shut(false);
  vi.advanceTimersByTime(600);
  expect(l.texts()).toEqual(["one"]);
  l.shut(true);
  chat.completed(say("a2", "two"));
  l.shut(false);
  vi.setSystemTime(Date.now() + 9_000);
  vi.advanceTimersByTime(1_000);
  chat.completed(say("a3", "three"));
  expect(l.texts()).toEqual(["one", "three"]);
});

it("gives each message its own 5 seconds, not those of the one it waits behind", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chat.completed(say("a1", "one"));
  vi.advanceTimersByTime(250);
  chat.completed(say("a2", "two"));
  vi.advanceTimersByTime(5_050);
  l.shut(false);
  vi.advanceTimersByTime(3_000);
  expect(l.lines()).toEqual([""]);
});

it("writes nothing once its time is up, on a late timer or at the end", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chat.completed(say("a1", "one"));
  l.shut(false);
  // Held up: the timer due after a second comes after 5.5.
  vi.setSystemTime(Date.now() + 4_500);
  vi.advanceTimersByTime(1_000);
  l.shut(true);
  chat.completed(say("a2", "two"));
  l.shut(false);
  vi.setSystemTime(Date.now() + 5_500);
  chat.close();
  expect(l.lines()).toEqual([""]);
});

it.each(["on a later try", "at the end"])(
  "writes no line whose time ran out behind another's, %s",
  (when) => {
    const l = launch();
    const chat = l.make();
    l.shut(true);
    const item = { type: "userMessage", id: "u1", clientId: "c1", content: [{ type: "text", text: "hot?" }] };
    chat.completed({ threadId: "th", turnId: "turn-1", item });
    chat.completed(say("a1", "very hot"));
    l.shut(false);
    // The first line's write was slow.
    l.on.saved = () => vi.setSystemTime(Date.now() + 5_000);
    if (when === "at the end") chat.close();
    else vi.advanceTimersByTime(1_000);
    expect([l.texts(), l.kept]).toEqual([["hot?"], [["c1", true]]]);
    expect(l.lost.map((u) => u.id)).toEqual(["th/turn-1/a1"]);
  },
);

it("leaves word of a lost answer in another folder at once where its own takes none, and takes it along too", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chmodSync(l.dir, 0o500);
  chat.completed(say("a1", "one"));
  expect(wrote.lost(l.file)).toMatchObject([{ id: "th/turn-1/a1", said: saidHash("one") }]);
  expect(wrote.launchLog(l.dir, "scout", "l1")).toEqual({ conversation: "th", transcript: l.file });
  chmodSync(l.dir, 0o700);
  wrote.discard(l.file);
  expect([wrote.lost(l.file), readdirSync(l.dir), readdirSync(join(l.root, ".chat-lost"))]).toEqual([
    [],
    [],
    [],
  ]);
});

it("goes on trying to leave word of a lost answer, long after the answer itself is given up", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chmodSync(l.dir, 0o500);
  chmodSync(l.root, 0o500);
  chat.completed(say("a1", "one"));
  vi.advanceTimersByTime(20_000);
  chmodSync(l.root, 0o700);
  chmodSync(l.dir, 0o700);
  expect(wrote.lost(l.file)).toEqual([]);
  vi.advanceTimersByTime(1_000);
  expect(wrote.lost(l.file)).toMatchObject([{ id: "th/turn-1/a1" }]);
});

it("leaves word of an answer it can't write beside the file, for a reader to note, and takes it along when discarded", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  chat.completed(say("a1", "one"));
  chat.completed(say("a2", "two"));
  // Nobody but the disk was told: no line is in the file, and what is beside it names the thread.
  expect(wrote.launchLog(l.dir, "scout", "l1")).toEqual({ conversation: "th", transcript: l.file });
  const lost = () => wrote.lost(l.file);
  const byId = lost().sort((a, b) => a.id.localeCompare(b.id));
  expect(byId).toMatchObject([
    { conversation: "th", turn: "turn-1", id: "th/turn-1/a1", said: saidHash("one") },
    { conversation: "th", turn: "turn-1", id: "th/turn-1/a2", said: saidHash("two") },
  ]);
  byId[0].noted();
  expect(lost().map((a) => a.id)).toEqual(["th/turn-1/a2"]);
  wrote.discard(l.file);
  expect(readdirSync(l.dir)).toEqual([]);
});

it("tells an agent's message at once, a text's only once it is saved, and writes none after 5 seconds", () => {
  const l = launch();
  const chat = l.make();
  l.shut(true);
  const user = { type: "userMessage", id: "u1", clientId: "c1", content: [{ type: "text", text: "hot?" }] };
  chat.completed({ threadId: "th", turnId: "turn-1", item: user });
  chat.completed(say("a1", "very hot"));
  vi.advanceTimersByTime(6_000);
  expect(l.lost).toMatchObject([{ turnId: "turn-1", id: "th/turn-1/a1", said: saidHash("very hot") }]);
  l.shut(false);
  chat.completed(say("a2", "later"));
  vi.advanceTimersByTime(5_000);
  expect([l.texts(), l.kept]).toEqual([["later"], [["c1", false]]]);
  chat.completed({ threadId: "th", turnId: "turn-1", item: { ...user, id: "u2", clientId: "c2" } });
  expect(l.kept[1]).toEqual(["c2", true]);
  l.shut(true);
  chat.completed(say("a3", "the last"));
  chat.close();
  expect(l.lost.map((u) => u.id)).toEqual(["th/turn-1/a1", "th/turn-1/a3"]);
});

it("goes on after a torn last line, which costs itself alone", () => {
  const l = launch();
  writeFileSync(l.file, '{"thread":"th","tu');
  l.make().completed(say("a1", "one"));
  expect(l.lines()).toEqual(['{"thread":"th","tu', expect.stringContaining('"one"')]);
});

it("is none of the files the old scan takes for a session's turns", () => {
  const file = codexChatFile("", "scout", "l1");
  expect([codexTurnsSession(file), codexAsideSession(file)]).toEqual([null, null]);
});

it(
  "from the driver has each message under its own ids, and what is lost is told until it is noted",
  CASE,
  async () => {
    vi.useRealTimers();
    const chatFile = join(testTempDir("cf-"), "scout.codex.chat-l1.jsonl");
    const answer = (id, text) => ({
      method: "item/completed",
      params: { ...say(id, text), threadId: "thread-fake-1" },
    });
    const d = withCompanion([], { chatFile });
    await d.running();
    expect(existsSync(chatFile)).toBe(true);
    d.cue([{ on: "turn/steer", send: [answer("a1", "very")] }]);
    d.say({ say: "take", id: "t1", text: "is it hot?", once: true });
    const lines = () =>
      readFileSync(chatFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    await wait(() => lines().length === 2, "both messages");
    expect(lines()).toMatchObject([
      {
        thread: "thread-fake-1",
        turn: "turn-1",
        item: "u-t1",
        client: "t1",
        role: "user",
        text: "is it hot?",
      },
      { thread: "thread-fake-1", turn: "turn-1", item: "a1", client: null, role: "assistant", text: "very" },
    ]);
    chmodSync(chatFile, 0o444);
    d.cue([{ on: "turn/steer", send: [answer("a2", "lost"), completed("turn-1")] }]);
    await d.ask({ op: "input", text: "more" });
    await wait(() => d.told("unsaved").length === 1, "the loss");
    expect(d.told("unsaved")[0]).toMatchObject({ turnId: "turn-1", id: "thread-fake-1/turn-1/a2" });
    process.kill(d.pids()[0], "SIGKILL");
    await wait(() => d.told("unsaved").length === 2, "the loss told again");
  },
);

it("that can't be made is no end of the session", CASE, async () => {
  vi.useRealTimers();
  const d = start([], { chatFile: join(testTempDir("cn-"), "gone", "scout.codex.chat-l1.jsonl") });
  await d.running();
  expect(d.logged().some((l) => l.event === "conversation file not made")).toBe(true);
});
