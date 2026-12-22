// Sessions opened in a terminal take posted mail (offload-last-hop-4 slice 4): session.sh's
// foreground start of a backlog, a plan and a recovery session hands its claude (a stub that
// keeps its settings and env, then runs its UserPromptSubmit hook as Claude Code would, the
// settings' env over its own, with a fictional inbox socket) the accept setting, the inbox mark
// and a hook that records the socket in its record; an inherited mark never reaches a --plain
// session; a Codex session's spec takes no mark. And `risa message`'s idle-slice warning
// (addressFacts' idle) is left out for a slice that takes posts. Against a throwaway tool folder
// (these scripts copied in), project and the fake Codex app-server.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { addressFacts } from "../asks/message.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { codexShim } from "../test-support/fake-codex-app-server.ts";
import { heartbeatDirOf } from "./heartbeat.ts";
import { processOf } from "../shared/processes.ts";
import { writeRecord } from "./sessions.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
// session.sh's node starts share one compile cache: each session's own was a cold one (RISA-4433).
const compileCache = useCompileCache();

const LOOPS_COPY = {
  roots: [
    "loops/config/config.ts",
    "loops/sessions/sessions.ts",
    "loops/sessions/headless.ts",
    "loops/sessions/context.ts",
    "loops/sessions/inbox-record.ts",
    "loops/config/host.ts",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.ts",
    "loops/sessions/persona-line.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
    "loops/config/account.ts",
  ],
  extra: [
    "shared/lib.sh",
    "sessions/session.sh",
    "sessions/context-link.sh",
    "inbox-settings.json",
    "context-settings.json",
  ],
};
const SOCKET = "/fictional/inbox.sock";
const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";

