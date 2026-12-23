// The backlog session's own folder (messages.ts backlogMailbox, RISA-1761): the live
// coordinator's send to its own project and the wake of a wait the backlog session declared
// land there while a backlog session is live, and only the backlog session takes them; so
// does a send from a job the backlog session owns (its side session) or from a backlog task
// session (RISA-2211). A send is the signed envelope in the machine's outbox (its project's inbox
// store has `messages` on the hub, none reachable): its `session` is where the pickup files
// it, `backlog` for the backlog session's own folder, and `pickedUp` files the outbox that way.
// The mailboxes are on the file's one hub (test-support/hub-mailbox-fixture.ts); a filing is
// this machine's pickup (pickupHere). The live coordinator's reading: coordinator-mailbox.test.mjs;
// the fixture: test-support/mailbox-fixture.ts.
// A dead-hub send is cheap (the connect is refused at once); its node start and the project's
// store were the cost, so the file has one store and only the first case sends through the CLI
// (RISA-4545).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { entries, outboxDir } from "../messaging/outbox.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { jobsIn, writeRecord } from "../test-support/job-record.ts";
import { unnoticed } from "../test-support/hub-notice.ts";
import { callerSession } from "../sessions/caller-session.ts";
import { sendResultHere } from "./message-send.ts";
import { tell } from "../messaging/wait-tell.ts";
import { nameOf } from "../roles/door.ts";
import { backlogLiveIn } from "../sessions/coordinator-live.ts";
import { waitRecord } from "../test-support/wait-record.ts";
import { backlogMailbox, mailboxDir } from "../messaging/messages.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { fileHere, listHere, mailboxHub, pickupHere } from "../test-support/hub-mailbox-fixture.ts";
import {
  CLI,
  REPORT,
  from,
  liveProcess,
  setup as setupOn,
  strayStores,
  wait,
} from "../test-support/mailbox-fixture.ts";

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
/** @type {{ dir: string, remote: string, clones: string }} */ let store;
beforeAll(async () => {
  store = lighthouseStore();
  hub = await mailboxHub("coordinator-mailbox-backlog-hub-");
});
afterAll(async () => {
  if (store) removeTemp(store.dir);
  await hub?.drop();
});
// The CLI's node starts, and the hub children they run, share one compile cache (RISA-4495).
const compileCache = useCompileCache();
const setup = () => {
  const s = setupOn(hub);
  Object.assign(s.env, compileCache(s.root));
  return s;
};

// No case clones into its home's default inbox store, the account's ~/.risa/inbox-store
// outside a test (RISA-3987).
afterEach(() => expect(strayStores()).toEqual([]));

// Nothing listens on port 1: every send queues in the outbox.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};

/**
 * The file's one inbox store: a bare repo with `lighthouse` at home on test-machine and
 * `messages` on the hub, and the folder of its clone, made here. The sends only read it (its
 * last fetched copy), so the cases share it; its wake-up calls no hub.
 */
function lighthouseStore() {
  const dir = tempDir("coordinator-mailbox-backlog-store-");
  const remote = join(dir, "store.git");
  const clones = join(dir, "clones");
  expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
  const env = childEnv({
    PATH: process.env.PATH,
    HOME: join(dir, "home"),
    ...IDENTITY,
    RISA_INBOX_STORE: clones,
  });
  const home = { machine: "test-machine", since: "2026-11-28T10:00:00Z" };
  storeFor(remote, { env, hub: () => null }).writeFiles(
    [HOMES_FILE, MARKER_FILE],
    () => ({
      [HOMES_FILE]: `${JSON.stringify({ lighthouse: home })}\n`,
      [MARKER_FILE]: markerText(["messages"]),
    }),
    "homes and fixture marker",
    { log: () => {} },
  );
  return { dir, remote, clones };
}

/**
 * SETUP's main checkout made a project named `lighthouse` on a machine config of its own, for
 * `message`: its inbox store the file's (lighthouseStore) and no hub reachable. Its HOME (its
 * outbox and hub outage state) is its own: the mailboxes' live hub (SETUP's env) never reads the
 * dead one's outage and backs off.
 */
