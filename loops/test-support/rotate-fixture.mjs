// The throwaway repo rotation's tests share (rotate*.test.mjs, rm-done and rm-session.test.mjs):
// sessions/rotate.sh, sessions/rotate-into.sh, sessions/rotate.ts, every other script and the backlog
// tool copied in, a stub claude (RISA_CLAUDE_BIN, named claude-stub so no walk
// up finds a real claude), RISA_ITERM_APP pointing nowhere (the opener prints
// its command) and the stack hooks on the sample project's stub
// (config-fixture.mjs's stubHookConfig). Nothing here starts a real claude,
// opens a tab or signals a process it didn't start. A test file calls
// useRotateRepo() once: the repo is the file's own, the state and sessions
// each test's.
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
import { loadConfig } from "../config/config.mjs";
import { namesOf } from "../prompts/flavor.mjs";
import { fixtureTierData, stubHookConfig } from "./config-fixture.mjs";
import { displayName } from "../sessions/session-names.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "./test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";

/** The main backlog session's pool: the starfleet admirals (flavor.mjs). */
export const ADMIRALS = namesOf("backlog");
/** The name session.sh shows claude for a session (session-names.mjs). */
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

// The stub: records its pid, args and the record it sees at start, then
// behaves as STUB_MODE says.
const STUB = `#!/usr/bin/env bash
mkdir -p "$STUB_STATE"
echo "$$" > "$STUB_STATE/pid"
printf '%s\\n' "$@" > "$STUB_STATE/args"
[[ -z \${STUB_NAME:-} ]] || cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-start" 2>/dev/null || true
case \${STUB_MODE:-exit} in
  exit) exit 0 ;;
  wait)
    trap 'cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-term"; exit 143' TERM
    touch "$STUB_STATE/ready"; for i in $(seq 200); do sleep 0.1; done ;;
  stubborn) trap '' TERM; touch "$STUB_STATE/ready"; for i in $(seq 200); do sleep 0.1; done ;;
  rotate) "$NODE" "$FRONT" rotate > "$STUB_STATE/rotate.out" 2>&1; echo "$?" > "$STUB_STATE/rotate.code" ;;
  self)
    trap 'cat "$RISA_SESSIONS_DIR/$STUB_NAME.json" > "$STUB_STATE/record-at-term" 2>/dev/null; exit 143' TERM
    "$NODE" "$FRONT" rotate --self \${STUB_ARGS:-} > "$STUB_STATE/rotate.out" 2>&1; echo "$?" > "$STUB_STATE/rotate.code"
    [[ -n \${STUB_STAY:-} ]] || exit 0
    touch "$STUB_STATE/ready"; for i in $(seq 200); do sleep 0.1; done ;;
esac
`;

// A stand-in osascript (`osascript - <line> <title> <0|1>`) for --self's tab (with RISA_ITERM_APP at a folder that exists): FAKE_TAB
// none opens a tab where nothing runs; run runs its line there (after removing FAKE_RM); rotating
// marks the record rotating a moment later, as rotate-into's first step does; fail opens none (exit 1).
// Each keeps the command of the line's --waiter pid as the tab opens, in waiter.args (RISA-2216).
const FAKE_OSASCRIPT = `#!/usr/bin/env bash
cat > /dev/null
[[ ! $2 =~ --waiter[[:space:]]([0-9]+) ]] || ps -o args= -p "\${BASH_REMATCH[1]}" > "$STUB_STATE/waiter.args" 2>/dev/null || true
case \${FAKE_TAB:-none} in
  run) [[ -z \${FAKE_RM:-} ]] || rm -f "$FAKE_RM"; STUB_MODE=exit bash -c "$2" > "$STUB_STATE/tab.out" 2>&1 || true ;;
  rotating) (sleep 0.3; node "$SESSIONS_MJS" set "$STUB_NAME" rotating=true) > /dev/null 2>&1 & ;;
  fail) exit 1 ;;
esac
`;

