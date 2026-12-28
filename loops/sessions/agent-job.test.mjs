// `risa job agent` (RISA-1202, RISA-1926): the pure parts, then agent jobs end to end
// against a temp RISA_JOBS_DIR and RISA_SESSIONS_DIR and a stub claude answering `--bg`,
// `agents --json` and `stop` (RISA-4083: no tab, no terminal), whose session stays up until it is
// ended (no real Claude Code session).
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { jobsIn } from "../test-support/job-record.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { agentPrompt } from "./agent-job-prompt.ts";
import { isResult, resultPath, stopHook } from "./agent-job-result.ts";
import { parseAgentArgs, sessionStart, outsideName, OUTSIDE_NAME_MAX } from "./agent-job.ts";
import { CLEAN_END_WAIT, runsLauncher } from "./side-session.ts";
import { readRecords } from "../jobs/door.ts";
import { secs } from "../test-support/scaled-secs.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

// The tool's loops/: the job command and what the background start runs (session.sh, end-session.sh, host.ts, session-names.ts), with the
// scripts and settings they read.
const SCRIPTS = {
  roots: [
    "loops/commands/job-front.ts",
    "loops/sessions/agent-job-result.ts",
    "loops/commands/ask-front.ts",
    "loops/commands/job-lost.ts",
    "loops/sessions/headless.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
    "loops/commands/message-pickup.ts",
  ],
  extra: [
    "shared/lib.sh",
    "sessions/session.sh",
    "sessions/end-session.sh",
    "inbox-settings.json",
    "context-settings.json",
  ],
};

// end-session.sh runs message-pickup.ts, which imports from backlog/ too (RISA-2843).
const PICKUP_BACKLOG = { roots: ["loops/commands/message-pickup.ts"] };

