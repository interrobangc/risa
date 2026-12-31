// A headless slice's own hooks (RISA-912): its context hook (slice-context.ts) and its
// hand-off writer (build/handoff-hook.ts), run as commands against temporary sessions
// folders and git repos. All transcript and hand-off text is fictional.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitInit } from "../test-support/git-init.mjs";
import { toolCmd } from "../config/config.ts";
import { sliceReminder } from "../build/slice-hook.ts";
import { handoffPath, readHandoff } from "../build/handoff.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const CONTEXT_HOOK = new URL("./slice-context.ts", import.meta.url).pathname;
const HANDOFF_HOOK = new URL("../build/handoff-hook.ts", import.meta.url).pathname;
// Past any pid the OS hands out, so no real process stands behind it.
const PID = 99_999_999;
const NAME = "slice-demo-2";
const SID = "11111111-2222-3333-4444-555555555555";

const assistant = (/** @type {number} */ size) =>
  JSON.stringify({
    type: "assistant",
    message: { usage: { input_tokens: 1, cache_read_input_tokens: size - 1, output_tokens: 9 } },
  });

/** @type {string} */ let root;
/** @type {string} */ let sessions;
/** @type {string} */ let transcript;
/** @type {string} */ let repo;
const roots = /** @type {string[]} */ ([]);

const writeSession = (/** @type {Record<string, unknown>} */ over = {}) =>
  writeFileSync(
    join(sessions, `${NAME}.json`),
    JSON.stringify({
      pid: PID,
      kind: "slice",
      topic: "demo",
      headless: true,
      sessionId: SID,
      started: new Date().toISOString(),
      ...over,
    }),
  );

beforeEach(() => {
  root = realpathSync(tempDir("slice-hooks-test-"));
  roots.push(root);
  sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  transcript = join(root, "t.jsonl");
  repo = join(root, ".loops", "demo-2");
  mkdirSync(repo, { recursive: true });
  gitInit(["-q", "-b", "slice/demo/2", repo]);
  const g = (/** @type {string[]} */ args) =>
    spawnSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=t@example.test", ...args], {
      encoding: "utf8",
    });
  writeFileSync(join(repo, "a.txt"), "a\n");
  g(["add", "a.txt"]);
  g(["commit", "-q", "--no-verify", "-m", "chore: first"]);
  writeSession();
});
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const env = () =>
  childEnv({
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: SID,
  });
const run = (
  /** @type {string} */ script,
  /** @type {unknown} */ input,
  args = /** @type {string[]} */ ([]),
) =>
  spawnSync("node", [script, ...args], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: env(),
  });

describe("sliceReminder", () => {
  it("names the self-rotation and never --mid-wave or Status", () => {
    for (const size of [180_000, 310_000]) {
      const text = sliceReminder(size);
      expect(text).toContain(`${toolCmd.prd} rotate --self --brief`);
      expect(text).not.toContain("--mid-wave");
      expect(text).not.toContain("Status");
    }
    expect(sliceReminder(180_000)).toContain("next natural boundary");
    expect(sliceReminder(310_000)).toContain("Rotate now");
    expect(sliceReminder(310_000)).toContain("start no check");
  });
});

