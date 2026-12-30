// A session replaced while its turn holds a phone message (RISA-5548): the real rotate-into.sh, `rotate --self`,
// `bye --hand-off` and `end --after-turn` from inside that turn, against test-support/rotate-fixture.mjs's
// throwaway repo. The session is a stub claude; its hand's part (the take, the Stop) is played here
// through the run file (chat-run.ts), or, in the first case, by the real hook beside a courier. The messages are fictional.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KEY_TEXT, envelope, switchedProject } from "../messaging/console-fixture.ts";
import { runCourier } from "../messaging/courier.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import {
  loops,
  main,
  newArgs,
  record,
  root,
  scripts,
  sessions,
  start,
  state,
  stub,
  until,
  useRotateSelf,
  waitSecs,
} from "../test-support/rotate-fixture.mjs";
import { runAsync } from "../test-support/run-async.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, testTempDir } from "../test-support/test-temp.mjs";
import { chatFacts } from "./chat-facts.ts";
import * as chat from "./chat-run.ts";
import { readRecord, writeRecord } from "./record.ts";
import { endCommand } from "./session-end.ts";

useRotateSelf();

// The session: told to go, it runs STUB_CMD through the front door as its turn's tool call, then stays until TERM.
const HOLDER = `#!/usr/bin/env bash
trap 'exit 143' TERM
touch "$STUB_STATE/up"
if [[ -n \${STUB_CMD:-} ]]; then
  until [[ -e $STUB_STATE/go || ! -d $STUB_STATE ]]; do sleep 0.05; done
  # Waited for, so a TERM lands at once.
  "$NODE" "$FRONT" $STUB_CMD > "$STUB_STATE/cmd.out" 2>&1 &
  wait $!
  echo "$?" > "$STUB_STATE/cmd.part"; mv "$STUB_STATE/cmd.part" "$STUB_STATE/cmd.code"
fi
while [[ -d $STUB_STATE ]]; do sleep 0.1; done
`;
let holder = "";
let sessionScript = "";
beforeAll(() => {
  mkdirSync(join(root, "holder"));
  holder = join(root, "holder", "claude-stub");
  writeFileSync(holder, HOLDER);
  chmodSync(holder, 0o755);
  // The starts whose words no case here reads: the prompt's, the fresh session's and the successor's.
  const opened = `#!/usr/bin/env bash\nmkdir -p "$STUB_STATE"\necho "$1" >> "$STUB_STATE/opened"\n`;
  sessionScript = readFileSync(scripts("sessions/session.sh"), "utf8");
  writeFileSync(scripts("prompt.sh"), "#!/usr/bin/env bash\necho a prompt\n");
  for (const f of ["sessions/session.sh", "sessions/open-session.sh"]) writeFileSync(scripts(f), opened);
});
beforeEach(() => rmSync(join(loops, chat.CHAT_FOLDER), { recursive: true, force: true }));

const more = () => ({
  RISA_CLAUDE_BIN: holder,
  RISA_SESSIONS_DIR: sessions,
  RISA_ASKS_DIR: join(root, "asks"),
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "lease"),
  RISA_END_WAIT: waitSecs(5),
  CLAUDE_JOB_DIR: "",
  CLAUDE_CODE_SESSION_ID: "",
});

/**
 * A live session of NAME, a KIND, in the turn t1, which holds message m1 when HOLDS. CMD: what its turn runs once `go`
 * is called. LIMIT: the wait's limit in ms, for what it runs. CODEX: its hand is a Codex companion's, which knows it by
 * its pid, and the message's text is with the program, not yet in the conversation.
 */
