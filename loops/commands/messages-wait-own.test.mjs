// The main backlog session's own folder (messages.ts backlogMailbox) is always its wait's
// (RISA-2616): with a coordinator live its `messages --wait` keeps waiting past the project
// mailbox's mail, wakes on a message filed `--to backlog` and leaves the project's unread;
// with none it reads both. Its listing and `--done` read the own folder too. Each run is a
// child (runGroup) on a temp main checkout, mailbox and sessions folder; the live
// coordinator is a sleeping child under its record. No sleeps: a preload files the own
// message once the wait has watched the folder, after its first pass, and gives the watch's
// notice itself (standInWatch). A send is the signed
// envelope in the machine's outbox (the project's inbox store has `messages` on the hub, none
// reachable); the waits read mailboxes, so each send is then filed as the pickup files it, in
// this process (fileHere). The
// mailboxes are on the file's one hub (test-support/hub-mailbox-fixture.ts), so a wait watches
// the marker's folder, the project mailbox, whichever session's box it reads.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { heldOf, readerOf } from "./message-facts.ts";
import { waitForMessages } from "../messaging/wait.ts";
import { waitedSessionLive } from "../sessions/waited-session.ts";
import { backlogMailbox, mailboxDir, markShown, sessionMailbox } from "../messaging/messages.ts";
import { fileHere, hereCall, hubMailbox, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { processOf } from "../shared/processes.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { idleWait } from "../test-support/idle-wait.ts";
import { unnoticed } from "../test-support/hub-notice.ts";

// The waits that run in this process ask the hub through one held thread (RISA-4582), not a node
// child per call; the CLI's runs are children and keep their own way.
const wire = vi.hoisted(() => ({ /** @type {any} */ held: null }));
vi.mock("../store/hub.ts", async (original) => {
  const real = /** @type {typeof import("../store/hub.ts")} */ (await original());
  /** @type {typeof real.hubCall} */
  const hubCall = (op, args, opts) => wire.held.call(op, args, opts);
  return { ...real, hubCall };
});

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "message-front.ts");
// The backlog session's pid: past any pid the OS hands out, so it is never live. A test
// that waits as the backlog session gives it a live one: an ended session's wait stops
// (RISA-2744).
const PID = 99_999_999;
// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const from = { project: "harbor", machine: "test-machine", session: null };

// Each wait, listing and CLI send is a child or more: a case with a few takes longer than the default.
vi.setConfig({ testTimeout: scaledWait(150_000) });

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
beforeAll(async () => {
  hub = await mailboxHub("messages-wait-own-hub-");
  // Imported here: it imports the mocked hub.ts.
  wire.held = (await import("../store/hub-worker.ts")).heldHub();
});
afterAll(async () => {
  wire.held?.drop();
  await hub?.drop();
});

/** A temp main checkout, its records (a backlog one), mailbox and own folder, and the env. */
function setup() {
  const root = testTempDir("messages-wait-own-");
  const sessions = join(root, ".loops", ".sessions");
  const moved = hubMailbox(root, { ...hub, machine: "test-machine" });
  const box = moved.box;
  const own = backlogMailbox(root);
  mkdirSync(sessions, { recursive: true });
  const write = (name, kind, pid) =>
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid, kind, started: new Date().toISOString() }),
    );
  write("backlog", "backlog", PID);
  const env = childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_DIR: box,
    RISA_CONSOLE_DIR: join(root, "console"),
    RISA_MACHINE_NAME: "test-machine",
    RISA_MESSAGES_POLL_MS: "60000",
    RISA_SESSION_NAME: "backlog",
    RISA_MESSAGES_WATCH: "off",
    ...moved.env,
  });
  /** Files TEXT in DIR (a mailbox of ROOT), as the pickup leaves it. */
  const send = (dir, text, extra = {}) =>
    fileHere(root, [{ dir, message: { from, to: "lighthouse", text, ...extra } }], env);
  /** `messages ARGS` run as the backlog session, with extra node ARGS first. */
  const run = (args, pre = []) =>
    runGroup("node", [...pre, CLI, "messages", ...args, "--main", root], {
      encoding: "utf8",
      limit: 30,
      env,
    });
  return { root, box, own, write, send, run, env, hubEnv: moved.env, project: moved.project };
}

/**
 * A preload's source whose fs.watch gives no notice but the test's: one the turn after the wait
 * watches DIR, its first pass made, which ends its settle window (its reads every 250 ms would
 * take the mail with no notice, RISA-3778); then, its second pass made, it runs ARMED (JS after IMPORTS, with `dir` and `notice`,
 * the watch's listener, in scope). macOS under load delivers a live watch's notice seconds
 * late or never, and these waits poll once a minute (RISA-3744).
 * @param {string} dir @param {string} armed @param {string} imports
 */
