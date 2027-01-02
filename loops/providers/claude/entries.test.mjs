// What the courier's publisher reads of a Claude Code log, on lines in the forms Claude Code 2.1.358 saves.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../../test-support/test-temp.mjs";
import { saidAtStop } from "../said.ts";
import { entriesAfter, saidIn } from "./entries.ts";

const at = "2026-01-01T00:00:00.000Z";
let n = 0;
const line = (/** @type {any} */ v) => ({ uuid: `u${++n}`, timestamp: at, isSidechain: false, ...v });
const user = (/** @type {any} */ content, more = {}) => line({ type: "user", message: { content }, ...more });
const prompt = (/** @type {string} */ text, /** @type {string} */ promptId) =>
  user(text, { promptId, promptSource: "typed", origin: { kind: "human" } });
const text = (/** @type {string} */ value) => ({ type: "text", text: value });
const assistant = (/** @type {string} */ id, /** @type {any[]} */ ...content) =>
  line({ type: "assistant", message: { id, content } });
const tool = { type: "tool_use", name: "Bash", input: {} };
const result = (/** @type {string} */ promptId) =>
  user([{ type: "tool_result", content: "output" }], { promptId });
const queued = (/** @type {any} */ over = {}) =>
  line({
    type: "attachment",
    attachment: {
      type: "queued_command",
      commandMode: "prompt",
      prompt: "and the bread?",
      origin: { kind: "human" },
      ...over,
    },
  });
const hook = (/** @type {string} */ hookEvent, /** @type {any} */ content = ["mail"]) =>
  line({
    type: "attachment",
    attachment: { type: "hook_additional_context", hookEvent, hookName: hookEvent, toolUseID: "t1", content },
  });

const jsonl = (/** @type {any[]} */ lines) =>
  lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join("");
function log(/** @type {any[]} */ ...lines) {
  const file = join(testTempDir("entries-"), "talk.jsonl");
  writeFileSync(file, jsonl(lines));
  return file;
}
const read = (/** @type {any[]} */ ...lines) =>
  entriesAfter(log(...lines)).entries.map((e) => [e.role, e.block, e.text]);

describe("a log's entries", () => {
  it("are what was typed, said, typed while busy and added by a hook, each under its line's id", () => {
    const typed = prompt("is it hot?", "p1");
    const busy = queued();
    expect(entriesAfter(log(typed, busy)).entries).toEqual([
      { id: typed.uuid, block: 0, role: "user", text: "is it hot?", at },
      { id: busy.uuid, block: 0, role: "user", text: "and the bread?", at },
    ]);
    expect(read(queued({ prompt: [{ type: "image" }, text("see this")] }))).toEqual([
      ["user", 1, "see this"],
    ]);
    const events = ["UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop"];
    expect(read(...events.map((e) => hook(e, [`by ${e}`, "more"])))).toEqual(
      events.flatMap((e) => [
        ["hook", 0, `by ${e}`],
        ["hook", 1, "more"],
      ]),
    );
  });

  it("have a place among all of the message's blocks", () => {
    const m = assistant("m1", { type: "thinking", thinking: "hmm" }, text("one"), text("two"));
    expect(entriesAfter(log(m)).entries.map((e) => [e.id, e.block, e.text])).toEqual([
      [m.uuid, 1, "one"],
      [m.uuid, 2, "two"],
    ]);
  });

  it("leave out what is nobody's word", () => {
    expect(
      read(
        user("This session continues …", { isCompactSummary: true }),
        user("meta", { isMeta: true }),
        user("a subagent's", { isSidechain: true }),
        user("from a task", { origin: { kind: "task-notification" } }),
        result("p1"),
        assistant("m1", tool),
        queued({ commandMode: "task-notification", origin: { kind: "task-notification" } }),
        queued({ origin: { kind: "peer" } }),
        { ...queued(), isSidechain: true },
        hook("SessionStart"),
        { ...hook("Stop"), isSidechain: true },
        line({ type: "system", content: "note" }),
      ),
    ).toEqual([]);
  });

  it("tell a line that isn't JSON, or a message with no id, as unreadable, and go on after it", () => {
    const { uuid: _, ...nameless } = prompt("who?", "p1");
    const { entries } = entriesAfter(log('{"type":"user","mess', nameless, assistant("m1", text("hot"))));
    expect(entries.map((e) => [e.role, e.text])).toEqual([
      ["unreadable", ""],
      ["unreadable", ""],
      ["assistant", "hot"],
    ]);
    expect(new Set(entries.map((e) => e.id)).size).toBe(3);
  });

  it("wait for a line's end, and a missing file is an error, never an empty one", () => {
    const file = log(assistant("m1", text("one")));
    const whole = entriesAfter(file).end;
    const next = jsonl([assistant("m2", text("two"))]);
    appendFileSync(file, next.slice(0, 30));
    expect(entriesAfter(file, { from: whole })).toEqual({ entries: [], end: whole, size: whole + 30 });
    appendFileSync(file, next.slice(30));
    expect(entriesAfter(file, { from: whole }).entries.map((e) => e.text)).toEqual(["two"]);
    const all = entriesAfter(file).end;
    appendFileSync(file, JSON.stringify(assistant("m3", text("three"))));
    expect(entriesAfter(file, { from: all }).entries).toEqual([]);
    const last = entriesAfter(file, { from: all, tail: true });
    expect([last.entries.map((e) => e.text), last.end]).toEqual([["three"], last.size]);
    appendFileSync(file, "\n  ");
    const blank = entriesAfter(file, { from: last.end + 1, tail: true });
    expect(blank).toEqual({ entries: [], end: last.end + 3, size: last.end + 3 });
    expect(() => entriesAfter(`${file}.gone`)).toThrow("ENOENT");
  });
});

