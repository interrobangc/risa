// codex-driver.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { driverRequest } from "./codex-driver.ts";
import { codexFileOf, codexTurnsFile, readDriverState } from "./codex-driver-files.ts";

const DRIVER = fileURLToPath(new URL("./codex-driver.ts", import.meta.url));

/** A driver on the fake with CUES (the fake's script lines) and SPEC's fields over the defaults. */
function start(cues = [], spec = {}) {
  // A short dir: the control socket's path must stay under SOCKET_PATH_MAX.
  const dir = testTempDir("cd-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  codexShim(bin);
  const record = join(dir, "record.jsonl");
  const script = join(dir, "script.jsonl");
  const cue = (lines) => writeFileSync(script, lines.map((c) => JSON.stringify(c)).join("\n") + "\n");
  cue(cues);
  const full = {
    session: "slice-fable-1",
    cwd: dir,
    env: { FAKE_CODEX_RECORD: record, FAKE_CODEX_SCRIPT: script },
    model: "gpt-fake",
    prompt: "build the slice",
    hookArgs: ["-c", "hooks={ Stop = [] }", "--dangerously-bypass-hook-trust"],
    writable: [join(dir, "outbox"), join(dir, "loops")],
    log: join(dir, "session.log"),
    state: join(dir, "state.json"),
    socket: join(dir, "d.sock"),
    ...spec,
  };
  const specFile = join(dir, "spec.json");
  writeFileSync(specFile, JSON.stringify(full));
  // No sessions dir from the test's own env: the spec's env alone places the driver's readings.
  const { RISA_SESSIONS_DIR: _, ...env } = process.env;
  const run = () => {
    const child = spawnGroup(process.execPath, [DRIVER, specFile], {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...env, PATH: bin + delimiter + process.env.PATH },
    });
    return { child, exited: new Promise((r) => child.on("exit", (code) => r(code))) };
  };
  const { child, exited } = run();
  const state = () => readDriverState(full.state);
  const sent = (method) => fakeRecord(record).filter((m) => m.method === method);
  const ask = (req) => driverRequest(full.socket, req);
  const logged = () =>
    existsSync(full.log)
      ? readFileSync(full.log, "utf8")
          .split("\n")
          .filter((l) => l.startsWith('{"risa"'))
          .map((l) => JSON.parse(l))
      : [];
  return { spec: full, record, cue, exited, state, sent, ask, child, again: run, logged };
}

const wait = (cond) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () =>
      cond() ? resolve() : Date.now() - t0 > 10_000 ? reject(new Error("timed out")) : setTimeout(tick, 10);
    tick();
  });

const completed = (turnId, status = "completed") => ({
  method: "turn/completed",
  params: { threadId: "thread-fake-1", turn: { id: turnId, status } },
});

