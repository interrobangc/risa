// Resuming a headless Codex session (offload-codex-app-server-1 slice 5): ./session.sh --headless --cli
// codex --resume through ./headless.ts to the Codex runner's resume, against the fake app-server
// (test-support/fake-codex-app-server.ts) first on PATH as `codex`. A live driver takes the prompt as
// input (turn/start on an idle thread, turn/steer mid-turn), the record's pid and started untouched;
// a dead one is replaced by a driver from the kept spec that resumes the record's thread.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMessage, sessionMailbox } from "../messaging/messages.ts";
import { publishTurns } from "../messaging/turn-publish.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { endCodexRuns, runningIn } from "../test-support/codex-runs.ts";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { secs } from "../test-support/scaled-secs.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { activityRows } from "./activity.ts";
import { presenceFacts } from "./presence-facts.ts";

const compileCache = useCompileCache();

// The launch's wait for the thread and the child's limit, seconds: read once, as the case's own limit is, so
// each outlasts the one before whatever the load does (RISA-5598). The wait ends as the thread shows.
const WAIT = secs(30);
const LIMIT = 2 * WAIT;
vi.setConfig({ testTimeout: 3 * LIMIT * 1000, hookTimeout: scaledWait(BASE.hookTimeout) });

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
const NAME = "slice-T-1";
// Codex's thread id, as the fake app-server's thread/start gives it (fictional).
const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";

// The fake's cue: every turn ends as soon as it starts, so the thread goes idle.
const TURN_ENDS = {
  on: "turn/start",
  send: [
    { method: "turn/completed", params: { threadId: THREAD, turn: { id: "turn-1", status: "completed" } } },
  ],
};

let root, tool, project, state, sessions, env;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  runShort("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const session = (args, more = {}, name = NAME) =>
  runShort("bash", [join(tool, "loops/sessions/session.sh"), name, "--headless", "--cli", "codex", ...args], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, RISA_HEADLESS_WAIT: String(WAIT), ...more },
    limit: LIMIT,
  });
const launch = () => session(["--", "--model", "gpt-test", "a prompt"]);
/** A launch that came up, else its own words (RISA-5032). */
const launched = () => {
  const r = launch();
  expect(r.status, r.stderr).toBe(0);
};
const resume = (prompt) => session(["--resume", "--", prompt]);
const record = () => JSON.parse(readFileSync(join(sessions, `${NAME}.json`), "utf8"));
const headlessFile = (ext) => join(sessions, ".headless", `${NAME}.codex.${ext}`);
const driverState = () => JSON.parse(readFileSync(headlessFile("state.json"), "utf8"));
const sent = (method) => fakeRecord(join(state, "record.jsonl")).filter((m) => m.method === method);
const cue = (lines) =>
  writeFileSync(join(state, "script.jsonl"), lines.map((c) => JSON.stringify(c)).join("\n") + "\n");
/** Ends the run whose driver is PID, its chat's lock with it: the name can start again at once (RISA-5735). */
const endRun = (pid) => endCodexRuns([pid], join(project, ".loops"));
/** Waits for the driver's state file to say STATUS. */
const until = async (status) => {
  for (let i = 0; i < 200 && driverState().status !== status; i++)
    await new Promise((r) => setTimeout(r, 50));
  return driverState().status;
};

beforeAll(() => {
  root = realpathSync(tempDir("codex-resume-"));
  tool = join(root, "tool");
  project = join(root, "project");
  state = join(root, "state");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, LOOPS_COPY);
  const bins = join(root, "bin");
  mkdirSync(bins);
  codexShim(bins);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: "/acct/project" }] }));
  env = {
    ...process.env,
    ...compileCache(root),
    PATH: `${bins}:${process.env.PATH}`,
    HOME: join(root, "home"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: join(root, "no-claude"),
    RISA_MEMORY_SYNC: "off",
    FAKE_CODEX_RECORD: join(state, "record.jsonl"),
    FAKE_CODEX_SCRIPT: join(state, "script.jsonl"),
    FAKE_THREAD_ID: THREAD,
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
}, scaledWait(60_000));
afterAll(async () => {
  if (existsSync(headlessFile("state.json"))) await endRun(driverState().pid);
  removeTemp(root);
});
beforeEach(async () => {
  if (existsSync(headlessFile("state.json"))) await endRun(driverState().pid);
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  rmSync(join(project, ".loops"), { recursive: true, force: true });
});

