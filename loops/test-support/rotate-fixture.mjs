// The throwaway repo rotation's tests share (rotate*.test.mjs, rm-done and rm-session.test.mjs):
// sessions/rotate.sh, sessions/rotate-into.sh, sessions/rotate.ts, every other script and the backlog
// tool copied in, a stub claude (RISA_CLAUDE_BIN, named claude-stub so no walk
// up finds a real claude; its `--bg`, `agents` and `stop` are Claude Code's background
// sessions, BG_STUB), the stack hooks on the sample project's stub
// (config-fixture.mjs's stubHookConfig). Nothing here starts a real claude,
// opens a tab or signals a process it didn't start. A test file calls
// useRotateRepo() once: the repo is the file's own, the state and sessions
// each test's; or a rotate --self file, rotateSelfLane() in each lane: a copy of its own.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { CONFIG_NAME, loadConfig } from "../config/config.ts";
import { namesOf } from "../roles/persona.ts";
import { fixtureTierData, stubHookConfig } from "./config-fixture.mjs";
import { displayName } from "../sessions/session-names.ts";
import { useCompileCache } from "./compile-cache.ts";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "./test-loops-files.mjs";
import { removeTemp, spawnGroup, stopGroupsUnder, tempDir } from "./test-temp.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";

/** The main backlog session's pool: the starfleet admirals (roles/persona.ts). */
export const ADMIRALS = namesOf("backlog");
/** The name session.sh shows claude for a session (session-names.ts). */
export const shown = (name, kind, remote) =>
  displayName({ name, kind, remote, project: loadConfig().config.name });

