// `dispatch --restart`, a plain start and a `--service` start with the dispatcher service
// installed (RISA-4129), against a throwaway repo with the dispatcher copied in. The host
// is a fake launchctl whose `bootstrap` starts `dispatch --every <the unit's> --service`
// as the unit would; nothing touches the real launchd. Nothing starts claude.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { secs } from "../test-support/scaled-secs.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { lockHolder } from "../dispatch.mjs";
import { write } from "./dispatcher-service.ts";
import { stubBacklogRead } from "../test-support/backlog-read-stub.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, runShort, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

// The tool's command: a detached start through it would show here.
const PNPM = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/pnpm.calls"
exit 1
`;
// launchd: bootstrap loads the unit and starts it with the plist's --every, as RunAtLoad
// does, in a session of its own (launchd's child, not the caller's group).
const LAUNCHCTL = `#!/bin/sh
echo "$*" >> "$STUB_STATE/launchctl.calls"
case $1 in
  bootstrap)
    [ -f "$STUB_STATE/fail-load" ] && exit 5
    touch "$STUB_STATE/loaded"
    every=$(grep -A1 '<string>--every</string>' "$3" | tail -1 | sed 's/[^0-9]//g')
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' node "$STUB_MAIN/loops/dispatch.mjs" --every "$every" --service </dev/null >>"$STUB_MAIN/.loops/.dispatch.log" 2>&1 &
    ;;
  bootout) [ -f "$STUB_STATE/loaded" ] || exit 3; rm -f "$STUB_STATE/loaded" ;;
  print) [ -f "$STUB_STATE/loaded" ] || exit 1 ;;
