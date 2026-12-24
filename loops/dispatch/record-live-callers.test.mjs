// The dispatcher's and the tender's liveness reads after a Claude Code daemon restart
// (RISA-3340): a headless record names a pid long gone while the daemon runs it under a new
// one. Dispatch's facts and the tender's waiting check read it through sessions.ts's shared
// reader, so it is live with the daemon's row, dead without one; a non-headless record with a
// gone pid stays dead. On a throwaway git repo with a stand-in claude. All fictional.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gather } from "../test-support/dispatch-calls.ts";
import { pathsOf } from "./state.ts";
import { heartbeatDirOf } from "../sessions/heartbeat.ts";
import { processOf } from "../shared/processes.ts";
import { writeRecord } from "../sessions/record.ts";
import { waitingSessions } from "../sessions/tend-waiting.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

afterEach(() => vi.unstubAllEnvs());

/** A pid that has exited. */
const gonePid = () => /** @type {number} */ (runGroup(process.execPath, ["-e", ""], { limit: 10 }).pid);

const iso = (/** @type {number} */ ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** A repo whose daemon runs bg id abcd1234 under this test's own pid; three records, all on a gone pid. */
function setup() {
  const dir = testTempDir("record-live-callers-");
  const main = join(dir, "repo");
  mkdirSync(main);
  expect(runGroup("git", ["init", "-q", main], { limit: 30 }).status).toBe(0);
  const claude = join(dir, "claude");
  const rows = [{ id: "abcd1234", sessionId: "s-1", kind: "background", pid: process.pid }];
  writeFileSync(claude, `#!/bin/sh\necho '${JSON.stringify(rows)}'\n`);
  chmodSync(claude, 0o755);
  const config = join(dir, "config");
  vi.stubEnv("RISA_CLAUDE_BIN", claude);
  vi.stubEnv("CLAUDE_CONFIG_DIR", config);

  const started = iso(/** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs);
  const pid = gonePid();
  const base = { pid, started, kind: "slice", headless: "true", configDir: config };
  const sessions = join(main, ".loops", ".sessions");
  writeRecord(sessions, "slice-demo-1", { ...base, bgId: "abcd1234", sessionId: "s-1" });
  writeRecord(sessions, "slice-demo-2", { ...base, bgId: "ffff0000", sessionId: "s-2" });
  writeRecord(sessions, "demo", { pid, started, kind: "prd", bgId: "abcd1234", sessionId: "s-1" });
  return { main, sessions, pid };
}

describe("a headless record whose pid the daemon replaced", () => {
  it("is live in dispatch's facts with the daemon's row, dead without; a plain record stays dead", () => {
    const { main } = setup();
    const g = gather(pathsOf(main, process.env), process.env, { asks: false, backlog: false });
    const live = Object.fromEntries(g.facts.sessions.map((s) => [s.name, s.live]));
    expect(live).toEqual({ "slice-demo-1": true, "slice-demo-2": false, demo: false });
  });

  it("is live to the tender's waiting check, which then reads its heartbeat", () => {
    const { sessions, pid } = setup();
    const beats = heartbeatDirOf(sessions);
    const since = iso(Date.now() - 10 * 60_000);
    for (const session of ["slice-demo-1", "slice-demo-2", "demo"]) {
      mkdirSync(join(beats, session), { recursive: true });
      writeFileSync(join(beats, session, `${pid}.json`), JSON.stringify({ pid, waitingAt: since }));
    }
    expect(waitingSessions(sessions).map((w) => w.session)).toEqual(["slice-demo-1"]);
  });
});