describe("codex-driver", () => {
  it("starts the thread with the spec, steers a running turn, starts one when idle, and stops by interrupting", async () => {
    const d = start();
    await wait(() => d.state()?.status === "running");
    expect(d.state()).toMatchObject({ threadId: "thread-fake-1", turnId: "turn-1" });
    const argv = fakeRecord(d.record).find((m) => m.argv).argv;
    expect(argv[0]).toBe("app-server");
    expect(argv).toEqual(expect.arrayContaining(d.spec.hookArgs));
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
    expect(await d.ask({ op: "stop" })).toMatchObject({ ok: true });
    expect(await d.exited).toBe(0);
    expect(d.sent("turn/interrupt")[0].params).toMatchObject({ turnId: "turn-2" });
    expect(existsSync(d.spec.socket)).toBe(false);
    expect(d.state().status).toBe("ended");
  });

  it("starts a turn when the steer is refused because the turn just ended", async () => {
    const d = start([{ on: "turn/steer", error: { code: -32600, message: "no active turn" } }]);
    await wait(() => d.state()?.status === "running");
    expect(await d.ask({ op: "input", text: "mail is waiting" })).toMatchObject({
      via: "start",
      turnId: "turn-2",
    });
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.sent("turn/start")).toHaveLength(2);
  });

  it("fails the input, starting no turn, when the steer is refused for any other reason", async () => {
    const d = start([{ on: "turn/steer", error: { code: -32602, message: "invalid params: input" } }]);
    await wait(() => d.state()?.status === "running");
    expect(await d.ask({ op: "input", text: "mail is waiting" })).toMatchObject({ ok: false });
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.sent("turn/start")).toHaveLength(1);
    expect(d.state()).toMatchObject({ status: "running", turnId: "turn-1" });
  });

  it("interrupts a running turn before closing app-server when sent SIGTERM", async () => {
    const d = start([{ on: "turn/interrupt", send: [completed("turn-1", "interrupted")] }]);
    await wait(() => d.state()?.status === "running");
    d.child.kill("SIGTERM");
    expect(await d.exited).toBe(143);
    // The fake exits when its stdin closes: a recorded interrupt came before the close.
    expect(d.sent("turn/interrupt")[0]?.params).toMatchObject({ turnId: "turn-1" });
    expect(d.state().status).toBe("ended");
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
      expect(await d.exited).toBe(0);
      await wait(() => !alive(grandchild) && !alive(server));
    } finally {
      for (const pid of [grandchild, server]) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });

  it("resumes the spec's thread, never starting one", async () => {
    const d = start([], { threadId: "thread-old-7" });
    await wait(() => d.state()?.status === "running");
    expect(d.state().threadId).toBe("thread-old-7");
    expect(d.sent("thread/resume")[0].params.threadId).toBe("thread-old-7");
    expect(d.sent("thread/start")).toHaveLength(0);
    expect(d.sent("turn/start")[0].params.threadId).toBe("thread-old-7");
  });

  it("ends, its state file saying so, when app-server dies under it", async () => {
    const d = start([{ on: "turn/steer", exit: 5 }]);
    await wait(() => d.state()?.status === "running");
    await d.ask({ op: "input", text: "mail is waiting" }).catch(() => {});
    expect(await d.exited).toBe(1);
    expect(d.state()).toMatchObject({ status: "ended" });
    expect(d.state().error).toMatch(/exited/);
    expect(existsSync(d.spec.socket)).toBe(false);
  });

  it("fails a request app-server never answers at its deadline", async () => {
    const d = start([{ on: "thread/start", raw: [] }], { requestMs: 300 });
    expect(await d.exited).toBe(1);
    expect(d.state()).toMatchObject({ status: "ended" });
    expect(d.state().error).toMatch(/thread\/start/);
  });

  it("exits, touching nothing, when another driver answers on its socket", async () => {
    const d = start();
    await wait(() => d.state()?.status === "running");
    const first = d.state().pid;
    const second = d.again();
    expect(await second.exited).not.toBe(0);
    expect(d.logged().some((l) => l.event === "refused" && l.error.includes(d.spec.socket))).toBe(true);
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true, state: { pid: first } });
    expect(d.state().pid).toBe(first);
    expect(d.sent("thread/start")).toHaveLength(1);
    expect(d.sent("thread/resume")).toHaveLength(0);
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
    await wait(() => d.state()?.status === "running");
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true, state: { pid: d.state().pid } });
  });

  it("raises a garbled state file's error naming the file", () => {
    const file = join(testTempDir("cg-"), "state.json");
    writeFileSync(file, "{not json");
    expect(() => readDriverState(file)).toThrow(`codex driver: bad state file ${file}: `);
  });

  it("logs once that a size isn't stored when the spec names no sessions dir", async () => {
    const usage = {
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "thread-fake-1",
        turnId: "turn-1",
        tokenUsage: { last: { inputTokens: 900, cachedInputTokens: 0 }, total: { inputTokens: 900 } },
      },
    };
    const d = start([{ on: "turn/steer", send: [usage, usage] }]);
    await wait(() => d.state()?.status === "running");
    await d.ask({ op: "input", text: "go" });
    await wait(() => d.logged().some((l) => l.event === "steered"));
    await d.ask({ op: "state" });
    expect(d.logged().filter((l) => /size not stored/.test(l.event))).toHaveLength(1);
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
    await wait(() => d.state()?.status === "running");
    await d.ask({ op: "input", text: "go" });
    const file = codexTurnsFile(dirname(d.spec.state), d.spec.session);
    await wait(() => existsSync(file) && readFileSync(file, "utf8").trim().split("\n").length >= 2);
    const lines = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.run, l.role, l.text])).toEqual([
      ["thread-fake-1", "user", "build the slice"],
      ["thread-fake-1", "assistant", "on it"],
    ]);
    expect(codexFileOf("/d", "n", "state.json")).toBe("/d/n.codex.state.json");
  });

  it("keeps running when the turns file cannot be written", async () => {
    const d = start([{ on: "turn/steer", send: items }]);
    mkdirSync(codexTurnsFile(dirname(d.spec.state), d.spec.session));
    await wait(() => d.state()?.status === "running");
    await d.ask({ op: "input", text: "go" });
    await wait(() => existsSync(d.spec.log) && readFileSync(d.spec.log, "utf8").includes("turn not stored"));
    expect(await d.ask({ op: "state" })).toMatchObject({ ok: true });
  });
});
