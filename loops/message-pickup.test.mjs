// The message pickup (message-pickup.mjs) and the store's head (inbox-store.mjs
// head()): a temp bare repo stands in for the inbox store, each machine's clone in
// the test's own folder (RISA_INBOX_STORE), the mailbox in the test's own main
// checkout. The watcher runs against that temp store only, and every one started is
// killed after its test.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRANCH, StoreError, storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { BACKOFF_MAX_SEC, WATCH_SEC, pickedStep, pickup, watchSec, watchStep } from "./message-pickup.mjs";
import {
  appendQueue,
  createMessage,
  listMessages,
  mailboxDir,
  parseQueue,
  storeFileFor,
} from "./messages.mjs";
import { scaledWait } from "./test-limits.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const PROJECT = "sample";
const FILE = storeFileFor(PROJECT);
const SCRIPT = fileURLToPath(new URL("./message-pickup.mjs", import.meta.url));

/** @type {string} */ let root;
/** @type {string} */ let remote;
/** @type {string} */ let main;
/** @type {import("node:child_process").ChildProcess[]} */ let children = [];
const saved = { ...process.env };
const quiet = () => {};

/** A machine's store: its clone in a folder of its own. */
const store = (name = "home", repo = remote) =>
  storeFor(repo, { env: { RISA_INBOX_STORE: join(root, `clones-${name}`) } });
const onRemote = (...args) => spawnSync("git", ["-C", remote, ...args], { encoding: "utf8" }).stdout.trim();
const commits = () => Number(onRemote("rev-list", "--count", BRANCH) || 0);
const queued = () => parseQueue(store("peek").read(FILE), FILE);
const env = () => ({ RISA_MESSAGES_DIR: undefined });