function asProject(s) {
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(s.root, "risa.json"),
    JSON.stringify({ ...fixture, name: "lighthouse", inbox: { repo: store.remote } }),
  );
  const machine = join(s.root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: s.root }] }));
  return {
    ...s.env,
    ...IDENTITY,
    HOME: join(s.root, "home", "dead-hub"),
    RISA_CONFIG: join(s.root, "risa.json"),
    RISA_MACHINE_CONFIG: machine,
    RISA_INBOX_STORE: store.clones,
    RISA_HUB_URL: DEAD,
    RISA_MACHINE_KEY: join(s.root, "test-machine.key"),
  };
}

/** The signed envelopes in ENV's outbox, oldest first. */
const outboxOf = (env) => entries({ dir: outboxDir(env) }).sort((a, b) => a.sentAt.localeCompare(b.sentAt));

/** The outbox's texts and the session each is addressed to (null: the project's). */
const addressed = (env) => Object.fromEntries(outboxOf(env).map((e) => [e.text, e.session ?? null]));

/**
 * Files the outbox as the pickup does: `backlog` in the backlog session's own folder, else the
 * project mailbox. On the live hub (s.env), in this process: ENV's is the dead one.
 */
const pickedUp = (s, env) =>
  fileHere(
    s.root,
    outboxOf(env).map((e) => ({
      dir: e.session === "backlog" ? backlogMailbox(s.root) : s.box,
      message: { from: e.from, to: e.to, text: e.text, sentAt: e.sentAt },
    })),
    s.env,
  );

/** `message lighthouse TEXT` run as NAME, through the CLI. */
const cliSendAs = (s, env, name, text) =>
  runGroup("node", [CLI, "message", "lighthouse", text, "--main", s.root], {
    encoding: "utf8",
    limit: 30,
    env: { ...env, RISA_SESSION_NAME: name },
  });

/** The same send in this process: the CLI's own (sendResultHere, from its callerSession), with no node start. */
function sendAs(s, env, name, text) {
  const as = { ...env, RISA_SESSION_NAME: name };
  const session = callerSession(s.root, as);
  return sendResultHere({ main: s.root, project: "lighthouse", text, session, env: as, log: () => {} });
}

/** A `--tell backlog` wait declared by OWNER, ended with a result, in the main checkout's jobs folder; its tell run. */
function wakeFrom(s, owner) {
  const dir = join(s.root, ".loops", ".jobs");
  mkdirSync(dir, { recursive: true });
  const id = `${owner}-wait`;
  const words = ["--for", "time:+1m", "--tell", "backlog"];
  writeRecord(dir, waitRecord(words, { id, main: s.root, owner }, { state: "done", exit: 0 }));
  writeFileSync(join(dir, `${id}.log`), "wait met: the tide turned\n");
  return tell(id, {
    nameOf,
    backlogLive: (main) => backlogLiveIn(join(main, ".loops", ".sessions")),
    jobs: jobsIn(dir),
    project: "lighthouse",
    machine: "test-machine",
  });
}

/** The env without RISA_MESSAGES_DIR: the project mailbox is the main checkout's, where a wake lands. */
const mainBox = (s) => {
  const { RISA_MESSAGES_DIR: _, ...env } = s.env;
  return { ...s, env };
};

