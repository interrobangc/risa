// Every session records its release (tidy-gaps slice 9, RISA-2112): session.sh writes
// `release`, its tool folder's package.json version, on every kind's record, headless
// or not (one headless, one tab and the tender stand for every kind: the release step
// reads no kind), so tidy keeps a live session's release; a tool folder with no readable
// package.json leaves it empty. Against a throwaway tool folder (these scripts copied
// in) and project, a stub claude that answers `--bg` and `agents --json` as
// headless-slice.test.mjs's does and exits at once otherwise, and throwaway sessions folders.
// Then a session v0.43.1 started, on its own hooks, once `risa` links to this release (RISA-5020):
// this one's hook watches it, and its scripts rotate and end it (rotate-fixture.mjs's repo and stub).
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { unpackRelease } from "./test-support/last-release.ts";
import * as repoOf from "./test-support/rotate-fixture.mjs";
import { standIn } from "./test-support/stand-in.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const LOOPS_COPY = {
  roots: [
    "loops/config/config.ts",
    "loops/sessions/sessions.ts",
    "loops/sessions/headless.ts",
    "loops/config/host.ts",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.ts",
    "loops/commands/prompt-front.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
  ],
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};

const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "s";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
}
`;

/** @type {string} */ let root;
/** @type {string} */ let project;
/** @type {string} */ let state;
/** @type {{ pid: number }} */ let sleeper;
/** @type {NodeJS.ProcessEnv} */ let env;

/** A git folder with the fixture config named NAME. */
const repo = (/** @type {string} */ dir, /** @type {string} */ name) => {
  mkdirSync(dir, { recursive: true });
  expect(runGroup("git", ["init", "-q", "-b", "dev", dir]).status).toBe(0);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
};

/** A tool folder (the scripts session.sh runs) at DIR, with VERSION in its package.json if given. */
const tool = (/** @type {string} */ dir, /** @type {string | null} */ version) => {
  repo(dir, "tool");
  if (version)
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "risa", version, type: "module" }));
  mkdirSync(join(dir, "loops"));
  copyLoops(dir, LOOPS_COPY);
};

beforeAll(() => {
  root = realpathSync(tempDir("session-release-test-"));
  project = join(root, "project");
  state = join(root, "state");
  repo(project, "harbor");
  tool(join(root, "tool"), "9.8.7");
  tool(join(root, "bare"), null);
  mkdirSync(state);
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  sleeper = standIn();
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [{ path: join(root, "tool") }, { path: join(root, "bare") }, { path: project }],
    }),
  );
  env = {
    ...process.env,
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    RISA_CLAUDE_CONFIG_DIR: join(root, "claude"),
    STUB_STATE: state,
    STUB_PID: String(sleeper.pid),
    RISA_HEADLESS_WAIT: "2",
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR"]) delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  if (root) removeTemp(root);
});

/** session.sh NAME ARGS from the tool folder AT; the record it wrote. */
const start = (/** @type {string} */ at, /** @type {string} */ name, /** @type {string[]} */ args) => {
  const sessions = join(root, `${at}-${name}.sessions`);
  rmSync(join(state, "row.json"), { force: true });
  const r = runGroup("bash", [join(root, at, "loops/sessions/session.sh"), name, ...args, "--", "a prompt"], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, RISA_SESSIONS_DIR: sessions },
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
};

describe("session.sh records its release", () => {
  it.each([
    ["a headless slice", "slice-harbor-3", ["--headless"], "slice"],
    ["a backlog", "backlog", [], "backlog"],
    ["a tender", "tender", [], "tender"],
  ])("%s's record carries the running release", (_, name, args, kind) => {
    expect(start("tool", name, args)).toMatchObject({ kind, release: "9.8.7" });
  });

  it("a release with no readable package.json leaves it empty", () => {
    const rec = start("bare", "backlog", []);
    expect(rec.kind).toBe("backlog");
    expect(rec.release ?? "").toBe("");
  });
});

describe("a session v0.43.1 started, after the upgrade", { timeout: scaledWait(60_000) }, () => {
  repoOf.useRotateRepo();
  /** @type {string} */ let old;
  /** @type {string} */ let hook;
  beforeAll(() => {
    old = realpathSync(unpackRelease("v0.43.1"));
    const settings = JSON.parse(readFileSync(join(old, "loops/context-settings.json"), "utf8"));
    hook = settings.hooks.PostToolUse[0].hooks[0].command;
  });
  afterAll(() => {
    if (old) removeTemp(old);
  });

  /** An orchestrator's session, started by the old release's session.sh and waiting in its worktree. */
  const started = async () => {
    const s = repoOf.start(
      "bash",
      [join(old, "loops/sessions/session.sh"), "prd-w", "--", "x"],
      { STUB_MODE: "wait", STUB_NAME: "prd-w" },
      repoOf.wt,
    );
    await repoOf.until(() => existsSync(join(repoOf.state, "ready")));
    const pid = repoOf.stubPid();
    expect(repoOf.record("prd-w")).toMatchObject({ pid, kind: "prd", topic: "w", release: "0.43.1" });
    return { s, pid };
  };

  /** A finished call of SIZE tokens through the old settings' hook command, `risa` now this release's. */
  const watched = (/** @type {number} */ pid, /** @type {number} */ size) => {
    const link = join(repoOf.root, "linked", "risa");
    mkdirSync(join(repoOf.root, "linked"), { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(join(repoOf.main, "bin/risa"), link);
    // Tidied away: only the linked release's hook can answer.
    const own = join(old, "loops/sessions/context.ts");
    rmSync(own, { force: true });
    const log = join(repoOf.root, "s1.jsonl");
    writeFileSync(log, JSON.stringify({ type: "assistant", message: { usage: { input_tokens: size } } }));
    const r = runGroup("sh", ["-c", hook], {
      cwd: repoOf.wt,
      encoding: "utf8",
      env: {
        ...repoOf.env,
        HOME: repoOf.root,
        RISA_CONTEXT_HOOK: own,
        RISA_CONTEXT_LINK: link,
        RISA_SESSION_NAME: "prd-w",
        RISA_SESSION_PID: String(pid),
        RISA_SESSIONS_DIR: repoOf.sessions,
      },
      input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Read", transcript_path: log }),
    });
    expect(r.status).toBe(0);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput?.additionalContext : "";
  };

  it("is watched, then rotated into a session of this release", async () => {
    const { s, pid } = await started();
    expect(watched(pid, 20_000)).toBe("");
    expect(watched(pid, 900_000)).toContain("900k");
    const r = repoOf.run("commands/cli.ts", ["rotate", "w"]);
    expect(r.status, r.stderr).toBe(0);
    await repoOf.rotatedInto("prd-w");
    expect((await s.done).code).toBe(143);
    const next = repoOf.record("prd-w");
    expect(next).toMatchObject({ kind: "prd", topic: "w" });
    expect(next.pid).not.toBe(pid);
    expect(next.release ?? "").not.toBe("0.43.1");
  });

  it("is ended by its name", async () => {
    const { s, pid } = await started();
    const r = repoOf.run("sessions/end-session.sh", ["prd-w"]);
    expect(r.status, r.stderr).toBe(0);
    expect((await s.done).code).toBe(143);
    expect(repoOf.record("prd-w")).toMatchObject({ pid, topic: "w", ended: expect.any(String) });
  });
});
