// The hand, the real script and node, beside a stand-in for the courier that answers on the real socket. The
// session, its conversation and its messages are fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { listenCourier } from "../messaging/courier-socket.ts";
import { readTakeMark } from "../messaging/door.ts";
import { runAsync } from "../test-support/run-async.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { runHand } from "./chat-hand.ts";
import * as chat from "./chat-run.ts";

const HAND = join(import.meta.dirname, "chat-hand.sh");
const EVENT = {
  prompt: "UserPromptSubmit",
  ask: "PreToolUse",
  tool: "PostToolUse",
  stop: "Stop",
  cut: "Interrupt",
};

/** With CUT_LINK set, the hook's context-link.sh is killed once node has printed, before it passes that on. */
const CUT_LINK = `
if [ -n "$CUT_LINK" ]; then
  "${process.execPath}" "$@" > /dev/null
  p=$PPID
  while ps -o args= -p "$p" | grep -q context-link; do link=$p; p=$(ps -o ppid= -p "$p" | tr -d " "); done
  kill -KILL "$link"
  exit 0
fi`;

/**
 * A reserved launch of scout and its hand. MAIL: the messages waiting; each ask takes them all, after the courier has
 * waited DELAY ms. `node` counts the node processes the script started.
 */
async function scout({ mail = /** @type {string[]} */ ([]), delay = 0, courier = true } = {}) {
  const root = testTempDir("chat-hand");
  const sessions = join(root, ".loops", ".sessions");
  const run = { sessions, name: "scout", launch: "launch-1" };
  chat.reserveRun(run);
  const env = childEnv({
    HOME: root,
    TMPDIR: root,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "scout",
    RISA_SESSION_ID: "launch-1",
    RISA_SESSION_PID: "",
    CLAUDE_CODE_MESSAGING_SOCKET: "/s/1.sock",
    PATH: `${root}/bin:${process.env.PATH}`,
  });
  const counted = join(root, "nodes");
  await runAsync("sh", [
    "-c",
    'mkdir "$1/bin" && printf \'#!/bin/sh\\necho x >> "%s"\\n%s\\nexec "%s" "$@"\\n\' "$2" "$4" "$3" > "$1/bin/node" && chmod +x "$1/bin/node"',
    "stub",
    root,
    counted,
    process.execPath,
    CUT_LINK,
  ]);
  const flag = (up = true) => {
    const file = chat.mailFlag(sessions, "scout");
    if (up) writeFileSync(file, "");
    else rmSync(file, { force: true });
  };
  flag(mail.length > 0);
  let asked = 0;
  if (courier) {
    const server = await listenCourier(
      async (/** @type {any} */ request) => {
        asked++;
        const given = mail.splice(0).map((text, i) => ({ id: `m${asked}-${i}`, text }));
        if (delay) await new Promise((done) => setTimeout(done, delay));
        chat.settleTake(
          run,
          request.token,
          given.map((m) => m.id),
        );
        return { messages: given, word: "user" };
      },
      { env, log: () => {} },
    );
    onTestFinished(server.close);
  }
  /** The hook at WORD's event, with OVER in its input or environment: the text it adds, or ""; FAULT is what it says of one. */
  const at = async (/** @type {keyof typeof EVENT} */ word, input = {}, over = {}, fault = "") => {
    const r = await runAsync("sh", [HAND, word], {
      env: { ...env, ...over },
      input: JSON.stringify({
        session_id: "talk-1",
        hook_event_name: EVENT[word],
        prompt_id: "t1",
        ...input,
      }),
    });
    expect(r.status).toBe(0);
    if (!("CUT_LINK" in over)) expect(r.stderr).toBe("");
    const { hookSpecificOutput: out, systemMessage = "" } = JSON.parse(r.stdout || "{}");
    fault ? expect(systemMessage).toContain(fault) : expect(systemMessage).toBe("");
    if (!out) return "";
    expect(out.hookEventName).toBe(EVENT[word]);
    return String(out.additionalContext);
  };
  return {
    run,
    env,
    at,
    flag,
    mail,
    file: () => /** @type {chat.RunFile} */ (chat.readRun(run)),
    asked: () => asked,
    nodes: () => (existsSync(counted) ? readFileSync(counted, "utf8").trim().split("\n").length : 0),
    stops: join(dirname(sessions), chat.CHAT_FOLDER, "scout", "launch-1.stops"),
  };
}