let seq = 0;
/** A message a peer sends: appended to the store queue from the peer's own clone. */
function send(text, from = "other") {
  const message = {
    id: `mac-b-${Date.now()}-${String(++seq).padStart(6, "0")}`,
    from: { project: from, machine: "mac-b", session: "backlog" },
    to: PROJECT,
    text,
    sentAt: new Date().toISOString(),
  };
  store("peer").write(FILE, (t) => appendQueue(t, message, FILE), `message to ${PROJECT}`, { log: quiet });
  return message;
}

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  delete process.env.RISA_MESSAGES_DIR;
  root = realpathSync(mkdtempSync(join(tmpdir(), "message-pickup-")));
  remote = join(root, "store.git");
  spawnSync("git", ["init", "-q", "--bare", remote]);
  main = join(root, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: `${PROJECT}.md` } }, null, 2),
  );
});
afterEach(() => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  children = [];
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  if (saved.RISA_MESSAGES_DIR !== undefined) process.env.RISA_MESSAGES_DIR = saved.RISA_MESSAGES_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("the pickup", () => {
  it("copies two queued messages into the mailbox, then removes them from the store", () => {
    const a = send("first");
    const b = send("second");
    const lines = [];
    const r = pickup({ main, store: store(), project: PROJECT, out: (l) => lines.push(l), env: env() });
    expect(r.removed).toEqual([a.id, b.id]);
    expect(r.commit).toMatch(/^[0-9a-f]{40}$/);
    const box = listMessages(mailboxDir(main));
    expect(box.map((m) => [m.id, m.storeId, m.text, m.from.project])).toEqual([
      ["m1", a.id, "first", "other"],
      ["m2", b.id, "second", "other"],
    ]);
    expect(queued()).toEqual([]);
    expect(lines).toEqual([
      `pickup: ${a.id} from other on mac-b is m1`,
      `pickup: ${b.id} from other on mac-b is m2`,
    ]);
  });

  it("delivers once a message already in the mailbox (a crash after the copy) and still removes it", () => {
    const a = send("first");
    const b = send("second");
    createMessage(mailboxDir(main), {
      from: a.from,
      to: a.to,
      text: a.text,
      sentAt: a.sentAt,
      storeId: a.id,
    });
    const r = pickup({ main, store: store(), project: PROJECT, out: quiet, env: env() });
    expect(r.already).toEqual([a.id]);
    expect(r.delivered.map((m) => m.storeId)).toEqual([b.id]);
    expect(r.removed).toEqual([a.id, b.id]);
    expect(listMessages(mailboxDir(main)).map((m) => m.storeId)).toEqual([a.id, b.id]);
    expect(queued()).toEqual([]);
  });

  it("keeps a message sent after its read: the write removes only the ids it copied", () => {
    const a = send("first");
    const s = store();
    let late;
    const wrapped = {
      ...s,
      write: (file, edit, message, opts) => {
        late = send("late");
        return s.write(file, edit, message, opts);
      },
    };
    pickup({ main, store: wrapped, project: PROJECT, out: quiet, env: env() });
    expect(listMessages(mailboxDir(main)).map((m) => m.storeId)).toEqual([a.id]);
    expect(queued().map((m) => m.id)).toEqual([late.id]);
  });

  it("a dry run reads and prints, writing neither side", () => {
    const a = send("first");
    const before = commits();
    const lines = [];
    const r = pickup({
      main,
      store: store(),
      project: PROJECT,
      dryRun: true,
      out: (l) => lines.push(l),
      env: env(),
    });
    expect(r).toEqual({ delivered: [], already: [], removed: [], commit: null });
    expect(lines).toEqual([`pickup: would deliver ${a.id} from other on mac-b`]);
    expect(commits()).toBe(before);
    expect(existsSync(mailboxDir(main))).toBe(false);
    expect(queued().map((m) => m.id)).toEqual([a.id]);
  });

  it("an empty queue writes nothing; a store it can't reach for the write throws, leaving the queue", () => {
    expect(pickup({ main, store: store(), project: PROJECT, out: quiet, env: env() }).commit).toBeNull();
    send("first");
    const s = store();
    const away = `${remote}.away`;
    const broken = {
      ...s,
      write: (...args) => {
        renameSync(remote, away);
        try {
          return s.write(...args);
        } finally {
          renameSync(away, remote);
        }
      },
    };
    expect(() => pickup({ main, store: broken, project: PROJECT, out: quiet, env: env() })).toThrow(
      StoreError,
    );
    expect(queued()).toHaveLength(1);
  });
});

describe("the store's head", () => {
  it("is empty for a remote with no branch, moves after a write, and is null when unreachable", () => {
    const s = store();
    expect(s.head()).toBe("");
    send("first");
    const one = s.head();
    expect(one).toBe(onRemote("rev-parse", BRANCH));
    send("second");
    expect(s.head()).not.toBe(one);
    expect(s.head()).toBe(onRemote("rev-parse", BRANCH));
    expect(store("gone", join(root, "missing.git")).head()).toBeNull();
  });
});

describe("watchStep and pickedStep", () => {
  const every = WATCH_SEC;
  const at = (s) => s * 1000;

  it("picks up at the start, then only when the head moves", () => {
    let w = watchStep({}, { head: "h1", now: 0, every });
    expect(w.pickup).toBe(true);
    let p = pickedStep(w.state, { head: "h1", ok: true, now: 0, every });
    expect(p).toEqual({ state: { seen: "h1", failures: 0, nextAt: at(2) }, line: null });
    expect(watchStep(p.state, { head: "h1", now: at(1), every }).pickup).toBe(false);
    w = watchStep(p.state, { head: "h1", now: at(2), every });
    expect(w).toEqual({ pickup: false, state: { seen: "h1", failures: 0, nextAt: at(4) }, line: null });
    w = watchStep(w.state, { head: "h2", now: at(4), every });
    expect(w.pickup).toBe(true);
    expect(pickedStep(w.state, { head: "h2", ok: true, now: at(4), every }).state.seen).toBe("h2");
  });

  it("waits 2, 4, 8, 16, 32, then 60s on an unreachable store, with one line, and one more when it is back", () => {
    let state = { seen: "h1", failures: 0, nextAt: 0 };
    let now = 0;
    const waits = [];
    const lines = [];
    for (let i = 0; i < 7; i++) {
      const w = watchStep(state, { head: null, now, every });
      expect(w.pickup).toBe(false);
      if (w.line) lines.push(w.line);
      waits.push((w.state.nextAt - now) / 1000);
      state = w.state;
      now = state.nextAt;
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, BACKOFF_MAX_SEC, BACKOFF_MAX_SEC]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/can't be reached/);
    const back = watchStep(state, { head: "h1", now, every });
    expect(back).toEqual({
      pickup: false,
      state: { seen: "h1", failures: 0, nextAt: now + at(2) },
      line: "the inbox store is back",
    });
  });

  it("picks up again on the next due poll after a failed pickup, its wait doubled; a later success says it is back", () => {
    let w = watchStep({ seen: "h1", failures: 0, nextAt: 0 }, { head: "h2", now: 0, every });
    expect(w.pickup).toBe(true);
    let p = pickedStep(w.state, { head: "h2", ok: false, now: 0, every });
    expect(p.state).toEqual({ seen: "h1", failures: 1, nextAt: at(2) });
    expect(p.line).toMatch(/pickup failed/);
    w = watchStep(p.state, { head: "h2", now: at(2), every });
    expect(w.pickup).toBe(true);
    p = pickedStep(w.state, { head: "h2", ok: false, now: at(2), every });
    expect(p).toEqual({ state: { seen: "h1", failures: 2, nextAt: at(6) }, line: null });
    expect(watchStep(p.state, { head: "h2", now: at(5), every }).pickup).toBe(false);
    w = watchStep(p.state, { head: "h2", now: at(6), every });
    expect(w.pickup).toBe(true);
    p = pickedStep(w.state, { head: "h2", ok: true, now: at(6), every });
    expect(p.state).toEqual({ seen: "h2", failures: 0, nextAt: at(8) });
    expect(p.line).toMatch(/back/);
  });

  it("reads its interval from RISA_MESSAGES_WATCH_SEC, fractions allowed", () => {
    expect(watchSec({})).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0.05" })).toBe(0.05);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "nope" })).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0" })).toBe(2);
  });
});