esac
`;
// A loose dispatcher: holds the lock, frees it on TERM.
const HOLDER = `import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
const lock = process.env.STUB_LOCK;
writeFileSync(lock, process.pid + "\\n");
process.on("SIGTERM", () => {
  if (Number(readFileSync(lock, "utf8")) === process.pid) unlinkSync(lock);
  process.exit(0);
});
setInterval(() => {}, 1000);
`;

let root, main, loops, state, env, lock;
const git = (cwd, ...a) => runShort("git", ["-C", cwd, ...a], { encoding: "utf8" }).stdout.trim();
// A timeout: a start that wrongly keeps running fails the test, never hangs it.
const dispatch = (args, over = {}) =>
  runGroup("node", [join(main, "loops/dispatch.mjs"), ...args], {
    cwd: main,
    encoding: "utf8",
    env: { ...env, ...over },
    limit: secs(30),
  });
const dstate = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8"));
const logText = () =>
  existsSync(join(loops, ".dispatch.log")) ? readFileSync(join(loops, ".dispatch.log"), "utf8") : "";
const calls = (f) => {
  const p = join(state, `${f}.calls`);
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
};
const verbs = () => calls("launchctl").map((l) => l.split(" ")[0]);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok, what, secs = 20) => {
  const end = Date.now() + scaledWait(secs * 1000);
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
/** The command line of PID. */
const argsOf = (pid) =>
  runShort("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();

/** A loose dispatcher holding the lock. */
const looseHolder = async () => {
  const holder = spawnGroup("node", [join(root, "holder.mjs")], { env, stdio: "ignore" });
  const exited = new Promise((r) => holder.on("exit", (code) => r(code)));
  await until(() => lockHolder(lock) === holder.pid, "the holder's lock");
  return { pid: /** @type {number} */ (holder.pid), exited };
};

const compileCache = useCompileCache();
beforeAll(() => {
  root = realpathSync(tempDir("dispatch-service-restart-"));
  main = join(root, "repo");
  loops = join(main, ".loops");
  lock = join(loops, ".dispatch.lock");
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "node24"));
  writeFileSync(join(root, "node24/node"), "#!/bin/sh\necho v24.9.0\n");
  writeFileSync(join(bin, "claude-stub"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(bin, "pnpm"), PNPM);
  writeFileSync(join(bin, "launchctl"), LAUNCHCTL);
  for (const f of ["claude-stub", "osascript", "pnpm", "launchctl"]) chmodSync(join(bin, f), 0o755);
  chmodSync(join(root, "node24/node"), 0o755);
  runShort("git", ["init", "-q", "-b", "dev", main]);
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
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    RISA_SERVICES_DIR: join(root, "services"),
    RISA_LAUNCHCTL: join(bin, "launchctl"),
    RISA_LAUNCHD_SETTLE_MS: "0",
    RISA_NODE_BIN: join(root, "node24/node"),
    STUB_STATE: state,
    STUB_MAIN: main,
    STUB_LOCK: lock,
    ...compileCache(root),
  };
});

/** Every process whose command line names this file's temp root, and their descendants. */
const ours = () => {
  const rows = runShort("ps", ["axww", "-o", "pid=,ppid=,args="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m) => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }))
    .filter((r) => r.pid !== process.pid);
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
const endOurs = async () => {
  const pids = ours();
  for (const p of pids)
    try {
      process.kill(p, "SIGTERM");
    } catch {
      /* gone */
    }
  const end = Date.now() + 10_000;
  while (pids.some(alive) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  for (const p of pids.filter(alive))
    try {
      process.kill(p, "SIGKILL");
    } catch {
      /* gone */
    }
};
afterAll(async () => {
  await endOurs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, scaledWait(30_000));

beforeEach(() => {
  // How long --restart waits for its new dispatcher: grown with the load as the waits on it are (RISA-5628).
  env.RISA_DISPATCH_START_SECS = String(secs(20));
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  rmSync(loops, { recursive: true, force: true });
  mkdirSync(loops, { recursive: true });
  rmSync(join(root, "LaunchAgents"), { recursive: true, force: true });
  write(main, { every: 7 }, env);
});
afterEach(() => endOurs(), scaledWait(25_000));

describe("dispatch through the dispatcher service (RISA-4129)", () => {
  it(
    "--restart stops the holder, reloads the unit and keeps keep-alive stops; no detached spawn",
    async () => {
      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ keepAlive: { inbox: { stopped: true }, backlog: { deaths: 1, openedAt: 1 } } }),
      );
      // The unit is loaded; a loose dispatcher holds the lock.
      writeFileSync(join(state, "loaded"), "");
      const holder = await looseHolder();

      const r = dispatch(["--restart"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(await holder.exited).toBe(0);
      const now = /** @type {number} */ (lockHolder(lock));
      expect(now).toBeTruthy();
      expect(now).not.toBe(holder.pid);
      expect(argsOf(now)).toContain("--service");
      expect(r.stdout).toContain(`pid ${holder.pid} -> ${now}`);
      expect(verbs()).toEqual(expect.arrayContaining(["bootout", "bootstrap"]));
      expect(verbs().indexOf("bootout")).toBeLessThan(verbs().indexOf("bootstrap"));
      expect(calls("pnpm")).toEqual([]);
      const s = dstate();
      expect(s.code).toMatchObject({ pid: now, every: 7 });
      expect(s.keepAlive).toEqual({ inbox: { stopped: true }, backlog: { deaths: 1, openedAt: 1 } });
      expect(s.restartedFrom).toBeNull();
      await until(() => logText().includes(`restarted (was pid ${holder.pid}; pid ${now}`), "the start line");
    },
    scaledWait(60_000),
  );

  it(
    "--restart says to run it again where a loose dispatcher in a long tick keeps the service out (RISA-5585)",
    async () => {
      const code = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("up")';
      const child = spawnGroup("node", ["-e", code, root], { stdio: ["ignore", "pipe", "ignore"] });
      await new Promise((up) => child.stdout.once("data", up));
      writeFileSync(lock, `${child.pid}\n`);
      const at = "2026-01-05T08:00:00Z";
      const running = { code: { pid: child.pid, at, every: 5, startsAgain: true } };
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify(running));
      const r = dispatch(["--restart"], { RISA_DISPATCH_STOP_SECS: "1" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("run this again once that tick has ended");
      expect(r.stderr).not.toContain("nothing more to do");
      expect([alive(child.pid), verbs().includes("bootstrap")]).toEqual([true, false]);
      // It ignores TERM: the cleanup would wait its whole 10 s for it.
      process.kill(Number(child.pid), "SIGKILL");
    },
    scaledWait(60_000),
  );

  it(
    "a plain start reloads the unit and takes no lock itself",
    async () => {
      const r = dispatch([]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const now = /** @type {number} */ (lockHolder(lock));
      expect(now).toBeTruthy();
      expect(argsOf(now)).toContain("--service");
      expect(verbs()).toContain("bootstrap");
      expect(calls("pnpm")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "after --stop a service start stays down; a --restart clears the mark and the service start runs",
    async () => {
      expect(dispatch(["--restart"]).status).toBe(0);
      const first = /** @type {number} */ (lockHolder(lock));
      expect(dispatch(["--stop"]).stdout).toContain(`Stopped the dispatcher (pid ${first})`);
      expect(dstate().stopped).toMatchObject({ pid: first, why: "SIGTERM", by: "--stop" });

      // As launchd would at the next login.
      const login = dispatch(["--every", "7", "--service"]);
      expect(login.status).toBe(0);
      expect(lockHolder(lock)).toBeNull();
      expect(logText()).toContain("stopped on purpose by --stop");
      expect(dstate().stopped).toMatchObject({ by: "--stop" });

      const r = dispatch(["--restart"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const now = lockHolder(lock);
      expect(now).toBeTruthy();
      expect(dstate().stopped).toBeNull();
    },
    scaledWait(60_000),
  );

  it(
    "after a stray TERM (no stop request) a service start runs",
    async () => {
      expect(dispatch(["--restart"]).status).toBe(0);
      const first = /** @type {number} */ (lockHolder(lock));
      process.kill(first, "SIGTERM");
      await until(
        () => !alive(first) && existsSync(join(loops, ".dispatch.json")) && dstate().stopped,
        "the stop",
      );
      expect(dstate().stopped.by).toBeUndefined();

      const login = spawnGroup("node", [join(main, "loops/dispatch.mjs"), "--every", "7", "--service"], {
        cwd: main,
        env,
        stdio: "ignore",
      });
      await until(
        () => lockHolder(lock) === login.pid && dstate().code?.pid === login.pid,
        "the service start",
      );
      expect(dstate().stopped).toBeNull();
    },
    scaledWait(60_000),
  );

  it(
    "a service start with a live holder exits 0, naming the holder",
    async () => {
      const holder = await looseHolder();
      const r = dispatch(["--every", "7", "--service"]);
      expect(r.status).toBe(0);
      expect(lockHolder(lock)).toBe(holder.pid);
      expect(logText()).toContain(`already running (pid ${holder.pid})`);
    },
    scaledWait(60_000),
  );

  it(
    "a failed service load puts restartedFrom back to what it was",
    async () => {
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ restartedFrom: null }));
      writeFileSync(join(state, "fail-load"), "");
      const holder = await looseHolder();
      const r = dispatch(["--restart"]);
      expect(r.status).toBe(1);
      expect(await holder.exited).toBe(0);
      expect(dstate().restartedFrom).toBeNull();
    },
    scaledWait(60_000),
  );

  it(
    "a loose --restart with no service and no risa on PATH starts this release's own bin/risa",
    async () => {
      rmSync(join(root, "LaunchAgents"), { recursive: true, force: true });
      // The tool's command is `risa`; no `risa` is on the PATH, only main/bin/risa.
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      config.tool.prd = "risa";
      writeFileSync(join(main, "risa.json"), JSON.stringify(config));
      mkdirSync(join(main, "bin"), { recursive: true });
      writeFileSync(
        join(main, "bin/risa"),
        `#!/bin/sh\nshift\nexec node "${join(main, "loops/dispatch.mjs")}" "$@"\n`,
      );
      chmodSync(join(main, "bin/risa"), 0o755);
      const withoutRisa = env.PATH.split(":")
        .filter((d) => !existsSync(join(d, "risa")))
        .join(":");
      const holder = await looseHolder();
      const r = dispatch(["--restart"], { RISA_CONFIG: join(main, "risa.json"), PATH: withoutRisa });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(await holder.exited).toBe(0);
      const now = lockHolder(lock);
      expect(now).toBeTruthy();
      expect(now).not.toBe(holder.pid);
      expect(calls("pnpm")).toEqual([]);
    },
    scaledWait(60_000),
  );
});
