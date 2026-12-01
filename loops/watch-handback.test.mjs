// A subagent slice that ended through SubagentHandback (RISA-1352): the orchestrator's
// context hook, on its SubagentStop, writes the slice's hand-off from the agent's own
// transcript, and `watch --handoff` and `watch --wait` read it as any other. On a
// throwaway .loops (temp sessions, watch and hand-off folders; no real session). All
// prompt and report text is fictional.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runHook } from "./context.mjs";
import { gitInit } from "./git-init.mjs";
import { readHandoff, reportOf, subagentSlice } from "./slice-handoff.mjs";
import { testTempDir } from "./test-temp.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPORT = "Slice 2 is done: the widget sorts by name. Check passed; commit abc1234.";

const line = (/** @type {any} */ v) => JSON.stringify(v);
const user = (/** @type {string} */ text) => line({ type: "user", message: { role: "user", content: text } });
const assistant = (/** @type {any[]} */ content) =>
  line({ type: "assistant", message: { role: "assistant", content } });
/** A subagent transcript: the slice prompt, some work, its report through SubagentHandback. */
const handbackTranscript = (
  prompt = 'You are the agent for slice 2 of the "T" PRD.\n\n- Your worktree is …',
) =>
  [
    user(prompt),
    assistant([{ type: "text", text: "Reading the brief." }]),
    assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
    assistant([{ type: "tool_use", id: "t2", name: "SubagentHandback", input: { message: REPORT } }]),
    line({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "delivered" }] },
    }),
  ].join("\n");

describe("the report and slice of a subagent transcript", () => {
  it("reads the SubagentHandback message over any assistant text", () => {
    expect(reportOf(handbackTranscript(), "")).toEqual({ text: REPORT, via: "handback" });
    expect(reportOf(handbackTranscript(), "Some last words.")).toEqual({ text: REPORT, via: "handback" });
  });

  it("falls back to the hook's last message, then the last assistant text", () => {
    const plain = [user("x"), assistant([{ type: "text", text: "Done; all green." }])].join("\n");
    expect(reportOf(plain, "Final words.")).toEqual({ text: "Final words.", via: "text" });
    expect(reportOf(plain, "")).toEqual({ text: "Done; all green.", via: "text" });
    expect(reportOf(user("x"), "")).toBeNull();
  });

  it("finds the slice from the prompt, its worktree or the prompt command, never another topic's", () => {
    expect(subagentSlice(handbackTranscript(), "T")).toBe(2);
    expect(
      subagentSlice(handbackTranscript("Your worktree is /m/.loops/T-7, on branch slice/T/7."), "T"),
    ).toBe(7);
    expect(subagentSlice(handbackTranscript("Your brief is `risa prompt slice T 12`."), "T")).toBe(12);
    expect(subagentSlice(handbackTranscript(), "U")).toBeNull();
    expect(subagentSlice(handbackTranscript("Review the diff of T."), "T")).toBeNull();
  });
});

describe("watch on a slice that ended through SubagentHandback", () => {
  it("the SubagentStop writes the final hand-off; --wait returns handoff, --handoff prints it", () => {
    const root = realpathSync(testTempDir("watch-handback-"));
    const main = join(root, "main");
    const loops = join(main, ".loops");
    const sessions = join(loops, ".sessions");
    const watchDir = join(root, "watch");
    mkdirSync(sessions, { recursive: true });
    // The slice's worktree, one commit on slice/T/2.
    const tree = join(loops, "T-2");
    gitInit(["-q", "-b", "slice/T/2", tree]);
    spawnSync("git", [
      "-C",
      tree,
      "-c",
      "user.email=loop@example.test",
      "-c",
      "user.name=Fixture",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "feat(T): sort the widget",
    ]);
    const head = spawnSync("git", ["-C", tree, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
    // The orchestrator's record, and its subagent's transcript.
    writeFileSync(join(sessions, "prd-T.json"), JSON.stringify({ kind: "prd", topic: "T", pid: 4242 }));
    const parent = join(root, "projects", "orch.jsonl");
    const agentFile = join(root, "projects", "orch", "subagents", "agent-a1b2.jsonl");
    mkdirSync(join(root, "projects", "orch", "subagents"), { recursive: true });
    writeFileSync(parent, "");
    writeFileSync(agentFile, `${handbackTranscript()}\n`);
    const hookEnv = { RISA_SESSION_NAME: "prd-T", RISA_SESSIONS_DIR: sessions, RISA_SESSION_PID: "4242" };
    runHook(
      JSON.stringify({
        hook_event_name: "SubagentStop",
        session_id: "orch",
        transcript_path: parent,
        agent_transcript_path: agentFile,
        agent_id: "a1b2",
        agent_type: "general-purpose",
        cwd: main,
        last_assistant_message: "",
      }),
      hookEnv,
    );
    expect(readHandoff(main, "T", 2)).toMatchObject({ final: true, text: REPORT, head, via: "handback" });

    const env = {
      ...process.env,
      RISA_SESSIONS_DIR: sessions,
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_WATCH_DIR: watchDir,
      RISA_LEASE_ROOT: join(root, "lease"),
      RISA_BROWSER_LEASES: "",
      RISA_RUN_LOG: join(root, "none.jsonl"),
      RISA_CHECK_LOG: join(root, "none.log"),
      RISA_WATCH_POLL: "1",
      RISA_WATCH_WAKE: "off",
    };
    const watch = (/** @type {string[]} */ ...args) =>
      spawnSync("node", [join(HERE, "watch.mjs"), "T", ...args], { encoding: "utf8", env });
    const woke = watch("--wait", "--json", "--timeout", "30");
    expect(woke.status).toBe(0);
    expect(JSON.parse(woke.stdout).workers).toEqual([
      expect.objectContaining({ name: "T-2", action: "handoff" }),
    ]);
    const shown = watch("--handoff", "2");
    expect(shown.status).toBe(0);
    expect(shown.stdout).toMatch(/^hand-off of T-2\n/);
    expect(shown.stdout).not.toContain("not final");
    expect(shown.stdout).toContain(`head: ${head}`);
    expect(shown.stdout).toContain(REPORT);
  });

  it("a subagent that isn't a slice's agent, or another session's SubagentStop, writes nothing", () => {
    const root = realpathSync(testTempDir("watch-handback-"));
    const main = join(root, "main");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "prd-T.json"), JSON.stringify({ kind: "prd", topic: "T", pid: 4242 }));
    writeFileSync(join(sessions, "backlog.json"), JSON.stringify({ kind: "backlog", pid: 4243 }));
    const agentFile = join(root, "agent-c3.jsonl");
    const stop = (/** @type {string} */ name, /** @type {string} */ pid) =>
      runHook(
        JSON.stringify({
          hook_event_name: "SubagentStop",
          session_id: "orch",
          agent_transcript_path: agentFile,
          agent_id: "c3",
        }),
        { RISA_SESSION_NAME: name, RISA_SESSIONS_DIR: sessions, RISA_SESSION_PID: pid },
      );
    writeFileSync(agentFile, `${handbackTranscript("Find where the widget sorts in T.")}\n`);
    stop("prd-T", "4242");
    expect(readHandoff(main, "T", 2)).toBeNull();
    writeFileSync(agentFile, `${handbackTranscript()}\n`);
    stop("backlog", "4243");
    expect(readHandoff(main, "T", 2)).toBeNull();
  });
});
