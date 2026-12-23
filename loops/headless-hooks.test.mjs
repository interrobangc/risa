// The hooks of a headless session (RISA-438): the heartbeat, the size watch and the
// status line take the session's pid from its record (heartbeat.ts sessionPidFor)
// when the daemon's environment has none. Fictional records in temporary folders: no
// real session, transcript or .loops.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runHook } from "./sessions/context.ts";
import { sessionPidFor } from "./sessions/heartbeat.ts";
import { pidIn } from "./commands/usage-front.ts";
import * as usage from "./usage/door.ts";
import { childEnv } from "./test-support/test-env.mjs";

/** The status line as its front runs it: the pid from the session's record. */
const runStatusLine = (raw, env) => usage.runStatusLine(raw, { env, pidOf: pidIn(env) });

const PID = 99_999_998;
const SESSION_ID = "0f1e2d3c-0000-4000-8000-00000000fic1";
const OTHER_ID = "9a8b7c6d-0000-4000-8000-00000000fic2";
const NAME = "plan-fictional";

const assistant = (input, read) =>
  JSON.stringify({
    type: "assistant",
    message: { usage: { input_tokens: input, cache_read_input_tokens: read, output_tokens: 1 } },
  });

const roots = [];
let main, sessions, transcript, home;
beforeEach(() => {
  const root = realpathSync(tempDir("headless-hooks-"));
  roots.push(root);
  main = join(root, "main", ".loops");
  sessions = join(main, ".sessions");
  transcript = join(root, "t.jsonl");
  // A temp HOME: the hooks read the machine's account and config under it, never the real one's.
  home = join(root, "home");
  mkdirSync(home);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(transcript, assistant(100, 50_000));
});
afterAll(() => {
  for (const r of roots) removeTemp(r);
});

const record = (fields) =>
  writeFileSync(
    join(sessions, `${NAME}.json`),
    JSON.stringify({ pid: PID, kind: "plan", started: new Date().toISOString(), ...fields }),
  );
const headless = () => record({ headless: "true", sessionId: SESSION_ID, bgId: SESSION_ID.slice(0, 8) });
const env = (extra = {}) =>
  childEnv({
    PATH: process.env.PATH,
    HOME: home,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: SESSION_ID,
    RISA_SESSION_PID: "",
    ...extra,
  });
const post = (sessionId) =>
  JSON.stringify({
    hook_event_name: "PostToolUse",
    session_id: sessionId,
    transcript_path: transcript,
    cwd: join(main, "plan-fictional"),
    tool_name: "Read",
    tool_use_id: "toolu_1",
  });
const status = (sessionId) =>
  JSON.stringify({
    session_id: sessionId,
    transcript_path: transcript,
    cwd: "/nowhere",
    model: { id: "claude-test", display_name: "Test" },
    rate_limits: { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 } },
  });
const json = (...p) => JSON.parse(readFileSync(join(main, ...p), "utf8"));
const has = (...p) => existsSync(join(main, ...p));

describe("sessionPidFor", () => {
  const rec = { pid: PID, headless: "true", sessionId: SESSION_ID };
  const input = { session_id: SESSION_ID };
  it("a set RISA_SESSION_PID must be the record's", () => {
    expect(sessionPidFor({ RISA_SESSION_PID: String(PID) }, { pid: PID }, {})).toBe(PID);
    expect(sessionPidFor({ RISA_SESSION_PID: "77" }, rec, input)).toBeNull();
  });
  it("with none, a headless record is the session's only for its own session_id", () => {
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, rec, input)).toBe(PID);
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, { ...rec, headless: true }, input)).toBe(PID);
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, rec, { session_id: OTHER_ID })).toBeNull();
    expect(sessionPidFor({ RISA_SESSION_ID: OTHER_ID }, rec, { session_id: OTHER_ID })).toBeNull();
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, { ...rec, headless: undefined }, input)).toBeNull();
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, null, input)).toBeNull();
    expect(sessionPidFor({}, rec, JSON.stringify(input))).toBeNull();
    // RISA-2577: --bg gave the session another id than the launcher's (the env's, launchId).
    const bgRec = { ...rec, sessionId: OTHER_ID, launchId: SESSION_ID };
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, bgRec, { session_id: OTHER_ID })).toBe(PID);
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, bgRec, input)).toBe(PID);
    expect(sessionPidFor({ RISA_SESSION_ID: OTHER_ID }, bgRec, { session_id: OTHER_ID })).toBeNull();
    expect(sessionPidFor({ RISA_SESSION_ID: SESSION_ID }, bgRec, { session_id: "copy" })).toBeNull();
  });
});

describe("a headless session's hooks", () => {
  it("its own session_id: the heartbeat, the size and the usage reading under the record's pid", () => {
    headless();
    expect(runHook(post(SESSION_ID), env())).toBe("");
    expect(json(".heartbeat", NAME, "session.json")).toMatchObject({
      session: NAME,
      pid: PID,
      lastEnd: expect.any(String),
    });
    expect(json(".context", `${NAME}.json`)).toMatchObject({ pid: PID, size: 50_100 });
    expect(runStatusLine(status(SESSION_ID), env())).toContain("5h 12%");
    expect(json(".usage", `${NAME}.json`)).toMatchObject({ session: NAME, pid: PID });
  });

  it("another session_id (a copy, or the daemon's other session) writes nothing", () => {
    headless();
    expect(runHook(post(OTHER_ID), env())).toBe("");
    runStatusLine(status(OTHER_ID), env());
    // The same id in the input but another in the environment: still not this session.
    runHook(post(SESSION_ID), env({ RISA_SESSION_ID: OTHER_ID }));
    expect([has(".heartbeat", NAME), has(".context", `${NAME}.json`), has(".usage", `${NAME}.json`)]).toEqual(
      [false, false, false],
    );
  });

  it("a tab record with RISA_SESSION_PID behaves as before", () => {
    record({});
    const tab = env({ RISA_SESSION_PID: String(PID), RISA_SESSION_ID: "" });
    runHook(post(OTHER_ID), tab);
    expect(json(".heartbeat", NAME, "session.json")).toMatchObject({ pid: PID });
    expect(json(".context", `${NAME}.json`)).toMatchObject({ pid: PID, size: 50_100 });
    runStatusLine(status(OTHER_ID), tab);
    expect(json(".usage", `${NAME}.json`)).toMatchObject({ pid: PID });
    // A stale pid, and a tab record with no pid in the environment: nothing, as ever.
    rmSync(join(main, ".heartbeat"), { recursive: true });
    rmSync(join(main, ".context"), { recursive: true });
    runHook(post(OTHER_ID), env({ RISA_SESSION_PID: "77" }));
    runHook(post(SESSION_ID), env());
    expect([has(".heartbeat", NAME), has(".context", `${NAME}.json`)]).toEqual([false, false]);
  });
});
