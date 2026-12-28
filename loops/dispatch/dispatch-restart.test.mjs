// `prd dispatch --restart` (RISA-1009) against a throwaway repo with the
// dispatcher and its modules copied in. The running dispatcher is a stub process
// holding the lock; --restart starts the new one detached through the tool's command
// (the fixture's `pnpm prd`), a stub `pnpm` that runs the copied dispatch.mjs.
// Nothing starts claude.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { secs } from "../test-support/scaled-secs.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { lockHolder, supersededOf } from "../dispatch.mjs";
import { stopHolder } from "./lock-holder.ts";
import { stopAskedOf } from "./restart-left.ts";
import { dispatcherPart } from "../commands/status-extra.ts";
import { stubBacklogRead } from "../test-support/backlog-read-stub.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import "../test-support/config-fixture.mjs";
import { spawnGroup, tempDir } from "../test-support/test-temp.mjs";

// The tool's command: \`pnpm prd dispatch …\` runs the copied dispatcher.
const PNPM = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/pnpm.calls"
# A dispatcher that dies at once, before its lock (RISA-4113).
[[ -n $STUB_DIE ]] && { echo "Error: $STUB_DIE" >&2; exit 3; }
[[ $1 == prd ]] && shift
[[ $1 == dispatch ]] && shift
exec node "$STUB_MAIN/loops/dispatch.mjs" "$@"
`;
// The running dispatcher: holds the lock, frees it on TERM.
const HOLDER = `import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
const lock = process.env.STUB_LOCK;
writeFileSync(lock, process.pid + "\\n");
process.on("SIGTERM", () => {
  if (Number(readFileSync(lock, "utf8")) === process.pid) unlinkSync(lock);
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
// Preloaded into a dispatcher (NODE_OPTIONS): once its exit handlers are on, it
// throws (or rejects) a two-line error from outside any tick. The node processes
// it runs load it too: they're left alone.
const THROWER = (
  /** @type {"throw" | "reject"} */ how,
) => `if (process.argv[1]?.endsWith("/loops/dispatch.mjs")) {
const t = setInterval(() => {
  if (!process.listenerCount("uncaughtException")) return;
  clearInterval(t);
  const e = new Error("boom from the test\\nsecond line");
  ${how === "throw" ? "throw e;" : "Promise.reject(e);"}
}, 50);
}
`;

let root, main, loops, state, env, lock;
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const dispatch = (args) =>
  spawnSync("node", [join(main, "loops/dispatch.mjs"), ...args], { cwd: main, encoding: "utf8", env });
const dstate = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8"));
const calls = (f) => {
  const p = join(state, `${f}.calls`);
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const compileCache = useCompileCache();
beforeAll(() => {
  root = realpathSync(tempDir("dispatch-restart-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  lock = join(loops, ".dispatch.lock");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude-stub"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(bin, "pnpm"), PNPM);
  for (const f of ["claude-stub", "osascript", "pnpm"]) chmodSync(join(bin, f), 0o755);
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(main, "config", k, v);
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "backlog"), { recursive: true });
  copyLoops(main);
  writeFileSync(join(root, "holder.mjs"), HOLDER);
  // The backlog: an empty registry, so every tick does nothing.
  writeFileSync(join(main, "loops/commands/backlog-front.ts"), 'console.log("[]");\n');
  copyBacklog(main, { cli: false });
  stubBacklogRead(main);
  // As Risa's own package.json says of these folders: without it Node parses each module twice to tell what it is.
  for (const d of ["loops", "backlog", "ci"]) {
    mkdirSync(join(main, d), { recursive: true });
    writeFileSync(join(main, d, "package.json"), '{ "type": "module" }\n');
  }
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
  writeFileSync(join(root, "load"), "1 1 1");
  state = join(root, "state");
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    RISA_MAIN: main,
    RISA_CLAUDE_BIN: join(bin, "claude-stub"),
    RISA_SESSIONS_DIR: "",
    RISA_ASKS_DIR: "",
    RISA_ASK_NOTIFY: "",
    RISA_REQUESTS_DIR: "",
    RISA_NOTICES_DIR: "",
    RISA_LOAD_FILE: join(root, "load"),
    RISA_LOAD_GATE: "",
    RISA_CLOCK_FILE: "",
    RISA_KEEP_SESSIONS: "off",
    RISA_PROCESS_FILE: join(root, "processes"),
    RISA_USAGE_WATCH: "off",
    RISA_USAGE_DIR: "",
    RISA_LANDING_DIR: "",
    RISA_PICKUP_EVERY: "off",
    RISA_CONTEXT_WATCH: "off",
    RISA_STUCK_WATCH: "off",
    RISA_INBOX_DIR: join(root, "inbox"),
    RISA_CLAUDE_PROJECTS: join(root, "projects"),
    RISA_CLAUDE_CONFIG: join(root, "claude.json"),
    STUB_STATE: state,
    STUB_MAIN: main,
    STUB_LOCK: lock,
    ...compileCache(root),
  };
});
// The cleanup (RISA-1075): after each test and before the temp root goes, whatever runs
// from the root is ended, a dispatcher --restart started detached or one a failed test
// left running among it.
/** The pids and command lines running now (`args`: Linux's and macOS's ps both know it). */
const table = () =>
  execFileSync("ps", ["axww", "-o", "pid=,ppid=,args="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m) => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }));
