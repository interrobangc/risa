// The message pickup (message-pickup.ts) on its one route, the hub (direct-messaging-2 slice
// 5, RISA-2397), into a moved checkout (direct-messaging-4 slice 5): the file's one hub
// (test-support/hub-mailbox-fixture.ts) holds the rows, signed by mac-b's key made here and
// published there once, and the test's main checkout's mailboxes are on it (hubMailbox), each
// test's under a fictional project of its own; the pickup files them there (pickupFromHub's
// mailbox.file). The seeds, pickups and lists reach the hub in this process (hereCall, listHere:
// RISA-4546); the pickup pass and `messages --wait` keep their own hub children. A stub hub call
// (op, args) stands in where a case needs one the hub can't be (a crash mid-pickup, no keys).
// Cases on the file mailbox itself are marked `file form`. A temp bare repo stands in for the
// inbox store where one is read (the pickup pass's homes file, a leftover queue file, the
// store's head). The watcher runs against that temp store and no hub, and every one started is
// killed after its test.
// The projects (pier-*, other) and machines (mac-a, mac-b) are fictional.
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { publicKeyOf, signEnvelope } from "../messaging/envelope.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { BACKOFF_FIRST_MS, claimsDirOf, sweepInboxes } from "./inbox-sweep.ts";
import { readerOf, readerTest, waitForMessages } from "./message.ts";
import {
  FIRST_SEEN,
  SESSION_KEEP_MS,
  entryStep,
  pickup,
  pickupFromHub,
  pickupPass,
  pushReads,
  watchSec,
} from "./message-pickup.ts";
import { createMessage, listMessages, mailboxDir, sessionMailbox } from "../messaging/messages.ts";
import { hereCall, hubMailbox, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

// The seam between createMessage's mkdir and its write (RISA-2800): a test sets beforeTmp to
// run once just before the next temp-file write, the rest of node:fs left as it is.
const seam = vi.hoisted(() => ({ /** @type {null | ((file: string) => void)} */ beforeTmp: null }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = /** @type {typeof import("node:fs")} */ (await importOriginal());
  /** @type {typeof fs.writeFileSync} */
  const writeFileSync = (file, ...rest) => {
    const hook = seam.beforeTmp;
    if (hook && /[\\/]\.tmp-[^\\/]*$/.test(String(file))) {
      seam.beforeTmp = null;
      hook(String(file));
    }
    return fs.writeFileSync(file, ...rest);
  };
  return { ...fs, default: { ...fs, writeFileSync }, writeFileSync };
});

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const SCRIPT = fileURLToPath(new URL("./message-pickup.ts", import.meta.url));
/** mac-b's key: every row here is signed by it. */
const KEY = generateKeyPairSync("ed25519").privateKey;

/** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
/** This test's project: its store name (its inbox file's stem) and the hub's project of its mailboxes. */
/** @type {string} */ let PROJECT;
let projects = 0;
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
/** The pickup's env: the main checkout's mailboxes, this machine mac-a, the file's hub and key. */
const env = () => ({
  RISA_MESSAGES_DIR: undefined,
  RISA_MACHINE_NAME: "mac-a",
  RISA_MACHINE_KEY: hub.key,
  RISA_HUB_URL: hub.url,
});
const hubEnv = () => ({ ...process.env, ...env() });
/** A hub call in this process, on the file's hub. */
const call = (/** @type {string} */ op, /** @type {any} */ args) => hereCall(hubEnv())(op, args);

/** Rows sent and not yet on the hub: the next pickup (flush) syncs them in one call. */
/** @type {any[]} */ let pending = [];
const flush = async () => {
  if (pending.length) await call("messages.sync", { entries: pending });
  pending = [];
};
/** The ids of this project's untaken rows on the hub, in id order. */
const untaken = async () => {
  await flush();
  const r = await call("messages.untaken", { project: PROJECT });
  return r.records.map((/** @type {any} */ m) => m.id).sort();
};
/** Moves the main checkout's mailboxes to the hub, under this test's project. */
const onHub = () => hubMailbox(main, { ...hub, project: PROJECT, machine: "mac-a" });

beforeAll(async () => {
  hub = await mailboxHub("message-pickup-hub-");
  await call("keys.publish", { machine: "mac-b", publicKey: publicKeyOf(KEY) });
}, scaledWait(60_000));
afterAll(async () => {
  await hub?.drop();
});

let seq = 0;
/** A message another project sends, sent AGO ms before now: a signed row for the hub (flush). */
function send(text, extra = {}, ago = 0) {
  const message = signEnvelope(
    {
      id: `mac-b-${Date.now()}-${String(++seq).padStart(6, "0")}`,
      from: { project: "other", machine: "mac-b", session: "backlog" },
      to: PROJECT,
      text,
      sentAt: new Date(Date.now() - ago).toISOString(),
      ...extra,
    },
    KEY,
  );
  pending.push(message);
  return message;
}
/** One pickup at this machine (the home, unless HOME is false), on the hub. */
const take = async (/** @type {any} */ opts = {}) => {
  await flush();
  return pickup({
    main,
    project: PROJECT,
    out: quiet,
    env: env(),
    hub: call,
    stateDir: join(root, "state"),
    ...opts,
  });
};

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  delete process.env.RISA_MESSAGES_DIR;
  PROJECT = `pier-${process.pid}-${++projects}`;
  pending = [];
  root = realpathSync(tempDir("message-pickup-"));
  remote = join(root, "store.git");
  spawnSync("git", ["init", "-q", "--bare", remote]);
  main = join(root, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: remote, file: `${PROJECT}.md` } }, null, 2),
  );
});
afterEach(() => {
  for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  children = [];
  for (const k of Object.keys(IDENTITY)) if (!(k in saved)) delete process.env[k];
  if (saved.RISA_MESSAGES_DIR !== undefined) process.env.RISA_MESSAGES_DIR = saved.RISA_MESSAGES_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("the pickup reads only the hub", () => {
  beforeEach(onHub);

  it("with a leftover queue file in the store, files the hub's row alone and leaves the file and the store untouched", async () => {
    const leftover = `${JSON.stringify([{ id: "git-1", from: { project: "other", machine: "mac-b" }, to: PROJECT, text: "through git", sentAt: new Date().toISOString() }])}\n`;
    const s = store("seed");
    s.write(`${PROJECT}.messages.json`, () => leftover, "a leftover queue", { log: quiet });
    s.write(HOMES_FILE, () => `${JSON.stringify({ [PROJECT]: { machine: "mac-a" } })}\n`, "homes", {
      log: quiet,
    });
    const before = commits();
    const a = send("on the hub");
    await flush();
    /** @type {string[]} */ const err = [];
    const r = await pickupPass({
      main,
      env: { ...hubEnv(), RISA_INBOX_STORE: join(root, "clones-home"), RISA_MESSAGES_WATCH: "" },
      stateDir: join(root, "state"),
      err: (l) => err.push(l),
    });
    expect(r?.removed).toEqual([a.id]);
    expect((await listHere(mailboxDir(main))).map((m) => [m.hubId, m.text])).toEqual([[a.id, "on the hub"]]);
    expect(store("peek").read(`${PROJECT}.messages.json`)).toBe(leftover);
    expect(commits()).toBe(before);
  });

  it("a dry run reads and prints, stamping nothing and filing nothing", async () => {
    const a = send("first");
    const lines = [];
    const r = await take({ dryRun: true, out: (l) => lines.push(l) });
    expect(r).toEqual({ delivered: [], already: [], removed: [], dropped: [], commit: null });
    expect(lines).toEqual([`pickup: would deliver ${a.id} from other on mac-b`]);
    expect(await listHere(mailboxDir(main))).toEqual([]);
    expect(await untaken()).toEqual([a.id]);
  });
});

// RISA-1731: a message split in two parts, each its own hub row, picked up by the home and
// read by its reader. The main backlog session reads by the context hook (runHook) and
// `messages --wait` (waitForMessages); a coordinator's wait reads only while it is the reader.
describe("two parts of one message, picked up and read at the home", () => {
  // The backlog session's pid: past any pid the OS hands out (sessionPidFor only compares it).
  const PID = 99_999_999;
  const sessionsDir = () => join(main, ".loops", ".sessions");
  const hookEnv = () => ({
    RISA_SESSION_NAME: "backlog",
    RISA_SESSIONS_DIR: sessionsDir(),
    RISA_SESSION_PID: String(PID),
    RISA_CONSOLE_DIR: join(root, "console"),
  });
  beforeEach(() => {
    onHub();
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(
      join(sessionsDir(), "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
  });
  /** One `messages --wait` run in this process (as WHO, a session by its record): what it printed. */
  const waitOnce = async (
    /** @type {(() => boolean) | null} */ reads = null,
    /** @type {{ session: string, started: string } | null} */ who = null,
  ) => {
    const lines = [];
    const log = vi.spyOn(console, "log").mockImplementation((l) => void lines.push(String(l)));
    try {
      await waitForMessages(mailboxDir(main), { RISA_MESSAGES_POLL_MS: "5" }, main, reads, null, who);
    } finally {
      log.mockRestore();
    }
    return lines.join("\n");
  };
  const deliveredTexts = async () =>
    (await listHere(mailboxDir(main))).filter((m) => m.deliveredAt).map((m) => m.text);

  it("messages --wait reads each pass's part in order, and a part it read isn't printed again", async () => {
    send("part 1 of 2");
    await take();
    // The backlog session's own wait (readerOf): the hook then skips what it was shown (RISA-1670).
    const { who } = readerOf(main, /** @type {any} */ (hookEnv()));
    expect(who).not.toBeNull();
    const first = await waitOnce(null, who);
    expect(first).toContain("part 1 of 2");
    send("part 2 of 2");
    await take();
    const second = await waitOnce(null, who);
    expect(second).toContain("part 2 of 2");
    expect(second).not.toContain("part 1 of 2");
    expect(await deliveredTexts()).toEqual(["part 1 of 2", "part 2 of 2"]);
  });

  it("a live coordinator is the reader: its wait takes both parts", async () => {
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeFileSync(
      join(sessionsDir(), "coordinator.json"),
      JSON.stringify({ kind: "coordinator", pid: process.pid, started }),
    );
    send("part 1 of 2");
    await take();
    send("part 2 of 2");
    await take();
    const coordinatorEnv = { RISA_SESSION_NAME: "coordinator", RISA_SESSIONS_DIR: sessionsDir() };
    const printed = await waitOnce(readerTest(main, /** @type {any} */ (coordinatorEnv)));
    expect(printed.indexOf("part 1 of 2")).toBeGreaterThanOrEqual(0);
    expect(printed.indexOf("part 2 of 2")).toBeGreaterThan(printed.indexOf("part 1 of 2"));
    expect(await deliveredTexts()).toEqual(["part 1 of 2", "part 2 of 2"]);
  });
});

/** The signed fields a console message for SESSION carries (the signature's value is the test's own). */
const signed = (session, sentAt = new Date().toISOString()) => ({
  id: `c-${++seq}`,
  to: session,
  sentAt,
  sig: "fictional-signature",
});
/** A console message on the hub for SESSION, sent AGO ms before now. */
const forSession = (session, text, ago = 0) => {
  const sentAt = new Date(Date.now() - ago).toISOString();
  return send(text, { via: "console", console: signed(session, sentAt), session, sentAt }, ago);
};
/** A live record for NAME on this machine: this test's own process. */
function liveRecord(name) {
  const dir = join(main, ".loops/.sessions");
  mkdirSync(dir, { recursive: true });
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ kind: "prd", pid: process.pid, started }));
}

describe("a picked-up message's post into an idle live session", () => {
  beforeEach(onHub);

  /** The pid of a zombie: its parent, an exec'd sleep, never reaps it. */
  async function zombie() {
    const file = join(root, "zombie");
    spawnGroup("sh", ["-c", 'sleep 0 & echo $! > "$1"; exec sleep 60', "sh", file], {
      stdio: "ignore",
      limit: 60,
    });
    const stat = (pid) =>
      runGroup("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8", limit: 10 }).stdout.trim();
    for (const end = Date.now() + scaledWait(10_000); Date.now() < end;) {
      const pid = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
      if (pid && stat(pid).startsWith("Z")) return Number(pid);
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("no zombie");
  }

  it("goes on the pickup that takes it past a stopped watcher's zombie's claim; a failed post is tried again, not marked delivered (RISA-4583)", async () => {
    liveRecord("coordinator");
    const record = join(main, ".loops/.sessions/coordinator.json");
    const socket = join(main, "coordinator.sock");
    writeFileSync(
      record,
      JSON.stringify({
        ...JSON.parse(readFileSync(record, "utf8")),
        kind: "coordinator",
        inboxSocket: socket,
      }),
    );
    // What a watcher stopped between its post and the claim's removal leaves.
    const dir = mailboxDir(main);
    mkdirSync(claimsDirOf(main), { recursive: true });
    writeFileSync(
      join(claimsDirOf(main), "coordinator.json"),
      JSON.stringify({ pid: await zombie(), dir, entries: [{ id: "m1", shown: 1 }] }),
    );
    send("a lane's question");
    await take();
    const posts = [];
    const backoff = new Map();
    const now = Date.now();
    const sweep = (answer, at) =>
      sweepInboxes({
        main,
        env: { ...hubEnv(), RISA_MESSAGES_DIR: "" },
        out: quiet,
        hub: call,
        stateDir: join(root, "state"),
        backoff,
        now: at,
        post: async (to) => (posts.push(to), answer),
      });
    await sweep({ ok: false, reason: "ECONNREFUSED" }, now);
    expect(posts).toEqual([socket]);
    expect((await listHere(dir))[0].deliveredAt).toBeFalsy();
    await sweep({ ok: true }, now + BACKOFF_FIRST_MS + 1000);
    expect(posts).toEqual([socket, socket]);
    expect((await listHere(dir))[0].deliveredAt).toBeTruthy();
  });
});

describe("the pickup of session-addressed rows", () => {
  beforeEach(onHub);

  it("files a row for a live session in its own mailbox, keeping console, and the backlog's in its own; stamps both taken", async () => {
    liveRecord("prd-alpha");
    const a = forSession("prd-alpha", "for alpha");
    const b = send("for the backlog", { session: "backlog" });
    const r = await take();
    expect(r.removed).toEqual([a.id, b.id]);
    const box = await listHere(sessionMailbox(main, "prd-alpha"));
    expect(box.map((m) => [m.hubId, m.text, m.via, m.session, m.console])).toEqual([
      [a.id, "for alpha", "console", "prd-alpha", a.console],
    ]);
    expect((await listHere(sessionMailbox(main, "backlog"))).map((m) => [m.hubId, m.session])).toEqual([
      [b.id, "backlog"],
    ]);
    expect(await untaken()).toEqual([]);
  });

  it("leaves a row for a session with no record here untaken across two pickups", async () => {
    const a = forSession("prd-beta", "for beta");
    for (let i = 0; i < 2; i++) expect(await take()).toMatchObject({ removed: [], dropped: [] });
    expect(await untaken()).toEqual([a.id]);
    expect(await listHere(sessionMailbox(main, "prd-beta"))).toEqual([]);
  });

  it("drops one older than 24 hours on the hub, with its line, keeping a younger one untaken", async () => {
    const old = forSession("prd-beta", "too old", SESSION_KEEP_MS + 60_000);
    const young = forSession("prd-beta", "still young", SESSION_KEEP_MS - 60_000);
    const lines = [];
    const r = await take({ out: (l) => lines.push(l) });
    expect(r.removed).toEqual([]);
    expect(r.dropped).toEqual([old.id]);
    expect(lines).toContain(
      `pickup: ${old.id} from other on mac-b for prd-beta is dropped: no machine took it within 24 hours`,
    );
    expect(await untaken()).toEqual([young.id]);
    expect(await listHere(sessionMailbox(main, "prd-beta"))).toEqual([]);
  });

  it("away from the home: files only a live session's row, leaving the backlog's and a stale one untaken", async () => {
    liveRecord("prd-alpha");
    const a = forSession("prd-alpha", "for alpha");
    const b = send("for the backlog", { session: "backlog" });
    const old = forSession("prd-beta", "too old", SESSION_KEEP_MS + 60_000);
    const r = await take({ home: false });
    expect(r.removed).toEqual([a.id]);
    expect(r.dropped).toEqual([]);
    expect(await untaken()).toEqual([b.id, old.id].sort());
    expect(await listHere(sessionMailbox(main, "backlog"))).toEqual([]);
  });

  /** An unknown-key row R from mac-c; HUB stubbed: rows R, no keys, each call in CALLS, DROP's answer. */
  const unknownHub =
    (/** @type {any[]} */ rows, /** @type {any[]} */ calls, drop = () => ({ dropped: true })) =>
    (/** @type {string} */ op, /** @type {any} */ args) => {
      calls.push([op, args]);
      if (op === "messages.untaken") return { records: rows };
      if (op === "keys.get") return { keys: {} };
      if (op === "messages.drop") return drop();
      if (op === "messages.sync") return { taken: args.entries.map((/** @type {any} */ e) => e.id) };
      return {};
    };
  const unknownKeyRow = (/** @type {string} */ sentAt) => ({
    id: "r-far",
    from: { project: "other", machine: "mac-c", session: "backlog" },
    to: PROJECT,
    text: "is the fictional wave landed?",
    sentAt,
    sig: "not-checked-with-no-key",
  });
  const pickAt = (/** @type {any} */ hub, /** @type {number} */ now, lines = /** @type {string[]} */ ([])) =>
    pickupFromHub({
      main,
      project: PROJECT,
      dryRun: false,
      out: (l) => lines.push(l),
      env: env(),
      hub,
      stateDir: join(root, "state"),
      live: new Set(),
      now,
    });

  it("queues a drop's notice before the drop: a throw between them loses none, and a repeat sends it once (RISA-2474)", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const rows = [unknownKeyRow(new Date(now - SESSION_KEEP_MS - 60_000).toISOString())];
    const calls = [];
    const crash = new Error("the fictional process died mid-pickup");
    expect(() =>
      pickAt(
        unknownHub(rows, calls, () => {
          throw crash;
        }),
        now,
      ),
    ).toThrow(crash);
    expect(existsSync(join(root, "state", "outbox", "r-far-dropped.json"))).toBe(true);
    const again = [];
    expect(pickAt(unknownHub(rows, again), now + 60_000).dropped).toEqual(["r-far"]);
    const sent = again
      .filter(([op]) => op === "messages.sync")
      .flatMap(([, a]) => a.entries.map((e) => e.id));
    expect(sent).toEqual(["r-far-dropped"]);
    expect(existsSync(join(root, "state", "outbox", "r-far-dropped.json"))).toBe(false);
  });

  it("keeps an unknown-key row dated 30 minutes ahead, dropping it only past 24 hours of this machine's time (RISA-2477)", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const rows = [unknownKeyRow(new Date(now + 30 * 60_000).toISOString())];
    const drops = (/** @type {number} */ at) => {
      const calls = [];
      pickAt(unknownHub(rows, calls), at);
      return calls.filter(([op]) => op === "messages.drop").length;
    };
    expect(drops(now)).toBe(0);
    expect(drops(now + 60 * 60_000)).toBe(0);
    expect(drops(now + SESSION_KEEP_MS - 60_000)).toBe(0);
    expect(drops(now + SESSION_KEEP_MS + 60_000)).toBe(1);
  });

  it("says so on out when the first-sight file is corrupt, and still keeps a row dated ahead (RISA-2477)", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const file = join(root, "state", FIRST_SEEN);
    mkdirSync(join(root, "state"), { recursive: true });
    writeFileSync(file, "{not json");
    const calls = [];
    /** @type {string[]} */ const lines = [];
    pickAt(unknownHub([unknownKeyRow(new Date(now + 30 * 60_000).toISOString())], calls), now, lines);
    expect(lines.filter((l) => l.includes(file))).toHaveLength(1);
    expect(calls.filter(([op]) => op === "messages.drop")).toHaveLength(0);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual(["r-far"]);
  });
});

