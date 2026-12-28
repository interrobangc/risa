// What a run file keeps of the conversations still to be read (chat-logs.ts), on real files. The sessions are
// fictional; a live one's record names this test's own process.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import * as logs from "./chat-logs.ts";
import * as chat from "./chat-run.ts";
import { writeRecord } from "./record.ts";

const NOW = Date.now();
const live = { live: () => true };

/** A folder of sessions, and in it scout's launches. */
function folder() {
  const sessions = join(testTempDir("chat-logs"), ".loops", ".sessions");
  /** Scout's LAUNCH, made AGO ms before now and on CONVERSATION. */
  // Each Stop comes after the one before.
  let ended = 0;
  const scout = (launch = "launch-1", conversation = "talk-1", ago = 0) => {
    const run = { sessions, name: "scout", launch };
    chat.reserveRun(run, { now: NOW - ago });
    const bind = (/** @type {string} */ to) =>
      chat.bindRun(
        run,
        { conversation: to, transcript: `/logs/${to}.jsonl`, socket: `/s/${launch}` },
        "",
        {},
      );
    bind(conversation);
    return {
      run,
      bind,
      stop: (/** @type {string} */ turn, said = "a-hash", on = conversation) =>
        logs.noteStop(run, on, { turn, said }, NOW + ++ended),
      file: () => /** @type {chat.RunFile} */ (chat.readRun(run)),
      path: join(dirname(sessions), chat.CHAT_FOLDER, "scout", `${launch}.json`),
    };
  };
  const record = (/** @type {any} */ over = {}) =>
    writeRecord(sessions, "scout", { headless: true, pid: process.pid, launchId: "launch-1", ...over });
  const read = () => logs.logsOf(sessions, live);
  return { sessions, scout, record, read };
}

it("an answer told twice under its own id is one Stop, settled or not", () => {
  const { scout } = folder();
  const s = scout();
  const tell = () => logs.noteStop(s.run, "talk-1", { turn: "t1", said: "a-hash", id: "th/t1/a1" }, NOW);
  tell();
  tell();
  expect(s.file().stops).toHaveLength(1);
  logs.stopTold(s.run, "th/t1/a1", null);
  tell();
  expect(s.file().stops).toMatchObject([{ id: "th/t1/a1", entry: null }]);
});

describe("a conversation before a clear", () => {
  it("keeps the last answers' notes alone where no courier reads them", () => {
    const { scout } = folder();
    const s = scout();
    for (let i = 0; i < logs.MAX_NOTES + 5; i++)
      logs.noteStop(s.run, "talk-1", { turn: `t${i}`, said: `h${i}` });
    const kept = s.file().stops ?? [];
    expect([kept.length, kept[0]?.said, kept.at(-1)?.said]).toEqual([
      logs.MAX_NOTES,
      "h5",
      `h${logs.MAX_NOTES + 4}`,
    ]);
  });

  it("is kept until it is read, and not twice once it is resumed", () => {
    const { scout, read } = folder();
    const s = scout();
    s.bind("talk-2");
    expect(s.file().earlier).toEqual([{ conversation: "talk-1", transcript: "/logs/talk-1.jsonl" }]);
    expect(read().logs.map((l) => [l.conversation, l.runs[0]?.held])).toEqual([
      ["talk-2", true],
      ["talk-1", false],
    ]);
    s.bind("talk-1");
    expect(s.file().earlier?.map((e) => e.conversation)).toEqual(["talk-2"]);
    logs.readLog(s.run, "talk-2");
    // The one it is on is none of those before.
    logs.readLog(s.run, "talk-1");
    expect([s.file().earlier, s.file().conversation]).toEqual([undefined, "talk-1"]);
  });

  it("stays where its transcript is gone or longer than what was read, or it has a Stop not seen", () => {
    const { sessions, scout } = folder();
    const transcript = join(dirname(sessions), "talk.jsonl");
    const s = scout();
    const older = join(dirname(sessions), "older.jsonl");
    const bind = (/** @type {string} */ conversation, /** @type {string} */ file, socket = "/s/woken") =>
      chat.bindRun(s.run, { conversation, transcript: file, socket }, "", {});
    bind("talk-a", older, "/s/launch-1");
    // Woken as another process, it has the conversation in another file.
    bind("talk-a", transcript);
    s.stop("t1", "same", "talk-a");
    bind("talk-b", "/logs/talk-b.jsonl");
    const stops = (s.file().stops ?? []).map((x) => x.id);
    // Read while it was empty, or never seen: gone now, either may be back with more.
    expect(logs.readLog(s.run, "talk-a", { sizes: { [older]: 0, [transcript]: 0 }, stops })).toBe(false);
    writeFileSync(older, "");
    const unseen = { sizes: { [older]: 0 }, stops };
    expect(logs.readLog(s.run, "talk-a", unseen)).toBe(false);
    const read = (/** @type {any} */ { size, stops }, old = 0) =>
      logs.readLog(s.run, "talk-a", { sizes: { [transcript]: size, [older]: old }, stops });
    expect(read({ size: 3, stops })).toBe(false);
    writeFileSync(transcript, "four");
    expect(read({ size: 3, stops })).toBe(false);
    expect(read({ size: 4, stops: [] })).toBe(false);
    expect(s.file().earlier?.map((e) => e.conversation)).toContain("talk-a");
    // Any of its files counts, not the last alone.
    writeFileSync(older, "more");
    expect(read({ size: 4, stops })).toBe(false);
    expect(read({ size: 4, stops }, 4)).toBe(true);
    expect(s.file().earlier?.map((e) => e.conversation)).not.toContain("talk-a");
  });

  it("is one of many, none dropped for their number, as none of its Stops is", () => {
    const { scout, read } = folder();
    const s = scout("launch-1", "talk-0");
    for (let i = 1; i <= 25; i++) {
      s.stop(`t${i}`, "same", "talk-0");
      s.bind(`talk-${i}`);
    }
    expect(read().logs).toHaveLength(26);
    expect(read().logs.find((l) => l.conversation === "talk-0")?.stops).toHaveLength(25);
  });
});

