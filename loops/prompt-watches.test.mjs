// A session hears of its waits (RISA-1708): the prompts list the live waits that will
// tell their session (prompt.sh's exit path, shared.sh watches_line), and the context
// hook notes a local wait's message under its own line (context.mjs sessionNote,
// messagesNote). On a throwaway sample repo, its jobs folder a temp one (RISA_JOBS_DIR).
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { messagesNote, sessionNote } from "./sessions/context.mjs";
import { flavorLine } from "./prompts/flavor-line.ts";
import { writeRecord } from "./dispatch/job.mjs";
import { tell, waitMessage } from "./dispatch/job-watch.ts";
import { makeRepo } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";
import { childEnv } from "./test-support/test-env.mjs";

const root = realpathSync(tempDir("prompt-watches-"));
afterAll(() => removeTemp(root));

const main = join(root, "main");
const PLAN = "# Plan: sample\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n";
makeRepo(main, {
  files: { "work/plans/sample-plan.md": PLAN, "work/plans/sample-prd.md": "# PRD: sample\n" },
});
// The backlog/ modules the watch module reaches (home.mjs's store).
copyBacklog(main, { cli: false, roots: ["loops/dispatch/job-watch.ts", "loops/sessions/context.mjs"] });
const jobs = join(root, "jobs");
const NOW = Date.parse("2026-11-22T12:00:00Z");

/** A running wait, ID, telling ROLE (its runner this test process, so it reads running). */
const wait = (/** @type {string} */ id, /** @type {string} */ tellRole, extra = {}) =>
  writeRecord(jobs, {
    id,
    label: "wait",
    state: "running",
    runnerPid: process.pid,
    started: new Date().toISOString(),
    cwd: main,
    watch: { condition: "time:2026-12-01T10:00:00.000Z", tell: tellRole, note: "land slice 3", since: null },
    ...extra,
  });

const prompt = (/** @type {string[]} */ args) =>
  runGroup("bash", [join(main, "loops/prompt.sh"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: childEnv({
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      RISA_MACHINE_CONFIG: "",
      RISA_CAPTAIN: "Janeway",
      RISA_JOBS_DIR: jobs,
    }),
  });
const times = (/** @type {string} */ s, /** @type {string} */ part) => s.split(part).length - 1;

beforeEach(() => {
  rmSync(jobs, { recursive: true, force: true });
  mkdirSync(jobs, { recursive: true });
});

describe("the waits in a prompt", () => {
  it("lists an orchestrator's wait in its own prompt only, before the flavor line", () => {
    wait("w-orch", "orchestrator:sample");
    const orch = prompt(["orchestrator", "sample"]);
    expect(orch.status).toBe(0);
    expect(times(orch.stdout, "job wait w-orch`")).toBe(1);
    expect(orch.stdout.trimEnd().split("\n").at(-1)).toContain("job wait w-orch");
    for (const args of [["plan", "sample"], ["backlog"], ["coordinator"]]) {
      const r = prompt(args);
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stdout, args.join(" ")).not.toContain("w-orch");
    }
  });

  it("lists a backlog wait in the backlog's and the coordinator's, not the guide's", () => {
    wait("w-back", "backlog");
    const backlog = prompt(["backlog"]).stdout;
    const line = flavorLine("backlog", { rank: "Admiral", name: "Janeway" });
    expect(times(backlog, "job wait w-back`")).toBe(1);
    expect(backlog.endsWith(`\n${line}\n`)).toBe(true);
    expect(backlog.indexOf("job wait w-back")).toBeLessThan(backlog.indexOf(line));
    expect(times(prompt(["coordinator"]).stdout, "job wait w-back`")).toBe(1);
    const guide = prompt(["backlog", "--guide"]);
    expect(guide.status).toBe(0);
    expect(guide.stdout).not.toContain("w-back");
    expect(prompt(["orchestrator", "sample"]).stdout).not.toContain("w-back");
  });

  it("leaves out a wait that is stopped or ended", () => {
    wait("w-stop", "orchestrator:sample", {
      watch: { condition: "time:x", tell: "orchestrator:sample", stopAsked: "now" },
    });
    wait("w-done", "orchestrator:sample", { state: "done" });
    const out = prompt(["orchestrator", "sample"]).stdout;
    expect(out).not.toContain("w-stop");
    expect(out).not.toContain("w-done");
  });
});

describe("a wait's message in the hook's note", () => {
  const records = /** @type {Record<string, any>} */ ({
    "w-1": { id: "w-1", watch: { tellKey: "abc123" } },
  });
  const isWait = (/** @type {any} */ m) => waitMessage(m, (id) => records[id] ?? null);
  const msg = (/** @type {any} */ over) => ({
    id: "m1",
    from: { project: "sample", machine: "studio", session: "wait" },
    to: "prd-sample",
    text: "wait w-1 (wait) ended: 2026-12-01T10:00:00.000Z. land slice 3",
    sentAt: new Date(NOW - 60_000).toISOString(),
    ...over,
  });
  const HEAD = "A wait you or an earlier session declared has ended:";

  it("puts a local wait's message under its own line, in both notes", () => {
    const m = msg({ via: "wait", storeId: "wait:w-1:abc123" });
    for (const note of [sessionNote([m], 0, NOW, null, isWait), messagesNote([m], 0, NOW, null, isWait)]) {
      const lines = note.split("\n");
      expect(lines[lines.indexOf(HEAD) + 1]).toMatch(/^- m1, .*: wait w-1 \(wait\) ended/);
      expect(note).not.toContain("unverified");
      expect(note).not.toContain("other projects'");
    }
  });

  it("notes as before a message without the mark, or marked but naming no local wait", () => {
    for (const over of [
      {},
      { via: "wait", storeId: "wait:w-1:fff999" },
      { via: "wait", storeId: "wait:w-9:abc123" },
      { via: "wait", storeId: null },
    ]) {
      const m = msg(over);
      expect(sessionNote([m], 0, NOW, null, isWait)).toBe(sessionNote([m], 0, NOW, null));
      expect(messagesNote([m], 0, NOW, null, isWait)).toBe(messagesNote([m], 0, NOW, null));
      expect(sessionNote([m], 0, NOW, null, isWait)).toContain("- m1 from sample/wait on studio");
      expect(sessionNote([m], 0, NOW, null, isWait)).not.toContain(HEAD);
    }
  });

  it("is what the hook gives the session a tell wrote to", () => {
    writeRecord(jobs, {
      id: "w-told",
      label: "ci",
      state: "done",
      exit: 0,
      started: new Date().toISOString(),
      cwd: main,
      watch: { condition: "time:2026-12-01T10:00:00.000Z", tell: "orchestrator:sample", result: "10:00" },
    });
    expect(tell("w-told", { dir: jobs, project: "sample", machine: "studio" })).toBeTruthy();
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const PID = 99_999_999;
    writeFileSync(
      join(sessions, "prd-sample.json"),
      JSON.stringify({ pid: PID, kind: "prd", started: new Date().toISOString() }),
    );
    const transcript = join(root, "t.jsonl");
    writeFileSync(transcript, "");
    const r = runGroup("node", [join(main, "loops/sessions/context.mjs"), "hook"], {
      input: JSON.stringify({ transcript_path: transcript }),
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        RISA_CONFIG: process.env.RISA_CONFIG,
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_NAME: "prd-sample",
        RISA_SESSION_PID: String(PID),
        RISA_JOBS_DIR: jobs,
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    const note = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    expect(note).toContain(`${HEAD}\n- m1, `);
    expect(note).toContain("wait w-told (ci) ended: 10:00.");
    expect(note).not.toContain("unverified");
  });
});