// file form: goes with direct-messaging-5 (a session's mailbox folder, its sweep and the
// createMessage race are the file mailbox's; a moved checkout's boxes are rows on the hub)
describe("ended sessions' mailbox folders (RISA-2726)", () => {
  /** Session NAME's folder, made empty, or holding one message with TEXT. */
  const folder = (/** @type {string} */ name, /** @type {string} */ text = "") => {
    const dir = sessionMailbox(main, name);
    mkdirSync(dir, { recursive: true });
    if (text) createMessage(dir, { from: { project: "other", machine: "mac-b" }, to: PROJECT, text });
    return dir;
  };

  it("the read marks' sweep removes only an ended session's empty folder", () => {
    liveRecord("prd-live");
    const ended = folder("prd-gone");
    const full = folder("prd-held", "still unread");
    const live = folder("prd-live");
    const via = vi.fn();
    expect(pushReads({ main, env: env(), via })).toEqual([]);
    expect([existsSync(ended), existsSync(full), existsSync(live)]).toEqual([false, true, true]);
    expect(listMessages(full).map((m) => m.text)).toEqual(["still unread"]);
  });

  it("a message sent to an ended session as the sweep removes its empty folder is still delivered (RISA-2800)", () => {
    const dir = folder("prd-gone");
    /** @type {boolean[]} */ const swept = [];
    seam.beforeTmp = () => {
      pushReads({ main, env: env(), via: vi.fn() });
      swept.push(existsSync(dir));
    };
    createMessage(dir, { from: { project: "other", machine: "mac-b" }, to: PROJECT, text: "late word" });
    expect(swept).toEqual([false]);
    expect(listMessages(dir).map((m) => m.text)).toEqual(["late word"]);
  });

  it("ending a session (end-session.sh's drop-mailbox) removes its folder only when empty", () => {
    const ended = folder("prd-gone");
    const full = folder("prd-held", "still unread");
    for (const name of ["prd-gone", "prd-held", "coordinator"]) {
      const r = spawnSync("node", [SCRIPT, "drop-mailbox", "--main", main, name], { encoding: "utf8" });
      expect(r.status).toBe(0);
    }
    expect([existsSync(ended), existsSync(full)]).toEqual([false, true]);
  });
});

