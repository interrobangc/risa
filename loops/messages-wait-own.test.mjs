// The main backlog session's own folder (messages.mjs backlogMailbox) is always its wait's
// (RISA-2616): with a coordinator live its `messages --wait` keeps waiting past the project
// mailbox's mail, wakes on a message filed `--to backlog` and leaves the project's unread;
// with none it reads both. Its listing and `--done` read the own folder too. Each run is a
// child (runGroup) on a temp main checkout, mailbox and sessions folder; the live
// coordinator is a sleeping child under its record. No sleeps: a preload files the own
// message once the wait has watched the folder, after its first pass.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { waitForMessages, waitedSessionLive } from "./message.mjs";
import { backlogMailbox, createMessage, listMessages } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message.mjs");
const MESSAGES = pathToFileURL(join(HERE, "messages.mjs")).href;
// The backlog session's pid: past any pid the OS hands out, so it is never live. A test
// that waits as the backlog session gives it a live one: an ended session's wait stops
// (RISA-2744).
const PID = 99_999_999;
const from = { project: "harbor", machine: "test-machine", session: null };

/** A temp main checkout, its records (a backlog one), mailbox and own folder, and the env. */
function setup() {
  const root = testTempDir("messages-wait-own-");
  const sessions = join(root, ".loops", ".sessions");
  const box = join(root, "box");
  const own = backlogMailbox(root);
  mkdirSync(sessions, { recursive: true });
  const write = (name, kind, pid) =>
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid, kind, started: new Date().toISOString() }),
    );
  write("backlog", "backlog", PID);
  const env = {
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "60000",
    RISA_SESSION_NAME: "backlog",
  };
  const send = (dir, text) => createMessage(dir, { from, to: "lighthouse", text, storeId: null });
  /** `messages ARGS` run as the backlog session, with extra node ARGS first. */
  const run = (args, pre = []) =>
    runGroup("node", [...pre, CLI, "messages", ...args, "--main", root], {
      encoding: "utf8",
      limit: 30,
      env,
    });
  return { root, box, own, write, send, run };
}

/** A live process for a coordinator record: a sleep in a group of its own. */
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