export let root, main, loops, sessions, state, stub, env, wt, tabEnv;
export const scripts = (f) => join(main, "loops", f);
export const record = (name) => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
export const stubPid = () => Number(readFileSync(join(state, "pid"), "utf8").trim());
export const stateFile = (f) => readFileSync(join(state, f), "utf8");
export const run = (script, args, extra = {}, cwd = main) =>
  spawnSync(script.endsWith(".ts") ? process.execPath : "bash", [scripts(script), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
export const backlog = (...args) =>
  execFileSync("node", [join(main, "backlog/backlog.mjs"), ...args], {
    cwd: main,
    encoding: "utf8",
    env,
  }).trim();

export function start(cmd, args, extra = {}, cwd = main) {
  const child = spawn(cmd, args, { cwd, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const done = new Promise((resolve) =>
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr })),
  );
  return { child, done };
}
/** until()'s poll: often, so a test goes on as soon as what it waits for shows. */
const POLL_MS = 20;
/** A script's wait knob in whole seconds (the scripts count in seconds), scaled for the load. */
export const waitSecs = (/** @type {number} */ s) => String(Math.ceil(scaledWait(s * 1000) / 1000));
// A wait on a started script, scaled for the load (test-limits.mjs): a busy
// machine starts session.sh slower, not wrongly.
export const until = async (what, ms = 10_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};
/** A recorded session prd-w, waiting in the worktree. */
export const liveSession = async (extra = {}) => {
  const s = start(
    "bash",
    [
      scripts("sessions/session.sh"),
      "prd-w",
      ...(extra.auto ? ["--auto"] : []),
      ...(extra.managed ? ["--managed"] : []),
      "--",
      ...(extra.model ? ["--model", extra.model] : []),
      "x",
    ],
    { STUB_MODE: extra.mode ?? "wait", STUB_NAME: "prd-w" },
    wt,
  );
  await until(() => existsSync(join(state, "ready")));
  return { s, pid: stubPid() };
};
/** The rotate-into.sh line the opener printed. */
export const printedLine = (out) => {
  const lines = out.split("\n");
  const i = lines.findIndex((l) => l.startsWith("No terminal tab here"));
  expect(i).toBeGreaterThanOrEqual(0);
  return lines[i + 1].trim();
};

/** The throwaway repo, built once for the file; each test starts with no stub state and no sessions. */
export function useRotateRepo() {
  beforeAll(() => {
    root = realpathSync(tempDir("rotate-test-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    sessions = join(loops, ".sessions");
    state = join(root, "state");
    wt = join(loops, "w");
    const bin = join(root, "bin");
    mkdirSync(bin);
    stub = join(bin, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const tabBin = join(root, "tab-bin");
    mkdirSync(tabBin);
    writeFileSync(join(tabBin, "osascript"), FAKE_OSASCRIPT);
    chmodSync(join(tabBin, "osascript"), 0o755);
    mkdirSync(join(root, "iTerm.app"));
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    mkdirSync(join(main, "backlog"), { recursive: true });
    // Every script, not a list: standing-close reads the dispatcher's facts (dispatch.mjs and its imports).
    for (const f of readdirSync(HERE).filter(loopsCopyFilter)) copyFileSync(join(HERE, f), scripts(f));
    copyLoopsFolders(join(main, "loops"));
    cpSync(join(HERE, "prompts"), scripts("prompts"), { recursive: true });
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
    const config = stubHookConfig(main);
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/w-plan.md"), plan(`${MERGED}\n| 3 | 2 | not started | |`));
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "worktree", "add", "-q", "-b", "prd/w", wt, "dev");
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_CLAUDE_BIN: stub,
      RISA_ITERM_APP: join(root, "no-iterm"),
      RISA_SESSIONS_DIR: "",
      // rotate-into's TERM-to-KILL wait: a stub ends on TERM within a moment, so a few seconds
      // (scaled for the load) cover it; no test sits out the 20 s default when one doesn't.
      RISA_ROTATE_WAIT: waitSecs(3),
      // rotate --self's wait for its tab (RISA-1082): the stand-in tab marks the record within
      // half a second, so a few seconds (scaled) cover it, never the 30 s default.
      RISA_ROTATE_START_WAIT: waitSecs(3),
      BACKLOG_BY: "",
      STUB_STATE: state,
      FRONT: scripts("commands/cli.ts"),
      NODE: process.execPath,
      RISA_CONFIG: config,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
    };
    // A tab that opens (the stand-in osascript, FAKE_TAB): for --self's hand-off tests.
    tabEnv = {
      PATH: `${tabBin}:${env.PATH}`,
      RISA_ITERM_APP: join(root, "iTerm.app"),
      SESSIONS_MJS: scripts("sessions/sessions.mjs"),
    };
  }, scaledWait(60_000));
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    rmSync(state, { recursive: true, force: true });
    rmSync(sessions, { recursive: true, force: true });
  });
}

// rotate --self's two files (rotate-self*.test.mjs) share what follows.

/** session.sh's --settings: one line of JSON, with what a managed session drops (host.mjs dropsFor, RISA-1323). */
export const SETTINGS = expect.stringMatching(/^\{.*"disableClaudeAiConnectors":true.*\}$/);
/** session.sh's allow flag for a backlog-kind session's usual commands, its first argument (RISA-2678). */
export const BACKLOG_ALLOWED = expect.stringMatching(/^--allowedTools=Bash\(risa \*\),/);

export const briefs = () => join(loops, ".briefs");
export const briefFile = (name = "backlog") => join(briefs(), `${name}.md`);

/** A rotate --self test file's setup: its limits, the throwaway repo, no briefs, no stub left running. */
export function useRotateSelf() {
  // The limits follow the load as the file starts, not only as the run did (RISA-994).
  vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
  useRotateRepo();
  // A test that failed or timed out leaves its stub sessions running, and they write the shared
  // state folder (ready, rotate.out) under the next test's feet: a cascade of false failures. End
  // whatever of this file's repo still runs once each test is done.
  afterEach(() => {
    spawnSync("pkill", ["-KILL", "-f", `${root}/`]);
  });
  beforeEach(() => rmSync(briefs(), { recursive: true, force: true }));
}

/** A recorded session that runs `rotate --self` from inside itself, then stays up. */
export const selfSession = async (
  name,
  { args = "", cwd = main, claude = ["--model", "sonnet"], remote = name, extra = {}, wait = 10_000 } = {},
) => {
  const s = start(
    "bash",
    [scripts("sessions/session.sh"), name, "--", ...claude, "--remote-control", remote, "x"],
    { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: name, STUB_ARGS: args, ...extra },
    cwd,
  );
  await until(() => existsSync(join(state, "ready")), wait);
  return { s, pid: stubPid(), out: stateFile("rotate.out"), code: stateFile("rotate.code").trim() };
};
export const finish = async ({ s, pid }) => {
  process.kill(pid, "SIGTERM");
  await s.done;
};
export const runInto = (line, name = "backlog") =>
  spawnSync("bash", ["-c", line], {
    cwd: root,
    encoding: "utf8",
    env: { ...env, STUB_MODE: "exit", STUB_NAME: name },
  });
/** The new session's args: flags first, the prompt as the rest. */
export const newArgs = () => stateFile("args").split("\n");
// The prompt follows the names session.sh passes: --remote-control, then --name.
export const promptOf = (args) => args.slice(args.indexOf("--name") + 2).join("\n");
