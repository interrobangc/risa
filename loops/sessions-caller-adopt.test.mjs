// `sessions.ts caller` adopting an ended record (RISA-1319): a session reopened
// by hand after its record ended finds itself, so `rotate --self` works. The pure
// choice (adoptRecord), then the CLI under a stub claude named claude-stub, never
// claude, so no walk up from a test finds the real claude it may run under.
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adoptRecord } from "./sessions/record-target.ts";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const SESSIONS = fileURLToPath(new URL("./sessions/sessions.ts", import.meta.url));
const DIR = "/work/risa";
const rec = (/** @type {Record<string, unknown>} */ r) => ({ kind: "backlog", dir: DIR, ...r });
const liveOf = (/** @type {number[]} */ pids) => (/** @type {{ pid?: number, ended?: string }} */ r) =>
  !r.ended && pids.includes(r.pid ?? 0);

describe("adoptRecord", () => {
  it("adopts the ended record in the claude's cwd", () => {
    const records = [
      {
        name: "backlog",
        record: rec({ pid: 10, started: "2026-11-29T10:00:00Z", ended: "2026-11-29T12:00:00Z" }),
      },
      { name: "prd-x", record: rec({ pid: 11, dir: "/work/other", ended: "2026-11-29T12:00:00Z" }) },
    ];
    expect(adoptRecord(99, records, { cwd: DIR, live: liveOf([99]) })).toEqual({ name: "backlog" });
  });

  it("adopts a record whose pid is dead though it never recorded an end", () => {
    const records = [{ name: "backlog", record: rec({ pid: 10, started: "2026-11-29T10:00:00Z" }) }];
    expect(adoptRecord(99, records, { cwd: DIR, live: liveOf([99]) })).toEqual({ name: "backlog" });
  });

  it("refuses when a live record of another claude is in that dir", () => {
    const records = [
      { name: "backlog", record: rec({ pid: 10, started: "2026-11-29T10:00:00Z" }) },
      { name: "backlog-old", record: rec({ pid: 9, ended: "2026-11-28T12:00:00Z" }) },
    ];
    const a = adoptRecord(99, records, { cwd: DIR, live: liveOf([10, 99]) });
    expect(a).toHaveProperty("refuse");
    expect(/** @type {{ refuse: string }} */ (a).refuse).toMatch(/backlog, pid 10/);
  });

  it("finds none when no record is in that dir, or the cwd is unknown", () => {
    const records = [{ name: "prd-x", record: rec({ pid: 11, dir: "/work/other", ended: "x" }) }];
    expect(adoptRecord(99, records, { cwd: DIR, live: liveOf([99]) })).toEqual({ none: true });
    expect(adoptRecord(99, records, { cwd: null, live: liveOf([99]) })).toEqual({ none: true });
  });

  it("of two ended records of one kind, adopts the latest started", () => {
    const records = [
      { name: "backlog-a", record: rec({ pid: 10, started: "2026-11-29T10:00:00Z", ended: "y" }) },
      { name: "backlog-b", record: rec({ pid: 12, started: "2026-11-29T14:00:00Z", ended: "y" }) },
      { name: "backlog-c", record: rec({ pid: 13, started: "2026-11-28T14:00:00Z", ended: "y" }) },
    ];
    expect(adoptRecord(99, records, { cwd: DIR, live: liveOf([99]) })).toEqual({ name: "backlog-b" });
  });

  it("refuses two candidates of different kinds", () => {
    const records = [
      { name: "backlog", record: rec({ pid: 10, started: "2026-11-29T10:00:00Z", ended: "y" }) },
      { name: "inbox", record: rec({ pid: 12, kind: "inbox", started: "2026-11-29T14:00:00Z", ended: "y" }) },
    ];
    const a = adoptRecord(99, records, { cwd: DIR, live: liveOf([99]) });
    expect(/** @type {{ refuse: string }} */ (a).refuse).toMatch(/more than one kind/);
  });
});

describe("sessions.ts caller", () => {
  /** Runs `caller` from a stub claude working in WORK, with records in SESSIONS_DIR. */
  const caller = (
    /** @type {string} */ root,
    /** @type {string} */ work,
    /** @type {string} */ sessionsDir,
  ) => {
    const stub = join(root, "claude-stub");
    // Not the script's last command, so bash forks node and stays its parent: the ancestor claude.
    writeFileSync(stub, `#!/bin/bash\ncd "$1" && node "$2" caller\ns=$?\necho "pid $$" >&2\nexit $s\n`);
    chmodSync(stub, 0o755);
    const r = runGroup("bash", [stub, work, SESSIONS], {
      encoding: "utf8",
      env: { ...process.env, RISA_CLAUDE_BIN: stub, RISA_SESSIONS_DIR: sessionsDir },
      limit: 60,
    });
    const pid = Number(/pid (\d+)/.exec(String(r.stderr))?.[1]);
    return { status: r.status, stdout: String(r.stdout), stderr: String(r.stderr), pid };
  };

  const setup = () => {
    const root = realpathSync(testTempDir("caller-adopt-"));
    const work = join(root, "work");
    const sessionsDir = join(root, ".loops", ".sessions");
    mkdirSync(work, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    return { root, work, sessionsDir };
  };

  it("adopts the ended record of its cwd, rewritten to the live pid", () => {
    const { root, work, sessionsDir } = setup();
    const file = join(sessionsDir, "backlog.json");
    writeFileSync(
      file,
      JSON.stringify({
        pid: 1,
        kind: "backlog",
        topic: "t",
        dir: work,
        started: "2026-11-29T10:00:00Z",
        ended: "2026-11-29T12:00:00Z",
        exit: 0,
      }),
    );
    const r = caller(root, work, sessionsDir);
    expect(r.stderr).toMatch(/adopted backlog/);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(["backlog", "backlog", r.pid, "t"].join("\t"));
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.pid).toBe(r.pid);
    expect(after).not.toHaveProperty("ended");
    expect(after).not.toHaveProperty("exit");
    expect(after.started).not.toBe("2026-11-29T10:00:00Z");
    expect(after.kind).toBe("backlog");
  });

  it("with no record in its cwd, fails with today's message", () => {
    const { root, work, sessionsDir } = setup();
    writeFileSync(
      join(sessionsDir, "prd-x.json"),
      JSON.stringify({ pid: 1, kind: "orchestrator", dir: root, ended: "2026-11-29T12:00:00Z" }),
    );
    const r = caller(root, work, sessionsDir);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(new RegExp(`its claude \\(pid ${r.pid}\\) has no live session record`));
    expect(r.stderr).not.toMatch(/adopted/);
  });
});
