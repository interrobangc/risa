// A live coordinator is the mailbox's one reader (agent-roles slice 7): the context hook
// (context.mjs runHook's messages) and `messages --wait` (message.mjs) leave a waiting
// message to the coordinator while its record is live, and take it as today when it is
// dead. Each run is a child (runGroup) on a temp main checkout, mailbox and sessions
// folder; the live coordinator is a sleeping child under a record that started with it.
// With a live tender too (agent-roles-tender), the coordinator's hook leaves a fresh report
// to it (messages.mjs leftToTender): not printed, stamped delivered or counted as waiting.
// The backlog session's own folder (messages.mjs backlogMailbox, RISA-1761): the live
// coordinator's send to its own project and the wake of a wait the backlog session declared
// land there while a backlog session is live, and only the backlog session takes them; so
// does a send from a job the backlog session owns (its side session) or from a backlog task
// session (RISA-2211). A send is the signed envelope in the machine's outbox (its project's inbox
// store has `messages` on the hub, none reachable): its `session` is where the pickup files
// it, `backlog` for the backlog session's own folder, and `pickedUp` files the outbox that way.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { HOMES_FILE } from "./fleet/home.mjs";
import { MARKER_FILE, markerText } from "./store/live-backend.mjs";
import { entries, outboxDir } from "./asks/outbox.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { tell } from "./dispatch/job-watch.ts";
import { newRecord, writeRecord } from "./dispatch/job.mjs";
import { declare } from "./dispatch/job-watch-rules.mjs";
import { backlogMailbox, createMessage, listMessages, mailboxDir } from "./asks/messages.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTEXT = join(HERE, "sessions", "context.mjs");
const CLI = join(HERE, "asks", "message.mjs");
const MESSAGES = pathToFileURL(join(HERE, "asks", "messages.mjs")).href;
// The backlog session's pid: past any pid the OS hands out, so it is never live. A test
// that waits as the backlog session gives it a live one: an ended session's wait stops
// (RISA-2744).
const PID = 99_999_999;
// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
// A send with no hub reachable says so once on stderr; everything else there is a fault.
const unnoticed = (/** @type {string} */ stderr) =>
  stderr.replace(/^fleet: the hub can't serve the messages .*\n/m, "");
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

/** `messages --wait` run as NAME, on a mailbox with a message already waiting (LIMIT seconds). */
const wait = (s, name, limit = 30) =>
  runGroup("node", [CLI, "messages", "--wait", "--main", s.root], {
    encoding: "utf8",
    limit,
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

  it("messages --wait as the main backlog session keeps waiting, taking nothing; as the coordinator it prints and delivers", () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("backlog", "backlog", backlog.pid);
      s.send("already here");
      const r = wait(s, "backlog", 2);
      expect(r.error?.code).toBe("ETIMEDOUT");
      expect(r.stdout).toBe("");
      expect(s.delivered()).toEqual([]);
      const c = wait(s, "coordinator");
      expect(c.status).toBe(0);
      expect(c.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}already here$/m);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("a backlog session's wait begun before the coordinator came up leaves the batch and takes mail to the backlog", () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      // The wait starts with no coordinator record; a second later the record, then a
      // project message, then one to the backlog's own folder, which ends the wait.
      const create = `import { createMessage } from ${JSON.stringify(MESSAGES)};
createMessage(process.env.WAIT_BOX, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "the tide is in" });
createMessage(process.env.WAIT_OWN, { from: ${JSON.stringify(from)}, to: "lighthouse", text: "for the backlog" });`;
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
          WAIT_OWN: backlogMailbox(s.root),
          WAIT_RECORD: s.record("coordinator", "coordinator", live.pid),
          WAIT_CREATE: create,
        },
      });
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain("for the backlog");
      expect(r.stdout).not.toContain("the tide is in");
      expect(r.stdout).toMatch(/^exit 0$/m);
      expect(listMessages(s.box)).toHaveLength(1);
      expect(s.delivered()).toEqual([]);
    } finally {
      live.stop();
      backlog.stop();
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

  it("a message the ended coordinator's hook was shown still reaches the backlog session's hook (RISA-1670)", () => {
    const s = setup();
    const live = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.send("part 1");
      expect(noteOf(hook(s, "coordinator", live.pid))).toContain("part 1");
    } finally {
      live.stop();
    }
    s.write("coordinator", "coordinator", PID);
    s.send("part 2");
    const note = noteOf(hook(s, "backlog", PID));
    expect(note).toContain("part 1");
    expect(note).toContain("part 2");
    expect(noteOf(hook(s, "backlog", PID))).toBe("");
  });

  it("messages --wait as the backlog session prints and delivers as today", () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", PID);
      s.write("backlog", "backlog", backlog.pid);
      s.send("hello");
      const r = wait(s, "backlog");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^m1 {2}harbor@test-machine {2}.* ago {2}hello$/m);
      expect(s.delivered()).toEqual(["m1"]);
    } finally {
      backlog.stop();
    }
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

