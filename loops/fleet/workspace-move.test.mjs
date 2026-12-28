// The move's steps and the runner (fleet-workspace slice 2): a temp home with one checkout
// (acme, at src/acme-co) holding two worktrees under .loops/ and one beside it, fictional
// session, job and ports records naming its old path, and acme-console beside it, unmoved.
import { adapterFor } from "../providers/door.ts";
import { SESSION_STATE } from "../sessions/facts-paths.ts";
import { renameTranscripts } from "../landing/run-log.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadMachineConfig } from "../config/machine.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { journalPath, migratePlan, readJournal, runSteps } from "./workspace-steps.ts";

/** The run log's rename, as landing's front hands it in. */
const renameInRunLog = (loops, moved) => renameTranscripts(runLogIn({}, loops), moved);

/** git ARGS in DIR; fails the test unless it exits 0. Returns its output. */
function git(/** @type {string} */ dir, /** @type {string[]} */ args) {
  const r = runGroup(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      limit: 30,
      encoding: "utf8",
    },
  );
  expect(r.status, String(r.stderr)).toBe(0);
  return String(r.stdout);
}

const write = (/** @type {string} */ file, /** @type {unknown} */ value) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};

function fixture() {
  const h = realpathSync(testTempDir("workspace-move-"));
  const from = join(h, "src", "acme-co");
  const neighbour = join(h, "src", "acme-console");
  mkdirSync(from, { recursive: true });
  mkdirSync(neighbour, { recursive: true });
  git(from, ["init", "-q"]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  write(join(from, "risa.json"), { ...config, name: "acme" });
  write(join(from, ".gitignore"), ".loops/\n");
  write(join(from, "data.json"), { checkout: from });
  git(from, ["add", "-A"]);
  git(from, ["commit", "-q", "-m", "init"]);
  git(from, ["worktree", "add", "-q", "-b", "w1", join(from, ".loops", "acme-1")]);
  git(from, ["worktree", "add", "-q", "-b", "w2", join(from, ".loops", "acme-2")]);
  const beside = join(h, "src", "acme-co-wt");
  git(from, ["worktree", "add", "-q", "-b", "w3", beside]);
  git(from, ["config", "core.hooksPath", join(from, "hooks")]);
  const settings = join(from, ".loops", ".sessions", ".headless", "s1.settings.json");
  write(join(from, ".loops", ".sessions", "s1.json"), {
    dir: join(from, ".loops", "acme-1"),
    command: `cd '${from}' && claude --settings "${settings}"`,
    settingsFile: settings,
    neighbour,
    at: `${from}:12`,
  });
  write(settings, { hooks: { cwd: from } });
  write(join(from, ".loops", ".jobs", "j1.json"), { cwd: join(from, ".loops", "acme-2"), checkout: from });
  write(join(from, ".loops", ".jobs", "j1.log"), `ran in ${from}\n`);
  write(join(from, ".loops", ".heartbeat", "backlog", "session.json"), { cwd: from });
  write(join(from, ".loops", ".services", "ports.json"), {
    web: { [from]: 3000, [join(from, ".loops", "acme-1")]: 3001, [neighbour]: 3002 },
  });
  const machineFile = join(h, ".risa", "machine.json");
  write(machineFile, {
    hub: { url: "https://hub.example.test" },
    repos: [{ path: from, work: true, claudeConfigDir: join(h, ".claude-work") }],
  });
  const servicesFile = join(h, ".risa", "services.json");
  write(servicesFile, {
    version: 1,
    repos: [
      { path: from, services: { web: { run: "serve" } } },
      { path: neighbour, services: {} },
    ],
  });
  const env = { HOME: h, RISA_MACHINE_CONFIG: machineFile, RISA_SERVICES_CONFIG: servicesFile };
  const plan = () => migratePlan({ machine: loadMachineConfig({ env }), env });
  const to = join(h, "git", "risa-fleet", "acme");
  return { h, from, to, beside, neighbour, machineFile, servicesFile, env, plan };
}

/** Run every step of a fresh plan; the log lines. */
function run(/** @type {ReturnType<typeof fixture>} */ f, /** @type {string | undefined} */ stopAfter) {
  /** @type {string[]} */
  const log = [];
  runSteps(f.plan(), {
    env: f.env,
    stopAfter,
    sessionState: SESSION_STATE,
    renameInRunLog,
    log: (l) => log.push(l),
  });
  // The fleet folder's CLAUDE.md is the command's (no writeDoc here): its step does nothing.
  return log.filter((l) => !l.startsWith("doc:"));
}

/** What the move leaves, with the temp home's path as <h>. */
function endState(/** @type {ReturnType<typeof fixture>} */ f) {
  const read = (/** @type {string} */ p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
  const at = existsSync(f.to) ? f.to : f.from;
  const state = {
    fromThere: existsSync(f.from),
    worktrees: git(at, ["worktree", "list", "--porcelain"])
      .split("\n")
      .filter((l) => l.startsWith("worktree ")),
    hooks: git(at, ["config", "--get", "core.hooksPath"]),
    files: [
      join(".loops", ".sessions", "s1.json"),
      join(".loops", ".sessions", ".headless", "s1.settings.json"),
      join(".loops", ".jobs", "j1.json"),
      join(".loops", ".jobs", "j1.log"),
      join(".loops", ".heartbeat", "backlog", "session.json"),
      join(".loops", ".services", "ports.json"),
    ].map((p) => read(join(at, p))),
    configs: [read(f.machineFile), read(f.servicesFile)],
  };
  return JSON.parse(JSON.stringify(state).replaceAll(f.h, "<h>"));
}

describe("the move", () => {
  it("moves the checkout, repairs its worktrees and hooks path, and rewrites its records and the configs", () => {
    const f = fixture();
    const log = run(f);
    expect(log.every((l) => l.endsWith(": did"))).toBe(true);
    expect(existsSync(f.from)).toBe(false);
    const list = git(f.to, ["worktree", "list", "--porcelain"]);
    for (const wt of [join(f.to, ".loops", "acme-1"), join(f.to, ".loops", "acme-2"), f.beside])
      expect(list).toContain(`worktree ${wt}\n`);
    expect(list).not.toMatch(new RegExp(`${f.from}[/\\n]`));
    for (const wt of [join(f.to, ".loops", "acme-1"), f.beside])
      expect(git(wt, ["status", "--porcelain"])).toBe("");
    expect(git(f.to, ["config", "--get", "core.hooksPath"]).trim()).toBe(join(f.to, "hooks"));

    const loops = join(f.to, ".loops");
    const json = (/** @type {string} */ p) => JSON.parse(readFileSync(join(loops, p), "utf8"));
    const settings = join(loops, ".sessions", ".headless", "s1.settings.json");
    expect(json(join(".sessions", "s1.json"))).toEqual({
      dir: join(loops, "acme-1"),
      command: `cd '${f.to}' && claude --settings "${settings}"`,
      settingsFile: settings,
      neighbour: f.neighbour,
      at: `${f.to}:12`,
    });
    expect(json(join(".sessions", ".headless", "s1.settings.json"))).toEqual({ hooks: { cwd: f.to } });
    expect(json(join(".jobs", "j1.json"))).toEqual({ cwd: join(loops, "acme-2"), checkout: f.to });
    expect(readFileSync(join(loops, ".jobs", "j1.log"), "utf8")).toBe(`ran in ${f.from}\n`);
    expect(json(join(".heartbeat", "backlog", "session.json"))).toEqual({ cwd: f.to });
    expect(json(join(".services", "ports.json"))).toEqual({
      web: { [f.to]: 3000, [join(loops, "acme-1")]: 3001, [f.neighbour]: 3002 },
    });

    // A tracked file in a worktree naming the old path is left as it was.
    const tracked = join(loops, "acme-1", "data.json");
    expect(readFileSync(tracked, "utf8")).toBe(`${JSON.stringify({ checkout: f.from }, null, 2)}\n`);

    expect(JSON.parse(readFileSync(f.machineFile, "utf8"))).toEqual({
      hub: { url: "https://hub.example.test" },
      repos: [{ path: f.to, work: true, claudeConfigDir: join(f.h, ".claude-work") }],
    });
    expect(JSON.parse(readFileSync(f.servicesFile, "utf8"))).toEqual({
      version: 1,
      repos: [
        { path: f.to, services: { web: { run: "serve" } } },
        { path: f.neighbour, services: {} },
      ],
    });
  });

  it("finishes a run stopped after any step, doing no step's work twice", () => {
    const whole = fixture();
    const ids = whole
      .plan()
      .steps.map((s) => s.id)
      .filter((id) => id !== "doc");
    expect(ids).toEqual(["move:acme", "worktrees:acme", "state:acme", "config:machine", "config:services"]);
    run(whole);
    const expected = endState(whole);
    for (const [i, id] of ids.entries()) {
      const f = fixture();
      expect(run(f, id)).toHaveLength(i + 1);
      const second = run(f);
      expect(second).toEqual(ids.map((s, j) => `${s}: ${j <= i ? "done" : "did"}`));
      expect(endState(f)).toEqual(expected);
    }
  });

  it("changes nothing on a second run after a full one", () => {
    const f = fixture();
    run(f);
    const after = endState(f);
    expect(run(f).every((l) => l.endsWith(": done"))).toBe(true);
    expect(endState(f)).toEqual(after);
    // With the journal gone, the plan from the machine config finds nothing to move.
    rmSync(journalPath(f.env));
    expect(f.plan().steps).toEqual([]);
  });

  it("drops a journal that records a run that did nothing", () => {
    const f = fixture();
    run(f, "move:acme");
    // Put the checkout back: the journal now records nothing done.
    renameSync(f.to, f.from);
    expect(f.plan().journal).toBeUndefined();
    expect(existsSync(journalPath(f.env))).toBe(false);
  });

  it("throws at a move whose destination exists, runs nothing after it and keeps the journal", () => {
    const f = fixture();
    mkdirSync(f.to, { recursive: true });
    /** @type {string[]} */
    const log = [];
    expect(() =>
      runSteps(f.plan(), {
        env: f.env,
        sessionState: SESSION_STATE,
        renameInRunLog,
        log: (l) => log.push(l),
      }),
    ).toThrow(/move:acme/);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^move:acme: failed: /);
    expect(existsSync(f.from)).toBe(true);
    expect(readJournal(f.env)?.repos).toEqual([{ name: "acme", from: f.from, to: f.to }]);
  });
});

describe("a session's run file", () => {
  it("names its transcript and its earlier ones where they are after the move", () => {
    const f = fixture();
    const { wrote } = adapterFor(null);
    const logs = join(f.h, ".claude", "projects", wrote.folderName(f.from));
    const talks = ["now", "before"].map((name) => join(logs, `${name}.jsonl`));
    for (const talk of talks) write(talk, "");
    const file = join(".loops", ".chat", "scout", "launch-1.json");
    const [transcript, earlier] = talks;
    write(join(f.from, file), {
      v: 1,
      conversation: "now",
      transcript,
      earlier: [{ conversation: "before", transcript: earlier }],
    });
    run(f);
    const moved = JSON.parse(readFileSync(join(f.to, file), "utf8"));
    for (const at of [moved.transcript, moved.earlier[0].transcript]) {
      expect(talks).not.toContain(at);
      expect(existsSync(at)).toBe(true);
    }
  });
});

describe("the job's label", () => {
  it("is this process's config's from before the first step, though the move takes the config's folder away", () => {
    const f = fixture();
    const calls = join(f.h, "launchctl.log");
    const launchctl = join(f.h, "launchctl");
    // Loaded until a bootout: the unload step, then the load at the end, each name the job.
    write(
      launchctl,
      `#!/bin/sh\necho "$*" >> "${calls}"\n[ "$1" != print ] || [ ! -f "${calls}.out" ] || exit 1\n[ "$1" != bootout ] || touch "${calls}.out"\n`,
    );
    chmodSync(launchctl, 0o755);
    write(join(f.h, "agents", "com.acme.prd-watchdog.plist"), "<plist/>");
    const code = `import(${JSON.stringify(join(import.meta.dirname, "workspace-steps.ts"))}).then((m) => {
      const job = { installed: true, loaded: true, main: null, tool: null };
      const plan = m.migratePlan({ machine: { repos: [{ path: ${JSON.stringify(f.from)} }] }, autostart: () => job });
      m.runSteps(plan, { sessionState: { folders: [], transcriptsIn: () => [] }, renameInRunLog: () => 0, autostart: () => job, log: (l) => console.log(l) });
    });`;
    const env = {
      ...process.env,
      ...f.env,
      RISA_CONFIG: join(f.from, "risa.json"),
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: join(f.h, "agents"),
      RISA_LAUNCHCTL: launchctl,
    };
    const r = runGroup(process.execPath, ["-e", code], { cwd: f.h, env, encoding: "utf8", limit: 60 });
    expect(r.status, String(r.stderr)).toBe(0);
    expect(existsSync(join(f.from, "risa.json"))).toBe(false);
    expect(String(r.stdout)).toContain("autostart: did");
    expect(readFileSync(calls, "utf8").trim().split("\n").at(-1)).toContain("com.acme.prd-watchdog.plist");
  });
});