function standInWatch(dir, armed, imports) {
  return `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
${imports}
fs.watch = (dir, notice) => {
  if (dir === ${JSON.stringify(dir)}) setTimeout(() => {
    notice();
    setTimeout(() => {
      ${armed}
    }, 0);
  }, 0);
  return { on() {}, close() {} };
};
syncBuiltinESMExports();
`;
}

/**
 * Starts `messages --wait` as S's backlog session with node ARGS before the CLI, async in a
 * group of its own; `exited` resolves with its exit and output. `armed` resolves once the
 * preload wrote the file ARMED (its watch armed, its first pass made).
 */
function startRun(s, pre, armed) {
  const child = spawnGroup("node", [...pre, CLI, "messages", "--wait", "--main", s.root], {
    env: s.env,
    stdio: ["ignore", "pipe", "pipe"],
    limit: 60,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (d) => (stdout += d));
  child.stderr?.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) =>
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr })),
  );
  const ready = new Promise((resolve, reject) => {
    const look = setInterval(() => {
      if (existsSync(armed)) resolve(undefined);
      else return;
      clearInterval(look);
    }, 20);
    void exited.then(() => {
      clearInterval(look);
      reject(new Error(`the wait ended before it was armed:\n${stdout}${stderr}`));
    });
  });
  return { exited, ready };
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
  it("with a coordinator live, keeps waiting past the project's mail and prints one filed --to backlog", async () => {
    const s = setup();
    const live = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", live.pid);
      s.write("backlog", "backlog", backlog.pid);
      await s.send(s.box, "for the coordinator");
      // The own message is filed once the folder is watched: the wait has read both folders
      // by then and is waiting; the watch's notice is the test's (a file the preload sees).
      const armed = join(s.root, "armed");
      const preload = join(s.root, "file-own.mjs");
      writeFileSync(
        preload,
        standInWatch(
          mailboxDir(s.root),
          `fs.writeFileSync(${JSON.stringify(armed)}, "");
    const look = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(`${armed}.go`)})) return;
      clearInterval(look);
      notice();
    }, 20).unref();`,
          "",
        ),
      );
      const w = startRun(s, [`--import=${pathToFileURL(preload).href}`], armed);
      await w.ready;
      await s.send(s.own, "for the backlog");
      writeFileSync(`${armed}.go`, "");
      const r = await w.exited;
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/for the backlog$/m);
      expect(r.stdout).not.toMatch(/for the coordinator/);
      expect((await listHere(s.box))[0].deliveredAt).toBeNull();
      expect(await listHere(s.own)).toEqual([]);
    } finally {
      live.stop();
      backlog.stop();
    }
  });

  it("with no coordinator, reads both: its own folder first, then the project's", async () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      await s.send(s.box, "for the project");
      await s.send(s.own, "for the backlog");
      const first = s.run(["--wait"]);
      expect(first.status).toBe(0);
      expect(first.stdout).toMatch(/for the backlog$/m);
      const second = s.run(["--wait"]);
      expect(second.status).toBe(0);
      expect(second.stdout).toMatch(/for the project$/m);
      expect((await listHere(s.box))[0].deliveredAt).toBeTruthy();
    } finally {
      backlog.stop();
    }
  });

  it("ended by SIGTERM, says so and exits 143, its unprinted mail left for the next wait", async () => {
    const s = setup();
    const backlog = liveProcess();
    try {
      s.write("backlog", "backlog", backlog.pid);
      const log = join(s.root, ".loops", ".sessions", "backlog.log");
      writeFileSync(log, "started\n");
      // The message comes once the wait sleeps its 60 s interval, the signal after it (the test
      // files it, then lets the preload send it), so it is here before the handler runs.
      const armed = join(s.root, "armed");
      const preload = join(s.root, "file-then-term.mjs");
      writeFileSync(
        preload,
        idleWait(
          `fs.writeFileSync(${JSON.stringify(armed)}, "");
    const look = setInterval(() => {
      if (fs.existsSync(${JSON.stringify(`${armed}.go`)})) process.kill(process.pid, "SIGTERM");
    }, 20);`,
        ),
      );
      const w = startRun(s, [`--import=${pathToFileURL(preload).href}`], armed);
      await w.ready;
      await s.send(s.own, "just in time");
      writeFileSync(`${armed}.go`, "");
      const ended = await w.exited;
      expect([ended.status, ended.stdout]).toEqual([143, ""]);
      expect(ended.stderr).toMatch(
        /^messages: .*SIGTERM at \d{4}-\S+Z \(pid \d+, parent pid \d+, session backlog\).*wait any\)\n$/,
      );
      expect(readFileSync(log, "utf8")).toBe(`started\n${ended.stderr}`);
      expect((await listHere(s.own))[0].deliveredAt).toBeNull();
      expect(s.run(["--wait"]).stdout).toMatch(/just in time$/m);
    } finally {
      backlog.stop();
    }
  });

  it("the listing shows its own folder's undone message and --done marks it there", async () => {
    const s = setup();
    await s.send(s.own, "a peer's word");
    const listed = s.run([]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toMatch(/a peer's word$/m);
    expect(s.run(["--done", "m1"]).status).toBe(0);
    expect(await listHere(s.own)).toEqual([]);
  });
});