describe("session.sh --headless --cli codex --resume", () => {
  // In one session, each send after the one before it is done: refused, then taken, then with no record written.
  it("on a live idle thread: a send that fails leaves the session as it was (RISA-5993); the next starts a turn, the record's pid and started untouched; and one whose start dies before it writes the record still opens it anew (RISA-5882)", async () => {
    cue([TURN_ENDS]);
    launched();
    const before = record();
    expect(await until("idle")).toBe("idle");

    const spec = readFileSync(headlessFile("spec.json"), "utf8");
    writeFileSync(headlessFile("spec.json"), "{");
    const failed = resume("more");
    writeFileSync(headlessFile("spec.json"), spec);
    expect(failed.status).not.toBe(0);
    expect(sent("turn/start")).toHaveLength(1);
    expect(record().opened).toBe(before.opened);

    // The fake gives each turn the next id: the second one's own end.
    const [end] = TURN_ENDS.send;
    const second = { threadId: THREAD, turn: { id: "turn-2", status: "completed" } };
    cue([{ ...TURN_ENDS, send: [{ ...end, params: second }] }]);
    const r = resume("mail is waiting");
    expect(r.status, r.stderr).toBe(0);
    const starts = sent("turn/start");
    expect(starts).toHaveLength(2);
    expect(starts[1].params).toMatchObject({ threadId: THREAD });
    expect(starts[1].params.input[0].text).toBe("mail is waiting");
    expect(sent("turn/steer")).toEqual([]);
    const after = record();
    expect(after.pid).toBe(before.pid);
    expect(after.started).toBe(before.started);
    expect(after.sessionId).toBe(THREAD);
    // An input is no reopen: the stuck watch's marker and the run's command stay the launch's.
    expect(after.reopened).toBeUndefined();
    expect(after.command).toBe(before.command);
    // The one driver still runs: nothing was replaced.
    expect(sent("thread/resume")).toEqual([]);
    expect(alive(before.pid)).toBe(true);

    for (let i = 0; i < 200 && driverState().turnId !== "turn-2"; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(await until("idle")).toBe("idle");
    const send = [join(tool, "loops/sessions/headless.ts"), "launch", NAME, "--resume", "--", "more"];
    const cut = runShort(process.execPath, send, {
      ...{ cwd: project, encoding: "utf8", limit: LIMIT },
      env: { ...env, RISA_SESSIONS_DIR: sessions, RISA_MAIN: project },
    });
    expect([cut.status, sent("turn/start").length], cut.stderr).toEqual([0, 3]);
    expect(Date.parse(record().opened)).toBeGreaterThan(Date.parse(after.opened));
  });

  it("steers a running turn", async () => {
    launched();
    const before = record();
    expect(await until("running")).toBe("running");

    const r = resume("one more thing");
    expect(r.status, r.stderr).toBe(0);
    const [steer] = sent("turn/steer");
    expect(steer?.params).toMatchObject({ threadId: THREAD, expectedTurnId: "turn-1" });
    expect(steer.params.input[0].text).toBe("one more thing");
    expect(sent("turn/start")).toHaveLength(1);
    expect(record()).toMatchObject({ pid: before.pid, started: before.started });
  });

  it("replaces a dead driver with one resuming the record's thread under the same launch id, the new pid recorded", async () => {
    launched();
    const before = record();
    await endRun(before.pid);

    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    const after = record();
    expect(after.pid).not.toBe(before.pid);
    expect(after.pid).toBe(driverState().pid);
    expect(alive(after.pid)).toBe(true);
    expect(after).toMatchObject({ sessionId: THREAD, launchId: before.launchId, cli: "codex" });
    // The thread resumed, never a new one: the launch's one thread/start is the only one.
    expect(sent("thread/resume").map((m) => m.params.threadId)).toEqual([THREAD]);
    expect(sent("thread/start")).toHaveLength(1);
    expect(sent("turn/start").at(-1).params.input[0].text).toBe("carry on");
    // The kept spec: the heartbeat's and hooks' id unchanged.
    const spec = JSON.parse(readFileSync(headlessFile("spec.json"), "utf8"));
    expect(spec.env.RISA_SESSION_ID).toBe(before.launchId);
    // It takes phone chat still, on the launch's own conversation file.
    expect(after.chat).toBe("1");
    expect(spec.chatFile).toBe(headlessFile(`chat-${before.launchId}.jsonl`));
    expect(spec.threadId).toBe(THREAD);
  });

  // RISA-6394: a hotfix begun in the sandbox stayed there when it was opened again on a release that gives it full access.
  it("works out access, hooks and the rest of a launch anew for an older release's spec, and keeps the thread, the model, the account and what the conversation knows by", async () => {
    const name = "hotfix-leak";
    const specFile = join(sessions, ".headless", `${name}.codex.spec.json`);
    const spec = () => JSON.parse(readFileSync(specFile, "utf8"));
    const pidNow = () => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8")).pid;
    const run = (...args) => {
      const r = session(args, {}, name);
      expect(r.status, r.stderr).toBe(0);
    };
    run("--", "--model", "gpt-test", "a prompt");
    try {
      const now = spec();
      expect(now.fullAccess).toBe(true);
      await endRun(pidNow());
      const { fullAccess: _, ...old } = now;
      const home = join(root, "other-codex");
      mkdirSync(home, { recursive: true });
      const had = {
        RISA_SESSION_ID: now.env.RISA_SESSION_ID,
        RISA_SWAP_SEEN: "machine:before",
        CODEX_HOME: home,
      };
      const env = { ...had, RISA_CONTEXT_HOOK: "/gone/context.ts" };
      writeFileSync(specFile, JSON.stringify({ ...old, env, hookArgs: ["--gone"], writable: ["/gone"] }));

      run("--resume", "--", "carry on");
      const after = spec();
      expect(after).toMatchObject({ fullAccess: true, threadId: THREAD, model: "gpt-test", env: had });
      expect(after.hookArgs).toEqual(now.hookArgs);
      expect(after.writable).toEqual(now.writable);
      expect(after.env.RISA_CONTEXT_HOOK).toBe(now.env.RISA_CONTEXT_HOOK);
      expect(sent("thread/resume").at(-1).params).toMatchObject({
        threadId: THREAD,
        sandbox: "danger-full-access",
      });
    } finally {
      await endRun(pidNow());
    }
  });

  it("resumes a record from before launchId's on its thread, that id standing in", async () => {
    launched();
    const { launchId: _gone, ...old } = record();
    writeFileSync(join(sessions, `${NAME}.json`), JSON.stringify(old));
    await endRun(old.pid);

    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    expect(sent("thread/resume").map((m) => m.params.threadId)).toEqual([THREAD]);
    expect(record()).toMatchObject({ pid: driverState().pid, sessionId: THREAD, launchId: THREAD });
  });

  it("gives a spec the release before wrote, which names no companion, the companion of this one", async () => {
    cue([TURN_ENDS]);
    launched();
    const before = record();
    await endRun(before.pid);
    const file = headlessFile("spec.json");
    const { companion: _, chatFile, ...old } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(old));

    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8")).companion).toEqual([
      process.execPath,
      join(tool, "loops/sessions/codex-companion.ts"),
      "--cli",
      "codex",
    ]);
    expect(JSON.parse(readFileSync(file, "utf8")).chatFile).toBe(chatFile);
    createMessage(sessionMailbox(project, NAME), {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text: "the lander is waiting",
      session: NAME,
    });
    const heard = () =>
      sent("turn/start").some((m) => m.params.input[0].text.includes("the lander is waiting"));
    for (let i = 0; i < 400 && !heard(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(heard()).toBe(true);
  });

  it("replaces a driver whose pid another process took (its start not the record's)", async () => {
    launched();
    const before = record();
    await endRun(before.pid);
    // The record names a running pid (this test's) whose start isn't the record's (an hour off).
    const file = join(sessions, `${NAME}.json`);
    const started = new Date(Date.now() - 3_600_000).toISOString();
    writeFileSync(file, JSON.stringify({ ...before, pid: process.pid, started }, null, 2));

    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    expect(sent("thread/resume").map((m) => m.params.threadId)).toEqual([THREAD]);
    expect(record().pid).toBe(driverState().pid);
    expect(record().pid).not.toBe(process.pid);
  });
});

