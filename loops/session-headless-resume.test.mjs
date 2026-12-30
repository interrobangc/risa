// A headless session woken by session.sh --headless --resume is seen as reopened
// by the stuck watch (RISA-1313): its command is `claude --bg <prompt>`, with no
// --continue or --resume of claude's, so session.sh records a `reopened` marker
// (the resume's time) that reopenedAtOf reads first; a fresh headless start
// clears it. session.sh runs against a stub headless.ts that logs its args and
// prints a record's fields, as the real launcher does once its row is listed. The words a hotfix is
// opened with are kept by such a start too (RISA-4768).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { reopenedAtOf } from "./dispatch/dispatch-stuck.ts";
import { openingIn } from "./sessions/hotfix-opening.ts";
import { takenBy, writeRecord } from "./sessions/record.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { runGroup, runShort, testTempDir } from "./test-support/test-temp.mjs";
import { useCompileCache } from "./test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

/** session.sh's loops/ files: the modules it runs (and their imports), its shell and settings files. */
const SCRIPTS = {
  roots: [
    "sessions/sessions.ts",
    "sessions/session-names.ts",
    "sessions/captain.ts",
    "sessions/hotfix-opening.ts",
    "config/host.ts",
    "config/machine.ts",
    "config/config.ts",
  ].map((f) => `loops/${f}`),
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};
const SESSION_ID = "4d2a6c1e-8b3f-4e7a-9c5d-2f1e0a9b8c7d";
const STARTED = "2026-11-30T09:00:00.000Z";

// The stub launcher: logs its args, prints the fields a launch or resume prints.
const STUB = `import fs from "node:fs";
import path from "node:path";
const a = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.STUB_STATE, "launches"), JSON.stringify(a) + "\\n");
const resume = a.includes("--resume");
if (process.env.STUB_FAILS) {
  fs.writeFileSync(path.join(process.env.STUB_STATE, "saw"), String(process.env.RISA_HOTFIX_OPENING));
  process.exit(1);
}
console.log("pid=424242");
console.log("started=${STARTED}");
console.log("sessionId=${SESSION_ID}");
console.log("bgId=${SESSION_ID.slice(0, 8)}");
console.log("configDir=/acct/project");
if (process.env.STUB_ODD) console.log("a line that is no field");
if (!resume) console.log("settingsFile=/fictional/plan-T.settings.json");
`;

let tool, project, state, env, sessions;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const session = (/** @type {string[]} */ args, { cwd = project, more = {} } = {}) =>
  runGroup("bash", [join(tool, "loops/sessions/session.sh"), ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, ...more },
    limit: 60,
  });
const record = () => JSON.parse(readFileSync(join(sessions, "plan-T.json"), "utf8"));
const launches = () =>
  readFileSync(join(state, "launches"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

beforeEach(() => {
  const root = testTempDir("session-headless-resume-");
  tool = join(root, "tool");
  project = join(root, "project");
  state = join(root, "state");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(state);
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, SCRIPTS);
  writeFileSync(join(tool, "loops/sessions/headless.ts"), STUB);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: "/acct/project" }] }));
  env = {
    ...process.env,
    ...compileCache(root),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: "claude",
    STUB_STATE: state,
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
});