// The stub claude. `--bg` starts the session as a process of its own (a copy of this script with no
// arguments, detached, carrying the --bg arguments) and lists it as the daemon's row; `agents --json`
// lists that row while its pid lives; `stop` ends it with TERM. The session logs its arguments, its
// CLAUDE_CONFIG_DIR and the job's environment, then stays up until it is ended (the TERM, or the
// test's KILL). It runs outside any runGroup (the supervisor detaches it), so it has its own
// watchdog: it exits (3) once the test's process (STUB_TEST_PID) is gone, and after STUB_MAX_MS
// (2 minutes) at most, so nothing outlives a killed test. Run bare (a fake wrapper's claude), it is
// that session with no arguments.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const e = process.env, a = process.argv.slice(2);
const rowFile = e.STUB_STATE ? path.join(e.STUB_STATE, "row.json") : "";
const live = (pid) => { try { process.kill(pid, 0); return true; } catch (x) { return x.code === "EPERM"; } };
if (a[0] === "--bg") {
  const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
  const child = spawn(process.argv[1], [], { detached: true, stdio: "ignore", env: { ...e, STUB_BG_ARGS: JSON.stringify(a) } });
  child.unref();
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: child.pid, id, cwd: process.cwd(), kind: "background",
    startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  const row = fs.existsSync(rowFile) ? JSON.parse(fs.readFileSync(rowFile, "utf8")) : null;
  console.log(JSON.stringify(row && live(row.pid) ? [row] : []));
} else if (a[0] === "stop") {
  if (fs.existsSync(rowFile)) {
    const row = JSON.parse(fs.readFileSync(rowFile, "utf8"));
    try { process.kill(row.pid, "SIGTERM"); } catch (x) { /* gone */ }
    fs.rmSync(rowFile, { force: true });
  }
  console.log("stopped " + a[1]);
} else {
  const gone = () => !live(Number(e.STUB_TEST_PID));
  if (gone()) process.exit(3);
  fs.appendFileSync(path.join(e.STUB_STATE, "calls"), JSON.stringify({ args: e.STUB_BG_ARGS ? JSON.parse(e.STUB_BG_ARGS) : a,
    dir: e.CLAUDE_CONFIG_DIR ?? null, pid: process.pid, job: e.RISA_JOB_ID, name: e.RISA_SESSION_NAME,
    jobs: e.RISA_JOBS_DIR, machine: e.RISA_MACHINE_CONFIG ?? null, hook: e.RISA_CONTEXT_HOOK ?? null }) + "\\n");
  // STUB_TERM_MS: how long it takes to exit on TERM (Claude Code's archive), logged once out.
  process.on("SIGTERM", () => setTimeout(() => {
    fs.appendFileSync(path.join(e.STUB_STATE, "exits"), JSON.stringify({ pid: process.pid, term: true }) + "\\n");
    process.exit(143);
  }, Number(e.STUB_TERM_MS) || 0));
  setInterval(() => { if (gone()) process.exit(3); }, 200);
  setTimeout(() => process.exit(3), Number(e.STUB_MAX_MS) || 120000);
}
`;

describe("agentPrompt and isResult", () => {
  it("ends the prompt with the Job result rule", () => {
    const p = agentPrompt("Tidy the fixtures.\n", "prd-x-20260102-030405-beef");
    expect(p.startsWith("Tidy the fixtures.\n")).toBe(true);
    expect(p).toMatch(/side job \(prd-x-20260102-030405-beef\) in a tab of your own/);
    expect(p).toContain("Never call the EnterWorktree tool and never run a bare `cd`");
    expect(p).toContain("start every Bash command with `cd <that folder> && `");
    expect(p).toMatch(
      /Job result: prd-x-20260102-030405-beef\n\nThat message, all of it, is the job's result[^\n]*$/,
    );
  });

  it("takes only a first line of exactly Job result: <id>", () => {
    expect(isResult("Job result: j-1\nall done", "j-1")).toBe(true);
    expect(isResult("  Job result: j-1  ", "j-1")).toBe(true);
    expect(isResult("Done.\nJob result: j-1", "j-1")).toBe(false);
    expect(isResult("Job result: j-2\n", "j-1")).toBe(false);
    expect(isResult("Job result: j-1 and more", "j-1")).toBe(false);
    expect(isResult(undefined, "j-1")).toBe(false);
  });
});

describe("sessionStart", () => {
  const o = {
    loops: "/t/loops",
    id: "j-1",
    session: "side-j-1",
    model: "opus",
    sessions: "/p/sessions",
    configDir: "/c",
    prompt: "the prompt",
  };
  it("carries the caller's RISA_MACHINE_CONFIG, an empty one too, and none when unset", () => {
    expect(sessionStart({ ...o, machineConfig: "/m/machine.json" }).vars.RISA_MACHINE_CONFIG).toBe(
      "/m/machine.json",
    );
    expect(sessionStart({ ...o, machineConfig: "" }).vars.RISA_MACHINE_CONFIG).toBe("");
    expect(sessionStart(o).vars).not.toHaveProperty("RISA_MACHINE_CONFIG");
  });

  it("starts session.sh headless, never in a tab", () => {
    const { args } = sessionStart(o);
    expect(args.slice(0, 5)).toEqual([
      "/t/loops/sessions/session.sh",
      "side-j-1",
      "--kind",
      "side",
      "--headless",
    ]);
    expect(args.at(-1)).toBe("the prompt");
  });

  it("goes by its label to the outside, keeping side-<id> as session.sh's name (RISA-2206)", () => {
    const remote = (/** @type {object} */ x) => {
      const { args } = sessionStart({ ...o, ...x });
      return args[args.indexOf("--remote-control") + 1];
    };
    expect(sessionStart({ ...o, label: "triage the inbox" }).args[1]).toBe("side-j-1");
    expect(remote({ label: "triage the inbox" })).toBe("triage the inbox");
    expect(remote({ label: "" })).toBe("side-j-1");
    expect(remote({})).toBe("side-j-1");
  });

  it("cleans a label with a newline or past the limit into one short line", () => {
    const { args } = sessionStart({ ...o, label: "fix it\nnow" });
    expect(args[args.indexOf("--remote-control") + 1]).toBe("fix it now");
    expect(outsideName(" \n\t ", "side-j-1")).toBe("side-j-1");
    const long = outsideName("x".repeat(200), "side-j-1");
    expect(long).toBe("x".repeat(OUTSIDE_NAME_MAX));
  });
});

describe("runsLauncher", () => {
  it("takes the launcher's bash and its exec'd env line, never another session's", () => {
    expect(runsLauncher("bash /s/side-j-1.123-1.launch", "side-j-1")).toBe(true);
    expect(runsLauncher("env A=1 bash /t/loops/sessions/session.sh side-j-1 --kind side", "side-j-1")).toBe(
      true,
    );
    expect(runsLauncher("bash /s/side-j-12.123-1.launch", "side-j-1")).toBe(false);
    expect(runsLauncher("env A=1 bash /t/loops/sessions/session.sh side-j-2", "side-j-1")).toBe(false);
    expect(runsLauncher("sleep 60", "side-j-1")).toBe(false);
  });
});

describe("parseAgentArgs", () => {
  const model = (/** @type {string[]} */ opts) => parseAgentArgs([...opts, "--", "Plan it."]).model;

  it("defaults to sonnet, gives judgment roles opus, an explicit --model winning in either order", () => {
    expect(model([])).toBe("sonnet");
    expect(model(["--planner", "card"])).toBe("opus");
    expect(model(["--planner", "prd"])).toBe("opus");
    expect(model(["--role", "skeptic"])).toBe("opus");
    expect(model(["--role", "review"])).toBe("opus");
    expect(model(["--role", "planner"])).toBe("opus");
    expect(model(["--planner", "prd", "--model", "sonnet"])).toBe("sonnet");
    expect(model(["--model", "sonnet", "--planner", "prd"])).toBe("sonnet");
    expect(model(["--model", "opus"])).toBe("opus");
  });

  it("refuses another planner kind, naming card and prd", () => {
    expect(() => model(["--planner", "other"])).toThrow(/card or prd/);
  });
});

/**
 * CMD ARGS in a process group of its own, its group ended once it exits or its test ends (as runGroup's): its
 * status and output, without holding the event loop, so concurrent cases' waits go on meanwhile.
 * @param {string} cmd @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, onFinished: (stop: () => void) => void }} opts its
 *   onFinished the running test's onTestFinished, which ends the group if the test ends first
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
 */
const runAsync = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    const child = spawnGroup(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => {
      child.stopGroup();
      resolve({ status, stdout, stderr });
    });
  });

// Each case has its own jobs, sessions, stub state and machine config (setup), and its time is
// the processes it waits on: the cases run side by side (RISA-3998).
describe.concurrent("risa job agent", () => {
  const compileCache = useCompileCache();
  /** @type {string} */ let root;
  /** @type {string} */ let tool;
  /** @type {string} */ let project;
  /** @type {string} */ let fakeTool;
  /** @type {NodeJS.ProcessEnv} */ let baseEnv;
  /** @type {string[]} */ const states = [];
  let n = 0;

  beforeAll(() => {
    root = realpathSync(tempDir("agent-job-test-"));
    tool = join(root, "tool");
    project = join(root, "project");
    fakeTool = join(root, "fake-tool");
    for (const [dir, name] of [
      [tool, "tool"],
      [project, "project"],
      [fakeTool, "fake-tool"],
    ]) {
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "dev", dir]);
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
      for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
        if (existsSync(join(FIXTURE_CONFIG, "..", f)))
          copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
    }
    mkdirSync(join(tool, "loops"));
    copyLoops(tool, SCRIPTS);
    copyBacklog(tool, PICKUP_BACKLOG);
    // The fake tool: the same loops/, its session.sh the case's FAKE_OPENER script (given --session <name>).
    copyLoops(fakeTool, SCRIPTS);
    copyBacklog(fakeTool, PICKUP_BACKLOG);
    writeFileSync(
      join(fakeTool, "loops/sessions/session.sh"),
      'exec bash "$FAKE_OPENER" --session "$1" "$@"\n',
    );
    // A fake wrapper (a script named session.sh: `session.sh <name>` in ps) over a stub
    // claude, which ends with it; and a detacher that prints the pid it started.
    mkdirSync(join(root, "fake"));
    writeFileSync(join(root, "fake/session.sh"), '"$FAKE_CLAUDE" & wait\n');
    // A fake wrapper that writes its claude's record, and records its end 2 s after it exits
    // (session.sh's end write, slow under load). Whole each time, as sessions.ts writes it
    // (a temp file, then mv): the cases poll it, and a write in place reads empty (RISA-3875).
    mkdirSync(join(root, "fake-slow"));
    writeFileSync(
      join(root, "fake-slow/session.sh"),
      `f=$RISA_SESSIONS_DIR/$1.json
