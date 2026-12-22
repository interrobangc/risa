// Session records (sessions.ts), the wrapper that writes them (session.sh) and
// `pnpm prd end` (end-session.sh), against a throwaway repo with these scripts
// copied in and a stub claude (RISA_CLAUDE_BIN). The stub is named
// claude-stub, never claude, so no walk up from a test can find the real
// claude session the tests may be running under.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config/config.ts";
import { namesOf } from "../prompts/flavor.ts";
import { displayName } from "./session-names.ts";
import { parseEtime, processOf, processProbe, processesOf } from "../shared/processes.ts";
import {
  ancestorClaude,
  claimPending,
  endTarget,
  isLive,
  liveDirRefusal,
  liveIn,
  parseFields,
  pendingPid,
  processLookup,
  readPending,
  readRecord,
  readRecords,
  releasePending,
  runs,
  START_SLACK_MS,
  wrappedAs,
  wrapperName,
  writeRecord,
} from "./sessions.ts";
import "../test-support/config-fixture.mjs";
import { supersededOf } from "../dispatch/facts.ts";

/** session.sh's --settings: one line of JSON, with what a managed session drops (host.ts dropsFor, RISA-1323). */
const SETTINGS = expect.stringMatching(/^\{.*"disableClaudeAiConnectors":true.*\}$/);
/** session.sh's allow flag for a backlog-kind session's usual commands, its first argument (RISA-2678). */
const BACKLOG_ALLOWED = expect.stringMatching(/^--allowedTools=Bash\(risa \*\),/);
/**
 * Claude's arguments as the stub wrote them, one a line, without the skills' folder and its allow
 * rule (RISA-4683), which session.test.mjs checks on its own.
 */
const claudeArgs = (/** @type {string} */ text) => {
  const all = text.split("\n");
  const at = all.indexOf("--plugin-dir");
  return all.filter((a, i) => (at < 0 || i < at || i > at + 1) && a !== "--allowedTools=Bash(risa doc *)");
};
/** Risa's skeptic agents, after the prompt (asks/skeptic-agents.ts, RISA-2324). */
const AGENTS = ["--agents", JSON.stringify(skepticAgents())];
/** The inbox's: its own settings file's low effort too. */
const INBOX_SETTINGS = expect.stringMatching(
  /^\{.*"effortLevel":"low".*"disableClaudeAiConnectors":true.*\}$/,
);
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { landSlots } from "../test-support/land-fixture.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { skepticAgents } from "../asks/skeptic-agents.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runShort, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

/** The main backlog session's pool: the starfleet admirals (flavor.ts). */
const ADMIRALS = namesOf("backlog");
/** The name session.sh shows claude for a session (session-names.ts). */
const shown = (name, kind, remote) => displayName({ name, kind, remote, project: loadConfig().config.name });

// RISA-994: a busy machine slows every spawned node and shell, so the waits
// below scale with load (unchanged at a load of 15 or under).
vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const git = (cwd, ...a) => {
  const r = runShort("git", ["-C", cwd, ...a], {
    encoding: "utf8",
    limit: Math.ceil(scaledWait(30_000) / 1000),
  });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")} failed (${r.status ?? r.signal}): ${r.stderr}`);
  return String(r.stdout).trim();
};

