// An orchestrator's subagent stops (RISA-1352, RISA-5043): its context hook (context.ts) starts build's
// hand-off writer by its path, waits for it and never fails with it. The hook runs as a command, on
// throwaway .loops folders; the writer is the real one, or a stand-in beside a copy of the hook. All
// prompt and report text is fictional.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readHandoff } from "../build/handoff.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const HOOK = join(import.meta.dirname, "context.ts");
const PID = 99_999_999;
const REPORT = "Hand-off: slice 2\n\nThe shelf is up.";

/** A main checkout with the session NAME recorded as RECORD, and the event of its subagent, slice 2's agent, handing back. */
function fixture(/** @type {string} */ name, /** @type {Record<string, unknown>} */ record) {
  const root = realpathSync(testTempDir("context-handoff-"));
  const main = join(root, "main");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: PID, topic: "shelf", ...record }));
  const agentFile = join(root, "agent-a1b2.jsonl");
  const said = [
    { type: "user", message: { role: "user", content: 'You are the agent for slice 2 of the "shelf" PRD.' } },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "SubagentHandback", input: { message: REPORT } }],
      },
    },
  ];
  writeFileSync(agentFile, said.map((l) => `${JSON.stringify(l)}\n`).join(""));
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
    RISA_MACHINE_CONFIG: "",
    RISA_ACCOUNT_STATE: "",
    RISA_RUN_LOG: join(root, "run.jsonl"),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: name,
    RISA_SESSION_PID: String(PID),
  });
  return { root, main, raw, env };
}

/** The hook at PATH on the fixture F's event. */
const run = (/** @type {string} */ path, /** @type {ReturnType<typeof fixture>} */ f, env = {}) =>
  runGroup(process.execPath, [path, "hook"], {
    input: f.raw,
    encoding: "utf8",
    env: { ...f.env, ...env },
    limit: 60,
  });

describe("an orchestrator's subagent's stop", () => {
  it.each([
    ["its record's session id is another's", { sessionId: "c9" }],
    ["its record has no session id", {}],
  ])("writes the slice's hand-off before the hook ends, in a tab, when %s", (_, extra) => {
    const f = fixture("prd-shelf", { kind: "prd", ...extra });
    const r = run(HOOK, f);
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(readHandoff(f.main, "shelf", 2)).toMatchObject({ final: true, text: REPORT, sessionId: "a1b2" });
  });

  describe("with a stand-in for the writer", () => {
    /** @type {string} */ let copy;
    /** @type {string} */ let hook;
    const writer = (/** @type {string} */ code) =>
      writeFileSync(join(dirname(hook), "../build/handoff-hook.ts"), code);
    beforeAll(() => {
      copy = tempDir("context-handoff-copy-");
      copyLoops(copy, { roots: ["loops/sessions/context.ts"] });
      hook = join(copy, "loops/sessions/context.ts");
    });
    afterAll(() => removeTemp(copy));
    const TELLS = `const fs = require("node:fs");
      fs.writeFileSync(process.env.TOLD, JSON.stringify({ args: process.argv.slice(2), raw: fs.readFileSync(0, "utf8"), env: process.env }));`;

    it("hands it the event and the environment as they came", () => {
      const f = fixture("prd-shelf", { kind: "prd" });
      const told = join(f.root, "told.json");
      writer(TELLS);
      expect(run(hook, f, { TOLD: told }).status).toBe(0);
      const got = JSON.parse(readFileSync(told, "utf8"));
      expect(got.args).toEqual(["subagent"]);
      expect(got.raw).toBe(f.raw);
      expect(got.env).toMatchObject({ ...f.env, TOLD: told });
    });

    it("starts it for no other kind of session", () => {
      writer(TELLS);
      for (const kind of ["plan", "backlog", "hotfix"]) {
        const f = fixture(`${kind}-shelf`, { kind });
        const told = join(f.root, "told.json");
        expect(run(hook, f, { TOLD: told }).status).toBe(0);
        expect(existsSync(told), kind).toBe(false);
      }
    });

    it("passes on what it says, and says in one line that it failed", () => {
      const f = fixture("prd-shelf", { kind: "prd" });
      writer(`console.error("slice-handoff: a fictional warning");`);
      expect(run(hook, f)).toMatchObject({ status: 0, stderr: "slice-handoff: a fictional warning\n" });
      writer(`console.error("a fictional fault"); process.exit(1);`);
      expect(run(hook, f)).toMatchObject({
        status: 0,
        stderr: "context: the slice hand-off wasn't written: a fictional fault\n",
      });
      // What it warned of first may say why.
      writer(`console.error("slice-handoff: a fictional warning\\na fictional fault"); process.exit(1);`);
      expect(run(hook, f)).toMatchObject({
        status: 0,
        stderr:
          "slice-handoff: a fictional warning\ncontext: the slice hand-off wasn't written: a fictional fault\n",
      });
    });

    it("waits for a slow one no longer than its limit, and leaves it to finish", async () => {
      const f = fixture("prd-shelf", { kind: "prd" });
      const late = join(f.root, "late");
      writer(
        `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(late)}, "written"), 10_000);`,
      );
      const r = run(hook, f);
      expect([r.status, existsSync(late)]).toEqual([0, false]);
      expect(r.stderr).toMatch(/^context: the slice hand-off is still being written after \d+ s\n$/);
      await vi.waitFor(() => expect(readFileSync(late, "utf8")).toBe("written"), scaledWait(20_000));
    });
  });
});
