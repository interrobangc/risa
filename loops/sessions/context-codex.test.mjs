// The live readings of a Codex session (offload-codex-app-server-1 slice 4): the driver, on the fake
// app-server (loops/test-support/fake-codex-app-server.ts) as `codex` on PATH, stores app-server's token usage
// as the session's size, which the session's context hook sizes it by, and writes app-server's rate-limit
// snapshots as the session's usage reading under `codex:<home>`. Every session, home and figure is made up.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { codexShim } from "../test-support/fake-codex-app-server.ts";
import { codexAccount, readReadings, readUsage } from "../cost/usage.ts";
import { codexSize, contextDirOf, sizeRecord } from "./context.ts";
import { driverRequest } from "./codex-driver.ts";
import { readDriverState } from "./codex-driver-files.ts";
import { runSliceHook, sliceReminder } from "./slice-context.ts";

const DRIVER = fileURLToPath(new URL("./codex-driver.ts", import.meta.url));
const NAME = "slice-demo-1";
const THREAD = "thread-fake-1";
// Unix seconds, as app-server sends resetsAt; years ahead, so the merge never drops them as past.
const FIVE_RESET = Date.parse("2036-12-01T14:00:00Z") / 1000;
const WEEK_RESET = Date.parse("2036-12-05T09:00:00Z") / 1000;
// Sized as codex-driver.test.mjs's (RISA-4359, RISA-4362): a driver's start takes seconds of a busy machine's time,
// so a wait and an ask get scaledWait(20 s) and a case scaledWait(40 s), a wait's bound under its case's.
const WAIT_MS = 20_000;
const CASE = { timeout: scaledWait(40_000) };

const usage = (input, cached) => ({
  method: "thread/tokenUsage/updated",
  params: {
    threadId: THREAD,
    turnId: "turn-1",
    tokenUsage: {
      total: { inputTokens: input * 3, cachedInputTokens: cached * 3, outputTokens: 30 },
      last: { inputTokens: input, cachedInputTokens: cached, outputTokens: 10 },
    },
  },
});
const limits = (snapshot) => ({ method: "account/rateLimits/updated", params: { rateLimits: snapshot } });
const win = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });

/** A driver on the fake with CUES (the fake's script lines). */
function start(cues) {
  const dir = testTempDir("cx-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  codexShim(bin);
  const sessions = join(dir, ".sessions");
  mkdirSync(sessions);
  const script = join(dir, "script.jsonl");
  writeFileSync(script, cues.map((c) => JSON.stringify(c)).join("\n") + "\n");
  const env = {
    FAKE_CODEX_SCRIPT: script,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: "launch-1",
    CODEX_HOME: "/x/fictional-codex",
    HOME: dir,
  };
  const spec = {
    session: NAME,
    cwd: dir,
    env,
    model: "gpt-fake",
    prompt: "build the slice",
    hookArgs: [],
    writable: [],
    log: join(dir, "session.log"),
    state: join(dir, "state.json"),
    socket: join(dir, "d.sock"),
    // The fake never ends an interrupted turn: a stop waits only this.
    stopGraceMs: 50,
  };
  const specFile = join(dir, "spec.json");
  writeFileSync(specFile, JSON.stringify(spec));
  spawnGroup(process.execPath, [DRIVER, specFile], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
  });
  const usageDir = join(dir, ".usage");
  const ask = (req) => driverRequest(spec.socket, req, scaledWait(WAIT_MS));
  const stop = () => ask({ op: "stop" });
  return { dir, sessions, env, usageDir, ask, stop, state: () => readDriverState(spec.state) };
}

const wait = (cond) =>
  new Promise((resolve, reject) => {
    const t0 = Date.now();
    const ms = scaledWait(WAIT_MS);
    const tick = () =>
      cond() ? resolve() : Date.now() - t0 > ms ? reject(new Error("timed out")) : setTimeout(tick, 20);
    tick();
  });

/** The Codex slice's hook output for one finished Bash call; Codex hands no Claude transcript. */
function hook(d, pid) {
  const record = {
    pid,
    kind: "slice",
    headless: true,
    cli: "codex",
    sessionId: THREAD,
    launchId: "launch-1",
  };
  writeFileSync(join(d.sessions, `${NAME}.json`), JSON.stringify(record));
  const input = {
    hook_event_name: "PostToolUse",
    session_id: THREAD,
    cwd: d.dir,
    tool_name: "Bash",
    tool_input: { command: "ls" },
    tool_response: "",
  };
  return runSliceHook(JSON.stringify(input), d.env);
}