"$FAKE_CLAUDE" & c=$!
at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf '{"pid":%s,"kind":"side","started":"%s"}' "$c" "$at" > "$f.tmp" && mv -f "$f.tmp" "$f"
wait "$c"; sleep 2
printf '{"pid":%s,"kind":"side","started":"%s","ended":"%s"}' "$c" "$at" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$f.tmp" && mv -f "$f.tmp" "$f"
`,
    );
    writeFileSync(
      join(root, "fake/detach.js"),
      'const c = require("child_process").spawn(process.argv[2], process.argv.slice(3), { detached: true, stdio: "ignore" });\nc.unref();\nconsole.log(c.pid);\n',
    );
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    // A ps that fails (exit 2, as a ps that can't fork or is killed) while its case's
    // STUB_STATE holds ps-fails, a byte in ps-failed for each, else runs the machine's.
    const realPs = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
    mkdirSync(join(root, "ps-bin"));
    writeFileSync(
      join(root, "ps-bin/ps"),
      `#!/bin/sh\n[ -e "$STUB_STATE/ps-fails" ] && { printf x >> "$STUB_STATE/ps-failed"; exit 2; }\nexec ${realPs} "$@"\n`,
    );
    chmodSync(join(root, "ps-bin/ps"), 0o755);
    baseEnv = {
      ...process.env,
      ...compileCache(root),
      RISA_CLAUDE_BIN: stub,
      RISA_END_WAIT: "2",
      RISA_JOB_POLL_MS: "50",
      RISA_SIGNAL: "off",
      STUB_TEST_PID: String(process.pid),
      FAKE_CLAUDE: stub,
      FAKE_SESSION: join(root, "fake/session.sh"),
      FAKE_DETACH: join(root, "fake/detach.js"),
    };
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "CLAUDE_CONFIG_DIR",
      "RISA_CLAUDE_CONFIG_DIR",
      "RISA_SESSION_NAME",
      "RISA_JOB_ID",
    ])
      delete baseEnv[k];
  }, scaledWait(60_000));
  afterAll(() => {
    // Any job runner, then any stub claude, a case left up (a failed case's), so none
    // writes into the folder while it is removed.
    const kill = (/** @type {unknown} */ pid) => {
      if (typeof pid === "number" && pid > 0 && alive(pid))
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // gone
        }
    };
    for (const state of states) {
      const c = join(state, "..");
      for (const r of existsSync(join(c, "jobs")) ? readRecords(jobsIn(join(c, "jobs"))) : [])
        kill(r.runnerPid);
      for (const f of existsSync(join(c, "sessions")) ? readdirSync(join(c, "sessions")) : [])
        if (f.endsWith(".json")) kill(JSON.parse(readFileSync(join(c, "sessions", f), "utf8")).pid);
      for (const call of callsIn(state)) kill(call.pid);
    }
    // And anything else run from the temp root (a fake wrapper or launcher, a stub still booting).
    if (root)
      for (const line of execFileSync("ps", ["-A", "-o", "pid=", "-o", "args="], { encoding: "utf8" }).split(
        "\n",
      )) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (m && m[2].includes(root) && Number(m[1]) !== process.pid) kill(Number(m[1]));
      }
    if (root) removeTemp(root);
  });

  /** The finished lines of FILE in STATE, as JSON: one still being appended has no newline yet. @param {string} state */
  const linesOf = (state, /** @type {string} */ file) =>
    existsSync(join(state, file))
      ? readFileSync(join(state, file), "utf8")
          .split("\n")
          .slice(0, -1)
          .map((l) => JSON.parse(l))
      : [];
  const callsIn = (/** @type {string} */ state) => linesOf(state, "calls");

  /** A fresh case: its own jobs, sessions, stub state and machine config. */
  /** @typedef {(stop: () => void) => void} OnFinished the running test's onTestFinished (its context's: the cases run concurrently) */
  const setup = (
    /** @type {OnFinished} */ fin,
    /** @type {Record<string, unknown>} */ machineExtra = {},
    extra = {},
    at = tool,
  ) => {
    const c = join(root, `case-${++n}`);
    const jobs = join(c, "jobs");
    const sessions = join(c, "sessions");
    const state = join(c, "state");
    mkdirSync(state, { recursive: true });
    states.push(state);
    const machine = join(c, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: at }, { path: project }], ...machineExtra }));
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      ...baseEnv,
      RISA_JOBS_DIR: jobs,
      RISA_SESSIONS_DIR: sessions,
      RISA_MACHINE_CONFIG: machine,
      STUB_STATE: state,
      // The product's own 10 s: a clean stop is a chain of node starts, and a shorter grace KILLs the
      // runner in the middle of it, then runs the whole chain again (RISA-4642). Grown with the load as the
      // case starts: one that TERMs a runner itself has no `stopJob` to clean up after that KILL, and its
      // session would live on past the case's limit (RISA-5605).
      RISA_JOB_KILL_GRACE: String(secs(10)),
      ...extra,
    };
    const cli = async (/** @type {string[]} */ args) => {
      const r = await runAsync("node", [join(at, "loops/commands/job-front.ts"), ...args], {
        cwd: project,
        env,
        onFinished: fin,
      });
      return { status: r.status, out: r.stdout, err: r.stderr.trim() };
    };
    const calls = () => callsIn(state);
    const job = (/** @type {string} */ id) => JSON.parse(readFileSync(join(jobs, `${id}.json`), "utf8"));
    const session = (/** @type {string} */ id) => {
      const f = join(sessions, `side-${id}.json`);
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
    };
    const log = (/** @type {string} */ id) =>
      existsSync(join(jobs, `${id}.log`)) ? readFileSync(join(jobs, `${id}.log`), "utf8") : "";
    /** Starts an agent job and waits for its background session to be up. */
    const startAgent = async (/** @type {string[]} */ opts = []) => {
      const r = await cli(["agent", ...opts, "--", "Count the fixtures."]);
      expect(r.status, r.err).toBe(0);
      const id = r.out.trim();
      await until(() => session(id) && calls().some((x) => x.job === id));
      return id;
    };
    return { jobs, sessions, env, cli, calls, job, session, startAgent, log };
  };

  /** Job ID's result left in case C, whole (as the Stop hook writes it): its runner polls for it. */
  const leaveResult = (/** @type {ReturnType<typeof setup>} */ c, /** @type {string} */ id) => {
    const file = resultPath(jobsIn(c.jobs), id);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(
      `${file}.tmp`,
      JSON.stringify({ at: "2026-01-02T03:04:05Z", text: `Job result: ${id}\nok` }),
    );
    renameSync(`${file}.tmp`, file);
  };

  const until = async (/** @type {() => unknown} */ ok, ms = scaledWait(15_000)) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      if (ok()) return;
    throw new Error("timed out");
  };

  it("the stub claude exits on its own once the test's process is gone", () => {
    const dead = runGroup("true").pid;
    const state = join(root, "stub-alone");
    mkdirSync(state, { recursive: true });
    const r = runGroup(join(root, "claude-stub"), [], {
      limit: 20,
      env: { ...baseEnv, STUB_STATE: state, STUB_TEST_PID: String(dead) },
    });
    expect(r.status).toBe(3);
  });

  it("end-session.sh in the fixture tool drops the ended session's mailbox with no warning (RISA-2843)", async ({
    onTestFinished,
  }) => {
    const c = setup(onTestFinished);
    mkdirSync(c.sessions, { recursive: true });
    writeFileSync(
      join(c.sessions, "side-gone.json"),
      JSON.stringify({ kind: "side", pid: 1, ended: "2026-01-02T03:04:05Z" }),
    );
    const r = await runAsync("bash", [join(tool, "loops/sessions/end-session.sh"), "side-gone"], {
      cwd: project,
      env: c.env,
      onFinished: onTestFinished,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("starts the side session in the background with Remote Control; its Stop hook's result ends the job done", async ({
    onTestFinished,
  }) => {
    // A machine whose headless lists no side: every kind runs in the background.
    const c = setup(onTestFinished, { headless: ["slice"] });
    const id = await c.startAgent(["--label", "count"]);
    expect(c.job(id)).toMatchObject({
      kind: "agent",
      label: "count",
      data: { session: `side-${id}`, model: "sonnet", configDir: null, prompt: "Count the fixtures." },
    });
    const rec = c.session(id);
    // The record (found by side-<id>) keeps the label as given; the outside sees the label (RISA-2206).
    expect(rec).toMatchObject({ kind: "side", model: "sonnet", remote: "count" });
    expect(rec.headless).toBe("true");
    const call = c.calls().find((x) => x.job === id);
    // The caller's machine config reaches it through the start's environment.
    expect(call).toMatchObject({
      pid: rec.pid,
      name: `side-${id}`,
      jobs: c.jobs,
      machine: c.env.RISA_MACHINE_CONFIG,
    });
    expect(call.args[0]).toBe("--bg");
    expect(call.args).toContain(agentPrompt("Count the fixtures.", id));
    const arg = (/** @type {string} */ flag) => call.args[call.args.indexOf(flag) + 1];
    expect(arg("--model")).toBe("sonnet");
    expect(arg("--remote-control")).toBe("count (project)");
    // Its settings carry the job's result writer as a Stop hook.
    const settings = JSON.parse(readFileSync(arg("--settings"), "utf8"));
    expect(JSON.stringify(settings)).toContain('agent-job-result.ts\\" stop-hook');
    // And the usage readers (the status line, the StopFailure hook) and the context watch.
    expect(settings.statusLine.command).toContain("cost/usage.mjs");
    expect(settings.worktree).toEqual({ bgIsolation: "none" });
    expect(JSON.stringify(settings.hooks.StopFailure)).toContain("cost/usage.mjs");
    expect(JSON.stringify(settings.hooks.PostToolUse)).toContain("RISA_CONTEXT_HOOK");

    const hookEnv = {
      RISA_JOBS_DIR: c.jobs,
      RISA_SESSIONS_DIR: c.sessions,
      RISA_JOB_ID: id,
      RISA_SESSION_NAME: `side-${id}`,
    };
    const input = (/** @type {string} */ text) => ({
      session_id: rec.sessionId,
      cwd: project,
      last_assistant_message: text,
    });
    const text = `Job result: ${id}\n42 fixtures.`;
    expect(stopHook(input("Still counting."), hookEnv)).toBe(null);
    expect(stopHook(input(text), { ...hookEnv, RISA_SESSION_NAME: "side-someone-else" })).toBe(null);
    expect(existsSync(resultPath(jobsIn(c.jobs), id))).toBe(false);
    // The hook as the session's settings register it, which would fail silently.
    const { command } = settings.hooks.Stop.flatMap((/** @type {any} */ s) => s.hooks).find(
      (/** @type {any} */ h) => h.command.includes("stop-hook"),
    );
    const said = join(c.jobs, "..", "hook-input.json");
    writeFileSync(said, JSON.stringify(input(text)));
    const hook = runGroup("bash", ["-c", `{ ${command}; } < "${said}"`], {
      cwd: project,
      env: { ...c.env, ...hookEnv },
      limit: 20,
    });
    expect(hook.status).toBe(0);
    expect(JSON.parse(readFileSync(resultPath(jobsIn(c.jobs), id), "utf8")).text).toBe(text);
    // The result file is no record of its own.
    expect(readRecords(jobsIn(c.jobs)).map((r) => r.id)).toEqual([id]);

    const w = await c.cli(["wait", id]);
    expect(w.status, w.err).toBe(0);
    expect(w.out).toContain(text);
    expect(c.job(id)).toMatchObject({ state: "done", exit: 0 });
    await until(() => c.session(id).ended);
    expect(alive(rec.pid)).toBe(false);
    expect((await c.cli(["show", id])).out).toContain(`session: side-${id}`);
  });

  it("gives a session whose result is in past the stop's wait to exit on its TERM, so Claude Code can archive it (RISA-2531)", async ({
    onTestFinished,
  }) => {
    // The stub takes 3 s to exit on TERM, past STOP_END_WAIT (2 s), well inside CLEAN_END_WAIT.
    expect(Number(CLEAN_END_WAIT)).toBeGreaterThanOrEqual(15);
    const c = setup(onTestFinished, {}, { STUB_TERM_MS: "3000" });
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    leaveResult(c, id);
    await until(() => c.job(id).state === "done");
    await until(() => !alive(pid));
    // It exited on its own after the TERM, never KILLed.
    expect(linesOf(String(c.env.STUB_STATE), "exits")).toContainEqual({ pid, term: true });
    expect(c.log(id)).not.toMatch(/killed/);
  });

  it("refuses a --model no program runs, naming it, and writes no job", async ({ onTestFinished }) => {
    const c = setup(onTestFinished);
    const r = await c.cli(["agent", "--model", "warble-3", "--", "Count the fixtures."]);
    expect(r.status).not.toBe(0);
    expect(r.err).toContain('"warble-3"');
    expect(existsSync(c.jobs) ? readdirSync(c.jobs) : []).toEqual([]);
  });

  it("fails the job (exit 1) when the session ends with no result", async ({ onTestFinished }) => {
    const c = setup(onTestFinished);
    const id = await c.startAgent();
    process.kill(c.session(id).pid, "SIGKILL");
    const w = await c.cli(["wait", id]);
    expect(w.status).toBe(1);
    expect(w.out).toMatch(/ended with no result/);
    expect(c.job(id)).toMatchObject({ state: "failed", exit: 1 });
  });

  it("stop on a running agent job ends its session and reads stopped", async ({ onTestFinished }) => {
    const c = setup(onTestFinished);
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    const r = await c.cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(`job ${id}: stopped`);
    expect(c.job(id).state).toBe("stopped");
    await until(() => c.session(id).ended);
    expect(alive(pid)).toBe(false);
  });

  it("opens the side session in the caller's CLAUDE_CONFIG_DIR on a machine with accounts", async ({
    onTestFinished,
  }) => {
    const folder = join(root, "claude-caller");
    mkdirSync(folder, { recursive: true });
    const c = setup(
      onTestFinished,
      {
        accounts: [
          { name: "main", dir: join(root, "claude-main") },
          { name: "spare", dir: join(root, "claude-spare") },
        ],
      },
      { CLAUDE_CONFIG_DIR: folder },
    );
    const id = await c.startAgent();
    expect(c.job(id).data.configDir).toBe(folder);
    expect(c.calls().find((x) => x.job === id).dir).toBe(folder);
    expect((await c.cli(["stop", id])).status).toBe(0);
  });

  // ---- the start and every end (RISA-2171, RISA-2178), through a fake session.sh ----

  // A fake opener's head: its --session, a claim writer (whole: a temp file, then mv)
  // and a detached fake wrapper.
  const PRELUDE = `name=""
while (($#)); do case $1 in --session) name=$2; shift ;; esac; shift; done
mkdir -p "$RISA_SESSIONS_DIR"
claim() {
  local f=$RISA_SESSIONS_DIR/$name.pending
  printf '{"pid":%s,"started":"%s"}' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$f.tmp" && mv -f "$f.tmp" "$f"
}
wrapper() { node "$FAKE_DETACH" bash "$FAKE_SESSION" "$name"; }
`;
  let openers = 0;
  /** A case whose opener is BODY (after PRELUDE), with EXTRA env. @param {OnFinished} fin @param {string} body */
  const fakeCase = (fin, body, extra = {}) => {
    const file = join(root, `opener-${++openers}.sh`);
    writeFileSync(file, `${PRELUDE}${body}\n`);
    return setup(fin, {}, { FAKE_OPENER: file, ...extra }, fakeTool);
  };
  /** Starts an agent job in case C; waits for its log to show MARK (the fake opener's echo). */
  const startFake = async (/** @type {ReturnType<typeof setup>} */ c, mark = "opener: ") => {
    const r = await c.cli(["agent", "--", "Count the fixtures."]);
    expect(r.status, r.err).toBe(0);
    const id = r.out.trim();
    await until(() => c.log(id).includes(mark));
    return id;
  };
  const claimOf = (/** @type {ReturnType<typeof setup>} */ c, /** @type {string} */ id) =>
    JSON.parse(readFileSync(join(c.sessions, `side-${id}.pending`), "utf8")).pid;
  const stubOf = (/** @type {ReturnType<typeof setup>} */ c, /** @type {string} */ id) =>
    c.calls().find((x) => x.job === id)?.pid;
  const stateIs = (
    /** @type {ReturnType<typeof setup>} */ c,
    /** @type {string} */ id,
    /** @type {string} */ s,
  ) => until(() => c.job(id).state === s);
  const kill = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone
    }
  };

  it("keeps a running agent job running through ps reads that fail, never failing it as ended (RISA-2138)", async ({
    onTestFinished,
  }) => {
    // A background session as session.sh records one, without its chain of node starts (RISA-4642).
    const c = fakeCase(
      onTestFinished,
      `sid=5e1f0a2b-1c2d-4e3f-8a9b-0c1d2e3f4a5b
"$FAKE_CLAUDE" --bg --name "$name" --session-id "$sid"
pid=$(sed 's/^{"pid":\\([0-9]*\\),.*/\\1/' "$STUB_STATE/row.json")
f=$RISA_SESSIONS_DIR/$name.json
printf '{"pid":%s,"kind":"side","headless":"true","bgId":"%s","sessionId":"%s","started":"%s"}' "$pid" "\${sid%%-*}" "$sid" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$f.tmp" && mv -f "$f.tmp" "$f"
echo "opener: done"; exit 0`,
      { PATH: `${join(root, "ps-bin")}:${baseEnv.PATH}` },
    );
    const id = await startFake(c);
    const state = String(c.env.STUB_STATE);
    const fails = join(state, "ps-fails");
    writeFileSync(fails, "");
    // Ten of the runner's polls, each reading the session through a ps that fails.
    const failed = () =>
      existsSync(join(state, "ps-failed")) ? readFileSync(join(state, "ps-failed"), "utf8").length : 0;
    await until(() => failed() >= 10 || c.job(id).state !== "running");
    expect(c.job(id).state).toBe("running");
    rmSync(fails);
    // Read again, the same session's end is seen: the runner was polling all along.
    process.kill(c.session(id).pid, "SIGKILL");
    await stateIs(c, id, "failed");
    expect(c.log(id)).toMatch(/ended with no result/);
  });

  it("counts a held claim alive past the grace, through an opener that waited longer than its start wait; a result ends it done and stops the wrapper", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(onTestFinished, `pid=$(wrapper); claim "$pid"; sleep 2; echo "opener: done"; exit 0`, {
      RISA_OPEN_START_WAIT: "1",
      RISA_JOB_START_GRACE_MS: "100",
    });
    const id = await startFake(c);
    const wrapper = claimOf(c, id);
    await new Promise((r) => setTimeout(r, 1000));
    expect(c.job(id).state).toBe("running");
    leaveResult(c, id);
    await stateIs(c, id, "done");
    await until(() => !alive(wrapper));
  });

  it("leaves a session whose claude has exited to its wrapper, which records the end (RISA-2256)", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `wrapper > "$RISA_SESSIONS_DIR/$name.$$-1.ran"; echo "opener: done"; exit 0`,
      {
        FAKE_SESSION: join(root, "fake-slow/session.sh"),
      },
    );
    const id = await startFake(c);
    await until(() => c.session(id));
    process.kill(c.session(id).pid, "SIGKILL");
    // The runner fails it and stops its side, the wrapper still writing the end.
    await stateIs(c, id, "failed");
    await until(() => c.session(id).ended);
  });

  it("fails a job whose session never writes a record once the start grace is out", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(onTestFinished, `echo "opener: done"; exit 0`, { RISA_JOB_START_GRACE_MS: "300" });
    const id = await startFake(c);
    await stateIs(c, id, "failed");
    expect(c.log(id)).toMatch(/ended with no result/);
  });

  it("stopped (SIGTERM) while a fake wrapper holds only its claim: no wrapper and no claude left", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(onTestFinished, `pid=$(wrapper); claim "$pid"; echo "opener: done"; exit 0`);
    const id = await startFake(c);
    const wrapper = claimOf(c, id);
    await until(() => stubOf(c, id));
    process.kill(c.job(id).runnerPid, "SIGTERM");
    await stateIs(c, id, "stopped");
    expect(alive(wrapper)).toBe(false);
    await until(() => !alive(stubOf(c, id)));
  });

  it("leaves a claim whose pid runs something other than session.sh <name> alone", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `pid=$(node "$FAKE_DETACH" "$FAKE_CLAUDE"); claim "$pid"; echo "opener: done"; exit 0`,
    );
    const id = await startFake(c);
    const other = claimOf(c, id);
    try {
      process.kill(c.job(id).runnerPid, "SIGTERM");
      await stateIs(c, id, "stopped");
      expect(alive(other)).toBe(true);
      expect(c.log(id)).toContain(`left side-${id}'s start claim alone`);
    } finally {
      kill(other);
    }
  });

  it("stopped (SIGTERM) while its opener waits: the claim that shows as the opener dies is stopped", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `trap 'pid=$(wrapper); claim "$pid"; exit 143' TERM; echo "opener: waiting"; sleep 60 & wait $!`,
    );
    const id = await startFake(c);
    process.kill(c.job(id).runnerPid, "SIGTERM");
    await stateIs(c, id, "stopped");
    const wrapper = claimOf(c, id);
    expect(alive(wrapper)).toBe(false);
    await until(() => !alive(stubOf(c, id)));
  });

  it("stopped after its launcher ran (its ran file written) and before any claim: nothing left running", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `base=$RISA_SESSIONS_DIR/$name.$$-1
printf '"$FAKE_CLAUDE" & wait\\n' > "$base.launch"
node "$FAKE_DETACH" bash "$base.launch" > "$base.ran"
echo "opener: done"; exit 0`,
    );
    const id = await startFake(c);
    const ran = readdirSync(c.sessions).find((f) => f.endsWith(".ran"));
    const launcher = Number(readFileSync(join(c.sessions, String(ran)), "utf8").trim());
    await until(() => stubOf(c, id));
    process.kill(c.job(id).runnerPid, "SIGTERM");
    await stateIs(c, id, "stopped");
    expect(alive(launcher)).toBe(false);
    await until(() => !alive(stubOf(c, id)));
  });

  it("risa job stop at the default grace while launching, a claim held: the runner ends stopped itself, nothing left", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `pid=$(wrapper); claim "$pid"; echo "opener: waiting"; sleep 60 & wait $!`,
    );
    const id = await startFake(c);
    const wrapper = claimOf(c, id);
    await until(() => stubOf(c, id));
    const r = await c.cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    // SIGTERM, not the SIGKILL `stop` writes for a runner it had to kill.
    expect(c.job(id)).toMatchObject({ state: "stopped", signal: "SIGTERM" });
    expect(alive(wrapper)).toBe(false);
    await until(() => !alive(stubOf(c, id)));
  });

  it("failed by its opener after its session went live: the session is stopped", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `wrapper > /dev/null
for _ in $(seq 100); do [[ -e $RISA_SESSIONS_DIR/$name.json ]] && break; sleep 0.1; done
sleep 1; echo "opener: failing"; exit 1`,
      { FAKE_SESSION: join(root, "fake-slow/session.sh") },
    );
    const id = await startFake(c);
    await stateIs(c, id, "failed");
    expect(c.log(id)).toMatch(/didn't start/);
    const pid = stubOf(c, id);
    expect(pid).toBeTruthy();
    await until(() => !alive(pid));
  });

  it("a session that ended before its opener saw it up still gives the result it left", async ({
    onTestFinished,
  }) => {
    const c = fakeCase(
      onTestFinished,
      `printf '{"text":"Job result: %s\\\\nJob failed: no such CLI"}' "$RISA_JOB_ID" > "$RISA_JOBS_DIR/$RISA_JOB_ID.d/result.json"; echo "opener: ended"; exit 66`,
    );
    const id = await startFake(c);
    await stateIs(c, id, "failed");
    expect(c.log(id)).toMatch(/^Job failed: no such CLI$/m);
  });

  it("stopped (SIGTERM) while its side session is live: the session is stopped", async ({
    onTestFinished,
  }) => {
    const c = setup(onTestFinished);
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    process.kill(c.job(id).runnerPid, "SIGTERM");
    await stateIs(c, id, "stopped");
    await until(() => !alive(pid));
  });

  it("its runner and its command killed: the session lives until the next tick, which stops it and reports it once", async ({
    onTestFinished,
  }) => {
    const c = setup(onTestFinished);
    const asks = join(c.jobs, "..", "asks");
    c.env.RISA_ASKS_DIR = asks;
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    const { run } = JSON.parse(readFileSync(join(c.jobs, `${id}.d`, "pids.json"), "utf8"));
    const { runnerPid, pid: group } = c.job(id);
    kill(runnerPid);
    kill(-group);
    await until(() => ![runnerPid, run].some(alive));
    expect(alive(pid)).toBe(true);
    const t = await c.cli(["tick"]);
    expect(t.out).toMatch(new RegExp(`^job tick: reported ${id}: lost: its runner is gone; `));
    await until(() => !alive(pid));
    const filed = readdirSync(asks, { recursive: true }).filter((f) => String(f).endsWith(".json"));
    expect(filed).toHaveLength(1);
    expect((await c.cli(["tick"])).out).toBe("");
  });

  it("its runner killed alone: ticks end the command and the session, and report the loss once", async ({
    onTestFinished,
  }) => {
    // A session slow to end, so the first tick finds the command still at it.
    const c = setup(onTestFinished, {}, { STUB_TERM_MS: "4000", RISA_END_WAIT: "6" });
    c.env.RISA_ASKS_DIR = join(c.jobs, "..", "asks");
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    const { runnerPid, pid: group } = c.job(id);
    kill(runnerPid);
    await until(() => !alive(runnerPid));
    await c.cli(["tick"]);
    await until(() => ![pid, group].some(alive));
    await c.cli(["tick"]);
    expect(c.job(id)).toMatchObject({ reported: true });
    expect((await c.cli(["wait", id])).err).toMatch(/lost/);
    const filed = readdirSync(String(c.env.RISA_ASKS_DIR), { recursive: true });
    expect(filed.filter((f) => String(f).endsWith(".json"))).toHaveLength(1);
    expect((await c.cli(["tick"])).out).toBe("");
  });

  it("its command killed alone: the job fails and its session is ended", async ({ onTestFinished }) => {
    const c = setup(onTestFinished);
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    kill(-c.job(id).pid);
    await until(() => c.job(id).state === "failed");
    await until(() => !alive(pid));
  });

  it("its runner killed alone: stop ends the command, which ends the session", async ({ onTestFinished }) => {
    const c = setup(onTestFinished);
    const id = await c.startAgent();
    const pid = c.session(id).pid;
    const { run } = JSON.parse(readFileSync(join(c.jobs, `${id}.d`, "pids.json"), "utf8"));
    kill(c.job(id).runnerPid);
    await until(() => !alive(c.job(id).runnerPid));
    const r = await c.cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(`stopped side-${id}'s job (pid ${run})`);
    expect(alive(run)).toBe(false);
    await until(() => !alive(pid));
  });
});