describe("the backlog session's wait on its own folder", () => {
  it("with a coordinator live, keeps waiting past the project's mail and prints one filed --to backlog", () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("backlog", "backlog", backlog.pid);
      s.send(s.box, "for the coordinator");
      // Files the own message on the turn after the own folder's watch is set: the wait has
      // read both folders once by then and is waiting.
      const preload = join(s.root, "file-own.mjs");
      writeFileSync(
        preload,
        `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createMessage } from ${JSON.stringify(MESSAGES)};
const real = fs.watch;
fs.watch = (dir, ...rest) => {
  const w = real(dir, ...rest);
  if (dir === ${JSON.stringify(s.own)})
    setTimeout(() => createMessage(dir, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "for the backlog" }), 0);
  return w;
};
syncBuiltinESMExports();
`,
      );
      const r = s.run(["--wait"], [`--import=${pathToFileURL(preload).href}`]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/for the backlog$/m);
      expect(r.stdout).not.toMatch(/for the coordinator/);
      expect(listMessages(s.box)[0].deliveredAt).toBeNull();
      expect(listMessages(s.own)).toEqual([]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("with no coordinator, reads both: its own folder first, then the project's", () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      s.send(s.box, "for the project");
      s.send(s.own, "for the backlog");
      const first = s.run(["--wait"]);
      expect(first.status).toBe(0);
      expect(first.stdout).toMatch(/for the backlog$/m);
      const second = s.run(["--wait"]);
      expect(second.status).toBe(0);
      expect(second.stdout).toMatch(/for the project$/m);
      expect(listMessages(s.box)[0].deliveredAt).toBeTruthy();
    } finally {
      backlog.stop();
    }
  });

  it("the listing shows its own folder's undone message and --done marks it there", () => {
    const s = setup();
    s.send(s.own, "a peer's word");
    const listed = s.run([]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toMatch(/a peer's word$/m);
    expect(s.run(["--done", "m1"]).status).toBe(0);
    expect(listMessages(s.own)).toEqual([]);
  });
});

// RISA-2703, RISA-2699: a wait takes only mail addressed to it. The project mailbox holds a
// peer's message for the coordinator, a hotfix's own send to the coordinator and the
// coordinator's own send to its project; the coordinator is live.
describe("a wait takes only what is addressed to it", () => {
  const project = "lighthouse";
  /** The setup with the coordinator live and its mailbox filled; `wait` runs messages --wait as ENV says. */
  function coordinatorLive() {
    const s = setup();
    const live = liveProcess();
    s.write("coordinator", "coordinator", live.pid);
    const file = (session, text) =>
      createMessage(s.box, { from: { project, machine: "test-machine", session }, to: project, text });
    s.send(s.box, "a peer's word for the coordinator");
    file("hotfix-fictional", "the hotfix's own send to the coordinator");
    file("coordinator", "the coordinator's own send");
    const wait = (name, pre = []) =>
      runGroup("node", [...pre, CLI, "messages", "--wait", "--main", s.root], {
        encoding: "utf8",
        limit: 30,
        env: { ...setupEnv(s), RISA_SESSION_NAME: name },
      });
    return { ...s, live, wait };
  }
  const setupEnv = (s) => ({
    PATH: process.env.PATH,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: join(s.root, ".loops", ".sessions"),
    RISA_MESSAGES_DIR: s.box,
    RISA_CONSOLE_DIR: join(s.root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "60000",
  });

  it("a hotfix's wait with no session name prints and marks none of the project mailbox", () => {
    const s = coordinatorLive();
    try {
      // Ends the wait once it has watched the mailbox and made its first pass: a wait that
      // took the mail printed it and returned before this runs.
      const preload = join(s.root, "end-after-pass.mjs");
      writeFileSync(
        preload,
        `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = fs.watch;
fs.watch = (...args) => {
  const w = real(...args);
  setTimeout(() => process.stdout.write("", () => process.exit(0)), 0);
  return w;
};
syncBuiltinESMExports();
`,
      );
      const r = s.wait("", [`--import=${pathToFileURL(preload).href}`]);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("");
      expect(listMessages(s.box).map((m) => m.deliveredAt)).toEqual([null, null, null]);
    } finally {
      s.live.stop();
    }
  });

  it("the coordinator's wait takes both messages for it and never its own send", () => {
    const s = coordinatorLive();
    try {
      const r = s.wait("coordinator");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/a peer's word for the coordinator$/m);
      expect(r.stdout).toMatch(/the hotfix's own send to the coordinator$/m);
      expect(r.stdout).not.toMatch(/the coordinator's own send/);
      const own = listMessages(s.box).find((m) => m.from.session === "coordinator");
      expect(own?.deliveredAt).toBeNull();
    } finally {
      s.live.stop();
    }
  });
});

// RISA-2985 (m2082: ~90 idle waits stood, of sessions long gone): a wait checks its session on
// each poll. In process, on a 10 ms poll, the session a live sleep under its record.
describe("a wait whose session ends", () => {
  /** A record named slice-x for a live process; WAIT, its wait on an empty mailbox. */
  function waiting() {
    const s = setup();
    const proc = liveProcess();
    s.write("slice-x", "slice", proc.pid);
    const env = { RISA_SESSIONS_DIR: join(s.root, ".loops", ".sessions"), RISA_MESSAGES_POLL_MS: "10" };
    const live = waitedSessionLive(s.root, env, { session: "slice-x" });
    expect(live?.()).toBe(true);
    let polls = 0;
    /** Counts each poll's check, and runs AT once it reaches 3. @param {() => void} [at] */
    const wait = (at) =>
      waitForMessages(s.box, env, s.root, null, null, null, null, "slice-x", () => {
        if (++polls === 3) at?.();
        return Boolean(live?.());
      });
    return { ...s, proc, wait };
  }

  it("exits on the poll after its session's record ends, taking none of the mail that came with it", async () => {
    const s = waiting();
    try {
      const file = join(s.root, ".loops", ".sessions", "slice-x.json");
      const how = s.wait(() => {
        const record = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(file, JSON.stringify({ ...record, ended: new Date().toISOString() }));
        s.send(s.box, "mail after the end");
      });
      expect(await how).toBe("ended");
      expect(listMessages(s.box)[0].deliveredAt).toBeNull();
    } finally {
      s.proc.stop();
    }
  });

  it("a live one keeps waiting past empty polls and takes the next message", async () => {
    const s = waiting();
    try {
      expect(await s.wait(() => s.send(s.box, "mail for the live one"))).toBe("taken");
      expect(listMessages(s.box)[0].deliveredAt).toBeTruthy();
    } finally {
      s.proc.stop();
    }
  });
});
