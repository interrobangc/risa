// codex-driver.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { driverRequest, readDriverState } from "./codex-driver.ts";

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
  const child = spawnGroup(process.execPath, [DRIVER, specFile], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const state = () => readDriverState(full.state);
  const sent = (method) => fakeRecord(record).filter((m) => m.method === method);
  const ask = (req) => driverRequest(full.socket, req);
  return { spec: full, record, cue, exited, state, sent, ask };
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
});
