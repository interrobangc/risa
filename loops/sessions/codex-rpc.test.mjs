// codex-rpc.ts against the fake app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH.
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { RPC_FAULT, connect } from "./codex-rpc.ts";

/** A fake app-server child with CUES (the script file's lines); its record file. */
function start(cues = []) {
  const dir = testTempDir("codex-rpc-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  codexShim(bin);
  const record = join(dir, "record.jsonl");
  const script = join(dir, "script.jsonl");
  writeFileSync(script, cues.map((c) => JSON.stringify(c)).join("\n") + "\n");
  const child = spawnGroup("codex", ["app-server"], {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      PATH: bin + delimiter + process.env.PATH,
      FAKE_CODEX_RECORD: record,
      FAKE_CODEX_SCRIPT: script,
    },
  });
  return { child, record };
}

const wait = (cond) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () =>
      cond() ? resolve() : Date.now() - t0 > 10_000 ? reject(new Error("timed out")) : setTimeout(tick, 10);
    tick();
  });

describe("codex-rpc", () => {
  it("sends initialize first, then initialized, and matches two in-flight replies to their own requests", async () => {
    // The first request (id 2, after initialize's 1) gets no reply until the second's has gone out.
    const { child, record } = start([
      { on: "thread/resume", raw: [] },
      { on: "turn/start", send: [{ id: 2, result: { thread: { id: "t-a" } } }] },
    ]);
    const rpc = await connect(child);
    const [a, b] = await Promise.all([
      rpc.request("thread/resume", { threadId: "t-a" }),
      rpc.request("turn/start", { threadId: "t-a", input: [] }),
    ]);
    rpc.close();
    expect([a.thread?.id, b.turn?.id]).toEqual(["t-a", "turn-1"]);
    const methods = fakeRecord(record)
      .filter((m) => m.method)
      .map((m) => m.method);
    expect(methods.slice(0, 3)).toEqual(["initialize", "initialized", "thread/resume"]);
    expect(fakeRecord(record).find((m) => m.method === "initialize").params.clientInfo.name).toBe("risa");
  });

  it("delivers a notification to its subscriber and declines an approval request", async () => {
    const cue = {
      on: "turn/start",
      send: [
        { method: "turn/completed", params: { threadId: "t", turn: { id: "turn-1", status: "completed" } } },
        { id: 900, method: "item/commandExecution/requestApproval", params: { command: "ls" } },
        { id: 901, method: "execCommandApproval", params: { command: ["ls"] } },
        { id: 902, method: "item/tool/call", params: { tool: "x" } },
        { id: 903, method: "item/permissions/requestApproval", params: { permissions: {} } },
      ],
    };
    const { child, record } = start([cue]);
    const rpc = await connect(child);
    const seen = [];
    rpc.on("turn/completed", (p) => seen.push(p));
    await rpc.request("turn/start", { threadId: "t", input: [] });
    const reply = (id) => fakeRecord(record).find((m) => m.id === id && !m.method);
    await wait(() => seen.length === 1 && [900, 901, 902, 903].every(reply));
    rpc.close();
    expect(seen[0].turn.id).toBe("turn-1");
    expect(reply(900).result.decision).toBe("decline");
    expect(reply(901).result.decision).toBe("denied");
    expect(reply(902).error.message).toMatch(/declines item\/tool\/call/);
    expect(reply(903).result).toEqual({ permissions: {} });
  });

  it("reports a stdout line that isn't JSON and rejects the request whose reply it garbles", async () => {
    const { child } = start([{ on: "turn/steer", raw: ["a log line", '{"id":2,"result":{"turnId":'] }]);
    const rpc = await connect(child);
    const faults = [];
    rpc.on(RPC_FAULT, (f) => faults.push(f));
    await expect(
      rpc.request("turn/steer", { threadId: "t", expectedTurnId: "x", input: [] }),
    ).rejects.toThrow(/reply to request 2 isn't JSON/);
    rpc.close();
    expect(faults.map((f) => f.line)).toEqual(["a log line", '{"id":2,"result":{"turnId":']);
  });

  it("never fails a pending request over a garbled server request that carries its id", async () => {
    const garbled = '{"id":2,"method":"item/commandExecution/requestApproval","params":';
    const { child } = start([
      { on: "turn/steer", raw: [garbled], send: [{ id: 2, result: { turnId: "x" } }] },
    ]);
    const rpc = await connect(child);
    const faults = [];
    rpc.on(RPC_FAULT, (f) => faults.push(f));
    const reply = await rpc.request("turn/steer", { threadId: "t", expectedTurnId: "x", input: [] });
    rpc.close();
    expect(reply.turnId).toBe("x");
    expect(faults.map((f) => f.line)).toEqual([garbled]);
  });

  it("rejects a pending request, naming the exit, when the app-server exits", async () => {
    const { child } = start([{ on: "turn/interrupt", exit: 3 }]);
    const rpc = await connect(child);
    await expect(rpc.request("turn/interrupt", { threadId: "t", turnId: "x" })).rejects.toThrow(
      /exited \(code 3\)/,
    );
  });
});
