// A headless session after a Claude Code daemon restart (RISA-3329): its record names a pid
// long gone while the daemon runs it under a new one. The shared reader (sessions.mjs
// recordLive), which status and `message --to` use, asks the daemon's row before reading it dead.
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liveSessions } from "../commands/status-extra.mjs";
import { processOf, recordLive, writeRecord } from "./sessions.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

/** A pid that has exited. */
const gonePid = () => /** @type {number} */ (spawnSync(process.execPath, ["-e", ""]).pid);

afterEach(() => vi.unstubAllEnvs());

const iso = (/** @type {number} */ ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("a headless record whose pid the daemon replaced", () => {
  it("reads live with the daemon's row, dead without one; a non-headless record is unchanged", () => {
    const dir = testTempDir("headless-restart-");
    // The daemon runs one background session, bg id abcd1234, under this test's own pid.
    const claude = join(dir, "claude");
    const rows = [{ id: "abcd1234", sessionId: "s-1", kind: "background", pid: process.pid }];
    writeFileSync(claude, `#!/bin/sh\necho '${JSON.stringify(rows)}'\n`);
    chmodSync(claude, 0o755);
    vi.stubEnv("RISA_CLAUDE_BIN", claude);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "config"));

    const started = iso(/** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs);
    const pid = gonePid();
    const base = { pid, started, kind: "slice", headless: "true", configDir: join(dir, "config") };
    const sessions = join(dir, ".loops", ".sessions");
    const moved = { ...base, bgId: "abcd1234", sessionId: "s-1" };
    const noRow = { ...base, bgId: "ffff0000", sessionId: "s-2" };
    const plain = { pid, started, kind: "prd", bgId: "abcd1234", sessionId: "s-1" };

    expect(recordLive(moved)).toBe(true);
    expect(recordLive(noRow)).toBe(false);
    expect(recordLive(plain)).toBe(false);

    // Status's count reads the same way.
    writeRecord(sessions, "slice-demo-1", moved);
    writeRecord(sessions, "slice-demo-2", noRow);
    writeRecord(sessions, "demo", plain);
    expect(liveSessions(sessions)).toBe(1);
  });

  it("reads a failed daemon read as unknown, not dead", () => {
    const record = { pid: gonePid(), started: iso(Date.now()), headless: "true", bgId: "abcd1234" };
    const daemon = () => /** @type {const} */ ({ state: "unknown", cause: "claude agents failed" });
    expect(recordLive(record, { daemon })).toBe(true);
  });
});