// RISA-2703, RISA-2699: a wait takes only mail addressed to it. The project mailbox holds a
// peer's message for the coordinator, a hotfix's own send to the coordinator and the
// coordinator's own send to its project; the coordinator is live.
describe("a wait takes only what is addressed to it", () => {
  /** The setup with the coordinator live and its mailbox filled; `wait` runs messages --wait as ENV says. */
  async function coordinatorLive() {
    const s = setup();
    // The project is the marker's: a moved box's mail is addressed to it.
    const project = s.project;
    const file = (session, text) =>
      s.send(s.box, text, { from: { project, machine: "test-machine", session }, to: project });
    await s.send(s.box, "a peer's word for the coordinator");
    await file("hotfix-fictional", "the hotfix's own send to the coordinator");
    await file("coordinator", "the coordinator's own send");
    const live = liveProcess();
    s.write("coordinator", "coordinator", live.pid);
    const wait = (name, pre = []) =>
      runGroup("node", [...pre, CLI, "messages", "--wait", "--main", s.root], {
        encoding: "utf8",
        limit: 30,
        env: { ...s.env, RISA_SESSION_NAME: name },
      });
    return { ...s, live, wait };
  }

  it("a hotfix's wait with no session name prints and marks none of the project mailbox", async () => {
    const s = await coordinatorLive();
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
      expect((await listHere(s.box)).map((m) => m.deliveredAt)).toEqual([null, null, null]);
    } finally {
      s.live.stop();
    }
  });

  it("the coordinator's wait takes both messages for it and never its own send", async () => {
    const s = await coordinatorLive();
    try {
      const r = s.wait("coordinator");
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/a peer's word for the coordinator$/m);
      expect(r.stdout).toMatch(/the hotfix's own send to the coordinator$/m);
      expect(r.stdout).not.toMatch(/the coordinator's own send/);
      const own = (await listHere(s.box)).find((m) => m.from.session === "coordinator");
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
    const env = {
      RISA_SESSIONS_DIR: join(s.root, ".loops", ".sessions"),
      RISA_MESSAGES_POLL_MS: "10",
      ...s.hubEnv,
    };
    const live = waitedSessionLive(s.root, env, { session: "slice-x" });
    expect(live?.()).toBe(true);
    let polls = 0;
    let busy = false;
    /** @type {unknown} */ let failed = null;
    /**
     * Counts each poll's check, and runs AT once it reaches 3; until AT has settled the mailbox
     * is another reader's, so the wait polls on and first sees all AT did at once.
     * @param {() => Promise<unknown>} at
     */
    const wait = (at) =>
      waitForMessages({
        dir: s.box,
        env,
        held: heldOf(s.root, env),
        reads: () => !busy,
        self: "slice-x",
        live: () => {
          if (failed) throw failed;
          if (++polls === 3) {
            busy = true;
            at().then(
              () => void (busy = false),
              (e) => void (failed = e),
            );
          }
          return Boolean(live?.());
        },
      });
    return { ...s, proc, wait };
  }

  it("exits on the poll after its session's record ends, taking none of the mail that came with it", async () => {
    const s = waiting();
    try {
      const file = join(s.root, ".loops", ".sessions", "slice-x.json");
      const how = s.wait(async () => {
        await s.send(s.box, "mail after the end");
        const record = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(file, JSON.stringify({ ...record, ended: new Date().toISOString() }));
      });
      expect(await how).toBe("ended");
      expect((await listHere(s.box))[0].deliveredAt).toBeNull();
    } finally {
      s.proc.stop();
    }
  });

  it("a live one keeps waiting past empty polls and takes the next message", async () => {
    const s = waiting();
    try {
      expect(await s.wait(() => s.send(s.box, "mail for the live one"))).toBe("taken");
      expect((await listHere(s.box))[0].deliveredAt).toBeTruthy();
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
const LAUNCH = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a9f";
const ORCH = "prd-documents";

/** @type {string | null} */
let storeTemplate = null;

/**
 * The sample's store: its home on this machine and the hub marker, written once per file
 * (a clone, two commits and pushes) and copied to REMOTE for each sample (RISA-3740).
 * @param {string} remote
 */
function sampleStore(remote) {
  if (!storeTemplate) {
    const root = realpathSync(tempDir("orchestrator-store-"));
    const bare = join(root, "store.git");
    expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", bare], { limit: 30 }).status).toBe(0);
    const env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_HUB_URL: DEAD,
    });
    const home = { machine: "test-machine", since: "2026-11-28T10:00:00Z" };
    const store = storeFor(bare, { env });
    store.write(HOMES_FILE, () => `${JSON.stringify({ sample: home })}\n`, "home", { log: () => {} });
    store.write(MARKER_FILE, () => markerText(["messages"]), "fixture marker", { log: () => {} });
    storeTemplate = bare;
  }
  cpSync(storeTemplate, remote, { recursive: true });
}

function sample() {
  const root = realpathSync(testTempDir("orchestrator-wait-"));
  const remote = join(root, "store.git");
  sampleStore(remote);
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
  const moved = hubMailbox(main, { ...hub, machine: "test-machine" });
  const sendEnv = childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home", "dead-hub"),
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    RISA_CONFIG: config,
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "test-machine",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MESSAGES_DIR: moved.box,
    RISA_SESSIONS_DIR: sessions,
    RISA_MESSAGES_POLL_MS: "60000",
    RISA_HUB_URL: DEAD,
    // No pickup pass: each wait's first would sleep 7 s in its retries of the dead hub (RISA-3446)
    // before it watches, and the tests file what a pickup would (RISA-3744).
    RISA_MESSAGES_WATCH: "off",
    RISA_MACHINE_KEY: join(root, "test-machine.key"),
  });
  // The waits and the filing reach the file's hub; the CLI's send keeps the dead one, its signed
  // envelope in the outbox.
  // Its HOME is its own: the dead hub's outage state never reaches the live hub's calls.
  const env = { ...sendEnv, HOME: join(root, "home"), ...moved.env };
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
  const send = async (to, text) => {
    const r = runGroup("node", [CLI, "message", "sample", text, "--to", to, "--main", main], {
      encoding: "utf8",
      limit: 30,
      env: { ...sendEnv, RISA_SESSION_NAME: "slice-documents-1" },
    });
    expect(unnoticed(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    // Signed in the outbox, addressed to the resolved session; then filed as the pickup does.
    const sent = entries({ dir: outboxDir(sendEnv) }).filter((e) => e.text === text);
    expect(sent).toMatchObject([{ to: "sample", text, session: to.replace(/^orchestrator:/, "prd-") }]);
    const dir = sessionMailbox(main, sent[0].session, env);
    const message = { from: sent[0].from, to: sent[0].to, text, session: sent[0].session };
    await fileHere(main, [{ dir, message }], env);
  };
  const landed = () => {
    record(ORCH, { kind: "prd", headless: true, launchId: LAUNCH });
    rmSync(join(sessions, `${ORCH}.pending`));
  };
  return { main, env: { ...env, RISA_SESSION_NAME: ORCH, RISA_SESSION_ID: LAUNCH }, send, landed };
}

describe("an orchestrator's wait begun before its record", () => {
  it("takes what is sent --to orchestrator:<topic> and --to prd-<topic>, though another reader stamped it, and leaves another session's", async () => {
    const s = sample();
    const box = sessionMailbox(s.main, ORCH, {});
    // As messages() makes it: no record yet, so no session to stamp shown.
    const { who } = readerOf(s.main, s.env);
    expect(who).toBeNull();
    const live = waitedSessionLive(s.main, s.env, { session: ORCH });
    // Once it has made its first pass, the mailbox is another reader's until the sends are all
    // in, so its next look sees them all.
    const env = { ...s.env, RISA_MESSAGES_POLL_MS: "10" };
    let passes = 0;
    let sending = false;
    const printed = [];
    const log = vi.spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)));
    try {
      // Its fourth pass that may take gives up: a wait that skips the mail ends rather than hangs.
      const counted = Object.assign(() => (sending || ++passes < 4) && !!live?.(), {
        who: () => live?.who() ?? null,
      });
      const wait = waitForMessages({
        dir: box,
        env,
        held: heldOf(s.main, env),
        reads: () => !sending,
        who,
        self: ORCH,
        live: counted,
      });
      sending = true;
      s.landed();
      await s.send("orchestrator:documents", "may slice 1 split the page?");
      // An earlier session of the orchestrator's name stamped it shown to itself (delivered).
      const earlier = { session: ORCH, started: "2026-12-01T00:00:00Z" };
      const shown = await markShown(box, await listHere(box), earlier, undefined, { hub: hereCall() });
      expect(shown).toHaveLength(1);
      await s.send(ORCH, "slice 1 is blocked");
      await s.send("slice-documents-1", "for the slice, not the orchestrator");
      sending = false;
      expect(await wait).toBe("taken");
    } finally {
      log.mockRestore();
    }
    const out = printed.join("\n");
    expect(out).toMatch(/may slice 1 split the page\?$/m);
    expect(out).toMatch(/slice 1 is blocked$/m);
    expect(out).not.toMatch(/for the slice/);
    expect((await listHere(sessionMailbox(s.main, "slice-documents-1", {})))[0].deliveredAt).toBeNull();
  });
});

// RISA-3407 (caretook m2618: two messages --to orchestrator:filters-later sat 20 minutes past
// the orchestrator's wait while `messages` listed both): a session's background task stopped
// leaves its `messages --wait` running, reparented to init. That orphan took the session's
// mail, stamping it shown, and printed it where no one reads; the session's next wait skipped
// it as shown. The orchestrator's record is live (this test's pid); each wait is the CLI run
// by a shell. Each step waits on its event, no clock of its own (RISA-3740): a preload
// connects to this test once the wait watches its mailbox, a byte sent back is the watch's
// notice, and the connection closes as the wait's process ends.
describe("an orchestrator's wait whose shell is gone", () => {
  /** S's orchestrator `messages --wait` run by a bash, once it watches its mailbox. */
  async function shellWait(s) {
    const root = dirname(s.main);
    const box = sessionMailbox(s.main, ORCH, {});
    const server = createServer();
    onTestFinished(() => void server.close());
    /** @type {Promise<import("node:net").Socket>} */
    const connected = new Promise((r) => server.once("connection", r));
    await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const preload = join(root, "mark-watch.mjs");
    writeFileSync(
      preload,
      standInWatch(
        mailboxDir(s.main),
        `net.connect(${port}, "127.0.0.1").on("error", () => {}).on("data", () => notice()).unref();`,
        `import net from "node:net";`,
      ),
    );
    const out = join(root, "wait.out");
    const shell = spawnGroup(
      "bash",
      [
        "-c",
        'node "$@" >"$OUT" 2>&1; echo "exit $?" >>"$OUT"',
        "wait",
        `--import=${pathToFileURL(preload).href}`,
        CLI,
        "messages",
        "--wait",
        "--main",
        s.main,
      ],
      { limit: 60, env: { ...s.env, OUT: out } },
    );
    const exited = new Promise((r) => shell.on("exit", r));
    const socket = await Promise.race([
      connected,
      exited.then(() => {
        throw new Error(`the wait ended before it watched its mailbox:\n${readFileSync(out, "utf8")}`);
      }),
    ]);
    const gone = new Promise((r) => socket.on("close", r));
    socket.on("error", () => {}).resume();
    const notify = () => void socket.write("!");
    return { shell, exited, gone, notify, out, box };
  }

  it("takes what is sent --to orchestrator:<topic> after it began", async () => {
    const s = sample();
    s.landed();
    const w = await shellWait(s);
    await s.send("orchestrator:documents", "may slice 3 split the filter?");
    w.notify();
    await w.exited;
    expect(readFileSync(w.out, "utf8")).toMatch(/may slice 3 split the filter\?\nexit 0\n$/);
  });

  it("stops once its shell is gone, taking nothing, and the next wait takes the mail at once", async () => {
    const s = sample();
    s.landed();
    const w = await shellWait(s);
    process.kill(/** @type {number} */ (w.shell.pid), "SIGKILL");
    await w.exited;
    await s.send("orchestrator:documents", "slice 5 is blocked");
    w.notify();
    await w.gone;
    expect((await listHere(w.box)).map((m) => m.deliveredAt)).toEqual([null]);
    const next = runGroup("node", [CLI, "messages", "--wait", "--main", s.main], {
      encoding: "utf8",
      limit: 30,
      env: s.env,
    });
    expect(unnoticed(next.stderr)).toBe("");
    expect(next.status).toBe(0);
    expect(next.stdout).toMatch(/slice 5 is blocked$/m);
  });
});
