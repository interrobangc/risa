// The dispatcher's headless starts and ends (RISA-438): the machine config's `headless`,
// sessionLine's --headless, and ticks on dispatch-fixture.mjs's throwaway repo with a
// stub session.sh and prompt.sh, the real headless.ts and a stub claude that logs its
// arguments (nothing real is started). Every kind launches in the background, the kept
// ones too, on a machine with no tab backend (offload-runner-0). All projects and
// machines are fictional.
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { sessionLine } from "../dispatch.mjs";
import { machineProblems } from "../config/machine.ts";
import { STALE_S, isStuck, tickAgeS } from "./dispatch-tick.ts";
import {
  HERE,
  T0,
  calls,
  dstate,
  main,
  ok,
  openCalls,
  root,
  scripts,
  sessions,
  setClock,
  setRows,
  useDispatchRepo,
  worktree,
  loops,
} from "./dispatch-fixture.mjs";

describe("the machine config's headless", () => {
  it("accepts a list of plan, prd, slice and side, and refuses any other kind or a string", () => {
    expect(machineProblems({ repos: [], headless: ["plan"] })).toEqual([]);
    expect(machineProblems({ repos: [], headless: ["plan", "prd"] })).toEqual([]);
    for (const bad of [["backlog"], "plan"])
      expect(machineProblems({ repos: [], headless: bad })).toEqual([
        "headless: must be a list of plan, prd, slice and side (the kinds started headless)",
      ]);
  });
});

describe("sessionLine's --headless", () => {
  const s = /** @type {const} */ ({ kind: "plan", topic: "t", dir: "/l/plan-t", wrapper: "/b/session.sh" });
  it("comes after --managed with headless, and the line is as before without it", () => {
    expect(sessionLine({ ...s, headless: true })).toBe(
      `cd /l/plan-t && /b/session.sh plan-t --auto --managed --headless -- --model opus --remote-control plan-t "$(/b/prompt.sh plan t --auto)"`,
    );
    expect(sessionLine(s)).toBe(
      `cd /l/plan-t && /b/session.sh plan-t --auto --managed -- --model opus --remote-control plan-t "$(/b/prompt.sh plan t --auto)"`,
    );
    expect(sessionLine({ ...s, headless: false })).toBe(sessionLine(s));
  });
});