describe("the hand", () => {
  it("gives a waiting message at a tool's result, holds it until the Stop, and starts no node without mail", async () => {
    const s = await scout();
    expect(await s.at("prompt")).toBe("");
    const before = s.nodes();
    expect(before).toBeGreaterThan(0);
    writeFileSync(s.stops, "8");
    expect(await s.at("tool")).toBe("");
    expect(s.nodes()).toBe(before);
    // It still ends a row of Stops.
    expect(existsSync(s.stops)).toBe(false);
    s.mail.push("is the oven hot?");
    s.flag();
    const text = await s.at("tool");
    expect(text).toContain("[c:m1-0] is the oven hot?");
    expect(text.split("\n")[0]).toMatch(/^\[phone-chat take=\S+ ids=m1-0\] /);
    expect(s.file().claimed).toMatchObject([{ id: "m1-0" }]);
    const [claimed] = s.file().claimed;
    // The courier's publisher knows the text by its first line, and no text that quotes it.
    expect(readTakeMark(text)).toEqual({ token: claimed.token, ids: ["m1-0"] });
    expect(readTakeMark(`It said: ${text}`)).toBeNull();
    expect(await s.at("stop", { last_assistant_message: "Very hot." })).toBe("");
    expect(s.file().stops).toMatchObject([{ conversation: "talk-1", turn: "t1" }]);
    expect(JSON.stringify(s.file())).not.toContain("hot");
    expect(s.file()).toMatchObject({ claimed: [], left: [], turn: null });
  });

  it("gives one waiting at the prompt, and at the Stop, which then isn't the turn's end", async () => {
    const s = await scout({ mail: ["first"] });
    expect(await s.at("prompt")).toContain("first");
    s.mail.push("second");
    expect(await s.at("stop", { last_assistant_message: "First, yes." })).toContain("second");
    // The answer so far is one of its own, though the turn goes on.
    expect(s.file().stops).toHaveLength(1);
    expect(s.file()).toMatchObject({ claimed: [{ id: "m1-0" }, { id: "m2-0" }], turn: { id: "t1" } });
    expect(readFileSync(s.stops, "utf8")).toBe("1");
    expect(await s.at("stop")).toBe("");
    expect(s.file()).toMatchObject({ claimed: [], left: [] });
  });

  it("takes nothing at a ninth Stop in a row, which ends the turn, and again once a tool ran", async () => {
    const s = await scout();
    await s.at("prompt");
    const stopWith = (/** @type {string} */ text) => {
      s.mail.push(text);
      s.flag();
      return s.at("stop");
    };
    // The row so far is a file each Stop that goes on counts up (the first is 1: the case above).
    writeFileSync(s.stops, "6");
    for (const i of [7, 8]) expect(await stopWith(`message ${i}`)).toContain(`message ${i}`);
    expect(readFileSync(s.stops, "utf8")).toBe("8");
    // A tool that ran, with no mail then, starts the row again: more go on.
    s.flag(false);
    expect(await s.at("tool")).toBe("");
    expect(await stopWith("message 9")).toContain("message 9");
    expect(readFileSync(s.stops, "utf8")).toBe("1");
    writeFileSync(s.stops, "7");
    expect(await stopWith("message 16")).toContain("message 16");
    expect(await stopWith("late")).toBe("");
    expect([s.asked(), s.file().turn]).toEqual([4, null]);
  });

  it("whose text is lost after it printed it leaves the message to be told, even past the turn's own Stop", async () => {
    const s = await scout({ mail: ["lost"] });
    expect(await s.at("prompt", {}, { CUT_LINK: "1" })).toBe("");
    expect(s.file().claimed).toMatchObject([{ id: "m1-0" }]);
    expect(await s.at("stop")).toBe("");
    expect(s.file()).toMatchObject({ claimed: [], left: ["m1-0"] });
  });

  it("tells its text as given only once all of it is out", async () => {
    const s = await scout({ mail: ["slow"] });
    const giving = join(dirname(s.stops), "launch-1.1.giving");
    const hook = (/** @type {(out: string) => Promise<void>} */ print) =>
      runHand("prompt", JSON.stringify({ session_id: "talk-1", hook_event_name: EVENT.prompt }), {
        env: { ...s.env, RISA_CHAT_GIVING: giving },
        print,
      });
    /** @type {() => void} */
    let drained = () => {};
    const out = new Promise((printing) => {
      void hook((text) => {
        printing(text);
        return new Promise((done) => (drained = done));
      });
    });
    expect(await out).toContain("slow");
    await new Promise((done) => setTimeout(done, 50));
    expect(existsSync(giving)).toBe(false);
    drained();
    await expect.poll(() => existsSync(giving)).toBe(true);
    rmSync(giving);
    s.mail.push("cut");
    await expect(hook(() => Promise.reject(new Error("the pipe closed")))).rejects.toThrow("the pipe closed");
    expect(existsSync(giving)).toBe(false);
  });

  it("takes nothing for a subagent, another session, an open question or a launch it can't tie to its record", async () => {
    const s = await scout({ mail: ["mine"] });
    await s.at("cut");
    expect(await s.at("tool", { agent_id: "agent-1" })).toBe("");
    expect(await s.at("tool", { session_id: "child" }, { CLAUDE_CODE_MESSAGING_SOCKET: "/s/2.sock" })).toBe(
      "",
    );
    expect(await s.at("tool", {}, { RISA_SESSION_ID: "launch-9" })).toBe("");
    expect(await s.at("ask", { tool_use_id: "q" })).toBe("");
    expect([s.asked(), s.file().asking?.call]).toEqual([0, "q"]);
    // The question's own answer is the next step at which it takes.
    expect(await s.at("tool", { tool_use_id: "q" })).toContain("mine");
    expect(s.file().asking).toBeNull();
  });

  it("goes on in /clear's new conversation, of the same process", async () => {
    const s = await scout({ mail: ["mine"] });
    await s.at("cut");
    expect(await s.at("prompt", { session_id: "talk-2" })).toContain("mine");
    expect(s.file().conversation).toBe("talk-2");
  });

  it("gives the text once to two tools ending at once", async () => {
    const s = await scout();
    await s.at("prompt");
    s.mail.push("once");
    s.flag();
    const said = await Promise.all([s.at("tool"), s.at("tool")]);
    expect(said.filter(Boolean)).toHaveLength(1);
  });

  it("prints nothing once the courier is late, and leaves what it took to be told", async () => {
    const s = await scout({ mail: ["lost"], delay: 3_000 });
    expect(await s.at("prompt", {}, {}, "phone chat's messages weren't fetched")).toBe("");
    await expect.poll(() => s.file().left, { timeout: 15_000 }).toEqual(["m1-0"]);
    expect(Object.values(s.file().takes)).toMatchObject([{ gaveUp: true }]);
    await s.at("stop", {}, {}, "phone chat's messages weren't fetched");
    expect(s.file().left).toEqual(["m1-0"]);
  });

  it("with no courier leaves no take behind, and the turn ends", async () => {
    const s = await scout({ mail: ["waits"], courier: false });
    expect(await s.at("prompt")).toBe("");
    expect(await s.at("stop")).toBe("");
    expect(s.file()).toMatchObject({ takes: {}, turn: null });
  });
});

