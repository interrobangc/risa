// RISA-3372: finish's session list and ship's headlessPush read a headless session that
// moved to another pid (Claude Code's daemon resumed it) as live, by sessions.mjs recordLive.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gatherFinish } from "./finish.ts";
import { headlessPush } from "./ship.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-12-11T10:00:00Z");
const GONE_PID = 4101;
const MOVED_PID = 4202;
const record = (kind) => ({
  pid: GONE_PID,
  kind,
  started: new Date(NOW - 60 * 60_000).toISOString(),
  headless: true,
  bgId: "bg-fictional",
});
// The recorded pid is gone; the daemon's row names MOVED_PID, which runs (or nothing, when dead).
const probe = (pid) =>
  pid === MOVED_PID ? { state: "running", proc: { startedMs: NOW - 5 * 60_000 } } : { state: "gone" };
const daemon = (moved) => () => (moved ? { state: "live", pid: MOVED_PID } : { state: "gone" });

/** A throwaway main checkout with one session record NAME in its sessions folder. */
function mainWith(name, kind) {
  const main = testTempDir("record-live");
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record(kind)));
  return { main, sessions };
}

describe("a headless session moved to another pid", () => {
  it.each([
    [true, 1],
    [false, 0],
  ])("finish counts it live (moved: %s)", (moved, count) => {
    const { main, sessions } = mainWith("prd-sample", "orchestrator");
    const facts = gatherFinish("sample", {
      main,
      env: { ...process.env, RISA_SESSIONS_DIR: sessions },
      now: NOW,
      rows: [],
      table: new Map(),
      live: { probe, daemon: daemon(moved) },
    });
    expect(facts.sessions?.length).toBe(count);
  });

  it.each([
    [true, "go-between"],
    [false, "dispatcher"],
  ])("ship's headlessPush reads the go-between live (moved: %s)", async (moved, push) => {
    const { main } = mainWith("backlog", "backlog");
    const prior = process.env.RISA_SESSIONS_DIR;
    delete process.env.RISA_SESSIONS_DIR;
    try {
      expect(await headlessPush(join(main, ".loops", ".asks"), { probe, daemon: daemon(moved) })).toBe(push);
    } finally {
      if (prior !== undefined) process.env.RISA_SESSIONS_DIR = prior;
    }
  });
});
