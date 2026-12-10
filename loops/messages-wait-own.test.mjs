// The main backlog session's own folder (messages.mjs backlogMailbox) is always its wait's
// (RISA-2616): with a coordinator live its `messages --wait` keeps waiting past the project
// mailbox's mail, wakes on a message filed `--to backlog` and leaves the project's unread;
// with none it reads both. Its listing and `--done` read the own folder too. Each run is a
// child (runGroup) on a temp main checkout, mailbox and sessions folder; the live
// coordinator is a sleeping child under its record. No sleeps: a preload files the own
// message once the wait has watched the folder, after its first pass.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { HOMES_FILE } from "./home.mjs";
import { readerOf, waitForMessages, waitedSessionLive } from "./message.mjs";
import { backlogMailbox, createMessage, listMessages, markShown, sessionMailbox } from "./messages.mjs";
import { processOf } from "./sessions/sessions.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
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

// RISA-3185 (caretook: two messages --to orchestrator:documents sat 40 minutes past the
// orchestrator's wait, begun at its session's start, while `messages` listed both): a headless
// session's first wait starts before its record (RISA-3063), so it had no session to key its
// shown stamps on, and took a message any reader had stamped delivered (here an earlier session
// of its name) as its own. A temp sample project whose registry names `documents`, its home this
// machine; the sends are the CLI's, the wait in process as `messages --wait` runs it.
describe("an orchestrator's wait begun before its record", () => {
  const LAUNCH = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a9f";
  const ORCH = "prd-documents";

  function sample() {
    const root = realpathSync(testTempDir("orchestrator-wait-"));
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const main = join(root, "sample");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(join(sessions, ".headless"), { recursive: true });
    mkdirSync(join(main, "plans"));
    const config = join(main, "risa.json");
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      config,
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample.md" } }),
    );
    writeFileSync(
      join(main, "plans", "backlog.md"),
      "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| `documents` | — | — | — | — |\n",
    );
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
    const env = {
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_CONFIG: config,
      RISA_MACHINE_CONFIG: machine,
      RISA_MACHINE_NAME: "test-machine",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "box"),
      RISA_SESSIONS_DIR: sessions,
      RISA_MESSAGES_POLL_MS: "60000",
    };
    const home = { machine: "test-machine", since: "2026-11-28T10:00:00Z" };
    storeFor(remote, { env }).write(HOMES_FILE, () => `${JSON.stringify({ sample: home })}\n`, "home", {
      log: () => {},
    });
    // This test's own process stands in for both sessions' pids.
    const started = new Date(/** @type {any} */ (processOf(process.pid, Date.now())).startedMs).toISOString();
    const record = (name, extra = {}) =>
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: process.pid, started, ...extra }));
    record("slice-documents-1", { kind: "slice" });
    // The orchestrator's headless launch in flight: no record yet (RISA-3063).
    writeFileSync(join(sessions, `${ORCH}.pending`), JSON.stringify({ pid: process.pid, started }));
    writeFileSync(
      join(sessions, ".headless", `${ORCH}.settings.json`),
      JSON.stringify({ env: { RISA_SESSION_ID: LAUNCH } }),
    );
    const send = (to, text) => {
      const r = runGroup("node", [CLI, "message", "sample", text, "--to", to, "--main", main], {
        encoding: "utf8",
        limit: 30,
        env: { ...env, RISA_SESSION_NAME: "slice-documents-1" },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    };
    const landed = () => {
      record(ORCH, { kind: "prd", headless: true, launchId: LAUNCH });
      rmSync(join(sessions, `${ORCH}.pending`));
    };
    return { main, env: { ...env, RISA_SESSION_NAME: ORCH, RISA_SESSION_ID: LAUNCH }, send, landed };
  }

  it("takes what is sent --to orchestrator:<topic> and --to prd-<topic>, though another reader stamped it, and leaves another session's", async () => {
    const s = sample();
    const box = sessionMailbox(s.main, ORCH, {});
    // As messages() makes it: no record yet, so no session to stamp shown.
    const { who } = readerOf(s.main, s.env);
    expect(who).toBeNull();
    const live = waitedSessionLive(s.main, s.env, { session: ORCH });
    let passes = 0;
    const printed = [];
    const log = vi.spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)));
    try {
      // Its fourth pass gives up: a wait that skips the mail ends rather than hangs.
      const counted = Object.assign(() => ++passes < 4 && !!live?.(), { who: () => live?.who() ?? null });
      const wait = waitForMessages(box, s.env, s.main, null, null, who, null, ORCH, counted);
      s.landed();
      s.send("orchestrator:documents", "may slice 1 split the page?");
      // An earlier session of the orchestrator's name stamped it shown to itself (delivered).
      markShown(box, listMessages(box), { session: ORCH, started: "2026-12-01T00:00:00Z" });
      s.send(ORCH, "slice 1 is blocked");
      s.send("slice-documents-1", "for the slice, not the orchestrator");
      expect(await wait).toBe("taken");
    } finally {
      log.mockRestore();
    }
    const out = printed.join("\n");
    expect(out).toMatch(/may slice 1 split the page\?$/m);
    expect(out).toMatch(/slice 1 is blocked$/m);
    expect(out).not.toMatch(/for the slice/);
    expect(listMessages(sessionMailbox(s.main, "slice-documents-1", {}))[0].deliveredAt).toBeNull();
  });
});
