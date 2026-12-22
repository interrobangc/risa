// codex-driver.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { createMessage, listMessages, sessionMailbox } from "../asks/messages.ts";
import { MAIL_RETRY_MAX_MS, driverRequest, mailRetryMs, recordGate, sandboxDenial } from "./codex-driver.ts";
import {
  SOCKET_PATH_MAX,
  codexDraftFile,
  codexFileOf,
  codexTurnsFile,
  readDriverState,
} from "./codex-driver-files.ts";
import { codexFiles } from "../providers/adapters/codex.ts";

const DRIVER = fileURLToPath(new URL("./codex-driver.ts", import.meta.url));

// Sized from solo runs at a load of 12-15 on 16 cores (RISA-4359): a driver's start (node loading the driver, then
// the fake) takes ~3 s of it, a case with one start 2.5-8 s, the relaunching case three starts, 12 s. A parallel run
// slows each start several times, so a wait, an ask and a case get room over those, scaled for the load; a wait's
// bound stays under its case's, so a condition that never comes fails naming itself.
const WAIT_MS = 20_000;
const CASE = { timeout: scaledWait(40_000) };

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
    model: "gpt-fake",
    prompt: "build the slice",
    hookArgs: ["-c", "hooks={ Stop = [] }", "--dangerously-bypass-hook-trust"],
    writable: [join(dir, "outbox"), join(dir, "loops")],
    log: join(dir, "session.log"),
    state: join(dir, "state.json"),
    socket: join(dir, "d.sock"),
    ...spec,
    env: { FAKE_CODEX_RECORD: record, FAKE_CODEX_SCRIPT: script, ...spec.env },
  };
  const specFile = join(dir, "spec.json");
  writeFileSync(specFile, JSON.stringify(full));
  // No sessions dir from the test's own env: the spec's env alone places the driver's readings.
  const { RISA_SESSIONS_DIR: _, ...env } = process.env;
  // The latest run: a wait on the driver fails at once, naming the socket, when that run has exited (RISA-4384).
  let current;
  const run = () => {
    const child = spawnGroup(process.execPath, [DRIVER, specFile], {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...env, PATH: bin + delimiter + process.env.PATH },
    });
    const r = { child, gone: undefined };
    r.exited = new Promise((res) =>
      child.on("exit", (code, signal) => {
        r.gone = signal ? `signal ${signal}` : `code ${code}`;
        res(code);
      }),
    );
    current = r;
    return r;
  };
  const first = run();
  const { child } = first;
  const state = () => readDriverState(full.state);
  const sent = (method) => fakeRecord(record).filter((m) => m.method === method);
  const ask = (req) => driverRequest(full.socket, req, scaledWait(WAIT_MS));
  const logged = () =>
    existsSync(full.log)
      ? readFileSync(full.log, "utf8")
          .split("\n")
          .filter((l) => l.startsWith('{"risa"'))
          .map((l) => JSON.parse(l))
      : [];
  /** The last error the driver logged (its refusal names the socket), else "". */
  const lastError = () => logged().findLast((l) => l.error)?.error ?? "";
  /** Waits for the driver to run; one that exited first fails at once with its exit and last error. */
  const running = () =>
    wait(() => {
      if (current.gone)
        throw new Error(
          `codex driver on ${full.socket} exited (${current.gone}) before running: ${lastError()}`,
        );
      return state()?.status === "running";
    }, `codex driver on ${full.socket} running`);
  /** Run R's exit code, failing past a wait's bound naming the socket: a driver that never exits fails loudly. */
  const exit = (r = first) => {
    let timer;
    const ms = scaledWait(WAIT_MS);
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`codex driver on ${full.socket}: no exit in ${ms} ms`)), ms);
    });
    return Promise.race([r.exited, late]).finally(() => clearTimeout(timer));
  };
  return { spec: full, dir, record, cue, exit, running, state, sent, ask, child, again: run, logged };
}

const NAME = "slice-fable-1";
const STARTED = "2026-12-16T00:00:00Z";

/** A driver on the fake with CUES, its session record and mailbox; mail(text) files a message for it. */
function mailDriver(cues = []) {
  const main = join(testTempDir("cm-"), "m");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const d = start(cues, {
    mailPollMs: 50,
    env: { RISA_SESSIONS_DIR: sessions, RISA_CODEX_WAKE_MS: "600000" },
  });
  const writeRecord = () =>
    writeFileSync(
      join(sessions, `${NAME}.json`),
      JSON.stringify({ kind: "slice", cli: "codex", pid: d.state().pid, started: STARTED }),
    );
  const box = sessionMailbox(main, NAME);
  const mail = (text) =>
    createMessage(box, {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text,
      session: NAME,
    });
  const message = (id) => listMessages(box).find((m) => m.id === id);
  return { ...d, sessions, writeRecord, mail, message };
}

