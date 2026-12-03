// `risa job agent` (RISA-1202): the pure parts, then agent jobs end to end against a
// temp RISA_JOBS_DIR and RISA_SESSIONS_DIR, a machine config listing side, and a stub
// claude that answers `--bg`, `agents --json` and `stop` as headless-side.test.mjs's
// does (no real Claude Code session).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { copyLoops } from "./test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { agentPrompt, isResult, parseAgentArgs, resultPath, stopHook } from "./job-agent.mjs";
import { readRecords } from "./job.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
// The tool's loops/: the job command and what session.sh runs (headless.mjs,
// session-names.mjs, account.mjs), with the scripts and settings they read.
const SCRIPTS = {
  roots: ["loops/job.mjs", "loops/headless.mjs", "loops/session-names.mjs", "loops/account.mjs"],
  extra: ["lib.sh", "session.sh", "inbox-settings.json", "context-settings.json"],
};

// The stub claude: `--bg` lists a background row with STUB_PID; `agents --json` lists
// it; `stop` drops it. Each call is logged with the CLAUDE_CONFIG_DIR it ran under.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, dir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "side";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;

describe("agentPrompt and isResult", () => {
  it("ends the prompt with the Job result rule", () => {
    const p = agentPrompt("Tidy the fixtures.\n", "prd-x-20260102-030405-beef");
    expect(p.startsWith("Tidy the fixtures.\n")).toBe(true);
    expect(p).toMatch(/headless job/);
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

describe("parseAgentArgs", () => {
  const model = (/** @type {string[]} */ opts) => parseAgentArgs([...opts, "--", "Plan it."]).model;

  it("gives a planner kind its model, an explicit --model winning in either order", () => {
    expect(model([])).toBe("opus");
    expect(model(["--planner", "card"])).toBe("opus");
    expect(model(["--planner", "prd"])).toBe("fable");
    expect(model(["--planner", "prd", "--model", "sonnet"])).toBe("sonnet");
    expect(model(["--model", "sonnet", "--planner", "prd"])).toBe("sonnet");
  });

  it("refuses another planner kind, naming card and prd", () => {
    expect(() => model(["--planner", "other"])).toThrow(/card or prd/);
  });
});

describe("the job modules alone", () => {
  it("load and run with no other module beside them (the dispatch fixture copies only these)", () => {
    const dir = realpathSync(tempDir("job-agent-alone-"));
    try {
      for (const f of ["job.mjs", "job-tick.mjs", "job-agent.mjs", "job-watch-rules.mjs"])
        copyFileSync(join(HERE, f), join(dir, f));
      const jobs = join(dir, "jobs");
      mkdirSync(jobs);
      writeFileSync(join(jobs, "x-1.result.json"), JSON.stringify({ at: "2026-01-02T03:04:05Z", text: "t" }));
      for (const args of [["list", "--all"], ["tick"]]) {
        const r = spawnSync("node", [join(dir, "job.mjs"), ...args], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, RISA_JOBS_DIR: jobs },
        });
        expect(r.stderr).toBe("");
        expect(r.status).toBe(0);
        expect(r.stdout).toBe("");
      }
    } finally {
      removeTemp(dir);
    }
  });
});

describe("risa job agent", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let tool;
  /** @type {string} */ let project;
  /** @type {NodeJS.ProcessEnv} */ let baseEnv;
  /** @type {import("node:child_process").ChildProcess[]} */ const sleepers = [];
  let n = 0;

  beforeAll(() => {
    root = realpathSync(tempDir("job-agent-test-"));
    tool = join(root, "tool");
    project = join(root, "project");
    for (const [dir, name] of [
      [tool, "tool"],
      [project, "project"],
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
    cpSync(join(HERE, "prompts"), join(tool, "loops/prompts"), { recursive: true });
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    baseEnv = {
      ...process.env,
      RISA_CLAUDE_BIN: stub,
      RISA_HEADLESS_WAIT: "2",
      RISA_JOB_POLL_MS: "50",
      RISA_JOB_KILL_GRACE: "2",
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
    for (const s of sleepers) s.kill();
    if (root) removeTemp(root);
  });

  /** A fresh case: its own jobs, sessions, stub state, session pid and machine config. */
  const setup = (
    /** @type {Record<string, unknown>} */ machineExtra = { headless: ["side"] },
    extra = {},
  ) => {
    const c = join(root, `case-${++n}`);
    const jobs = join(c, "jobs");
    const sessions = join(c, "sessions");
    const state = join(c, "state");
    mkdirSync(state, { recursive: true });
    const machine = join(c, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: tool }, { path: project }], ...machineExtra }));
    const sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    sleepers.push(sleeper);
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      ...baseEnv,
      RISA_JOBS_DIR: jobs,
      RISA_SESSIONS_DIR: sessions,
      RISA_MACHINE_CONFIG: machine,
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
      ...extra,
    };
    const cli = (/** @type {string[]} */ args) => {
      const r = spawnSync("node", [join(tool, "loops/job.mjs"), ...args], {
        cwd: project,
        encoding: "utf8",
        env,
      });
      return { status: r.status, out: r.stdout, err: r.stderr.trim() };
    };
    const calls = () =>
      existsSync(join(state, "calls"))
        ? readFileSync(join(state, "calls"), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
    const job = (/** @type {string} */ id) => JSON.parse(readFileSync(join(jobs, `${id}.json`), "utf8"));
    const session = (/** @type {string} */ id) => {
      const f = join(sessions, `side-${id}.json`);
      return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
    };
    /** Starts an agent job and waits for its session's record. */
    const startAgent = async (/** @type {string[]} */ opts = []) => {
      const r = cli(["agent", ...opts, "--", "Count the fixtures."]);
      expect(r.status, r.err).toBe(0);
      const id = r.out.trim();
      await until(() => Boolean(session(id)?.pid) && job(id).pid);
      return id;
    };
    return { jobs, sessions, sleeper, env, cli, calls, job, session, startAgent };
  };

  const until = async (/** @type {() => unknown} */ ok, ms = scaledWait(15_000)) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
      if (ok()) return;
    throw new Error("timed out");
  };

  it("refuses with its line when the machine config lists no side", () => {
    const c = setup({ headless: ["slice"] });
    const r = c.cli(["agent", "--", "anything"]);
    expect(r.status).toBe(1);
    expect(r.err).toBe(
      "job: side agents are off on this machine (the machine config's headless lists no side): use a subagent",
    );
    expect(existsSync(c.jobs)).toBe(false);
  });

  it("runs the side session; its Stop hook's result ends the job done, and wait prints it", async () => {
    const c = setup();
    const id = await c.startAgent(["--label", "count"]);
    expect(c.job(id)).toMatchObject({
      kind: "agent",
      label: "count",
      session: `side-${id}`,
      model: "opus",
      configDir: null,
      prompt: "Count the fixtures.",
    });
    const rec = c.session(id);
    expect(rec).toMatchObject({ kind: "side", headless: "true", pid: c.sleeper.pid, model: "opus" });
    const bg = c.calls().find((x) => x.args[0] === "--bg");
    expect(bg.args.at(-1)).toBe(agentPrompt("Count the fixtures.", id));
    const settings = JSON.parse(readFileSync(rec.settingsFile, "utf8"));
    expect(settings.env).toMatchObject({ RISA_JOB_ID: id, RISA_SESSION_NAME: `side-${id}` });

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
    expect(existsSync(resultPath(c.jobs, id))).toBe(false);
    expect(stopHook(JSON.stringify(input(text)), hookEnv)).toBe(resultPath(c.jobs, id));
    expect(JSON.parse(readFileSync(resultPath(c.jobs, id), "utf8")).text).toBe(text);
    // The result file is no record of its own.
    expect(readRecords(c.jobs).map((r) => r.id)).toEqual([id]);

    const w = c.cli(["wait", id]);
    expect(w.status, w.err).toBe(0);
    expect(w.out).toContain(text);
    expect(c.job(id)).toMatchObject({ state: "done", exit: 0 });
    expect(c.calls().some((x) => x.args[0] === "stop")).toBe(true);
    expect(c.session(id).ended).toBeTruthy();
    expect(c.cli(["show", id]).out).toContain(`session: side-${id}`);
  });

  it("fails the job (exit 1) when the session ends with no result", async () => {
    const c = setup();
    const id = await c.startAgent();
    c.sleeper.kill("SIGKILL");
    const w = c.cli(["wait", id]);
    expect(w.status).toBe(1);
    expect(w.out).toMatch(/ended with no result/);
    expect(c.job(id)).toMatchObject({ state: "failed", exit: 1 });
  });

  it("stop on a running agent job stops its session and reads stopped", async () => {
    const c = setup();
    const id = await c.startAgent();
    const r = c.cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(`job ${id}: stopped`);
    expect(c.job(id).state).toBe("stopped");
    expect(c.calls().some((x) => x.args[0] === "stop")).toBe(true);
    expect(c.session(id).ended).toBeTruthy();
  });

  it("opens the side session in the caller's CLAUDE_CONFIG_DIR on a machine with accounts", async () => {
    const folder = join(root, "claude-caller");
    mkdirSync(folder, { recursive: true });
    const c = setup(
      {
        headless: ["side"],
        accounts: [
          { name: "main", dir: join(root, "claude-main") },
          { name: "spare", dir: join(root, "claude-spare") },
        ],
      },
      { CLAUDE_CONFIG_DIR: folder },
    );
    const id = await c.startAgent();
    expect(c.job(id).configDir).toBe(folder);
    expect(c.session(id).configDir).toBe(folder);
    expect(c.calls().find((x) => x.args[0] === "--bg").dir).toBe(folder);
    expect(c.cli(["stop", id]).status).toBe(0);
  });
});
