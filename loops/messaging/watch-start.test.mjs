// A session's hook starts the message watcher when none runs (watch-start.ts, offload-last-hop-4
// slice 5): startWatch's rules against a launch that records its calls, then each of the three
// hooks (context.ts hookTurn, slice-hook.ts runSliceHook, inbox-record.ts runInboxHook)
// starting a real watcher in a checkout of its own, one live session recorded in it so the
// watcher stays up until the test stops it. The project, its sessions and the socket are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { liveHolder, watchLockOf } from "./watch-lock.ts";
import { START_EVERY_MS, START_STAMP, pinnedPickup, startWatch, watcherEnv } from "./watch-start.ts";
import { hookTurn } from "../sessions/context.ts";
import { runInboxHook } from "../sessions/inbox-record.ts";
import { runSliceHook } from "../build/slice-hook.ts";
import { processOf } from "../shared/processes.ts";
import { writeRecord } from "../sessions/record.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

/** @type {string} */ let root;
let n = 0;
beforeAll(() => {
  root = tempDir("watch-start-");
});
afterAll(() => removeTemp(root));

/** A checkout of its own: its `.loops/.sessions`, and a config with no inbox store (the watcher only sweeps). */
function checkout() {
  const main = join(root, `harbor-${n++}`);
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  delete fixture.inbox;
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: "harbor" }));
  return main;
}

/** A launch that records the checkouts and envs it was given, starting nothing. */
function recorder() {
  /** @type {{ main: string, env: NodeJS.ProcessEnv }[]} */
  const calls = [];
  return {
    calls,
    launch: (/** @type {string} */ main, /** @type {NodeJS.ProcessEnv} */ env) => (
      calls.push({ main, env }),
      4242
    ),
  };
}

