// The tender's session kind (queue-tender slice 4): session.sh records a session
// named `tender` (or given --kind tender) as kind `tender`, with the backlog
// session's settings (the context hook); the opener builds its line in the main
// checkout under the Remote Control name `tender`, on RISA_TENDER_MODEL (sonnet).
// Against a throwaway repo with these scripts copied in, a stub claude that
// writes down its args and environment, and a throwaway sessions folder.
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

/** session.sh's --settings: one line of JSON, with what a managed session drops (host.ts dropsFor, RISA-1323). */
const SETTINGS = expect.stringMatching(/^\{.*"disableClaudeAiConnectors":true.*\}$/);

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
// What session.sh runs that no import reaches: shell scripts and JSON, then the modules
// it names (copyLoops adds what they import).
const ROOTS = [
  "config/config.ts",
  "sessions/sessions.ts",
  "config/host.ts",
  "sessions/captain.ts",
  "config/machine.ts",
  "sessions/session-names.ts",
  "sessions/headless.ts",
].map((f) => `loops/${f}`);
const EXTRA = ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"];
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

let root, project, state, env;

beforeAll(() => {
  root = realpathSync(tempDir("tender-session-test-"));
  project = join(root, "project");
  state = join(root, "state");
  mkdirSync(project);
  execFileSync("git", ["init", "-q", "-b", "dev", project]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(project, "risa.json"), JSON.stringify({ ...config, name: "harbor" }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f)))
      copyFileSync(join(FIXTURE_CONFIG, "..", f), join(project, f));
  // The release session.sh records for a tender (RISA-1559: release-cycle.ts compares it).
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ name: "risa", version: "9.8.7", type: "module" }),
  );
  mkdirSync(join(project, "loops"));
  copyLoops(project, { roots: ROOTS, extra: EXTRA });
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

describe("session.sh tender", () => {
  it("records kind tender from the name, with the backlog session's context hook", () => {
    const r = run(["tender", "--", "--model", "sonnet", "--remote-control", "tender", "a prompt"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const record = rec("tender");
    expect(record).toMatchObject({ kind: "tender", model: "sonnet", remote: "tender", release: "9.8.7" });
    expect(record.persona).toBeFalsy();
    const args = readFileSync(join(state, "args"), "utf8").split("\n");
    expect(args.slice(0, 2)).toEqual(["--settings", SETTINGS]);
    const seen = seenEnv();
    expect(seen.RISA_CONTEXT_HOOK).toBe(join(project, "loops/sessions/context.ts"));
    expect(seen.RISA_SESSION_NAME).toBe("tender");
    expect(seen.CLAUDE_CONFIG_DIR).toBe("/acct/harbor");
  });

  it("records kind tender given --kind tender", () => {
    expect(run(["tender-b", "--kind", "tender", "--", "a prompt"]).status).toBe(0);
    expect(rec("tender-b").kind).toBe("tender");
  });

  it("refuses a kind outside the headless list", () => {
    const r = run(["tender", "--kind", "bogus", "--headless", "--", "a prompt"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--kind .*\(bogus\)/);
  });
});

describe("opening the tender", () => {
  const wrapper = join("/o", "session.sh");
  const line = (/** @type {string} */ model, managed = " --managed") =>
    `cd /m && ${wrapper} tender --kind tender${managed} --alone start --headless -- --model ${model} --permission-mode auto --remote-control tender "$(/o/prompt.sh tender)"`;

  it("opens fresh in the main checkout as tender on sonnet, whatever its record says", () => {
    const record = { kind: "tender", managed: true, model: "opus", remote: "elsewhere" };
    expect(chooseMainCommand({ name: "tender", main: "/m", wrapper, record, env: {} })).toEqual({
      session: "tender",
      kind: "tender",
      topic: "",
      mode: "fresh",
      auto: false,
      managed: true,
      headless: true,
      command: line("sonnet"),
    });
  });

  it("takes RISA_TENDER_MODEL's model", () => {
    const record = { kind: "tender" };
    expect(
      chooseMainCommand({ name: "tender", main: "/m", wrapper, record, env: { RISA_TENDER_MODEL: "opus" } })
        .command,
    ).toBe(line("opus", ""));
  });

  it("reads a recorded tender (the dispatcher's managed record) from the sessions folder", () => {
    const sessions = join(root, "sessions");
    rmSync(sessions, { recursive: true, force: true });
    mkdirSync(sessions);
    writeRecord(sessions, "tender", { kind: "tender", managed: true });
    const choice = chooseMainFor("tender", "/m", sessions);
    expect(choice).toMatchObject({
      session: "tender",
      kind: "tender",
      mode: "fresh",
      managed: true,
      headless: true,
    });
    expect(choice.command).toMatch(
      /^cd \/m && \S+\/session\.sh tender --kind tender --managed --alone start --headless -- --model \S+ --permission-mode auto --remote-control tender "\$\(\S+\/prompt\.sh tender\)"$/,
    );
  });
});

describe("a second tender start (RISA-2123)", () => {
  /** The opener's line for the tender, run as open-session.sh runs a background launch. */
  const start = () => {
    const { command } = chooseMainCommand({
      name: "tender",
      main: project,
      wrapper: join(project, "loops/sessions/session.sh"),
      record: { kind: "tender", managed: true },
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

  it("exits 3 while another start holds the claim, starting nothing; once it is gone the start runs claude once", () => {
    // The first start: a live wrapper holding the start claim, its claude not yet started.
    const first = spawnGroup("sleep", ["60"], { stdio: "ignore", limit: 90 });
    const sessions = join(project, ".loops/.sessions");
    const claim = join(sessions, "tender.pending");
    mkdirSync(sessions, { recursive: true });
    try {
      writeFileSync(claim, JSON.stringify({ pid: first.pid, started: new Date().toISOString() }));
      const second = start();
      expect(second.status, second.stderr).toBe(3);
      expect(second.stderr).toMatch(/tender is already starting/);
      expect(runs()).toBe(0);
    } finally {
      first.stopGroup();
      rmSync(claim, { force: true });
    }
    const r = start();
    expect(r.status, r.stderr).toBe(0);
    expect(runs()).toBe(1);
  });
});