// No mailbox, either form: entryStep, the store's head and watchSec are pure or the store's.
describe("entryStep", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const entry = (session, ago = 0) => ({
    id: `e-${session ?? "backlog"}-${ago}`,
    sentAt: new Date(now - ago).toISOString(),
    ...(session ? { session } : {}),
  });
  const entries = [
    entry(null),
    entry("backlog"),
    entry("prd-alpha"),
    entry("prd-alpha", SESSION_KEEP_MS + 1),
    entry("prd-beta", SESSION_KEEP_MS - 1),
    entry("prd-beta", SESSION_KEEP_MS + 1),
  ];
  const live = new Set(["prd-alpha"]);

  it("at the home: copies the backlog's and a live session's, drops a dead session's past 24 hours, leaves the rest", () => {
    expect(entryStep(entries, { live, now })).toEqual(["copy", "copy", "copy", "copy", "leave", "drop"]);
  });

  it("on another machine: copies only a live session's entries and drops none", () => {
    expect(entryStep(entries, { live, now, home: false })).toEqual([
      "leave",
      "leave",
      "copy",
      "copy",
      "leave",
      "leave",
    ]);
  });

  it("leaves a session's entry with no readable time", () => {
    expect(entryStep([{ id: "x", session: "prd-beta", sentAt: "never" }], { live, now })).toEqual(["leave"]);
  });
});