const HERE = new URL("..", import.meta.url).pathname;
export const git = (cwd, ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

export const plan = (rows, mode = "ask before each landing") => `# Plan: W

## Status

**Landing mode: ${mode}.**

| Slice | Wave | State | Merge |
| ----- | ---- | ----- | ----- |
${rows}

## Slice 1: One

Stack: no · Reads: none · Tests: unit
`;
export const MERGED = "| 1 | 1 | merged (opus) | abc |\n| 2 | 1 | **landed** in `dev` | def |";

// The stub: `--bg`, `agents` and `stop` go to BG_STUB; else it records its pid, args and
// the record it sees at start, then behaves as STUB_MODE says. rotate.code is written whole (a
// temp file, then mv): readers wait for it to exist, and `>` makes it empty before the write (RISA-4211).
/** The tenths of a second a waiting stub session lives with nothing ending it: longer than any case takes to (RISA-5074). */
const STUB_WAITS = Math.ceil(scaledWait(120_000) / 100);
const STUB = `#!/usr/bin/env bash
case \${1:-} in --bg | agents | stop) exec node "$(dirname "$0")/claude-bg.cjs" "$@" ;; esac
mkdir -p "$STUB_STATE"
echo "$$" > "$STUB_STATE/pid"
printf '%s\\n' "$@" > "$STUB_STATE/args"
[[ -z \${STUB_NAME:-} ]] || cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-start" 2>/dev/null || true
case \${STUB_MODE:-exit} in
  exit) exit 0 ;;
  wait)
    trap 'cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-term"; exit 143' TERM
    touch "$STUB_STATE/ready"; for i in $(seq ${STUB_WAITS}); do sleep 0.1; done ;;
  stubborn) trap '' TERM; touch "$STUB_STATE/ready"; for i in $(seq ${STUB_WAITS}); do sleep 0.1; done ;;
  rotate) "$NODE" "$FRONT" rotate > "$STUB_STATE/rotate.out" 2>&1; echo "$?" > "$STUB_STATE/rotate.code.part"; mv "$STUB_STATE/rotate.code.part" "$STUB_STATE/rotate.code" ;;
  self)
    # The rotate-into rotate --self starts ends this session (TERM) while rotate --self may still
    # run: the trap waits for it, so its exit code is kept, then the session ends.
    trap 'cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-term" 2>/dev/null; termed=1' TERM
    "$NODE" "$FRONT" rotate --self \${STUB_ARGS:-} > "$STUB_STATE/rotate.out" 2>&1; echo "$?" > "$STUB_STATE/rotate.code.part"; mv "$STUB_STATE/rotate.code.part" "$STUB_STATE/rotate.code"
    [[ -z \${termed:-} ]] || exit 143
    [[ -n \${STUB_STAY:-} ]] || exit 0
    trap 'cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-term" 2>/dev/null; exit 143' TERM
    [[ -z \${termed:-} ]] || exit 143
    touch "$STUB_STATE/ready"; for i in $(seq ${STUB_WAITS}); do sleep 0.1; done ;;
esac
`;

// Claude Code's background sessions as the spike saw them (`risa research show
// self-recovery-4-spike`): `--bg` starts a sleeping process as the session (its args, one a
// line, to <state>/args; STUB_BG=fail refuses it as an untrusted folder), `agents --json` lists
// the live ones, `stop <id>` ends one. Every call is logged to <state>/calls. The sleepers'
// args name the state folder, so stopBackground (and a lane's pkill) find them.
const BG_STUB = `const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.mkdirSync(S, { recursive: true });
fs.appendFileSync(path.join(S, "calls"), JSON.stringify(a) + "\\n");
const file = path.join(S, "rows.json");
const rows = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []);
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG === "fail") {
    console.error("Workspace not trusted. Run claude in " + process.cwd() + " once and accept the trust prompt, then retry.");
    process.exit(1);
  }
  fs.writeFileSync(path.join(S, "args"), a.join("\\n") + "\\n");
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  const p = cp.spawn("bash", ["-c", 'exec -a "$0" sleep 300', path.join(S, "bg-session")], { detached: true, stdio: "ignore" });
  p.unref();
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(file, JSON.stringify([...rows(), { pid: p.pid, id, cwd: process.cwd(), kind: "background",
    startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }]));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(rows()));
} else if (a[0] === "stop") {
  const all = rows();
  for (const r of all.filter((r) => r.id === a[1])) try { process.kill(r.pid); } catch {}
  fs.writeFileSync(file, JSON.stringify(all.filter((r) => r.id !== a[1])));
  console.log("stopped " + a[1]);
}
`;

/** seededSession's wrapper: the record at the stub's own pid as it starts, its end added once it is gone. */
const SEEDED = `bash -c 'r=$(<"$1"); printf "%s" "\${r/\\"@pid@\\"/$$}" >"$1"; exec "$0" x' "$1" "$2"
code=$?
sed '$ s/}$/,"ended":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'","exit":'"$code"'}/' "$2" >"$2.part" && mv "$2.part" "$2"
exit "$code"`;
/** stubStarts' rotate-into.sh: its real one is rotate-into.test.mjs's. */
const INTO_STUB = `#!/usr/bin/env bash\necho "$1 rotated into a fresh headless session (stubbed)"\n`;

/** Ends the background sessions BG_STUB started under STATE (its rows), before STATE goes. */
export const stopBackground = (/** @type {string} */ state) => {
  try {
    for (const r of JSON.parse(readFileSync(join(state, "rows.json"), "utf8"))) {
      try {
        process.kill(r.pid);
      } catch {
        // fallback: gone already
      }
    }
  } catch {
    // fallback: no rows, nothing started
  }
};

/** The paths and environment of a throwaway repo at ROOT (its own `repo`, `state` and stub). */
const pathsAt = (root) => {
  const main = join(root, "repo");
  const loops = join(main, ".loops");
  const bin = join(root, "bin");
  const stub = join(bin, "claude-stub");
  const machine = join(root, "machine.json");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    TRUNK: "dev",
    RISA_CLAUDE_BIN: stub,
    RISA_SESSIONS_DIR: "",
    // rotate-into's TERM-to-KILL wait: a stub ends on TERM within a moment, so a few seconds
    // (scaled for the load) cover it; no test sits out the 20 s default when one doesn't.
    RISA_ROTATE_WAIT: waitSecs(3),
    // rotate --self's wait for the rotate-into it starts to mark the record (RISA-1082): a few
    // node starts, so seconds (scaled), never the 30 s default; the wait ends as the mark shows.
    RISA_ROTATE_START_WAIT: waitSecs(10),
    BACKLOG_BY: "",
    STUB_STATE: join(root, "state"),
    FRONT: join(main, "loops", "commands/cli.ts"),
    NODE: process.execPath,
    RISA_CONFIG: join(main, CONFIG_NAME),
    SAMPLE_STACK_STATE: join(root, "stack-state"),
    // Every fresh session is a background one (BG_STUB): the machine names only this repo, and
    // the launch waits for its row a few seconds, never the 30 s default.
    RISA_MACHINE_CONFIG: machine,
    RISA_HEADLESS_WAIT: waitSecs(5),
  };
  return {
    root,
    main,
    loops,
    sessions: join(loops, ".sessions"),
    state: join(root, "state"),
    wt: join(loops, "w"),
    stub,
    env,
  };
};