describe("the files sent", () => {
  const send = (/** @type {string} */ id, input = {}, more = {}) =>
    line({
      type: "assistant",
      message: {
        id: "m1",
        content: [
          {
            type: "tool_use",
            id,
            name: "SendUserFile",
            input: { files: ["a.png"], status: "normal", ...input },
          },
        ],
      },
      ...more,
    });
  const files = [
    { path: "/mill/tmp/a.png", size: 7, isImage: true, media_type: "image/png", content_sha256: "0A1B" },
    { path: "/mill/tmp/b.pdf", size: 9, isImage: false },
  ];
  const sentBy = (/** @type {string} */ id, block = {}, more = {}) =>
    user([{ type: "tool_result", tool_use_id: id, content: "2 files delivered to user.", ...block }], {
      promptId: "p1",
      toolUseResult: { display: "render", attachments: files },
      ...more,
    });
  const both = [
    { path: "/mill/tmp/a.png", size: 7, sha256: "0a1b" },
    { path: "/mill/tmp/b.pdf", size: 9, sha256: null },
  ];
  const sentIn = (/** @type {any[]} */ ...lines) => entriesAfter(log(...lines)).sent;

  it("are a call's, in order, with its line, id and time, once its result is there", () => {
    const call = send("t1", { caption: "the loaf \u0000and the bill" });
    expect(sentIn(call, sentBy("t1"))).toEqual([
      { entry: call.uuid, at, caption: "the loaf and the bill", files: both },
    ]);
    expect(sentIn(send("t1", { caption: " " }), sentBy("t1"))).toMatchObject([{ caption: null }]);
    expect(sentIn(call)).toBeUndefined();
  });

  it.each([
    ["right before it", 0],
    ["over 1 MB before it", 1_200_000],
  ])("are found when a read ended between the call and its result, the call %s", (_, length) => {
    const call = send("t1");
    const file = log(prompt("show me", "p1"), call, assistant("m2", text("x".repeat(length))));
    const { end } = entriesAfter(file);
    appendFileSync(file, jsonl([sentBy("t1")]));
    expect(entriesAfter(file, { from: end }).sent).toEqual([
      { entry: call.uuid, at, caption: null, files: both },
    ]);
  });

  it("are none of a failed call, another tool's, a subagent's, one only named, or one on a line with no id", () => {
    const { uuid: _, ...copy } = send("t1");
    const other = assistant("m1", { ...tool, id: "t1" });
    for (const lines of [
      [send("t1"), sentBy("t1", { is_error: true })],
      [send("t1"), sentBy("t1", {}, { toolUseResult: "Error: no such file" })],
      [other, sentBy("t1")],
      [sentBy("t1")],
      [send("t1"), assistant("m2", text("it is in /mill/tmp/a.png"))],
      [send("t1", {}, { isSidechain: true }), sentBy("t1", {}, { isSidechain: true })],
      [copy, sentBy("t1")],
    ])
      expect(sentIn(...lines)).toBeUndefined();
    const file = log(other);
    const { end } = entriesAfter(file);
    appendFileSync(file, jsonl([sentBy("t1")]));
    expect(entriesAfter(file, { from: end }).sent).toBeUndefined();
  });

  it("change nothing of the texts read", () => {
    const shown = assistant("m2", text("there"));
    expect(read(prompt("show me", "p1"), send("t1"), sentBy("t1"), shown)).toEqual([
      ["user", 0, "show me"],
      ["assistant", 0, "there"],
    ]);
  });
});

