// The message pickup (message-pickup.mjs) and the store's head (inbox-store.mjs
// head()): a temp bare repo stands in for the inbox store, each machine's clone in
// the test's own folder (RISA_INBOX_STORE), the mailbox in the test's own main
// checkout. The watcher runs against that temp store only, and every one started is
// killed after its test.
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH, StoreError, storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { publicKeyOf, signEnvelope } from "./envelope.mjs";
import { runHook } from "./sessions/context.mjs";
import { readerOf, readerTest, waitForMessages } from "./message.mjs";
import {
  BACKOFF_MAX_SEC,
  FIRST_SEEN,
  SESSION_KEEP_MS,
  WATCH_SEC,
  entryStep,
  pickedStep,
  pickup,
  pickupFromHub,
  pushReads,
  watchSec,
  watchStep,
} from "./message-pickup.mjs";
import {
  appendQueue,
  createMessage,
  listMessages,
  mailboxDir,
  parseQueue,
  sessionMailbox,
  storeFileFor,
} from "./messages.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { tempDir } from "./test-support/test-temp.mjs";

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
function send(text, from = "other", extra = {}) {
  const message = {
    id: `mac-b-${Date.now()}-${String(++seq).padStart(6, "0")}`,
    from: { project: from, machine: "mac-b", session: "backlog" },
    to: PROJECT,
    text,
    sentAt: new Date().toISOString(),
    ...extra,
  };
  store("peer").write(FILE, (t) => appendQueue(t, message, FILE), `message to ${PROJECT}`, { log: quiet });
  return message;
}

beforeEach(() => {
  Object.assign(process.env, IDENTITY);
  delete process.env.RISA_MESSAGES_DIR;
  root = realpathSync(tempDir("message-pickup-"));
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
    expect(r).toEqual({ delivered: [], already: [], removed: [], dropped: [], commit: null });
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

// RISA-1731: a message split in two parts, each its own store entry, picked up by the home
// and read by its reader. The main backlog session reads by the context hook (runHook) and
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
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(
      join(sessionsDir(), "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
  });
  const take = () => pickup({ main, store: store(), project: PROJECT, out: quiet, env: env() });
  /** The backlog session's hook at one tool call: the note it adds, or "". */
  const hookNote = () => {
    const out = runHook(JSON.stringify({}), /** @type {any} */ (hookEnv()));
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
  };
  /** The texts a note carries, in the order it gives them. */
  const textsIn = (/** @type {string} */ note) => [...note.matchAll(/: (part \d of 2)$/gm)].map((m) => m[1]);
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
  const deliveredTexts = () =>
    listMessages(mailboxDir(main))
      .filter((m) => m.deliveredAt)
      .map((m) => m.text);

  it("picked up in two passes: the hook reads part 1, then part 2, and neither again", () => {
    send("part 1 of 2");
    expect(take().delivered).toHaveLength(1);
    send("part 2 of 2");
    expect(take().delivered).toHaveLength(1);
    // Both are in the mailbox, in order, before any read.
    expect(listMessages(mailboxDir(main)).map((m) => [m.id, m.text])).toEqual([
      ["m1", "part 1 of 2"],
      ["m2", "part 2 of 2"],
    ]);
    expect(textsIn(hookNote())).toEqual(["part 1 of 2", "part 2 of 2"]);
    expect(hookNote()).toBe("");
    expect(deliveredTexts()).toEqual(["part 1 of 2", "part 2 of 2"]);
  });

  it("read between the passes: the hook reads part 1, then part 2 alone, and neither again", () => {
    send("part 1 of 2");
    take();
    expect(textsIn(hookNote())).toEqual(["part 1 of 2"]);
    send("part 2 of 2");
    take();
    expect(textsIn(hookNote())).toEqual(["part 2 of 2"]);
    expect(hookNote()).toBe("");
  });

  it("picked up in one pass: the hook reads both in order, and neither again", () => {
    send("part 1 of 2");
    send("part 2 of 2");
    expect(take().delivered).toHaveLength(2);
    expect(textsIn(hookNote())).toEqual(["part 1 of 2", "part 2 of 2"]);
    expect(hookNote()).toBe("");
  });

  it("messages --wait reads each pass's part in order, and a part it read isn't printed again", async () => {
    send("part 1 of 2");
    take();
    // The backlog session's own wait (readerOf): the hook then skips what it was shown (RISA-1670).
    const { who } = readerOf(main, /** @type {any} */ (hookEnv()));
    expect(who).not.toBeNull();
    const first = await waitOnce(null, who);
    expect(first).toContain("part 1 of 2");
    send("part 2 of 2");
    take();
    const second = await waitOnce(null, who);
    expect(second).toContain("part 2 of 2");
    expect(second).not.toContain("part 1 of 2");
    expect(deliveredTexts()).toEqual(["part 1 of 2", "part 2 of 2"]);
    expect(hookNote()).toBe("");
  });

  it("a coordinator whose record isn't live takes neither part: the backlog's hook reads both", async () => {
    send("part 1 of 2");
    take();
    send("part 2 of 2");
    take();
    // The coordinator's wait, with no live coordinator record. Its first check (the real
    // one: not the reader) lets the backlog's hook run at that moment; a third message
    // then comes and the next check is forced true, so the wait ends on it.
    const coordinatorEnv = { RISA_SESSION_NAME: "coordinator", RISA_SESSIONS_DIR: sessionsDir() };
    const real = readerTest(main, /** @type {any} */ (coordinatorEnv));
    expect(real).not.toBeNull();
    /** @type {string[]} */
    let atFirst = [];
    let calls = 0;
    const reads = () => {
      if (++calls > 1) return true;
      const mine = /** @type {() => boolean} */ (real)();
      atFirst = textsIn(hookNote());
      send("part 1 of 1, later");
      take();
      return mine;
    };
    const printed = await waitOnce(reads);
    expect(atFirst).toEqual(["part 1 of 2", "part 2 of 2"]);
    expect(printed).not.toContain("of 2");
    expect(printed).toContain("part 1 of 1, later");
    expect(readerTest(main, /** @type {any} */ ({ RISA_SESSION_NAME: "backlog" }))).toBeNull();
  });

  it("a live coordinator is the reader: its wait takes both parts, the backlog's hook neither", async () => {
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    writeFileSync(
      join(sessionsDir(), "coordinator.json"),
      JSON.stringify({ kind: "coordinator", pid: process.pid, started }),
    );
    send("part 1 of 2");
    take();
    send("part 2 of 2");
    take();
    expect(hookNote()).toBe("");
    const coordinatorEnv = { RISA_SESSION_NAME: "coordinator", RISA_SESSIONS_DIR: sessionsDir() };
    const printed = await waitOnce(readerTest(main, /** @type {any} */ (coordinatorEnv)));
    expect(printed.indexOf("part 1 of 2")).toBeGreaterThanOrEqual(0);
    expect(printed.indexOf("part 2 of 2")).toBeGreaterThan(printed.indexOf("part 1 of 2"));
    expect(deliveredTexts()).toEqual(["part 1 of 2", "part 2 of 2"]);
  });
});