describe("the store's head", () => {
  it("is empty for a remote with no branch, moves after a write, and is null when unreachable", () => {
    const s = store();
    expect(s.head()).toBe("");
    const put = (/** @type {string} */ text) =>
      store("peer").write("notes.txt", () => `${text}\n`, "a note", { log: quiet });
    put("first");
    const one = s.head();
    expect(one).toBe(onRemote("rev-parse", BRANCH));
    put("second");
    expect(s.head()).not.toBe(one);
    expect(s.head()).toBe(onRemote("rev-parse", BRANCH));
    expect(store("gone", join(root, "missing.git")).head()).toBeNull();
  });
});

describe("watchSec", () => {
  it("reads its interval from RISA_MESSAGES_WATCH_SEC, fractions allowed", () => {
    expect(watchSec({})).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0.05" })).toBe(0.05);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "nope" })).toBe(2);
    expect(watchSec({ RISA_MESSAGES_WATCH_SEC: "0" })).toBe(2);
  });
});

// No mail: the watcher's own lock and log (`.messages-watch.lock`, `.log`), on no hub.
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
  /** Starts a watcher on the temp store and no hub; resolves its exit code when it ends. */
  function start(extra = {}) {
    const childEnv = {
      ...process.env,
      HOME: join(root, "home"),
      RISA_HUB_URL: "",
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

  it("holds its lock while it runs, and exits once the dispatcher's lock is removed", async () => {
    writeFileSync(dispatchLock(), `${process.pid}\n`);
    const { child, exited } = start();
    expect(await until(() => log().includes(`watching ${PROJECT}'s messages`))).toBe(true);
    expect(readFileSync(watchLock(), "utf8").trim()).toBe(String(child.pid));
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