describe("the watcher", () => {
  const dispatchLock = () => join(main, ".loops/.dispatch.lock");
  const watchLock = () => join(main, ".loops/.messages-watch.lock");
  const log = () => {
    try {
      return readFileSync(join(main, ".loops/.messages-watch.log"), "utf8");
    } catch {
      return "";
    }
  };
  /** Starts a watcher on the temp store; resolves its exit code when it ends. */
  function start(extra = {}) {
    const childEnv = {
      ...process.env,
      RISA_INBOX_STORE: join(root, "clones-home"),
      RISA_MESSAGES_WATCH_SEC: "0.05",
      ...extra,
    };
    delete childEnv.RISA_MESSAGES_DIR;
    if (!("RISA_MESSAGES_WATCH" in extra)) delete childEnv.RISA_MESSAGES_WATCH;
    const child = spawn(process.execPath, [SCRIPT, "watch", "--main", main], {
      env: childEnv,
      stdio: "ignore",
    });
    children.push(child);
    const exited = new Promise((r) => child.on("exit", (code) => r(code)));
    return { child, exited };
  }
  const until = async (what, ms = scaledWait(10_000)) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (what()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return what();
  };
  const within = (p, ms = scaledWait(10_000)) =>
    Promise.race([p, new Promise((r) => setTimeout(() => r("timeout"), ms))]);
  /** A pid that was alive and has ended. */
  const deadPid = () => spawnSync(process.execPath, ["-e", "process.pid"]).pid;

  it("puts a message sent after it starts into the mailbox, and exits once the dispatcher's lock is removed", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { child, exited } = start();
    expect(await until(() => /watching sample's messages/.test(log()))).toBe(true);
    expect(readFileSync(watchLock(), "utf8").trim()).toBe(String(child.pid));
    const a = send("after the start");
    expect(await until(() => listMessages(mailboxDir(main)).some((m) => m.storeId === a.id))).toBe(true);
    expect(await until(() => queued().length === 0)).toBe(true);
    rmSync(dispatchLock());
    expect(await within(exited)).toBe(0);
    expect(log()).toMatch(/dispatcher's lock is gone/);
    expect(existsSync(watchLock())).toBe(false);
  });

  it("exits once the dispatcher's lock names a dead pid", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { exited } = start();
    expect(await until(() => /watching/.test(log()))).toBe(true);
    writeFileSync(dispatchLock(), `${deadPid()}\n`);
    expect(await within(exited)).toBe(0);
  });

  it("exits at once beside a live watcher, or with RISA_MESSAGES_WATCH=off", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    writeFileSync(watchLock(), `${process.pid}\n`);
    expect(await within(start().exited)).toBe(0);
    expect(readFileSync(watchLock(), "utf8").trim()).toBe(String(process.pid));
    rmSync(watchLock());
    expect(await within(start({ RISA_MESSAGES_WATCH: "off" }).exited)).toBe(0);
    expect(existsSync(watchLock())).toBe(false);
    expect(log()).toBe("");
  });

  it("stops on TERM, releasing its lock", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { child, exited } = start();
    expect(await until(() => /watching/.test(log()))).toBe(true);
    child.kill("SIGTERM");
    expect(await within(exited)).toBe(0);
    expect(existsSync(watchLock())).toBe(false);
    expect(log()).toMatch(/stopped \(TERM\)/);
  });
});
