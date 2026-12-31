// A slice builder on Codex (codex-adapter-later slice 6): slice-front.ts start, restart and
// enabled on a machine config whose `agents.slice` names codex, against the fake app-server
// (test-support/fake-codex-app-server.ts) first on PATH as `codex`, each run recording to its own
// file and naming the next thread; the Stop command its hooks hold writes the hand-off for the
// slice's session id only; and a machine with no `slice` entry starts Claude as before (a stub claude).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { endCodexRuns } from "../test-support/codex-runs.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { START_ROUNDING_MS } from "../shared/processes.ts";
import { standIn } from "../test-support/stand-in.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, runShort, tempDir } from "../test-support/test-temp.mjs";
import { handoffPath } from "./handoff.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ testTimeout: scaledWait(60_000), hookTimeout: scaledWait(BASE.hookTimeout) });

/** MS as whole seconds, scaled for the load now: a child's limit or a script's wait knob. */
const scaledSecs = (/** @type {number} */ ms) => Math.ceil(scaledWait(ms) / 1000);

const SLICE_ROOTS = [
  "commands/slice-front.ts",
  "sessions/headless.ts",
  "build/handoff-hook.ts",
  "sessions/slice-context.ts",
  "sessions/agent-cli.ts",
  "planning/slice-fields.ts",
  "store/brief-home.ts",
].map((f) => `loops/${f}`);
// Codex's thread id for its first run, then for the restarted one (fictional).
const THREADS = ["0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d", "0199a7c5-3c4f-7a21-8e3d-6f7a8b9c0d1e"];

// The `codex` on PATH: the fake app-server, run N recording to <state>/run-N.jsonl and naming THREADS[N]. The version
// asked before a launch is no run.
const codexWrapper = (fake) => `#!/bin/sh
[ "$1" != --version ] || exit 0
n=$(ls "$FAKE_STATE" | grep -c '^run-')
export FAKE_CODEX_RECORD="$FAKE_STATE/run-$n.jsonl"
: > "$FAKE_CODEX_RECORD"
eval "export FAKE_THREAD_ID=\\$FAKE_THREAD_$n"
exec ${JSON.stringify(fake)} "$@"
`;

// The fake's cue: an interrupted turn ends at once, as app-server's does.
const INTERRUPTED = {
  on: "turn/interrupt",
  send: [
    { method: "turn/completed", params: { threadId: "", turn: { id: "turn-1", status: "interrupted" } } },
  ],
};

const STUB_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.FAKE_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "claude-calls"), JSON.stringify(a) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · " + (v("--name") ?? "x"));
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name: v("--name"), status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") fs.rmSync(rowFile, { force: true });
`;

const PLAN = `# Plan: t

## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;

