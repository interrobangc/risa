// session.sh --plain: the args after -- are the whole command, run as the recorded
// session with nothing of claude's added, and ended by the job stop's path. Against a
// throwaway repo, a stub claude and a fake command that records its argv.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stopSide } from "../dispatch/job-agent.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const SESSION = join(ROOT, "loops/sessions/session.sh");
// Records its argv (NUL-separated) and pid; with HOLD set it stays, as an exec'd sleep would.
const FAKE = `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$STUB_STATE/$(basename "$0").args"
env > "$STUB_STATE/$(basename "$0").env"
echo $$ > "$STUB_STATE/$(basename "$0").pid"
while [[ -n \${HOLD:-} ]]; do sleep 0.1; done
`;

let project, state, fake, sessions, env;

beforeEach(() => {
  const root = realpathSync(testTempDir("session-plain-"));
  project = join(root, "project");
  state = join(root, "state");
  sessions = join(project, ".loops/.sessions");
  fake = join(root, "fake-agent");
  const claude = join(root, "claude-stub");
  const machine = join(root, "machine.json");
  mkdirSync(state);
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(project, "risa.json"), JSON.stringify({ ...config, name: "project" }));
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: join(root, "acct") }] }));
  for (const f of [fake, claude]) {
    writeFileSync(f, FAKE);
    chmodSync(f, 0o755);
  }
  env = {
    ...process.env,
    HOME: root,
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: claude,
    RISA_SESSIONS_DIR: sessions,
    RISA_TMP_ROOT: join(root, "tmp"),
    STUB_STATE: state,
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN"]) delete env[k];
});

const argsOf = (/** @type {string} */ bin) =>
  readFileSync(join(state, `${bin}.args`), "utf8")
    .split("\0")
    .slice(0, -1);
const record = () => JSON.parse(readFileSync(join(sessions, "side-x.json"), "utf8"));
const run = (/** @type {string[]} */ args) =>
  runGroup("bash", [SESSION, "side-x", "--kind", "side", ...args], { cwd: project, encoding: "utf8", env });

describe("session.sh --plain", () => {
  it("runs the command with exactly its args as the recorded pid, and the job stop's path ends it", async () => {
    const child = spawnGroup("bash", [SESSION, "side-x", "--kind", "side", "--plain", "--", fake, "a", "b"], {
      cwd: project,
      env: { ...env, HOLD: "1" },
      stdio: "ignore",
    });
    const exited = new Promise((done) => child.on("exit", done));
    const pidFile = join(state, "fake-agent.pid");
    await vi.waitFor(() => expect(existsSync(pidFile) && readFileSync(pidFile, "utf8")).toMatch(/^\d+\n$/), {
      timeout: scaledWait(30_000),
      interval: 50,
    });
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(argsOf("fake-agent")).toEqual(["a", "b"]);
    expect(record()).toMatchObject({ pid, kind: "side", dir: project, plain: true });
    expect(alive(pid)).toBe(true);

    stopSide({ session: "side-x", cwd: project }, env);
    expect(alive(pid)).toBe(false);
    await exited;
    expect(record().ended).toBeTruthy();
  });

  it("leaves args that look like claude's alone, and gives the command no claude hook", () => {
    const given = ["--model", "m-1", "--remote-control", "x", "--resume", "two words"];
    const r = run(["--plain", "--", fake, ...given]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(argsOf("fake-agent")).toEqual(given);
    expect(record()).toMatchObject({ exit: 0 });
    expect(record().model).toBeUndefined();
    expect(record().remote).toBeUndefined();
    const seen = readFileSync(join(state, "fake-agent.env"), "utf8");
    expect(seen).toMatch(/^RISA_SESSION_NAME=side-x$/m);
    expect(seen).not.toMatch(/^RISA_CONTEXT_HOOK=/m);
  });

  it("without it, claude still gets its permission mode and agents, and a plain record's mark goes", () => {
    expect(run(["--plain", "--", fake]).status).toBe(0);
    expect(record().plain).toBe(true);
    const r = run(["--", "a prompt"]);
    expect(r.status).toBe(0);
    expect(argsOf("claude-stub")).toEqual(
      expect.arrayContaining(["--permission-mode", "--agents", "a prompt"]),
    );
    expect(record().plain).toBeUndefined();
  });

  it("refuses --headless, naming why, and a missing command, starting nothing", () => {
    const r = run(["--plain", "--headless", "--", fake, "a"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--plain.*--headless.*background launch/);
    expect(run(["--plain", "--"]).status).toBe(1);
    expect(existsSync(join(state, "fake-agent.args"))).toBe(false);
    expect(existsSync(join(sessions, "side-x.json"))).toBe(false);
  });
});