describe("slice-context.ts hook", () => {
  const call = (/** @type {Record<string, unknown>} */ over = {}) =>
    run(
      CONTEXT_HOOK,
      {
        hook_event_name: "PostToolUse",
        session_id: SID,
        cwd: repo,
        transcript_path: transcript,
        tool_name: "Bash",
        tool_input: { command: "ls" },
        tool_use_id: "toolu_1",
        ...over,
      },
      ["hook"],
    );
  const additional = (/** @type {string} */ out) => JSON.parse(out).hookSpecificOutput.additionalContext;
  const heartbeat = (agent = "session") => join(root, ".loops", ".heartbeat", NAME, `${agent}.json`);
  const sizeFile = () => JSON.parse(readFileSync(join(root, ".loops", ".context", `${NAME}.json`), "utf8"));

  it("refuses a heavy check typed into the slice's shell, with the line that queues it (RISA-6117)", () => {
    const shell = (/** @type {string} */ command) =>
      call({ hook_event_name: "PreToolUse", tool_input: { command } });
    const refused = JSON.parse(shell("xcrun xcodebuild test -scheme Lamp").stdout).hookSpecificOutput;
    expect(refused).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(refused.permissionDecisionReason).toContain("job start -- xcrun xcodebuild test -scheme Lamp");
    // Refused before the heartbeat, which would hold a call that never ran.
    expect(existsSync(heartbeat())).toBe(false);
    const light = shell("xcrun --find xcodebuild");
    expect([light.stdout, light.stderr, light.status]).toEqual(["", "", 0]);
    // The first calls may come before the session's record.
    rmSync(join(sessions, `${NAME}.json`));
    expect(shell("xcodebuild test").stdout).toContain("job start");
  });

  it("reminds once past soft, again 25k on, hard past 300k, none under soft", () => {
    writeFileSync(transcript, assistant(170_000));
    const under = call();
    expect(under.status).toBe(0);
    expect(under.stdout).toBe("");
    expect(sizeFile()).toMatchObject({ pid: PID, size: 170_000 });
    expect(existsSync(heartbeat())).toBe(true);

    writeFileSync(transcript, assistant(180_000));
    const soft = call();
    expect(additional(soft.stdout)).toBe(sliceReminder(180_000));
    expect(JSON.parse(soft.stdout).hookSpecificOutput.hookEventName).toBe("PostToolUse");

    writeFileSync(transcript, assistant(200_000));
    expect(call().stdout).toBe("");
    writeFileSync(transcript, assistant(206_000));
    expect(additional(call().stdout)).toBe(sliceReminder(206_000));

    writeFileSync(transcript, assistant(310_000));
    expect(additional(call().stdout)).toBe(sliceReminder(310_000));
    expect(sizeFile()).toMatchObject({ pid: PID, size: 310_000 });
  });

  it("gives nothing for another session_id", () => {
    writeFileSync(transcript, assistant(180_000));
    const r = call({ session_id: "99999999-0000-0000-0000-000000000000" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(existsSync(heartbeat())).toBe(false);
  });

  it("gives nothing for a record of another kind", () => {
    writeSession({ kind: "prd" });
    writeFileSync(transcript, assistant(180_000));
    expect(call().stdout).toBe("");
  });

  it("records a helper's call in the heartbeat and never sizes it", () => {
    writeFileSync(transcript, assistant(310_000));
    const r = call({ agent_id: "a1", hook_event_name: "PreToolUse" });
    expect(r.stdout).toBe("");
    const post = call({ agent_id: "a1" });
    expect(post.stdout).toBe("");
    expect(existsSync(heartbeat("a1"))).toBe(true);
    expect(existsSync(join(root, ".loops", ".context", `${NAME}.json`))).toBe(false);
  });

  it("exits 0 with no output on malformed input", () => {
    const r = run(CONTEXT_HOOK, "{not json", ["hook"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
});

describe("build/handoff-hook.ts", () => {
  const stop = (/** @type {Record<string, unknown>} */ over = {}) =>
    run(HANDOFF_HOOK, {
      hook_event_name: "Stop",
      session_id: SID,
      cwd: repo,
      transcript_path: transcript,
      last_assistant_message: "Hand-off: slice 2\n\nBuilt it; checks green.",
      ...over,
    });
  const head = () => spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

  it("writes the final hand-off with the text, final and the repo's head", () => {
    expect(stop().status).toBe(0);
    const h = readHandoff(root, "demo", 2);
    expect(h).toMatchObject({
      text: "Hand-off: slice 2\n\nBuilt it; checks green.",
      final: true,
      head: head(),
      sessionId: SID,
    });
    expect(Number.isNaN(Date.parse(h.at))).toBe(false);
    expect(handoffPath(root, "demo", 2)).toBe(join(root, ".loops", ".handoffs", "demo", "2.json"));
  });

  it("writes a non-final turn as not final", () => {
    stop({ last_assistant_message: "Waiting on the check." });
    expect(readHandoff(root, "demo", 2)).toMatchObject({ final: false, text: "Waiting on the check." });
  });

  it("writes nothing for another session_id or a record of another kind", () => {
    stop({ session_id: "99999999-0000-0000-0000-000000000000" });
    expect(readHandoff(root, "demo", 2)).toBeNull();
    writeSession({ kind: "prd" });
    stop();
    expect(readHandoff(root, "demo", 2)).toBeNull();
    writeSession({ headless: false });
    stop();
    expect(readHandoff(root, "demo", 2)).toBeNull();
  });

  it("leaves a final hand-off for a later non-final turn", () => {
    stop();
    stop({ last_assistant_message: "Nothing new to report." });
    expect(readHandoff(root, "demo", 2)).toMatchObject({ final: true });
  });

  it("says on stderr when the hand-off file won't parse and still exits 0 (RISA-3613)", () => {
    const file = handoffPath(root, "demo", 2);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{torn");
    const r = stop();
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("slice-handoff:");
  });

  it("exits 0 on malformed input and writes nothing", () => {
    const r = run(HANDOFF_HOOK, "{not json");
    expect(r.status).toBe(0);
    expect(readHandoff(root, "demo", 2)).toBeNull();
  });
});
