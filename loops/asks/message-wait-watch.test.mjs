// `messages --wait` wakes on the mailbox folder (message.mjs waitForMessages): a waiter
// with a 60 s interval prints a message made in its mailbox once it has made that folder
// (just before arming its watch) and past the watch's settle window, and exits inside its run
// limit, so only the watch can have woken it (RISA-2884: no elapsed bound). That watch is a
// preload's stand-in, its notice given by the test once the message is made: macOS under load
// delivers a live one's seconds late or never (RISA-3752), and no case waits on one. With the
// watch made to throw (the preload again) the interval still finds one; with a watch that never
// reports, a message made while it may still be starting is found by the settle window's reads
// (RISA-3741); a message already undelivered when the wait starts is printed at once. Each
// waiter runs async through spawnGroup on a temp mailbox, its limits
// scaled for the load (RISA-1848) but always under the wait's fallback wakes, its 60 s
// interval and its PICKUP_SEC pickup pass, so neither can stand in for the watch
// (RISA-3682: the scaled limit passed 60 s at a load of 45); nothing reads ~/.risa or a
// real checkout. The waiter is a session with a live record (a sleeping child): a caller with no session never takes
// project mail (RISA-2728), and an ended session's wait stops (RISA-2744).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMessage, listMessages, sessionMailbox } from "./messages.mjs";
import { WATCH_SETTLE_MS, WATCH_SETTLE_POLL_MS, sliceIdle } from "./message.mjs";
import { PICKUP_SEC } from "./message-pickup.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message.mjs");
const CONTEXT = join(HERE, "..", "sessions", "context.mjs");

/** The waiters' interval (RISA_MESSAGES_POLL_MS), except the interval fallback case's. */
const INTERVAL_MS = 60_000;
/** A waiter's run limit, whatever the load: 10 s short of its first fallback wake (RISA-3682). */
const LIMIT_MS = Math.min(scaledWait(15_000), Math.min(PICKUP_SEC * 1000, INTERVAL_MS) - 10_000);

const from = { project: "harbor", machine: "test-machine", session: null };

/** A live process for a session record: a sleep in a group of its own, stopped when the test ends. */
function liveProcess() {
  const r = runGroup("bash", ["-c", "sleep 600 </dev/null >/dev/null 2>&1 & echo $!"], {
    encoding: "utf8",
    limit: 600,
    hold: true,
  });
  const pid = Number(String(r.stdout).trim());
  expect(pid).toBeGreaterThan(0);
  onTestFinished(() => r.stopGroup());
  return pid;
}

/** Writes NAME's record of KIND in SESSIONS for a live process started now; returns its pid. */
function liveRecord(sessions, name, kind) {
  const pid = liveProcess();
  writeFileSync(
    join(sessions, `${name}.json`),
    JSON.stringify({ kind, started: new Date().toISOString(), pid }),
  );
  return pid;
}

/**
 * A temp main checkout, mailbox, console and records folder, and the env a waiter runs with:
 * the coordinator, its record live, the project mailbox's reader.
 */
function setup(poll) {
  const root = testTempDir("message-wait-watch-");
  const box = join(root, "box");
  const sessions = join(root, "sessions");
  mkdirSync(sessions, { recursive: true });
  const { RISA_SESSION_PID: _, ...inherited } = process.env;
  const env = {
    ...inherited,
    RISA_SESSION_NAME: "coordinator",
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MESSAGES_POLL_MS: String(poll),
    RISA_MACHINE_NAME: "test-machine",
  };
  return { root, box, sessions, env };
}

/** Resolves once TEST holds, looking every 20 ms; fails past MS, scaled for the load. */
async function until(test, ms, what) {
  const end = Date.now() + scaledWait(ms);
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Starts `messages --wait` on ROOT with ENV (NODE_ARGS before the CLI) in a group of its own,
 * killed past LIMIT_MS; `exited` resolves with its exit and what it printed.
 */
function startWait(root, env, nodeArgs = []) {
  const child = spawnGroup("node", [...nodeArgs, CLI, "messages", "--wait", "--main", root], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    limit: Math.floor(LIMIT_MS / 1000),
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d) => (stdout += d));
  child.stderr?.on("data", (d) => (stderr += d));
  /** @type {Promise<{ code: number | null, signal: string | null, stdout: string, stderr: string }>} */
  const exited = new Promise((resolve) =>
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr })),
  );
  return { child, exited };
}