/** The throwaway repo at ROOT, short of its prd/w worktree (whose paths are the copy's own). */
const buildRepo = (root) => {
  const { main, stub } = pathsAt(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(bin, "claude-bg.cjs"), BG_STUB);
  // rm.sh's sweep for listeners left in a worktree (lib.sh worktree_listeners) lists every TCP
  // listener on the machine, seconds a call on a busy Mac; nothing here listens, so it finds
  // none. Every other lsof (a session's cwd, sessions.ts) is the real one (RISA-4416).
  const lsof = spawnSync("sh", ["-c", "command -v lsof"], { encoding: "utf8" }).stdout.trim();
  if (lsof) {
    writeFileSync(
      join(bin, "lsof"),
      `#!/usr/bin/env bash\n[[ " $* " != *" -iTCP "* ]] || exit 0\nexec "${lsof}" "$@"\n`,
    );
    chmodSync(join(bin, "lsof"), 0o755);
  }
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  execFileSync("git", ["init", "-q", "-b", "dev", main]);
  // No auto gc or maintenance: the init commit's ~1,200 loose objects can start a detached
  // `git maintenance run --auto` that packs and prunes them while rotateSelfLane's lanes copy
  // the repo, and a lane's copy fails ENOENT on .git/objects (RISA-4006).
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
  ])
    git(main, "config", k, v);
  const scriptAt = (f) => join(main, "loops", f);
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "backlog"), { recursive: true });
  // Every script, not a list: standing-close reads the dispatcher's facts (dispatch.mjs and its imports).
  for (const f of readdirSync(HERE).filter(loopsCopyFilter)) copyFileSync(join(HERE, f), scriptAt(f));
  // The settings files a background start builds on (JSON only: no front door to filter for).
  const settings = readdirSync(HERE).filter((f) => f.endsWith("-settings.json"));
  for (const f of settings) copyFileSync(join(HERE, f), scriptAt(f));
  copyLoopsFolders(join(main, "loops"));
  copyBacklog(main);
  // The inbox restart runs the launcher (bin/risa --no-pin) from the checkout: copy the repo's in.
  if (!existsSync(join(main, "bin/risa"))) {
    mkdirSync(join(main, "bin"), { recursive: true });
    cpSync(join(HERE, "../bin/risa"), join(main, "bin/risa"));
    chmodSync(join(main, "bin/risa"), 0o755);
  }
  const ciDir = join(HERE, "../ci");
  mkdirSync(join(main, "ci"), { recursive: true });
  for (const f of ["outstanding.mjs", "tier-data.mjs"]) copyFileSync(join(ciDir, f), join(main, "ci", f));
  fixtureTierData(main);
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  // The stack hooks on the sample project's stub: commands/rm.sh's stack down and test-db drop.
  stubHookConfig(main);
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans/w-plan.md"), plan(`${MERGED}\n| 3 | 2 | not started | |`));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "chore: init");
};
const addWorktree = ({ main, wt }) => git(main, "worktree", "add", "-q", "-b", "prd/w", wt, "dev");

/**
 * The helpers on a repo, read through AT (its paths, from pathsAt), so the file's and a lane's
 * share them. With ON_FINISHED (a lane's), start runs each command in a process group of its own
 * (test-temp.mjs's spawnGroup), which ON_FINISHED ends with the running test.
 */
