// The coordinator's session kind (agent-roles slice 2): session.sh records a session
// named `coordinator` (or given --kind coordinator) as kind `coordinator`, with the
// backlog session's settings (the context hook) and the dropped load its own role's
// `roles.coordinator.session.keep` leaves; the opener builds its line, always fresh in
// the main checkout under the Remote Control name `coordinator (<project>)`, on opus.
// Against a throwaway repo with these scripts copied in, a stub claude that writes
// down its args and environment, and a throwaway sessions folder.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { chooseMainCommand, chooseMainFor } from "./sessions/open-session.ts";
import { writeRecord } from "./sessions/sessions.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const SCRIPT_ROOTS = [
  "loops/config/config.ts",
  "loops/sessions/sessions.ts",
  "loops/config/host.ts",
  "loops/shared/is-main.mjs",
  "loops/sessions/captain.ts",
  "loops/prompts/flavor-line.ts",
  "loops/sessions/session-names.ts",
  "loops/config/machine.ts",
  "loops/sessions/headless.ts",
];
const SCRIPT_EXTRA = ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"];
const STUB = `#!/usr/bin/env bash
echo run >> "$STUB_STATE/runs"
printf '%s\\n' "$@" > "$STUB_STATE/args"
env > "$STUB_STATE/env"
`;

// The background launch's stub claude (RISA-4083): `--bg` counts a run in $STUB_STATE/runs and
// lists a row for the daemon, its pid $STUB_PID (a live process of the test's); `agents --json`
// gives the rows.
const BG_STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2), rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  fs.appendFileSync(path.join(S, "runs"), "run\\n");
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
}
`;

let root, project, state, env, config;

/** The project's risa.json: the fixture's, named harbor, with EXTRA's keys over it. */
const writeConfig = (/** @type {Record<string, any>} */ extra = {}) =>
  writeFileSync(join(project, "risa.json"), JSON.stringify({ ...config, name: "harbor", ...extra }, null, 2));

beforeAll(() => {
  root = realpathSync(tempDir("coordinator-session-test-"));
  project = join(root, "project");
  state = join(root, "state");
  mkdirSync(project);
  execFileSync("git", ["init", "-q", "-b", "dev", project]);
  config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeConfig();
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f)))
      copyFileSync(join(FIXTURE_CONFIG, "..", f), join(project, f));
  mkdirSync(join(project, "loops"));
  copyLoops(project, { roots: SCRIPT_ROOTS, extra: SCRIPT_EXTRA });
  cpSync(join(HERE, "prompts"), join(project, "loops/prompts"), { recursive: true });
  // The opener's line renders its prompt with loops/prompt.sh: a stub gives one.
  writeFileSync(join(project, "loops/prompt.sh"), `#!/usr/bin/env bash\necho "the $1 prompt"\n`);
  chmodSync(join(project, "loops/prompt.sh"), 0o755);
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: "/acct/harbor" }] }));
  env = { ...process.env, RISA_MACHINE_CONFIG: machine, RISA_CLAUDE_BIN: stub, STUB_STATE: state };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  rmSync(join(project, ".loops"), { recursive: true, force: true });
  writeConfig();
});

const run = (/** @type {string[]} */ args) =>
  spawnSync("bash", [join(project, "loops/sessions/session.sh"), ...args], {
    cwd: project,
    encoding: "utf8",
    env,
  });
const rec = (/** @type {string} */ name) =>
  JSON.parse(readFileSync(join(project, ".loops/.sessions", `${name}.json`), "utf8"));
