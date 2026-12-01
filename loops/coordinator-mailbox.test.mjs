// A live coordinator is the mailbox's one reader (agent-roles slice 7): the context hook
// (context.mjs runHook's messages) and `messages --wait` (message.mjs) leave a waiting
// message to the coordinator while its record is live, and take it as today when it is
// dead. Each run is a child (runGroup) on a temp main checkout, mailbox and sessions
// folder; the live coordinator is a sleeping child under a record that started with it.
// With a live tender too (agent-roles-tender), the coordinator's hook leaves a fresh report
// to it (messages.mjs leftToTender): not printed, stamped delivered or counted as waiting.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createMessage, listMessages } from "./messages.mjs";
import { YIELD_LINE } from "./message.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTEXT = join(HERE, "context.mjs");
const CLI = join(HERE, "message.mjs");
const MESSAGES = pathToFileURL(join(HERE, "messages.mjs")).href;
// The backlog session's pid: past any pid the OS hands out, so it is never live.
const PID = 99_999_999;
const from = { project: "harbor", machine: "test-machine", session: null };

/** A temp main checkout with its sessions folder and mailbox, and the env every child runs with. */
function setup() {
  const root = testTempDir("coordinator-mailbox-");
  const sessions = join(root, ".loops", ".sessions");
  const box = join(root, "box");
  mkdirSync(sessions, { recursive: true });
  const env = {
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "200",
  };
  const record = (name, kind, pid) => JSON.stringify({ pid, kind, started: new Date().toISOString() });
  const write = (name, kind, pid) => writeFileSync(join(sessions, `${name}.json`), record(name, kind, pid));
  write("backlog", "backlog", PID);
  const send = (text) => createMessage(box, { from, to: "lighthouse", text, storeId: null });
  const delivered = () =>
    listMessages(box)
      .filter((m) => m.deliveredAt)
      .map((m) => m.id);
  return { root, sessions, box, env, record, write, send, delivered };
}

/** A live process for a coordinator record: a sleep in a group of its own, stopped when the test ends. */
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

/** The context hook run as NAME (its record's pid PID). */
const hook = (s, name, pid) =>
  runGroup("node", [CONTEXT, "hook"], {
    input: JSON.stringify({}),
    encoding: "utf8",
    limit: 30,
    env: { ...s.env, RISA_SESSION_NAME: name, RISA_SESSION_PID: String(pid) },
  });

/** `messages --wait` run as NAME, on a mailbox with a message already waiting. */
const wait = (s, name) =>
  runGroup("node", [CLI, "messages", "--wait", "--main", s.root], {
    encoding: "utf8",
    limit: 30,
    env: { ...s.env, RISA_SESSION_NAME: name },
  });

const REPORT = "Report (fault) from harbor: the check lease never freed";

/** A mailbox of a fresh report and four plain messages: the hook takes three a call. */
const reportAndPlain = (s) => {
  s.send(REPORT);
  for (const text of ["one", "two", "three", "four"]) s.send(`plain ${text}`);
};

const noteOf = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "");

