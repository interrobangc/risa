// driver.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../../test-support/fake-codex-app-server.ts";
import { driverRequest } from "./control.ts";
import { sandboxDenial } from "./driver.ts";
import { SOCKET_PATH_MAX, codexDraftFile, codexFileOf, codexTurnsFile, readDriverState } from "./files.ts";
import { codexFiles } from "../adapters/codex.ts";
import { CARRY_ON_TEXT, MAX_BLIND_WAKES } from "./wake.ts";

const DRIVER = fileURLToPath(new URL("./driver.ts", import.meta.url));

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

/** A stand-in companion: it keeps what it is told, after its own pid, in TOLD, and says each new line of SAY. */
const STAND_IN = `
const fs = require("node:fs");
const [told, say, at] = process.argv.slice(1);
const keep = (l) => fs.appendFileSync(told, l + "\\n");
keep(JSON.stringify({ companion: process.pid }));
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  const lines = buf.split("\\n");
  buf = lines.pop();
  lines.forEach(keep);
});
process.stdin.on("end", () => process.exit(0));
setInterval(() => {
  const said = fs.existsSync(at) ? Number(fs.readFileSync(at, "utf8")) : 0;
  const lines = fs.existsSync(say) ? fs.readFileSync(say, "utf8").split("\\n").filter(Boolean) : [];
  if (lines.length === said) return;
  fs.writeFileSync(at, String(lines.length));
  for (const l of lines.slice(said)) fs.writeSync(1, l + "\\n");
}, 20);
`;

/** A driver with the stand-in companion: what it told (`told`, by kind), and `say` to have it say one line. */
function withCompanion(cues = [], spec = {}) {
  const dir = testTempDir("cc-");
  const [told, said, at] = ["told", "say", "at"].map((f) => join(dir, f));
  const d = start(cues, {
    companion: [process.execPath, "-e", STAND_IN, told, said, at],
    companionRestartMs: 20,
    ...spec,
  });
  const lines = () => fakeRecord(told);
  return {
    ...d,
    told: (/** @type {string} */ kind) => lines().filter((l) => l.tell === kind),
    pids: () => lines().flatMap((l) => (l.companion ? [l.companion] : [])),
    say: (/** @type {object} */ s) => appendFileSync(said, `${JSON.stringify(s)}\n`),
  };
}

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
      { id: "given", note: { of: 3 }, state: "taken", via: "steer" },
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

  it("tries a companion it gave up again when the thread is next due, its held texts told, and takes it back", async () => {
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
    const turns = d.sent("turn/start").length;
    appendFileSync(said, `${JSON.stringify({ say: "wake" })}\n`);
    await wait(() => d.sent("turn/start").length > turns, "a carry-on turn");
    expect(d.state().companion).toBeUndefined();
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

  it("tells one that runs again without a word yet when the thread is due after another turn (RISA-4847)", async () => {
    const dir = testTempDir("cq-");
    const [told, said, at, repaired] = ["told", "say", "at", "repaired"].map((f) => join(dir, f));
    const body = `if (!require("node:fs").existsSync(process.argv[4])) process.exit(1);${STAND_IN}`;
    const ends = Array.from({ length: 40 }, (_, i) => completed(`turn-${i + 1}`));
    const d = start([{ on: "turn/start", send: ends }], {
      companion: [process.execPath, "-e", body, told, said, at, repaired],
      companionRestartMs: 20,
      env: { RISA_CODEX_WAKE_MS: "1500" },
    });
    await wait(() => d.state()?.companion === "gone", "the companion given up");
    writeFileSync(repaired, "");
    await wait(() => fakeRecord(told).some((l) => l.tell === "hello"), "the companion's hello");
    await d.ask({ op: "input", text: "go" });
    await wait(
      () => fakeRecord(told).some((l) => l.tell === "idle" && l.due),
      "the companion told it is due",
    );
    expect(d.state().companion).toBe("gone");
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
