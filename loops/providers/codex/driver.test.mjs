// driver.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { lineWith } from "../../test-support/line-with.ts";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../../test-support/test-temp.mjs";
import {
  STAND_IN,
  WAIT_MS,
  completed,
  sleep,
  start,
  wait,
  withCompanion,
} from "../../test-support/codex-driver-fixture.ts";
import { FAKE_HOOKS, fakeRecord, userItem } from "../../test-support/fake-codex-app-server.ts";
import { wholeLines } from "../../test-support/whole-lines.ts";
import { driverRequest } from "./control.ts";
import { sandboxDenial } from "./driver.ts";
import { turnsOf } from "./turns.ts";
import { wrote } from "./wrote.ts";
import {
  SOCKET_PATH_MAX,
  appendTurn,
  codexDraftFile,
  codexFileOf,
  codexTurnsFile,
  readDriverState,
} from "./files.ts";
import { codexFiles } from "../adapters/codex.ts";
import { CARRY_ON_TEXT, MAX_BLIND_WAKES } from "./wake.ts";

const CASE = { timeout: scaledWait(40_000) };

/** The driver's turns file's lines ([] before there is one). */
const turnLines = (d) =>
  wholeLines(codexTurnsFile(dirname(d.spec.state), d.spec.session)).map((l) => JSON.parse(l));