describe("session.sh --headless --resume (RISA-1313)", () => {
  it("leaves a record whose reopened marker reopenedAtOf returns, though its command has no --resume", () => {
    writeRecord(sessions, "plan-T", {
      kind: "plan",
      topic: "T",
      headless: "true",
      pid: 1,
      started: "2026-11-30T08:00:00.000Z",
      sessionId: SESSION_ID,
      command: "claude --bg --model opus plan",
    });
    const before = Math.floor(Date.now() / 1000) * 1000;
    const r = session(["plan-T", "--headless", "--resume", "--", "carry on"]);
    const after = Date.now();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(launches()).toEqual([["launch", "plan-T", "--resume", "--", "carry on"]]);
    const rec = record();
    expect(rec.command).toBe("claude --bg carry\\ on");
    expect(rec.started).toBe(STARTED);
    const at = reopenedAtOf(rec);
    expect(at).toBe(Date.parse(rec.reopened));
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(after);
  });

  it("a fresh headless start leaves no marker, and clears one a resume left", () => {
    writeRecord(sessions, "plan-T", {
      kind: "plan",
      headless: "true",
      pid: 1,
      sessionId: SESSION_ID,
      reopened: "2026-11-30T08:30:00Z",
    });
    const r = session(["plan-T", "--headless", "--", "--model", "opus", "plan the topic"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(launches()[0].slice(0, 3)).toEqual(["launch", "plan-T", "plan"]);
    const rec = record();
    expect(rec).not.toHaveProperty("reopened");
    expect(reopenedAtOf(rec)).toBeNull();
  });
});

describe("the words a hotfix is opened with (RISA-4768)", () => {
  it("are kept by the start that holds the claim, before its launch, which isn't given them; not by a refused one, nor by one whose launch fails", () => {
    const git = (/** @type {string[]} */ ...a) =>
      expect(
        runShort("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]).status,
      ).toBe(0);
    git("commit", "-q", "--allow-empty", "-m", "init");
    const cwd = join(project, ".loops/hotfix-lamp");
    git("worktree", "add", "-q", "-b", "hotfix/lamp", cwd);
    const open = (/** @type {string} */ words, more = {}) =>
      session(
        ["hotfix-lamp", "--kind", "hotfix", "--headless", "--alone", "start", "--", "--model", "opus", "fix"],
        {
          cwd,
          more: { RISA_HOTFIX_OPENING: words, ...more },
        },
      );
    expect(open("The lamp alone", { STUB_FAILS: "1" }).status).toBe(1);
    expect(readFileSync(join(state, "saw"), "utf8")).toBe("undefined");
    expect(openingIn(cwd)).toBe("");
    // Launched, and then its record can't be written: it runs, so its words stay.
    expect(open("Not the legal pages", { STUB_ODD: "1" }).status).toBe(1);
    expect(openingIn(cwd)).toBe("Not the legal pages");

    writeRecord(sessions, "hotfix-lamp", { kind: "hotfix", ...takenBy(process.pid) });
    expect(open("The legal pages too").status).toBe(3);
    expect(openingIn(cwd)).toBe("Not the legal pages");
  });
});

describe("a hotfix in a terminal whose pid file is gone when it ends (RISA-5893)", () => {
  it("ran: its opening words stay, and its missing end is said", () => {
    const cwd = join(project, ".loops/hotfix-lamp");
    for (const a of [
      ["commit", "-q", "--allow-empty", "-m", "init"],
      ["worktree", "add", "-q", "-b", "hotfix/lamp", cwd],
    ])
      expect(
        runShort("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]).status,
      ).toBe(0);
    const tmp = join(state, "tmp");
    mkdirSync(tmp);
    const bin = join(state, "claude-stub");
    // The session's own temp folder is another.
    writeFileSync(bin, `#!/bin/sh\nrm -f "${tmp}"/risa-session.*\n`, { mode: 0o755 });
    const more = { RISA_HOTFIX_OPENING: "The lamp alone", RISA_CLAUDE_BIN: bin, TMPDIR: tmp };
    const r = session(["hotfix-lamp", "--kind", "hotfix", "--", "fix"], { cwd, more });
    expect(r.stderr).toContain("pid file is gone");
    expect(r.stderr).not.toContain("never started");
    expect(openingIn(cwd)).toBe("The lamp alone");
  });
});

describe("reopenedAtOf", () => {
  it("still counts a command with --continue as reopened at its start", () => {
    const rec = { command: "claude --continue --remote-control plan-T hi", started: STARTED };
    expect(reopenedAtOf(rec)).toBe(Date.parse(STARTED));
  });

  it("reads the marker before the command, and neither means not reopened", () => {
    const marked = "2026-11-30T09:05:00Z";
    expect(reopenedAtOf({ command: "claude --continue", started: STARTED, reopened: marked })).toBe(
      Date.parse(marked),
    );
    expect(reopenedAtOf({ command: "claude --bg hi", started: STARTED })).toBeNull();
  });
});