describe("the guard on question dialogs", () => {
  const AWAY = {
    on: true,
    since: "2026-12-29T22:00:00.000Z",
    why: null,
    cards: null,
    by: { machine: "galley" },
  };
  /** A port nobody listens on: the hub is down at once. */
  const DOWN = "postgres://u:p@127.0.0.1:1/none";

  /** scout, a session of KIND (null: no record), by the copy AWAY; its dialog at the real script: whether it was denied. */
  async function dialog(
    /** @type {string | null} */ kind,
    { away = /** @type {any} */ (null), input = {}, name = "scout", fault = false } = {},
  ) {
    const root = testTempDir("dialog-guard");
    const sessions = join(root, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(root, ".risa"));
    const run = { sessions, name, launch: "launch-1" };
    chat.reserveRun(run);
    if (kind)
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ kind, pid: 1, headless: true, launchId: "launch-1" }),
      );
    if (away) {
      const text = typeof away === "string" ? away : JSON.stringify({ ...away, at: away.since });
      writeFileSync(join(root, ".risa", "away.json"), text);
    }
    const r = await runAsync("sh", [HAND, "ask"], {
      env: childEnv({
        HOME: root,
        TMPDIR: root,
        RISA_CONFIG: FIXTURE_CONFIG,
        PATH: process.env.PATH,
        RISA_HUB_URL: DOWN,
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_NAME: name,
        RISA_SESSION_ID: "launch-1",
        RISA_SESSION_PID: "",
        CLAUDE_CODE_MESSAGING_SOCKET: "/s/1.sock",
      }),
      input: JSON.stringify({
        session_id: "talk-1",
        hook_event_name: "PreToolUse",
        tool_name: "AskUserQuestion",
        tool_use_id: "q1",
        ...input,
      }),
    });
    expect(r.status).toBe(0);
    const { hookSpecificOutput: out, systemMessage = "" } = JSON.parse(r.stdout || "{}");
    if (fault) expect(systemMessage).toContain("refused a call");
    const denied = out?.permissionDecision === "deny";
    if (denied) expect(out.permissionDecisionReason).toContain("ask");
    // A refused one is never open.
    expect(chat.readRun(run)?.asking?.call ?? null).toBe(denied || input.agent_id ? null : "q1");
    return denied;
  }

  it("refuses everyone while away mode is on", async () => {
    const at = (/** @type {string | null} */ kind, more = {}) => dialog(kind, { away: AWAY, ...more });
    const all = [
      at("backlog", { name: "backlog" }),
      at("inbox"),
      at("plan"),
      at(null),
      at("backlog", { name: "backlog", input: { agent_id: "ab12" } }),
    ];
    expect(await Promise.all(all)).toEqual([true, true, true, true, true]);
  });

  it("by day refuses a session nobody watches and any subagent, and lets the user's own chats ask", async () => {
    const off = { ...AWAY, on: false };
    const refused = [
      dialog("plan", { away: off }),
      dialog("slice", { away: off }),
      dialog("backlog", { name: "backlog", away: off, input: { agent_id: "ab12" } }),
    ];
    expect(await Promise.all(refused)).toEqual([true, true, true]);
    const let_ = [dialog("backlog", { name: "backlog", away: off }), dialog(null, { away: off })];
    expect(await Promise.all(let_)).toEqual([false, false]);
  });

  it("refuses the user's own chat, saying so, with the hub down and no copy that can be read", async () => {
    const backlog = { name: "backlog", fault: true };
    const refused = [dialog("backlog", backlog), dialog("backlog", { ...backlog, away: "{" })];
    expect(await Promise.all(refused)).toEqual([true, true]);
  });
});
