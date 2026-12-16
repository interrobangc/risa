// Rotation brings every session back in the background (offload-runner-0): rotate-into.sh
// stops the old session and starts its successor with `claude --bg` (session.sh --headless),
// against test-support/rotate-fixture.mjs's throwaway repo and its stub claude, whose `--bg`,
// `agents --json` and `stop` are Claude Code's background sessions as the spike saw them
// (`risa research show self-recovery-4-spike`). No tab backend is present: a stand-in
// osascript and tmux on the PATH mark any call, and none may come. Each successor's prompt is
// `prompt.sh`'s.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import {
  root,
  main,
  loops,
  sessions,
  state,
  env,
  wt,
  scripts,
  record,
  shown,
  useRotateRepo,
  liveSession,
  run,
  until,
} from "./test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

/** @type {import("node:child_process").ChildProcess[]} */
const sleepers = [];
/** A sleeping process of the test's: an old background session's pid. */
const sleeper = () => {
  const p = spawn("sleep", ["600"], { stdio: "ignore" });
  sleepers.push(p);
  return /** @type {number} */ (p.pid);
};
afterAll(() => {
  for (const p of sleepers) p.kill();
});

let noTabs = /** @type {Record<string, string>} */ ({});
const tabCalls = () => join(root, "tab-calls");
beforeAll(() => {
  // osascript and tmux that only say they were called: a rotation must reach neither.
  const bin = join(root, "no-tab-bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["osascript", "tmux"]) {
    writeFileSync(join(bin, tool), `#!/usr/bin/env bash\necho ${tool} >> ${tabCalls()}\nexit 1\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  noTabs = { PATH: `${bin}:${env.PATH}`, TMUX: "" };
});

/** The stub's calls, each its argv. */
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => /** @type {string[]} */ (JSON.parse(l)))
    : [];
/** The `--bg` launches' argv. */
const launches = () => calls().filter((a) => a[0] === "--bg");

/**
 * A live background session NAME of KIND: a sleeper as its pid, the stub's row for it and its
 * record; its bgId.
 */
const backgroundSession = (
  /** @type {string} */ name,
  /** @type {Record<string, unknown>} */ fields,
  bgId = "0b5e1d2c",
) => {
  const pid = sleeper();
  const sessionId = `${bgId}-4a3f-4e6d-8c7b-9a1f2e3d4c5b`;
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "rows.json"),
    JSON.stringify([{ pid, id: bgId, kind: "background", sessionId, status: "idle", state: "waiting" }]),
  );
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, `${name}.json`),
    JSON.stringify({
      pid,
      started: new Date().toISOString(),
      headless: "true",
      sessionId,
      bgId,
      settingsFile: join(sessions, `.headless/${name}.settings.json`),
      ...fields,
    }),
  );
  return { pid, bgId };
};

/** rotate-into.sh NAME PID ARGS…, as rotate starts it, from CWD. */
const into = (
  /** @type {string} */ name,
  /** @type {number} */ pid,
  /** @type {string[]} */ args = [],
  extra = {},
  cwd = main,
) =>
  spawnSync("bash", [scripts("sessions/rotate-into.sh"), name, String(pid), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, ...noTabs, RISA_ROTATE_WAIT: "3", ...extra },
  });

/** The prompt of a launch: the arg after --remote-control's name, to the launch's own flags. */
const promptOf = (/** @type {string[]} */ launch) => launch.find((a) => a.length > 200) ?? "";

describe("a backlog session's rotation", () => {
  it("stops the old session, then starts the successor headless with its brief, the brief then gone", () => {
    const { pid, bgId } = backgroundSession("backlog", {
      kind: "backlog",
      model: "sonnet",
      remote: "backlog",
      dir: main,
    });
    const brief = join(root, "backlog-brief.md");
    writeFileSync(brief, "Brief: the wave of RISA-9001 waits on its CI run.\n");
    const r = into("backlog", pid, ["--brief", brief]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("backlog rotated into a fresh headless session.");
    const log = calls();
    const stop = log.findIndex((a) => a[0] === "stop");
    const bg = log.findIndex((a) => a[0] === "--bg");
    expect(log[stop]).toEqual(["stop", bgId]);
    expect(bg).toBeGreaterThan(stop);
    const launch = log[bg] ?? [];
    expect(launch).not.toContain("--resume");
    expect(launch).toContain("--settings");
    expect(launch.slice(launch.indexOf("--model"), launch.indexOf("--model") + 2)).toEqual([
      "--model",
      "sonnet",
    ]);
    expect(promptOf(launch)).toContain("Brief: the wave of RISA-9001 waits on its CI run.");
    expect(existsSync(brief)).toBe(false);
    const rec = record("backlog");
    expect(rec).toMatchObject({ kind: "backlog", headless: "true", model: "sonnet" });
    expect(rec.pid).not.toBe(pid);
    expect(rec.sessionId).toBe(launch[launch.indexOf("--session-id") + 1]);
    expect(rec).not.toHaveProperty("rotating");
    expect(existsSync(tabCalls())).toBe(false);
  });

  it("keeps the brief, naming it, and clears rotating when the headless start fails", () => {
    const { pid } = backgroundSession("backlog-lab", {
      kind: "backlog",
      model: "sonnet",
      remote: "backlog-lab",
      dir: main,
    });
    // Where rotate --self writes it: session.sh drops this path before its launch.
    mkdirSync(join(loops, ".briefs"), { recursive: true });
    const brief = join(loops, ".briefs", "backlog-lab.md");
    writeFileSync(brief, "Brief: the lab's notes are in its store.\n");
    const r = into("backlog-lab", pid, ["--brief", brief], { STUB_BG: "fail" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/the headless start of backlog-lab failed \(.*Workspace not trusted/);
    expect(r.stderr).toContain(`its brief is kept at ${brief}`);
    expect(readFileSync(brief, "utf8")).toContain("the lab's notes");
    expect(record("backlog-lab")).not.toHaveProperty("rotating");
    expect(existsSync(tabCalls())).toBe(false);
  });
});

describe("the inbox session's rotation", () => {
  it("starts the successor headless in its own folder with the inbox prompt", () => {
    const dir = join(root, "inbox-home");
    mkdirSync(dir, { recursive: true });
    const { pid } = backgroundSession("inbox", { kind: "inbox", remote: "inbox", dir });
    const r = into("inbox", pid);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const launch = launches()[0] ?? [];
    expect(launch).toContain("--remote-control");
    expect(record("inbox")).toMatchObject({ kind: "inbox", headless: "true", dir });
    expect(record("inbox").pid).not.toBe(pid);
    expect(existsSync(tabCalls())).toBe(false);
  });
});

describe("an orchestrator's rotation", () => {
  it("stops a background orchestrator, then starts a fresh one headless with the resume prompt", () => {
    const { pid, bgId } = backgroundSession("prd-w", {
      kind: "prd",
      topic: "w",
      auto: true,
      managed: true,
      model: "opus",
      remote: "prd-w",
      dir: wt,
    });
    const r = into("prd-w", pid, [], {}, wt);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`Rotating prd-w: ending pid ${pid}`);
    expect(r.stdout).toContain("prd-w rotated into a fresh headless session.");
    expect(calls().find((a) => a[0] === "stop")).toEqual(["stop", bgId]);
    const launch = launches()[0] ?? [];
    expect(launch.slice(1, 3)).toEqual(["--name", shown("prd-w", "prd", "prd-w")]);
    expect(launch).not.toContain("--continue");
    const prompt = promptOf(launch);
    expect(prompt).toContain("**You're taking over after an interruption**");
    expect(prompt).toContain("**Landing mode: run everything through.**");
    expect(record("prd-w")).toMatchObject({ headless: "true", managed: true, auto: true, model: "opus" });
    expect(record("prd-w")).not.toHaveProperty("rotating");
  });

  it("clears rotating and says how to start it again when the headless start fails", () => {
    const { pid } = backgroundSession("prd-w", { kind: "prd", topic: "w", model: "opus", dir: wt });
    const r = into("prd-w", pid, [], { STUB_BG: "fail" }, wt);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /the headless start of prd-w failed \(.*\); pid \d+ was ended: .* open w starts it fresh/,
    );
    expect(record("prd-w")).not.toHaveProperty("rotating");
    expect(existsSync(tabCalls())).toBe(false);
  });

  it("`rotate <topic>` starts rotate-into itself, detached: the old session ends and a background one starts", async () => {
    const { s, pid } = await liveSession({ auto: true });
    const runLog = join(root, "rotate-run-log.jsonl");
    const r = run("commands/cli.ts", ["rotate", "w"], { ...noTabs, RISA_RUN_LOG: runLog });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`Started rotate-into for prd-w in the background`);
    await until(() => {
      try {
        return record("prd-w").headless === "true";
      } catch {
        return false;
      }
    }, 20_000);
    expect((await s.done).code).toBe(143);
    expect(record("prd-w").pid).not.toBe(pid);
    expect(launches()).toHaveLength(1);
    const outcomes = readFileSync(runLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "rotate")
      .map((e) => e.outcome);
    expect(outcomes).toEqual(["opened"]);
    expect(existsSync(tabCalls())).toBe(false);
  });
});