// ---- the backlog session's own folder (RISA-1761) ----

/**
 * SETUP's main checkout made a project named `lighthouse` on a machine config of its own, for
 * `message`: its inbox store a bare repo with `messages` on the hub and no hub reachable.
 */
function asProject(s) {
  const remote = join(s.root, "store.git");
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(s.root, "risa.json"),
    JSON.stringify({ ...fixture, name: "lighthouse", inbox: { repo: remote } }),
  );
  const machine = join(s.root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: s.root }] }));
  const env = {
    ...s.env,
    ...IDENTITY,
    HOME: join(s.root, "home"),
    RISA_CONFIG: join(s.root, "risa.json"),
    RISA_MACHINE_CONFIG: machine,
    RISA_INBOX_STORE: join(s.root, "clones"),
    RISA_HUB_URL: DEAD,
    RISA_MACHINE_KEY: join(s.root, "test-machine.key"),
  };
  const store = storeFor(remote, { env });
  const home = { machine: "test-machine", since: "2026-11-28T10:00:00Z" };
  store.write(HOMES_FILE, () => `${JSON.stringify({ lighthouse: home })}\n`, "homes", { log: () => {} });
  store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
  return env;
}

/** The signed envelopes in ENV's outbox, oldest first. */
const outboxOf = (env) => entries({ dir: outboxDir(env) }).sort((a, b) => a.sentAt.localeCompare(b.sentAt));

/** The outbox's texts and the session each is addressed to (null: the project's). */
const addressed = (env) => Object.fromEntries(outboxOf(env).map((e) => [e.text, e.session ?? null]));

/** Files the outbox as the pickup does: `backlog` in the backlog session's own folder, else the project mailbox. */
const pickedUp = (s, env) => {
  for (const e of outboxOf(env))
    createMessage(e.session === "backlog" ? backlogMailbox(s.root) : s.box, {
      from: e.from,
      to: e.to,
      text: e.text,
    });
};

/** `message lighthouse TEXT` run as NAME. */
const sendAs = (s, env, name, text) =>
  runGroup("node", [CLI, "message", "lighthouse", text, "--main", s.root], {
    encoding: "utf8",
    limit: 30,
    env: { ...env, RISA_SESSION_NAME: name },
  });

/** A `--tell backlog` wait declared by OWNER, ended with a result, in the main checkout's jobs folder; its tell run. */
function wakeFrom(s, owner) {
  const dir = join(s.root, ".loops", ".jobs");
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  const d = declare(["--for", "time:+1m", "--tell", "backlog"], { main: s.root, now });
  const id = `${owner}-wait`;
  writeRecord(dir, {
    ...newRecord({ id, label: d.label, cmd: d.cmd, cwd: d.cwd, owner, now, then: d.then, rearm: true }),
    watch: d.watch,
    state: "done",
    exit: 0,
  });
  writeFileSync(join(dir, `${id}.log`), "wait met: the tide turned\n");
  return tell(id, { dir, project: "lighthouse", machine: "test-machine" });
}

