// Every session records its release (tidy-gaps slice 9, RISA-2112): session.sh writes
// `release`, its tool folder's package.json version, on every kind's record, headless
// or not, so tidy keeps a live session's release; a tool folder with no readable
// package.json leaves it empty. Against a throwaway tool folder (these scripts copied
// in) and project, a stub claude that answers `--bg` and `agents --json` as
// headless-slice.test.mjs's does and exits at once otherwise, and throwaway sessions folders.
import { execFileSync, spawn, spawnSync } from "node:child_process";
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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const LOOPS_COPY = {
  roots: [
    "loops/config.mjs",
    "loops/sessions.mjs",
    "loops/headless.mjs",
    "loops/host.mjs",
    "loops/is-main.mjs",
    "loops/captain.mjs",
    "loops/flavor.mjs",
    "loops/session-names.mjs",
    "loops/machine.mjs",
    "loops/account.mjs",
  ],
  extra: ["lib.sh", "session.sh", "inbox-settings.json", "context-settings.json"],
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
/** @type {import("node:child_process").ChildProcess} */ let sleeper;
/** @type {NodeJS.ProcessEnv} */ let env;

/** A git folder with the fixture config named NAME. */
const repo = (/** @type {string} */ dir, /** @type {string} */ name) => {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
};

/** A tool folder (the scripts session.sh runs) at DIR, with VERSION in its package.json if given. */
const tool = (/** @type {string} */ dir, /** @type {string | null} */ version) => {
  repo(dir, "tool");
  if (version) writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "risa", version }));
  mkdirSync(join(dir, "loops"));
  copyLoops(dir, LOOPS_COPY);
  cpSync(join(HERE, "prompts"), join(dir, "loops/prompts"), { recursive: true });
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
  sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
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
  sleeper?.kill();
  if (root) removeTemp(root);
});

/** session.sh NAME ARGS from the tool folder AT; the record it wrote. */
const start = (/** @type {string} */ at, /** @type {string} */ name, /** @type {string[]} */ args) => {
  const sessions = join(root, `${at}-${name}.sessions`);
  rmSync(join(state, "row.json"), { force: true });
  const r = spawnSync("bash", [join(root, at, "loops/session.sh"), name, ...args, "--", "a prompt"], {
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
    ["a headless side", "side-x-1", ["--headless"], "side"],
    ["a backlog", "backlog", [], "backlog"],
    ["a side", "side-x-2", ["--kind", "side"], "side"],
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