const helpersOn = (at, onFinished = undefined) => {
  const scriptsOf = (f) => join(at().main, "loops", f);
  const stateOf = (f) => readFileSync(join(at().state, f), "utf8");
  const startIn = (cmd, args, extra = {}, cwd = at().main) => {
    const opts = { cwd, env: { ...at().env, ...extra }, stdio: ["ignore", "pipe", "pipe"] };
    const child = onFinished ? spawnGroup(cmd, args, { ...opts, onFinished }) : spawn(cmd, args, opts);
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const done = new Promise((resolve) =>
      child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr })),
    );
    return { child, done };
  };
  const pid = () => Number(readFileSync(join(at().state, "pid"), "utf8").trim());
  const briefsOf = () => join(at().loops, ".briefs");
  /** The `--bg` launches' argv, in order: BG_STUB's calls. */
  const launchesOf = () => {
    const file = join(at().state, "calls");
    return existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => /** @type {string[]} */ (JSON.parse(l)))
          .filter((a) => a[0] === "--bg")
      : [];
  };
  /** runInto's line as a started process: its spawnSync-like result, the event loop free meanwhile. */
  const runIntoAsync = async (line, name = "backlog") => {
    const r = await startIn("bash", ["-c", line], { STUB_MODE: "exit", STUB_NAME: name }, at().root).done;
    return { status: r.code, stdout: r.stdout, stderr: r.stderr };
  };
  /** run's script as a started process, the same way. */
  const runAsync = async (script, args, extra = {}, cwd = at().main) => {
    const r = await startIn(
      script.endsWith(".ts") ? process.execPath : "bash",
      [scriptsOf(script), ...args],
      extra,
      cwd,
    ).done;
    return { status: r.code, stdout: r.stdout, stderr: r.stderr };
  };
  return {
    scripts: scriptsOf,
    record: (name) => JSON.parse(readFileSync(join(at().sessions, `${name}.json`), "utf8")),
    stubPid: pid,
    stateFile: stateOf,
    run: (script, args, extra = {}, cwd = at().main) =>
      spawnSync(script.endsWith(".ts") ? process.execPath : "bash", [scriptsOf(script), ...args], {
        cwd,
        encoding: "utf8",
        env: { ...at().env, ...extra },
      }),
    runAsync,
    backlog: (...args) =>
      execFileSync("node", [join(at().main, "loops/commands/backlog-front.ts"), ...args], {
        cwd: at().main,
        encoding: "utf8",
        env: at().env,
      }).trim(),
    start: startIn,
    /** A recorded session prd-w, waiting in the worktree. */
    liveSession: async (extra = {}) => {
      const s = startIn(
        "bash",
        [
          scriptsOf("sessions/session.sh"),
          "prd-w",
          ...(extra.auto ? ["--auto"] : []),
          ...(extra.managed ? ["--managed"] : []),
          "--",
          ...(extra.model ? ["--model", extra.model] : []),
          "x",
        ],
        { STUB_MODE: extra.mode ?? "wait", STUB_NAME: "prd-w" },
        at().wt,
      );
      await until(() => existsSync(join(at().state, "ready")));
      return { s, pid: pid() };
    },
    /**
     * A live session of NAME in DIR as session.sh in the foreground leaves one, its record FIELDS at
     * its pid, without that start's own node starts: for a case that tests what ends or replaces it.
     * `self` runs `rotate --self` with ARGS from inside it, as selfSession.
     */
    seededSession: async (
      /** @type {string} */ name,
      /** @type {Record<string, unknown>} */ fields = {},
      /** @type {{ dir?: string, args?: string, extra?: Record<string, string> }} */ opts = {},
    ) => {
      const { dir = at().main, args, extra = {} } = opts;
      const self = args !== undefined;
      const file = join(at().sessions, `${name}.json`);
      mkdirSync(at().sessions, { recursive: true });
      const rec = { pid: "@pid@", command: "claude-stub x", auto: false, managed: false, dir };
      writeFileSync(file, JSON.stringify({ started: new Date().toISOString(), ...rec, ...fields }));
      const s = startIn(
        "bash",
        ["-c", SEEDED, "_", at().stub, file],
        {
          STUB_MODE: self ? "self" : "wait",
          STUB_STAY: "1",
          STUB_NAME: name,
          STUB_ARGS: args ?? "",
          RISA_SESSIONS_DIR: at().sessions,
          ...extra,
        },
        dir,
      );
      let ended = false;
      void s.done.then(() => (ended = true));
      const has = (f) => existsSync(join(at().state, f));
      await until(() => (self ? has("rotate.code") && (ended || has("ready")) : has("ready")));
      const said = self ? { out: stateOf("rotate.out"), code: stateOf("rotate.code").trim() } : {};
      return { s, pid: pid(), ...said };
    },
    /**
     * Until the calling describe ends, scripts its cases don't read do no work: a start's cost sweep,
     * with PROMPT prompt.sh (it prints its arguments), and with INTO rotate-into.sh, which ends nothing
     * and says only that it ran: a case of what `rotate` itself decides reads that line (rotatedInto).
     */
    stubStarts: ({ prompt = false, into = false } = {}) => {
      /** @type {[string, string][]} */ let real = [];
      beforeAll(() => {
        const stubs = {
          "commands/cost-front.ts": "export {};\n",
          ...(prompt ? { "prompt.sh": '#!/usr/bin/env bash\necho "prompt.sh $*"\n' } : {}),
          ...(into ? { "sessions/rotate-into.sh": INTO_STUB } : {}),
        };
        real = Object.keys(stubs).map((f) => [f, readFileSync(scriptsOf(f), "utf8")]);
        for (const [f, text] of Object.entries(stubs)) writeFileSync(scriptsOf(f), text);
      });
      afterAll(() => real.forEach(([f, text]) => writeFileSync(scriptsOf(f), text)));
    },
    briefs: briefsOf,
    briefFile: (name = "backlog") => join(briefsOf(), `${name}.md`),
    /** A recorded session that runs `rotate --self` from inside itself, then stays up. */
    selfSession: async (
      name,
      {
        args = "",
        cwd = at().main,
        claude = ["--model", "sonnet"],
        remote = name,
        extra = {},
        wait = 10_000,
      } = {},
    ) => {
      const s = startIn(
        "bash",
        [scriptsOf("sessions/session.sh"), name, "--", ...claude, "--remote-control", remote, "x"],
        { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: name, STUB_ARGS: args, ...extra },
        cwd,
      );
      // Up once rotate --self returned: staying (a refusal), or ended by the rotate-into it started.
      let ended = false;
      void s.done.then(() => (ended = true));
      await until(
        () => existsSync(join(at().state, "rotate.code")) && (ended || existsSync(join(at().state, "ready"))),
        wait,
      );
      return { s, pid: pid(), out: stateOf("rotate.out"), code: stateOf("rotate.code").trim() };
    },
    runInto: (line, name = "backlog") =>
      spawnSync("bash", ["-c", line], {
        cwd: at().root,
        encoding: "utf8",
        env: { ...at().env, STUB_MODE: "exit", STUB_NAME: name },
      }),
    runIntoAsync,
    /** The new session's args: the argv of the last `--bg` launch (every fresh session is one). */
    newArgs: () => launchesOf().at(-1) ?? [],
    /**
     * The output of the rotate-into rotate started for NAME (<sessions>/<NAME>.rotate.log), once it
     * has finished: its last line names the fresh session, or why there is none (failing the test).
     */
    rotatedInto: async (name, ms = 30_000) => {
      const file = join(at().sessions, `${name}.rotate.log`);
      const out = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
      const done = `${name} rotated into a fresh headless session`;
      await until(() => out().includes(done) || /^rotate-into: /m.test(out()), ms);
      expect(out()).toContain(done);
      return out();
    },
  };
};

