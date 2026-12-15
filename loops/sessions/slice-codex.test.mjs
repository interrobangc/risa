// A slice builder on Codex (codex-adapter-later slice 6): slice-session.ts start, restart and
// enabled on a machine config whose `agents.slice` names codex, against a fake `codex` first on
// PATH (records its argv and env, prints Codex's first `--json` event, sleeps until killed); the
// Stop command its hooks hold writes the hand-off for the slice's session id only; and a machine
// with no `slice` entry starts Claude as before (a stub claude).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { alive, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { handoffPath } from "./slice-session.ts";

vi.setConfig({ testTimeout: scaledWait(60_000), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL("..", import.meta.url).pathname;
// Codex's session id for its first run, then for the restarted one (fictional).
const THREADS = ["0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d", "0199a7c5-3c4f-7a21-8e3d-6f7a8b9c0d1e"];

// The fake codex: records its call, prints the next thread id, and sleeps (a child too).
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.FAKE_STATE;
const child = cp.spawn("sleep", ["120"], { stdio: "ignore" });
const env = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("RISA_")) env[k] = v;
const n = fs.readdirSync(S).filter((f) => f.startsWith("codex-")).length;
fs.writeFileSync(path.join(S, "codex-" + n + ".json"), JSON.stringify({ argv: process.argv.slice(2), env, pid: process.pid, child: child.pid, cwd: process.cwd() }));
console.log(JSON.stringify({ type: "thread.started", thread_id: JSON.parse(process.env.FAKE_THREADS)[n] }));
setTimeout(() => process.exit(0), 120000);
`;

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
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const launcher = (args, extra = {}) => {
    const r = spawnSync("node", [join(main, "loops/sessions/slice-session.ts"), ...args], {
      cwd: main,
      env: { ...env, ...extra },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  const codexCalls = () =>
    readdirSync(state)
      .filter((f) => f.startsWith("codex-"))
      .sort()
      .map((f) => JSON.parse(readFileSync(join(state, f), "utf8")));
  const record = () => JSON.parse(readFileSync(join(loops, ".sessions/slice-t-2.json"), "utf8"));
  const clean = () => {
    for (const c of codexCalls())
      for (const p of [c.pid, c.child])
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone already
        }
  };

  beforeAll(() => {
    root = realpathSync(tempDir("slice-codex-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    state = join(root, "state");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    for (const d of [bin, nvm, state]) mkdirSync(d);
    for (const [f, text] of [
      ["pnpm", "#!/usr/bin/env bash\nexit 0\n"],
      ["lsof", "#!/usr/bin/env bash\nexit 1\n"],
      ["codex", FAKE_CODEX],
      ["claude-stub", STUB_CLAUDE],
    ]) {
      writeFileSync(join(bin, f), text);
      chmodSync(join(bin, f), 0o755);
    }
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    sleeper = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600, onFinished: () => {} });
    const config = (extra) => {
      const f = join(root, `machine-${Object.keys(machines).length}.json`);
      writeFileSync(f, JSON.stringify({ repos: [{ path: main }], ...extra }));
      return f;
    };
    machines.codex = config({ agents: { slice: { cli: "codex", model: "gpt-test" } } });
    machines.none = config({});
    machines.headless = config({ headless: ["slice"] });
    env = {
      ...process.env,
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
      RISA_HEADLESS_WAIT: "5",
      RISA_TMP_ROOT: join(root, "tmp"),
      FAKE_STATE: state,
      FAKE_THREADS: JSON.stringify(THREADS),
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
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter((f) => loopsCopyFilter(f) || f.endsWith(".json")))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
    // The stub prompt.sh says whether the slice's headless wait branch was asked for.
    writeFileSync(
      join(main, "loops/prompt.sh"),
      '#!/usr/bin/env bash\necho "PROMPT $* HEADLESS=${RISA_SLICE_HEADLESS:-no}"\n',
    );
    const backlogRoots = readdirSync(join(HERE, "../backlog"))
      .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
      .map((f) => `backlog/${f}`);
    copyBacklog(main, { roots: backlogRoots });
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
  afterAll(() => {
    if (state) clean();
    sleeper?.stopGroup();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("enabled exits 0 on a machine naming codex for slice without headless, 1 with neither", () => {
    expect(launcher(["enabled"]).status).toBe(0);
    expect(launcher(["enabled"], { RISA_MACHINE_CONFIG: machines.headless }).status).toBe(0);
    expect(launcher(["enabled"], { RISA_MACHINE_CONFIG: machines.none }).status).toBe(1);
  });

  it("start launches a Codex builder in the slice worktree with the role's model, on the foreground-wait prompt", () => {
    const r = launcher(["start", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    const [call] = codexCalls();
    const at = (f) => call.argv[call.argv.indexOf(f) + 1];
    expect(call.argv[0]).toBe("exec");
    expect(at("-m")).toBe("gpt-test");
    expect(at("-C")).toBe(worktree);
    expect(call.argv.at(-1)).toContain("PROMPT slice t 2 HEADLESS=no");
    expect(record()).toMatchObject({ kind: "slice", cli: "codex", sessionId: THREADS[0], headless: "true" });
    expect(existsSync(join(state, "claude-calls"))).toBe(false);
  });

  it("the Stop command of the hooks writes the hand-off for the slice's session id only", () => {
    const [call] = codexCalls();
    const hooks = call.argv.find((a) => a.startsWith("hooks="));
    const commands = [...hooks.matchAll(/command = ("(?:[^"\\]|\\.)*")/g)]
      .map((m) => JSON.parse(m[1]))
      .filter((c) => c.includes("slice-handoff.ts"));
    expect(commands).toHaveLength(1);
    const stop = (sessionId) =>
      spawnSync("sh", ["-c", commands[0]], {
        cwd: worktree,
        env: { ...process.env, ...call.env },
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
    const [first] = codexCalls();
    const r = launcher(["restart", "t", "2"]);
    expect(r.status, r.out).toBe(0);
    for (let i = 0; i < 100 && (alive(first.pid) || alive(first.child)); i++)
      await new Promise((res) => setTimeout(res, 50));
    expect(alive(first.pid)).toBe(false);
    const calls = codexCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].argv.at(-1)).toContain("PROMPT slice t 2 --continue HEADLESS=no");
    expect(calls[1].argv[calls[1].argv.indexOf("-m") + 1]).toBe("gpt-test");
    expect(record().sessionId).toBe(THREADS[1]);
    // The hand-off the first run wrote stays for the continuing one.
    expect(existsSync(handoffPath(main, "t", 2))).toBe(true);
  });

  it("with no slice entry, start launches Claude on the plan's model with the headless prompt", () => {
    clean();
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
    expect(bg.at(-3)).toContain("HEADLESS=1");
    expect(record().cli).toBeUndefined();
  });
});