async function inTurn(name, { kind = "backlog", holds = true, cmd = "", limit = 0, codex = false } = {}) {
  mkdirSync(state, { recursive: true });
  const over = { ...more(), STUB_CMD: cmd, ...(limit ? { RISA_TEST_CHAT_CLOSE_MS: String(limit) } : {}) };
  const s = start(holder, [], over);
  const pid = /** @type {number} */ (s.child.pid);
  await until(() => existsSync(join(state, "up")));
  writeRecord(sessions, name, { pid, kind, remote: name, started: new Date().toISOString(), dir: main });
  // As the session's wrapper records its end.
  const ended = s.done.then(() => writeRecord(sessions, name, { ended: new Date().toISOString() }));
  const run = { sessions, name, launch: String(pid) };
  chat.reserveRun(run);
  const from = codex ? { socket: null, pid } : { socket: "/s/1.sock" };
  chat.bindRun(run, { conversation: "talk-1", ...from }, {}, {});
  chat.openTurn(run, "t1");
  if (holds) {
    expect(chat.beginTake(run, "k")).toBe("ok");
    chat.settleTake(run, "k", ["m1"]);
    codex ? chat.holdTake(run, "k") : chat.gaveTake(run, "k");
  }
  const read = (/** @type {string} */ f) =>
    existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : "";
  return {
    pid,
    run,
    ended,
    up: () => alive(pid),
    /** The turn's own Stop. */
    stop: () => (codex ? chat.endTurnOf(run, "t1", { answered: ["k"], left: [] }) : chat.endTurn(run)),
    /** What may never have been answered, as the courier will tell it. */
    left: () => chat.leftOf(sessions, name),
    opened: () => read("opened"),
    /** Its turn's command, run to its end: what it said. */
    go: async () => {
      writeFileSync(join(state, "go"), "");
      await until(() => existsSync(join(state, "cmd.code")) || !alive(pid), 30_000);
      return read("cmd.out");
    },
  };
}

/**
 * A phone, a hub and this machine's courier for the case: SEND a message to NAME (its id), and NAME's own hook at an
 * event, the real script, in CONVERSATION with OVER in its environment: the text it adds.
 */
async function phone(name) {
  const home = testTempDir("rotate-chat");
  const { url, drop } = await freshHub(join(home, "hub"));
  const db = await connect(url);
  const project = await switchedProject(db);
  const env = childEnv({
    HOME: home,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: name,
    RISA_CONSOLE_DIR: home,
  });
  writeFileSync(join(home, "console.key"), KEY_TEXT);
  const stopped = new AbortController();
  const facts = {
    ...chatFacts(),
    machine: "galley",
    projects: () => [{ project, folder: sessions }],
    holders: async () => () => null,
  };
  const connection = async () => ({ ...db, end: async () => {}, abort: undefined });
  /** @type {string[]} */
  const said = [];
  const log = (/** @type {string} */ line) => void said.push(line);
  const ended = runCourier(facts, { env, signal: stopped.signal, log, connect: connection, passMs: 100 });
  onTestFinished(async () => {
    stopped.abort();
    await ended;
    await db.end?.();
    await drop();
  });
  const stateOf = (/** @type {string} */ id) => OPS["console.lookup"](db, { id });
  return {
    stateOf,
    send: async (/** @type {string} */ text) => {
      const e = envelope({ project, to: name, text });
      expect((await OPS["console.send"](db, e)).state).toBe("queued");
      return e.id;
    },
    hand: async (
      /** @type {"prompt" | "tool" | "stop"} */ word,
      /** @type {string} */ conversation,
      over,
      /** The launch's settings, whose own command for the event runs then. */
      settings = null,
    ) => {
      const event = { prompt: "UserPromptSubmit", tool: "PostToolUse", stop: "Stop" }[word];
      // Up as soon as the courier's pass has seen what waits, for a session that may take.
      const flag = chat.mailFlag(sessions, name);
      const waits = await OPS["console.queued"](db, { projects: [project] });
      const closing = readRecord(sessions, name)?.rotating;
      if (waits.rows.length && !closing) await until(() => existsSync(flag), 15_000);
      const input = {
        session_id: conversation,
        hook_event_name: event,
        prompt_id: `turn of ${conversation}`,
      };
      const own = (settings?.hooks[event] ?? [])
        .flatMap((/** @type {any} */ e) => e.hooks)
        .filter((/** @type {any} */ h) => h.command.includes("chat-hand.sh"));
      expect(own).toHaveLength(settings ? 1 : 0);
      const args = settings ? ["-c", own[0].command] : [join(import.meta.dirname, "chat-hand.sh"), word];
      const r = await runAsync("sh", args, {
        env: { ...env, ...over },
        input: JSON.stringify(input),
      });
      expect([r.status, r.stderr]).toEqual([0, ""]);
      const { hookSpecificOutput: out, systemMessage = "" } = JSON.parse(r.stdout || "{}");
      expect(systemMessage, said.join("\n")).toBe("");
      return String(out?.additionalContext ?? "");
    },
  };
}