describe("a Codex session's live size", CASE, () => {
  it("is app-server's last input or cached input, which the hook records and reminds on past soft", async () => {
    const d = start([{ on: "turn/start", send: [usage(180_000, 179_000)] }]);
    await wait(() => d.state()?.status === "running");
    const pid = d.state().pid;
    await wait(() => codexSize(d.sessions, NAME, pid) !== null);
    expect(codexSize(d.sessions, NAME, pid)).toBe(180_000);
    // Another pid's (a rotated session's) size isn't this one's.
    expect(codexSize(d.sessions, NAME, pid + 1)).toBeNull();
    expect(JSON.parse(hook(d, pid)).hookSpecificOutput).toEqual({
      hookEventName: "PostToolUse",
      additionalContext: sliceReminder(180_000),
    });
    expect(sizeRecord(contextDirOf(d.sessions), NAME, pid)).toMatchObject({ size: 180_000 });
    await d.stop();
  });

  it("is silent under soft, sizing by cached input when it is the larger", async () => {
    const d = start([{ on: "turn/start", send: [usage(100, 170_000)] }]);
    await wait(() => d.state()?.status === "running");
    const pid = d.state().pid;
    await wait(() => codexSize(d.sessions, NAME, pid) !== null);
    expect(hook(d, pid)).toBe("");
    expect(sizeRecord(contextDirOf(d.sessions), NAME, pid)).toMatchObject({ size: 170_000 });
    await d.stop();
  });
});

describe("a Codex session's usage reading", CASE, () => {
  // Notifications are handled in order: once the size pushed after them is stored, they are in.
  const after = (d, pid, size) => wait(() => codexSize(d.sessions, NAME, pid) === size);

  it("takes the read at start, then each pushed snapshot under codex:<home>, by window length and limit id", async () => {
    // The read's reply is the fake's own: limit id codex, 10% of the five-hour, 20% of the weekly.
    const d = start([
      {
        on: "turn/steer",
        send: [
          // A window of another length is skipped; the five-hour one is taken.
          limits({ limitId: null, primary: win(42, 300, FIVE_RESET), secondary: win(88, 60, WEEK_RESET) }),
          // Another meter: nothing of it lands under codex:<home>.
          limits({ limitId: "codex_other", primary: win(99, 300, FIVE_RESET) }),
          usage(5_000, 0),
        ],
      },
    ]);
    await wait(() => d.state()?.status === "running");
    const pid = d.state().pid;
    const env = { ...d.env, RISA_USAGE_DIR: d.usageDir };
    const account = codexAccount(env);
    await wait(() => existsSync(d.usageDir) && readReadings(d.usageDir).length > 0);
    const [first] = readReadings(d.usageDir);
    expect(first).toMatchObject({ session: NAME, pid, account });
    expect(first.windows.fiveHour).toMatchObject({
      percent: 10,
      resetsAt: new Date(2_000_000_000_000).toISOString(),
    });
    expect(first.windows.sevenDay).toMatchObject({
      percent: 20,
      resetsAt: new Date(2_100_000_000_000).toISOString(),
    });

    await d.ask({ op: "input", text: "mail is waiting" });
    await after(d, pid, 5_000);
    const [r] = readReadings(d.usageDir);
    expect(r.windows.fiveHour).toMatchObject({ percent: 42, resetsAt: "2036-12-01T14:00:00.000Z" });
    expect(r.windows.sevenDay).toMatchObject({ percent: 20 });
    const now = Date.parse(r.windows.fiveHour.at);
    expect(readUsage(d.usageDir, { env, now, account })?.fiveHour).toMatchObject({
      percent: 42,
      resetsAt: FIVE_RESET * 1000,
    });
    await d.stop();
  });

  it("writes nothing for a snapshot of another limit id alone", async () => {
    const d = start([
      // No reply to the read: only the pushed snapshot could write.
      { on: "account/rateLimits/read", raw: [] },
      {
        on: "turn/start",
        send: [limits({ limitId: "codex_other", primary: win(99, 300, FIVE_RESET) }), usage(5_000, 0)],
      },
    ]);
    await wait(() => d.state()?.status === "running");
    await after(d, d.state().pid, 5_000);
    expect(existsSync(d.usageDir)).toBe(false);
    await d.stop();
  });
});