describe("a Codex session's conversation on the hub (RISA-6043)", () => {
  let hub, db;
  beforeAll(async () => {
    hub = await freshHub(join(root, "hub"));
    db = await connect(hub.url);
  }, scaledWait(60_000));
  afterAll(async () => {
    await db?.end();
    await hub?.drop();
  });

  /** Codex's turn TURN of THREADID on a text that HAS these words: it holds WORDS (null: Codex gives the text back itself) and the answers SAID, then ends. */
  const talk = (threadId, turn, has, words, ...said) => ({
    on: "turn/start",
    has,
    send: [
      ...(words ? [{ type: "userMessage", id: `${turn}-u`, content: [{ type: "text", text: words }] }] : []),
      ...said.map((text, i) => ({ type: "agentMessage", id: `${turn}-a${i}`, text })),
    ]
      .map((item) => ({ method: "item/completed", params: { threadId, turnId: turn, item } }))
      .concat({ method: "turn/completed", params: { threadId, turn: { id: turn, status: "completed" } } }),
  });

  // A tender's scans, as commands/state-tender.ts makes them: `restart` is a new one, which remembers nothing.
  function tender(name) {
    let cursors = new Map();
    const call = (op, args) => OPS[op](db, args);
    return {
      restart: () => void (cursors = new Map()),
      async scan() {
        const rows = activityRows(sessions, { jobs: { main: project } });
        const facts = presenceFacts(rows, name, { machine: "galley", store: name, sessions: [] });
        await call("facts.publish", { machine: "galley", facts, ttlSec: 600 });
        const out = await publishTurns({
          scanned: [[name, rows]],
          dirs: new Map([[name, sessions]]),
          // Every file is from before the rows.
          at: Date.now() + 60_000,
          machine: "galley",
          cursors,
          call,
          log: () => {},
        });
        expect(out.failed).toBe(0);
      },
      /** The session's row in the console's list. */
      listed: async () =>
        (
          await db.query("select session, run, presence from fleet_read.session_list where project = $1", [
            name,
          ])
        ).map((r) => [r.session, r.run, r.presence]),
      /** What the console shows of the session: run by run, in the order of their numbers. */
      turns: async () =>
        (
          await db.query(
            `select run, role, text from fleet_read.session_turns t where project = $1 and session = $2
             order by (select min(seq) from fleet_read.session_turns f where f.project = t.project and f.run = t.run), n`,
            [name, NAME],
          )
        ).map((r) => [r.run, r.role, r.text.includes(MAIL) ? "mail" : r.text]),
    };
  }
  const waitFor = (/** @type {() => unknown} */ what) =>
    vi.waitFor(what, { timeout: WAIT * 1000, interval: 100 });
  /** Waits for the driver's turn N to be over: its state names it from its start on. */
  const settled = (n) =>
    waitFor(() => expect(driverState()).toMatchObject({ turnId: `turn-${n}`, status: "idle" }));
  /** The driver ended by SIGNAL, its files left as they are. */
  const end = async (signal) => {
    const { pid } = record();
    process.kill(-pid, signal);
    await waitFor(() => expect(runningIn([pid])).toEqual([]));
  };
  const MAIL = "the lander is waiting";
  const mail = () =>
    createMessage(sessionMailbox(project, NAME), {
      from: { project: "risa", machine: "fake-machine", session: "prd-fable" },
      to: "risa",
      text: MAIL,
      session: NAME,
    });
  const mailGiven = () =>
    [...sent("turn/start"), ...sent("turn/steer")].filter((m) => m.params.input[0].text.includes(MAIL));
  const FIRST = [
    [THREAD, "user", "a prompt"],
    [THREAD, "assistant", "Racked."],
    [THREAD, "assistant", "Topped."],
  ];
  const first = talk(THREAD, "turn-1", "a prompt", "a prompt", "Racked.", "Topped.");

  it.each([
    ["stopped for a restart", "SIGTERM"],
    ["killed", "SIGKILL"],
  ])("goes on in the same one after its driver was %s, its mail there once", async (_how, signal) => {
    const t = tender(`cellar-${signal}`);
    cue([first]);
    launched();
    await settled(1);
    await t.scan();
    expect([await t.turns(), await t.listed()]).toEqual([FIRST, [[NAME, THREAD, "idle"]]]);

    await end(signal);
    mail();
    // The machine is back before the session is, with a tender of its own.
    t.restart();
    await t.scan();
    await t.scan();
    expect([await t.turns(), await t.listed()]).toEqual([FIRST, []]);

    cue([
      talk(THREAD, "turn-1", "carry on", "carry on", "Corked."),
      talk(THREAD, "turn-2", MAIL, null, "Sealed."),
    ]);
    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    await settled(2);
    await t.scan();
    expect(await t.turns()).toEqual([
      ...FIRST,
      [THREAD, "user", "carry on"],
      [THREAD, "assistant", "Corked."],
      [THREAD, "user", "mail"],
      [THREAD, "assistant", "Sealed."],
    ]);
    expect(await t.listed()).toEqual([[NAME, THREAD, "idle"]]);
    expect(mailGiven()).toHaveLength(1);
  });

  it("handed over to a fresh session keeps what was said before, and its mail reaches the new one once", async () => {
    const t = tender("cellar-fresh");
    cue([first]);
    launched();
    await settled(1);
    await t.scan();
    await end("SIGTERM");
    mail();

    const next = "thread-next";
    cue([talk(next, "turn-1", "a brief", "a brief", "Read."), talk(next, "turn-2", MAIL, null, "Sealed.")]);
    const r = session(["--", "--model", "gpt-test", "a brief"], { FAKE_THREAD_ID: next });
    expect(r.status, r.stderr).toBe(0);
    await settled(2);
    await t.scan();
    expect(await t.turns()).toEqual([
      ...FIRST,
      [next, "user", "a brief"],
      [next, "assistant", "Read."],
      [next, "user", "mail"],
      [next, "assistant", "Sealed."],
    ]);
    expect(await t.listed()).toEqual([[NAME, next, "idle"]]);
    expect(mailGiven().map((m) => m.params.threadId)).toEqual([next]);
  });

  // NEXTN: the count its state holds, null for a broken one. UNSENT: whether its last turns are still in their file; "low": one numbered as an older release did.
  it.each([
    ["the low count of an older release, which began again at 0", 1, false],
    ["the low count of an older release, and a turn of that count not yet sent", 1, "low"],
    ["a broken state", null, false],
    ["a broken state, and turns not yet sent", null, true],
    ["a count past the clock, which was set back since", 2_000_000_000, false],
  ])("is shown on after a driver that left %s", async (_how, nextN, isUnsent) => {
    const t = tender(`cellar-left-${nextN}-${isUnsent}`);
    cue([first]);
    launched();
    await settled(1);
    if (isUnsent !== true) await t.scan();
    await end("SIGKILL");
    if (isUnsent !== true) await t.scan();
    expect(existsSync(headlessFile("turns.jsonl"))).toBe(isUnsent === true);
    if (isUnsent === "low") {
      const low = { run: THREAD, n: 0, role: "user", text: "unseen", at: new Date().toISOString() };
      writeFileSync(headlessFile("turns.jsonl"), JSON.stringify(low) + "\n");
    }
    const left = nextN === null ? "{" : JSON.stringify({ ...driverState(), nextN: { [THREAD]: nextN } });
    writeFileSync(headlessFile("state.json"), left);
    // Its companion was killed as it wrote the chat's file: that lock stands as the session is resumed.
    mkdirSync(join(dirname(sessions), ".chat", NAME, "lock"), { recursive: true });
    cue([talk(THREAD, "turn-1", "carry on", "carry on", "Corked.")]);
    const r = resume("carry on");
    expect(r.status, r.stderr).toBe(0);
    await settled(1);
    await t.scan();
    expect(await t.turns()).toEqual([
      ...FIRST,
      [THREAD, "user", "carry on"],
      [THREAD, "assistant", "Corked."],
    ]);
    if (nextN) expect(driverState().nextN[THREAD]).toBeGreaterThan(nextN);
  });
});