describe("with a live coordinator", () => {
  it("the hook run as the main backlog session delivers nothing; run as the coordinator it delivers", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send("the release tag moved to v2");
      const r = hook(s, "backlog", PID);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(s.delivered()).toEqual([]);
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain("m1 from harbor");
      expect(noteOf(c)).toContain("the release tag moved to v2");
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
    }
  });

  it("messages --wait as the main backlog session exits 0 with the line; as the coordinator it prints and delivers", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send("already here");
      const r = wait(s, "backlog");
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(YIELD_LINE);
      expect(s.delivered()).toEqual([]);
      const c = wait(s, "coordinator");
      expect(c.status).toBe(0);
      expect(c.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
    }
  });

  it("a backlog session's wait begun before the coordinator came up yields instead of taking the batch", () => {
    const s = setup();
    const live = liveProcess();
    try {
      // The wait starts with no coordinator record; a second later the record, then a message.
      const create = `import { createMessage } from ${JSON.stringify(MESSAGES)};
createMessage(process.env.WAIT_BOX, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "the tide is in" });`;
      const script = `node "$WAIT_CLI" messages --wait --main "$WAIT_MAIN" &
w=$!
sleep 1
printf '%s' "$WAIT_RECORD" > "$RISA_SESSIONS_DIR/coordinator.json"
node --input-type=module -e "$WAIT_CREATE"
wait $w
echo "exit $?"`;
      const r = runGroup("bash", ["-c", script], {
        encoding: "utf8",
        limit: 30,
        env: {
          ...s.env,
          RISA_SESSION_NAME: "backlog",
          WAIT_CLI: CLI,
          WAIT_MAIN: s.root,
          WAIT_BOX: s.box,
          WAIT_RECORD: s.record("coordinator", "coordinator", live.pid),
          WAIT_CREATE: create,
        },
      });
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain(YIELD_LINE);
      expect(r.stdout).not.toContain("the tide is in");
      expect(r.stdout).toMatch(/^exit 0$/m);
      expect(listMessages(s.box)).toHaveLength(1);
      expect(s.delivered()).toEqual([]);
    } finally {
      live.stop();
    }
  });

  it("with a live tender too, the coordinator's hook leaves the fresh report undelivered and uncounted", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("tender", "tender", live.pid);
      reportAndPlain(s);
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      const note = noteOf(c);
      expect(note).not.toContain(REPORT);
      expect(note).toContain("m2 from harbor");
      expect(note).toContain("m4 from harbor");
      expect(note).toContain("1 more waiting");
      expect(s.delivered()).toEqual(["m2", "m3", "m4"]);
      const again = hook(s, "coordinator", live.pid);
      expect(noteOf(again)).toContain("plain four");
      expect(noteOf(again)).not.toContain(REPORT);
      expect(noteOf(again)).not.toContain("more waiting");
      expect(s.delivered()).toEqual(["m2", "m3", "m4", "m5"]);
    } finally {
      live.stop();
    }
  });

  it("with a live tender and RISA_REPORT_MIN=0, the coordinator's hook delivers the report too", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("tender", "tender", live.pid);
      reportAndPlain(s);
      const c = hook({ ...s, env: { ...s.env, RISA_REPORT_MIN: "0" } }, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain(REPORT);
      expect(noteOf(c)).toContain("2 more waiting");
      expect(s.delivered()).toEqual(["m1", "m2", "m3"]);
    } finally {
      live.stop();
    }
  });

  it("with no tender record, the coordinator's hook delivers the report as any message", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send(REPORT);
      s.send("plain one");
      const c = hook(s, "coordinator", live.pid);
      expect(c.status).toBe(0);
      expect(noteOf(c)).toContain(REPORT);
      expect(noteOf(c)).toContain("plain one");
      expect(s.delivered()).toEqual(["m1", "m2"]);
    } finally {
      live.stop();
    }
  });
});

describe("with the coordinator's record dead", () => {
  it("the hook delivers to the backlog session as today", () => {
    const s = setup();
    s.write("coordinator", "coordinator", PID);
    s.send("hello");
    const r = hook(s, "backlog", PID);
    expect(r.status).toBe(0);
    expect(noteOf(r)).toContain("m1 from harbor");
    expect(s.delivered()).toEqual(["m1"]);
  });

  it("messages --wait as the backlog session prints and delivers as today", () => {
    const s = setup();
    s.write("coordinator", "coordinator", PID);
    s.send("hello");
    const r = wait(s, "backlog");
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(YIELD_LINE);
    expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}hello$/m);
    expect(s.delivered()).toEqual(["m1"]);
  });

  it("with a live tender, the backlog session's hook delivers a fresh report as today", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", PID);
      s.write("tender", "tender", live.pid);
      s.send(REPORT);
      const r = hook(s, "backlog", PID);
      expect(r.status).toBe(0);
      expect(noteOf(r)).toContain(REPORT);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
    }
  });
});