describe("slice builders on Codex", () => {
  let root, main, loops, state, sleeper, env, worktree;
  const machines = {};
  const git = (cwd, ...a) => runShort("git", ["-C", cwd, ...a], { encoding: "utf8" }).stdout.trim();
  const launcher = (args, extra = {}) => {
    const r = runShort("node", [join(main, "loops/commands/slice-front.ts"), ...args], {
      cwd: main,
      // The launch's wait ends as the session shows, so a long one costs nothing.
      env: { ...env, RISA_HEADLESS_WAIT: String(scaledSecs(30_000)), ...extra },
      encoding: "utf8",
      limit: scaledSecs(60_000),
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  // Each app-server run: its argv, its thread's start and its first turn's text.
  const codexCalls = () =>
    readdirSync(state)
      .filter((f) => f.startsWith("run-"))
      .sort()
      .map((f) => {
        const got = fakeRecord(join(state, f));
        return {
          argv: got.find((m) => m.argv)?.argv,
          thread: got.find((m) => m.method === "thread/start")?.params,
          text: got.find((m) => m.method === "turn/start")?.params.input[0].text,
        };
      });
  const record = () => JSON.parse(readFileSync(join(loops, ".sessions/slice-t-2.json"), "utf8"));
  const spec = () =>
    JSON.parse(readFileSync(join(loops, ".sessions/.headless/slice-t-2.codex.spec.json"), "utf8"));
  const drivers = new Set();
  const clean = () => endCodexRuns([...drivers], loops);

  beforeAll(() => {
    root = realpathSync(tempDir("slice-codex-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    state = join(root, "state");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    const fakeBin = join(root, "fake");
    for (const d of [bin, nvm, state, fakeBin]) mkdirSync(d);
    const cues = join(root, "cues.jsonl");
    writeFileSync(cues, JSON.stringify(INTERRUPTED) + "\n");
    for (const [f, text] of [
      ["pnpm", "#!/usr/bin/env bash\nexit 0\n"],
      ["lsof", "#!/usr/bin/env bash\nexit 1\n"],
      ["codex", codexWrapper(codexShim(fakeBin))],
      ["claude-stub", STUB_CLAUDE],
    ]) {
      writeFileSync(join(bin, f), text);
      chmodSync(join(bin, f), 0o755);
    }
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    sleeper = standIn();
    const config = (extra) => {
      const f = join(root, `machine-${Object.keys(machines).length}.json`);
      writeFileSync(f, JSON.stringify({ repos: [{ path: main }], ...extra }));
      return f;
    };
    // A model alone: the slice starts on the program that runs it.
    machines.codex = config({ agents: { slice: { model: "gpt-test" } } });
    machines.headless = config({ headless: ["slice"] });
    env = {
      ...process.env,
      ...compileCache(root),
      PATH: `${bin}:${process.env.PATH}`,
      HOME: join(root, "home"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      RISA_LOAD_GATE: "off",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_MEMORY_SYNC: "off",
      RISA_MACHINE_CONFIG: machines.codex,
      RISA_CLAUDE_BIN: join(bin, "claude-stub"),
      RISA_TMP_ROOT: join(root, "tmp"),
      FAKE_STATE: state,
      FAKE_CODEX_SCRIPT: cues,
      FAKE_THREAD_0: THREADS[0],
      FAKE_THREAD_1: THREADS[1],
      STUB_PID: String(sleeper.pid),
    };
    for (const k of [
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "CLAUDE_CONFIG_DIR",
      "RISA_CROSS_HOME",
      "RISA_SLICE_HEADLESS",
    ])
      delete env[k];
    git(root, "init", "-q", "-b", "dev", main);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    copyLoops(main, {
      roots: [...SESSION_SH.roots, ...SLICE_ROOTS],
      extra: [...SESSION_SH.extra, "sessions/context-link.sh"],
    });
    // The stub prompt.sh says whether the slice's headless wait branch was asked for.
    writeFileSync(
      join(main, "loops/prompt.sh"),
      '#!/usr/bin/env bash\necho "PROMPT $* HEADLESS=${RISA_SLICE_HEADLESS:-no}"\n',
    );
    env.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    git(main, "checkout", "-q", "prd/t");
    worktree = join(loops, "t-2");
    git(main, "worktree", "add", "-q", "-b", "slice/t/2", worktree, "prd/t");
  }, scaledWait(60_000));
  afterAll(async () => {
    if (state) await clean();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("enabled exits 0", () => {
    expect(launcher(["enabled"]).status).toBe(0);
  });

  it("start launches a Codex builder in the slice worktree with the role's model, on the foreground-wait prompt", () => {
    const r = launcher(["start", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    const [call] = codexCalls();
    expect(call.argv.slice(0, 2)).toEqual(["--dangerously-bypass-hook-trust", "app-server"]);
    expect(call.thread).toMatchObject({ model: "gpt-test", cwd: worktree });
    expect(call.text).toContain("PROMPT slice t 2 HEADLESS=no");
    expect(record()).toMatchObject({ kind: "slice", cli: "codex", sessionId: THREADS[0], headless: "true" });
    drivers.add(record().pid);
    expect(existsSync(join(state, "claude-calls"))).toBe(false);
  });

  it("the Stop command of the hooks writes the hand-off for the slice's session id only", () => {
    const [call] = codexCalls();
    const hooks = call.argv.find((a) => a.startsWith("hooks="));
    const commands = [...hooks.matchAll(/command = ("(?:[^"\\]|\\.)*")/g)]
      .map((m) => JSON.parse(m[1]))
      .filter((c) => c.includes("handoff-hook.ts"));
    expect(commands).toHaveLength(1);
    const stop = (sessionId) =>
      runShort("sh", ["-c", commands[0]], {
        cwd: worktree,
        env: { ...process.env, ...spec().env },
        input: JSON.stringify({
          session_id: sessionId,
          hook_event_name: "Stop",
          cwd: worktree,
          last_assistant_message: "Hand-off: slice 2\n\ndone",
        }),
        encoding: "utf8",
      });
    const file = handoffPath(main, "t", 2);
    expect(stop("another-session").status).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(stop(THREADS[0]).status).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ sessionId: THREADS[0], final: true });
  });

  it("restart stops the builder and starts a fresh one with the continue prompt", async () => {
    const { pid: first, started } = record();
    // A restart leaves alone a session started in its own second, told by whole seconds (record.ts startedSince), and
    // Linux's ps may give the restart's own start a second early: past both (RISA-6099).
    await new Promise((res) =>
      setTimeout(res, Math.max(0, Date.parse(started) + START_ROUNDING_MS + 1 - Date.now())),
    );
    const r = launcher(["restart", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    drivers.add(record().pid);
    const end = Date.now() + scaledWait(10_000);
    while (alive(first) && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
    expect(alive(first)).toBe(false);
    const calls = codexCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toContain("PROMPT slice t 2 --continue HEADLESS=no");
    expect(calls[1].thread.model).toBe("gpt-test");
    expect(record().sessionId).toBe(THREADS[1]);
    // The hand-off the first run wrote stays for the continuing one.
    expect(existsSync(handoffPath(main, "t", 2))).toBe(true);
  });

  it("with no slice entry, start launches Claude on the plan's model with the headless prompt", async () => {
    await clean();
    rmSync(join(loops, ".sessions"), { recursive: true, force: true });
    const before = codexCalls().length;
    const r = launcher(["start", "t", "2"], { RISA_MACHINE_CONFIG: machines.headless });
    expect(r.status, r.out).toBe(0);
    expect(codexCalls()).toHaveLength(before);
    const bg = readFileSync(join(state, "claude-calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((a) => a[0] === "--bg");
    expect(bg[bg.indexOf("--model") + 1]).toBe("sonnet");
    expect(bg.at(-1)).toContain("HEADLESS=1");
    expect(record().cli).toBeUndefined();
  });
});
