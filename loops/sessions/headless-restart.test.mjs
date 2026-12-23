// A headless session after a Claude Code daemon restart (RISA-3329): its record names a pid
// long gone while the daemon runs it under a new one. The shared reader (sessions.ts
// recordLive), which status and `message --to` use, asks the daemon's row before reading it dead.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liveSessions } from "../commands/status-extra.ts";
import { processOf, processProbe } from "../shared/processes.ts";
import { liveState, passProbe, recordLive } from "./liveness.ts";
import { readRecords, writeRecord } from "./record.ts";
import { adapterFor } from "../providers/door.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** A pid that has exited. */
const gonePid = () => /** @type {number} */ (runGroup(process.execPath, ["-e", ""], { limit: 10 }).pid);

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

  // The records and files as v0.35.7 wrote them: a session outlives the release that started it.
  it("finds and stops a terminal's, a background's and a Codex session the last release started", async () => {
    const dir = testTempDir("headless-last-release-");
    const sessions = join(dir, ".loops", ".sessions");
    const files = join(sessions, ".headless");
    mkdirSync(files, { recursive: true });
    const configDir = join(dir, "config");
    const claude = join(dir, "claude");
    writeFileSync(
      claude,
      `#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> '${dir}/calls'\n[ "$1" = agents ] && cat '${dir}/rows'\nexit 0\n`,
    );
    chmodSync(claude, 0o755);
    vi.stubEnv("RISA_CLAUDE_BIN", claude);
    const env = { ...process.env, RISA_SESSIONS_DIR: sessions, RISA_MAIN: dir };
    const kids = [0, 1, 2].map(() => spawnGroup("sleep", ["300"], { stdio: "ignore" }));
    try {
      const [terminal, background, codex] = kids.map(({ pid }) => ({
        pid,
        started: iso(/** @type {{ startedMs: number }} */ (processOf(/** @type {number} */ (pid))).startedMs),
        dir,
        kind: "prd",
      }));
      writeFileSync(
        join(dir, "rows"),
        JSON.stringify([{ id: "abcd1234", sessionId: "s-1", kind: "background", pid: background.pid }]),
      );
      writeRecord(sessions, "prd-terminal", terminal);
      writeRecord(sessions, "prd-back", {
        ...background,
        headless: "true",
        bgId: "abcd1234",
        sessionId: "s-1",
        configDir,
      });
      const [spec, state] = ["spec.json", "state.json"].map((x) => join(files, `prd-codex.codex.${x}`));
      writeFileSync(
        spec,
        JSON.stringify({ name: "prd-codex", cwd: dir, state, log: join(files, "prd-codex.codex.log") }),
      );
      writeFileSync(state, JSON.stringify({ pid: codex.pid, threadId: "t-1", status: "idle" }));
      writeRecord(sessions, "prd-codex", { ...codex, headless: "true", cli: "codex", sessionId: "t-1" });

      const all = readRecords(sessions);
      expect(all.map(({ name, record }) => [name, liveState(record).pid]).sort()).toEqual([
        ["prd-back", background.pid],
        ["prd-codex", codex.pid],
        ["prd-terminal", terminal.pid],
      ]);
      const stop = (/** @type {string} */ name) =>
        runGroup(process.execPath, [join(HERE, "headless.ts"), "stop", name], { encoding: "utf8", env });
      expect(stop("prd-back")).toMatchObject({ status: 0 });
      expect(readFileSync(join(dir, "calls"), "utf8")).toContain(`${configDir} stop abcd1234\n`);
      expect(stop("prd-codex")).toMatchObject({ status: 0 });
      expect(processOf(/** @type {number} */ (codex.pid))).toBeNull();
      expect(
        readRecords(sessions)
          .filter(({ record }) => record.ended)
          .map(({ name }) => name)
          .sort(),
      ).toEqual(["prd-back", "prd-codex"]);
      // The background session's own process was never signalled (RISA-4249), nor the terminal's.
      for (const r of [terminal, background]) expect(processOf(/** @type {number} */ (r.pid))).not.toBeNull();
    } finally {
      for (const k of kids) k.stopGroup();
    }
  });

  // A record from before launchId's: its launch's id is its sessionId.
  it("resumes a background session the last release started, on its account, its first id the launch's", () => {
    const dir = testTempDir("headless-last-resume-");
    const sessions = join(dir, ".loops", ".sessions");
    const configDir = join(dir, "config");
    const id = "11112222-3333-4444-8555-666677778888";
    const claude = join(dir, "claude");
    const row = { id: "abcd1234", sessionId: id, kind: "background", pid: process.pid };
    // The row is there once it is resumed.
    writeFileSync(
      claude,
      `#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> '${dir}/calls'\n` +
        `case $1 in\n  agents) if [ -f '${dir}/up' ]; then echo '${JSON.stringify([row])}'; else echo '[]'; fi ;;\n` +
        `  --bg) touch '${dir}/up'; echo 'backgrounded · abcd1234' ;;\nesac\n`,
    );
    chmodSync(claude, 0o755);
    writeRecord(sessions, "prd-back", {
      pid: gonePid(),
      started: "2026-12-01T08:00:00Z",
      dir,
      kind: "prd",
      headless: "true",
      bgId: "ffff0000",
      sessionId: id,
      configDir,
    });
    const env = {
      ...process.env,
      RISA_CLAUDE_BIN: claude,
      RISA_SESSIONS_DIR: sessions,
      RISA_MAIN: dir,
      RISA_LOGIN_CHECK: "off",
    };
    const r = runGroup(
      process.execPath,
      [join(HERE, "headless.ts"), "launch", "prd-back", "--resume", "--", "carry on"],
      { encoding: "utf8", env, cwd: dir },
    );
    expect(r, String(r.stderr)).toMatchObject({ status: 0 });
    expect(String(r.stdout).split("\n")).toEqual(
      expect.arrayContaining([
        `pid=${process.pid}`,
        `sessionId=${id}`,
        `launchId=${id}`,
        "bgId=abcd1234",
        `configDir=${configDir}`,
      ]),
    );
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain(`${configDir} --bg --resume ${id} carry on\n`);
  });

  // RISA-3500: each dead record asked for a fresh read of its own, so a pass took minutes.
  describe("a pass over many dead records", () => {
    const DEAD = 40;
    /** DEAD dead records and a moved one, and a daemon whose nth call prints the nth of REPLIES (the last repeats). */
    const passOver = (/** @type {object[][]} */ replies) => {
      const dir = testTempDir("headless-pass-");
      const claude = join(dir, "claude");
      replies.forEach((rows, i) => writeFileSync(join(dir, `rows-${i + 1}`), JSON.stringify(rows)));
      writeFileSync(
        claude,
        `#!/bin/sh\necho x >> "${dir}/calls"\nn=$(wc -l < "${dir}/calls" | tr -d ' ')\n` +
          `[ -f "${dir}/rows-$n" ] || n=${replies.length}\ncat "${dir}/rows-$n"\n`,
      );
      chmodSync(claude, 0o755);
      vi.stubEnv("RISA_CLAUDE_BIN", claude);
      const configDir = join(dir, "config");
      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
      const started = iso(/** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs);
      const base = { pid: gonePid(), started, kind: "slice", headless: "true", configDir };
      const sessions = join(dir, ".loops", ".sessions");
      for (let i = 0; i < DEAD; i++)
        writeRecord(sessions, `slice-dead-${i}`, { ...base, bgId: `dead${i}x`, sessionId: `d-${i}` });
      const moved = { ...base, bgId: "abcd1234", sessionId: "s-1" };
      writeRecord(sessions, "slice-moved", moved);
      const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n").length;
      return { sessions, moved, calls };
    };
    const row = (/** @type {number} */ pid) => ({
      id: "abcd1234",
      sessionId: "s-1",
      kind: "background",
      pid,
    });
    const liveNames = (/** @type {string} */ sessions, live = recordLive) =>
      readRecords(sessions)
        .filter(({ record }) => live(record))
        .map(({ name }) => name);

    it("makes one daemon read, and the next pass its own", () => {
      const { sessions, calls } = passOver([[row(process.pid)]]);
      expect(liveNames(sessions)).toEqual(["slice-moved"]);
      expect(calls()).toBe(1);
      expect(liveNames(sessions)).toEqual(["slice-moved"]);
      expect(calls()).toBe(2);
    });

    it("makes one where every record's row names a gone pid", () => {
      const gone = gonePid();
      const rows = Array.from({ length: DEAD }, (_, i) => ({
        id: `dead${i}x`,
        kind: "background",
        pid: gone,
      }));
      const { sessions, calls } = passOver([rows]);
      expect(liveNames(sessions)).toEqual([]);
      expect(calls()).toBe(1);
    });

    it("makes one through recordLive with the pass's probe, as the watch reads", () => {
      const { sessions, calls } = passOver([[row(process.pid)]]);
      const read = readRecords(sessions);
      const probe = passProbe(read, Date.now());
      expect(read.filter(({ record }) => recordLive(record, { probe })).map(({ name }) => name)).toEqual([
        "slice-moved",
      ]);
      expect(calls()).toBe(1);
    });

    it("never reads dead from a read kept from before the pass, or one whose pid went since", () => {
      // Kept just before the pass, without the session's row.
      const before = passOver([[], [row(process.pid)]]);
      adapterFor(before.moved).state(before.moved);
      expect(liveNames(before.sessions)).toEqual(["slice-moved"]);
      expect(before.calls()).toBe(2);

      // Moved again within the pass: the pid the pass's read found running is gone by its probe.
      const child = spawnGroup("sleep", ["60"], { stdio: "ignore" });
      const went = /** @type {number} */ (child.pid);
      const { sessions, calls } = passOver([[row(went)], [row(process.pid)]]);
      const probe = (/** @type {number} */ pid, /** @type {number} */ now) =>
        pid === went ? /** @type {const} */ ({ state: "gone" }) : processProbe(pid, now);
      expect(liveNames(sessions, (r) => recordLive(r, { probe }))).toEqual(["slice-moved"]);
      expect(calls()).toBe(2);
    });
  });

  it("reads a failed daemon read as unknown, not dead", () => {
    const record = { pid: gonePid(), started: iso(Date.now()), headless: "true", bgId: "abcd1234" };
    const daemon = () => /** @type {const} */ ({ state: "unknown", cause: "claude agents failed" });
    expect(recordLive(record, { daemon })).toBe(true);
  });

  // RISA-3341: the daemon's rows are kept 2 s, so a session it moved twice within that time has
  // a kept row naming a pid already gone; only a fresh read without a running pid is dead.
  describe("a kept daemon row naming a gone pid", () => {
    /**
     * A fake `claude agents --json` answering each call in turn from REPLIES (a pid for row
     * abcd1234, or "fail"); the last repeats. Its own config folder, so no kept read is shared.
     * @param {(number | "fail")[]} replies
     */
    const daemonOf = (replies) => {
      const dir = testTempDir("headless-kept-");
      const claude = join(dir, "claude");
      const out = replies.map((r) =>
        r === "fail"
          ? "echo 'daemon down' >&2; exit 1"
          : `echo '${JSON.stringify([{ id: "abcd1234", sessionId: "s-1", kind: "background", pid: r }])}'`,
      );
      const cases = out.map((o, i) => `  ${i + 1}) ${o} ;;`).join("\n");
      writeFileSync(
        claude,
        `#!/bin/sh\nn=$(( $(cat "${dir}/n" 2>/dev/null || echo 0) + 1 ))\necho $n > "${dir}/n"\n` +
          `case $n in\n${cases}\n  *) ${out[out.length - 1]} ;;\nesac\n`,
      );
      chmodSync(claude, 0o755);
      vi.stubEnv("RISA_CLAUDE_BIN", claude);
      vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "config"));
      const started = iso(/** @type {{ startedMs: number }} */ (processOf(process.pid)).startedMs);
      const record = {
        pid: gonePid(),
        started,
        kind: "slice",
        headless: "true",
        configDir: join(dir, "config"),
        bgId: "abcd1234",
        sessionId: "s-1",
      };
      // The first read, kept: the daemon's row as it was a moment ago.
      adapterFor(record).state(record);
      return { dir, record };
    };

    it("reads live when a fresh read names a running pid, dead when it names none", () => {
      const gone = gonePid();
      expect(liveState(daemonOf([gone, process.pid]).record)).toMatchObject({
        state: "live",
        pid: process.pid,
      });
      expect(liveState(daemonOf([gone, gone]).record)).toEqual({ state: "dead" });
    });

    it("reads a failed fresh read as unknown", () => {
      expect(liveState(daemonOf([gonePid(), "fail"]).record).state).toBe("unknown");
    });

    it("shows the moved session live in `sessions.ts list`", () => {
      const { dir, record } = daemonOf([process.pid]);
      const sessions = join(dir, ".loops", ".sessions");
      writeRecord(sessions, "slice-demo-1", record);
      const cli = join(dirname(fileURLToPath(import.meta.url)), "sessions.ts");
      const r = runGroup(process.execPath, [cli, "list", "--json"], {
        limit: 30,
        encoding: "utf8",
        env: { ...process.env, RISA_SESSIONS_DIR: sessions },
      });
      expect(r.status).toBe(0);
      expect(JSON.parse(String(r.stdout))).toMatchObject([{ name: "slice-demo-1", live: true }]);
    });

    it("prints the daemon's live pid, not the record's, in `sessions.ts live`", () => {
      const { dir, record } = daemonOf([process.pid]);
      const sessions = join(dir, ".loops", ".sessions");
      writeRecord(sessions, "slice-demo-1", record);
      const cli = join(dirname(fileURLToPath(import.meta.url)), "sessions.ts");
      const r = runGroup(process.execPath, [cli, "live", "slice-demo-1"], {
        limit: 30,
        encoding: "utf8",
        env: { ...process.env, RISA_SESSIONS_DIR: sessions },
      });
      expect(r.status).toBe(0);
      expect(String(r.stdout).trim()).toBe(String(process.pid));
      expect(record.pid).not.toBe(process.pid);
    });
  });
});
