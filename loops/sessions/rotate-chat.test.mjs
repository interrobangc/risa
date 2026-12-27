// A session replaced while its turn holds a phone message (RISA-5548): the real rotate-into.sh, `rotate --self`,
// `bye --hand-off` and `end --after-turn` from inside that turn, against test-support/rotate-fixture.mjs's
// throwaway repo. The session is a stub claude; its hand's part (the take, the Stop) is played here
// through the run file (chat-run.ts), as chat-hand.test.mjs tests it. The messages are fictional.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { envelope, switchedProject, takeAsk } from "../messaging/console-fixture.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import {
  loops,
  main,
  root,
  scripts,
  sessions,
  start,
  state,
  until,
  useRotateSelf,
  waitSecs,
} from "../test-support/rotate-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { alive, testTempDir } from "../test-support/test-temp.mjs";
import * as chat from "./chat-run.ts";
import { readRecord, writeRecord } from "./record.ts";

useRotateSelf();

// The session: told to go, it runs STUB_CMD through the front door as its turn's tool call, then stays until TERM.
const HOLDER = `#!/usr/bin/env bash
trap 'exit 143' TERM
touch "$STUB_STATE/up"
if [[ -n \${STUB_CMD:-} ]]; then
  until [[ -e $STUB_STATE/go ]]; do sleep 0.05; done
  # Waited for, so a TERM lands at once.
  "$NODE" "$FRONT" $STUB_CMD > "$STUB_STATE/cmd.out" 2>&1 &
  wait $!
  echo "$?" > "$STUB_STATE/cmd.part"; mv "$STUB_STATE/cmd.part" "$STUB_STATE/cmd.code"
fi
while :; do sleep 0.1; done
`;
let holder = "";
beforeAll(() => {
  mkdirSync(join(root, "holder"));
  holder = join(root, "holder", "claude-stub");
  writeFileSync(holder, HOLDER);
  chmodSync(holder, 0o755);
  // The starts whose words no case here reads: the prompt's, the fresh session's and the successor's.
  const opened = `#!/usr/bin/env bash\nmkdir -p "$STUB_STATE"\necho "$1" >> "$STUB_STATE/opened"\n`;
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
 * is called. LIMIT: the wait's limit in ms, for what it runs.
 */
async function inTurn(name, { kind = "backlog", holds = true, cmd = "", limit = 0, id = "m1" } = {}) {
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
  chat.bindRun(run, { conversation: "talk-1", socket: "/s/1.sock" }, {}, {});
  chat.openTurn(run, "t1");
  if (holds) {
    expect(chat.beginTake(run, "k")).toBe("ok");
    chat.settleTake(run, "k", [id]);
    chat.gaveTake(run, "k");
  }
  const read = (/** @type {string} */ f) =>
    existsSync(join(state, f)) ? readFileSync(join(state, f), "utf8") : "";
  return {
    pid,
    run,
    ended,
    up: () => alive(pid),
    /** The turn's own Stop. */
    stop: () => chat.endTurn(run),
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

/** A hub of the case's own. */
async function hub() {
  const { url, drop } = await freshHub(join(testTempDir("rotate-chat-hub"), "hub"));
  const db = await connect(url);
  onTestFinished(async () => {
    await db.end?.();
    await drop();
  });
  return db;
}

/** Longer than an end takes to come when nothing holds it back. */
const aWhile = () => new Promise((r) => setTimeout(r, 1_500));

describe("the replacement script", () => {
  /** rotate-into.sh on S's session, as the dispatcher starts it. */
  const rotateInto = (s, extra = {}) => {
    const args = [scripts("sessions/rotate-into.sh"), s.run.name, String(s.pid), "--no-brief"];
    const r = start("bash", args, { ...more(), ...extra });
    let out = "";
    r.child.stdout.on("data", (d) => (out += d));
    return { done: r.done, waits: () => until(() => out.includes("waiting for its turn"), 30_000) };
  };

  it("ends the old session only once the turn that holds a message is over; what comes meanwhile is its successor's", async () => {
    const db = await hub();
    const project = await switchedProject(db);
    const talk = (/** @type {string} */ launch, /** @type {string} */ conversation) =>
      takeAsk(project, { name: "backlog-harbor", launch, conversation });
    const send = async (/** @type {string} */ text) => {
      const e = envelope({ project, to: "backlog-harbor", text });
      await OPS["console.send"](db, e);
      return e;
    };
    const first = await send("is the oven hot?");
    expect((await OPS["console.take"](db, talk("launch-1", "talk-1"))).messages).toEqual([first]);
    const s = await inTurn("backlog-harbor", { id: first.id });
    const r = rotateInto(s);
    await r.waits();
    const late = await send("and the bread?");
    await aWhile();
    expect(s.up()).toBe(true);
    expect(chat.beginTake(s.run, "late")).toBe("closing");
    expect(s.opened()).toBe("");
    s.stop();
    const { code, stdout, stderr } = await r.done;
    expect(code, stdout + stderr).toBe(0);
    expect([s.up(), s.left(), s.opened()]).toEqual([false, [], "backlog-harbor\n"]);
    const next = { ...s.run, launch: "launch-2" };
    chat.reserveRun(next);
    chat.bindRun(next, { conversation: "talk-2", socket: "/s/2.sock" }, {}, {});
    expect(chat.beginTake(next, "late")).toBe("ok");
    const ask = talk("launch-2", "talk-2");
    expect((await OPS["console.take"](db, ask)).messages).toEqual([late]);
    expect((await OPS["console.take"](db, { ...ask, token: `${ask.token}-2` })).messages).toEqual([]);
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
    await aWhile();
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
    await aWhile();
    expect([s.up(), s.opened()]).toEqual([true, ""]);
    expect(readRecord(sessions, "coordinator")?.selfEnded).toBeUndefined();
    s.stop();
    await until(() => s.opened() === "coordinator\n", 30_000);
    await s.ended;
    expect(s.left()).toEqual([]);
    expect(readRecord(sessions, "coordinator")?.selfEnded).toBeTruthy();
  });

  it("as the coordinator ends at the limit in a turn that never stops, and the successor opens", async () => {
    const s = await inTurn("coordinator", { kind: "coordinator", cmd: "bye --hand-off", limit: 1_000 });
    expect(await s.go()).toContain("This turn holds a phone message");
    await until(() => s.opened() === "coordinator\n", 30_000);
    await s.ended;
    expect(s.left()).toEqual(["m1"]);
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
    await aWhile();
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

  it("by `end --after-turn` ends at once with no message", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end --after-turn", holds: false });
    expect(await s.go()).not.toContain("phone message");
    await s.ended;
    expect(readRecord(sessions, "backlog-harbor")?.selfEnded).toBeTruthy();
  });

  it("is itself, not the worktree's session it runs in the folder of", async () => {
    const s = await inTurn("backlog-harbor", { cmd: "end --after-turn", holds: false });
    writeRecord(sessions, "prd-ovens", { kind: "prd", pid: process.pid, dir: main });
    await s.go();
    await s.ended;
    expect(readRecord(sessions, "backlog-harbor")?.selfEnded).toBeTruthy();
    const other = readRecord(sessions, "prd-ovens");
    expect([other?.selfEnded, other?.ended]).toEqual([undefined, undefined]);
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
