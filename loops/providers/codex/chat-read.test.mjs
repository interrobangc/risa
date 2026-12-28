// Reading a launch's conversation file (chat-read.ts), as the courier's publisher asks.
import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { takeMark } from "../../messaging/door.ts";
import { readTakeMark } from "../../messaging/console-envelope.ts";
import { testTempDir } from "../../test-support/test-temp.mjs";
import { saidHash } from "../said.ts";
import { wrote } from "./wrote.ts";

const AT = "2026-12-27T10:00:00.000Z";
const line = (turn, item, text, over = {}) =>
  `${JSON.stringify({ thread: "th", turn, item, client: null, role: "assistant", text, at: AT, ...over })}\n`;
const user = (turn, item, text, client = null) => line(turn, item, text, { role: "user", client });

function fileOf(...lines) {
  const file = join(testTempDir("chat-read"), "scout.codex.chat-l1.jsonl");
  writeFileSync(file, lines.join(""));
  return file;
}

it("gives each message an id of its own, the same at every read", () => {
  const file = fileOf(line("t1", "a1", "on it"), line("t1", "a2", "done"), line("t2", "a1", "done"));
  const { entries, end, size } = wrote.entries(file);
  expect(entries.map((e) => e.text)).toEqual(["on it", "done", "done"]);
  expect(new Set(entries.map((e) => e.id)).size).toBe(3);
  expect([end, size]).toEqual([statSync(file).size, statSync(file).size]);
  expect(wrote.entries(file).entries).toEqual(entries);
  // One that never could be made is empty, so that what was lost with it can still be told.
  const none = `${file}.none`;
  expect(wrote.entries(none)).toEqual({ entries: [], end: 0, size: 0 });
  expect(wrote.said(none, { hash: "h", turn: null, settled: [], end: 5 })).toBeNull();
});

it("tells phone mail by its mark; what else Risa handed over is a hook's, and the prompt the user's", () => {
  const mark = `${takeMark("token-1", ["m1", "m2"])} The user sent this.\n[c:m1] is it hot?`;
  const file = fileOf(
    user("t1", "u1", "build the oven"),
    user("t1", "u2", mark, "token-1"),
    user("t1", "u3", "a session's mail", "x1"),
  );
  const { entries } = wrote.entries(file);
  expect(entries.map((e) => e.role)).toEqual(["user", "hook", "hook"]);
  expect(entries.map((e) => readTakeMark(e.text))).toEqual([
    null,
    { token: "token-1", ids: ["m1", "m2"] },
    null,
  ]);
});

it("tells a line that can't be read as that, and the ones after it", () => {
  const file = fileOf(
    '{"thread":"th","tu\n',
    line("t1", "a1", "still here"),
    line("t1", "a2", "cut").slice(0, 20),
  );
  const { entries } = wrote.entries(file);
  expect(entries.map((e) => [e.role, e.text])).toEqual([
    ["unreadable", ""],
    ["assistant", "still here"],
  ]);
});

it("finds a turn's last answer, never one settled, past the end, of another turn, or other than the one named", () => {
  const file = fileOf(line("t1", "a1", "done"), line("t1", "a2", "done"), line("t2", "a3", "done"));
  const end = statSync(file).size;
  const ask = (over) => wrote.said(file, { hash: saidHash("done"), turn: "t1", settled: [], end, ...over });
  const second = wrote.entries(file).entries[1].id;
  expect(ask({})).toBe(second);
  expect(ask({ settled: [second] })).toBe(wrote.entries(file).entries[0].id);
  expect(ask({ turn: null })).toBe(wrote.entries(file).entries[2].id);
  expect(ask({ turn: "t3" })).toBeNull();
  expect(ask({ hash: saidHash("other") })).toBeNull();
  // The one that was never saved is missing, though another of its turn says the same.
  expect(ask({ stop: "th/t1/a9" })).toBeNull();
  expect(ask({ stop: "th/t1/a1" })).toBe(wrote.entries(file).entries[0].id);
  appendFileSync(file, line("t3", "a4", "done"));
  expect(ask({ turn: "t3" })).toBeNull();
  // An end inside the first line, which is read whole.
  expect(ask({ turn: null, end: 1 })).toBeNull();
});

it("discards a conversation file alone", () => {
  const file = fileOf(line("t1", "a1", "done"));
  const other = join(testTempDir("chat-read"), "scout.codex.turns.jsonl");
  writeFileSync(other, "");
  for (const f of [file, file, other]) wrote.discard(f);
  expect([existsSync(file), existsSync(other)]).toEqual([false, true]);
});
