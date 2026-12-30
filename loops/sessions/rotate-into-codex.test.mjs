// ./rotate-into.sh with a Codex planner: its brief and its model, against
// test-support/rotate-fixture.mjs's throwaway repo and the fake Codex app-server.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive } from "../test-support/test-temp.mjs";
import { endCodexRuns } from "../test-support/codex-runs.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import {
  git,
  loops,
  main,
  root,
  env,
  scripts,
  record,
  run,
  waitSecs,
  useRotateRepo,
} from "../test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

// RISA-4043: a Codex planner's brief was deleted as it was read, so a Codex start that failed
// (exit 1) lost it.
describe("a Codex planner's brief", () => {
  // The fake app-server (test-support/fake-codex-app-server.ts) as `codex`, a record file a run
  // (<state>/codex-<pid>.jsonl). Its cues: an interrupted turn ends at once; under FAIL_CUES it exits
  // at initialize, as a failed start does.
  const cueFile = (/** @type {string} */ name, /** @type {object} */ cue) => {
    const file = join(root, name);
    writeFileSync(file, JSON.stringify(cue) + "\n");
    return file;
  };
  /** The app-server runs: each its file, argv, pid, driver's pid (ppid) and thread's model. */
  const runs = () =>
    readdirSync(fakeState).map((f) => {
      const got = fakeRecord(join(fakeState, f));
      return {
        file: f,
        ...got.find((m) => m.argv),
        model: got.find((m) => m.method === "thread/start")?.params.model,
      };
    });
  /** @type {string} */ let planDir;
  /** @type {string} */ let fakeState;
  /** @type {Record<string, string>} */ let cxEnv;

  beforeAll(() => {
    planDir = join(loops, "plan-w");
    git(main, "worktree", "add", "-q", "-b", "plan/w", planDir, "dev");
    // The settings files a headless start reads (the fixture copies only scripts).
    const here = new URL("..", import.meta.url).pathname;
    const settings = readdirSync(here).filter((f) => f.endsWith(".json"));
    for (const f of settings) copyFileSync(join(here, f), scripts(f));
    const bins = join(root, "brief-codex-bin");
    mkdirSync(bins, { recursive: true });
    codexShim(bins);
    fakeState = join(root, "brief-codex-state");
    mkdirSync(fakeState, { recursive: true });
    const machine = join(root, "machine-brief-codex.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [{ path: main }],
        agents: { "topic-planner": { cli: "codex", model: "gpt-plan" } },
      }),
    );
    cxEnv = {
      PATH: `${bins}:${env.PATH}`,
      FAKE_CODEX_RECORD: join(fakeState, "codex-%p.jsonl"),
      FAKE_CODEX_SCRIPT: cueFile("brief-codex-cues.jsonl", {
        on: "turn/interrupt",
        send: [
          {
            method: "turn/completed",
            params: { threadId: "", turn: { id: "turn-1", status: "interrupted" } },
          },
        ],
      }),
      RISA_MACHINE_CONFIG: machine,
      RISA_HEADLESS_WAIT: waitSecs(5),
      RISA_ROTATE_WAIT: waitSecs(5),
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSION_NAME: "",
      RISA_SESSION_ID: "",
      RISA_SESSION_PID: "",
      RISA_CONTEXT_HOOK: "",
      RISA_AGENT_CLI: "",
      CLAUDE_CONFIG_DIR: "",
      RISA_MAIN: "",
    };
  });
  afterEach(async () => {
    const all = runs();
    await endCodexRuns(
      all.map((one) => one.ppid),
      loops,
    );
    for (const one of all) rmSync(join(fakeState, one.file), { force: true });
  });
  afterAll(() => {
    git(main, "worktree", "remove", "--force", planDir);
    git(main, "branch", "-D", "plan/w");
  });

  /** A live Codex planner plan-w on MODEL (null: none named) and a brief for its successor. */
  const rotation = (/** @type {string | null} */ model = "gpt-old") => {
    const r = run(
      "sessions/session.sh",
      [
        "plan-w",
        "--kind",
        "plan",
        "--topic",
        "w",
        "--headless",
        "--cli",
        "codex",
        "--",
        ...(model ? ["--model", model] : []),
        "p",
      ],
      cxEnv,
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    const old = record("plan-w").pid;
    expect(alive(old)).toBe(true);
    const brief = join(root, "brief-plan-w.md");
    writeFileSync(brief, "Slice 3's rows are half cut: finish them.\n");
    return { old, brief };
  };

  it("keeps the brief, naming its path, when the Codex start fails", () => {
    const { old, brief } = rotation();
    const r = run(
      "sessions/rotate-into.sh",
      ["plan-w", String(old), "--brief", brief],
      { ...cxEnv, FAKE_CODEX_SCRIPT: cueFile("brief-codex-fail.jsonl", { on: "initialize", exit: 1 }) },
      planDir,
    );
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stderr).toContain(`its brief is kept at ${brief}`);
    expect(readFileSync(brief, "utf8")).toContain("Slice 3's rows are half cut");
  });

  it("rotates a backlog session whose record is on Codex onto Codex again, on its recorded model", () => {
    const words = ["--kind", "backlog", "--role", "researcher", "--headless", "--cli", "codex"];
    const started = run(
      "sessions/session.sh",
      ["backlog-tides", ...words, "--", "--model", "gpt-old", "p"],
      cxEnv,
      main,
    );
    expect(started.status, started.stdout + started.stderr).toBe(0);
    const old = record("backlog-tides").pid;
    const before = new Set(readdirSync(fakeState));
    const r = run("sessions/rotate-into.sh", ["backlog-tides", String(old)], cxEnv, main);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(record("backlog-tides")).toMatchObject({ cli: "codex", kind: "backlog" });
    const fresh = runs().filter((f) => !before.has(f.file));
    expect(fresh).toHaveLength(1);
    expect(fresh[0].model).toBe("gpt-old");
  });

  // RISA-4044: a Codex rotation with no model handed Codex `--model opus`, a Claude model it
  // can't run. A Claude rotation with none still passes opus: rotate-into.sh's first case.
  // Three rotations in one case: the limit of codex-reopen.test.mjs's.
  describe("its model (RISA-4044)", { timeout: scaledWait(60_000) }, () => {
    /** A machine whose planner role is Claude's: the Codex model is only the record's. */
    let plain = "";
    beforeAll(() => {
      plain = join(root, "machine-codex-plain.json");
      writeFileSync(plain, JSON.stringify({ repos: [{ path: main }] }));
    });
    /** The app-server run the rotation of OLD started. */
    const rotatedRun = (/** @type {number} */ old, /** @type {string[]} */ ...args) => {
      const before = new Set(readdirSync(fakeState));
      const r = run(
        "sessions/rotate-into.sh",
        ["plan-w", String(old), ...args],
        { ...cxEnv, RISA_MACHINE_CONFIG: plain },
        planDir,
      );
      expect(r.status, r.stdout + r.stderr).toBe(0);
      const fresh = runs().filter((f) => !before.has(f.file));
      expect(fresh).toHaveLength(1);
      return fresh[0];
    };

    it("starts with no model when neither the role nor the record names one, passes the record's when it does, its brief then deleted, and goes over to the program of a model named, the old session ended by its own", () => {
      const { old, brief } = rotation(null);
      expect(record("plan-w").model ?? "").toBe("");
      const fresh = rotatedRun(old);
      expect(fresh.argv.slice(0, 2)).toEqual(["--dangerously-bypass-hook-trust", "app-server"]);
      expect(fresh.model).toBeNull();

      const second = record("plan-w");
      expect(second.pid).not.toBe(old);
      writeFileSync(join(loops, ".sessions/plan-w.json"), JSON.stringify({ ...second, model: "gpt-old" }));
      expect(rotatedRun(second.pid, "--brief", brief).model).toBe("gpt-old");
      expect(existsSync(brief)).toBe(false);

      // The machine's own model for the role is Codex's: the one named wins over it.
      const third = record("plan-w").pid;
      expect(third).not.toBe(second.pid);
      expect(alive(third)).toBe(true);
      const before = runs().length;
      const args = ["plan-w", String(third), "--model", "sonnet"];
      const r = run("sessions/rotate-into.sh", args, { ...cxEnv, STUB_NAME: "plan-w" }, planDir);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(alive(third)).toBe(false);
      expect(runs()).toHaveLength(before);
      const claude = record("plan-w");
      expect(claude).toMatchObject({ kind: "plan", model: "sonnet", modelBy: "asked" });
      expect(claude.cli).toBeUndefined();
    });
  });
});
