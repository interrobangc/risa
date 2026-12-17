import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { claudeRunOf, transcriptTail, transcriptTurns } from "./transcript-tail.ts";

const at = "2026-01-01T00:00:00.000Z";
const user = (content, more = {}) => ({ type: "user", timestamp: at, message: { content }, ...more });
const assistant = (id, ...content) => ({ type: "assistant", timestamp: at, message: { id, content } });
const text = (value) => ({ type: "text", text: value });

function transcript(lines) {
  const file = join(testTempDir("transcript-tail-"), "session.jsonl");
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return file;
}

const said = (turns) => turns.map((turn) => [turn.role, turn.text]);

test("keeps typed prompts and assistant text, and nothing else", () => {
  const file = transcript([
    user("typed", { promptSource: "typed", origin: { kind: "human" } }),
    user("older transcript"),
    user("meta", { isMeta: true }),
    user("sidechain", { isSidechain: true }),
    user("queued by the system", { promptSource: "system" }),
    user("from a task", { origin: { kind: "task-notification" } }),
    user("<command-name>/clear</command-name>"),
    user("<config>pasted</config>", { promptSource: "typed" }),
    user([{ type: "tool_result", content: "output" }, text("beside a result")]),
    assistant("m1", { type: "thinking", thinking: "hmm" }),
    assistant("m1", { type: "tool_use", name: "Bash", input: {} }),
    { type: "system", content: "note" },
    assistant("m2", text("answer")),
  ]);
  expect(transcriptTail(file)).toEqual([
    { role: "user", text: "typed", at },
    { role: "user", text: "older transcript", at },
    { role: "user", text: "<config>pasted</config>", at },
    { role: "assistant", text: "answer", at },
  ]);
});

test("joins one message's blocks, cuts each text and keeps the last turns", () => {
  const file = transcript([
    user("first"),
    user("second prompt"),
    assistant("m1", text("abc")),
    assistant("m1", { type: "tool_use", name: "Bash", input: {} }),
    user([{ type: "tool_result", content: "output" }]),
    assistant("m1", text("defghij")),
  ]);
  expect(said(transcriptTail(file, { turns: 2, chars: 6 }))).toEqual([
    ["user", "second"],
    ["assistant", "abc\n\nd"],
  ]);
});

test("a cut never splits a character, and texts lose what jsonb refuses", () => {
  const file = transcript([
    user("ab😀cd"),
    user("a\u0000b"),
    user("\u0000\u0000"),
    user("\u0000<command-name>/clear</command-name>"),
    assistant("m1", text("x\ud800y")),
  ]);
  const turns = said(transcriptTail(file, { chars: 3 }));
  expect(turns).toEqual([
    ["user", "ab"],
    ["user", "ab"],
    ["assistant", "x\ufffdy"],
  ]);
  expect(transcriptTail(file, { chars: 4 })[0].text).toBe("ab😀");
});

test("reads across chunk edges: cut lines, cut characters and a message's split blocks", () => {
  const lines = [
    user("dropped"),
    user("é".repeat(100)),
    assistant("m1", text("ü one")),
    assistant("m1", text("two")),
  ];
  const file = transcript(lines);
  for (const chunk of [7, 64, 301])
    expect(said(transcriptTail(file, { turns: 2, chunk }))).toEqual([
      ["user", "é".repeat(100)],
      ["assistant", "ü one\n\ntwo"],
    ]);
});

test("a missing file is [] quietly; an unreadable one is [] with a log line", () => {
  const dir = testTempDir("transcript-tail-");
  const logged = [];
  const log = (line) => logged.push(line);
  expect(transcriptTail(join(dir, "none.jsonl"), { log })).toEqual([]);
  expect(logged).toEqual([]);
  expect(transcriptTail(dir, { log })).toEqual([]);
  expect(logged).toHaveLength(1);
});

test("a Claude transcript's run is its file name, whatever its entries' sessionId says", () => {
  const dir = testTempDir("transcript-run-");
  const file = join(dir, "run-aa11.jsonl");
  const entry = { type: "user", sessionId: "other-77", promptSource: "typed", message: { content: "hi" } };
  writeFileSync(file, `${JSON.stringify(entry)}\n`);
  expect(claudeRunOf(file)).toBe("run-aa11");
  expect(transcriptTurns(file).turns.map((t) => t.run)).toEqual(["run-aa11"]);
});
