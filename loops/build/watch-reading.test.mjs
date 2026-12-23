// One reading (watch-reading.ts) of a throwaway .loops, on what its front hands it: no real worktree,
// session, ask or log.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { watchSources as sources } from "../commands/watch-sources.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { reading } from "./watch-reading.ts";

// Every execFileSync the watch makes, passed through to the real one (RISA-3417).
const execCalls = vi.hoisted(() => /** @type {{ cmd: string, args: string[] }[]} */ ([]));
vi.mock("node:child_process", async (importOriginal) => {
  const real = /** @type {typeof import("node:child_process")} */ (await importOriginal());
  return {
    ...real,
    execFileSync: (/** @type {any[]} */ ...a) => {
      execCalls.push({ cmd: a[0], args: a[1] ?? [] });
      return /** @type {any} */ (real.execFileSync)(...a);
    },
  };
});

const M = 60_000;

describe("a reading of a command left running (RISA-4641)", () => {
  it("keeps its baseline between readings and nudges past the limit", () => {
    const root = realpathSync(testTempDir("watch-idle-"));
    const loops = join(root, "main", ".loops");
    const sessions = join(loops, ".sessions");
    const dir = join(loops, "topic-4");
    const beats = join(loops, ".heartbeat", "prd-topic");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(beats, { recursive: true });
    gitInit(["-q", "-b", "slice/topic/4", dir]);
    // The hung command, in the slice's worktree, and the session its stopped agent beat for.
    const hung = spawnGroup("sleep", ["120"], { cwd: dir, stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      writeFileSync(
        join(sessions, "prd-topic.json"),
        JSON.stringify({ pid: hung.pid, kind: "prd", topic: "topic", started }),
      );
      const ended = new Date(Date.now() - 30 * M).toISOString();
      writeFileSync(
        join(beats, "agent1.json"),
        JSON.stringify({
          ...{ pid: hung.pid, agent: "agent1", worktree: "topic-4", running: {} },
          ...{ firstAt: ended, lastStart: ended, lastEnd: ended, stoppedAt: ended },
        }),
      );
      const env = {
        ...process.env,
        RISA_SESSIONS_DIR: sessions,
        RISA_ASKS_DIR: join(root, "asks"),
        RISA_WATCH_DIR: join(root, "watch"),
        RISA_LEASE_ROOT: join(root, "lease"),
        RISA_BROWSER_LEASES: "",
        RISA_JOBS_DIR: join(root, "jobs"),
        RISA_RUN_LOG: join(root, "none.jsonl"),
        RISA_CHECK_LOG: join(root, "none.log"),
        RISA_WATCH_WAKE: "off",
      };
      const first = reading({ topic: "topic", env, sources });
      expect(first.workers).toEqual([expect.objectContaining({ state: "ok", action: "none" })]);
      // The baseline it kept, as if taken 25 minutes ago.
      const file = join(root, "watch", "topic", "state.json");
      const state = JSON.parse(readFileSync(file, "utf8"));
      expect(Object.keys(state.idle[4].cpu)).toEqual([String(hung.pid)]);
      state.idle[4].at = new Date(Date.now() - 25 * M).toISOString();
      writeFileSync(file, JSON.stringify(state));
      const later = reading({ topic: "topic", env, sources });
      expect(later.workers).toEqual([expect.objectContaining({ state: "quiet", action: "nudge" })]);
    } finally {
      hung.stopGroup();
    }
  });
});

describe("a plain reading's git and lsof calls (RISA-3417)", () => {
  let root, loops;
  const commit = (dir) =>
    runGroup(
      "git",
      ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture"].concat([
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "chore: start",
      ]),
    );
  const repo = (name, branch) => {
    const dir = join(loops, name);
    gitInit(["-q", "-b", branch, dir]);
    commit(dir);
    writeFileSync(join(dir, "new.mjs"), "");
  };
  const env = () => ({
    ...process.env,
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_WATCH_WAKE: "off",
  });
  /** One reading's git calls by worktree and its lsof calls. */
  const calls = (raise) => {
    execCalls.length = 0;
    const r = reading({ topic: "topic", env: env(), raise, sources });
    /** @type {Record<string, string[]>} */
    const git = {};
    for (const c of execCalls.filter((c) => c.cmd === "git" && c.args[0] === "-C"))
      (git[c.args[1].slice(loops.length + 1)] ??= []).push(c.args[2]);
    return { r, git, lsof: execCalls.filter((c) => c.cmd === "lsof").length };
  };

  beforeAll(() => {
    root = realpathSync(tempDir("watch-calls-"));
    loops = join(root, "main", ".loops");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    repo("topic", "prd/topic");
    for (const n of [4, 5, 6]) repo(`topic-${n}`, `slice/topic/${n}`);
    // Another topic's slices and orchestrator: never this watch's to read.
    for (const n of [1, 2]) repo(`other-${n}`, `slice/other/${n}`);
    repo("other", "prd/other");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("reads git only in its own slices, one status each, one lsof at most, as --wait's first reading does", () => {
    const plain = calls(false);
    expect(plain.r.workers.map((w) => w.name)).toEqual(["topic-4", "topic-5", "topic-6"]);
    expect(Object.keys(plain.git).sort()).toEqual(["topic-4", "topic-5", "topic-6"]);
    for (const subs of Object.values(plain.git)) {
      expect(subs.filter((s) => s === "status")).toHaveLength(1);
      // log -1, status, a merge under way, HEAD and its check record, its branch merged.
      expect(subs.length).toBeLessThanOrEqual(6);
    }
    expect(plain.lsof).toBeLessThanOrEqual(1);
    const wait = calls(true);
    expect(wait.git).toEqual(plain.git);
    expect(wait.lsof).toBe(plain.lsof);
  });
});
