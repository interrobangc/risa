// A live headless slice's `messages --wait` keeps waiting (RISA-3321): Claude Code's daemon
// resumes its background sessions under new pids (a daemon restart), so the record `risa
// slice` wrote names a pid long gone while the session runs on. The wait asks the daemon's
// `agents --json` (a fake claude here, its rows a file) for the session's pid. The record
// marked ended still stops the wait with WAIT_ENDED_EXIT (RISA-2744). The mailboxes are on the
// file's one hub (test-support/hub-mailbox-fixture.ts); a send is a row filed as the pickup files it.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WAIT_ENDED_EXIT, waitForMessages, waitedSessionLive } from "./message.ts";
import { listMessages, sessionMailbox } from "./messages.ts";
import { hubDeliver, hubMailbox, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message.ts");
const NAME = "slice-harbor-3";
const LAUNCH = "0f1e2d3c-4b5a-4968-8776-655443322110";
const BG = "5a6b7c8d";
// Past any pid the OS hands out: the pid the record names, gone since the daemon's restart.
const GONE = 99_999_999;

// A send is a send and a pickup, several hub calls in child processes: 10 to 35 s each under a
// loaded check, and the first case makes two, past the default limit (RISA-4503).
vi.setConfig({ testTimeout: scaledWait(120_000) });

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("messages-wait-slice-hub-");
});
afterAll(async () => {
  await hub?.drop();
});
const from = { project: "lighthouse", machine: "test-machine", session: "prd-harbor" };

/** A live process: a sleep in a group of its own. */
function liveProcess() {
  const r = runGroup("bash", ["-c", "sleep 600 </dev/null >/dev/null 2>&1 & echo $!"], {
    encoding: "utf8",
    limit: 600,
    hold: true,
  });
  const pid = Number(String(r.stdout).trim());
  expect(pid).toBeGreaterThan(0);
  return { pid, stop: () => r.stopGroup() };
}

/** A main checkout with NAME's record as `risa slice` writes it for a headless launch, and a fake claude. */
function setup(extra = {}) {
  const root = testTempDir("messages-wait-slice-");
  const sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const moved = hubMailbox(root, { ...hub, machine: "test-machine" });
  const record = {
    kind: "slice",
    topic: "harbor",
    command: "claude --bg --permission-mode auto --model opus 'You are the agent for slice 3…'",
    dir: join(root, ".loops", "harbor-3"),
    model: "opus",
    headless: "true",
    pid: GONE,
    started: new Date(Date.now() - 600_000).toISOString().replace(/\.\d{3}Z$/, ".000Z"),
    sessionId: `${BG}-1111-4222-8333-444455556666`,
    bgId: BG,
    configDir: join(root, "claude-config"),
    launchId: LAUNCH,
    settingsFile: join(sessions, ".headless", `${NAME}.settings.json`),
    ...extra,
  };
  writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify(record));
  const rows = join(root, "agents.json");
  const claude = join(root, "claude");
  writeFileSync(
    claude,
    `#!/usr/bin/env node\nif (process.argv[2] !== "agents") process.exit(2);\nprocess.stdout.write(require("node:fs").readFileSync(${JSON.stringify(rows)}, "utf8"));\n`,
  );
  chmodSync(claude, 0o755);
  /** The daemon's rows: NAME's session under PID, or none. @param {number | null} pid */
  const daemonAt = (pid) =>
    writeFileSync(
      rows,
      JSON.stringify(
        pid ? [{ pid, id: BG, sessionId: record.sessionId, name: "harbor 3", kind: "background" }] : [],
      ),
    );
  daemonAt(null);
  const env = childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_CLAUDE_BIN: claude,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: moved.box,
    ...moved.env,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "10",
    RISA_SESSION_NAME: NAME,
    RISA_SESSION_ID: LAUNCH,
  });
  const who = { session: NAME, started: record.started };
  const box = sessionMailbox(root, NAME, env);
  /** Delivers TEXT to the session's box and files it, as the pickup does. */
  const send = (text) => hubDeliver(root, box, { from, to: "lighthouse", text }, env);
  return { root, env, who, daemonAt, box, send };
}

describe("a live headless slice's wait (RISA-3321)", () => {
  it("keeps waiting while the daemon runs its session under a new pid, takes a message, and stops once the daemon's row goes", async () => {
    const s = setup();
    const session = liveProcess();
    vi.stubEnv("RISA_CLAUDE_BIN", s.env.RISA_CLAUDE_BIN);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      s.daemonAt(session.pid);
      const live = waitedSessionLive(s.root, s.env, s.who);
      let polls = 0;
      const taken = waitForMessages(s.box, s.env, s.root, null, null, s.who, null, NAME, () => {
        // Waits past empty polls; the orchestrator's message comes on the fifth.
        if (++polls === 5) s.send("slice 3: rerun the check");
        return Boolean(live?.());
      });
      expect(await taken).toBe("taken");
      expect(polls).toBeGreaterThanOrEqual(5);
      expect(listMessages(s.box)[0].deliveredAt).not.toBeNull();
      // The session ends: its process gone, the daemon's row with it.
      session.stop();
      s.daemonAt(null);
      s.send("after the end");
      const ended = waitedSessionLive(s.root, s.env, s.who);
      expect(await waitForMessages(s.box, s.env, s.root, null, null, s.who, null, NAME, ended)).toBe("ended");
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
      session.stop();
    }
  });

  it("the same record marked ended stops the CLI wait with the ended exit code", () => {
    const s = setup({ ended: new Date().toISOString() });
    const session = liveProcess();
    try {
      s.daemonAt(session.pid);
      const r = runGroup("node", [CLI, "messages", "--wait", "--main", s.root], {
        encoding: "utf8",
        limit: 30,
        env: s.env,
      });
      expect(r.status).toBe(WAIT_ENDED_EXIT);
    } finally {
      session.stop();
    }
  });
});