describe("the pure part", () => {
  it("parses ps's elapsed times", () => {
    expect(parseEtime("00:07")).toBe(7);
    expect(parseEtime("  12:34")).toBe(754);
    expect(parseEtime("01:00:00")).toBe(3600);
    expect(parseEtime("2-03:04:05")).toBe(2 * 86400 + 3 * 3600 + 4 * 60 + 5);
    expect(parseEtime("soon")).toBeNull();
  });

  it("calls a record live only while it hasn't ended and its pid is the process it started", () => {
    const now = Date.parse("2026-11-21T12:00:00Z");
    const record = { pid: 42, started: "2026-11-21T11:00:00Z" };
    const startedAt = (iso) => ({ startedMs: Date.parse(iso) });
    expect(isLive(record, startedAt("2026-11-21T11:00:01Z"), now)).toBe(true);
    // Ended: the record says so, whatever holds the pid now.
    expect(isLive({ ...record, ended: "2026-11-21T11:30:00Z" }, startedAt("2026-11-21T11:00:01Z"), now)).toBe(
      false,
    );
    // No such process.
    expect(isLive(record, null, now)).toBe(false);
    // The pid reused by a process that started later (or earlier).
    expect(isLive(record, { startedMs: Date.parse(record.started) + START_SLACK_MS + 1000 }, now)).toBe(
      false,
    );
    expect(isLive(record, startedAt("2026-11-20T11:00:00Z"), now)).toBe(false);
    expect(isLive({ started: record.started }, startedAt(record.started), now)).toBe(false);
  });

  // RISA-2985: one ps for many pids, each read back as processOf reads it alone. A stand-in
  // ps: two real ones a second apart read etimes a second apart (RISA-3155).
  it("finds every running pid in one ps call, a gone one among them absent", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    const alone = processProbe(42, now, () => "Ss 05:07\n");
    expect(alone.state).toBe("running");
    // Linux's ps lists the found pids and exits 0; macOS's lists them and exits 1.
    const linux = () => "   42 Ss 05:07\n";
    const mac = () => {
      throw Object.assign(new Error("ps: exit 1"), { status: 1, stdout: "   42 Ss 05:07\n" });
    };
    for (const ps of [linux, mac]) {
      const found = processesOf([42, 43], now, ps, 99_999);
      expect(found?.has(43)).toBe(false);
      expect(found?.get(42)).toEqual(alone.state === "running" && alone.proc);
    }
  });

  // RISA-3045: the one-pid probe and the many-pid read parse a ps row alike.
  it("reads each ps row the same through processProbe and processesOf", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    const rows = [
      { stat: "Ss", etime: "05:07", state: "running", startedMs: now - 307_000 },
      { stat: "S+", etime: "2-03:04:05", state: "running", startedMs: now - 183_845_000 },
      { stat: "Z", etime: "00:01", state: "gone" },
      { stat: "S", etime: "later", state: "unknown" },
    ];
    for (const { stat, etime, state, startedMs } of rows) {
      const probe = processProbe(42, now, () => `${stat} ${etime}\n`);
      const batch = processesOf([42], now, () => `   42 ${stat} ${etime}\n`);
      expect([probe.state, batch === null ? "unknown" : batch.has(42) ? "running" : "gone"]).toEqual([
        state,
        state,
      ]);
      if (probe.state === "running")
        expect([probe.proc.startedMs, batch?.get(42)?.startedMs]).toEqual([startedMs, startedMs]);
    }
  });

  // RISA-3093: macOS's ps, given one pid past 99999, prints nothing and exits 1.
  it("drops a pid past the platform's limit so the live ones in its batch still read", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    /** @param {string[]} args */
    const ps = (args) => {
      const asked = args[args.length - 1].split(",").map(Number);
      if (asked.some((p) => p > 99_999))
        throw Object.assign(new Error("process id too large"), { status: 1, stdout: "" });
      return asked.map((p) => `${p} Ss 00:10`).join("\n");
    };
    expect([...(processesOf([42, 99_999, 100_000], now, ps, 99_999)?.keys() ?? [])]).toEqual([42, 99_999]);
    // Any other ps failure stays a failure, never "all gone".
    const broken = () => {
      throw Object.assign(new Error("ps: killed"), { status: null, signal: "SIGKILL", stdout: "" });
    };
    expect(processesOf([42], now, broken, 99_999)).toBeNull();
  });

  // RISA-3081: a stand-in probe, as above.
  it("a lookup whose one ps fails probes each pid alone and says so once", () => {
    /** @type {string[]} */
    const said = [];
    /** @type {number[]} */
    const probed = [];
    const now = Date.parse("2026-12-09T12:00:00Z");
    const probe = (/** @type {number} */ pid) => (
      probed.push(pid),
      pid === 42 ? { startedMs: now - 7000 } : null
    );
    const procOf = processLookup([42, 43], now, { batch: () => null, probe, warn: (l) => said.push(l) });
    expect([procOf(42), procOf(43)]).toEqual([{ startedMs: now - 7000 }, null]);
    expect(probed).toEqual([42, 43]);
    expect(said).toHaveLength(1);
  });

  it("says a record that won't parse on stderr and still lists the others", () => {
    const dir = testTempDir("sessions-unparsed-");
    writeFileSync(join(dir, "good.json"), JSON.stringify({ pid: 42 }));
    writeFileSync(join(dir, "torn.json"), "{");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(readRecords(dir).map((r) => r.name)).toEqual(["good"]);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/^sessions: reading torn's record failed: /));
    } finally {
      error.mockRestore();
    }
  });

  it("finds the nearest ancestor running claude, as a command or an interpreter's script", () => {
    expect(runs("/Users/x/.local/bin/claude --remote-control prd-t", "claude")).toBe(true);
    expect(runs("bash /tmp/bin/claude-stub --remote-control prd-t", "claude-stub")).toBe(true);
    expect(runs("node /x/vitest.mjs claude", "claude")).toBe(false);
    const table = new Map([
      [100, { ppid: 1, args: "/sbin/launchd-ish" }],
      [200, { ppid: 100, args: "/usr/local/bin/claude --continue" }],
      [300, { ppid: 200, args: "/bin/zsh -c pnpm prd end" }],
      [400, { ppid: 300, args: "bash loops/end-session.sh" }],
      [500, { ppid: 400, args: "node sessions.ts self" }],
    ]);
    expect(ancestorClaude(500, table, "claude")).toBe(200);
    // The starting process itself isn't a candidate; nothing above 200 runs claude.
    expect(ancestorClaude(200, table, "claude")).toBeNull();
    expect(ancestorClaude(500, table, "claude-stub")).toBeNull();
    // Claude Code's background service is never a session: the walk ends there (RISA-4249).
    const bg = new Map([
      [10, { ppid: 1, args: "/Users/x/.local/bin/claude daemon run --origin transient" }],
      [20, { ppid: 10, args: "claude bg-pty-host --bg-pty-host /x/pty.sock 200 50 -- /x/claude" }],
      [30, { ppid: 20, args: "claude bg-spare --bg-spare /x/claim.sock" }],
      [40, { ppid: 30, args: "/bin/bash -c risa end" }],
      [50, { ppid: 20, args: "/Users/x/.local/share/claude/versions/2.1.351 --resume s" }],
      [60, { ppid: 50, args: "/bin/bash -c risa end" }],
    ]);
    expect(ancestorClaude(40, bg, "claude")).toBe(30);
    expect(ancestorClaude(60, bg, "claude")).toBeNull();
    expect(ancestorClaude(20, bg, "claude")).toBeNull();
    // A loop in the table ends the walk.
    expect(
      ancestorClaude(
        2,
        new Map([
          [2, { ppid: 3, args: "a" }],
          [3, { ppid: 2, args: "b" }],
        ]),
        "c",
      ),
    ).toBeNull();
  });

  it("counts a background session's versioned claude live in liveIn and the dispatch facts, never another process (RISA-4463)", () => {
    // Pid 50: a claude --bg session (the daemon's versioned binary); pid 51: a plain process at work there.
    const versioned = "/Users/x/.local/share/claude/versions/2.1.351 --resume s";
    const table = (args) =>
      new Map([
        [10, { ppid: 1, args: "/Users/x/.local/bin/claude daemon run --origin transient" }],
        [20, { ppid: 10, args: "claude bg-pty-host --bg-pty-host /x/pty.sock 200 50 -- /x/claude" }],
        [50, { ppid: 20, args }],
        [51, { ppid: 50, args: "node /x/vitest.mjs" }],
      ]);
    const cwdOf = (pid) => (pid >= 50 ? "/x/.loops/a" : "/Users/x");
    expect(liveIn("/x/.loops/a", { table: table(versioned), cwdOf, claude: "claude" })).toEqual([50]);
    expect(liveIn("/x/.loops/a", { table: table("node /x/server.mjs"), cwdOf, claude: "claude" })).toEqual(
      [],
    );
    const facts = (args, record) => ({
      record,
      live: !!record,
      table: table(args),
      claude: "claude",
      cwdOf,
      main: "/x",
      heartbeats: [],
    });
    // A live headless record of it is ended through the record (headless stop, never a signal).
    expect(supersededOf("prd-a", facts(versioned, { pid: 50, headless: true }))).toEqual({
      end: [{ pid: 50, headless: true }],
      busy: [],
    });
    // The scan's ends are signalled: it never takes the versioned binary, nor a plain process (RISA-4249).
    expect(supersededOf("prd-a", facts(versioned, null))).toEqual({ end: [], busy: [] });
    expect(supersededOf("prd-a", facts("node /x/server.mjs", null))).toEqual({ end: [], busy: [] });
  });

  it("never counts Claude Code's daemon or terminal host live in liveIn, a resumed session there still (RISA-4491)", () => {
    const table = new Map([
      [10, { ppid: 1, args: "/Users/x/.local/bin/claude daemon run --origin transient" }],
      [20, { ppid: 10, args: "claude bg-pty-host --bg-pty-host /x/pty.sock 200 50 -- /x/claude" }],
      [30, { ppid: 1, args: "claude --resume s" }],
    ]);
    const all = () => "/x/.loops/a";
    const services = new Map([...table].filter(([pid]) => pid !== 30));
    expect(liveIn("/x/.loops/a", { table: services, cwdOf: all, claude: "claude" })).toEqual([]);
    expect(liveIn("/x/.loops/a", { table, cwdOf: all, claude: "claude" })).toEqual([30]);
  });

  it("merges fields into a record and removes empty ones", () => {
    const dir = testTempDir("sessions-unit-");
    expect(
      parseFields(["pid=12", "auto=true", "managed=true", "rotating=", "topic=t", "command=a=b c"]),
    ).toEqual({
      pid: 12,
      auto: true,
      managed: true,
      rotating: undefined,
      topic: "t",
      command: "a=b c",
    });
    writeRecord(dir, "prd-t", { pid: 1, rotating: true, auto: false });
    writeRecord(dir, "prd-t", { pid: 2, rotating: undefined });
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 2, auto: false });
    expect(readRecords(dir).map((r) => r.name)).toEqual(["prd-t"]);
    expect(readRecord(dir, "plan-none")).toBeNull();
    expect(() => readRecord(dir, "../x")).toThrow(/not a session name/);
  });

  it("ends a record only while its pid is the ender's (--if-pid)", () => {
    const dir = testTempDir("sessions-unit-");
    writeRecord(dir, "prd-t", { pid: 20, started: "2026-11-21T12:00:00Z" });
    // A stale pid (the first session's wrapper, after a second took the name) leaves it live.
    expect(writeRecord(dir, "prd-t", { ended: "2026-11-21T12:05:00Z", exit: 0 }, { ifPid: 10 })).toBeNull();
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 20, started: "2026-11-21T12:00:00Z" });
    // No record at all: nothing to end.
    expect(writeRecord(dir, "prd-none", { ended: "x" }, { ifPid: 10 })).toBeNull();
    expect(readRecord(dir, "prd-none")).toBeNull();
    // The matching pid ends it.
    expect(writeRecord(dir, "prd-t", { ended: "2026-11-21T12:05:00Z", exit: 0 }, { ifPid: 20 })).toEqual({
      pid: 20,
      started: "2026-11-21T12:00:00Z",
      ended: "2026-11-21T12:05:00Z",
      exit: 0,
    });
  });

  it("set --if-pid exits 3 and leaves the record on a stale pid, and writes on the matching one", () => {
    const dir = testTempDir("sessions-unit-");
    const node = (...a) =>
      runShort("node", [join(HERE, "sessions.ts"), "set", ...a], {
        encoding: "utf8",
        env: { ...process.env, RISA_SESSIONS_DIR: dir },
      });
    writeRecord(dir, "prd-t", { pid: 20 });
    const stale = node("prd-t", "--if-pid", "10", "ended=now", "exit=0");
    expect(stale.status).toBe(3);
    expect(stale.stderr).toMatch(/pid 20, not 10/);
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 20 });
    expect(node("prd-t", "--if-pid", "20", "ended=now", "exit=0").status).toBe(0);
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 20, ended: "now", exit: 0 });
    expect(node("prd-t", "--if-pid", "x", "ended=now").status).toBe(2);
  });

  // B-871: a test that inherits the session's records' folder (the real one)
  // fails instead of writing into it.
  it("refuses a write to the real checkout's .loops/.sessions under Vitest, and allows a temp one", () => {
    const main = git(HERE, "worktree", "list", "--porcelain")
      .split("\n")[0]
      .replace(/^worktree /, "");
    // A checkout that is itself in the temp dir (the standalone run's copy) stands
    // in for one outside it: the guard goes by the path, and refuses before writing.
    const inTmp = main.startsWith(realpathSync(tmpdir()));
    const real = join(inTmp ? "/risa-not-tmp/checkout" : main, ".loops", ".sessions");
    const probe = "b871-guard-probe";
    expect(liveDirRefusal(real)).toMatch(
      /refusing to write session records into .*\.loops\/\.sessions under Vitest/,
    );
    expect(() => writeRecord(real, probe, { pid: 1 })).toThrow(/a records' folder in a temp dir/);
    expect(existsSync(join(real, `${probe}.json`))).toBe(false);
    // Outside Vitest, any folder; under it, a temp dir's .loops/.sessions, or one not named so.
    expect(liveDirRefusal(real, {})).toBeNull();
    const tmp = testTempDir("sessions-guard-");
    const temp = join(tmp, "repo", ".loops", ".sessions");
    expect(liveDirRefusal(temp)).toBeNull();
    expect(writeRecord(temp, probe, { pid: 1 })).toEqual({ pid: 1 });
    expect(liveDirRefusal("/nowhere/repo/.loops/.sessions", { VITEST: "true" }, tmp)).toMatch(/refusing/);
    expect(liveDirRefusal("/nowhere/repo/records", { VITEST: "true" }, tmp)).toBeNull();
  });
});