/**
 * A preload in ROOT that, past the waiter's first fs.watch call, writes ARMED on the next
 * turn: the waiter arms its watch and makes its first pass in one turn, so a message made
 * after ARMED can only come to it by the watch or the interval. With WATCH `told` the watch, if
 * on ROOT's mailbox, reports once the file `${armed}.notice` is there, and only then; with
 * `silent` it never reports; with `throw` it throws instead. Returns the node argument that
 * loads it.
 */
function armedPreload(root, armed, watch) {
  const preload = join(root, "armed.mjs");
  writeFileSync(
    preload,
    `import fs from "node:fs";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
const told = (dir, notice) => {
  if (dir !== ${JSON.stringify(join(root, "box"))}) return;
  const look = setInterval(() => {
    if (!fs.existsSync(${JSON.stringify(`${armed}.notice`)})) return;
    clearInterval(look);
    notice("rename", null);
  }, 20).unref();
};
fs.watch = (dir, notice) => {
  setImmediate(() => fs.writeFileSync(${JSON.stringify(armed)}, ""));
  ${{ told: "told(dir, notice);", silent: "", throw: 'throw new Error("no watch on this platform");' }[watch]}
  return Object.assign(new EventEmitter(), { close() {} });
};
syncBuiltinESMExports();
`,
  );
  return `--import=${pathToFileURL(preload).href}`;
}

/**
 * Waits on ROOT's mailbox BOX with ENV (its watch WATCH, as armedPreload's): once the waiter
 * has armed its watch and made its first pass, and AFTER_MS more, a message is made there and
 * a `told` watch gives its notice; returns what the waiter printed, failing unless it exits 0
 * with nothing on stderr.
 */
async function waitAndSend(root, box, env, watch, afterMs = 0) {
  const armed = join(root, "armed");
  const { exited } = startWait(root, env, [armedPreload(root, armed, watch)]);
  let done = false;
  void exited.then(() => (done = true));
  await until(() => done || existsSync(armed), 15_000, "the waiter's first pass");
  if (afterMs) await new Promise((resolve) => setTimeout(resolve, afterMs));
  expect(done).toBe(false);
  createMessage(box, { from, to: "lighthouse", text: "the tide is in" });
  writeFileSync(`${armed}.notice`, "");
  const r = await exited;
  expect(r.stderr).toBe("");
  expect(r).toMatchObject({ code: 0, signal: null });
  return r.stdout;
}

describe("messages --wait", () => {
  it("wakes on a message made in the mailbox, well before a 60 s interval", async () => {
    const { root, box, sessions, env } = setup(INTERVAL_MS);
    liveRecord(sessions, "coordinator", "coordinator");
    // Past the settle window and its last read, so its reads can't stand in for the watch.
    const out = await waitAndSend(root, box, env, "told", WATCH_SETTLE_MS + 2 * WATCH_SETTLE_POLL_MS);
    expect(out).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}the tide is in$/m);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });

  it("falls back to the interval when the watch throws", async () => {
    const { root, box, sessions, env } = setup(200);
    liveRecord(sessions, "coordinator", "coordinator");
    const out = await waitAndSend(root, box, env, "throw");
    expect(out).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}the tide is in$/m);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });

  it("finds a message made while the watch is still starting, before a 60 s interval (RISA-3741)", async () => {
    const { root, box, sessions, env } = setup(INTERVAL_MS);
    liveRecord(sessions, "coordinator", "coordinator");
    const out = await waitAndSend(root, box, env, "silent", 100);
    expect(out).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}the tide is in$/m);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });

  it("prints a message already undelivered when the wait starts at once", async () => {
    const { root, box, sessions, env } = setup(INTERVAL_MS);
    liveRecord(sessions, "coordinator", "coordinator");
    createMessage(box, { from, to: "lighthouse", text: "already here" });
    const r = await startWait(root, env).exited;
    expect(r).toMatchObject({ code: 0, signal: null });
    expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
    expect(listMessages(box)[0].deliveredAt).toBeTruthy();
  });
});