describe("a turn that ended", () => {
  it("leaves its answer's hash, and nothing where it had none", () => {
    const { scout } = folder();
    const s = scout();
    logs.noteStop(s.run, "talk-1", { turn: "t1", said: null }, NOW);
    expect(s.file().stops).toBeUndefined();
    s.stop("t1");
    expect(s.file().stops).toEqual([
      { id: expect.any(String), conversation: "talk-1", turn: "t1", at: NOW + 1, said: "a-hash" },
    ]);
  });

  it("is of the turn its run has open, where its Stop names none", () => {
    const { scout } = folder();
    const s = scout();
    chat.openTurn(s.run, "t7", NOW);
    logs.noteStop(s.run, "talk-1", { turn: null, said: "a-hash" }, NOW);
    expect(s.file().stops).toMatchObject([{ turn: "t7" }]);
  });

  it("is settled in its own file, its message known as used until a later turn's is", () => {
    const { scout, read } = folder();
    const [old, now] = [scout("launch-1", "talk-1", 60_000), scout("launch-2")];
    old.stop("t1");
    for (const turn of ["t2", "t2", "t3"]) now.stop(turn);
    const { logs: found } = read();
    expect(found).toHaveLength(1);
    const [log] = found;
    expect(log.runs.map((r) => r.launch)).toEqual(["launch-2", "launch-1"]);
    expect(log.stops.map((s) => [s.run.launch, s.turn]).sort()).toEqual([
      ["launch-1", "t1"],
      ["launch-2", "t2"],
      ["launch-2", "t2"],
      ["launch-2", "t3"],
    ]);
    const [first, second, third] = log.stops.filter((s) => s.run.launch === "launch-2");
    logs.stopTold(first.run, first.id, "message-1");
    logs.stopTold(second.run, second.id, null);
    expect(now.file().stops?.map((s) => s.entry)).toEqual(["message-1", null, undefined]);
    logs.stopTold(third.run, third.id, "message-3");
    expect(now.file().stops?.map((s) => s.entry)).toEqual(["message-3"]);
    expect(old.file().stops?.map((s) => s.entry)).toEqual([undefined]);
  });

  it("keeps its message known as used while another Stop of its turn waits, though a later turn's is settled", () => {
    const { scout, read } = folder();
    const s = scout();
    for (const turn of ["t1", "t1", "t2"]) s.stop(turn);
    const [first, second, later] = read().logs[0].stops;
    logs.stopTold(first.run, first.id, "message-1");
    logs.stopTold(later.run, later.id, "message-3");
    expect(s.file().stops?.map((x) => x.entry)).toEqual(["message-1", undefined, "message-3"]);
    logs.stopTold(second.run, second.id, null, ["t2"]);
    expect(s.file().stops?.map((x) => x.entry)).toEqual(["message-3"]);
    // One that waits in another run's file counts as well.
    s.stop("t3");
    const last = read().logs[0].stops.at(-1);
    if (last) logs.stopTold(last.run, last.id, "message-4", ["t2"]);
    expect(s.file().stops?.map((x) => x.entry)).toEqual(["message-3", "message-4"]);
  });
});

describe("the run file of a session that is over", () => {
  it("stays while something in it is to be read, its message told all the same, and goes after", () => {
    const { sessions, scout, record } = folder();
    record();
    const s = scout();
    chat.openTurn(s.run, "t1", NOW);
    chat.beginTake(s.run, "k", NOW);
    chat.settleTake(s.run, "k", ["m1"]);
    record({ ended: new Date(NOW).toISOString() });
    const left = (/** @type {boolean} */ keep) =>
      chat.leftOf(sessions, "scout", { now: NOW, keep: () => keep });
    expect(left(true)).toEqual(["m1"]);
    chat.clearLeft(sessions, "scout", ["m1"]);
    expect(left(true)).toEqual([]);
    expect(existsSync(s.path)).toBe(true);
    expect(logs.logsOf(sessions, live).logs[0].runs[0].held).toBe(false);
    left(false);
    expect(existsSync(s.path)).toBe(false);
  });

  it("goes as before where a release before these fields wrote it, and is read as one with nothing earlier", () => {
    const { sessions, scout, read } = folder();
    const s = scout();
    const { earlier: _, stops: __, ...old } = s.file();
    writeFileSync(s.path, JSON.stringify(old));
    expect(read().logs).toMatchObject([{ conversation: "talk-1", stops: [] }]);
    chat.leftOf(sessions, "scout", { now: NOW + 60 * 60_000 });
    expect(existsSync(s.path)).toBe(false);
  });
});

it("a broken run file costs only its own log, and is told", () => {
  const { scout, read } = folder();
  scout();
  const broken = scout("launch-2", "talk-2");
  writeFileSync(broken.path, "{");
  const { logs: found, faults } = read();
  expect(found.map((l) => l.conversation)).toEqual(["talk-1"]);
  expect(faults).toMatchObject([expect.stringContaining("launch-2")]);
});

it("a project not published keeps nothing to be read, and all else of its run files", () => {
  const { sessions, scout } = folder();
  const s = scout();
  s.stop("t1");
  s.bind("talk-2");
  logs.forgetLogs(sessions);
  expect(s.file()).toMatchObject({ conversation: "talk-2" });
  expect(readFileSync(s.path, "utf8")).not.toMatch(/earlier|stops/);
});