describe("which process pnpm prd end ends (B-810)", () => {
  // 10: launchd-ish; 20: session.sh prd-t; 21: its claude; 22: a shell in it; 23: a claude under that shell;
  // 30: session.sh prd-t (a reopen); 31: its claude; 40: a stray claude; 50: sleep.
  const table = new Map([
    [10, { ppid: 1, args: "launchd" }],
    [20, { ppid: 10, args: "bash /r/loops/sessions/session.sh prd-t -- x" }],
    [21, { ppid: 20, args: "claude-stub --remote-control prd-t" }],
    [22, { ppid: 21, args: "bash -c pnpm prd end prd-t" }],
    [23, { ppid: 22, args: "bash /bin/claude-stub" }],
    [30, { ppid: 10, args: "/r/loops/sessions/session.sh prd-t -- x" }],
    [31, { ppid: 30, args: "claude-stub" }],
    [40, { ppid: 10, args: "claude-stub" }],
    [50, { ppid: 10, args: "sleep 30" }],
  ]);
  const cwds = { 21: "/w", 23: "/w", 31: "/w", 40: "/elsewhere" };
  const facts = (/** @type {number[]} */ drop = [], live = true, cwd = cwds) => ({
    live,
    table: new Map([...table].filter(([p]) => !drop.includes(p))),
    claude: "claude-stub",
    cwdOf: (/** @type {number} */ p) => /** @type {Record<number, string>} */ (cwd)[p] ?? null,
  });
  const rec = (pid) => ({ pid, dir: "/w", started: "2026-11-26T00:00:00Z" });

  it("reads session.sh's name from its command line, as the command or bash's script", () => {
    expect(wrapperName("bash /r/loops/sessions/session.sh prd-t -- x")).toBe("prd-t");
    expect(wrapperName("/r/loops/sessions/session.sh plan-v")).toBe("plan-v");
    expect(wrapperName("claude-stub session.sh prd-t")).toBeNull();
    expect(wrappedAs(21, table, "claude-stub")).toBe("prd-t");
    // A claude inside a session's shell isn't that session's claude.
    expect(wrappedAs(23, table, "claude-stub")).toBeNull();
    expect(wrappedAs(40, table, "claude-stub")).toBeNull();
  });

  it("ends the record's pid when it is the session's claude", () => {
    expect(endTarget("prd-t", rec(21), facts([30, 31]))).toEqual({ pid: 21, how: "record" });
    // Its wrapper gone, it is still the session's by its directory.
    const orphan = facts([30, 31]);
    orphan.table.set(21, { ppid: 1, args: "claude-stub" });
    expect(endTarget("prd-t", rec(21), orphan)).toEqual({ pid: 21, how: "record" });
  });

  it("refuses a stale pid that isn't the session's claude, and kills nothing", () => {
    expect(endTarget("prd-t", rec(50), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(/pid 50 in prd-t's record isn't its claude \(it runs sleep 30\)/),
    });
    expect(endTarget("prd-t", rec(40), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(
        /a claude neither under session.sh prd-t, nor in \/w, nor this shell's own/,
      ),
    });
    // The caller's own claude (a session ending itself) is its own, record dir or not.
    expect(endTarget("prd-t", { pid: 40 }, { ...facts([20, 21, 30, 31]), caller: 40 })).toEqual({
      pid: 40,
      how: "record",
    });
    expect(endTarget("prd-t", rec(99_999_999), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(/no such process/),
    });
  });

  it("ends the reopened session when the record still names an older pid", () => {
    expect(endTarget("prd-t", rec(50), facts([20, 21]))).toEqual({ pid: 31, how: "reopened" });
    expect(endTarget("prd-t", rec(40), facts([20, 21]))).toEqual({ pid: 31, how: "reopened" });
    // Not live by its record (a dead or reused pid): the live reopen still ends.
    expect(endTarget("prd-t", rec(46), facts([20, 21], false))).toEqual({ pid: 31, how: "reopened" });
    // One in another directory (another checkout's prd-t) isn't this record's.
    expect(endTarget("prd-t", rec(50), facts([20, 21], true, { ...cwds, 31: "/other" }))).toMatchObject({
      refuse: expect.any(String),
    });
  });

  it("refuses two live sessions under one name, and says ended when none is", () => {
    expect(endTarget("prd-t", rec(21), facts())).toMatchObject({
      refuse: expect.stringMatching(/more than one live claude \(pids 21, 31\)/),
    });
    expect(endTarget("prd-t", rec(21), facts([20, 21, 30, 31], false))).toEqual({ ended: true });
  });

  it("with twins, names the unrecorded duplicates beside a live record, and only then (RISA-1965)", () => {
    // Without the flag it still refuses, and says how to end the twin.
    expect(endTarget("prd-t", rec(21), facts())).toMatchObject({ refuse: expect.stringMatching(/--twins/) });
    expect(endTarget("prd-t", rec(21), { ...facts(), twins: true })).toEqual({
      pid: 21,
      how: "record",
      twins: [31],
    });
    // Two twins: both.
    const three = facts();
    three.table.set(60, { ppid: 10, args: "bash /r/loops/sessions/session.sh prd-t" });
    three.table.set(61, { ppid: 60, args: "claude-stub" });
    const cwdOf = (/** @type {number} */ p) => (p === 61 ? "/w" : facts().cwdOf(p));
    expect(endTarget("prd-t", rec(21), { ...three, cwdOf, twins: true })).toMatchObject({
      pid: 21,
      twins: [31, 61],
    });
    // A stale record: nothing says which of the two is the session's.
    expect(endTarget("prd-t", rec(50), { ...facts(), twins: true })).toMatchObject({
      refuse: expect.stringMatching(/more than one live claude/),
    });
    // No twin: the plain record answer.
    expect(endTarget("prd-t", rec(21), { ...facts([30, 31]), twins: true })).toEqual({
      pid: 21,
      how: "record",
    });
  });
});

// The stub: records its pid, args and the record it sees, then behaves as
// STUB_MODE says.
const STUB = `#!/usr/bin/env bash
mkdir -p "$STUB_STATE"
# \`claude stop <id>\`: recorded, nothing else.
[[ \${1:-} != stop ]] || { echo "$*" > "$STUB_STATE/stop"; exit 0; }
echo "$$" > "$STUB_STATE/pid"
printf '%s\\n' "$@" > "$STUB_STATE/args"
pwd -P > "$STUB_STATE/cwd"
echo "\${RISA_SESSION_NAME:-} \${RISA_CONTEXT_HOOK:-}" > "$STUB_STATE/hook"
[[ -z \${STUB_NAME:-} ]] || cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-start" 2>/dev/null || true
# One sleep, not ten a second: three stubs' forks slowed what their case timed (RISA-3981). Off
# the stub's pipes, so one outliving a killed stub holds no case's output open.
nap() { sleep "$((\${STUB_TICKS:-100} / 10))" < /dev/null > /dev/null 2>&1; }
case \${STUB_MODE:-exit} in
  exit) exit "\${STUB_EXIT:-0}" ;;
  ancestor) bash -c 'node "$SESSIONS_MJS" ancestor; echo "exit $?"' > "$STUB_STATE/ancestor" ;;
  end) "$NODE" "$FRONT" end > "$STUB_STATE/end.out" 2>&1; sleep 5 ;;
  end-bg) CLAUDE_PID=$$ "$NODE" "$FRONT" end > "$STUB_STATE/end.out" 2>&1; echo "exit $?" >> "$STUB_STATE/end.out" ;;
  wait) touch "$STUB_STATE/ready"; nap ;;
  stubborn) trap '' TERM; touch "$STUB_STATE/ready"; nap ;;
esac
`;

/**
 * A session.sh that only runs the stub claude and exits as it did: a session `prd end` finds under
 * its name without the real wrapper's own node starts (RISA-3981).
 */
const WRAPPER = '#!/usr/bin/env bash\n"$RISA_CLAUDE_BIN"\nexit $?\n';
/** The backlog command for a case that reads nothing of it: every item is B-1, held by hotfix-menu. */
const BACKLOG_STUB = `console.log(process.argv[2] === "add" ? "added B-1"
  : "B-1 · bug · a fault\\n  status: in-progress\\n\\nHotfix hotfix-menu opened by coordinator");
`;

