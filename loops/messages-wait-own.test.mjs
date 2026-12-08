// The main backlog session's own folder (messages.mjs backlogMailbox) is always its wait's
// (RISA-2616): with a coordinator live its `messages --wait` keeps waiting past the project
// mailbox's mail, wakes on a message filed `--to backlog` and leaves the project's unread;
// with none it reads both. Its listing and `--done` read the own folder too. Each run is a
// child (runGroup) on a temp main checkout, mailbox and sessions folder; the live
// coordinator is a sleeping child under its record. No sleeps: a preload files the own
// message once the wait has watched the folder, after its first pass.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { backlogMailbox, createMessage, listMessages } from "./messages.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message.mjs");
const MESSAGES = pathToFileURL(join(HERE, "messages.mjs")).href;
// The backlog session's pid: past any pid the OS hands out, so it is never live.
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
    try {
      s.write("coordinator", "coordinator", live.pid);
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
    }
  });

  it("with no coordinator, reads both: its own folder first, then the project's", () => {
    const s = setup();
    s.send(s.box, "for the project");
    s.send(s.own, "for the backlog");
    const first = s.run(["--wait"]);
    expect(first.status).toBe(0);
    expect(first.stdout).toMatch(/for the backlog$/m);
    const second = s.run(["--wait"]);
    expect(second.status).toBe(0);
    expect(second.stdout).toMatch(/for the project$/m);
    expect(listMessages(s.box)[0].deliveredAt).toBeTruthy();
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