/** Several of the wait's polls (rotate-facts.ts chat-close: 200 ms): it has asked again and again, and gone on waiting. */
const aFewPolls = () => new Promise((r) => setTimeout(r, 800));
/** The end put off for NAME, its output in LOG, has found the turn holding a message, and goes on waiting for it. */
const goesOnWaiting = async (/** @type {string} */ name, /** @type {"end" | "rotate"} */ log) => {
  const file = join(sessions, `${name}.${log}.log`);
  await until(
    () => existsSync(file) && readFileSync(file, "utf8").includes("waiting for its turn to end"),
    30_000,
  );
  await aFewPolls();
};

/**
 * The limit of the case that runs a whole replacement and then the successor's own hooks: nothing in it hangs, but it is
 * some 9 s of process starts alone, and five times that beside other tests on a busy machine (RISA-5707).
 */
const WHOLE_LIMIT = scaledWait(BASE.testTimeout * 3);

describe("the replacement script", () => {
  /** rotate-into.sh on S's session, as the dispatcher starts it. */
  const rotateInto = (s, extra = {}) => {
    const args = [scripts("sessions/rotate-into.sh"), s.run.name, String(s.pid), "--no-brief"];
    const r = start("bash", args, { ...more(), ...extra });
    let out = "";
    r.child.stdout.on("data", (d) => (out += d));
    return { done: r.done, waits: () => until(() => out.includes("waiting for its turn"), 30_000) };
  };

  it(
    "ends the old session only once the turn that holds a message is over; what comes meanwhile is its successor's",
    async () => {
      const m = await phone("backlog-harbor");
      // The successor is started for real, by session.sh and headless.ts, on the stub claude's background sessions.
      const opener = readFileSync(scripts("sessions/session.sh"), "utf8");
      writeFileSync(scripts("sessions/session.sh"), sessionScript);
      onTestFinished(() => writeFileSync(scripts("sessions/session.sh"), opener));
      const s = await inTurn("backlog-harbor", { holds: false });
      const old = { RISA_SESSION_PID: String(s.pid), CLAUDE_CODE_MESSAGING_SOCKET: "/s/1.sock" };
      const first = await m.send("is the oven hot?");
      expect(await m.hand("tool", "talk-1", old)).toContain("is the oven hot?");
      const r = rotateInto(s, { RISA_CLAUDE_BIN: stub });
      await r.waits();
      const late = await m.send("and the bread?");
      await aFewPolls();
      expect(s.up()).toBe(true);
      expect(chat.beginTake(s.run, "late")).toBe("closing");
      expect(await m.hand("tool", "talk-1", old)).toBe("");
      expect([newArgs(), (await m.stateOf(late)).state]).toEqual([[], "queued"]);
      expect(await m.hand("stop", "talk-1", old)).toBe("");
      const { code, stdout, stderr } = await r.done;
      expect(code, stdout + stderr).toBe(0);
      await s.ended;
      expect([s.up(), s.left()]).toEqual([false, []]);
      // Its hook as its own launch set it: the settings' command, in the settings' environment.
      const { launchId: run, sessionId: talk } = record("backlog-harbor");
      expect(chat.readRun({ ...s.run, launch: run })).toMatchObject({ conversation: null });
      const args = newArgs();
      const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
      const next = { ...settings.env, CLAUDE_CODE_MESSAGING_SOCKET: "/s/2.sock" };
      const text = await m.hand("prompt", talk, next, settings);
      expect(text).toContain("and the bread?");
      expect(text).not.toContain("oven");
      expect(await m.hand("stop", talk, next, settings)).toBe("");
      expect(await m.stateOf(first)).toMatchObject({ run: String(s.pid), unansweredAt: null });
      expect(await m.stateOf(late)).toMatchObject({ state: "claimed", run, unansweredAt: null });
    },
    WHOLE_LIMIT,
  );

  it("ends a Codex session only once its driver's end of the turn that holds the message is told", async () => {
    const s = await inTurn("backlog-harbor", { codex: true });
    const r = rotateInto(s);
    await r.waits();
    await aFewPolls();
    expect([s.up(), chat.beginTake(s.run, "late")]).toEqual([true, "closing"]);
    s.stop();
    const { code, stdout, stderr } = await r.done;
    expect(code, stdout + stderr).toBe(0);
    await s.ended;
    expect([s.up(), s.left()]).toEqual([false, []]);
  });

  it.each([
    ["once", 0],
    ["each time", 1],
  ])(
    "ends no background session by signal alone where the look before its stop fails %s (RISA-5708)",
    async (often, code) => {
      mkdirSync(state, { recursive: true });
      const name = "backlog-harbor";
      const bin = join(state, "bin");
      mkdirSync(bin);
      // ps fails for the stop alone, at its first call or at every one.
      writeFileSync(
        join(bin, "ps"),
        `#!/usr/bin/env bash
if [[ $(/bin/ps -o args= -p "$PPID") == *"headless.ts stop"* && ( ${code} == 1 || ! -e "$STUB_STATE/ps-failed" ) ]]; then
  touch "$STUB_STATE/ps-failed"
  exit 2
fi
exec /bin/ps "$@"
`,
      );
      chmodSync(join(bin, "ps"), 0o755);
      const old = start("bash", ["-c", 'exec -a "$0" sleep 300', join(state, "bg-session")]);
      const pid = /** @type {number} */ (old.child.pid);
      const row = {
        pid,
        id: "job-1",
        cwd: main,
        kind: "background",
        startedAt: Date.now(),
        sessionId: "talk-1",
      };
      writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
      const own = { headless: true, launchId: "launch-1", sessionId: "talk-1", bgId: "job-1", pid };
      const started = new Date().toISOString();
      writeRecord(sessions, name, { kind: "backlog", remote: name, dir: main, started, ...own });
      const run = { sessions, name, launch: "launch-1" };
      chat.reserveRun(run);
      chat.bindRun(run, { conversation: "talk-1", transcript: null, socket: "/s/old.sock" }, "", {});
      const r = rotateInto({ run, pid }, { RISA_CLAUDE_BIN: stub, PATH: `${bin}:${process.env.PATH}` });
      const { code: exit, stdout, stderr } = await r.done;
      expect(existsSync(join(state, "ps-failed"))).toBe(true);
      expect(exit, stdout + stderr).toBe(code);
      expect(stderr).not.toContain("by signal");
      expect(alive(pid)).toBe(often === "each time");
      if (code) {
        expect(stderr).toContain("nothing was ended");
        expect(readRecord(sessions, name)?.rotating).toBeFalsy();
        // It goes on, so it takes mail as before.
        expect(chat.readRun(run)?.closing).toBeNull();
      }
    },
  );

  it("leaves a session its service moved to another pid meanwhile running, and no longer marked as being replaced", async () => {
    mkdirSync(state, { recursive: true });
    const name = "backlog-harbor";
    const job = () => {
      const s = start("bash", ["-c", 'exec -a "$0" sleep 300', join(state, "bg-session")]);
      const pid = /** @type {number} */ (s.child.pid);
      const row = {
        pid,
        id: "job-1",
        cwd: main,
        kind: "background",
        startedAt: Date.now(),
        sessionId: "talk-1",
      };
      writeFileSync(join(state, "rows.json"), JSON.stringify([row]));
      return { ...s, pid };
    };
    const old = job();
    const now = { headless: true, launchId: "launch-1", sessionId: "talk-1", bgId: "job-1", pid: old.pid };
    writeRecord(sessions, name, {
      kind: "backlog",
      remote: name,
      dir: main,
      started: new Date().toISOString(),
      ...now,
    });
    const run = { sessions, name, launch: "launch-1" };
    chat.reserveRun(run);
    chat.bindRun(run, { conversation: "talk-1", socket: "/s/1.sock" }, {}, {});
    chat.openTurn(run, "t1");
    chat.beginTake(run, "k");
    chat.settleTake(run, "k", ["m1"]);
    const r = rotateInto({ run, pid: old.pid }, { RISA_CLAUDE_BIN: stub });
    await r.waits();
    expect(readRecord(sessions, name)?.rotating).toBe(true);
    const moved = job();
    old.child.kill("SIGKILL");
    await old.done;
    chat.endTurn(run);
    const { code, stderr } = await r.done;
    expect(code, stderr).toBe(1);
    expect(stderr).toContain("nothing was ended");
    expect([alive(moved.pid), newArgs()]).toEqual([true, []]);
    const after = readRecord(sessions, name);
    expect([after?.rotating, after?.ended]).toEqual([undefined, undefined]);
  });

  it("waits for nothing when the turn holds no message", async () => {
    const s = await inTurn("backlog-harbor", { holds: false });
    const { code, stdout, stderr } = await rotateInto(s).done;
    expect(code, stdout + stderr).toBe(0);
    expect(stdout).not.toContain("phone message");
    expect(s.up()).toBe(false);
  });

  it("ends a turn that never stops at the limit, its message told as maybe not answered", async () => {
    const s = await inTurn("backlog-harbor");
    const { code, stdout, stderr } = await rotateInto(s, { RISA_TEST_CHAT_CLOSE_MS: "1000" }).done;
    expect(code, stdout + stderr).toBe(0);
    expect(stdout).toContain("may not have been answered");
    expect([s.up(), s.left()]).toEqual([false, ["m1"]]);
  });

  it("asked for by the session itself returns inside the turn, and ends it after the turn", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "rotate --self" });
    expect(await s.go()).toContain("The hand-off started");
    await goesOnWaiting("backlog-harbor", "rotate");
    expect(s.up()).toBe(true);
    s.stop();
    await until(() => s.opened() !== "", 30_000);
    expect([s.up(), s.left()]).toEqual([false, []]);
  });
});