/** The env without RISA_MESSAGES_DIR: the project mailbox is the main checkout's, where a wake lands. */
const mainBox = (s) => {
  const { RISA_MESSAGES_DIR: _, ...env } = s.env;
  return { ...s, env };
};

describe("the backlog session's own folder", () => {
  it("a live coordinator's send to its own project goes there, to the backlog session's wait, done at once", () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const env = asProject(s);
      const r = sendAs(s, env, "coordinator", "item 12 is triaged");
      expect(unnoticed(r.stderr)).toBe("");
      expect(r.status).toBe(0);
      const own = backlogMailbox(s.root);
      expect(addressed(env)).toEqual({ "item 12 is triaged": "backlog" });
      // The coordinator's own report stays addressed to the project, the tender's and the coordinator's.
      expect(sendAs(s, env, "coordinator", REPORT).status).toBe(0);
      expect(addressed(env)).toEqual({ "item 12 is triaged": "backlog", [REPORT]: null });
      // Another session's send is still the project's, the coordinator's.
      expect(sendAs(s, env, "inbox", "a peer's note").status).toBe(0);
      expect(addressed(env)).toEqual({
        "item 12 is triaged": "backlog",
        [REPORT]: null,
        "a peer's note": null,
      });
      pickedUp(s, env);
      expect(listMessages(s.box).map((m) => m.text)).toEqual([REPORT, "a peer's note"]);
      expect(listMessages(own)).toHaveLength(1);
      // The coordinator's hook takes the report and the peer's note, not the backlog's.
      const c = hook(s, "coordinator", coord.pid);
      expect(noteOf(c)).toContain("a peer's note");
      expect(noteOf(c)).not.toContain("item 12");
      // The backlog session's wait takes its own, no yield line, and it is done.
      const w = wait(s, "backlog");
      expect(w.status).toBe(0);
      expect(w.stdout).toContain("item 12 is triaged");
      expect(listMessages(own)).toEqual([]);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, the coordinator's send is addressed to the project", () => {
    const s = setup();
    const coord = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      const env = asProject(s);
      const r = sendAs(s, env, "coordinator", "item 12 is triaged");
      expect(r.status).toBe(0);
      expect(addressed(env)).toEqual({ "item 12 is triaged": null });
    } finally {
      coord.stop();
    }
  });

  it("a backlog-declared wake reaches the backlog session's hook, done; a coordinator-declared one the coordinator", () => {
    const s = mainBox(setup());
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const own = backlogMailbox(s.root);
      expect(wakeFrom(s, "backlog")?.to).toBe("backlog");
      expect(listMessages(own)).toHaveLength(1);
      expect(listMessages(mailboxDir(s.root))).toEqual([]);
      expect(noteOf(hook(s, "coordinator", coord.pid))).toBe("");
      const b = hook(s, "backlog", backlog.pid);
      expect(noteOf(b)).toContain("backlog-wait");
      expect(listMessages(own)).toEqual([]);
      // One the coordinator declared lands in the project mailbox and reaches it.
      wakeFrom(s, "coordinator");
      expect(listMessages(own)).toEqual([]);
      expect(noteOf(hook(s, "backlog", backlog.pid))).toBe("");
      expect(noteOf(hook(s, "coordinator", coord.pid))).toContain("coordinator-wait");
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, a backlog-declared wake goes to the project mailbox", () => {
    const s = mainBox(setup());
    wakeFrom(s, "backlog");
    expect(listMessages(backlogMailbox(s.root))).toEqual([]);
    expect(listMessages(mailboxDir(s.root))).toHaveLength(1);
  });

  it("messages --done as the backlog session marks only the project mailbox's message of that id", () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const own = backlogMailbox(s.root);
      createMessage(own, { from, to: "lighthouse", text: "for the backlog alone" });
      s.send("for the project");
      const w = wait(s, "backlog");
      expect(w.stdout).toContain("for the backlog alone");
      expect(w.stdout).not.toContain("for the project");
      expect(listMessages(own)).toEqual([]);
      const d = runGroup("node", [CLI, "messages", "--done", "m1", "--main", s.root], {
        encoding: "utf8",
        limit: 30,
        env: { ...s.env, RISA_SESSION_NAME: "backlog" },
      });
      expect(d.status).toBe(0);
      expect(listMessages(s.box)).toEqual([]);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });
});