describe("the tick starts and ends headless sessions", () => {
  useDispatchRepo();

  // session.sh: logs its arguments; STUB_SESSION_FAIL fails as headless.ts launch does.
  const SESSION_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/session.calls"
[[ -z \${STUB_SLOW_TO:-} ]] || cp "$(dirname "$PWD")/.dispatch.json" "$STUB_AT_LAUNCH"
[[ -z \${STUB_SLOW_TO:-} ]] || echo "$STUB_SLOW_TO" > "$RISA_CLOCK_FILE"
[[ -z \${STUB_SESSION_FAIL:-} ]] || { echo "headless: $1 didn't start headless: Workspace not trusted" >&2; exit 1; }
echo "started $1 headless"
`;
  // claude: logs its arguments and the config folder it ran under; every command succeeds.
  // The daemon's rows (liveness.ts liveState): STUB_AGENTS, else none, so a headless record no
  // ps reads live is dead, not unknown, and a live one needs its row (RISA-3458); a read, not an
  // act, so it isn't logged with the stops.
  const CLAUDE = `#!/usr/bin/env bash
[[ $1 == agents ]] && { echo "\${STUB_AGENTS:-[]}"; exit 0; }
echo "\${CLAUDE_CONFIG_DIR:-default} $*" >> "$STUB_STATE/claude.calls"
`;
  beforeAll(() => {
    copyFileSync(join(HERE, "..", "sessions", "headless.ts"), scripts("sessions/headless.ts"));
    writeFileSync(scripts("sessions/session.sh"), SESSION_SH);
    writeFileSync(scripts("prompt.sh"), `#!/usr/bin/env bash\necho "the prompt"\n`);
    writeFileSync(join(root, "claude-log"), CLAUDE);
    for (const f of [scripts("sessions/session.sh"), scripts("prompt.sh"), join(root, "claude-log")])
      chmodSync(f, 0o755);
  });

  const machineWith = (/** @type {Record<string, unknown>} */ extra) => {
    const file = join(root, "machine-headless.json");
    writeFileSync(file, JSON.stringify({ repos: [], ...extra }));
    return file;
  };
  const planOnly = () => ({
    RISA_MACHINE_CONFIG: machineWith({ headless: ["plan"] }),
    STUB_NEW_MAKE: "1",
    RISA_CLAUDE_BIN: join(root, "claude-log"),
  });

  it("a tick waiting on a slow launch reads as alive to the launch's limit, and its end is a heartbeat (RISA-4618)", () => {
    setRows([{ topic: "p", state: "to-write", waiting: 2 }]);
    const end = T0 + 24 * 60;
    const atLaunch = join(root, "at-launch.json");
    ok(["--once"], {
      ...planOnly(),
      STUB_SLOW_TO: String(end),
      STUB_AT_LAUNCH: atLaunch,
      RISA_DISPATCH_RUN_SECS: "90",
    });
    const during = JSON.parse(readFileSync(atLaunch, "utf8"));
    expect(during.busy).toMatchObject({ what: "session.sh", at: T0 * 1000 });
    expect(tickAgeS(during, during.busy.until)).toBe(0);
    // Past its limit it counts again, so a launch that never ends still reads as stuck.
    expect(isStuck(true, tickAgeS(during, during.busy.until + (STALE_S + 1) * 1000))).toBe(true);
    expect(dstate().busy).toBeUndefined();
    expect(dstate().lastTickAt).toBe(end * 1000);
  });

  it("a plan row on a machine listing plan runs the headless line and opens no tab", () => {
    setRows([{ topic: "p", state: "to-write", waiting: 2 }]);
    const out = ok(["--once"], planOnly());
    expect(out).toMatch(/^\S+Z plan p/);
    expect(out).toContain("  plan-p: started headless (started plan-p headless)");
    expect(calls("session")).toEqual([
      "plan-p --auto --managed --headless -- --model opus --remote-control plan-p the prompt",
    ]);
    expect(openCalls()).toEqual([]);
  });

  it("a failing background line opens no tab: nothing started, counted as a restart, its worktree gone", () => {
    setRows([{ topic: "p", state: "to-write", waiting: 2 }]);
    // An earlier headless run's record: its fields go before the launch writes its own.
    mkdirSync(sessions, { recursive: true });
    const stale = { headless: "true", sessionId: "s-1", bgId: "b1", configDir: "/c", settingsFile: "/f" };
    writeFileSync(join(sessions, "plan-p.json"), JSON.stringify({ pid: 999_999, ended: "x", ...stale }));
    const out = ok(["--once"], { ...planOnly(), STUB_SESSION_FAIL: "1" });
    expect(out).toContain("  plan-p: its launch failed");
    expect(calls("session")).toHaveLength(1);
    expect(openCalls()).toEqual([]);
    expect(calls("rm")).toEqual(["plan-p --no-registry"]);
    expect(dstate().planRestarts?.p).toBe(1);
  });

  describe("the kept kinds on a machine with no tab backend", () => {
    /** The real opener and a live hub (the coordinator is kept with one; a live tick reads it). */
    const setup = async () => {
      const { url, drop } = await freshHub(join(root, "live-hub"));
      onTestFinished(drop);
      copyLoops(main, { roots: ["loops/store/hub-ops.ts"] });
      cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
      if (!existsSync(join(main, "node_modules")))
        symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
      const stub = readFileSync(scripts("sessions/open-session.sh"));
      copyFileSync(join(HERE, "..", "sessions", "open-session.sh"), scripts("sessions/open-session.sh"));
      onTestFinished(() => writeFileSync(scripts("sessions/open-session.sh"), stub));
      return {
        RISA_KEEP_SESSIONS: "on",
        RISA_HUB_URL: url,
        RISA_MACHINE_NAME: "galley",
        RISA_CLAUDE_BIN: join(root, "claude-log"),
        // No iTerm2 and no tmux: nothing a tab could open in.
        RISA_ITERM_APP: join(root, "no-iTerm.app"),
        RISA_TMUX: join(root, "no-tmux"),
        TMUX: "",
      };
    };
    /** session.sh's launches of KIND this test. */
    const launchesOf = (/** @type {string} */ kind) =>
      calls("session").filter((l) => l.startsWith(`${kind} `));

    it("a tick opens the coordinator and the tender in the background", async () => {
      const out = ok(["--once"], await setup());
      for (const kind of ["coordinator", "tender"]) {
        expect(out).toContain(`keep-alive ${kind}: open (no live ${kind} session)`);
        expect(launchesOf(kind)).toHaveLength(1);
        expect(launchesOf(kind)[0]).toMatch(/ --alone start --headless -- /);
      }
      expect(openCalls()).toEqual([]);
    });

    it("a dead background coordinator record comes back in the background", async () => {
      const live = await setup();
      mkdirSync(sessions, { recursive: true });
      const dead = {
        kind: "coordinator",
        managed: true,
        pid: 999_999,
        started: "2026-01-01T00:00:00Z",
        ended: "2026-01-01T01:00:00Z",
        headless: "true",
        sessionId: "c0ffee00-0000-4000-8000-000000000000",
        bgId: "c0ffee00",
        configDir: join(root, "home", ".claude"),
      };
      writeFileSync(join(sessions, "coordinator.json"), JSON.stringify(dead));
      const out = ok(["--once"], live);
      expect(out).toContain("keep-alive coordinator: open (no live coordinator session)");
      expect(launchesOf("coordinator")).toHaveLength(1);
      expect(launchesOf("coordinator")[0]).toMatch(/ --headless -- /);
      expect(openCalls()).toEqual([]);
    });
  });

  it("a prd row on that machine, which lists only plan, runs headless too and opens no tab", () => {
    setRows([{ topic: "a", state: "planned" }]);
    const out = ok(["--once"], planOnly());
    expect(out).toMatch(/^\S+Z start a/);
    expect(calls("session")).toHaveLength(1);
    expect(calls("session")[0]).toMatch(/^prd-a .*--headless/);
    expect(openCalls()).toEqual([]);
  });

  describe("the usage kill and the account swap", () => {
    /** @type {import("node:child_process").ChildProcess[]} */
    let procs = [];
    const usageDir = () => join(loops, ".usage");
    const configDir = () => join(root, "acct-main");
    /** A live session on a real process (a bash loop standing in for claude). */
    const liveSession = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ extra = {}) => {
      const child = spawn("bash", ["-c", "while :; do sleep 0.2; done"], { detached: true, stdio: "ignore" });
      procs.push(child);
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ pid: child.pid, managed: true, started: new Date().toISOString(), ...extra }),
      );
      return child;
    };
    /** A headless record's fields, as session.sh --headless writes them. */
    const headless = (/** @type {string} */ bgId) => ({
      headless: "true",
      bgId,
      sessionId: `${bgId}-0000-4000-8000-000000000000`,
      configDir: configDir(),
    });
    /** The daemon's rows listing C's session under BGID. */
    const rowsOf = (/** @type {import("node:child_process").ChildProcess} */ c, /** @type {string} */ bgId) =>
      JSON.stringify([{ id: bgId, sessionId: headless(bgId).sessionId, kind: "background", pid: c.pid }]);
    const gone = (/** @type {import("node:child_process").ChildProcess} */ c) =>
      c.exitCode !== null || c.signalCode !== null;
    const waitGone = async (/** @type {import("node:child_process").ChildProcess} */ c) => {
      for (const end = Date.now() + 10_000; !gone(c) && Date.now() < end;)
        await new Promise((r) => setTimeout(r, 50));
      return gone(c);
    };
    const record = (/** @type {string} */ name) =>
      JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
    const writeReading = (/** @type {string} */ name, /** @type {Record<string, unknown>} */ fields) => {
      mkdirSync(usageDir(), { recursive: true });
      writeFileSync(join(usageDir(), `${name}.json`), JSON.stringify({ session: name, ...fields }));
    };
    const window = (/** @type {number} */ percent) => ({
      fiveHour: {
        percent,
        at: new Date(T0 * 1000).toISOString(),
        resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
      },
    });

    beforeEach(() => rmSync(usageDir(), { recursive: true, force: true }));
    afterEach(() => {
      for (const c of procs)
        try {
          process.kill(-(/** @type {number} */ (c.pid)), "SIGKILL");
        } catch {
          /* gone */
        }
      procs = [];
    });

    it("the usage kill stops a headless record with the stub's stop and signals no pid; a tab record is signalled", async () => {
      writeReading("reader", { windows: window(99.7) });
      const x = liveSession("prd-x", { kind: "prd", topic: "x", ...headless("abcd1234") });
      const y = liveSession("prd-y", { kind: "prd", topic: "y" });
      const out = ok(["--once"], {
        RISA_USAGE_WATCH: "",
        RISA_CLAUDE_BIN: join(root, "claude-log"),
        STUB_AGENTS: rowsOf(x, "abcd1234"),
      });
      expect(out).toMatch(
        new RegExp(`usage limited: ended prd-x \\(pid ${x.pid}, headless stop; marked stalled\\)`),
      );
      expect(out).toMatch(new RegExp(`usage limited: ended prd-y \\(pid ${y.pid}, TERM; marked stalled\\)`));
      expect(calls("claude")).toEqual([`${configDir()} stop abcd1234`]);
      expect(record("prd-x").ended).toBeTruthy();
      expect(await waitGone(y)).toBe(true);
      expect(gone(x)).toBe(false);
    });

    it("the account swap stops a headless record with the stub's stop and signals no pid; a tab record is signalled", async () => {
      const backup = join(root, "acct-backup");
      const machine = machineWith({
        accounts: [
          { name: "main", dir: configDir() },
          { name: "backup", dir: backup },
        ],
      });
      const acctState = join(root, "account-state-headless.json");
      writeFileSync(
        acctState,
        JSON.stringify({
          account: "backup",
          from: "main",
          at: new Date((T0 - 60) * 1000).toISOString(),
          why: "by hand",
          auto: false,
        }),
      );
      worktree("x", "prd/x");
      worktree("y", "prd/y");
      setRows([
        { topic: "x", state: "running" },
        { topic: "y", state: "running" },
      ]);
      const x = liveSession("prd-x", { kind: "prd", topic: "x", ...headless("beef5678") });
      const y = liveSession("prd-y", { kind: "prd", topic: "y" });
      writeReading("prd-x", { account: configDir(), pid: x.pid, windows: window(40) });
      writeReading("prd-y", { account: configDir(), pid: y.pid, windows: window(40) });
      setClock(T0 + 15 * 60);
      const out = ok(["--once"], {
        RISA_USAGE_WATCH: "",
        RISA_MACHINE_CONFIG: machine,
        RISA_ACCOUNT_STATE: acctState,
        RISA_CLAUDE_BIN: join(root, "claude-log"),
        STUB_AGENTS: rowsOf(x, "beef5678"),
      });
      expect(out).toMatch(
        new RegExp(
          `account swap: ended prd-x \\(pid ${x.pid}, headless stop; marked swap\\): to be reopened on backup`,
        ),
      );
      expect(out).toMatch(
        new RegExp(
          `account swap: ended prd-y \\(pid ${y.pid}, TERM; marked swap\\): to be reopened on backup`,
        ),
      );
      expect(calls("claude")).toEqual([`${configDir()} stop beef5678`]);
      // Both are marked, so each reopening is logged once it happens (RISA-4609).
      expect(dstate().swapEnded).toMatchObject({
        "prd-x": { pid: x.pid, from: configDir(), to: "backup" },
        "prd-y": { pid: y.pid, from: configDir(), to: "backup" },
      });
      expect(await waitGone(y)).toBe(true);
      expect(gone(x)).toBe(false);
    });
  });
});
