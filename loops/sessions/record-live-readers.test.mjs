// Message, tidy and fleet liveness reads after a Claude Code daemon restart (RISA-3355): a
// headless record names a pid long gone while the daemon runs it under a new one. Each reader
// goes through sessions.ts's shared reader, so the record is live with the daemon's row and
// dead without one; a non-headless record with a gone pid stays dead. On temp folders with a
// stand-in claude. All fictional.
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectSessionTmp } from "../commands/tidy-sources-work.ts";
import { runningLanes } from "./running-lanes.ts";
import { liveSessions } from "../commands/pickup-facts.ts";
import { processOf } from "../shared/processes.ts";
import { writeRecord } from "./record.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

afterEach(() => vi.unstubAllEnvs());

/** A pid that has exited. */
const gonePid = () => /** @type {number} */ (runGroup(process.execPath, ["-e", ""], { limit: 10 }).pid);

const NAMES = ["prd-moved", "prd-rowless", "prd-plain"];

/**
 * A repo whose daemon runs bg id abcd1234 under this test's own pid; three managed prd
 * records on a gone pid: headless with that row, headless with none, and not headless.
 */
function setup() {
  const dir = testTempDir("record-live-readers-");
  const main = join(dir, "repo");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const claude = join(dir, "claude");
  const rows = [{ id: "abcd1234", sessionId: "s-1", kind: "background", pid: process.pid }];
  writeFileSync(claude, `#!/bin/sh\necho '${JSON.stringify(rows)}'\n`);
  chmodSync(claude, 0o755);
  const config = join(dir, "config");
  vi.stubEnv("RISA_CLAUDE_BIN", claude);
  vi.stubEnv("CLAUDE_CONFIG_DIR", config);

  const startedMs = /** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs;
  const started = new Date(startedMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  const base = { pid: gonePid(), started, kind: "prd", managed: true, configDir: config };
  writeRecord(sessions, "prd-moved", { ...base, headless: "true", bgId: "abcd1234", sessionId: "s-1" });
  writeRecord(sessions, "prd-rowless", { ...base, headless: "true", bgId: "ffff0000", sessionId: "s-2" });
  writeRecord(sessions, "prd-plain", { ...base, bgId: "abcd1234", sessionId: "s-1" });
  return { dir, main, sessions };
}

describe("a headless record whose pid the daemon replaced", () => {
  it("is live to message pickup's live sessions with the daemon's row, dead without", () => {
    const { main } = setup();
    expect([...liveSessions(main)]).toEqual(["prd-moved"]);
  });

  it("keeps its temp folder from tidy, the others' folders tidied", () => {
    const { dir, main, sessions } = setup();
    const tmp = join(dir, "tmp");
    const old = new Date(Date.now() - 48 * 3600_000);
    for (const name of NAMES) {
      mkdirSync(join(tmp, name), { recursive: true });
      utimesSync(join(tmp, name), old, old);
    }
    writeFileSync(join(dir, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    const env = {
      HOME: dir,
      RISA_TMP_ROOT: tmp,
      RISA_SESSIONS_DIR: sessions,
      RISA_MACHINE_CONFIG: join(dir, "machine.json"),
    };
    const { dirs } = collectSessionTmp({ main, env });
    // The held one isn't walked, so never listed.
    expect(Object.fromEntries(dirs.map((d) => [d.name, d.live]))).toEqual({
      "prd-rowless": false,
      "prd-plain": false,
    });
  });

  it("counts as a running lane to the fleet", () => {
    const { main } = setup();
    expect(runningLanes(/** @type {any} */ ({ repos: [{ path: main }] }))).toBe(1);
  });
});