describe("a session that hands over by ending itself", () => {
  it("as the coordinator: its sign-off returns, it ends after the turn, and the successor opens", async () => {
    const s = await inTurn("coordinator", { kind: "coordinator", cmd: "bye --hand-off" });
    const out = await s.go();
    expect(out).toContain("This turn holds a phone message");
    await goesOnWaiting("coordinator", "end");
    expect([s.up(), s.opened()]).toEqual([true, ""]);
    expect(readRecord(sessions, "coordinator")?.selfEnded).toBeUndefined();
    s.stop();
    await until(() => s.opened() === "coordinator\n", 30_000);
    await s.ended;
    expect(s.left()).toEqual([]);
    expect(readRecord(sessions, "coordinator")?.selfEnded).toBeTruthy();
  });

  it("as the coordinator ends at once with no message, and the successor opens", async () => {
    const s = await inTurn("coordinator", { kind: "coordinator", cmd: "bye --hand-off", holds: false });
    expect(await s.go()).not.toContain("phone message");
    await until(() => s.opened() === "coordinator\n", 30_000);
    await s.ended;
    expect(s.left()).toEqual([]);
  });

  it("by `end --after-turn` ends after the turn's own Stop, with no successor", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end --after-turn" });
    expect(await s.go()).toContain("This turn holds a phone message");
    await goesOnWaiting("backlog-harbor", "end");
    expect(s.up()).toBe(true);
    s.stop();
    await s.ended;
    expect([s.left(), s.opened()]).toEqual([[], ""]);
    expect(readRecord(sessions, "backlog-harbor")?.selfEnded).toBeTruthy();
  });

  it("by `end --after-turn` ends at the limit in a turn that never stops, with no successor", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end --after-turn", limit: 1_000 });
    expect(await s.go()).toContain("This turn holds a phone message");
    await s.ended;
    expect([s.left(), s.opened()]).toEqual([["m1"], ""]);
    expect(readRecord(sessions, "backlog-harbor")?.selfEnded).toBeTruthy();
  });

  it("by `end --after-turn` ends at once with no message, and is itself, not the worktree's session it runs in the folder of", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end --after-turn", holds: false });
    writeRecord(sessions, "prd-ovens", { kind: "prd", pid: process.pid, dir: main });
    expect(await s.go()).not.toContain("phone message");
    await s.ended;
    expect(readRecord(sessions, "backlog-harbor")?.selfEnded).toBeTruthy();
    const other = readRecord(sessions, "prd-ovens");
    expect([other?.selfEnded, other?.ended]).toEqual([undefined, undefined]);
  });

  it("is never the worktree's session, asked for by a shell under no session of its own", async () => {
    writeRecord(sessions, "prd-ovens", { kind: "prd", pid: process.pid, dir: main });
    const args = [scripts("commands/end-front.ts"), "own", main, "prd-ovens", "--after-turn"];
    const { stdout } = await start(process.execPath, args, more()).done;
    expect(stdout).toContain("end_refused='this shell has no session of its own with a record'");
    expect(stdout).toContain("end_found=''");
    expect(readRecord(sessions, "prd-ovens")?.selfEnded).toBeUndefined();
  });

  it("put off, is that process's alone: its launch resumed under another pid is neither closed, marked nor stopped", async () => {
    const name = "backlog-harbor";
    const now = { headless: true, launchId: "launch-1", bgId: "job-2", pid: process.pid };
    writeRecord(sessions, name, { kind: "backlog", dir: main, ...now });
    const was = `launch-1.${process.pid + 1}`;
    const run = (f, ...args) => start(process.execPath, [scripts(f), ...args], more()).done;
    const [close, mark, stop, end] = await Promise.all([
      run("sessions/rotate-facts.ts", "chat-close", name, was),
      run("commands/end-front.ts", "named", main, name, "--turn-over", was),
      run("sessions/headless.ts", "stop", name, was),
      start("bash", [scripts("sessions/end-session.sh"), name, "--turn-over", was], more()).done,
    ]);
    expect([close.code, stop.code, end.code]).toEqual([3, 3, 1]);
    expect(mark.stdout).toContain("end_found=''");
    expect(end.stderr).toContain("nothing was ended");
    const after = readRecord(sessions, name);
    expect([after?.selfEnded, after?.ended]).toEqual([undefined, undefined]);
  });

  it("isn't marked on a record another process took while the mark was made", () => {
    vi.stubEnv("RISA_SESSIONS_DIR", sessions);
    const say = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => {
      vi.unstubAllEnvs();
      say.mockRestore();
    });
    writeRecord(sessions, "prd-ovens", { kind: "prd", headless: true, launchId: "launch-1", pid: 101 });
    const waitingIds = () => {
      writeRecord(sessions, "prd-ovens", { pid: 102 });
      return [];
    };
    endCommand(["named", main, "prd-ovens", "--turn-over", "launch-1.101"], { waitingIds });
    expect(say.mock.calls.join()).toContain("end_found=''");
    expect(readRecord(sessions, "prd-ovens")?.selfEnded).toBeUndefined();
  });

  it("is never another session", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end backlog-lantern --after-turn" });
    writeRecord(sessions, "backlog-lantern", { kind: "backlog", pid: process.pid, dir: main });
    expect(await s.go()).toContain("backlog-lantern isn't this shell's own session");
    expect(s.up()).toBe(true);
  });

  it("by a plain sign-off ends at once, its message told as maybe not answered", async () => {
    const s = await inTurn("coordinator", { kind: "coordinator", cmd: "bye" });
    await s.go();
    await s.ended;
    expect([s.left(), s.opened()]).toEqual([["m1"], ""]);
  });
});
