// The writer of a subagent slice's hand-off as a process its hook may stop waiting for (RISA-5090): its mark,
// what it leaves alone when it is late, and the watch, which waits for it. Throwaway repos, fictional text.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { branchKinds } from "../config/config.ts";
import { GIT_IDENTITY, gitInit } from "../test-support/git-init.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { handoffPath, readHandoff } from "./handoff.ts";
import { runSubagentWriter } from "./handoff-write.ts";
import { markWriter, readWriter } from "./handoff-writer.ts";
import { watchFacts } from "./watch-facts.ts";

const PID = 99_999_999;
const REPORT = "Hand-off: slice 2\n\nThe shelf is up.";
const AGO = 20_000;

/** Slice 2 of the topic shelf, its last commit made COMMITTED ms ago, its agent a1b2 stopping. */
function fixture({ committed = 60_000, prompt = 'You are the agent for slice 2 of the "shelf" PRD.' } = {}) {
  const root = realpathSync(testTempDir("handoff-writer-"));
  const main = join(root, "main");
  const tree = join(main, ".loops", "shelf-2");
  const sessions = join(main, ".loops", ".sessions");
  for (const dir of [tree, sessions]) mkdirSync(dir, { recursive: true });
  gitInit(["-q", "-b", "slice/shelf-2", tree]);
  const date = new Date(Date.now() - committed).toISOString();
  runGroup("git", ["-C", tree, "commit", "-q", "--allow-empty", "-m", "feat: a shelf"], {
    env: { ...process.env, ...GIT_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  writeFileSync(join(sessions, "prd-shelf.json"), JSON.stringify({ pid: PID, kind: "prd", topic: "shelf" }));
  const agentFile = join(root, "agent-a1b2.jsonl");
  const content = [{ type: "tool_use", id: "t1", name: "SubagentHandback", input: { message: REPORT } }];
  const lines = [
    { type: "user", message: { role: "user", content: prompt } },
    { type: "assistant", message: { role: "assistant", content } },
  ];
  writeFileSync(agentFile, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const raw = JSON.stringify({
    hook_event_name: "SubagentStop",
    session_id: "c1",
    transcript_path: join(root, "orch.jsonl"),
    agent_transcript_path: agentFile,
    agent_id: "a1b2",
    cwd: main,
  });
  const env = childEnv({
    HOME: root,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "prd-shelf",
    RISA_SESSION_PID: String(PID),
  });
  const w = { mainDir: main, topic: "shelf", agent: "a1b2" };
  return {
    main,
    raw,
    env,
    w,
    write: (/** @type {number} */ ago) => runSubagentWriter(raw, env, Date.now() - ago),
  };
}

describe("a subagent slice's hand-off writer", () => {
  it("leaves the hand-off and no mark when it is in time", () => {
    const f = fixture();
    expect(f.write(0)).toBe(handoffPath(f.main, "shelf", 2));
    expect(readHandoff(f.main, "shelf", 2)).toMatchObject({ text: REPORT, final: true });
    expect(readWriter(f.w, Date.now())).toBeNull();
  });

  it("leaves no mark of a helper's stop, which has no hand-off", () => {
    const f = fixture({ prompt: "Survey the callers of a jar." });
    writeFileSync(JSON.parse(f.raw).agent_transcript_path, "");
    expect(f.write(AGO)).toBeNull();
    expect(readWriter(f.w, Date.now())).toBeNull();
  });

  it("writes late, and says so", () => {
    const f = fixture();
    expect(f.write(AGO)).not.toBeNull();
    expect(readHandoff(f.main, "shelf", 2)).toMatchObject({ text: REPORT, final: true });
    expect(readWriter(f.w, Date.now())).toEqual({
      writing: false,
      said: expect.stringMatching(/^written late, after \d+ s$/),
    });
  });

  it("drops a late one over a hand-off written since", () => {
    const f = fixture();
    const file = handoffPath(f.main, "shelf", 2);
    const newer = JSON.stringify({
      at: new Date(Date.now() - 5000).toISOString(),
      text: "newer",
      final: true,
    });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, newer);
    expect(f.write(AGO)).toBeNull();
    expect(readFileSync(file, "utf8")).toBe(newer);
    expect(readWriter(f.w, Date.now())?.said).toBe("not written: a later stop wrote one first");
  });

  it("drops a late one once the slice has a newer commit", () => {
    const f = fixture({ committed: 5000 });
    expect(f.write(AGO)).toBeNull();
    expect(readHandoff(f.main, "shelf", 2)).toBeNull();
    expect(readWriter(f.w, Date.now())?.said).toBe("not written: the slice has a newer commit");
  });

  it("reads as writing while its process lives, and as not written once that was ended", () => {
    const w = { mainDir: testTempDir("handoff-writer-"), topic: "shelf", agent: "a1b2" };
    const now = Date.now();
    markWriter(w, { pid: process.pid, at: now - 12_000 });
    expect(readWriter(w, now)).toEqual({ writing: true, said: "being written for 12 s" });
    // Long past its end, its pid is another process's.
    expect(readWriter(w, now + 600_000)?.writing).toBe(false);
    markWriter(w, { pid: runGroup("true").pid, at: now });
    expect(readWriter(w, now)).toEqual({ writing: false, said: "not written: its writer was ended" });
  });
});

describe("the watch and a hand-off still being written", () => {
  const stopped = new Date().toISOString();
  const agent = {
    session: "prd-shelf",
    agent: "a1b2",
    firstAt: stopped,
    lastActivityAt: stopped,
    stoppedAt: stopped,
  };
  /** @type {import("./watch-facts.ts").WorkerFacts} */
  const worker = {
    name: "shelf-2",
    dir: "/nowhere",
    branch: branchKinds().branch("slice", "shelf", "2"),
    agents: [{ ...agent, running: [] }],
    headless: null,
    unknown: false,
    lastActivityAt: stopped,
    lastProgressAt: null,
    running: [],
    leases: [],
    changes: [],
  };
  const missing = (/** @type {Record<string, { writing: boolean, said: string }>} */ writers) => {
    const checks = { 2: { head: "abc", checked: "abc" } };
    const read = watchFacts({ topic: "shelf", facts: [worker], plan: {}, asks: [], checks, writers });
    return read.workers[0].handoffMissing !== null;
  };

  it("calls none missing while it is written, and does once its writer is gone", () => {
    expect(missing({})).toBe(true);
    expect(missing({ 2: { writing: true, said: "" } })).toBe(false);
    expect(missing({ 2: { writing: false, said: "" } })).toBe(true);
  });
});