/**
 * What runs from this file's temp root: every process whose command line names the
 * root (its path is this run's own: no other dispatcher on the machine has it), and
 * their descendants. That takes in every pid a test spawned, the lock's holder, the
 * state's dispatcher and the detached one --restart opened, the moment each exists:
 * each runs a file under the root. (A pid recorded alone may by now be another's.)
 */
const ours = () => {
  const rows = table().filter((r) => r.pid !== process.pid);
  const found = new Set(rows.filter((r) => r.args.includes(root)).map((r) => r.pid));
  for (let more = true; more;) {
    more = false;
    for (const r of rows)
      if (found.has(r.ppid) && !found.has(r.pid)) {
        found.add(r.pid);
        more = true;
      }
  }
  return [...found];
};
const signal = (/** @type {number[]} */ pids, /** @type {NodeJS.Signals} */ sig) => {
  for (const p of pids)
    try {
      process.kill(p, sig);
    } catch {
      /* gone */
    }
};
/** TERMs what runs from the root, waits up to `secs` for it to go, then KILLs what's left. */
const endOurs = async (secs = 10) => {
  const pids = ours();
  signal(pids, "SIGTERM");
  const end = Date.now() + secs * 1000;
  while (pids.some(alive) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  // One blocked in a hung child never runs its TERM handler: KILL it and its children.
  const left = [...new Set([...pids.filter(alive), ...ours()])];
  signal(left, "SIGKILL");
  const gone = Date.now() + 5_000;
  while (left.some(alive) && Date.now() < gone) await new Promise((r) => setTimeout(r, 50));
};
// Nothing outlives the file; a TERMed dispatcher may still be writing its log: retry the removal.
afterAll(async () => {
  await endOurs(2);
  const left = ours().filter(alive);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (left.length) throw new Error(`still running from ${root}: ${left.join(", ")}`);
}, scaledWait(30_000));

beforeEach(() => {
  // How long --restart waits for its new dispatcher: grown with the load as the waits on it are (RISA-5628).
  env.RISA_DISPATCH_START_SECS = String(secs(20));
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  rmSync(loops, { recursive: true, force: true });
  mkdirSync(loops, { recursive: true });
});
// The new dispatcher runs detached: end whatever runs from the root, and wait for it to go.
afterEach(() => endOurs(), scaledWait(25_000));

describe("dispatch --restart (RISA-1009)", () => {
  it("waits for a dispatcher that frees its lock late, as long as it is given (RISA-5049)", async () => {
    const child = spawnGroup("node", ["-e", 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 700)); setInterval(() => {}, 1000); console.log("up")'], { stdio: ["ignore", "pipe", "ignore"] }); // prettier-ignore
    await new Promise((up) => child.stdout.once("data", up));
    const at = { lock: join(root, "late.lock"), state: join(root, "late.json") };
    writeFileSync(at.lock, `${child.pid}\n`);
    expect(await stopHolder(at, Number(child.pid), "--restart", 0.1)).toBe(false);
    expect(await stopHolder(at, Number(child.pid), "--restart", scaledWait(20_000) / 1000)).toBe(true);
  });

  it("asks in the state too where the request's own file can't be written (RISA-5585)", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = join(root, "unkept");
    mkdirSync(join(dir, ".dispatch-left.asked.json"), { recursive: true });
    const child = spawnGroup("node", ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const at = { lock: join(dir, "lock"), state: join(dir, "state.json") };
    expect(await stopHolder(at, Number(child.pid), "--restart", 1, { id: "r1" })).toBe(true);
    expect(JSON.parse(readFileSync(at.state, "utf8")).stopRequest).toEqual({
      pid: child.pid,
      by: "--restart",
      id: "r1",
    });
    expect(said).toHaveBeenCalledTimes(1);
    // Both sides find it there, by the same rule; one asked of another pid is none of theirs.
    const kept = JSON.parse(readFileSync(at.state, "utf8"));
    expect(stopAskedOf(Number(child.pid), dir, kept)?.id).toBe("r1");
    expect(stopAskedOf(1, dir, kept)).toBeNull();
    said.mockRestore();
  });

  it(
    "ends the running one and starts one new one detached, keeping its --every and keep-alive (no tab backend: none is needed)",
    async () => {
      // A user's "stop keeping it alive" for the inbox: a plain start would clear it.
      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ keepAlive: { inbox: { stopped: true }, backlog: { deaths: 1, openedAt: 1 } } }),
      );
      const holder = spawn("node", [join(root, "holder.mjs"), "--every", "7"], { env, stdio: "ignore" });
      const exited = new Promise((r) => holder.on("exit", (code) => r(code)));
      const end = Date.now() + scaledWait(10_000);
      while (lockHolder(lock) !== holder.pid && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      expect(lockHolder(lock)).toBe(holder.pid);

      const r = dispatch(["--restart"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(await exited).toBe(0);
      const now = lockHolder(lock);
      expect(now).toBeTruthy();
      expect(now).not.toBe(holder.pid);
      const s = dstate();
      expect(s.code).toMatchObject({ pid: now, every: 7 });
      expect(r.stdout.trim()).toBe(
        `Restarted the dispatcher: pid ${holder.pid} -> ${now}, code ${s.code.hash} (every 7s, keep-alive kept).`,
      );
      expect(s.keepAlive).toEqual({ inbox: { stopped: true }, backlog: { deaths: 1, openedAt: 1 } });
      // Detached, through the tool's command (the fixture's `pnpm prd`), not this checkout's file.
      expect(calls("pnpm")).toEqual([`prd dispatch --every 7 --restarted ${holder.pid}`]);
      // --restart returns once the state names the new pid; its start line follows (RISA-1101).
      const started = `restarted (was pid ${holder.pid}; pid ${now}`;
      const logged = () => readFileSync(join(loops, ".dispatch.log"), "utf8");
      const by = Date.now() + scaledWait(10_000);
      while (!logged().includes(started) && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
      expect(logged()).toContain(started);

      // Restarting the new one carries the --every its start wrote down.
      const again = dispatch(["--restart"]);
      expect(again.status).toBe(0);
      const third = lockHolder(lock);
      expect(third).not.toBe(now);
      // It frees its lock before it is gone.
      const left = Date.now() + scaledWait(10_000);
      while (alive(/** @type {number} */ (now)) && Date.now() < left)
        await new Promise((r) => setTimeout(r, 50));
      expect(alive(/** @type {number} */ (now))).toBe(false);
      expect(again.stdout).toContain(`pid ${now} -> ${third}`);
      expect(dstate().code).toMatchObject({ pid: third, every: 7 });
      expect(dstate().keepAlive.inbox).toEqual({ stopped: true });
    },
    scaledWait(60_000),
  );

  it(
    "leaves the restart to one that won't end in time: never killed, it starts again in its own place (RISA-5585)",
    async () => {
      const pre = join(root, "hang-restart.mjs");
      const go = join(root, "hang-restart.go");
      writeFileSync(
        pre,
        `import { existsSync } from "node:fs";
if (process.argv[1]?.endsWith("/backlog-front.ts")) setInterval(() => existsSync(${JSON.stringify(go)}) && process.exit(1), 50);
`,
      );
      const items = join(root, "items-restart.json");
      writeFileSync(items, JSON.stringify([{ id: "RISA-7", status: "blocked", waits: "SAMPLE-3" }]));
      // Its tick waits on a command that hangs until the case lets it end, so its TERM isn't read before that.
      const d = spawnGroup("node", [join(main, "loops/dispatch.mjs"), "--every", "1"], {
        cwd: main,
        env: {
          ...env,
          NODE_OPTIONS: `--import ${pre}`,
          STUB_ITEMS: items,
        },
        stdio: "ignore",
      });
      const pid = Number(d.pid);
      const until = async (/** @type {() => unknown} */ ok, /** @type {string} */ what) => {
        for (const end = Date.now() + scaledWait(40_000); !ok();) {
          if (Date.now() > end) throw new Error(`never: ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      await until(
        () => table().some((r) => r.args.includes("/backlog-front.ts") && r.args.includes(root)),
        "a hung child",
      );
      const before = dstate().code;
      const args = [join(main, "loops/dispatch.mjs"), "--restart", "--every", "2"];
      const opts = {
        cwd: main,
        encoding: /** @type {const} */ ("utf8"),
        env: { ...env, RISA_DISPATCH_STOP_SECS: "1" },
        timeout: scaledWait(30_000),
      };
      const r = spawnSync("node", args, opts); // raw-child: synchronous, ended by its own timeout
      expect([r.status, r.stdout]).toEqual([1, ""]);
      expect(r.stderr).toMatch(new RegExp(`pid ${pid}\\).*it starts again by itself, under the same pid`));
      expect(lockHolder(lock)).toBe(pid);
      // A heartbeat that read the state before the request came writes it back without: the restart still stands.
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ ...dstate(), stopRequest: null }));
      // Its tick may still end by an error: the watchdog's to reopen then.
      expect(existsSync(join(loops, ".dispatch-intent.json"))).toBe(true);

      writeFileSync(go, "");
      await until(() => dstate().code.at !== before.at, "its new start");
      expect(lockHolder(lock)).toBe(pid);
      expect(dstate()).toMatchObject({ stopped: null, stopRequest: null, code: { pid, every: 2 } });
    },
    scaledWait(120_000),
  );

  it.each([
    ["the old one's end", "after"],
    ["the caller's giving up", "before"],
  ])(
    "with both at it in the same moment, %s first: never none and never two (RISA-5585)",
    async (_, when) => {
      // Whoever is second waits at the file that settles it until the first has made it; the old one, first, then
      // takes 3 s more to end once the caller, its own 1 s wait over, has come there: past the 2 s a caller that
      // came first gives it.
      const pre = join(root, `slow-${when}.mjs`);
      const made = join(root, `made-${when}`);
      writeFileSync(
        pre,
        `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const link = fs.linkSync;
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const old = !process.argv.includes("--restart");
// What the state says as the old one's new code begins to load.
if (process.argv.includes("--reexec")) fs.copyFileSync(${JSON.stringify(join(loops, ".dispatch.json"))}, ${JSON.stringify(`${made}.state`)});
fs.linkSync = (from, to) => {
  if (!String(to).includes(".dispatch-left.")) return link(from, to);
  const first = old === ${when === "after"};
  const end = Date.now() + ${scaledWait(40_000)};
  if (!first) fs.writeFileSync(${JSON.stringify(`${made}.second`)}, "");
  while (!first && !fs.existsSync(${JSON.stringify(made)})) {
    if (Date.now() > end) throw new Error("the " + (old ? "caller" : "old dispatcher") + " never settled the restart");
    nap(20);
  }
  link(from, to);
  if (first) fs.writeFileSync(${JSON.stringify(made)}, "");
  if (!first || !old) return;
  while (!fs.existsSync(${JSON.stringify(`${made}.second`)}) && Date.now() < end) nap(20);
  nap(3000);
};
syncBuiltinESMExports();
`,
      );
      const d = spawnGroup("node", [join(main, "loops/dispatch.mjs"), "--every", "1"], {
        cwd: main,
        env: { ...env, NODE_OPTIONS: `--import ${pre}` },
        stdio: "ignore",
      });
      const pid = Number(d.pid);
      const until = async (/** @type {() => unknown} */ ok, /** @type {string} */ what) => {
        for (const end = Date.now() + scaledWait(40_000); !ok();) {
          if (Date.now() > end) throw new Error(`never: ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      await until(() => existsSync(join(loops, ".dispatch.json")) && dstate().lastTickAt, "a tick");
      const { code: before, started } = dstate();
      const opts = {
        cwd: main,
        encoding: /** @type {const} */ ("utf8"),
        env: { ...env, NODE_OPTIONS: `--import ${pre}`, RISA_DISPATCH_STOP_SECS: "1" },
        timeout: scaledWait(60_000),
      };
      const r = spawnSync("node", [join(main, "loops/dispatch.mjs"), "--restart"], opts); // raw-child: synchronous, ended by its own timeout
      if (when === "after") {
        expect([r.status, r.stderr]).toEqual([0, ""]);
        expect(r.stdout).toContain(`pid ${pid} -> ${lockHolder(lock)}`);
        expect(lockHolder(lock)).not.toBe(pid);
        await until(() => !alive(pid), "the old one's end");
      } else {
        expect(r.status).toBe(1);
        expect(r.stderr).toContain("it starts again by itself");
        await until(() => dstate().code.at !== before.at, "its new start");
        expect([lockHolder(lock), dstate().code.pid]).toEqual([pid, pid]);
        // Marked before its new code loads: whoever is stopping the start it found stuck lets this one be.
        const loading = JSON.parse(readFileSync(`${made}.state`, "utf8")).started;
        expect(loading.pid).toBe(pid);
        expect(loading.at).not.toBe(started.at);
        expect(calls("pnpm")).toEqual([]);
      }
      expect(alive(lockHolder(lock) ?? 0)).toBe(true);
    },
    scaledWait(120_000),
  );

  it(
    "asks again one that started anew as it was told, its TERM lost on the way (RISA-5585)",
    async () => {
      // The first TERM finds it in its re-exec: a new start under the same pid, that heard nothing.
      const code = `const fs = require("node:fs");
const [lock, state] = process.argv.slice(1);
const start = (at) => {
  fs.writeFileSync(state + ".new", JSON.stringify({ code: { pid: process.pid, at, every: 5, startsAgain: true } }));
  fs.renameSync(state + ".new", state);
};
fs.writeFileSync(lock, process.pid + "\\n");
start("2026-01-05T08:00:00Z");
let told = 0;
process.on("SIGTERM", () => {
  if (++told === 1) return start("2026-01-05T08:00:09Z");
  fs.unlinkSync(lock);
  process.exit(0);
});
setInterval(() => {}, 1000);
console.log("up");`;
      const child = spawnGroup("node", ["-e", code, lock, join(loops, ".dispatch.json")], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      await new Promise((up) => child.stdout.once("data", up));
      const r = dispatch(["--restart"]);
      expect([r.status, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toContain(`pid ${child.pid} -> ${lockHolder(lock)}`);
      expect(lockHolder(lock)).not.toBe(child.pid);
    },
    scaledWait(60_000),
  );

  it(
    "says none was started where the one still there is of an older release (RISA-5585)",
    async () => {
      const code = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("up")';
      const child = spawnGroup("node", ["-e", code, root], { stdio: ["ignore", "pipe", "ignore"] });
      await new Promise((up) => child.stdout.once("data", up));
      writeFileSync(lock, `${child.pid}\n`);
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ code: { pid: child.pid, every: 5 } }));
      const opts = {
        cwd: main,
        encoding: /** @type {const} */ ("utf8"),
        env: { ...env, RISA_DISPATCH_STOP_SECS: "1" },
        timeout: scaledWait(30_000),
      };
      const r = spawnSync("node", [join(main, "loops/dispatch.mjs"), "--restart"], opts); // raw-child: synchronous, ended by its own timeout
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("none was started: run this again once it has exited");
      expect(alive(child.pid)).toBe(true);
      expect(calls("pnpm")).toEqual([]);
      // It ignores TERM: the cleanup would wait its whole 10 s for it.
      signal([Number(child.pid)], "SIGKILL");
    },
    scaledWait(60_000),
  );

  it(
    "with none running it starts one",
    async () => {
      const r = dispatch(["--restart", "--every", "5"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const now = lockHolder(lock);
      expect(now).toBeTruthy();
      expect(r.stdout.trim()).toMatch(
        new RegExp(`^Restarted the dispatcher: pid none -> ${now}, code \\S+ \\(every 5s\\)\\.$`),
      );
      expect(calls("pnpm")).toEqual(["prd dispatch --every 5"]);
      expect(dstate().code).toMatchObject({ pid: now, every: 5 });
    },
    scaledWait(60_000),
  );

  it(
    "one that dies at once fails at once, naming the dispatcher's log, not after the lock wait (RISA-4113)",
    () => {
      // A lock wait far past the spawn's own timeout: waiting it out fails the test.
      const args = [join(main, "loops/dispatch.mjs"), "--restart", "--every", "5"];
      const opts = {
        cwd: main,
        encoding: /** @type {const} */ ("utf8"),
        env: { ...env, STUB_DIE: "no hub", RISA_DISPATCH_START_SECS: "600" },
        timeout: scaledWait(30_000),
      };
      const r = spawnSync("node", args, opts); // raw-child: synchronous, ended by its own timeout; afterEach ends what it starts
      expect(r.signal).toBeNull();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(join(loops, ".dispatch.log"));
      expect(r.stderr).toContain("Error: no hub");
      expect(lockHolder(lock)).toBeNull();
    },
    scaledWait(60_000),
  );
});

describe("the dispatcher logs why it exits (RISA-1037)", () => {
  const files = () => ({ lock, state: join(loops, ".dispatch.json"), log: join(loops, ".dispatch.log") });
  const logText = () => readFileSync(join(loops, ".dispatch.log"), "utf8");
  /** This pid's "started" line is in the log (RISA-1101). */
  const logged = (/** @type {number} */ pid) =>
    existsSync(files().log) && logText().includes(`started (pid ${pid}, every 1s)`);
  /**
   * Starts a real dispatcher and waits for it to hold its lock and record its start: the
   * state's code and the log's start line. It writes the lock, then the state, then the
   * log (RISA-1101): a SIGKILL after the state alone left no log to read.
   */
  const start = async (/** @type {NodeJS.ProcessEnv} */ e = env) => {
    const child = spawn("node", [join(main, "loops/dispatch.mjs"), "--every", "1"], {
      cwd: main,
      env: e,
      stdio: "ignore",
    });
    let gone = false;
    const exited = new Promise((r) =>
      child.on("exit", (code, sig) => {
        gone = true;
        r(code ?? sig);
      }),
    );
    const pid = /** @type {number} */ (child.pid);
    const end = Date.now() + scaledWait(20_000);
    // One that throws frees its lock within a tick of taking it, so a poll can miss the
    // hold: its recorded start and its exit say it started too.
    while (!(
      (lockHolder(lock) === pid || gone) &&
      existsSync(files().state) &&
      dstate().code?.pid === pid &&
      logged(pid)
    )) {
      if (Date.now() > end) throw new Error("the dispatcher never started");
      await new Promise((r) => setTimeout(r, 50));
    }
    return { child, pid, exited };
  };
  const status = () => dispatcherPart(files(), { current: () => null });

  it(
    "a dispatcher sent SIGTERM logs it, marks the state stopped and frees its lock",
    async () => {
      const { child, pid, exited } = await start();
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      expect(logText()).toMatch(/^\S+Z stopped \(SIGTERM\)$/m);
      expect(dstate().stopped).toMatchObject({ pid, why: "SIGTERM" });
      expect(Date.parse(dstate().stopped.stoppedAt)).not.toBeNaN();
      expect(existsSync(lock)).toBe(false);
      expect(status()).toMatch(
        /^DISPATCHER: stopped \(SIGTERM, \d+s ago\): start it in a tab of its own with \S+ prd dispatch\n/,
      );

      // A start clears the mark; --stop's TERM says who sent it.
      const next = await start();
      expect(dstate().stopped).toBeNull();
      expect(dispatch(["--stop"]).stdout).toContain(`Stopped the dispatcher (pid ${next.pid})`);
      expect(await next.exited).toBe(0);
      expect(logText()).toContain("stopped (SIGTERM) by --stop");
      expect(dstate().stopped).toMatchObject({ pid: next.pid, why: "SIGTERM", by: "--stop" });
      expect(dstate().stopRequest).toBeNull();
    },
    scaledWait(60_000),
  );

  it.each([
    ["throw", "uncaught exception"],
    ["reject", "unhandled rejection"],
  ])(
    "a dispatcher that throws (%s) logs the error's first line and marks the state",
    async (how, what) => {
      const pre = join(root, `thrower-${how}.mjs`);
      writeFileSync(pre, THROWER(/** @type {"throw" | "reject"} */ (how)));
      const { pid, exited } = await start({ ...env, NODE_OPTIONS: `--import ${pre}` });
      expect(await exited).toBe(1);
      const why = `${what}: Error: boom from the test`;
      expect(logText()).toMatch(new RegExp(`^\\S+Z stopped \\(${why}\\)$`, "m"));
      expect(logText()).not.toContain("second line");
      expect(dstate().stopped).toMatchObject({ pid, why });
      expect(existsSync(lock)).toBe(false);
      expect(status()).toMatch(new RegExp(`^DISPATCHER: stopped \\(${why}, \\d+s ago\\)`));
    },
    60_000,
  );

  it(
    "one whose lock is removed ends, saying it lost it",
    async () => {
      const { pid, exited } = await start();
      rmSync(lock);
      expect(await exited).toBe(1);
      expect(logText()).toContain("stopped (lost its lock (the lock file is gone))");
      expect(dstate().stopped).toMatchObject({ pid, why: "lost its lock (the lock file is gone)" });
    },
    scaledWait(60_000),
  );

  it(
    "a SIGKILLed one leaves its lock and no mark: status reads dead",
    async () => {
      const { child, pid, exited } = await start();
      child.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
      expect(dstate().stopped).toBeNull();
      expect(logText()).not.toMatch(/stopped \(/);
      expect(status()).toMatch(new RegExp(`^DISPATCHER: dead \\(pid ${pid} gone; .*no clean stop\\)`));
      // A mark of another pid is no mark of this one's.
      writeFileSync(
        files().state,
        JSON.stringify({ stopped: { pid: pid + 1, stoppedAt: new Date().toISOString(), why: "SIGTERM" } }),
      );
      expect(status()).toMatch(/^DISPATCHER: dead /);
      rmSync(lock);
      expect(status()).toMatch(/^DISPATCHER: stopped \(SIGTERM, \d+s ago\)/);
    },
    scaledWait(60_000),
  );
});

// How two dispatchers outlived the file (RISA-1075): a preload that hung the node
// processes a dispatcher runs left one blocked in its tick's backlog child (`unblock`), where
// its TERM handler never runs. A test that fails there leaves it to the cleanup.
describe("the cleanup ends what a test leaves running (RISA-1075)", () => {
  /** @type {{ pid: number, child: number } | null} */
  let left = null;
  const HANG = `if (process.argv[1]?.endsWith("/backlog-front.ts")) setInterval(() => {}, 1000);\n`;

  it(
    "a dispatcher blocked on a hung child outlives a TERM",
    async () => {
      const pre = join(root, "hang.mjs");
      writeFileSync(pre, HANG);
      // A blocked item: the tick runs the unblock pass, its one backlog child.
      const items = join(root, "items-blocked.json");
      writeFileSync(items, JSON.stringify([{ id: "RISA-7", status: "blocked", waits: "SAMPLE-3" }]));
      const d = spawn("node", [join(main, "loops/dispatch.mjs"), "--every", "1"], {
        cwd: main,
        env: { ...env, NODE_OPTIONS: `--import ${pre}`, STUB_ITEMS: items },
        stdio: "ignore",
      });
      const pid = /** @type {number} */ (d.pid);
      const end = Date.now() + scaledWait(20_000);
      /** @type {{ pid: number } | undefined} */
      let child;
      while (!(child = table().find((r) => r.ppid === pid && r.args.includes("/backlog-front.ts")))) {
        if (Date.now() > end) throw new Error("the dispatcher never ran its backlog");
        await new Promise((r) => setTimeout(r, 50));
      }
      left = { pid, child: child.pid };
      process.kill(pid, "SIGTERM");
      await new Promise((r) => setTimeout(r, 1_000));
      expect(alive(pid)).toBe(true);
      // Left running, as a test that failed here would leave it.
    },
    scaledWait(60_000),
  );

  it("the cleanup after it ended the dispatcher and its child", () => {
    expect(left).not.toBeNull();
    const { pid, child } = /** @type {{ pid: number, child: number }} */ (left);
    expect(alive(pid)).toBe(false);
    expect(alive(child)).toBe(false);
    expect(ours()).toEqual([]);
  });
});

describe("supersededOf: the earlier sessions a launch ends (RISA-1249)", () => {
  // The process table: a claude under session.sh prd-a (pid 11), one under prd-b (21), a non-claude (31).
  const table = new Map([
    [10, { ppid: 1, args: "bash /x/loops/sessions/session.sh prd-a prd /x/.loops/a" }],
    [11, { ppid: 10, args: "/usr/local/bin/claude --model opus" }],
    [20, { ppid: 1, args: "bash /x/loops/sessions/session.sh prd-b prd /x/.loops/b" }],
    [21, { ppid: 20, args: "claude" }],
    [31, { ppid: 10, args: "node /x/loops/sessions/heartbeat.mjs" }],
  ]);
  // Every claude works in this project's checkout (/x), unless a test says otherwise.
  const facts = (over = {}) => ({
    record: null,
    live: false,
    table,
    env: {},
    cwdOf: (/** @type {number} */ pid) => (pid === 11 ? "/x/.loops/a" : "/x"),
    main: "/x",
    heartbeats: () => [],
    ...over,
  });

  it("takes a live record's pid and every claude under session.sh <name>, once each", () => {
    expect(supersededOf("prd-a", facts())).toEqual({ end: [{ pid: 11, headless: false }], busy: [] });
    expect(supersededOf("prd-a", facts({ record: { pid: 11 }, live: true }))).toEqual({
      end: [{ pid: 11, headless: false }],
      busy: [],
    });
    expect(supersededOf("prd-c", facts({ record: { pid: 77, headless: true }, live: true }))).toEqual({
      end: [{ pid: 77, headless: true }],
      busy: [],
    });
    // A dead record's pid is no session to end, and its heartbeats aren't opened (RISA-5559).
    const heartbeats = () => {
      throw new Error("the heartbeats are read");
    };
    const dead = facts({ record: { pid: 77 }, live: false, heartbeats });
    expect(supersededOf("prd-c", dead)).toEqual({ end: [], busy: [] });
  });

  it("never takes a background session's process or a program's service, but through the record (RISA-4249, RISA-4491)", () => {
    const versioned = "/Users/x/.local/share/claude/versions/2.1.351 --resume s";
    for (const args of [versioned, "claude daemon run --origin transient", "node /x/server.mjs"]) {
      const hosted = facts({ table: new Map(table).set(11, { ppid: 10, args }) });
      expect(supersededOf("prd-a", hosted)).toEqual({ end: [], busy: [] });
      expect(supersededOf("prd-a", { ...hosted, record: { pid: 11, headless: true }, live: true })).toEqual({
        end: [{ pid: 11, headless: true }],
        busy: [],
      });
    }
  });

  it("a claude under session.sh <name> in another project is not ended (RISA-1506)", () => {
    // Pid 11 works in another repo's worktree of the same name; /xy only shares a prefix.
    for (const cwd of ["/other/.loops/a", "/xy/.loops/a", null]) {
      const elsewhere = facts({ cwdOf: () => cwd });
      expect(supersededOf("prd-a", elsewhere)).toEqual({ end: [], busy: [] });
      const heartbeats = [{ session: "prd-a", pid: 11, running: { t: { tool: "Bash" } } }];
      expect(supersededOf("prd-a", { ...elsewhere, heartbeats: () => heartbeats })).toEqual({
        end: [],
        busy: [],
      });
      // The record's pid is still ended, wherever it works.
      expect(supersededOf("prd-a", { ...elsewhere, record: { pid: 11 }, live: true })).toEqual({
        end: [{ pid: 11, headless: false }],
        busy: [],
      });
    }
    // One in this project: under the main checkout, or under the record's dir elsewhere.
    expect(supersededOf("prd-a", facts({ cwdOf: () => "/x/.loops/a/sub" }))).toEqual({
      end: [{ pid: 11, headless: false }],
      busy: [],
    });
    const inRecordDir = facts({
      cwdOf: () => "/tmp/wt-a",
      record: { pid: 99, dir: "/tmp/wt-a" },
      live: false,
    });
    expect(supersededOf("prd-a", inRecordDir)).toEqual({ end: [{ pid: 11, headless: false }], busy: [] });
  });

  it("one running a call is busy, not ended; another session's heartbeat is no reading", () => {
    const heartbeats = [
      { session: "prd-a", pid: 11, running: { t: { tool: "Bash" } } },
      { session: "prd-b", pid: 21, running: { t: { tool: "Edit" } } },
    ];
    expect(supersededOf("prd-a", facts({ heartbeats: () => heartbeats }))).toEqual({
      end: [],
      busy: [{ pid: 11, tool: "Bash" }],
    });
    expect(
      supersededOf("prd-a", facts({ heartbeats: () => [{ session: "prd-a", pid: 11, running: {} }] })),
    ).toEqual({ end: [{ pid: 11, headless: false }], busy: [] });
  });
});