describe("startWatch", () => {
  const T = Date.parse("2026-12-17T09:00:00.000Z");

  it("starts one, its env without the mailbox folder or the session's own name, socket and launch", () => {
    const main = checkout();
    const { calls, launch } = recorder();
    const env = {
      HOME: "/fictional/home",
      RISA_MESSAGES_DIR: join(main, "elsewhere"),
      RISA_SESSION_NAME: "backlog",
      CLAUDE_CODE_MESSAGING_SOCKET: "/fictional/inbox.sock",
      RISA_SEAT_LAUNCH: "l1",
      RISA_OPEN_LAUNCH: "l2",
      RISA_SESSION_ID: "l1",
    };
    expect(startWatch(main, env, T, { launch })).toBe(4242);
    expect(calls).toEqual([{ main, env }]);
    expect(watcherEnv(env)).toEqual({ HOME: "/fictional/home" });
  });

  it("starts none while a live pid holds the lock, and one once it has gone", async () => {
    const main = checkout();
    const { calls, launch } = recorder();
    const holder = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    onTestFinished(() => holder.stopGroup());
    writeFileSync(watchLockOf(main), `${holder.pid}\n`);
    expect(startWatch(main, {}, T, { launch })).toBeNull();
    holder.stopGroup();
    await vi.waitFor(() => expect(liveHolder(watchLockOf(main))).toBeNull());
    expect(startWatch(main, {}, T, { launch })).toBe(4242);
    expect(calls).toHaveLength(1);
  });

  it("starts none twice within a minute for a checkout, but a forced start goes past the stamp", () => {
    const main = checkout();
    const { calls, launch } = recorder();
    expect(startWatch(main, {}, T, { launch })).toBe(4242);
    expect(startWatch(main, {}, T + START_EVERY_MS - 1000, { launch })).toBeNull();
    expect(startWatch(main, {}, T + 1000, { launch, force: true })).toBe(4242);
    expect(startWatch(main, {}, T + 1000 + START_EVERY_MS, { launch })).toBe(4242);
    expect(calls).toHaveLength(3);
    expect(readFileSync(join(main, ".loops", START_STAMP), "utf8")).toBe(`${process.pid}\n`);
  });

  it("starts none with the watch off, forced or not, nor with hook starts off", () => {
    const main = checkout();
    const { calls, launch } = recorder();
    const off = { RISA_MESSAGES_WATCH: "off" };
    expect(startWatch(main, off, T, { launch })).toBeNull();
    expect(startWatch(main, off, T, { launch, force: true })).toBeNull();
    expect(startWatch(main, { RISA_WATCH_START: "off" }, T, { launch })).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("the watcher a hook starts", () => {
  it("is the checkout's pinned release's when that is installed, else this code's (RISA-5318)", () => {
    const main = checkout();
    runGroup("git", ["init", "-q", main]);
    const HOME = join(root, "home");
    const env = { HOME, RISA_CONFIG: join(root, "another/risa.json") };
    const own = pinnedPickup(main, env);
    expect(own).not.toContain(HOME);
    const config = JSON.parse(readFileSync(join(main, "risa.json"), "utf8"));
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...config, risaVersion: "9.9.2" }));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    expect(pinnedPickup(main, env)).toBe(own);
    expect(said).toHaveBeenLastCalledWith(expect.stringContaining("pinned v9.9.2 has no message watcher"));
    const commands = join(HOME, ".risa/releases/v9.9.2/loops/commands");
    mkdirSync(commands, { recursive: true });
    writeFileSync(join(commands, "message-pickup.ts"), "");
    expect(pinnedPickup(main, env)).toBe(join(commands, "message-pickup.ts"));
    expect(said).toHaveBeenCalledTimes(1);
    writeFileSync(join(main, "risa.json"), "<<<<<<< a conflict\n");
    expect(pinnedPickup(main, env)).toBe(own);
    expect(said).toHaveBeenLastCalledWith(expect.stringContaining("pin can't be read"));
  });
});

describe("a session's hook starts a watcher when none runs", () => {
  const me = processOf(process.pid);
  const SESSION_ID = "8d0b6f8e-3c51-4a7e-9f0e-2b6d1c4a5e70";

  /** A checkout with one live session NAME (this process) of RECORD's kind, and the hook's env for it. */
  function live(/** @type {string} */ name, /** @type {object} */ record) {
    if (!me) throw new Error("no ps reading of the test's own process");
    const main = checkout();
    const sessions = join(main, ".loops", ".sessions");
    writeRecord(sessions, name, {
      pid: process.pid,
      started: new Date(me.startedMs).toISOString(),
      ...record,
    });
    const env = {
      ...process.env,
      RISA_CONFIG: join(main, "risa.json"),
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: name,
      RISA_SESSION_PID: String(process.pid),
      RISA_MESSAGES_WATCH: "",
      RISA_WATCH_START: "",
      RISA_MESSAGES_DIR: undefined,
    };
    return { main, env };
  }

  /** The watcher the hook started in MAIN: its lock comes to name a live pid, stopped when the test ends. */
  async function started(/** @type {string} */ main) {
    const lock = watchLockOf(main);
    onTestFinished(async () => {
      const pid = liveHolder(lock);
      if (pid) process.kill(pid, "SIGTERM");
      await vi.waitFor(() => expect(liveHolder(lock)).toBeNull(), { timeout: scaledWait(10_000) });
    });
    await vi.waitFor(() => expect(liveHolder(lock)).not.toBeNull(), {
      timeout: scaledWait(20_000),
      interval: 100,
    });
    const pid = liveHolder(lock);
    const ps = runGroup("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
    expect(ps.stdout).toMatch(/message-pickup\.ts watch --main \S+ --auto/);
  }

  const prompt = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: SESSION_ID });

  it("context.ts's hook (a backlog session's)", async () => {
    const { main, env } = live("backlog", { kind: "backlog" });
    hookTurn(prompt, env, Date.now());
    await started(main);
  });

  it("a headless slice's hook", async () => {
    const { main, env } = live("slice-harbor-2", {
      kind: "slice",
      headless: "true",
      sessionId: SESSION_ID,
    });
    runSliceHook(prompt, env, Date.now());
    await started(main);
  });

  it("the inbox recorder (a hotfix session's)", async () => {
    const { main, env } = live("hotfix-harbor", { kind: "hotfix" });
    runInboxHook(prompt, env, Date.now());
    await started(main);
  });
});