// ---- a sender the backlog session owns (RISA-2211) ----

/** `message lighthouse TEXT` run as the side session of a job OWNER started, its record in the jobs folder. */
function sendFromJob(s, env, owner, text) {
  const jobs = join(s.root, ".loops", ".jobs");
  mkdirSync(jobs, { recursive: true });
  const id = `${owner}-20261205-120000-abcd`;
  writeFileSync(join(jobs, `${id}.json`), JSON.stringify({ id, owner, kind: "agent", state: "running" }));
  return sendAs(s, { ...env, RISA_JOB_ID: id, RISA_JOBS_DIR: jobs }, `side-${id}`, text);
}

describe("a send from a session the backlog session owns", () => {
  it("a backlog side job's send reaches the backlog session's wait, never the coordinator; others' go to the project mailbox", () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const env = asProject(s);
      const own = backlogMailbox(s.root);
      expect(sendFromJob(s, env, "backlog", "the side check passed").status).toBe(0);
      expect(addressed(env)).toEqual({ "the side check passed": "backlog" });
      // A report from it stays the project's.
      expect(sendFromJob(s, env, "backlog", REPORT).status).toBe(0);
      // Side jobs the coordinator or an orchestrator own go to the project mailbox.
      expect(sendFromJob(s, env, "coordinator", "the coordinator's side note").status).toBe(0);
      expect(sendFromJob(s, env, "prd-tide", "the orchestrator's side note").status).toBe(0);
      expect(addressed(env)).toEqual({
        "the side check passed": "backlog",
        [REPORT]: null,
        "the coordinator's side note": null,
        "the orchestrator's side note": null,
      });
      pickedUp(s, env);
      expect(listMessages(s.box).map((m) => m.text)).toEqual([
        REPORT,
        "the coordinator's side note",
        "the orchestrator's side note",
      ]);
      expect(listMessages(own)).toHaveLength(1);
      expect(noteOf(hook(s, "coordinator", coord.pid))).not.toContain("the side check passed");
      const w = wait(s, "backlog");
      expect(w.status).toBe(0);
      expect(w.stdout).toContain("the side check passed");
      expect(listMessages(own)).toEqual([]);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("a backlog task session's send lands in the backlog folder; a plain requested backlog session's does not", () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const started = new Date().toISOString();
      writeFileSync(
        join(s.sessions, "backlog-sweep.json"),
        JSON.stringify({ pid: backlog.pid, kind: "backlog", role: "task", started }),
      );
      writeFileSync(
        join(s.sessions, "backlog-study.json"),
        JSON.stringify({ pid: backlog.pid, kind: "backlog", started }),
      );
      const env = asProject(s);
      expect(sendAs(s, env, "backlog-sweep", "the sweep is done").status).toBe(0);
      expect(sendAs(s, env, "backlog-study", "the study is done").status).toBe(0);
      expect(addressed(env)).toEqual({ "the sweep is done": "backlog", "the study is done": null });
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, a backlog side job's send is addressed to the project", () => {
    const s = setup();
    const coord = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      const env = asProject(s);
      expect(sendFromJob(s, env, "backlog", "the side check passed").status).toBe(0);
      expect(addressed(env)).toEqual({ "the side check passed": null });
    } finally {
      coord.stop();
    }
  });
});