// The stub claude: keeps its settings and the mark in its env, then runs the settings'
// UserPromptSubmit hook as Claude Code would (the settings' env over its own, a socket given).
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const a = process.argv.slice(2), i = a.indexOf("--settings");
const settings = i < 0 ? {} : JSON.parse(a[i + 1]);
const cmd = settings.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command;
const hook = cmd ? cp.spawnSync("sh", ["-c", cmd], {
  env: { ...process.env, ...(settings.env ?? {}), CLAUDE_CODE_MESSAGING_SOCKET: ${JSON.stringify(SOCKET)} },
  input: JSON.stringify({ hook_event_name: "UserPromptSubmit" }), encoding: "utf8", timeout: 20000,
}) : null;
fs.writeFileSync(path.join(process.env.STUB_STATE, process.env.RISA_SESSION_NAME + ".json"), JSON.stringify({
  settings, mark: process.env.RISA_INBOX_ACCEPT ?? null, hook: hook && { status: hook.status, out: hook.stdout },
}));
`;

/** @type {string} */ let root;
/** @type {string} */ let tool;
/** @type {string} */ let project;
/** @type {string} */ let state;
/** @type {NodeJS.ProcessEnv} */ let env;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
const repo = (/** @type {string} */ dir, /** @type {string} */ name) => {
  mkdirSync(dir, { recursive: true });
  expect(runGroup("git", ["init", "-q", "-b", "dev", dir]).status).toBe(0);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
};

beforeAll(() => {
  root = realpathSync(tempDir("session-inbox-test-"));
  tool = join(root, "tool");
  project = join(root, "project");
  state = join(root, "state");
  repo(tool, "tool");
  repo(project, "harbor");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, LOOPS_COPY);
  mkdirSync(state);
  const bins = join(root, "bin");
  mkdirSync(bins);
  codexShim(bins);
  writeFileSync(join(root, "claude-stub"), STUB);
  chmodSync(join(root, "claude-stub"), 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project }] }));
  env = {
    ...process.env,
    PATH: `${bins}:${process.env.PATH}`,
    HOME: join(root, "home"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: join(root, "claude-stub"),
    RISA_CLAUDE_CONFIG_DIR: join(root, "claude"),
    RISA_MEMORY_SYNC: "off",
    RISA_HEADLESS_WAIT: "5",
    // Inherited from an opener that took posts: only a session's own settings give the mark.
    RISA_INBOX_ACCEPT: "1",
    STUB_STATE: state,
    FAKE_CODEX_RECORD: join(state, "codex.jsonl"),
    FAKE_THREAD_ID: THREAD,
    ...compileCache(root),
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR", "RISA_CONTEXT_LINK"])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  if (root) removeTemp(root);
});

/** session.sh NAME ARGS (then `--` and TAIL) in the project, its records under SESSIONS. */
const start = (
  /** @type {string} */ name,
  /** @type {string[]} */ args,
  /** @type {string[]} */ tail,
  /** @type {string} */ sessions,
) =>
  runGroup("bash", [join(tool, "loops/sessions/session.sh"), name, ...args, "--", ...tail], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, RISA_SESSIONS_DIR: sessions },
  });

describe("a foreground start takes posted mail", () => {
  it.each([
    ["a backlog", "backlog", []],
    ["a plan", "plan-harbor", []],
    ["a recovery", "recover", []],
  ])("%s session has the accept setting, the mark and a hook that records its socket", (_, name, args) => {
    const sessions = join(root, `${name}.sessions`);
    const r = start(name, args, ["a prompt"], sessions);
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(readFileSync(join(state, `${name}.json`), "utf8"));
    expect(got.settings.crossSessionInbound).toBe("accept");
    expect(got.settings.env.RISA_INBOX_ACCEPT).toBe("1");
    expect(got.hook?.status, JSON.stringify(got.hook)).toBe(0);
    const rec = JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
    expect(rec.inboxSocket).toBe(SOCKET);
  });

  it("an inherited mark doesn't reach a --plain session's env", () => {
    const out = join(state, "plain-mark");
    const r = start(
      "backlog-plain",
      ["--plain"],
      ["sh", "-c", `printf '%s' "\${RISA_INBOX_ACCEPT-unset}" > ${JSON.stringify(out)}`],
      join(root, "plain.sessions"),
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("unset");
  });

  it("a Codex session's spec takes no mark, inherited or not", () => {
    const sessions = join(root, "codex.sessions");
    const name = "slice-harbor-1";
    const r = start(name, ["--headless", "--cli", "codex"], ["--model", "gpt-test", "a prompt"], sessions);
    const stateFile = join(sessions, ".headless", `${name}.codex.state.json`);
    onTestFinished(() => {
      if (!existsSync(stateFile)) return;
      try {
        process.kill(-JSON.parse(readFileSync(stateFile, "utf8")).pid, "SIGKILL");
      } catch {
        // fallback: the driver's group is gone already
      }
    });
    expect(r.status, r.stderr).toBe(0);
    const spec = JSON.parse(readFileSync(join(sessions, ".headless", `${name}.codex.spec.json`), "utf8"));
    expect(spec.env.RISA_SESSION_NAME).toBe(name);
    expect(spec.env.RISA_INBOX_ACCEPT).toBeUndefined();
    expect(spec.crossSessionInbound).toBeUndefined();
  });
});

describe("the idle-slice warning", () => {
  it("is left out for an idle slice that records a socket or is a Codex driver's, and given for one with neither", () => {
    const main = join(root, "idle-main");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const me = processOf(process.pid);
    if (!me) throw new Error("no ps reading of the test's own process");
    const at = new Date(Date.now() - 60_000).toISOString();
    const slices = {
      "slice-t1-5": {},
      "slice-t1-6": { inboxSocket: SOCKET },
      "slice-t1-7": { cli: "codex" },
    };
    for (const [name, extra] of Object.entries(slices)) {
      writeRecord(sessions, name, {
        pid: process.pid,
        kind: "slice",
        topic: "t1",
        headless: "true",
        started: new Date(me.startedMs).toISOString(),
        ...extra,
      });
      const beats = join(heartbeatDirOf(sessions), name);
      mkdirSync(beats, { recursive: true });
      writeFileSync(
        join(beats, "session.json"),
        JSON.stringify({ pid: process.pid, firstAt: at, busyAt: at, stoppedAt: at, running: {} }),
      );
    }
    const address = addressFacts(main, true, { RISA_SESSIONS_DIR: sessions });
    expect(address.idle("slice-t1-5")).toMatchObject({ since: at });
    expect(address.idle("slice-t1-6")).toBeNull();
    expect(address.idle("slice-t1-7")).toBeNull();
    rmSync(main, { recursive: true, force: true });
  });
});