describe("the backlog session's own folder", () => {
  it("a live coordinator's send to its own project goes there, to the backlog session's wait, done at once", async () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const env = asProject(s);
      const r = cliSendAs(s, env, "coordinator", "item 12 is triaged");
      expect(unnoticed(r.stderr)).toBe("");
      expect(r.status).toBe(0);
      const own = backlogMailbox(s.root);
      expect(addressed(env)).toEqual({ "item 12 is triaged": "backlog" });
      // The coordinator's own report stays addressed to the project, the tender's and the coordinator's.
      await sendAs(s, env, "coordinator", REPORT);
      expect(addressed(env)).toEqual({ "item 12 is triaged": "backlog", [REPORT]: null });
      // Another session's send is still the project's, the coordinator's.
      expect(cliSendAs(s, env, "inbox", "a peer's note").status).toBe(0);
      expect(addressed(env)).toEqual({
        "item 12 is triaged": "backlog",
        [REPORT]: null,
        "a peer's note": null,
      });
      await pickedUp(s, env);
      expect((await listHere(s.box)).map((m) => m.text)).toEqual([REPORT, "a peer's note"]);
      expect(await listHere(own)).toHaveLength(1);
      // The backlog session's wait takes its own, no yield line, and it is done.
      const w = wait(s, "backlog");
      expect(w.status).toBe(0);
      expect(w.stdout).toContain("item 12 is triaged");
      expect(await listHere(own)).toEqual([]);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, the coordinator's send is addressed to the project", async () => {
    const s = setup();
    const coord = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      const env = asProject(s);
      await sendAs(s, env, "coordinator", "item 12 is triaged");
      expect(addressed(env)).toEqual({ "item 12 is triaged": null });
    } finally {
      coord.stop();
    }
  });

  it("a backlog-declared wake lands in the backlog session's own folder; a coordinator-declared one in the project mailbox", async () => {
    const s = mainBox(setup());
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const own = backlogMailbox(s.root);
      expect(wakeFrom(s, "backlog")?.to).toBe("backlog");
      await pickupHere(s.root, s.env);
      expect(await listHere(own)).toHaveLength(1);
      expect(await listHere(mailboxDir(s.root))).toEqual([]);
      // One the coordinator declared lands in the project mailbox.
      wakeFrom(s, "coordinator");
      await pickupHere(s.root, s.env);
      expect(await listHere(own)).toHaveLength(1);
      expect(await listHere(mailboxDir(s.root))).toHaveLength(1);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, a backlog-declared wake goes to the project mailbox", async () => {
    const s = mainBox(setup());
    wakeFrom(s, "backlog");
    await pickupHere(s.root, s.env);
    expect(await listHere(backlogMailbox(s.root))).toEqual([]);
    expect(await listHere(mailboxDir(s.root))).toHaveLength(1);
  });

  it("messages --done as the backlog session marks only the project mailbox's message of that id", async () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const own = backlogMailbox(s.root);
      await fileHere(
        s.root,
        [
          { dir: own, message: { from, to: "lighthouse", text: "for the backlog alone" } },
          { dir: s.box, message: { from, to: "lighthouse", text: "for the project" } },
        ],
        s.env,
      );
      const w = wait(s, "backlog");
      expect(w.stdout).toContain("for the backlog alone");
      expect(w.stdout).not.toContain("for the project");
      expect(await listHere(own)).toEqual([]);
      const d = runGroup("node", [CLI, "messages", "--done", "m1", "--main", s.root], {
        encoding: "utf8",
        limit: 30,
        env: { ...s.env, RISA_SESSION_NAME: "backlog" },
      });
      expect(d.status).toBe(0);
      expect(await listHere(s.box)).toEqual([]);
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
  it("a backlog side job's send reaches the backlog session's wait, never the coordinator; others' go to the project mailbox", async () => {
    const s = setup();
    const coord = liveProcess();
    const backlog = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      s.write("backlog", "backlog", backlog.pid);
      const env = asProject(s);
      const own = backlogMailbox(s.root);
      await sendFromJob(s, env, "backlog", "the side check passed");
      expect(addressed(env)).toEqual({ "the side check passed": "backlog" });
      // A report from it stays the project's.
      await sendFromJob(s, env, "backlog", REPORT);
      // Side jobs the coordinator or an orchestrator own go to the project mailbox.
      await sendFromJob(s, env, "coordinator", "the coordinator's side note");
      await sendFromJob(s, env, "prd-tide", "the orchestrator's side note");
      expect(addressed(env)).toEqual({
        "the side check passed": "backlog",
        [REPORT]: null,
        "the coordinator's side note": null,
        "the orchestrator's side note": null,
      });
      await pickedUp(s, env);
      expect((await listHere(s.box)).map((m) => m.text)).toEqual([
        REPORT,
        "the coordinator's side note",
        "the orchestrator's side note",
      ]);
      expect(await listHere(own)).toHaveLength(1);
      const w = wait(s, "backlog");
      expect(w.status).toBe(0);
      expect(w.stdout).toContain("the side check passed");
      expect(await listHere(own)).toEqual([]);
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("a backlog task session's send lands in the backlog folder; a plain requested backlog session's does not", async () => {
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
      await sendAs(s, env, "backlog-sweep", "the sweep is done");
      await sendAs(s, env, "backlog-study", "the study is done");
      expect(addressed(env)).toEqual({ "the sweep is done": "backlog", "the study is done": null });
    } finally {
      coord.stop();
      backlog.stop();
    }
  });

  it("with no backlog session live, a backlog side job's send is addressed to the project", async () => {
    const s = setup();
    const coord = liveProcess();
    try {
      s.write("coordinator", "coordinator", coord.pid);
      const env = asProject(s);
      await sendFromJob(s, env, "backlog", "the side check passed");
      expect(addressed(env)).toEqual({ "the side check passed": null });
    } finally {
      coord.stop();
    }
  });
});
