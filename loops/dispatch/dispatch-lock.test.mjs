// The dispatcher's lock, pause and resume (--stop is dispatch-restart.test.mjs's), taking over a stale lock
// (B-454), and tidy: dispatch.mjs on dispatch-fixture.mjs's throwaway repo.
import { spawn, spawnSync } from "node:child_process";
import { runningIn } from "../test-support/codex-runs.ts";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TAKEOVER_STALE_MS, TIDY_EVERY_MS, lockHolder, run, takeLock } from "../dispatch.mjs";
import {
  main,
  loops,
  env,
  scripts,
  calls,
  openCalls,
  dispatch,
  ok,
  okRun,
  dstate,
  logText,
  setRows,
  setClock,
  state,
  T0,
  until,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";
import { processLive } from "../shared/live.ts";
import { accountNameOf } from "../scheduling/door.ts";
import { lineWith } from "../test-support/line-with.ts";

useDispatchRepo();

describe("the lock, pause and resume", () => {
  it("a second instance refuses; a dead lock is taken over", async () => {
    const holder = spawn("sleep", ["30"]);
    try {
      writeFileSync(join(loops, ".dispatch.lock"), `${holder.pid}\n`);
      const r = dispatch();
      expect(r.status).toBe(1);
      expect(r.stderr).toEqual(lineWith(/\brunning\b/, new RegExp(`\\b${holder.pid}\\b`)));
    } finally {
      holder.kill();
    }
    await new Promise((r) => holder.on("exit", r));
    setRows([{ topic: "a", state: "planned" }]);
    // The whole command: its tick is logged and printed with its time, and the lock is freed as it ends.
    expect(okRun()).toMatch(/^\S+Z start a:/);
    expect(logText()).toMatch(/^\S+Z start a:/m);
    expect(existsSync(join(loops, ".dispatch.lock"))).toBe(false);
  });

  it("the fixture's run as the command tells one that crashed, with its stderr, from one out of time (RISA-6092)", () => {
    const first = join(state, "first.cjs");
    const ran = { NODE_OPTIONS: `--require "${first}"` };
    writeFileSync(
      first,
      'require("node:fs").writeSync(2, "# Fatal error\\n"); process.kill(process.pid, "SIGTRAP");',
    );
    const thrown = (/** @type {number | undefined} */ limit = undefined) => {
      try {
        okRun(["--dry-run"], ran, limit);
      } catch (e) {
        return String(/** @type {Error} */ (e).message);
      }
      throw new Error("the run passed");
    };
    const crashed = thrown();
    expect(crashed).toContain("SIGTRAP");
    expect(crashed).toContain("# Fatal error");
    writeFileSync(first, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);");
    // Its limit is named, and no signal: the kill that ended it was the limit's.
    const late = thrown(200);
    expect(late).toMatch(/\b0\.2 s\b/);
    expect(late).not.toMatch(/\bSIG[A-Z]+\b/);
    expect(crashed).not.toMatch(/\b[\d.]+ s\b/);
  });

  it("--pause stops actions and --resume restores them", () => {
    setRows([{ topic: "a", state: "planned" }]);
    expect(ok(["--pause", "usage limit"])).toEqual(lineWith(/\bpaused\b/, "usage limit"));
    expect(dstate().paused).toMatchObject({ why: "usage limit" });
    expect(ok()).toEqual(lineWith(/\bnothing\b.*\bpaused\b/));
    expect(calls("new")).toEqual([]);
    expect(ok(["--resume"])).toEqual(lineWith(/\bresumed\b/));
    expect(ok()).toContain("start a");
    expect(calls("new")).toEqual(["prd a"]);
  });
});

describe("a backlog command that hangs (RISA-1094)", () => {
  // The tick's one backlog child is the unblock pass (RISA-4473), run with a blocked item.
  const hang = { STUB_BACKLOG_HANG: "1", RISA_DISPATCH_RUN_SECS: "1", STUB_ITEMS: "" };
  beforeEach(() => {
    hang.STUB_ITEMS = join(state, "items.json");
    writeFileSync(
      hang.STUB_ITEMS,
      JSON.stringify([{ id: "RISA-7", type: "task", status: "blocked", prd: "a", waits: "SAMPLE-3" }]),
    );
  });
  /** The hung stub's pid, once it has started hanging; 0 before. */
  const hungPid = () => {
    try {
      return Number(readFileSync(join(state, "backlog.hang"), "utf8"));
    } catch {
      return 0;
    }
  };
  const alive = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // A stub the dispatcher failed to kill must not outlive its test.
  afterEach(() => {
    const pid = hungPid();
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  });

  it("is killed at its limit with a line naming it, starting and closing nothing", () => {
    setRows([{ topic: "a", state: "hold", flags: ["hold"] }]);
    const out = ok(["--once"], hang);
    expect(out).toEqual(lineWith(/\bunblock: failed\b.*\btimeout\b.*\b1s\b/));
    expect(calls("new")).toEqual([]);
    expect(calls("rm")).toEqual([]);
    expect(openCalls()).toEqual([]);
    expect(alive(hungPid())).toBe(false);
  });

  it("a SIGTERM sent while it hangs stops the dispatcher within a few seconds", async () => {
    setRows([{ topic: "a", state: "hold", flags: ["hold"] }]);
    const child = spawn("node", [scripts("dispatch.mjs"), "--every", "1"], {
      cwd: main,
      env: { ...env, ...hang, RISA_DISPATCH_RUN_SECS: "1" },
    });
    try {
      const exited = new Promise((r) => child.on("exit", (code) => r(code)));
      await until(() => hungPid() > 0);
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      const log = logText();
      expect(log).toEqual(lineWith(/\bunblock: failed\b.*\btimeout\b.*\b1s\b/));
      expect(log).toContain("stopped (SIGTERM)");
      expect(log).not.toContain("start a");
      expect(calls("new")).toEqual([]);
      expect(existsSync(join(loops, ".dispatch.lock"))).toBe(false);
      expect(alive(hungPid())).toBe(false);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("one that answers in time behaves as before", () => {
    setRows([{ topic: "a", state: "planned" }]);
    expect(ok(["--once"], { RISA_DISPATCH_RUN_SECS: "5" })).toContain("start a");
    expect(calls("new")).toEqual(["prd a"]);
  });
});

describe("a bounded command's descendants (RISA-1098)", () => {
  /** @type {string} */ let dir;
  const pgidFile = () => join(dir, "pgid");
  /** The command's group, null until its first act has written the id; anything else there is a fault. */
  const groupId = () => {
    const text = existsSync(pgidFile()) ? readFileSync(pgidFile(), "utf8").trim() : "";
    if (!text) return null;
    if (!/^\d+$/.test(text) || Number(text) < 2) throw new Error(`no process group's id: ${text}`);
    return Number(text);
  };
  const grew = () => join(dir, "grew");
  beforeEach(() => void (dir = tempDir("dispatch-run-")));
  // Whatever the test started goes with it, whether run() killed it or not.
  afterEach(() => {
    try {
      const pgid = groupId();
      if (pgid && runningIn([pgid]).length) process.kill(-pgid, "SIGKILL");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const size = () => statSync(grew()).size;
  /** Waits for the command's whole group to be gone: one left alone would go on, and fail what is checked next. */
  const groupGone = () =>
    until(() => {
      const pgid = groupId();
      return pgid !== null && !runningIn([pgid]).length;
    });

  it("one past its limit comes back timed out with its grandchild gone", async () => {
    // A shell (its group's leader) whose child keeps writing, its stdio away from run()'s pipes.
    const script = `echo $$ > ${pgidFile()}; (while :; do echo x >> ${grew()}; sleep 0.05; done) >/dev/null 2>&1 & sleep 60`;
    const r = run("sh", ["-c", script], { timeout: 1000 });
    expect(r).toEqual({
      ok: false,
      code: null,
      out: "",
      err: lineWith(/\btimed out\b.*\b1s\b/),
      timedOut: true,
    });
    // The one left alone writes for ever.
    await groupGone();
    expect(size()).toBeGreaterThan(0);
  });

  it("one printing past the cap comes back failed, its group gone before it could go on", async () => {
    const marker = join(dir, "marker");
    const script = `echo $$ > ${pgidFile()}; head -c 2000000 /dev/zero; sleep 0.5; echo late > ${marker}`;
    const r = run("sh", ["-c", script]);
    expect(r).toMatchObject({ ok: false, code: null, err: lineWith(/\b1 MiB\b/), timedOut: false });
    expect(r.out.length).toBeLessThanOrEqual(1024 * 1024);
    await groupGone();
    expect(existsSync(marker)).toBe(false);
  });

  it("one whose wrapper is killed from outside has its group killed by run()", async () => {
    const marker = join(dir, "marker");
    // The shell's parent is the wrapper: it kills it, then would go on.
    const script = `echo $$ > ${pgidFile()}; kill -9 $PPID; sleep 0.5; echo late > ${marker}`;
    const r = run("sh", ["-c", script]);
    expect(r.ok).toBe(false);
    expect(r.code).toBe(null);
    await groupGone();
    expect(existsSync(marker)).toBe(false);
  });

  it("one that kills its wrapper before the wrapper names its group never runs (RISA-1104)", async () => {
    const marker = join(dir, "marker");
    // The report held back: before the gate, the shell killed the wrapper unreported and went on.
    const script = `echo $$ > ${pgidFile()}; kill -9 $PPID; sleep 0.3; echo late > ${marker}`;
    const r = run("sh", ["-c", script], { env: { ...process.env, RISA_RUN_GROUP_REPORT_DELAY_MS: "300" } });
    expect(r).toMatchObject({ ok: false, code: null, out: "" });
    // A shell that ran named its group before it killed the wrapper.
    await groupGone();
    expect(existsSync(marker)).toBe(false);
  });

  it("one not found reads as before", () => {
    expect(run("risa-no-such-command", [])).toEqual({
      ok: false,
      code: 127,
      out: "",
      err: "risa-no-such-command: spawn risa-no-such-command ENOENT",
      timedOut: false,
    });
  });

  it("one that ends in time returns its output and exit code as before", () => {
    expect(run("sh", ["-c", "echo out; echo err >&2; exit 3"])).toEqual({
      ok: false,
      code: 3,
      out: "out",
      err: "err",
      timedOut: false,
    });
    expect(run("sh", ["-c", "echo fine"])).toEqual({
      ok: true,
      code: 0,
      out: "fine",
      err: "",
      timedOut: false,
    });
  });
});

describe("taking over a stale lock (B-454)", () => {
  // Two takers in this process, each with a live pid of its own; `between` runs
  // the other taker at the point the old unlink-and-write raced.
  const A = process.pid;
  const B = process.ppid;
  /** @type {string} */ let dir;
  /** @type {string} */ let lock;
  /** @type {number} */ let dead;

  beforeAll(() => {
    const r = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" });
    dead = Number(r.stdout.trim());
  });
  beforeEach(() => {
    dir = tempDir("dispatch-lock-");
    lock = join(dir, ".dispatch.lock");
    writeFileSync(lock, `${dead}\n`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());
  /** This process's clock MS ahead of the filesystem's and a hundred times as fast: a wait of 2 s ends at once. */
  const skew = (ms = 0) => {
    const real = Date.now.bind(Date);
    const from = real();
    vi.spyOn(Date, "now").mockImplementation(() => from + ms + (real() - from) * 100);
  };
  const held = () => Number(readFileSync(lock, "utf8").trim());

  it("two takers racing over a dead holder's lock end with one holder", () => {
    /** @type {any} */ let inner;
    const outer = takeLock(lock, { pid: A, between: () => (inner = takeLock(lock, { pid: B })) });
    expect(inner).toEqual({ ok: true });
    expect(outer).toEqual({ ok: false, pid: B });
    expect(held()).toBe(B);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("the same race the other way round also ends with one holder", () => {
    /** @type {any} */ let inner;
    const outer = takeLock(lock, { pid: B, between: () => (inner = takeLock(lock, { pid: A })) });
    expect(inner).toEqual({ ok: true });
    expect(outer).toEqual({ ok: false, pid: A });
    expect(held()).toBe(A);
  });

  it("a lone taker takes a dead holder's lock", () => {
    expect(takeLock(lock, { pid: A })).toEqual({ ok: true });
    expect(lockHolder(lock)).toBe(A);
  });

  it("a re-exec's own lock is kept as it stands, never gone for a moment (RISA-5585)", () => {
    writeFileSync(lock, `${A}\n`);
    const { ino, mtimeMs } = statSync(lock);
    expect(takeLock(lock, { pid: A })).toEqual({ ok: true });
    expect(statSync(lock)).toMatchObject({ ino, mtimeMs });
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("a live holder's lock is never taken", () => {
    writeFileSync(lock, `${B}\n`);
    expect(takeLock(lock, { pid: A })).toEqual({ ok: false, pid: B });
    expect(held()).toBe(B);
  });

  it("a crashed taker's stale guard is cleared; a fresh one is waited on", () => {
    mkdirSync(`${lock}.takeover`);
    const old = (Date.now() - TAKEOVER_STALE_MS - 1000) / 1000;
    utimesSync(`${lock}.takeover`, old, old);
    expect(takeLock(lock, { pid: A })).toEqual({ ok: true });
    expect(held()).toBe(A);

    writeFileSync(lock, `${dead}\n`);
    mkdirSync(`${lock}.takeover`);
    skew();
    expect(takeLock(lock, { pid: A })).toEqual({ ok: false, pid: 0 });
    expect(held()).toBe(dead);
  });

  /** Makes \`<lock>.takeover\` holding OWNER, its owner file AGE ms old. */
  const guardWith = (/** @type {string} */ owner, /** @type {number} */ age) => {
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    writeFileSync(join(guard, owner), "");
    const at = (Date.now() - age) / 1000;
    utimesSync(join(guard, owner), at, at);
  };

  it("a crashed taker's guard is removed by its owner file; the lock is then taken (RISA-1212)", () => {
    guardWith(`owner.${dead}.crashed`, TAKEOVER_STALE_MS + 1000);
    expect(takeLock(lock, { pid: A })).toEqual({ ok: true });
    expect(held()).toBe(A);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it("a fresh guard made between judging a crashed one and removing it survives (RISA-1212)", () => {
    guardWith(`owner.${dead}.crashed`, TAKEOVER_STALE_MS + 1000);
    let judged = 0;
    // The faster taker, B: it clears the crashed guard, makes its own and takes the lock under it.
    const faster = () => {
      judged++;
      rmSync(`${lock}.takeover`, { recursive: true });
      guardWith(`owner.${B}.fresh`, 0);
      writeFileSync(lock, `${B}\n`);
    };
    const outer = takeLock(lock, { pid: A, onGuardStale: faster });
    expect(judged).toBe(1);
    expect(readdirSync(`${lock}.takeover`)).toEqual([`owner.${B}.fresh`]);
    expect(outer).toEqual({ ok: false, pid: B });
    expect(held()).toBe(B);
  });

  /** Now on the filesystem's clock: a probe file's mtime. */
  const fsNow = () => {
    const probe = join(dir, "probe");
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  };
  /** Makes `<lock>.takeover` holding OWNER, its owner file AGE ms old by the filesystem's clock. */
  const guardOnFs = (/** @type {string} */ owner, /** @type {number} */ age) => {
    const guard = `${lock}.takeover`;
    mkdirSync(guard);
    writeFileSync(join(guard, owner), "");
    const at = (fsNow() - age) / 1000;
    utimesSync(join(guard, owner), at, at);
  };

  describe("a guard's age is read on the filesystem's clock (RISA-1213)", () => {
    it("fresh by the filesystem, old by a process clock ahead of it: waited on, not cleared", () => {
      guardOnFs(`owner.${dead}.live`, 0);
      skew(TAKEOVER_STALE_MS * 100);
      expect(takeLock(lock, { pid: A })).toEqual({ ok: false, pid: 0 });
      expect(readdirSync(`${lock}.takeover`)).toEqual([`owner.${dead}.live`]);
      expect(held()).toBe(dead);
    });

    it("old by the filesystem, fresh by a process clock behind it: cleared and the lock taken", () => {
      guardOnFs(`owner.${dead}.crashed`, TAKEOVER_STALE_MS + 1000);
      skew(-TAKEOVER_STALE_MS * 100);
      expect(takeLock(lock, { pid: A })).toEqual({ ok: true });
      expect(held()).toBe(A);
      expect(existsSync(`${lock}.takeover`)).toBe(false);
    });
  });
});

describe("tidy", () => {
  it("starts once the hour has passed, not before, and never on a tick that acted", async () => {
    ok();
    expect(dstate().lastTidy).toBe(T0 * 1000);
    setClock(T0 + TIDY_EVERY_MS / 1000 - 1);
    ok();
    expect(calls("tidy")).toEqual([]);
    // Due, but the tick starts a topic: no tidy.
    setClock(T0 + TIDY_EVERY_MS / 1000);
    setRows([{ topic: "a", state: "planned" }]);
    ok();
    expect(calls("tidy")).toEqual([]);
    // The next idle tick starts one, and a later one says how it went.
    setRows([]);
    expect(ok()).toEqual(lineWith(/\btidy --yes: started\b.*\bpid \d+/));
    await until(() => calls("tidy").length === 1 && !processLive(dstate().tidy.pid));
    expect(ok()).toContain("tidy --yes: removed 0 safe ones");
    expect(calls("tidy")).toEqual(["--yes"]);
    expect(dstate().tidy).toBeUndefined();
    expect(dstate().lastTidy).toBe((T0 + TIDY_EVERY_MS / 1000) * 1000);
  });

  it("starts no second one while one runs, and says one that ended without a result", async () => {
    ok();
    const hour = TIDY_EVERY_MS / 1000;
    // It ends by itself: detached, it would outlive a killed test.
    writeFileSync(
      scripts("commands/tidy-cli.ts"),
      'console.log("half way"); setTimeout(() => {}, 120_000);\n',
    );
    setClock(T0 + hour);
    ok();
    const { pid } = dstate().tidy;
    try {
      setClock(T0 + 2 * hour);
      expect(ok()).not.toContain("tidy");
      expect(dstate().tidy.pid).toBe(pid);
      await until(() => readFileSync(join(loops, ".tidy.log"), "utf8").includes("half way"));
    } finally {
      process.kill(pid, "SIGKILL");
    }
    await until(() => !processLive(pid));
    expect(ok()).toEqual(lineWith("tidy --yes: failed", "half way"));
  });
});

describe("a lanes read that fails (RISA-2817)", () => {
  it("keeps its fallback and leaves a line naming what failed", () => {
    const bad = join(tempDir("lanes-machine-"), "machine.json");
    writeFileSync(bad, "{ not json");
    const told = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(accountNameOf("k1", { ...env, RISA_MACHINE_CONFIG: bad })).toBe("k1");
      expect(told.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(/^lanes: .*\bfailed to load: /),
      ]);
    } finally {
      told.mockRestore();
    }
  });
});