/** The fixture's backlog: empty, for an agent's hotfix to file its item in (RISA-2156). */
const BACKLOG_MD = "# Backlog\n\n## Items\n";
/** Whether no process is left in group PGID, a zombie not yet reaped among them. */
const groupGone = (/** @type {number | undefined} */ pgid) => {
  if (!pgid) return true;
  try {
    process.kill(-pgid, 0);
    return false;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "ESRCH";
  }
};
const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** The folder every case copies: the repo, its worktrees and the stub, built once. */
let template;
const compileCache = useCompileCache();
beforeAll(() => {
  template = realpathSync(tempDir("sessions-template-"));
  const main = join(template, "repo");
  const loops = join(main, ".loops");
  const bin = join(template, "bin");
  mkdirSync(bin);
  const stub = join(bin, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  // Written once, before any start: a rewrite beside a starting bash gave it an empty script (RISA-3981).
  mkdirSync(join(template, "wrapper"));
  writeFileSync(join(template, "wrapper", "session.sh"), WRAPPER);
  git(template, "init", "-q", "-b", "dev", main);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/backlog.md"), BACKLOG_MD);
  writeFileSync(join(main, "plans/w-plan.md"), "# Plan: W\n\n## Status\n\nNot started.\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  // Cut before the scripts are committed: every case copies these, and runs main's.
  git(main, "worktree", "add", "-q", "-b", "prd/w", join(loops, "w"), "dev");
  git(main, "worktree", "add", "-q", "-b", "plan/v", join(loops, "plan-v"), "dev");
  for (const name of ["trim", "menu"])
    git(main, "worktree", "add", "-q", "-b", `hotfix/${name}`, join(loops, `hotfix-${name}`), "dev");
  mkdirSync(join(main, "loops"), { recursive: true });
  copyLoops(main, {
    roots: [
      "commands/cli.ts",
      "sessions/sessions.ts",
      "asks/message-pickup.ts",
      "sessions/session-names.ts",
      "sessions/captain.ts",
      "config/host.ts",
      "config/machine.ts",
      "config/config.ts",
      "sessions/planner-model.ts",
    ].map((f) => `loops/${f}`),
    extra: [
      "shared/lib.sh",
      "backlog-config.sh",
      "sessions/session.sh",
      "sessions/end-session.sh",
      "prompt.sh",
      "inbox-settings.json",
    ],
  });
  cpSync(join(HERE, "..", "prompts"), join(main, "loops", "prompts"), { recursive: true });
  // The standing cost sweep a backlog or inbox start leaves running: no case reads it.
  mkdirSync(join(main, "loops", "cost"), { recursive: true });
  writeFileSync(join(main, "loops", "cost", "cost.ts"), "export {};\n");
  mkdirSync(join(main, "backlog"), { recursive: true });
  // The backlog command: an agent's hotfix with no --item files its urgent item (RISA-2156).
  copyBacklog(main);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: the scripts");
  // One pack, not a file an object, and no sample hooks: fewer files in each copy.
  git(main, "repack", "-adq");
  rmSync(join(main, ".git", "hooks"), { recursive: true, force: true });
}, scaledWait(60_000));
// The file's compile cache filled once, under the hook's limit: the first five cases, starting
// together, each compiled the same modules (RISA-3981).
beforeAll(async () => {
  const finished = [];
  const { run } = await setup({ onTestFinished: (fn) => finished.push(fn) });
  try {
    await Promise.all([
      run("sessions/session.sh", ["prd-warm", "--", "--remote-control", "prd-warm", "x"]),
      run("commands/cli.ts", ["end", "prd-none"]),
      run("prompt.sh", ["backlog"]),
    ]);
  } finally {
    await Promise.all(finished.map((fn) => fn()));
  }
}, scaledWait(60_000));
afterAll(() => removeTemp(template));

/**
 * One case's own copy of the template and its helpers (RISA-3869): the cases below spend
 * most of their time waiting on child processes, so they run concurrently, and each reads
 * only its own root. Sessions of one name in two cases never meet: `prd end` takes a
 * claude for a record's only in the record's folder. When the case finishes its processes
 * are killed, and its copy goes once they are gone; a killed worker's end at their limit
 * (RISA-3891).
 * @param {{ onTestFinished: (fn: () => Promise<void>) => void }} context
 */
async function setup({ onTestFinished }) {
  const root = realpathSync(tempDir("sessions-test-"));
  /** @type {ReturnType<typeof spawnGroup>[]} */
  const children = [];
  let finished = false;
  onTestFinished(async () => {
    finished = true;
    for (const c of children) c.stopGroup();
    await until(() => children.every((c) => groupGone(c.pid)));
    removeTemp(root);
  });
  /**
   * Starts a command in a process group of its own; done resolves {status, signal, stdout,
   * stderr} when it exits. The limit outlasts every case's own.
   */
  const launch = (cmd, args, opts = {}) => {
    // A timed-out case's body runs on: what it starts now, nothing would stop.
    if (finished) throw new Error(`the case has finished: not starting ${cmd}`);
    const child = spawnGroup(cmd, args, {
      ...opts,
      stdio: ["ignore", "pipe", "pipe"],
      limit: Math.ceil(scaledWait(120_000) / 1000),
      // The hook above stops it: the copy's removal waits for every group.
      onFinished: () => {},
    });
    children.push(child);
    let stdout = "",
      stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (stderr += d));
    const done = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
    });
    return { child, done };
  };
  // cp, not cpSync, which would hold up the cases beside this one.
  const copy = await launch("cp", ["-R", `${template}/.`, root]).done;
  if (copy.status !== 0)
    throw new Error(`copying the fixture failed (${copy.status ?? copy.signal}): ${copy.stderr}`);
  const main = join(root, "repo");
  const loops = join(main, ".loops");
  const sessions = join(loops, ".sessions");
  const state = join(root, "state");
  const stub = join(root, "bin", "claude-stub");
  const scripts = (f) => join(main, "loops", f);
  // Git names a worktree and its repo to each other by absolute path.
  for (const tree of ["w", "plan-v", "hotfix-trim", "hotfix-menu"]) {
    const admin = join(main, ".git", "worktrees", tree);
    writeFileSync(join(admin, "gitdir"), `${join(loops, tree, ".git")}\n`);
    writeFileSync(join(loops, tree, ".git"), `gitdir: ${admin}\n`);
  }
  const env = {
    ...process.env,
    ...compileCache(root),
    TRUNK: "dev",
    // The temp repo's main, named: never found through `git worktree list` (RISA-3665).
    RISA_MAIN: main,
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: "",
    RISA_END_WAIT: "",
    // A background session's marks (claude --bg), set only by the case that wants them.
    CLAUDE_JOB_DIR: "",
    CLAUDE_PID: "",
    STUB_STATE: state,
    SESSIONS_MJS: scripts("sessions/sessions.ts"),
    FRONT: scripts("commands/cli.ts"),
    NODE: process.execPath,
  };
  /**
   * Launches a command in the background on this copy. A waiting stub lives STUB_TICKS
   * tenths of a second: as long as launch's own limit, so a slow `prd end` under load still
   * finds it running. The case's finish stops it.
   */
  const start = (cmd, args, extra = {}, cwd = main) => {
    const ticks = String(Math.round(scaledWait(120_000) / 100));
    return launch(cmd, args, { cwd, env: { ...env, STUB_TICKS: ticks, ...extra } });
  };
  /**
   * A live session of NAME, its stub's state in STUB_STATE, without session.sh's start (RISA-3981),
   * for a case that reads only what ends it. `recorded: false` leaves it unrecorded (a twin).
   */
  const seeded = async (name, { recorded = true, mode = "wait", dir = state } = {}) => {
    const started = new Date().toISOString();
    const s = start("bash", [join(root, "wrapper", "session.sh"), name], {
      STUB_MODE: mode,
      STUB_STATE: dir,
    });
    const ready = () => existsSync(join(dir, "ready"));
    /** @type {{ status: number | null, signal: string | null, stderr: string } | undefined} */
    let exited;
    void s.done.then((r) => (exited = r));
    await until(() => ready() || exited);
    if (exited && !ready())
      throw new Error(
        `${name}'s stub exited before it was ready (${exited.status ?? exited.signal}): ${exited.stderr}`,
      );
    const pid = Number(readFileSync(join(dir, "pid"), "utf8").trim());
    if (recorded) writeRecord(sessions, name, { pid, started, kind: "prd", topic: "t", dir: main });
    return { ...s, pid };
  };
  return {
    root,
    main,
    loops,
    sessions,
    seeded,
    /** prompt.sh prints its arguments: half a dozen node starts a case that reads no prompt saves. */
    stubPrompt: () => writeFileSync(scripts("prompt.sh"), '#!/usr/bin/env bash\necho "prompt.sh $*"\n'),
    stubBacklog: () => writeFileSync(join(main, "loops/commands/backlog-front.ts"), BACKLOG_STUB),
    state,
    stub,
    env,
    scripts,
    start,
    record: (name) => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8")),
    stubPid: () => Number(readFileSync(join(state, "pid"), "utf8").trim()),
    /** One of the repo's scripts, run to its end. */
    run: (script, args, extra = {}, cwd = main) =>
      start(script.endsWith(".ts") ? process.execPath : "bash", [scripts(script), ...args], extra, cwd).done,
  };
}

/** Takes a slot per case, as the landing cases do: each starts node processes one after another. */
const slots = landSlots();
const takeSlot = () => {
  beforeEach(() => slots.take());
  afterEach(() => slots.give());
};

describe("the start claim (RISA-1961)", () => {
  const now = Date.parse("2026-12-03T19:10:00Z");
  /** A process table: pid → its start (ISO), else none. */
  const procs = (/** @type {Record<number, string>} */ t) => (/** @type {number} */ pid) =>
    t[pid] ? { startedMs: Date.parse(t[pid]) } : null;

  it("one wrapper holds it; a second gets the holder's pid until it is released", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 100: "2026-12-03T19:07:24Z", 200: "2026-12-03T19:08:06Z" });
    expect(claimPending(dir, "coordinator", 100, ps, now)).toEqual({ ok: true });
    expect(readPending(dir, "coordinator")).toEqual({ pid: 100, started: "2026-12-03T19:07:24.000Z" });
    expect(pendingPid(dir, "coordinator", ps, now)).toBe(100);
    expect(claimPending(dir, "coordinator", 200, ps, now)).toEqual({ held: 100 });
    // Its own claim again is fine; another's release leaves it.
    expect(claimPending(dir, "coordinator", 100, ps, now)).toEqual({ ok: true });
    expect(releasePending(dir, "coordinator", 200)).toBe(false);
    expect(releasePending(dir, "coordinator", 100)).toBe(true);
    expect(pendingPid(dir, "coordinator", ps, now)).toBeNull();
    expect(claimPending(dir, "coordinator", 200, ps, now)).toEqual({ ok: true });
  });

  it("takes over a dead wrapper's claim, or one whose pid another process reuses", () => {
    const dir = testTempDir("sessions-claim-");
    expect(claimPending(dir, "prd-t", 100, procs({ 100: "2026-12-03T19:00:00Z" }), now)).toEqual({
      ok: true,
    });
    expect(claimPending(dir, "prd-t", 200, procs({ 200: "2026-12-03T19:05:00Z" }), now)).toEqual({
      ok: true,
    });
    expect(readPending(dir, "prd-t")?.pid).toBe(200);
    const reused = procs({ 200: "2026-12-03T19:09:00Z", 300: "2026-12-03T19:09:30Z" });
    expect(pendingPid(dir, "prd-t", reused, now)).toBeNull();
    expect(claimPending(dir, "prd-t", 300, reused, now)).toEqual({ ok: true });
  });

  it("replaces a dead claim under the takeover guard, dropping a guard whose holder is gone", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 300: "2026-12-03T19:09:00Z" });
    writeFileSync(join(dir, "prd-t.pending"), JSON.stringify({ pid: 100, started: "2026-12-03T19:00:00Z" }));
    writeFileSync(
      join(dir, "prd-t.pending.takeover"),
      JSON.stringify({ pid: 200, started: "2026-12-03T19:01:00Z" }),
    );
    expect(claimPending(dir, "prd-t", 300, ps, now)).toEqual({ ok: true });
    expect(readPending(dir, "prd-t")?.pid).toBe(300);
    expect(existsSync(join(dir, "prd-t.pending.takeover"))).toBe(false);
  });

  it("refuses a wrapper whose name's live session started after it began; one already running when it began is no bar", () => {
    const dir = testTempDir("sessions-claim-");
    // Both wrappers stalled before the claim; the other got through first and exec'd its claude (pid 300).
    writeRecord(dir, "coordinator", { pid: 300, started: "2026-12-03T19:15:28Z" });
    const ps = procs({ 200: "2026-12-03T19:08:06Z", 300: "2026-12-03T19:15:28Z" });
    expect(claimPending(dir, "coordinator", 200, ps, Date.parse("2026-12-03T19:15:29Z"))).toEqual({
      held: 300,
    });
    // Refused with the claim taken: the claim goes again.
    expect(readPending(dir, "coordinator")).toBeNull();
    // A session that was already running when this wrapper began (a second start by hand) isn't refused.
    const later = procs({ 400: "2026-12-03T19:16:00Z", 300: "2026-12-03T19:15:28Z" });
    expect(claimPending(dir, "coordinator", 400, later, Date.parse("2026-12-03T19:16:01Z"))).toEqual({
      ok: true,
    });
  });

  it("with the wrapper's own begin in ms, refuses a session started under a second after it (RISA-1973)", () => {
    const dir = testTempDir("sessions-claim-");
    writeRecord(dir, "coordinator", { pid: 300, started: "2026-12-03T19:15:28.700Z" });
    // ps reads both to the second, rounded late: without the begin, 200 would pass.
    const ps = procs({ 200: "2026-12-03T19:15:29Z", 300: "2026-12-03T19:15:29Z" });
    const at = Date.parse("2026-12-03T19:15:30Z");
    const begun = (/** @type {string} */ iso) => Date.parse(`2026-12-03T${iso}Z`);
    expect(claimPending(dir, "coordinator", 200, ps, at, undefined, begun("19:15:28.200"))).toEqual({
      held: 300,
    });
    expect(readPending(dir, "coordinator")).toBeNull();
    // The record began before this wrapper did: no bar.
    expect(claimPending(dir, "coordinator", 200, ps, at, undefined, begun("19:15:28.900"))).toEqual({
      ok: true,
    });
  });

  it("reads a record's or claim's start to the ms as live as its seconds form", () => {
    const dir = testTempDir("sessions-claim-");
    const ps = procs({ 100: "2026-12-03T19:07:25Z" });
    for (const started of ["2026-12-03T19:07:24.613Z", "2026-12-03T19:07:24Z"]) {
      expect(isLive({ pid: 100, started }, ps(100), now)).toBe(true);
      writeFileSync(join(dir, "coordinator.pending"), JSON.stringify({ pid: 100, started }));
      expect(pendingPid(dir, "coordinator", ps, now)).toBe(100);
    }
  });
});