// The caller's mailbox (message.mjs readerOf) and a watch's once-per-session rule
// (messages.mjs isShownTo, markShown): a session record in a temp records folder names
// the session and its start, its process live.
describe("the caller's mailbox", () => {
  /** setup's, as session NAME of KIND started now, its process live (its record written). */
  function asSession(name, kind = "prd") {
    const s = setup(INTERVAL_MS);
    const pid = liveRecord(s.sessions, name, kind);
    const env = { ...s.env, RISA_SESSION_NAME: name };
    return { ...s, pid, env, mine: sessionMailbox(s.root, name, env) };
  }
  const run = (env, root, args) =>
    runGroup("node", [CLI, "messages", ...args, "--main", root], { encoding: "utf8", limit: 15, env });

  it("a named session reads its own mailbox, never the project's, and --done marks there", async () => {
    const { root, box, env, mine } = asSession("prd-alpha");
    createMessage(box, { from, to: "sample", text: "for the project" });
    createMessage(mine, { from, to: "sample", text: "for prd-alpha", session: "prd-alpha" });
    const r = await startWait(root, env).exited;
    expect(r).toMatchObject({ code: 0, signal: null });
    expect(r.stdout).toMatch(/for prd-alpha$/m);
    expect(r.stdout).not.toMatch(/for the project/);
    expect(listMessages(box)[0].deliveredAt).toBeNull();
    expect(run(env, root, ["--done", "m1"]).status).toBe(0);
    expect(listMessages(mine)).toEqual([]);
    expect(listMessages(box)).toHaveLength(1);
  });

  it("a message the hook showed is not shown again by the same session's watch; a later session sees it", async () => {
    const { root, box, env, sessions, pid } = asSession("backlog", "backlog");
    createMessage(box, { from, to: "sample", text: "older mail" });
    const transcript = join(root, "s1.jsonl");
    writeFileSync(
      transcript,
      JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 1 } } }) + "\n",
    );
    const hookEnv = {
      ...env,
      HOME: root,
      RISA_MACHINE_CONFIG: "",
      RISA_ACCOUNT_STATE: "",
      RISA_SESSION_PID: String(pid),
    };
    const shown = runGroup("node", [CONTEXT, "hook"], {
      input: JSON.stringify({ transcript_path: transcript }),
      encoding: "utf8",
      limit: 15,
      env: hookEnv,
    });
    expect(shown.stdout).toMatch(/older mail/);
    expect(listMessages(box)[0]).toMatchObject({ doneAt: null, deliveredAt: expect.any(String) });

    // The same session's watch, with later mail waiting too: it prints the later mail at
    // once and exits, and a watch that showed the older again would print it beside it.
    createMessage(box, { from, to: "sample", text: "newer mail" });
    const again = await startWait(root, env).exited;
    expect(again).toMatchObject({ code: 0, signal: null });
    expect(again.stdout).toMatch(/^m2 {2}.*newer mail$/m);
    expect(again.stdout).not.toMatch(/older mail/);

    // A later backlog session: a new record, a new start.
    liveRecord(sessions, "backlog", "backlog");
    const later = await startWait(root, env).exited;
    expect(later).toMatchObject({ code: 0, signal: null });
    expect(later.stdout).toMatch(/older mail$/m);
  });

  it("a headless slice with a messages --wait in the background is not idle, and that wait takes its message (RISA-3762)", async () => {
    const { root, sessions, env: base } = setup(INTERVAL_MS);
    const name = "slice-t1-5";
    const pid = liveProcess();
    const record = { kind: "slice", topic: "t1", headless: "true", started: new Date().toISOString(), pid };
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record));
    const env = { ...base, RISA_SESSION_NAME: name };
    const mine = sessionMailbox(root, name, env);
    const beats = join(root, ".heartbeat", name);
    mkdirSync(beats, { recursive: true });
    const at = new Date(Date.now() - 60_000).toISOString();
    const beat = (/** @type {Record<string, unknown>} */ extra) =>
      writeFileSync(
        join(beats, "session.json"),
        JSON.stringify({ pid, firstAt: at, busyAt: at, stoppedAt: at, running: {}, ...extra }),
      );
    beat({});
    expect(sliceIdle(sessions, name, record)).toEqual({ since: at });

    const armed = join(root, "armed");
    const { exited } = startWait(root, env, [armedPreload(root, armed, "silent")]);
    let done = false;
    void exited.then(() => (done = true));
    await until(() => done || existsSync(armed), 15_000, "the waiter's first pass");
    beat({ background: { b1: { command: "risa messages --wait", at } } });
    expect(sliceIdle(sessions, name, record)).toBeNull();
    expect(done).toBe(false);
    createMessage(mine, { from, to: "sample", text: "the lint again", session: name });
    const r = await exited;
    expect(r).toMatchObject({ code: 0, signal: null });
    expect(r.stdout).toMatch(/the lint again$/m);
    expect(listMessages(mine)[0].deliveredAt).toBeTruthy();
  });

  it("the tender marks a report done in the project mailbox", () => {
    const { root, box, env } = asSession("tender", "tender");
    createMessage(box, { from, to: "sample", text: "Report (fault) from other: a check hung" });
    expect(run(env, root, ["--done", "m1"]).status).toBe(0);
    expect(listMessages(box)).toEqual([]);
  });
});
