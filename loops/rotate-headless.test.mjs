// Rotation brings every session back in the background (offload-runner-0): rotate-into.sh
// stops the old session and starts its successor with `claude --bg` (session.sh --headless),
// against test-support/rotate-fixture.mjs's throwaway repo and its stub claude, whose `--bg`,
// `agents --json` and `stop` are Claude Code's background sessions as the spike saw them
// (`risa research show self-recovery-4-spike`). No tab backend is present: a stand-in
// osascript and tmux on the PATH mark any call, and none may come. A backlog session's, a
// planner's and the inbox's whole rotation are rotate-self*.test.mjs's; each successor's prompt is
// `prompt.sh`'s.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { standIn } from "./test-support/stand-in.ts";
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

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

/** A sleeping process of the test's: an old background session's pid. */
const sleeper = () => standIn().pid;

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

describe("a backlog session's rotation", () => {
  it("stops the old session by its program's own stop, then starts the successor; a start that fails keeps the brief, naming it, and clears rotating", () => {
    const { pid, bgId } = backgroundSession("backlog-lab", {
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
    expect(
      calls()
        .filter((a) => a[0] !== "agents")
        .map((a) => a.slice(0, a[0] === "stop" ? 2 : 1)),
    ).toEqual([["stop", bgId], ["--bg"]]);
    expect(launches()[0]).not.toContain("--resume");
    expect(r.stderr).toMatch(/the headless start of backlog-lab failed \(.*Workspace not trusted/);
    expect(r.stderr).toContain(`its brief is kept at ${brief}`);
    expect(readFileSync(brief, "utf8")).toContain("the lab's notes");
    expect(record("backlog-lab")).not.toHaveProperty("rotating");
    expect(existsSync(tabCalls())).toBe(false);
  });
});

describe("an orchestrator's rotation", () => {
  it("stops a background one by its program's own stop; when the headless start fails, clears rotating and says how to start it again", () => {
    const { pid, bgId } = backgroundSession("prd-w", { kind: "prd", topic: "w", model: "opus", dir: wt });
    const r = into("prd-w", pid, [], { STUB_BG: "fail" }, wt);
    expect(r.status).toBe(1);
    expect(calls().find((a) => a[0] === "stop")).toEqual(["stop", bgId]);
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
    expect(record("prd-w")).toMatchObject({ auto: true });
    expect(launches()).toHaveLength(1);
    const launch = launches()[0] ?? [];
    expect(launch[launch.indexOf("--name") + 1]).toBe(shown("prd-w", "prd", "prd-w"));
    const prompt = launch.find((a) => a.length > 200) ?? "";
    expect(prompt).toContain("**You're taking over after an interruption:**");
    expect(prompt).toContain("**Landing mode: run everything through.**");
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