describe.concurrent("session.sh", () => {
  takeSlot();
  it("exits before claude while another live wrapper is still starting the name, and leaves no claim of its own (RISA-1961)", async (context) => {
    const { sessions, state, scripts, record, stubPid, run, start } = await setup(context);
    // A live process stands in for the first wrapper, stalled before its exec.
    const other = spawnGroup("sleep", ["300"], {
      stdio: "ignore",
      limit: 300,
      onFinished: context.onTestFinished,
    });
    const proc = processOf(/** @type {number} */ (other.pid));
    expect(proc).not.toBeNull();
    mkdirSync(sessions, { recursive: true });
    const claim = { pid: other.pid, started: new Date(proc?.startedMs ?? 0).toISOString() };
    writeFileSync(join(sessions, "coordinator.pending"), JSON.stringify(claim));
    const r = await run("sessions/session.sh", ["coordinator", "--", "x"], { STUB_NAME: "coordinator" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(new RegExp(`coordinator is already starting or started \\(pid ${other.pid}\\)`));
    expect(existsSync(join(state, "pid"))).toBe(false);
    expect(existsSync(join(sessions, "coordinator.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(sessions, "coordinator.pending"), "utf8"))).toEqual(claim);
    // Once that wrapper is gone, its claim is stale: the next start takes it, and drops it at the exec.
    other.stopGroup();
    await until(() => processOf(/** @type {number} */ (other.pid)) === null);
    const first = start("bash", [scripts("sessions/session.sh"), "coordinator", "--", "x"], {
      STUB_MODE: "wait",
    });
    await until(() => existsSync(join(state, "ready")));
    expect(existsSync(join(sessions, "coordinator.pending"))).toBe(false);
    expect(record("coordinator")).toMatchObject({ pid: stubPid() });
    process.kill(stubPid(), "SIGTERM");
    await first.done;
  });

  it("records the session at start and after it exits, passing its exit code on", async (context) => {
    const { sessions, state, stub, record, stubPid, run } = await setup(context);
    // A rotation's leftovers in the record are cleared at start.
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "prd-t.json"),
      JSON.stringify({ pid: 1, rotating: true, ended: "2026-11-20T00:00:00Z", exit: 0 }),
    );
    const begin = Date.now();
    const r = await run(
      "sessions/session.sh",
      ["prd-t", "--auto", "--", "--remote-control", "prd-t", "a prompt"],
      {
        STUB_NAME: "prd-t",
        STUB_EXIT: "3",
      },
    );
    const end = Date.now();
    expect(r.status).toBe(3);
    const atStart = JSON.parse(readFileSync(join(state, "record-at-start"), "utf8"));
    expect(atStart).toMatchObject({ pid: stubPid(), kind: "prd", topic: "t", auto: true });
    // To the ms (RISA-1973): within the run, where a start cut to the second could read before it.
    expect(atStart.started).toMatch(/\.\d{3}Z$/);
    expect(Date.parse(atStart.started)).toBeGreaterThanOrEqual(begin);
    expect(Date.parse(atStart.started)).toBeLessThanOrEqual(end);
    expect(atStart.command).toBe(`${stub} --permission-mode auto --remote-control prd-t a\\ prompt`);
    expect(atStart).not.toHaveProperty("rotating");
    expect(atStart).not.toHaveProperty("ended");
    expect(claudeArgs(readFileSync(join(state, "args"), "utf8"))).toEqual([
      "--settings",
      SETTINGS,
      "--permission-mode",
      "auto",
      "--remote-control",
      shown("prd-t", "prd", "prd-t"),
      "--name",
      shown("prd-t", "prd", "prd-t"),
      "a prompt",
      ...AGENTS,
      "",
    ]);
    const after = record("prd-t");
    expect(after).toMatchObject({ pid: stubPid(), exit: 3, auto: true });
    expect(Date.parse(after.ended)).toBeGreaterThanOrEqual(Date.parse(after.started));
  });

  it("records --managed (the dispatcher's), and by hand without it", async (context) => {
    const { state, record, run } = await setup(context);
    const r = await run("sessions/session.sh", ["plan-m", "--auto", "--managed", "--", "x"], {
      STUB_NAME: "plan-m",
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(join(state, "record-at-start"), "utf8"))).toMatchObject({
      kind: "plan",
      auto: true,
      managed: true,
    });
    expect(claudeArgs(readFileSync(join(state, "args"), "utf8"))).toEqual([
      "--settings",
      SETTINGS,
      "--permission-mode",
      "auto",
      "x",
      ...AGENTS,
      "",
    ]);
    expect(record("plan-m")).toMatchObject({ managed: true, exit: 0 });
    expect((await run("sessions/session.sh", ["plan-m", "--", "x"], { STUB_NAME: "plan-m" })).status).toBe(0);
    expect(record("plan-m")).toMatchObject({ managed: false, auto: false });
  });

  // RISA-3252, RISA-3359: both stubs outlive any start (afterEach kills them), and each start
  // gets the slow start a loaded check gives it; a stub that lived only as long as the wait
  // for the second start could exit on its own before the test ended it.
  it(
    "leaves a newer session's record live when an older one under the same name exits",
    async (context) => {
      const { state, scripts, record, stubPid, start } = await setup(context);
      const live = { STUB_MODE: "wait", STUB_TICKS: String(Math.round(scaledWait(120_000) / 100)) };
      const first = start("bash", [scripts("sessions/session.sh"), "prd-t", "--", "x"], live);
      await until(() => existsSync(join(state, "ready")), 25_000);
      const firstPid = stubPid();
      rmSync(join(state, "ready"));
      const second = start("bash", [scripts("sessions/session.sh"), "prd-t", "--", "x"], live);
      await until(() => existsSync(join(state, "ready")) && stubPid() !== firstPid, 25_000);
      const secondPid = stubPid();
      process.kill(firstPid, "SIGTERM");
      const a = await first.done;
      expect(a.status).toBe(143);
      expect(a.stderr).toMatch(/belongs to a newer session now; its end \(pid \d+\) isn't recorded/);
      expect(record("prd-t")).toMatchObject({ pid: secondPid });
      expect(record("prd-t")).not.toHaveProperty("ended");
      process.kill(secondPid, "SIGTERM");
      const b = await second.done;
      expect(b.stderr).not.toMatch(/session.sh:/);
      expect(record("prd-t")).toMatchObject({ pid: secondPid, exit: 143 });
      expect(record("prd-t")).toHaveProperty("ended");
    },
    scaledWait(90_000),
  );

  it("takes the kind and topic from a planner's name, and refuses a name it can't type", async (context) => {
    const { record, run } = await setup(context);
    expect((await run("sessions/session.sh", ["plan-u", "--", "x"], { STUB_NAME: "plan-u" })).status).toBe(0);
    expect(record("plan-u")).toMatchObject({
      kind: "plan",
      topic: "u",
      auto: false,
      managed: false,
      exit: 0,
    });
    const r = await run("sessions/session.sh", ["other", "--", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--kind prd\|plan\|slice\|side\|backlog\|hotfix\|recovery/);
    const bad = await run("sessions/session.sh", ["other", "--kind", "nope", "--", "x"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(
      /--kind prd\|plan\|slice\|side\|backlog\|hotfix\|recovery\|inbox\|tender\|coordinator \(nope\)/,
    );
  });

  it.for([
    ["hotfix-trim", "hotfix", "trim"],
    ["slice-trim-2", "slice", "trim"],
    ["recover", "recovery", undefined],
  ])("records %s as kind %s, with its model", async ([name, kind, topic], context) => {
    const { record, run } = await setup(context);
    const r = await run(
      "sessions/session.sh",
      [name, "--", "--model", "sonnet", "--remote-control", name, "a prompt"],
      {
        STUB_NAME: name,
      },
    );
    expect(r.status).toBe(0);
    const rec = record(name);
    expect(rec).toMatchObject({ kind, model: "sonnet", exit: 0 });
    expect(rec.topic).toBe(topic);
  });

  it("reads --model=<m>, and a later session with no model clears the old one", async (context) => {
    const { record, run } = await setup(context);
    expect(
      (await run("sessions/session.sh", ["backlog", "--", "--model=haiku", "x"], { STUB_NAME: "backlog" }))
        .status,
    ).toBe(0);
    expect(record("backlog").model).toBe("haiku");
    expect((await run("sessions/session.sh", ["backlog", "--", "x"], { STUB_NAME: "backlog" })).status).toBe(
      0,
    );
    expect(record("backlog").model).toBeUndefined();
  });
});

describe.concurrent("liveness", () => {
  takeSlot();
  it("is live while the session runs, ended after, and never for a reused pid", async (context) => {
    const { sessions, state, scripts, stubPid, start } = await setup(context);
    const s = start("bash", [scripts("sessions/session.sh"), "prd-t", "--", "x"], { STUB_MODE: "wait" });
    await until(() => existsSync(join(state, "ready")));
    const node = (args) => start("node", [scripts("sessions/sessions.ts"), ...args]).done;
    expect((await node(["live", "prd-t"])).stdout.trim()).toBe(String(stubPid()));
    process.kill(stubPid(), "SIGTERM");
    await s.done;
    expect((await node(["live", "prd-t"])).status).toBe(1);
    // This test's own pid is live, but it isn't the process the record started.
    writeFileSync(
      join(sessions, "prd-old.json"),
      JSON.stringify({ pid: process.pid, kind: "prd", started: "2026-01-01T00:00:00Z" }),
    );
    expect((await node(["live", "prd-old"])).status).toBe(1);
    const list = JSON.parse((await node(["list", "--json"])).stdout);
    expect(list.map((r) => [r.name, r.live])).toEqual([
      ["prd-old", false],
      ["prd-t", false],
    ]);
  });

  it("gives prd and plan sessions the context hook and a hotfix the inbox recorder, whatever it inherited", async (context) => {
    const { state, scripts, record, run } = await setup(context);
    const argsOf = () => claudeArgs(readFileSync(join(state, "args"), "utf8").trim());
    // A prd's and a plan's settings: "records the session at start" and "records --managed" above.
    const inherited = { RISA_SESSION_NAME: "prd-other", RISA_CONTEXT_HOOK: "/elsewhere" };
    expect((await run("sessions/session.sh", ["hotfix-t", "--", "go"], inherited)).status).toBe(0);
    // Its settings (the inbox keys alone, offload-last-hop-4), then the conversation id it records (RISA-1186).
    expect(argsOf()[0]).toBe("--settings");
    expect(argsOf().slice(2)).toEqual([
      "--session-id",
      record("hotfix-t").session,
      "--permission-mode",
      "auto",
      "go",
      ...AGENTS,
    ]);
    const hook = () => readFileSync(join(state, "hook"), "utf8").trim();
    expect(hook()).toBe(`hotfix-t ${scripts("sessions/inbox-record.ts")}`);
    expect((await run("sessions/session.sh", ["prd-t", "--", "go"])).status).toBe(0);
    expect(hook()).toBe(`prd-t ${scripts("sessions/context.ts")}`);
  });

  it("gives a backlog session the context hook, a named one too", async (context) => {
    const { state, run } = await setup(context);
    const argsOf = () => claudeArgs(readFileSync(join(state, "args"), "utf8").trim());
    for (const name of ["backlog", "backlog-tax"]) {
      expect((await run("sessions/session.sh", [name, "--", "--model", "opus", "go"])).status).toBe(0);
      expect(argsOf()).toEqual([
        BACKLOG_ALLOWED,
        "--settings",
        SETTINGS,
        "--permission-mode",
        "auto",
        "--model",
        "opus",
        "go",
        ...AGENTS,
      ]);
    }
  });

  it("finds the ancestor claude from a shell under the stub, and none from one that isn't", async (context) => {
    const { state, stub, scripts, stubPid, start } = await setup(context);
    expect((await start(stub, [], { STUB_MODE: "ancestor" }).done).status).toBe(0);
    expect(readFileSync(join(state, "ancestor"), "utf8")).toBe(`${stubPid()}\nexit 0\n`);
    const r = await start("node", [scripts("sessions/sessions.ts"), "ancestor"]).done;
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });
});

describe.concurrent("pnpm prd end", () => {
  takeSlot();
  it("ends a named session through its record, and its wrapper records the end", async (context) => {
    const { loops, state, scripts, record, stubPid, run, start } = await setup(context);
    // Its empty mailbox folder goes with it (RISA-2726).
    // file form: goes with direct-messaging-5 (it reads only whether the folder exists)
    const box = join(loops, ".messages-to", "prd-t");
    mkdirSync(box, { recursive: true });
    const s = start("bash", [scripts("sessions/session.sh"), "prd-t", "--", "x"], { STUB_MODE: "wait" });
    await until(() => existsSync(join(state, "ready")));
    const r = await run("commands/cli.ts", ["end", "prd-t"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`Ending prd-t \\(pid ${stubPid()}, from its record\\)`));
    expect(r.stderr).not.toMatch(/warning/);
    expect(existsSync(box)).toBe(false);
    const { status } = await s.done;
    expect(status).toBe(143);
    expect(record("prd-t")).toMatchObject({ exit: 143 });
    // Again, once it has ended ("isn't running"): the next case.
  });

  // RISA-2804: a missing pickup module skipped the drop silently; a failed drop warns and
  // never fails the end.
  it("warns on stderr when an ended session's mailbox drop fails", async (context) => {
    const { loops, sessions, scripts, run } = await setup(context);
    const pickup = scripts("asks/message-pickup.ts");
    renameSync(pickup, `${pickup}.away`);
    try {
      // file form: goes with direct-messaging-5 (it reads only whether the folder exists)
      const box = join(loops, ".messages-to", "prd-gone");
      mkdirSync(box, { recursive: true });
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, "prd-gone.json"),
        JSON.stringify({ kind: "prd", pid: 1, ended: "2026-01-01T00:00:00Z", exit: 0 }),
      );
      const r = await run("commands/cli.ts", ["end", "prd-gone"]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/prd-gone isn't running/);
      expect(r.stderr).toMatch(/warning: couldn't remove prd-gone's empty mailbox folder: .*Error/);
      expect(existsSync(box)).toBe(true);
    } finally {
      renameSync(`${pickup}.away`, pickup);
    }
  });

  it("with no name, ends the calling shell's own session: its worktree's record", async (context) => {
    const { loops, state, scripts, stubPid, start } = await setup(context);
    const s = start(
      "bash",
      [scripts("sessions/session.sh"), "prd-w", "--", "x"],
      { STUB_MODE: "end" },
      join(loops, "w"),
    );
    const { status } = await s.done;
    expect(status).toBe(143);
    expect(readFileSync(join(state, "end.out"), "utf8")).toMatch(
      new RegExp(`Ending prd-w \\(pid ${stubPid()}, from its record\\)`),
    );
  });

  it("with no name and no record, ends the shell's ancestor claude", async (context) => {
    const { state, stub, stubPid, start } = await setup(context);
    const s = start(stub, [], { STUB_MODE: "end" });
    const { signal } = await s.done;
    expect(signal).toBe("SIGTERM");
    expect(readFileSync(join(state, "end.out"), "utf8")).toMatch(
      new RegExp(`Ending this shell's claude \\(pid ${stubPid()}, from the calling shell's ancestor\\)`),
    );
  });

  // RISA-4249: a TERM to a background session's claude took the background daemon down, and
  // every background session on the machine with it.
  it("with no name and no record, stops a background session's own claude through claude stop, never signalling it", async (context) => {
    const { root, state, stub, start } = await setup(context);
    const s = start(stub, [], { STUB_MODE: "end-bg", CLAUDE_JOB_DIR: join(root, "jobs", "c50cd7df") });
    const { status, signal } = await s.done;
    expect(signal).toBe(null);
    expect(status).toBe(0);
    expect(readFileSync(join(state, "stop"), "utf8").trim()).toBe("stop c50cd7df");
    const out = readFileSync(join(state, "end.out"), "utf8");
    expect(out).toMatch(/background session c50cd7df, through claude stop/);
    expect(out).toMatch(/^exit 0$/m);
  });

  // RISA-4249: a restarted background session's claude isn't named claude, so the walk found the
  // daemon above it; it finds none now, and the session is still stopped through claude stop.
  it("with no name, no record and no claude above, stops the background session it runs under", async (context) => {
    const { root, state, start } = await setup(context);
    const s = start(
      "bash",
      [
        "-c",
        'mkdir -p "$STUB_STATE"; CLAUDE_PID=$$ "$NODE" "$FRONT" end > "$STUB_STATE/end.out" 2>&1; echo "exit $?" >> "$STUB_STATE/end.out"',
      ],
      { CLAUDE_JOB_DIR: join(root, "jobs", "78b9fb3a") },
    );
    expect((await s.done).status).toBe(0);
    expect(readFileSync(join(state, "stop"), "utf8").trim()).toBe("stop 78b9fb3a");
    expect(readFileSync(join(state, "end.out"), "utf8")).toMatch(/^exit 0$/m);
  });

  it("kills a session that ignores TERM after the wait", async (context) => {
    const { seeded, run } = await setup(context);
    const s = await seeded("prd-t", { mode: "stubborn" });
    const r = await run("commands/cli.ts", ["end", "prd-t"], { RISA_END_WAIT: "1" });
    expect(r.stdout).toMatch(/ignored TERM for 1s: killed it/);
    expect((await s.done).status).toBe(137);
  });

  it.for(["another command", "a claude of no session"])(
    "refuses a record whose live pid is %s, not the session's claude, and leaves that process alone (B-810)",
    async (what, context) => {
      const { root, main, sessions, stub, run, start } = await setup(context);
      const stray = join(root, "stray");
      const { child } =
        what === "another command"
          ? start("sleep", ["300"])
          : start(stub, [], { STUB_MODE: "wait", STUB_STATE: stray }, root);
      if (what !== "another command") await until(() => existsSync(join(stray, "ready")));
      const pid = /** @type {number} */ (child.pid);
      const started = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      writeRecord(sessions, "prd-s", { pid, started, kind: "prd", topic: "s", dir: main });
      const r = await run("commands/cli.ts", ["end", "prd-s"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(new RegExp(`end: pid ${pid} in prd-s's record isn't its claude`));
      expect(r.stdout).not.toMatch(/Ending/);
      expect(() => process.kill(pid, 0)).not.toThrow();
    },
  );

  it("ends the live reopened session when the record names an older pid, and gives the record its pid, so its wrapper records the end (B-810)", async (context) => {
    const { sessions, record, seeded, run, start } = await setup(context);
    const sleeper = start("sleep", ["300"]).child;
    const s = await seeded("prd-t");
    // The record went back to an older session's pid, still a running process.
    const started = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    writeRecord(sessions, "prd-t", { pid: sleeper.pid, started });
    const r = await run("commands/cli.ts", ["end", "prd-t"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      new RegExp(
        `Ending prd-t \\(pid ${s.pid}, from the live session.sh prd-t \\(its record's pid ${sleeper.pid} was stale\\)\\)`,
      ),
    );
    expect((await s.done).status).toBe(143);
    expect(() => process.kill(/** @type {number} */ (sleeper.pid), 0)).not.toThrow();
    // The wrapper writes the end only over its own pid (set --if-pid; the first case here).
    expect(record("prd-t").pid).toBe(s.pid);
  });

  // A duplicate started before the start claim (RISA-1961): a live claude under `session.sh prd-t`
  // the record doesn't name.
  const twins = async (context) => {
    const c = await setup(context);
    const [own, twin, other] = await Promise.all([
      c.seeded("prd-t"),
      c.seeded("prd-t", { recorded: false, dir: join(c.root, "twin") }),
      c.seeded("prd-u", { recorded: false, dir: join(c.root, "other") }),
    ]);
    return { ...c, own, twin, other, before: c.record("prd-t") };
  };
  const alive = (/** @type {{ pid: number }[]} */ ...all) => {
    for (const { pid } of all) expect(() => process.kill(pid, 0)).not.toThrow();
  };

  it("a plain end refuses a session with an unrecorded duplicate, naming --twins (RISA-1965)", async (context) => {
    const { run, own, twin, other } = await twins(context);
    const plain = await run("commands/cli.ts", ["end", "prd-t"]);
    expect(plain.status).toBe(1);
    expect(plain.stderr).toMatch(/--twins/);
    alive(own, twin, other);
  });

  it("--twins ends the unrecorded duplicates, and keeps the recorded session and others' (RISA-1965)", async (context) => {
    const { run, record, own, twin, other, before } = await twins(context);
    const r = await run("commands/cli.ts", ["end", "prd-t", "--twins"]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`Ending prd-t twin \\(pid ${twin.pid}\\)`));
    expect((await twin.done).status).toBe(143);
    alive(own, other);
    expect(record("prd-t")).toEqual(before);
  });

  it("--twins with no name is a usage error (RISA-1965)", async (context) => {
    const { run } = await setup(context);
    const bare = await run("commands/cli.ts", ["end", "--twins"]);
    expect(bare.status).not.toBe(0);
    expect(bare.stderr).toMatch(/usage/);
  });

  it("--twins on a headless record is a usage error and signals nothing (RISA-1965)", async (context) => {
    const { main, sessions, run, start } = await setup(context);
    const sleeper = start("sleep", ["300"]).child;
    const started = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    writeRecord(sessions, "prd-h", { pid: sleeper.pid, started, kind: "prd", headless: true, dir: main });
    const r = await run("commands/cli.ts", ["end", "prd-h", "--twins"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/usage/);
    expect(r.stdout).not.toMatch(/Ending/);
    expect(() => process.kill(/** @type {number} */ (sleeper.pid), 0)).not.toThrow();
  });

  it.for([
    ["neither a record nor a claude above it", [], /no session to end/],
    ["an unknown name", ["prd-nope"], /no session record prd-nope/],
  ])("refuses with %s", async ([, args, why], context) => {
    const { run } = await setup(context);
    const r = await run("commands/cli.ts", ["end", ...args]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(why);
  });
});

describe.concurrent("sessions start through the wrapper", () => {
  takeSlot();
  it("pnpm prd start prints a command through session.sh", async (context) => {
    const { loops, scripts, run } = await setup(context);
    const r = await run("commands/cli.ts", ["start", "w"]);
    expect(r.stdout).toContain(
      `cd ${join(loops, "w")} && ${scripts("sessions/session.sh")} prd-w -- --model opus --remote-control prd-w "$(${scripts("prompt.sh")} orchestrator w)"`,
    );
  });

  it("pnpm prd plan without --open prints the wrapped command", async (context) => {
    const { loops, scripts, run } = await setup(context);
    const printed = await run("commands/cli.ts", ["plan", "v"]);
    expect(printed.stdout).toContain(
      `cd ${join(loops, "plan-v")} && ${scripts("sessions/session.sh")} plan-v -- --model opus --remote-control plan-v`,
    );
  });

  it("pnpm prd plan --open records a planner", async (context) => {
    const { state, record, stubPid, run, stubPrompt } = await setup(context);
    stubPrompt();
    expect(
      (await run("commands/cli.ts", ["plan", "v", "--open", "--model", "opus"], { RISA_OPEN_HERE: "1" }))
        .status,
    ).toBe(0);
    expect(record("plan-v")).toMatchObject({ pid: stubPid(), kind: "plan", topic: "v", exit: 0 });
    const args = claudeArgs(readFileSync(join(state, "args"), "utf8"));
    expect(args.slice(0, 8)).toEqual([
      "--settings",
      SETTINGS,
      "--permission-mode",
      "auto",
      "--model",
      "opus",
      "--remote-control",
      shown("plan-v", "plan", "plan-v"),
    ]);
  });

  it("pnpm prd plan runs a design-fable row's planner on Fable", async (context) => {
    const { main, run } = await setup(context);
    writeFileSync(
      join(main, "plans/backlog.md"),
      "## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| `v` | design-fable, design | — | — | — |\n",
    );
    try {
      expect((await run("commands/cli.ts", ["plan", "v"])).stdout).toContain(
        "-- --model fable --remote-control plan-v",
      );
      // --model over the row's, and --open's start: commands/arms-plan.test.mjs (the planner's model stubbed).
    } finally {
      writeFileSync(join(main, "plans/backlog.md"), BACKLOG_MD);
    }
  });

  it("pnpm prd plan with no topic is a recorded backlog session in the main checkout", async (context) => {
    const { state, record, stubPid, run, stubPrompt } = await setup(context);
    stubPrompt();
    expect((await run("commands/cli.ts", ["plan", "--model", "sonnet"])).status).toBe(0);
    expect(record("backlog")).toMatchObject({ pid: stubPid(), kind: "backlog", model: "sonnet", exit: 0 });
    const args = claudeArgs(readFileSync(join(state, "args"), "utf8"));
    expect(args[0]).toEqual(BACKLOG_ALLOWED);
    expect(args.slice(3, 8)).toEqual(["--permission-mode", "auto", "--model", "sonnet", "--remote-control"]);
    // Its display name carries an admiral; the record stays backlog and remembers it.
    const { remote } = record("backlog");
    expect(ADMIRALS).toContain(remote);
    expect(args[8]).toBe(shown("backlog", "backlog", remote));
  });

  // RISA-2121, RISA-2255: the title is --remote-control's value wherever it sits (RISA-2678's
  // allow flag moved it). One start over a last one's record (RISA-3981): a first start, with no
  // record, is the case above, which reads the same field.
  it("each start of the main backlog session is a new captain", async (context) => {
    const { sessions, state, record, run, stubPrompt } = await setup(context);
    stubPrompt();
    const last = ADMIRALS[0];
    writeRecord(sessions, "backlog", { pid: 1, kind: "backlog", remote: last, exit: 0 });
    expect((await run("commands/cli.ts", ["plan"])).status).toBe(0);
    const captain = record("backlog").remote;
    expect(ADMIRALS).toContain(captain);
    expect(captain).not.toBe(last);
    const args = claudeArgs(readFileSync(join(state, "args"), "utf8"));
    expect(args[args.indexOf("--remote-control") + 1]).toBe(shown("backlog", "backlog", captain));
  });

  // The machine config's permission mode, as open-session.mjs gives its sessions (RISA-1422), for
  // the two hotfix cases below.
  // Neither reads the urgent item an agent's hotfix files (the --by case's) nor the prompt.
  const hotfixTrim = ({ root, stubBacklog, stubPrompt }) => {
    stubBacklog();
    stubPrompt();
    const machine = join(root, "machine-accept.json");
    writeFileSync(machine, JSON.stringify({ repos: [], sessions: { permissionMode: "acceptEdits" } }));
    return { RISA_MACHINE_CONFIG: machine };
  };

  it("pnpm prd hotfix without --open prints the wrapped command", async (context) => {
    const c = await setup(context);
    const { loops, scripts, run } = c;
    const mode = hotfixTrim(c);
    const printed = await run("commands/cli.ts", ["hotfix", "trim"], mode);
    expect(printed.stdout).toContain(
      `cd ${join(loops, "hotfix-trim")} && ${scripts("sessions/session.sh")} hotfix-trim -- --model opus --permission-mode acceptEdits --remote-control hotfix-trim`,
    );
    // No machine config, auto: commands/arms-hotfix.test.mjs's printed starts.
    // --open with no tty is a background launch (no tab): sessions/hotfix-arm.test.mjs.
  });

  // --open's start in two halves, each a case (RISA-3981): what the command hands session.sh and
  // records, then session.sh given just that.
  const OPENED = [
    ...["hotfix-trim", "--kind", "hotfix", "--topic", "trim", "--alone", "start", "--"],
    ...["--model", "sonnet", "--permission-mode", "acceptEdits", "--remote-control", "hotfix-trim"],
    "prompt.sh hotfix trim",
  ];

  it("pnpm prd hotfix --open starts session.sh in place, its starter recorded", async (context) => {
    const c = await setup(context);
    const { state, scripts, record, run } = c;
    const mode = hotfixTrim(c);
    writeFileSync(
      scripts("sessions/session.sh"),
      '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$STUB_STATE/session-args"\n',
    );
    mkdirSync(state);
    // No tty here: RISA_OPEN_HERE keeps the in-place session a terminal would get (RISA-1418).
    const r = await run("commands/cli.ts", ["hotfix", "trim", "--open", "--model", "sonnet"], {
      ...mode,
      RISA_OPEN_HERE: "1",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(state, "session-args"), "utf8").trimEnd().split("\n")).toEqual(OPENED);
    // No tty when it was first opened: an agent's hotfix (RISA-1688).
    expect(record("hotfix-trim").by).toBe("agent");
  });

  it("the session pnpm prd hotfix --open starts is recorded, its starter kept", async (context) => {
    const { loops, sessions, state, record, stubPid, run } = await setup(context);
    writeRecord(sessions, "hotfix-trim", { kind: "hotfix", topic: "trim", by: "agent", item: "B-1" });
    const r = await run("sessions/session.sh", OPENED, {}, join(loops, "hotfix-trim"));
    expect(r.status, r.stderr).toBe(0);
    expect(record("hotfix-trim")).toMatchObject({
      pid: stubPid(),
      kind: "hotfix",
      topic: "trim",
      model: "sonnet",
      by: "agent",
      exit: 0,
    });
    // After its settings (the inbox keys, offload-last-hop-4), a fresh hotfix leads with the
    // conversation id it records (RISA-1186).
    const all = claudeArgs(readFileSync(join(state, "args"), "utf8"));
    expect(all[0]).toBe("--settings");
    expect(all.slice(2, 10)).toEqual([
      "--session-id",
      record("hotfix-trim").session,
      "--model",
      "sonnet",
      "--permission-mode",
      "acceptEdits",
      "--remote-control",
      // An agent's hotfix has no persona (RISA-1688).
      `hotfix-trim (${loadConfig().config.name})`,
    ]);
  });

  it("pnpm prd hotfix --by records who started it and files its urgent item (RISA-1562, RISA-2156)", async (context) => {
    const { record, run } = await setup(context);
    const r = await run("commands/cli.ts", ["hotfix", "menu", "--by", "coordinator"]);
    expect(r.status, r.stderr).toBe(0);
    // An agent's hotfix with no --item files its urgent item, recorded (RISA-2156).
    const { item, ...rest } = record("hotfix-menu");
    expect(rest).toEqual({ kind: "hotfix", topic: "menu", by: "coordinator" });
    expect(item).toMatch(/^[A-Z]+-\d+$/);
  });

  // The record the case above leaves.
  const byCoordinator = { kind: "hotfix", topic: "menu", by: "coordinator", item: "B-1" };
  const RUN_THROUGH = "**Run it through: the coordinator started this hotfix, not the user.**";

  it.for([
    ["coordinator", RUN_THROUGH, "PR or local?"],
    ["user", "PR or local?", RUN_THROUGH],
  ])(
    "the hotfix prompt reads its starter, the %s, from the record (RISA-1562)",
    async ([by, says, not], context) => {
      const { sessions, run } = await setup(context);
      writeRecord(sessions, "hotfix-menu", { ...byCoordinator, by });
      const text = (await run("prompt.sh", ["hotfix", "menu"])).stdout;
      expect(text).toContain(says);
      expect(text).not.toContain(not);
    },
  );

  // A rerun with no --by, one with no record and an unknown starter: commands/arms-hotfix.test.mjs.
  it("a rerun's --by sets the starter again, its item kept (RISA-1562)", async (context) => {
    const { sessions, record, run, stubBacklog } = await setup(context);
    stubBacklog();
    writeRecord(sessions, "hotfix-menu", byCoordinator);
    expect((await run("commands/cli.ts", ["hotfix", "menu", "--by=user"])).status).toBe(0);
    expect(record("hotfix-menu")).toMatchObject({ by: "user", item: "B-1" });
  });

  it("pnpm prd plan <topic> --open with no terminal starts the planner in the background, running no claude here", async (context) => {
    const { sessions, state, scripts, run, stubPrompt } = await setup(context);
    stubPrompt();
    // A fake session.sh records its arguments, one per line (RISA-1421).
    const fake = scripts("sessions/session.sh");
    writeFileSync(fake, '#!/bin/bash\nprintf "%s\\n" "$@" > "$STUB_STATE/session-args"\n');
    chmodSync(fake, 0o755);
    mkdirSync(state, { recursive: true });
    const r = await run("commands/cli.ts", ["plan", "v", "--open", "--model", "sonnet"]);
    expect(r.status).toBe(0);
    const args = readFileSync(join(state, "session-args"), "utf8").split("\n");
    expect(args.slice(0, 7)).toEqual(["plan-v", "--kind", "plan", "--topic", "v", "--headless", "--"]);
    expect(args.slice(7, 11)).toEqual(["--model", "sonnet", "--remote-control", "plan-v"]);
    expect(args[11]).toBe("prompt.sh plan v");
    // Nothing ran in place: no claude call, no session record.
    expect(existsSync(join(state, "args"))).toBe(false);
    expect(existsSync(join(sessions, "plan-v.json"))).toBe(false);
  });
});

describe.concurrent("the inbox session", () => {
  takeSlot();
  /** One fresh start shared by the cases that read it: what it did, read as it ended. */
  let first;
  const finished = [];
  beforeAll(async () => {
    const c = await setup({ onTestFinished: (fn) => finished.push(fn) });
    const dir = join(c.root, "home", ".risa/inbox");
    const inbox = () => c.run("commands/cli.ts", ["inbox"], { RISA_INBOX_DIR: dir });
    const r = await inbox();
    const read = (/** @type {string} */ f) => readFileSync(join(c.state, f), "utf8");
    first = {
      ...c,
      inbox,
      dir,
      r,
      cwd: read("cwd"),
      args: read("args"),
      hook: read("hook"),
      pid: c.stubPid(),
      inboxRecord: c.record("inbox"),
    };
  });
  afterAll(() => Promise.all(finished.map((fn) => fn())));

  it("starts in its own directory outside the repository, creating it, on Sonnet at low effort", async () => {
    const { r, dir } = first;
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`Made ${dir} for the inbox session.`);
    expect(first.cwd.trim()).toBe(dir);
    expect(first.inboxRecord).toMatchObject({
      pid: first.pid,
      kind: "inbox",
      model: "sonnet",
      remote: "inbox",
      dir,
      managed: false,
      exit: 0,
    });
    const args = claudeArgs(first.args);
    // One settings file, and it is the one holding the context hook and the effort.
    expect(args.filter((a) => a === "--settings")).toHaveLength(1);
    expect(args.slice(0, 8)).toEqual([
      "--settings",
      INBOX_SETTINGS,
      "--permission-mode",
      "auto",
      "--model",
      "sonnet",
      "--remote-control",
      shown("inbox", "inbox", "inbox"),
    ]);
    expect(args.slice(8, 10)).toEqual(["--name", shown("inbox", "inbox", "inbox")]);
    expect(args.slice(10).join("\n")).toMatch(/^You are the inbox agent\./);
    // A second start reuses the directory without the note.
    expect((await first.inbox()).stderr).not.toContain("Made ");
  });

  it("exports the context hook to the inbox session, as to a backlog session", () => {
    expect(first.r.status).toBe(0);
    expect(first.hook.trim()).toBe(`inbox ${first.scripts("sessions/context.ts")}`);
  });

  it("the settings file holds the context hook, low effort and fast mode off, and nothing else", () => {
    const own = JSON.parse(readFileSync(join(HERE, "..", "inbox-settings.json"), "utf8"));
    const context = JSON.parse(readFileSync(join(HERE, "..", "context-settings.json"), "utf8"));
    expect(own).toEqual({ ...context, fastMode: false, effortLevel: "low" });
  });

  it("risa inbox --help lists it", async () => {
    expect((await first.run("commands/cli.ts", ["inbox", "--help"])).stdout).toMatch(
      /^ {4}inbox \[--model <m>\] +the inbox agent/m,
    );
  });
});