describe("a finished answer", () => {
  const find = (
    /** @type {string} */ file,
    /** @type {string} */ said,
    turn = "p1",
    settled = [],
    end = Infinity,
  ) =>
    saidIn(file, {
      hash: String(saidAtStop(JSON.stringify({ last_assistant_message: said }))),
      turn,
      settled,
      end,
    });

  it("is found as a message's last text or all of them together, whatever its white space", () => {
    const file = log(
      prompt("go", "p1"),
      assistant("m1", text("First,\n\n")),
      assistant("m1", text("it is  hot.")),
      prompt("and?", "p2"),
      assistant("m2", text("Done.")),
    );
    expect(find(file, "it is hot.")).toBe("m1");
    expect(find(file, "First, it is hot.")).toBe("m1");
    expect(find(file, "First,")).toBeNull();
    expect(find(file, "it was hot.")).toBeNull();
    expect(
      saidIn(file, {
        hash: String(saidAtStop('{"last_assistant_message":"Done."}')),
        turn: null,
        settled: [],
        end: Infinity,
      }),
    ).toBe("m2");
  });

  it("is not there yet where the file is published only as far as before it", () => {
    const file = log(prompt("go", "p1"));
    const { end } = entriesAfter(file);
    appendFileSync(file, JSON.stringify(assistant("m1", text("Done."))));
    expect(find(file, "Done.", "p1", [], end)).toBeNull();
    expect(find(file, "Done.", "p1", [])).toBe("m1");
  });

  it("is none of another turn, beside a tool call, or settled already", () => {
    const file = log(
      prompt("one", "p1"),
      assistant("m1", text("OK")),
      prompt("two", "p2"),
      assistant("m2", text("OK")),
      assistant("m2", tool),
      result("p2"),
      prompt("three", "p3"),
      assistant("m3", text("OK")),
      // The turn went on with mail.
      assistant("m4", text("OK")),
    );
    expect(find(file, "OK", "p1")).toBe("m1");
    expect(find(file, "OK", "p2")).toBeNull();
    expect(find(file, "OK", "p3")).toBe("m3");
    expect(find(file, "OK", "p3", /** @type {any} */ (["m3"]))).toBe("m4");
    expect(find(file, "OK", "p3", /** @type {any} */ (["m3", "m4"]))).toBeNull();
    expect(find(file, "OK", "p9")).toBeNull();
  });

  it("is found further back than the first read, whatever that read cuts", () => {
    const filler = Array.from({ length: 700 }, () =>
      user([{ type: "tool_result", content: "ø".repeat(500) }], { promptId: "p2" }),
    );
    const file = log(prompt("one", "p1"), assistant("m1", text("OK")), ...filler);
    expect(find(file, "OK", "p1")).toBe("m1");
  });

  it("is nothing where the Stop gives none", () => {
    for (const raw of ["", "{}", '{"last_assistant_message":" "}', "null"])
      expect(saidAtStop(raw)).toBeNull();
  });
});