/** Polls COND until true, failing past a wait's bound naming WHAT; a COND that throws fails it at once. */
const wait = (cond, what = "a condition") =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const ms = scaledWait(WAIT_MS);
    const tick = () => {
      let met;
      try {
        met = cond();
      } catch (e) {
        return reject(e);
      }
      if (met) resolve();
      else if (Date.now() - t0 > ms) reject(new Error(`timed out after ${ms} ms waiting for ${what}`));
      else setTimeout(tick, 20);
    };
    tick();
  });

/** The driver's turns file's lines ([] before there is one). */
const turnLines = (d) => {
  const file = codexTurnsFile(dirname(d.spec.state), d.spec.session);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const completed = (turnId, status = "completed") => ({
  method: "turn/completed",
  params: { threadId: "thread-fake-1", turn: { id: turnId, status } },
});

describe("codex-driver", CASE, () => {
  it("starts the thread with the spec, steers a running turn, starts one when idle, and stops by interrupting", async () => {
    const d = start();
    await d.running();
    expect(d.state()).toMatchObject({ threadId: "thread-fake-1", turnId: "turn-1" });
    const argv = fakeRecord(d.record).find((m) => m.argv).argv;
    // The trust bypass is a global option: before the subcommand, never after it (RISA-4354).
    expect(argv).toEqual([
      "--dangerously-bypass-hook-trust",
      "app-server",
      "-c",
      "model_reasoning_effort=medium",
      "-c",
      "hooks={ Stop = [] }",
    ]);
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
    expect(await d.exit()).toBe(0);
    expect(d.sent("turn/interrupt")[0].params).toMatchObject({ turnId: "turn-2" });
    expect(existsSync(d.spec.socket)).toBe(false);
    expect(d.state().status).toBe("ended");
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
    await expect(d.running()).rejects.toThrow(`${socket} answers: another driver holds it`);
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
    await d.running();
    // The fake answers the steer before it sends the usages, so "steered" can come before either is read (RISA-4458):
    // wait for the line, then steer again, whose answer follows both usages, so every one of them has been read.
    const sizeLines = () => d.logged().filter((l) => /size not stored/.test(l.event));
    await d.ask({ op: "input", text: "go" });
    await wait(() => sizeLines().length > 0, "the size-not-stored line");
    await d.ask({ op: "input", text: "again" });
    await wait(() => d.logged().filter((l) => l.event === "steered").length === 2, "the second steer");
    expect(sizeLines()).toHaveLength(1);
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

  // The slice that stalled (RISA-4381): git's lock refused by the sandbox, the turn ending "completed".
  const LOCK = "fatal: Unable to create '/r/.git/worktrees/w/index.lock': Operation not permitted";
  const denied = (id, output, status = "failed") =>
    item({
      type: "commandExecution",
      id,
      command: "git commit -m x",
      status,
      exitCode: 128,
      aggregatedOutput: output,
    });

  it("files the first sandbox denial of a run with risa report, once, naming the session and the line", async () => {
    const d = start([
      {
        on: "turn/steer",
        send: [denied("c1", `warning: x\n${LOCK}\n`), denied("c2", "EPERM: mkdir '/h/.risa/workers'")],
      },
    ]);
    // A stub risa on the driver's PATH, writing its arguments one a line.
    const calls = join(d.dir, "risa-calls");
    writeFileSync(join(d.dir, "bin", "risa"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\n`);
    chmodSync(join(d.dir, "bin", "risa"), 0o755);
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => d.logged().some((l) => l.event === "sandbox denial reported"));
    const args = readFileSync(calls, "utf8").trim().split("\n");
    expect(args[0]).toBe("report");
    expect(args[1]).toContain("slice-fable-1");
    expect(args).toContain("--evidence");
    expect(args.join("\n")).toContain(LOCK);
    // One report a run: the second denial is not filed.
    expect(args.filter((a) => a === "report")).toHaveLength(1);
    expect(d.logged().filter((l) => l.event === "sandbox denial")).toHaveLength(1);
  });

  const interrupt = [{ on: "turn/interrupt", send: [completed("turn-1", "interrupted")] }];
  const stopIt = async (d, r) => {
    d.cue(interrupt);
    await d.ask({ op: "stop" });
    await d.exit(r);
    d.cue([{ on: "turn/steer", send: items }]);
  };

  // Three starts of the driver: three times a one-start case's room.
  it(
    "numbers a run's turns from 0, continues after a relaunch, and seeds a missing counter from the file",
    { timeout: scaledWait(3 * 40_000) },
    async () => {
      const d = start([{ on: "turn/steer", send: items }]);
      await d.running();
      await d.ask({ op: "input", text: "go" });
      await wait(
        () => existsSync(codexTurnsFile(dirname(d.spec.state), d.spec.session)) && turnLines(d).length >= 2,
      );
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
      // A state with no counter and two lines for the run starts at 2 again.
      const { nextN: _, ...bare } = d.state();
      writeFileSync(d.spec.state, JSON.stringify(bare) + "\n");
      const third = d.again();
      await d.running();
      await d.ask({ op: "input", text: "again" });
      await wait(() => turnLines(d).length >= 6);
      expect(turnLines(d).map((l) => l.n)).toEqual([0, 1, 2, 3, 4, 5]);
      await stopIt(d, third);
    },
  );

  it("seeds the counter past a torn turns line and logs it once", async () => {
    const d = start([{ on: "turn/steer", send: items }]);
    const file = codexTurnsFile(dirname(d.spec.state), d.spec.session);
    const good = (n) => JSON.stringify({ run: "thread-fake-1", n, role: "assistant", text: "x" });
    writeFileSync(file, [good(0), '{"run":"thread-fa', good(1)].join("\n") + "\n");
    await d.running();
    await d.ask({ op: "input", text: "go" });
    await wait(() => readFileSync(file, "utf8").trim().split("\n").length >= 4);
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(JSON.parse(lines[3]).n).toBe(2);
    const torn = d.logged().filter((e) => e.event === "turns line torn");
    expect(torn).toHaveLength(1);
    expect(torn[0]).toMatchObject({ file, run: "thread-fake-1", torn: 1, first: 2 });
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
  /** A driver whose first steer sends a user message and two deltas of agent item a1, its home under its dir. */
  const draftDriver = () => {
    const home = testTempDir("ch-");
    mkdirSync(join(home, ".risa"));
    const d = start([{ on: "turn/steer", send: [user, delta("on "), delta("it")] }], { env: { HOME: home } });
    return { ...d, home, draft: codexDraftFile(dirname(d.spec.state), d.spec.session) };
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
    expect(existsSync(join(d.home, ".risa", "state-tender.wake"))).toBe(true);
    d.cue([{ on: "turn/steer", send: [done] }]);
    await d.ask({ op: "input", text: "more" });
    await wait(() => turnLines(d).length >= 2);
    expect(turnLines(d).map((l) => [l.n, l.role, l.text])).toEqual([
      [0, "user", "go"],
      [1, "assistant", "on it"],
    ]);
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

describe("codex-driver mail", CASE, () => {
  const SECRET = "the orchestrator's private words";
  const shown = (m) => (m.shownTo ?? []).some((w) => w.session === NAME && w.started === STARTED);
  const texts = (msgs) => msgs.map((m) => m.params.input[0].text);

  it("steers a message filed while a turn runs into it, then marks it delivered and shown, once", async () => {
    const d = mailDriver();
    await d.running();
    d.writeRecord();
    const { id } = d.mail(SECRET);
    await wait(() => d.sent("turn/steer").length === 1);
    expect(d.sent("turn/steer")[0].params.expectedTurnId).toBe("turn-1");
    expect(texts(d.sent("turn/steer"))[0]).toContain(SECRET);
    await wait(() => shown(d.message(id)));
    expect(d.message(id).deliveredAt).toBeTruthy();
    await sleep(300);
    expect(d.sent("turn/steer")).toHaveLength(1);
    expect(d.sent("turn/start")).toHaveLength(1);
  });

  it.each([
    ["is ended", (pid) => ({ pid, ended: true })],
    ["names another pid", (pid) => ({ pid: pid + 1 })],
  ])(
    "claims nothing filed once the record %s during a run, its last verdict mine (RISA-4261)",
    async (_, turned) => {
      const d = mailDriver();
      await d.running();
      d.writeRecord();
      const first = d.mail(SECRET);
      // The hand-over read the record: its verdict, mine, is kept for the running thread's looks.
      await wait(() => shown(d.message(first.id)));
      writeFileSync(
        join(d.sessions, `${NAME}.json`),
        JSON.stringify({ kind: "slice", cli: "codex", started: STARTED, ...turned(d.state().pid) }),
      );
      const { id } = d.mail("a later message");
      await sleep(500);
      expect(d.message(id).deliveredAt).toBeFalsy();
      expect(shown(d.message(id))).toBe(false);
      expect(d.sent("turn/steer")).toHaveLength(1);
    },
  );

  it("starts a turn carrying a message filed while idle", async () => {
    const d = mailDriver([{ on: "turn/start", send: [completed("turn-1")] }]);
    // Idle once the prompt's turn ended (the thread is idle a moment before it starts).
    await wait(() => d.state()?.turnId === "turn-1" && d.state().status === "idle");
    d.cue([]);
    d.writeRecord();
    const { id } = d.mail(SECRET);
    await wait(() => d.sent("turn/start").length === 2);
    expect(texts(d.sent("turn/start"))[1]).toContain(SECRET);
    await wait(() => shown(d.message(id)));
    await sleep(300);
    expect(d.sent("turn/start")).toHaveLength(2);
    expect(d.sent("turn/steer")).toHaveLength(0);
  });

  it("starts a turn with the message when its steer is refused", async () => {
    const d = mailDriver([{ on: "turn/steer", error: { code: -32600, message: "no active turn" } }]);
    await d.running();
    d.writeRecord();
    const { id } = d.mail(SECRET);
    await wait(() => d.sent("turn/start").length === 2);
    expect(texts(d.sent("turn/start"))[1]).toContain(SECRET);
    await wait(() => shown(d.message(id)));
  });

  it("releases a message it failed to hand over, undelivered and unshown, and hands it over on a later look", async () => {
    const d = mailDriver();
    await d.running();
    const refused = { error: { code: -32600, message: "refused" } };
    // A refusal on a live turn falls back to no start (RISA-4142): the steer alone fails the hand-over.
    d.cue([{ on: "turn/steer", ...refused }]);
    d.writeRecord();
    const { id } = d.mail(SECRET);
    await wait(() => d.sent("turn/steer").length >= 1);
    // An unreadable record stops the looks: the released message is left as the hook would find it.
    writeFileSync(join(d.sessions, `${NAME}.json`), "{");
    await sleep(300);
    expect(d.message(id).deliveredAt).toBeFalsy();
    expect(shown(d.message(id))).toBe(false);
    d.cue([]);
    d.writeRecord();
    await wait(() => shown(d.message(id)));
    expect(texts(d.sent("turn/steer")).at(-1)).toContain(SECRET);
  });

  it("logs a run of failed hand-overs once and backs off between them, doubling up to its cap", async () => {
    expect([0, 1, 2, 3].map((n) => mailRetryMs(n, 50))).toEqual([0, 50, 100, 200]);
    expect(mailRetryMs(40, 5_000)).toBe(MAIL_RETRY_MAX_MS);
    const d = mailDriver();
    await d.running();
    const refused = { error: { code: -32600, message: "refused" } };
    d.cue([
      { on: "turn/steer", ...refused },
      { on: "turn/start", ...refused },
    ]);
    d.writeRecord();
    const { id } = d.mail(SECRET);
    await wait(() => d.sent("turn/steer").length >= 3);
    const log = () => readFileSync(d.spec.log, "utf8");
    expect(log().split("mail not handed over").length - 1).toBe(1);
    d.cue([]);
    await wait(() => shown(d.message(id)));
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

describe("recordGate", () => {
  /** A gate over a record that says RECORD.says, counting its reads, on a clock the test moves. */
  const gated = () => {
    const record = { says: { mine: null }, reads: 0, now: 0 };
    const gate = recordGate(
      () => (record.reads++, record.says),
      (says) => says !== "unsure",
      60_000,
      () => record.now,
    );
    return { record, gate };
  };
  it("reads the record at most once over the looks that may not hand mail over", () => {
    const { record, gate } = gated();
    for (let i = 0; i < 20; i++, record.now += 50) expect(gate(false)).toEqual({ mine: null });
    expect(record.reads).toBe(1);
  });
  it("sees a session ended during a run on the first look that may hand mail over or wake", () => {
    const { record, gate } = gated();
    gate(false);
    record.says = { end: "the session's record is ended" };
    record.now += 50;
    expect(gate(false)).toEqual({ mine: null });
    record.now += 50;
    expect(gate(true)).toEqual({ end: "the session's record is ended" });
  });
});