const seenEnv = () =>
  Object.fromEntries(
    readFileSync(join(state, "env"), "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
/** The --settings session.sh gave claude, parsed. */
const seenSettings = () => {
  const args = readFileSync(join(state, "args"), "utf8").split("\n");
  expect(args[0]).toBe("--settings");
  return JSON.parse(args[1]);
};

describe("session.sh coordinator", () => {
  it("records kind coordinator given --kind coordinator, with the backlog session's context hook", () => {
    const r = run(["coordinator", "--kind", "coordinator", "--", "--model", "opus", "a prompt"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(rec("coordinator")).toMatchObject({ kind: "coordinator", model: "opus" });
    const seen = seenEnv();
    expect(seen.RISA_CONTEXT_HOOK).toBe(join(project, "loops/sessions/context.ts"));
    expect(seen.RISA_SESSION_NAME).toBe("coordinator");
    expect(seen.CLAUDE_CONFIG_DIR).toBe("/acct/harbor");
  });

  it("types it from the name with no --kind", () => {
    const r = run(["coordinator", "--", "--remote-control", "coordinator (harbor)", "a prompt"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(rec("coordinator")).toMatchObject({ kind: "coordinator", remote: "coordinator (harbor)" });
    const args = readFileSync(join(state, "args"), "utf8").split("\n");
    expect(args[args.indexOf("--remote-control") + 1]).toBe("coordinator (harbor)");
  });

  it("drops the managed sessions' load, less what roles.coordinator.session.keep keeps", () => {
    expect(run(["coordinator", "--", "a prompt"]).status).toBe(0);
    const all = seenSettings();
    expect(all.disableClaudeAiConnectors).toBe(true);
    expect(all.disableBundledSkills).toBe(true);
    writeConfig({ roles: { coordinator: { session: { keep: ["skills"] } } } });
    const r = run(["coordinator", "--", "a prompt"]);
    expect(r.stderr).toBe("");
    const kept = seenSettings();
    expect(kept.disableClaudeAiConnectors).toBe(true);
    expect(kept.disableBundledSkills).toBeUndefined();
    expect(kept.env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS).toBeUndefined();
  });

  it("refuses a kind outside the headless list", () => {
    const r = run(["coordinator", "--kind", "bogus", "--headless", "--", "a prompt"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--kind .*\(bogus\)/);
  });
});

describe("opening the coordinator", () => {
  const wrapper = join("/o", "session.sh");
  const line = (managed = " --managed") =>
    `cd /m && ${wrapper} coordinator --kind coordinator${managed} --alone start --headless -- --model opus --permission-mode auto ` +
    `--remote-control 'coordinator (harbor)' "$(/o/prompt.sh coordinator)"`;

  it("opens fresh in the main checkout as coordinator (<project>) on opus", () => {
    const record = { kind: "coordinator", managed: true, remote: "elsewhere" };
    expect(
      chooseMainCommand({ name: "coordinator", main: "/m", wrapper, record, project: "harbor", env: {} }),
    ).toEqual({
      session: "coordinator",
      kind: "coordinator",
      topic: "",
      mode: "fresh",
      auto: false,
      managed: true,
      headless: true,
      command: line(),
    });
  });

  it("stays on opus whatever model its record says", () => {
    const record = { kind: "coordinator", model: "sonnet" };
    const env = { RISA_TENDER_MODEL: "sonnet" };
    expect(
      chooseMainCommand({ name: "coordinator", main: "/m", wrapper, record, project: "harbor", env }).command,
    ).toBe(line(""));
  });

  it("reads a recorded coordinator and the project's name from the main checkout", () => {
    const sessions = join(root, "sessions");
    rmSync(sessions, { recursive: true, force: true });
    mkdirSync(sessions);
    writeRecord(sessions, "coordinator", { kind: "coordinator", managed: true, model: "sonnet" });
    const choice = chooseMainFor("coordinator", project, sessions);
    expect(choice).toMatchObject({
      session: "coordinator",
      kind: "coordinator",
      mode: "fresh",
      managed: true,
      headless: true,
    });
    expect(choice.command).toMatch(
      /^cd \S+ && \S+\/session\.sh coordinator --kind coordinator --managed --alone start --headless -- --model opus --permission-mode \S+ --remote-control 'coordinator \(harbor\)' "\$\(\S+\/prompt\.sh coordinator\)"$/,
    );
  });
});

describe("a second coordinator start (RISA-2123)", () => {
  /** The opener's line for the coordinator, run as open-session.sh runs a background launch. */
  const start = () => {
    const { command } = chooseMainCommand({
      name: "coordinator",
      main: project,
      wrapper: join(project, "loops/sessions/session.sh"),
      record: { kind: "coordinator", managed: true },
      project: "harbor",
      env: {},
    });
    const bg = join(root, "claude-bg-stub");
    writeFileSync(bg, BG_STUB);
    chmodSync(bg, 0o755);
    rmSync(join(state, "row.json"), { force: true });
    return runGroup("bash", ["-c", command], {
      cwd: project,
      encoding: "utf8",
      env: { ...env, RISA_CLAUDE_BIN: bg, STUB_PID: String(process.pid), RISA_HEADLESS_WAIT: "5" },
    });
  };
  const runs = () =>
    existsSync(join(state, "runs"))
      ? readFileSync(join(state, "runs"), "utf8").split("\n").filter(Boolean).length
      : 0;

  it("exits 3 while a coordinator is live, starting no claude and leaving its record's pid; with none live it starts once", () => {
    const first = spawnGroup("sleep", ["60"], { stdio: "ignore", limit: 90 });
    const sessions = join(project, ".loops/.sessions");
    try {
      writeRecord(sessions, "coordinator", {
        kind: "coordinator",
        pid: first.pid,
        started: new Date().toISOString(),
      });
      const second = start();
      expect(second.status, second.stderr).toBe(3);
      expect(second.stderr).toMatch(/coordinator is already live/);
      expect(runs()).toBe(0);
      expect(rec("coordinator").pid).toBe(first.pid);
    } finally {
      first.stopGroup();
    }
    rmSync(sessions, { recursive: true, force: true });
    const r = start();
    expect(r.status, r.stderr).toBe(0);
    expect(runs()).toBe(1);
  });
});
