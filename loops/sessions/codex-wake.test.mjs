// codex-driver.ts's wake of an idle thread (the timer, its record's end, mail in the start's slack; other mail: codex-driver.test.mjs) against the fake app-server as `codex`
// on PATH; and the two Codex prefaces' turn line (agent-cli.ts codexPreface).
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { createMessage, sessionMailbox } from "../asks/messages.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { ONE_SHOT_TURN_LINE, codexPreface } from "./agent-cli.ts";
import { CARRY_ON_TEXT } from "./codex-driver.ts";
import { readDriverState } from "./codex-driver-files.ts";
import { START_SLACK_MS } from "./sessions.ts";

const DRIVER = fileURLToPath(new URL("./codex-driver.ts", import.meta.url));
const NAME = "slice-fable-1";

// Sized as codex-driver.test.mjs's (RISA-4359, RISA-4362): a driver's start takes seconds of a busy machine's time,
// so a wait gets scaledWait(20 s) and a case scaledWait(40 s), the wait's bound under its case's so a condition
// that never comes fails naming itself. The start's slack, counted from the driver's own start, is scaled with them,
// or a slow start's idle comes past it and the in-slack cases see the driver end.
const WAIT_MS = 20_000;
const CASE = { timeout: scaledWait(40_000) };

/** A driver on the fake whose turns end at once (CUES: the fake's script lines), waking every WAKEMS; SLACKMS: its start's slack. */
function start({
  wakeMs = 60_000,
  cues = [{ on: "turn/start", send: [completed("turn-1")] }],
  slackMs = scaledWait(START_SLACK_MS),
} = {}) {
  // A short dir: the control socket's path must stay under SOCKET_PATH_MAX.
  const dir = testTempDir("cw-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  codexShim(bin);
  const main = join(dir, "m");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const record = join(dir, "record.jsonl");
  const script = join(dir, "script.jsonl");
  writeFileSync(script, cues.map((c) => JSON.stringify(c)).join("\n") + "\n");
  const spec = {
    session: NAME,
    cwd: dir,
    env: {
      FAKE_CODEX_RECORD: record,
      FAKE_CODEX_SCRIPT: script,
      RISA_SESSIONS_DIR: sessions,
      RISA_CODEX_WAKE_MS: String(wakeMs),
    },
    model: "gpt-fake",
    prompt: "build the slice",
    hookArgs: ["--dangerously-bypass-hook-trust"],
    writable: [join(dir, "outbox")],
    log: join(dir, "session.log"),
    state: join(dir, "state.json"),
    socket: join(dir, "d.sock"),
    mailPollMs: 50,
    startSlackMs: slackMs,
  };
  const specFile = join(dir, "spec.json");
  writeFileSync(specFile, JSON.stringify(spec));
  const child = spawnGroup(process.execPath, [DRIVER, specFile], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const state = () => readDriverState(spec.state);
  const turns = () => fakeRecord(record).filter((m) => m.method === "turn/start");
  const appServerPid = () => fakeRecord(record).find((m) => m.argv)?.pid;
  /** The session's record, naming the driver's pid unless PID says otherwise. */
  const writeRecord = (fields = {}) =>
    writeFileSync(
      join(sessions, `${NAME}.json`),
      JSON.stringify({
        kind: "slice",
        cli: "codex",
        pid: state().pid,
        started: "2026-12-16T00:00:00Z",
        ...fields,
      }),
    );
  /** Files TEXT in the session's mailbox. */
  const mail = (text) =>
    createMessage(sessionMailbox(main, NAME), {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text,
      session: NAME,
    });
  return { exited, state, turns, appServerPid, writeRecord, mail };
}

function completed(turnId) {
  return {
    method: "turn/completed",
    params: { threadId: "thread-fake-1", turn: { id: turnId, status: "completed" } },
  };
}

const wait = (cond) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const ms = scaledWait(WAIT_MS);
    const tick = () =>
      cond() ? resolve() : Date.now() - t0 > ms ? reject(new Error("timed out")) : setTimeout(tick, 20);
    tick();
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("codex-driver wake", CASE, () => {
  it("starts a carry-on turn on an idle thread with no mail once the wake interval passes", async () => {
    const d = start({ wakeMs: 200 });
    await wait(() => d.state()?.status === "idle");
    d.writeRecord();
    await wait(() => d.turns().length === 2);
    expect(d.turns()[1].params.input[0].text).toBe(CARRY_ON_TEXT);
  });

  it("gives a running thread no carry-on turn", async () => {
    const d = start({ wakeMs: 100, cues: [] });
    await wait(() => d.state()?.status === "running");
    d.writeRecord();
    await sleep(600);
    expect(d.turns()).toHaveLength(1);
    expect(d.state().status).toBe("running");
  });

  it.each([
    ["ended", { ended: "2026-12-16T01:00:00Z" }],
    ["naming another pid", { pid: 999_999 }],
  ])("exits at its next wake, closing app-server, when its record is %s", async (_, fields) => {
    const d = start({ wakeMs: 200, slackMs: 1 });
    await wait(() => d.state()?.status === "idle");
    d.writeRecord(fields);
    expect(await d.exited).toBe(0);
    expect(d.turns()).toHaveLength(1);
    expect(d.state().status).toBe("ended");
    await wait(() => !alive(d.appServerPid()));
  });

  // Idle once the prompt's turn ended (the thread is idle a moment before it starts).
  const idle = (d) => wait(() => d.state()?.turnId === "turn-1" && d.state().status === "idle");

  it.each([
    ["names another pid", {}],
    ["is the ended one of another pid", { ended: "2026-12-16T01:00:00Z" }],
  ])(
    "keeps mail while its record %s in the start's slack, handing it over once it names it",
    async (_, f) => {
      const d = start();
      await idle(d);
      d.writeRecord({ pid: 999_999, ...f });
      d.mail("the lander is waiting");
      await sleep(500);
      expect(d.state().status).toBe("idle");
      expect(d.turns()).toHaveLength(1);
      d.writeRecord();
      await wait(() => d.turns().length === 2);
      expect(d.turns()[1].params.input[0].text).toContain("the lander is waiting");
    },
  );

  it("ends with mail waiting when its record names another pid past the start's slack", async () => {
    const d = start({ slackMs: 1 });
    await idle(d);
    d.writeRecord({ pid: 999_999 });
    d.mail("the lander is waiting");
    expect(await d.exited).toBe(0);
    expect(d.turns()).toHaveLength(1);
  });
});

describe("codexPreface", () => {
  it("drops the never-end-your-turn line from the long-run preface; the one-shot preface keeps it", () => {
    expect(codexPreface("long")).not.toContain(ONE_SHOT_TURN_LINE);
    expect(codexPreface("one-shot")).toContain(ONE_SHOT_TURN_LINE);
  });
});