export let root, main, loops, sessions, state, stub, env, wt;
const fileRepo = helpersOn(() => ({ root, main, loops, sessions, state, stub, env, wt }));
export const {
  scripts,
  record,
  stubPid,
  stateFile,
  run,
  backlog,
  start,
  liveSession,
  seededSession,
  stubStarts,
  briefs,
  briefFile,
  selfSession,
  runInto,
  newArgs,
  rotatedInto,
} = fileRepo;

/** until()'s poll: often, so a test goes on as soon as what it waits for shows. */
const POLL_MS = 20;
/** A script's wait knob in whole seconds (the scripts count in seconds), scaled for the load. */
export function waitSecs(/** @type {number} */ s) {
  return String(Math.ceil(scaledWait(s * 1000) / 1000));
}
// A wait on a started script, scaled for the load (test-limits.mjs): a busy
// machine starts session.sh slower, not wrongly.
export const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

/**
 * The throwaway repo, built once for the file; each test starts with no stub state and no
 * sessions. Its node starts share the file's compile cache (compile-cache.ts), linked from the
 * repo's root, so a case's copy of the root (rm-done's) shares it too: one rm.sh is a dozen or
 * more node starts, each compiling some sixty modules without it, 1-3 s apiece on a busy Mac,
 * and its cases ran past their limits at a load of 7-10 (RISA-4416).
 */