/** The signed fields a console message for SESSION carries (the signature's value is the test's own). */
const signed = (session, sentAt = new Date().toISOString()) => ({
  id: `c-${++seq}`,
  to: session,
  sentAt,
  sig: "fictional-signature",
});
/** A console message queued for SESSION, sent AGO ms before now. */
const forSession = (session, text, ago = 0) => {
  const sentAt = new Date(Date.now() - ago).toISOString();
  return send(text, "console", { via: "console", console: signed(session, sentAt), session, sentAt });
};
/** A live record for NAME on this machine: this test's own process. */
function liveRecord(name) {
  const dir = join(main, ".loops/.sessions");
  mkdirSync(dir, { recursive: true });
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ kind: "prd", pid: process.pid, started }));
}

describe("the pickup of session-addressed messages", () => {
  it("files an entry for a live session in its own mailbox, keeping console, and removes it from the queue", () => {
    liveRecord("prd-alpha");
    const a = forSession("prd-alpha", "for alpha");
    const b = send("for the backlog");
    const r = pickup({ main, store: store(), project: PROJECT, out: quiet, env: env() });
    expect(r.removed).toEqual([a.id, b.id]);
    const box = listMessages(sessionMailbox(main, "prd-alpha"));
    expect(box.map((m) => [m.storeId, m.text, m.via, m.session, m.console])).toEqual([
      [a.id, "for alpha", "console", "prd-alpha", a.console],
    ]);
    expect(listMessages(mailboxDir(main)).map((m) => [m.storeId, m.text, m.session])).toEqual([
      [b.id, "for the backlog", undefined],
    ]);
    expect(queued()).toEqual([]);
  });

  it("leaves an entry for a session with no record here queued across two pickups", () => {
    const a = forSession("prd-beta", "for beta");
    const before = commits();
    for (let i = 0; i < 2; i++) {
      const r = pickup({ main, store: store(), project: PROJECT, out: quiet, env: env() });
      expect(r).toMatchObject({ removed: [], dropped: [], commit: null });
    }
    expect(commits()).toBe(before);
    expect(queued().map((m) => m.id)).toEqual([a.id]);
    expect(existsSync(sessionMailbox(main, "prd-beta"))).toBe(false);
  });

  it("drops one older than 24 hours, with its line, keeping a younger one", () => {
    const old = forSession("prd-beta", "too old", SESSION_KEEP_MS + 60_000);
    const young = forSession("prd-beta", "still young", SESSION_KEEP_MS - 60_000);
    const lines = [];
    const r = pickup({ main, store: store(), project: PROJECT, out: (l) => lines.push(l), env: env() });
    expect(r.removed).toEqual([old.id]);
    expect(r.dropped).toEqual([old.id]);
    expect(lines).toEqual([
      `pickup: ${old.id} from console on mac-b for prd-beta is dropped: no machine took it within 24 hours`,
    ]);
    expect(queued().map((m) => m.id)).toEqual([young.id]);
    expect(existsSync(sessionMailbox(main, "prd-beta"))).toBe(false);
  });

  it("on the hub: copies the live session's row, drops the old one uncopied, leaves the rest untaken", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const at = (ago) => new Date(now - ago).toISOString();
    const { privateKey } = generateKeyPairSync("ed25519");
    const row = (id, session, ago = 0) => signEnvelope(unsignedRow(id, session, ago), privateKey);
    const unsignedRow = (id, session, ago = 0) => ({
      id,
      from: { project: "console", machine: "mac-b", session: null },
      to: PROJECT,
      text: `text of ${id}`,
      sentAt: at(ago),
      ...(session ? { via: "console", console: signed(session, at(ago)), session } : {}),
    });
    const rows = [
      row("r-alpha", "prd-alpha"),
      row("r-beta", "prd-beta", 60_000),
      row("r-old", "prd-beta", SESSION_KEEP_MS + 1),
      row("r-backlog", null),
    ];
    const calls = [];
    const hub = (op, args) => {
      calls.push([op, args]);
      if (op === "keys.get") return { keys: { "mac-b": publicKeyOf(privateKey) } };
      if (op === "messages.drop") return { dropped: true };
      if (op === "keys.publish" || op === "messages.sync") return {};
      return op === "messages.untaken" ? { records: rows } : { taken: args.ids.length };
    };
    const lines = [];
    const r = pickupFromHub({
      main,
      project: PROJECT,
      dryRun: false,
      out: (l) => lines.push(l),
      env: { ...env(), RISA_MACHINE_KEY: join(root, "machine.key"), RISA_MACHINE_NAME: "mac-a" },
      hub,
      stateDir: join(root, "state"),
      live: new Set(["prd-alpha"]),
      now,
    });
    expect(r.removed).toEqual(["r-alpha", "r-backlog"]);
    expect(r.dropped).toEqual(["r-old"]);
    expect(calls.find(([op]) => op === "messages.drop")?.[1]).toMatchObject({ id: "r-old" });
    expect(calls.find(([op]) => op === "messages.taken")).toEqual([
      "messages.taken",
      { ids: ["r-alpha", "r-backlog"] },
    ]);
    expect(
      listMessages(sessionMailbox(main, "prd-alpha"), { now }).map((m) => [
        m.storeId,
        m.session,
        m.console?.to,
      ]),
    ).toEqual([["r-alpha", "prd-alpha", "prd-alpha"]]);
    expect(listMessages(mailboxDir(main), { now }).map((m) => m.storeId)).toEqual(["r-backlog"]);
    expect(lines.filter((l) => /dropped/.test(l))).toEqual([
      "pickup: r-old from console on mac-b for prd-beta is dropped: no machine took it within 24 hours",
    ]);
  });

  /** An unknown-key row R from mac-b; HUB stubbed: rows R, no keys, each call in CALLS, DROP's answer. */
  const hubOf =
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
    from: { project: "other", machine: "mac-b", session: "backlog" },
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
      env: { ...env(), RISA_MACHINE_KEY: join(root, "machine.key"), RISA_MACHINE_NAME: "mac-a" },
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
        hubOf(rows, calls, () => {
          throw crash;
        }),
        now,
      ),
    ).toThrow(crash);
    expect(existsSync(join(root, "state", "outbox", "r-far-dropped.json"))).toBe(true);
    const again = [];
    expect(pickAt(hubOf(rows, again), now + 60_000).dropped).toEqual(["r-far"]);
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
      pickAt(hubOf(rows, calls), at);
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
    pickAt(hubOf([unknownKeyRow(new Date(now + 30 * 60_000).toISOString())], calls), now, lines);
    expect(lines.filter((l) => l.includes(file))).toHaveLength(1);
    expect(calls.filter(([op]) => op === "messages.drop")).toHaveLength(0);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")))).toEqual(["r-far"]);
  });
});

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