describe("codex-driver", CASE, () => {
  it("starts the thread with the spec, steers a running turn, starts one when idle, and stops by interrupting", async () => {
    const d = start();
    await d.running();
    expect(d.state()).toMatchObject({ threadId: "thread-fake-1", turnId: "turn-1" });
    const argv = fakeRecord(d.record).find((m) => m.argv).argv;
    // No trust bypass: app-server exits on it, and it reaches no thread (RISA-4354, RISA-6376).
    expect(argv).toEqual(["app-server", "-c", "model_reasoning_effort=medium", "-c", "hooks={ Stop = [] }"]);
    const [threadStart] = d.sent("thread/start");
    expect(threadStart.params).toMatchObject({ model: "gpt-fake", cwd: d.spec.cwd, approvalPolicy: "never" });
    expect(threadStart.params.config["sandbox_workspace_write.writable_roots"]).toEqual(d.spec.writable);
    expect(d.sent("turn/start")[0].params.input[0].text).toBe("build the slice");

    // A steer on the running turn; its turn then ends.
    d.cue([{ on: "turn/steer", send: [completed("turn-1")] }]);
    expect(await d.ask({ op: "input", text: "mail is waiting" })).toMatchObject({ ok: true, via: "steer" });
    expect(d.sent("turn/steer")[0].params).toMatchObject({
      threadId: "thread-fake-1",
      expectedTurnId: "turn-1",
    });
    await wait(() => d.state()?.status === "idle");

    // Idle: the input starts a turn on the same thread.
    expect(await d.ask({ op: "input", text: "carry on" })).toMatchObject({ via: "start", turnId: "turn-2" });
    expect(d.sent("turn/start")[1].params.threadId).toBe("thread-fake-1");
    expect(d.state()).toMatchObject({ status: "running", turnId: "turn-2" });

    d.cue([{ on: "turn/interrupt", send: [completed("turn-2", "interrupted")] }]);
    // A stop meant for the driver before it on this socket ends nothing (RISA-5822).
    expect(await d.ask({ op: "stop", pid: 1 })).toMatchObject({ ok: false });
    expect(d.sent("turn/interrupt")).toEqual([]);
    expect(await d.ask({ op: "stop", pid: d.state().pid })).toMatchObject({ ok: true });
    expect(await d.exit()).toBe(0);
    expect(d.sent("turn/interrupt")[0].params).toMatchObject({ turnId: "turn-2" });
    expect(existsSync(d.spec.socket)).toBe(false);
    expect(d.state().status).toBe("ended");
  });

  it("says which model the thread runs on: Codex's own word, a switch and one turn's reroute (RISA-6329)", async () => {
    const told = (/** @type {string} */ method, /** @type {object} */ params) => ({
      method,
      params: { threadId: "thread-fake-1", ...params },
    });
    const d = start([], { model: "" });
    await d.running();
    expect(d.state().model).toBe("gpt-fake-default");
    d.cue([
      {
        on: "turn/steer",
        send: [
          told("thread/settings/updated", { threadSettings: { model: "gpt-fake-next" } }),
          // Another thread's, such as an agent's Codex started itself.
          told("thread/settings/updated", { threadId: "thread-2", threadSettings: { model: "gpt-other" } }),
          told("model/rerouted", { threadId: "thread-2", turnId: "turn-1", toModel: "gpt-other" }),
          completed("turn-1"),
        ],
      },
    ]);
    await d.ask({ op: "input", text: "mail is waiting" });
    await wait(() => d.state()?.status === "idle");
    expect(d.state().model).toBe("gpt-fake-next");

    const reroute = told("model/rerouted", {
      turnId: "turn-2",
      fromModel: "gpt-fake-next",
      toModel: "gpt-fake-safe",
    });
    // Told ahead of the turn's own answer, it is still that turn's.
    d.cue([{ on: "turn/start", before: [reroute], send: [completed("turn-2")] }]);
    await d.ask({ op: "input", text: "carry on" });
    await wait(() => d.state()?.status === "idle");
    expect(d.state().model).toBe("gpt-fake-safe");
    d.cue([]);
    await d.ask({ op: "input", text: "and on" });
    expect(d.state()).toMatchObject({ turnId: "turn-3", model: "gpt-fake-next" });
  });

  it("starts a turn when the steer is refused because the turn just ended", async () => {
    const d = start([{ on: "turn/steer", error: { code: -32600, message: "no active turn" } }]);
    await d.running();
    expect(await d.ask({ op: "input", text: "mail is waiting" })).toMatchObject({
      via: "start",
      turnId: "turn-2",
    });
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.sent("turn/start")).toHaveLength(2);
  });

  it("fails the input, starting no turn, when the steer is refused for any other reason", async () => {
    const d = start([{ on: "turn/steer", error: { code: -32602, message: "invalid params: input" } }]);
    await d.running();
    expect(await d.ask({ op: "input", text: "mail is waiting" })).toMatchObject({ ok: false });
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.sent("turn/start")).toHaveLength(1);
    expect(d.state()).toMatchObject({ status: "running", turnId: "turn-1" });
  });

  it("starts app-server with the spec's own effort", async () => {
    const d = start([], { effort: "high" });
    await d.running();
    const argv = fakeRecord(d.record).find((m) => m.argv).argv;
    expect(argv.filter((a) => a.startsWith("model_reasoning_effort="))).toEqual([
      "model_reasoning_effort=high",
    ]);
  });

  it("interrupts a running turn before closing app-server when sent SIGTERM", async () => {
    const d = start([{ on: "turn/interrupt", send: [completed("turn-1", "interrupted")] }]);
    await d.running();
    d.child.kill("SIGTERM");
    expect(await d.exit()).toBe(143);
    // The fake exits when its stdin closes: a recorded interrupt came before the close.
    expect(d.sent("turn/interrupt")[0]?.params).toMatchObject({ turnId: "turn-1" });
    expect(d.state().status).toBe("ended");
  });

  it("logs a SIGTERM that comes while a socket stop waits on the interrupted turn, the stop going on", async () => {
    // No cue ends the interrupted turn, so the stop waits out its grace.
    const d = start([], { stopGraceMs: 1_000 });
    await d.running();
    const stopped = d.ask({ op: "stop" });
    await wait(() => d.sent("turn/interrupt").length === 1);
    d.child.kill("SIGTERM");
    expect(await stopped).toMatchObject({ ok: true });
    expect(await d.exit()).toBe(0);
    expect(d.logged().filter((l) => l.event === "signal ignored")).toMatchObject([{ signal: "SIGTERM" }]);
  });

  it("kills app-server's process tree, tools in their own groups too, when app-server won't close", async () => {
    const d = start([
      { on: "turn/start", grandchild: true },
      { on: "turn/interrupt", send: [completed("turn-1", "interrupted")] },
      { on: "close", stay: true },
    ]);
    await wait(() => fakeRecord(d.record).some((m) => m.grandchild));
    const { grandchild } = fakeRecord(d.record).find((m) => m.grandchild);
    const { pid: server } = fakeRecord(d.record).find((m) => m.argv);
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      expect(await d.ask({ op: "stop" })).toMatchObject({ ok: true });
      expect(await d.exit()).toBe(0);
      await wait(() => !alive(grandchild) && !alive(server));
    } finally {
      for (const pid of [grandchild, server]) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("resumes the spec's thread, never starting one", async () => {
    const d = start([], { threadId: "thread-old-7" });
    await d.running();
    expect(d.state().threadId).toBe("thread-old-7");
    expect(d.sent("thread/resume")[0].params.threadId).toBe("thread-old-7");
    expect(d.sent("thread/start")).toHaveLength(0);
    expect(d.sent("turn/start")[0].params.threadId).toBe("thread-old-7");
  });

  it("ends, its state file saying so, when app-server dies under it", async () => {
    const d = start([{ on: "turn/steer", exit: 5 }]);
    await d.running();
    // The ask isn't awaited: a driver that exits mid-ask leaves it to its own deadline, not the case's.
    void d.ask({ op: "input", text: "mail is waiting" }).catch(() => {});
    expect(await d.exit()).toBe(1);
    expect(d.state()).toMatchObject({ status: "ended" });
    expect(d.state().error).toMatch(/exited/);
    expect(existsSync(d.spec.socket)).toBe(false);
  });

  it("fails a request app-server never answers at its deadline", async () => {
    // initialize gets its own roomy deadline: the fake's spawn under load can't stand in for thread/start's miss.
    const d = start([{ on: "thread/start", raw: [] }], { requestMs: 300, initializeMs: 60_000 });
    expect(await d.exit()).toBe(1);
    expect(d.state()).toMatchObject({ status: "ended" });
    expect(d.state().error).toMatch(/thread\/start/);
  });

  it("exits, touching nothing, when another driver answers on its socket", async () => {
    const d = start();
    await d.running();
    const first = d.state().pid;
    const second = d.again();
    expect(await d.exit(second)).not.toBe(0);
    expect(d.logged().some((l) => l.event === "refused" && l.error.includes(d.spec.socket))).toBe(true);
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true, state: { pid: first } });
    expect(d.state().pid).toBe(first);
    expect(d.sent("thread/start")).toHaveLength(1);
    expect(d.sent("thread/resume")).toHaveLength(0);
  });

  it("fails at once, naming the socket, when a listener that never answers holds it (RISA-4384)", async () => {
    const dir = testTempDir("cl-");
    const socket = join(dir, "d.sock");
    // A stale driver of another run: it takes connections and never answers one.
    const holder = spawnGroup(
      process.execPath,
      [
        "-e",
        `require("node:net").createServer(() => {}).listen(${JSON.stringify(socket)}, () => console.log("up"))`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((r) => holder.stdout.once("data", r));
    const d = start([], { socket });
    // The driver refuses and exits; the wait on it fails with that, not at its bound.
    const t0 = Date.now();
    await expect(d.running()).rejects.toThrow(`${socket} answers: another driver`);
    expect(Date.now() - t0).toBeLessThan(scaledWait(WAIT_MS));
    expect(await d.exit()).not.toBe(0);
    expect(d.sent("thread/start")).toHaveLength(0);
    // An ask to the holder fails at its deadline, naming the socket.
    await expect(driverRequest(socket, { op: "state" }, 300)).rejects.toThrow(`on ${socket} in 300 ms`);
  });

  it("replaces a stale socket file no driver listens on", async () => {
    const dir = testTempDir("cs-");
    const socket = join(dir, "d.sock");
    // A listener killed outright leaves its socket file behind.
    const holder = spawnGroup(
      process.execPath,
      ["-e", `require("node:net").createServer().listen(${JSON.stringify(socket)}, () => console.log("up"))`],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((r) => holder.stdout.once("data", r));
    holder.kill("SIGKILL");
    await new Promise((r) => holder.on("exit", r));
    expect(existsSync(socket)).toBe(true);
    const d = start([], { socket });
    await d.running();
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true, state: { pid: d.state().pid } });
  });

  it("raises a garbled state file's error naming the file", () => {
    const file = join(testTempDir("cg-"), "state.json");
    writeFileSync(file, "{not json");
    expect(() => readDriverState(file)).toThrow(lineWith("codex driver: ", file));
  });

  const item = (item) => ({
    method: "item/completed",
    params: { threadId: "thread-fake-1", turnId: "turn-1", item },
  });
  const items = [
    item({
      type: "userMessage",
      id: "i1",
      content: [{ type: "text", text: "build the slice", text_elements: [] }],
    }),
    item({ type: "agentMessage", id: "i2", text: "on it" }),
    item({ type: "commandExecution", id: "i3", command: "ls" }),
  ];

  it("writes a user and an agent message to its turns file, never other items", async () => {
    const d = start([{ on: "turn/steer", send: items }]);
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => turnLines(d).length >= 2);
    const lines = turnLines(d);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.run, l.role, l.text])).toEqual([
      ["thread-fake-1", "user", "build the slice"],
      ["thread-fake-1", "assistant", "on it"],
    ]);
    expect(codexFileOf("/d", "n", "state.json")).toBe("/d/n.codex.state.json");
  });

  const interrupt = [{ on: "turn/interrupt", send: [completed("turn-1", "interrupted")] }];
  const stopIt = async (d, r) => {
    d.cue(interrupt);
    await d.ask({ op: "stop" });
    await d.exit(r);
    d.cue([{ on: "turn/steer", send: items }]);
  };

  // Two starts of the driver: twice a one-start case's room.
  it(
    "numbers a run's turns from 0, and continues after a relaunch",
    { timeout: scaledWait(2 * 40_000) },
    async () => {
      const d = start([{ on: "turn/steer", send: items }]);
      await d.running();
      await d.ask({ op: "input", text: "go" });
      await wait(() => turnLines(d).length >= 2);
      expect(turnLines(d).map((l) => l.n)).toEqual([0, 1]);
      await wait(() => d.state()?.nextN?.["thread-fake-1"] === 2);
      await stopIt(d);
      // A relaunch on the same thread continues at 2.
      const again = d.again();
      await d.running();
      await d.ask({ op: "input", text: "more" });
      await wait(() => turnLines(d).length >= 4);
      expect(turnLines(d).map((l) => l.n)).toEqual([0, 1, 2, 3]);
      await stopIt(d, again);
    },
  );

  it("numbers a thread gone on with past all it can have had, and up, whatever is left of its turns", async () => {
    const d = start([{ on: "turn/steer", send: items }], { threadId: "thread-fake-1" });
    const file = codexTurnsFile(dirname(d.spec.state), d.spec.session);
    // A former driver's: many turns, the last cut off as it was killed.
    const old = Array.from({ length: 600 }, (_, n) => ({ run: "thread-fake-1", n, role: "user", text: "x" }));
    writeFileSync(file, `${old.map((l) => JSON.stringify(l)).join("\n")}\n{"run":"thread-fa`);
    await d.running();
    await d.ask({ op: "input", text: "go" });
    const own = () =>
      wholeLines(file)
        .slice(601)
        .map((l) => JSON.parse(l));
    await wait(() => own().length === 2);
    const [first, second] = own();
    expect([first.text, second.n]).toEqual(["build the slice", first.n + 1]);
    /** @type {string[]} */ const said = [];
    const read = wrote.turns(file, { from: 0, log: (l) => said.push(l) }).turns;
    expect(read.slice(600).map((t) => t.n)).toEqual([first.n, second.n]);
    expect(said).toEqual([lineWith(/\bJSON\b.*\bskipped\b/)]);
    await stopIt(d);
    // More than a tick of its clock later than any it gave.
    await sleep(1_000);
    // Killed again and its turns taken by the publisher: what comes next is past what came before.
    rmSync(file);
    rmSync(d.spec.state);
    const again = d.again();
    await d.running();
    await d.ask({ op: "input", text: "more" });
    await wait(() => turnLines(d).length === 2);
    expect(first.n).toBeGreaterThan(600);
    expect(turnLines(d)[0].n).toBeGreaterThan(second.n);
    // The hub's column holds it.
    expect(turnLines(d)[1].n).toBeLessThan(2 ** 31);
    await stopIt(d, again);
  });

  it("spends a turn's number before the turn is written, so one killed between gives none twice", () => {
    const dir = testTempDir("ct-");
    const file = codexTurnsFile(dir, "s");
    /** @type {any} */ const state = {};
    /** @type {any[]} */ const saved = [];
    const turns = turnsOf({
      spec: /** @type {any} */ ({ state: join(dir, "s.codex.state.json"), session: "s" }),
      state,
      save: (patch) => {
        saved.push([patch.nextN, existsSync(file)]);
        Object.assign(state, patch);
      },
      log: () => {},
      onDraft: () => {},
    });
    const item = { type: "agentMessage", id: "i1", text: "Racked." };
    turns.completed(/** @type {any} */ ({ threadId: "thread-fake-1", turnId: "turn-1", item }));
    expect(saved).toEqual([[{ "thread-fake-1": 1 }, false]]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ n: 0, text: "Racked." });
  });

  it("is read by these tests a whole line at a time, a line half written being none yet (RISA-6289)", () => {
    const file = join(testTempDir("ct-"), "turns.jsonl");
    writeFileSync(file, '{"n":0}\n{"n":');
    expect(wholeLines(file)).toEqual(['{"n":0}']);
    appendFileSync(file, "1}\n");
    expect(wholeLines(file)).toEqual(['{"n":0}', '{"n":1}']);
  });

  it("writes a turn again where its file was taken away as it was written", () => {
    const file = join(testTempDir("ct-"), "turns.jsonl");
    const turn = (n) => ({ run: "thread-fake-1", n, role: "user", text: "x", at: "2026-12-16T00:00:00Z" });
    appendTurn(file, turn(0));
    // The publisher's rename, between the open and the write: JSON.stringify comes in there.
    let taken = 0;
    const late = { ...turn(1), toJSON: () => (taken++ || renameSync(file, `${file}.aside`), turn(1)) };
    appendTurn(file, late);
    expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(turn(1))}\n`);
  });

  it("names a session's driver files under the dir, the socket outside it when too long", () => {
    const files = codexFiles("/d", "s", "abcdef123456");
    expect(files).toMatchObject({
      log: codexFileOf("/d", "s", "log"),
      specFile: codexFileOf("/d", "s", "spec.json"),
      state: codexFileOf("/d", "s", "state.json"),
      socket: codexFileOf("/d", "s", "sock"),
    });
    const long = "/d/" + "x".repeat(SOCKET_PATH_MAX);
    const far = codexFiles(long, "s", "abcdef123456");
    expect(far.log.startsWith(long)).toBe(true);
    expect(far.socket.startsWith(long)).toBe(false);
    expect(Buffer.byteLength(far.socket)).toBeLessThanOrEqual(SOCKET_PATH_MAX);
  });

  it("keeps running when the turns file cannot be written", async () => {
    const d = start([{ on: "turn/steer", send: items }]);
    mkdirSync(codexTurnsFile(dirname(d.spec.state), d.spec.session));
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => existsSync(d.spec.log) && readFileSync(d.spec.log, "utf8").includes("turn not stored"));
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true });
  });
});

describe("codex-driver draft", CASE, () => {
  const user = {
    method: "item/completed",
    params: {
      threadId: "thread-fake-1",
      turnId: "turn-1",
      item: { type: "userMessage", id: "u1", content: [{ type: "text", text: "go" }] },
    },
  };
  const delta = (text) => ({
    method: "item/agentMessage/delta",
    params: { threadId: "thread-fake-1", turnId: "turn-1", itemId: "a1", delta: text },
  });
  const done = {
    method: "item/completed",
    params: {
      threadId: "thread-fake-1",
      turnId: "turn-1",
      item: { type: "agentMessage", id: "a1", text: "on it" },
    },
  };
  /** A driver whose first steer sends a user message and two deltas of agent item a1. */
  const draftDriver = () => {
    const d = start([{ on: "turn/steer", send: [user, delta("on "), delta("it")] }]);
    return { ...d, draft: codexDraftFile(dirname(d.spec.state), d.spec.session) };
  };
  const readDraft = (file) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };

  it("writes the joined text so far as the next turn's draft, then appends that turn and removes the draft", async () => {
    const d = draftDriver();
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => readDraft(d.draft)?.text === "on it");
    expect(readDraft(d.draft)).toMatchObject({ run: "thread-fake-1", n: 1, text: "on it" });
    d.cue([{ on: "turn/steer", send: [done] }]);
    await d.ask({ op: "input", text: "more" });
    await wait(() => turnLines(d).length >= 2);
    expect(turnLines(d).map((l) => [l.n, l.role, l.text])).toEqual([
      [0, "user", "go"],
      [1, "assistant", "on it"],
    ]);
    await wait(() => !existsSync(d.draft));
  });

  it("drops the draft a killed driver left, of a reply that never ends", async () => {
    const d = draftDriver();
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => readDraft(d.draft)?.text === "on it");
    process.kill(d.child.pid, "SIGKILL");
    await d.exit();
    d.again();
    await wait(() => !existsSync(d.draft));
  });

  it("keeps running, the turn written, when the draft file cannot be written", async () => {
    const d = draftDriver();
    mkdirSync(d.draft);
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => d.logged().some((l) => l.event === "draft not stored"));
    d.cue([{ on: "turn/steer", send: [done] }]);
    await d.ask({ op: "input", text: "more" });
    await wait(() => turnLines(d).length >= 2);
    expect(turnLines(d)[1]).toMatchObject({ n: 1, role: "assistant", text: "on it" });
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true });
  });
});

describe("codex-driver companion", CASE, () => {
  const ENDS = [{ on: "turn/start", send: [completed("turn-1")] }];
  const texts = (msgs) => msgs.map((m) => m.params.input[0].text);
  /** Past the prompt's turn, which ended at once: idle, its companion up. */
  const idle = async (d) => {
    await wait(() => d.state()?.turnId === "turn-1" && d.state().status === "idle", "the prompt's turn over");
    d.cue([]);
    await wait(() => d.told("hello").length > 0, "the companion's hello");
  };
  /** The driver has handled all its companion said: it takes these one at a time, so a text given into the running turn is answered last. */
  const heard = async (d) => {
    d.say({ say: "take", id: "after", text: "after" });
    await wait(() => d.told("taken").some((t) => t.id === "after"), "the text after it taken");
    expect(d.told("taken").find((t) => t.id === "after")).toMatchObject({ via: "steer" });
  };

  it("tells whose session it is, a turn's start and end, a size, its limits, a draft and one denial", async () => {
    const say = (method, params) => ({
      method,
      params: { threadId: "thread-fake-1", turnId: "turn-1", ...params },
    });
    const refused = (id, line) =>
      say("item/completed", {
        item: {
          type: "commandExecution",
          id,
          command: "git commit",
          status: "failed",
          aggregatedOutput: line,
        },
      });
    const d = withCompanion([
      {
        on: "turn/steer",
        send: [
          say("thread/tokenUsage/updated", {
            tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 170 } },
          }),
          { method: "account/rateLimits/updated", params: { rateLimits: { limitId: "other", primary: {} } } },
          say("item/agentMessage/delta", { itemId: "a1", delta: "on it" }),
          refused("c1", "fatal: index.lock: Operation not permitted"),
          refused("c2", "EPERM: mkdir"),
          completed("turn-1"),
        ],
      },
    ]);
    await wait(() => d.told("hello").length > 0);
    const [hello] = d.told("hello");
    expect(hello).toMatchObject({
      session: "slice-fable-1",
      pid: d.state().pid,
      idle: false,
      due: false,
      texts: [],
    });
    expect(Math.abs(Date.now() - hello.startedMs)).toBeLessThan(scaledWait(WAIT_MS));
    // The limits read at the start, which may come before the companion does.
    await wait(() => d.told("usage").length > 0);
    await d.ask({ op: "input", text: "go" });
    await wait(() => d.told("idle").length > 0 && d.told("draft").length > 0);
    expect(d.told("size").at(-1)).toMatchObject({ size: 170 });
    // Another meter's snapshot is nothing of the account's.
    for (const u of d.told("usage")) expect(u.limits.fiveHour).toMatchObject({ percent: 10 });
    expect(d.told("turn-end")).toMatchObject([{ turnId: "turn-1" }]);
    expect(d.told("denial")).toHaveLength(1);
    expect(d.told("denial")[0]).toMatchObject({
      line: "fatal: index.lock: Operation not permitted",
      command: "git commit",
      thread: "thread-fake-1",
    });
    await d.ask({ op: "input", text: "more" });
    await wait(() => d.told("turn-start").some((t) => t.turnId === "turn-2"));
  });

  it("keeps a helper agent's thread out of the session's: its size, messages, draft and turn end; not a denial or a refused login (RISA-6373)", async () => {
    const say = (threadId, method, params) => ({ method, params: { threadId, turnId: "turn-1", ...params } });
    const size = (inputTokens) => ({ tokenUsage: { last: { inputTokens, cachedInputTokens: 0 } } });
    const said = (id, text) => ({ item: { type: "agentMessage", id, text } });
    const item = { type: "commandExecution", id: "c1", command: "git commit", status: "failed" };
    const denied = { item: { ...item, aggregatedOutput: "EPERM: mkdir" } };
    const ends = (threadId, error) => {
      const turn = { id: "turn-1", status: error ? "failed" : "completed", error };
      return { method: "turn/completed", params: { threadId, turn } };
    };
    const helper = [
      say("thread-helper", "thread/tokenUsage/updated", size(900)),
      say("thread-helper", "item/agentMessage/delta", { itemId: "h1", delta: "helping" }),
      say("thread-helper", "item/completed", said("h1", "helped")),
      say("thread-helper", "item/completed", denied),
      // Even under the session's own turn id: a helper's end is never the session's.
      ends("thread-helper", { message: "sign in", codexErrorInfo: "unauthorized" }),
    ];
    const own = [
      say("thread-fake-1", "thread/tokenUsage/updated", size(100)),
      say("thread-fake-1", "item/completed", said("a1", "done")),
    ];
    const d = withCompanion([
      { on: "turn/steer", has: "help", send: [...helper, ...own] },
      { on: "turn/steer", has: "end", send: [ends("thread-fake-1", null)] },
    ]);
    await wait(() => d.told("hello").length > 0);
    await d.ask({ op: "input", text: "help" });
    await wait(() => d.told("size").length > 0 && turnLines(d).length > 0);
    expect(d.state()).toMatchObject({ status: "running", threadId: "thread-fake-1" });
    expect(d.told("denial")).toMatchObject([{ thread: "thread-helper" }]);
    expect(d.told("login").map((t) => t.refused)).toEqual([true]);
    await d.ask({ op: "input", text: "end" });
    await wait(() => d.told("idle").length > 0);
    expect(d.told("size").map((t) => t.size)).toEqual([100]);
    expect(turnLines(d).map((l) => [l.run, l.text])).toEqual([["thread-fake-1", "done"]]);
    expect(d.told("draft")).toEqual([]);
    expect(d.told("turn-end")).toMatchObject([{ turnId: "turn-1", status: "completed" }]);
  });

  it("tells how the login did: refused, logged with why, then good; nothing for a turn that failed otherwise (RISA-4289)", async () => {
    const ended = (turnId, status, error) => {
      const said = completed(turnId, status);
      return { ...said, params: { ...said.params, turn: { ...said.params.turn, error } } };
    };
    const refused = { message: "sign in", codexErrorInfo: "unauthorized" };
    const busy = { message: "busy", codexErrorInfo: "serverOverloaded" };
    const d = withCompanion([
      { on: "turn/steer", has: "end 1", send: [ended("turn-1", "failed", refused)] },
      { on: "turn/steer", has: "end 2", send: [ended("turn-2", "failed", busy)] },
      { on: "turn/steer", has: "end 3", send: [ended("turn-3", "completed", null)] },
    ]);
    await wait(() => d.told("hello").length > 0);
    for (const n of [1, 2, 3]) {
      await wait(() => d.state().turnId === `turn-${n}` && d.state().status === "running");
      await d.ask({ op: "input", text: `end ${n}` });
      await wait(() => d.state().status === "idle");
      if (n < 3) await d.ask({ op: "input", text: "next" });
    }
    await wait(() => d.told("login").length === 2);
    expect(d.told("login").map((t) => t.refused)).toEqual([true, false]);
    expect(
      d
        .logged()
        .filter((l) => l.event === "turn completed")
        .map((l) => l.error ?? null),
    ).toEqual([refused, busy, null]);
  });

  it("gives what a turn refused for its login was given to the next one, whole only where it never reached the thread (RISA-6265)", async () => {
    const cut = (turnId) => {
      const said = completed(turnId, "failed");
      const error = { message: "sign in", codexErrorInfo: "unauthorized" };
      return { ...said, params: { ...said.params, turn: { ...said.params.turn, error } } };
    };
    const d = withCompanion([], { env: { RISA_CODEX_WAKE_MS: "300" } });
    await d.running();
    // The prompt's item came; that of the text after it never does.
    d.cue([{ on: "turn/steer", send: [userItem(null, "turn-1"), cut("turn-1")] }]);
    await d.ask({ op: "input", text: "the harbor's news" });
    await wait(() => d.told("idle").some((t) => t.due), "the thread due");
    // Refused again: what the turn was told of is still owed, and is in the thread by now.
    d.cue([]);
    d.say({ say: "wake" });
    await wait(() => d.sent("turn/start").length === 2, "a second turn");
    const second = texts(d.sent("turn/start"))[1];
    expect(second).toContain("the harbor's news");
    expect(second).not.toContain("build the slice");
    expect(second).not.toContain(CARRY_ON_TEXT);
    d.cue([
      { on: "turn/steer", send: [cut("turn-2")] },
      { on: "turn/start", send: [completed("turn-3")] },
    ]);
    await wait(() => d.state().turnId === "turn-2" && d.state().status === "running");
    await d.ask({ op: "input", text: "a later word" });
    await wait(() => d.state().status === "idle");
    await d.ask({ op: "input", text: "the last word" });
    const third = texts(d.sent("turn/start"))[2];
    expect(third).toContain("a later word");
    expect(third).toContain("the last word");
    expect(third).not.toContain("the harbor's news");
    // That turn ended well: nothing is owed any more.
    await wait(() => d.state().turnId === "turn-3" && d.state().status === "idle");
    d.cue([]);
    await d.ask({ op: "input", text: "a new day" });
    expect(texts(d.sent("turn/start"))[3]).toBe("a new day");
  });

  it("takes a text into the running turn, says one it couldn't take, and starts a turn with one when idle", async () => {
    const d = withCompanion();
    await d.running();
    d.say({ say: "take", id: "t1", text: "first" });
    await wait(() => d.told("taken").length === 1);
    expect(d.told("taken")[0]).toMatchObject({ id: "t1", via: "steer" });
    expect(texts(d.sent("turn/steer"))).toEqual(["first"]);
    d.cue([{ on: "turn/steer", error: { code: -32602, message: "invalid params" } }]);
    d.say({ say: "take", id: "t2", text: "second" });
    await wait(() => d.told("refused").length === 1);
    expect(d.told("refused")[0]).toMatchObject({
      id: "t2",
      error: expect.stringContaining("invalid params"),
    });
    expect(d.sent("turn/start")).toHaveLength(1);
    d.cue([{ on: "turn/steer", send: [completed("turn-1")] }]);
    await d.ask({ op: "input", text: "end it" });
    await wait(() => d.state().status === "idle");
    d.say({ say: "take", id: "t3", text: "third" });
    await wait(() => d.told("taken").length === 2);
    expect(d.told("taken")[1]).toMatchObject({ id: "t3", via: "start" });
    expect(texts(d.sent("turn/start"))[1]).toBe("third");
  });

  it("tells a companion started after one that died each text not settled, with its note and what became of it", async () => {
    const d = withCompanion();
    await d.running();
    d.say({ say: "hold", id: "held", note: { of: 1 } });
    d.say({ say: "hold", id: "done", note: { of: 2 } });
    d.say({ say: "settled", id: "done" });
    d.say({ say: "hold", id: "given", note: { of: 3 } });
    d.say({ say: "take", id: "given", text: "mail" });
    await wait(() => d.told("taken").length === 1);
    process.kill(d.pids()[0], "SIGKILL");
    await wait(() => d.told("hello").length === 2);
    expect(d.told("hello")[1].texts).toEqual([
      { id: "held", note: { of: 1 }, state: "held" },
      {
        id: "given",
        note: { of: 3 },
        since: expect.any(Number),
        at: expect.any(Number),
        state: "taken",
        via: "steer",
      },
    ]);
    expect(d.logged().filter((l) => l.event === "companion died")).toMatchObject([{ how: "signal SIGKILL" }]);
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.state().companion).toBeUndefined();
  });

  it("starts a carry-on turn on a thread idle for the wake interval once its companion says so, never before", async () => {
    const d = withCompanion(ENDS, { env: { RISA_CODEX_WAKE_MS: "200" } });
    await idle(d);
    await wait(
      () => d.told("idle").some((t) => t.due) || d.told("hello").some((t) => t.due),
      "the thread due",
    );
    await sleep(300);
    expect(d.sent("turn/start")).toHaveLength(1);
    d.say({ say: "wake" });
    await wait(() => d.sent("turn/start").length === 2);
    expect(texts(d.sent("turn/start"))[1]).toBe(CARRY_ON_TEXT);
    // Not due any more: a turn runs.
    await wait(() => d.state().status === "running", "the carry-on turn");
    d.say({ say: "wake" });
    await heard(d);
    expect(d.sent("turn/start")).toHaveLength(2);
  });

  it("gives a running turn past the wake interval no carry-on, its companion's word or not (RISA-4919)", async () => {
    const d = withCompanion([], { env: { RISA_CODEX_WAKE_MS: "200" } });
    await d.running();
    await wait(() => d.told("hello").length > 0);
    await sleep(500);
    expect(d.told("idle").filter((t) => t.due)).toEqual([]);
    d.say({ say: "wake" });
    await heard(d);
    expect(d.sent("turn/start")).toHaveLength(1);
  });

  it("ends once told the session is over, but leaves a running turn", async () => {
    const d = withCompanion();
    await d.running();
    await wait(() => d.told("hello").length > 0);
    d.say({ say: "over", why: "the record is ended" });
    await sleep(300);
    expect(d.state().status).toBe("running");
    d.cue([{ on: "turn/steer", send: [completed("turn-1")] }]);
    await d.ask({ op: "input", text: "end it" });
    await wait(() => d.state().status === "idle");
    d.say({ say: "over", why: "the record is ended" });
    expect(await d.exit()).toBe(0);
    expect(d.logged().find((l) => l.event === "woke to an end")).toMatchObject({
      why: "the record is ended",
    });
    expect(d.state().status).toBe("ended");
  });

  it("goes on without a companion that keeps dying, its state saying so, and still wakes", async () => {
    const d = withCompanion(ENDS, { companion: ["false"], env: { RISA_CODEX_WAKE_MS: "100" } });
    await wait(() => d.state()?.companion === "gone", "the companion given up");
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true, state: { companion: "gone" } });
    expect(d.logged().filter((l) => l.event === "companion died")).toHaveLength(4);
    await wait(() => texts(d.sent("turn/start")).includes(CARRY_ON_TEXT), "a carry-on turn");
    expect(await d.ask({ op: "input", text: "go" })).toMatchObject({ ok: true });
  });

  it("tries a companion it gave up again when the thread is next due, tells it so after another turn too while it says no word (RISA-4847), and takes it back at its word", async () => {
    // It dies at each start until REPAIRED is there; then it is the stand-in.
    const dir = testTempDir("cb-");
    const [told, said, at, repaired] = ["told", "say", "at", "repaired"].map((f) => join(dir, f));
    const body = `if (!require("node:fs").existsSync(process.argv[4])) process.exit(1);${STAND_IN}`;
    // Every turn ends at once, so the thread is due again and again.
    const ends = Array.from({ length: 40 }, (_, i) => completed(`turn-${i + 1}`));
    const d = start([{ on: "turn/start", send: ends }], {
      companion: [process.execPath, "-e", body, told, said, at, repaired],
      companionRestartMs: 20,
      env: { RISA_CODEX_WAKE_MS: "1500" },
    });
    await wait(() => d.state()?.companion === "gone", "the companion given up");
    writeFileSync(repaired, "");
    await wait(
      () => fakeRecord(told).some((l) => l.tell === "hello" && l.due),
      "the companion told it is due",
    );
    await d.ask({ op: "input", text: "go" });
    await wait(
      () => fakeRecord(told).some((l) => l.tell === "idle" && l.due),
      "the companion told it is due after another turn",
    );
    expect(d.state().companion).toBe("gone");
    const turns = d.sent("turn/start").length;
    appendFileSync(said, `${JSON.stringify({ say: "wake" })}\n`);
    await wait(() => d.sent("turn/start").length > turns, "a carry-on turn");
    expect(d.state().companion).toBeUndefined();
  });

  it("tries a companion it gave up again before the thread is due, as it is still owed a turn's end (RISA-5698)", async () => {
    const dir = testTempDir("co-");
    const [told, said, at, repaired] = ["told", "say", "at", "repaired"].map((f) => join(dir, f));
    const body = `if (!require("node:fs").existsSync(process.argv[4])) process.exit(1);${STAND_IN}`;
    const d = start(ENDS, {
      companion: [process.execPath, "-e", body, told, said, at, repaired],
      companionRestartMs: 2,
    });
    await wait(() => d.state()?.companion === "gone", "the companion given up");
    writeFileSync(repaired, "");
    await wait(
      () => fakeRecord(told).some((l) => l.tell === "turn-end"),
      "the companion told the turn's end",
    );
    expect(d.sent("turn/start")).toHaveLength(1);
  });

  it("starts no more than a few carry-on turns with nobody to say the session is over, still trying its companion (RISA-4848)", async () => {
    const ends = Array.from({ length: 40 }, (_, i) => completed(`turn-${i + 1}`));
    const d = start([{ on: "turn/start", send: ends }], {
      companion: ["false"],
      companionRestartMs: 20,
      env: { RISA_CODEX_WAKE_MS: "50" },
    });
    const count = (/** @type {string} */ event) => d.logged().filter((l) => l.event === event).length;
    await wait(() => count("not woken") >= 3, "the thread left alone, due again and again");
    const carried = texts(d.sent("turn/start")).filter((t) => t === CARRY_ON_TEXT);
    expect(carried).toHaveLength(MAX_BLIND_WAKES);
    expect(count("companion gone")).toBeGreaterThan(MAX_BLIND_WAKES + 2);
    expect(await d.ask({ op: "input", text: "go" })).toMatchObject({ ok: true });
  });

  it("stays bound when its companion says a word at each try and dies before it can say whether to go on", async () => {
    const ends = Array.from({ length: 40 }, (_, i) => completed(`turn-${i + 1}`));
    const d = start([{ on: "turn/start", send: ends }], {
      companion: ["sh", "-c", `echo '{"say":"reported"}'; exit 1`],
      companionRestartMs: 20,
      env: { RISA_CODEX_WAKE_MS: "50" },
    });
    const count = (/** @type {string} */ event) => d.logged().filter((l) => l.event === event).length;
    await wait(() => count("companion back") >= MAX_BLIND_WAKES + 2, "the companion heard again and again");
    expect(texts(d.sent("turn/start")).filter((t) => t === CARRY_ON_TEXT).length).toBeLessThanOrEqual(
      MAX_BLIND_WAKES,
    );
  });

  it("tells a companion started later each usage window's last reading, though the last snapshot names one alone", async () => {
    const five = { usedPercent: 42, windowDurationMins: 300, resetsAt: 2_000_000_000 };
    const d = withCompanion([
      {
        on: "turn/steer",
        send: [
          {
            method: "account/rateLimits/updated",
            params: { rateLimits: { limitId: "codex", primary: five } },
          },
        ],
      },
    ]);
    await d.running();
    await wait(() => d.told("usage").length > 0);
    await d.ask({ op: "input", text: "go" });
    await wait(() => d.told("usage").at(-1).limits.fiveHour?.percent === 42);
    const before = d.told("usage").length;
    process.kill(d.pids()[0], "SIGKILL");
    await wait(() => d.told("hello").length === 2 && d.told("usage").length === before + 2);
    const again = d.told("usage").slice(before);
    expect(again.find((u) => u.limits.fiveHour)?.limits.fiveHour.percent).toBe(42);
    expect(again.find((u) => u.limits.sevenDay)?.limits.sevenDay.percent).toBe(20);
  });

  it("never wakes with no companion in its spec, as an older release wrote it", async () => {
    const d = start(ENDS, { env: { RISA_CODEX_WAKE_MS: "50" } });
    await wait(() => d.state()?.turnId === "turn-1" && d.state().status === "idle");
    await sleep(400);
    expect(d.sent("turn/start")).toHaveLength(1);
  });
});

describe("full access and the record (RISA-6046)", CASE, () => {
  const item = (/** @type {string} */ method, /** @type {object} */ over = {}) => ({
    method,
    params: { item: { type: "commandExecution", id: "c1", command: "bash", cwd: "/work", ...over } },
  });
  const DENIED = item("item/completed", {
    ...{ status: "failed", exitCode: 1, durationMs: 40 },
    aggregatedOutput: "touch: /a: Operation not permitted",
  });

  it("keeps the sandbox, every approval refused, unless the spec says full access; then Codex's reviewer judges", async () => {
    const bound = start();
    await bound.running();
    const [thread, turn] = ["thread/start", "turn/start"].map((m) => bound.sent(m)[0].params);
    expect(thread).toMatchObject({ sandbox: "workspace-write", approvalPolicy: "never" });
    expect(turn).toMatchObject({ sandboxPolicy: { type: "workspaceWrite" }, approvalPolicy: "never" });
    expect(thread.approvalsReviewer ?? turn.approvalsReviewer).toBeUndefined();

    const over = completed("turn-1");
    Object.assign(over.params, { threadId: "thread-old" });
    const free = start([{ on: "turn/start", send: [DENIED, over] }], {
      fullAccess: true,
      threadId: "thread-old",
    });
    await wait(() => free.state()?.status === "idle" && free.sent("turn/start").length);
    const asks = { approvalPolicy: "on-request", approvalsReviewer: "auto_review" };
    const [resumed] = free.sent("thread/resume");
    expect(resumed.params).toMatchObject({ sandbox: "danger-full-access", ...asks });
    // Its own hooks trusted, the user's left as Codex has them, and no sandbox setting (RISA-6376).
    const trusted = { "hooks.state": { [FAKE_HOOKS[0].key]: { trusted_hash: "sha256:own" } } };
    expect(resumed.params.config).toEqual(trusted);
    expect(thread.config).toMatchObject(trusted);
    expect(free.sent("turn/start")[0].params).toMatchObject({
      sandboxPolicy: { type: "dangerFullAccess" },
      ...asks,
    });
    // No sandbox refused that write.
    expect(free.logged().some((l) => l.event === "sandbox denial")).toBe(false);
  });

  it("opens no thread, and says why, where its hooks can't be listed or none is its own; asks nothing with none (RISA-6376, RISA-6389)", async () => {
    for (const [answer, why] of /** @type {[object, string][]} */ ([
      [{ error: { code: -32601, message: "no such method" } }, "no such method"],
      [{ hooks: FAKE_HOOKS.slice(1) }, "names none of this launch's"],
    ])) {
      const d = start([{ on: "hooks/list", ...answer }]);
      await wait(() => d.state()?.status === "ended", "the driver's end");
      expect(d.state().error).toContain(why);
      expect(d.state().error).toContain("no guards");
      expect(d.sent("thread/start")).toEqual([]);
    }
    const bare = start([], { hookArgs: [] });
    await bare.running();
    expect(bare.sent("hooks/list")).toEqual([]);
  });

  it("records each command's start and end, its input and what was refused, for its owner alone, after what was there", async () => {
    const dir = testTempDir("cmds-");
    const commands = join(dir, "codex-commands.jsonl");
    writeFileSync(commands, '{"event":"earlier"}\n', { mode: 0o600 });
    const review = (/** @type {string} */ status) => ({
      method: "item/autoApprovalReview/completed",
      params: {
        targetItemId: "c2",
        action: { type: "command", command: "rm -f /work/x", cwd: "/work" },
        review: { status, riskLevel: "high", rationale: "not asked for" },
      },
    });
    const typed = (/** @type {string} */ stdin) => ({
      method: "item/commandExecution/terminalInteraction",
      params: { itemId: "c1", stdin },
    });
    const asked = {
      id: 900,
      method: "item/commandExecution/requestApproval",
      params: { itemId: "c3", command: "rm -f y", cwd: "/work" },
    };
    const send = [
      ...[item("item/started"), typed("ls\n"), typed(""), DENIED],
      ...[review("approved"), review("denied"), asked, completed("turn-1")],
    ];
    const d = start([{ on: "turn/start", send }], { commands, fullAccess: true });
    await wait(() => wholeLines(commands).length >= 6); // The earlier line and all five new events.
    const [earlier, ...lines] = wholeLines(commands).map((l) => JSON.parse(l));
    expect(earlier).toEqual({ event: "earlier" });
    expect(lines).toMatchObject([
      { event: "start", id: "c1", command: "bash", cwd: "/work" },
      { event: "input", id: "c1", stdin: "ls\n" },
      { event: "end", id: "c1", command: "bash", cwd: "/work", exit: 1, ms: 40, status: "failed" },
      { event: "refused", by: "reviewer", id: "c2", status: "denied", action: { command: "rm -f /work/x" } },
      { event: "refused", by: "driver", id: "c3", action: { command: "rm -f y" } },
    ]);
    for (const l of lines) {
      expect(l.session).toBe("slice-fable-1");
      expect(Date.parse(l.at)).toBeGreaterThan(0);
      expect(l).not.toHaveProperty("aggregatedOutput");
    }
    // The request that reached the driver was answered, never left waiting.
    await wait(() => fakeRecord(d.record).some((m) => m.id === 900 && m.result?.decision === "decline"));
  });

  it("records a blocking PreToolUse hook and its reason without copying private context", async () => {
    const commands = join(testTempDir("cmds-"), "codex-commands.jsonl");
    const sourcePath = "/<session-flags>/config.toml";
    const id = `pre-tool-use:0:${sourcePath}:call_demo`;
    const hook = (eventName, status, entries = []) => ({
      method: "hook/completed",
      params: { run: { id, eventName, status, sourcePath, entries } },
    });
    const send = [
      hook("postToolUse", "blocked"),
      hook("preToolUse", "completed"),
      hook("preToolUse", "failed"),
      hook("preToolUse", "blocked", [
        { kind: "context", text: "private" },
        { kind: "feedback", text: "kill by pid" },
      ]),
      item("item/started"),
    ];
    start([{ on: "turn/start", send }], { commands });
    await wait(() => wholeLines(commands).some((line) => JSON.parse(line).event === "start"));
    const lines = wholeLines(commands).map((line) => JSON.parse(line));
    expect(lines).toEqual([
      {
        at: expect.any(String),
        session: "slice-fable-1",
        event: "refused",
        by: "hook",
        id,
        sourcePath,
        why: "kill by pid",
      },
      expect.objectContaining({ event: "start" }),
    ]);
  });

  it("makes the record readable by its owner alone", async () => {
    const commands = join(testTempDir("cmds-"), "codex-commands.jsonl");
    const d = start([{ on: "turn/start", send: [item("item/started")] }], { commands });
    await d.running();
    await wait(() => existsSync(commands));
    expect(statSync(commands).mode & 0o777).toBe(0o600);
  });
});

describe("sandboxDenial", () => {
  const cmd = (extra) => ({ type: "commandExecution", command: "x", ...extra });
  it("finds the refused write in a failed command's output", () => {
    const out =
      "bash: warning: locale\nError: EPERM: operation not permitted, open '/h/.risa/inbox-store/x'\n  at y";
    expect(sandboxDenial(cmd({ status: "failed", aggregatedOutput: out }))).toBe(
      "Error: EPERM: operation not permitted, open '/h/.risa/inbox-store/x'",
    );
    expect(
      sandboxDenial(
        cmd({ status: "completed", exitCode: 1, aggregatedOutput: "touch: /a: Operation not permitted" }),
      ),
    ).toBe("touch: /a: Operation not permitted");
  });
  it("passes a command that succeeded, one with no denial, and any other item", () => {
    const out = "touch: /a: Operation not permitted";
    expect(sandboxDenial(cmd({ status: "completed", exitCode: 0, aggregatedOutput: out }))).toBeNull();
    expect(
      sandboxDenial(cmd({ status: "failed", aggregatedOutput: "fatal: not a git repository" })),
    ).toBeNull();
    expect(sandboxDenial({ type: "agentMessage", text: out })).toBeNull();
    expect(sandboxDenial(null)).toBeNull();
  });
});