export function useRotateRepo() {
  const compileCache = useCompileCache();
  beforeAll(() => {
    const p = pathsAt(realpathSync(tempDir("rotate-test-")));
    Object.assign(p.env, compileCache(p.root));
    buildRepo(p.root);
    addWorktree(p);
    ({ root, main, loops, sessions, state, stub, env, wt } = p);
  }, scaledWait(60_000));
  // rotate.sh's rotate-into.sh runs detached, past the test that started it, and writes into
  // the repo (its log, the fresh session's record and stub state) as it goes: end it, and
  // whatever else runs from the root, before the remove (RISA-4444).
  afterAll(async () => {
    await stopGroupsUnder(root);
    stopBackground(state);
    removeTemp(root);
  });
  beforeEach(() => {
    stopBackground(state);
    rmSync(state, { recursive: true, force: true });
    rmSync(sessions, { recursive: true, force: true });
  });
}

// rotate --self's two files (rotate-self*.test.mjs) share what follows.

/** session.sh's --settings: one line of JSON, with what a managed session drops (RISA-1323). */
export const SETTINGS = expect.stringMatching(/^\{.*"disableClaudeAiConnectors":true.*\}$/);
/** session.sh's allow flag for a backlog-kind session's usual commands, its first argument (RISA-2678). */
export const BACKLOG_ALLOWED = expect.stringMatching(/^--allowedTools=Bash\(risa \*\),/);

/** A rotate --self test file's hook limit: it follows the load as the file starts, not only as the run did (RISA-994). */
const rotateSelfLimits = () => vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
/**
 * A test that failed or timed out leaves its stub sessions running, and they write the shared
 * state folder (ready, rotate.out) under the next test's feet: a cascade of false failures. End
 * whatever of ROOT's repo still runs once each test is done; and no briefs at a test's start.
 */
const rotateSelfEach = (at) => {
  afterEach(() => {
    spawnSync("pkill", ["-KILL", "-f", `${at().root}/`]);
  });
  beforeEach(() => rmSync(join(at().loops, ".briefs"), { recursive: true, force: true }));
};

/** A rotate --self test file's setup: its limits, the throwaway repo, no briefs, no stub left running. */
export function useRotateSelf() {
  rotateSelfLimits();
  useRotateRepo();
  rotateSelfEach(() => ({ root, loops }));
}

/** The file's repo, built once, that lanes copy. */
let template;
afterAll(() => template && removeTemp(template));

/**
 * A lane of a rotate --self file (RISA-3998): a copy of the repo of its own, made before its
 * first test, with useRotateSelf's setup on it; its paths and helpers, run and runInto being
 * runAsync and runIntoAsync. Rotations are seconds of process starts each: lanes, each
 * describe({ concurrent: true }) with its tests in order, run side by side. Call it in the
 * lane's describe; the file calls rotateSelfLimits once through rotateSelfLanes.
 */
export function rotateSelfLane() {
  const p = pathsAt(realpathSync(tempDir("rotate-test-")));
  beforeAll(() => {
    if (!template) {
      template = realpathSync(tempDir("rotate-template-"));
      buildRepo(template);
    }
    for (const f of readdirSync(template)) cpSync(join(template, f), join(p.root, f), { recursive: true });
    addWorktree(p);
  }, scaledWait(60_000));
  afterAll(async () => {
    await stopGroupsUnder(p.root);
    stopBackground(p.state);
    removeTemp(p.root);
  });
  beforeEach(() => {
    stopBackground(p.state);
    rmSync(p.state, { recursive: true, force: true });
    rmSync(p.sessions, { recursive: true, force: true });
  });
  rotateSelfEach(() => p);
  // Each started command's group, ended with its test: the lanes run concurrently, so the
  // lane's own afterEach stands for the running test's onTestFinished.
  const stops = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });
  const h = helpersOn(
    () => p,
    (stop) => stops.push(stop),
  );
  return { ...p, ...h, run: h.runAsync, runInto: h.runIntoAsync };
}
/** A lane file's limits: call once at its top. */
export const rotateSelfLanes = rotateSelfLimits;

export const finish = async ({ s, pid }) => {
  process.kill(pid, "SIGTERM");
  await s.done;
};
// The prompt follows the names session.sh passes: --remote-control's, then a foreground
// session's --name; a `--bg` launch's is one argument, a foreground one's args file its lines.
export const promptOf = (args) => {
  const at = args.indexOf("--remote-control") + 2;
  return args.slice(args[at] === "--name" ? at + 2 : at).join("\n");
};
/** The rotate events of the run log FILE: each one's outcome and line (RISA-1168). */
export const rotateEvents = (/** @type {string} */ file) =>
  (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.kind === "rotate")
    .map((e) => [e.outcome, e.line ?? null]);
/** A launch's settings: the file its --settings names, read. */
export const settingsOf = (args) => JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
