// Sending, listing and waiting (message.mjs): routeFor, pure, over made-up facts; then
// the CLI on a temp bare repo standing in for the inbox store and a temp machine config
// with two repos (a sender with `inbox`, a peer without). RISA_MACHINE_NAME,
// RISA_INBOX_STORE and RISA_MESSAGES_DIR are each test's; nothing reads ~/.risa or the
// real .loops.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { CLAIMS_FILE } from "./fleet-claims.mjs";
import { HOMES_FILE } from "./home.mjs";
import { MARKER_FILE, markerText } from "./store/live-backend.mjs";
import { consoleTarget, namelessTest, routeFor } from "./message.mjs";
import {
  MAX_TEXT,
  backlogMailbox,
  listMessages,
  mailboxDir,
  parseQueue,
  sessionMailbox,
  storeFileFor,
} from "./messages.mjs";
import { entries, outboxDir } from "./outbox.mjs";
import { processOf } from "./sessions/sessions.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { DEFAULT_NAMES, commandUsage } from "./commands/usage.ts";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const CLI = join(HERE, "message.mjs");

describe("routeFor", () => {
  const facts = {
    self: "risa",
    machine: "mac-a",
    homes: {
      risa: { machine: "mac-a" },
      sample: { machine: "mac-a" },
      faraway: { machine: "mac-b" },
      ghost: { machine: "mac-a" },
      inbox: { machine: "mac-a" },
      elsewhere: { machine: "mac-b" },
      settled: { machine: "mac-a" },
    },
    peers: [
      { name: "sample", main: "/repos/sample", inbox: true, backlog: false },
      { name: "plain", main: "/repos/plain", inbox: false, backlog: true },
      { name: "fixture-ideas", main: "/repos/fixture", inbox: true, backlog: false },
      { name: "idle", main: "/repos/idle", inbox: false, backlog: false },
      { name: "elsewhere", main: "/repos/elsewhere", inbox: false, backlog: true },
      { name: "settled", main: "/repos/settled", inbox: false, backlog: false },
    ],
    own: { main: "/repos/risa", backlog: false },
    storeProjects: ["risa", "sample", "faraway", "newbie", "fixture-ideas", "ghost"],
  };

  it("a home here goes to that peer's mailbox", () => {
    expect(routeFor("sample", facts)).toEqual({ kind: "local", main: "/repos/sample" });
  });

  it("a peer here without inbox or a home, its checkout showing a backlog session, goes to its mailbox", () => {
    expect(routeFor("plain", { ...facts, storeProjects: null })).toEqual({
      kind: "local",
      main: "/repos/plain",
    });
  });

  it("a peer here without inbox, a home or a backlog session is refused with no store, else goes through it", () => {
    const r = routeFor("idle", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("idle's backlog doesn't run on this machine and there is no inbox store");
    expect(r.why).toContain("inbox to-repo");
    expect(routeFor("idle", facts)).toEqual({ kind: "store", home: null });
  });

  it("a peer whose home is another machine goes through the store, though it has a checkout here", () => {
    expect(routeFor("elsewhere", facts)).toEqual({ kind: "store", home: "mac-b" });
    const r = routeFor("elsewhere", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("elsewhere's backlog doesn't run on this machine");
  });

  it("a peer whose home is this machine stays local, backlog record or not", () => {
    expect(routeFor("settled", facts)).toEqual({ kind: "local", main: "/repos/settled" });
  });

  it("a home elsewhere goes through the store, naming the home", () => {
    expect(routeFor("faraway", facts)).toEqual({ kind: "store", home: "mac-b" });
  });

  it("a store project with no home yet goes through the store", () => {
    expect(routeFor("newbie", facts)).toEqual({ kind: "store", home: null });
  });

  it("a home here with no checkout here goes through the store", () => {
    expect(routeFor("ghost", facts)).toEqual({ kind: "store", home: "mac-a" });
  });

  it("a peer is routed by its inbox file's stem, not its config's name", () => {
    expect(routeFor("fixture-ideas", facts)).toEqual({ kind: "store", home: null });
    expect(routeFor("fixture", facts)).toMatchObject({ kind: "refused" });
  });

  it("refuses an unknown project, naming the known ones", () => {
    const r = routeFor("smaple", facts);
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("no project smaple");
    expect(r.why).toContain("sample");
  });

  describe("its own project (RISA-1139)", () => {
    const away = { ...facts, homes: { ...facts.homes, risa: { machine: "mac-b" } } };
    const noHome = { ...facts, homes: { sample: { machine: "mac-a" } } };

    it("goes to its own main checkout's mailbox when its home is this machine", () => {
      expect(routeFor("risa", facts)).toEqual({ kind: "local", main: "/repos/risa" });
      expect(routeFor("risa", { ...facts, storeProjects: null })).toEqual({
        kind: "local",
        main: "/repos/risa",
      });
    });

    it("with no homes entry, goes local when its checkout has a backlog record, else through the store", () => {
      const here = { ...noHome, own: { main: "/repos/risa", backlog: true } };
      expect(routeFor("risa", here)).toEqual({ kind: "local", main: "/repos/risa" });
      expect(routeFor("risa", { ...here, storeProjects: null })).toEqual({
        kind: "local",
        main: "/repos/risa",
      });
      expect(routeFor("risa", noHome)).toEqual({ kind: "store", home: null });
    });

    it("goes through the store when its home is another machine, a backlog record here or not", () => {
      expect(routeFor("risa", away)).toEqual({ kind: "store", home: "mac-b" });
      expect(routeFor("risa", { ...away, own: { main: "/repos/risa", backlog: true } })).toEqual({
        kind: "store",
        home: "mac-b",
      });
    });

    it("is refused, saying why, when its backlog runs elsewhere and there is no store", () => {
      const r = routeFor("risa", { ...away, storeProjects: null });
      expect(r.kind).toBe("refused");
      expect(r.why).toContain("risa's backlog runs on mac-b and there is no inbox store");
      expect(r.why).toContain("inbox to-repo");
      const n = routeFor("risa", { ...noHome, storeProjects: null });
      expect(n.kind).toBe("refused");
      expect(n.why).toContain("risa's backlog has no session on this machine and there is no inbox store");
    });

    it("leaves the unknown-project refusal's known list without itself", () => {
      const r = routeFor("smaple", facts);
      expect(r.why).toMatch(/\(known: [^)]*\)/);
      expect(r.why.match(/\(known: ([^)]*)\)/)?.[1].split(", ")).not.toContain("risa");
    });
  });

  it("refuses a store route when there is no store, naming inbox to-repo", () => {
    const r = routeFor("faraway", { ...facts, storeProjects: null });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("inbox to-repo");
  });
});

describe("the CLI", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sender;
  /** @type {string} */ let peer;
  /** @type {Record<string, string | undefined>} */ let env;

  /** A project's main checkout at root/NAME: the fixture's risa.json, renamed, with INBOX when given. */
  const project = (/** @type {string} */ name, inbox) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, ...(inbox ? { inbox } : {}) }));
    return dir;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    spawnSync("node", [CLI, ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra },
    });

  beforeAll(() => {
    root = realpathSync(tempDir("message-test-"));
    remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    sender = project("sender", { repo: remote });
    peer = project("plain", null);
    // plain's backlog runs here: its checkout has a backlog session record (ended).
    mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(peer, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    project("idle", null);
    const machineFile = join(root, "machine.json");
    writeFileSync(
      machineFile,
      JSON.stringify({ repos: [{ path: sender }, { path: peer }, { path: join(root, "idle") }] }),
    );
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "sender-box"),
      RISA_SESSION: "backlog",
    };
    // faraway's home is another machine's.
    storeFor(remote, { env }).write(
      HOMES_FILE,
      () => JSON.stringify({ faraway: { machine: "mac-b", since: "2026-11-28T10:00:00Z" } }) + "\n",
      "home: faraway on mac-b",
      { log: () => {} },
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // These send --to coordinator: a CLI send to a peer with no --to goes to its backlog
  // session (message-peer-backlog.test.mjs); the project mailbox is what they exercise.
  it("a local send lands in the peer's main checkout's mailbox, not the sender's", () => {
    const r = run(sender, ["message", "plain", "the fixture api moved to v2", "--to", "coordinator"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent m1 to plain --to coordinator (this machine)");
    const [m] = listMessages(mailboxDir(peer));
    expect(m).toMatchObject({
      id: "m1",
      to: "plain",
      text: "the fixture api moved to v2",
      storeId: null,
      from: { project: "sender", machine: "mac-a", session: "backlog" },
    });
    expect(existsSync(join(root, "sender-box"))).toBe(false);
  });

  it("an away send adds one entry to the project's store file and prints its home", () => {
    const r = run(sender, ["message", "faraway", "tell me when the fix ships"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent to faraway through the inbox store (home: mac-b)");
    const probe = { ...env, RISA_INBOX_STORE: join(root, "probe-clones") };
    const file = storeFileFor("faraway");
    const queue = parseQueue(storeFor(remote, { env: probe }).read(file), file);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      to: "faraway",
      text: "tell me when the fix ships",
      from: { project: "sender", machine: "mac-a" },
    });
    const subject = execFileSync("git", ["-C", remote, "log", "-1", "--format=%s", "main"], {
      encoding: "utf8",
    }).trim();
    expect(subject).toBe("message: sender to faraway");
  });

  it("a peer with a checkout here but no backlog session here goes through the store", () => {
    const r = run(sender, ["message", "idle", "is this read anywhere"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent to idle through the inbox store (home: no home yet)");
    expect(listMessages(mailboxDir(join(root, "idle")))).toEqual([]);
  });

  it("refuses an unknown project, naming the known ones but not itself", () => {
    const r = run(sender, ["message", "nobody", "hello"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no project nobody");
    expect(r.stderr).toContain("plain");
    expect(r.stderr.match(/\(known: ([^)]*)\)/)?.[1].split(", ")).not.toContain("sender");
  });

  it("a send to its own project, its backlog here, lands in its own mailbox naming the sending session", () => {
    const own = project("own", null);
    mkdirSync(join(own, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(own, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine-own.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: own }, { path: peer }] }));
    const box = join(root, "own-box");
    const r = run(own, ["message", "own", "the triage found two duplicates", "--session", "inbox"], {
      RISA_MACHINE_CONFIG: machineFile,
      RISA_INBOX_STORE: join(root, "own-clones"),
      RISA_MESSAGES_DIR: box,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent m1 to own (this machine)");
    const [m] = listMessages(box);
    expect(m).toMatchObject({
      id: "m1",
      to: "own",
      text: "the triage found two duplicates",
      storeId: null,
      from: { project: "own", machine: "mac-a", session: "inbox" },
    });
    // Without RISA_MESSAGES_DIR, its own mailbox is its main checkout's.
    const plainBox = run(own, ["message", "own", "a second note"], {
      RISA_MACHINE_CONFIG: machineFile,
      RISA_INBOX_STORE: join(root, "own-clones"),
      RISA_MESSAGES_DIR: "",
    });
    expect(plainBox.status).toBe(0);
    expect(listMessages(mailboxDir(own))).toMatchObject([
      { text: "a second note", from: { project: "own", session: "backlog" } },
    ]);
  });

  it("refuses when a store is needed and there is none, naming inbox to-repo", () => {
    const lone = project("lone", null);
    const other = project("other", null);
    const machineFile = join(root, "machine-nostore.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: lone }, { path: other }] }));
    const r = run(lone, ["message", "faraway", "hello"], {
      RISA_MACHINE_CONFIG: machineFile,
      RISA_INBOX_STORE: join(root, "no-clones"),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("inbox to-repo");
  });

  it("--wait, started before a local send, exits with it and marks it delivered; --done hides it", async () => {
    // The peer's own mailbox is its main checkout's (no RISA_MESSAGES_DIR).
    const asPeer = {
      RISA_CONFIG: join(peer, "risa.json"),
      RISA_MESSAGES_DIR: "",
      RISA_MESSAGES_POLL_MS: "50",
    };
    // The waiter is plain's backlog session, live (this test's process): a wait whose
    // session's record is ended stops (RISA-2744, RISA-2788). The ended record comes back after.
    const record = join(peer, ".loops", ".sessions", "backlog.json");
    const ended = readFileSync(record, "utf8");
    const started = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
    writeFileSync(record, JSON.stringify({ pid: process.pid, kind: "backlog", started }));
    onTestFinished(() => writeFileSync(record, ended));
    // What earlier tests sent is waiting already: a first --wait takes it at once.
    const first = run(peer, ["messages", "--wait"], asPeer);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("m1  sender@mac-a");

    const waiter = spawn("node", [CLI, "messages", "--wait", "--main", peer], { env: { ...env, ...asPeer } });
    let out = "";
    waiter.stdout.on("data", (d) => (out += d));
    const exited = new Promise((res) => waiter.on("exit", res));
    await new Promise((res) => setTimeout(res, 300));
    expect(out).toBe("");
    const sent = run(sender, ["message", "plain", "answer when you can", "--to", "coordinator"]);
    expect(sent.stdout.trim()).toBe("sent m2 to plain --to coordinator (this machine)");
    const timeout = new Promise((res) => setTimeout(() => res("timed out"), scaledWait(15_000)));
    const code = await Promise.race([exited, timeout]);
    if (code === "timed out") waiter.kill();
    expect(code).toBe(0);
    expect(out).toContain("m2  sender@mac-a");
    expect(out).toContain("answer when you can");
    expect(out).not.toContain("m1 ");
    const m2 = listMessages(mailboxDir(peer)).find((m) => m.id === "m2");
    expect(m2?.deliveredAt).toBeTruthy();

    const done = run(peer, ["messages", "--done", "m2"], asPeer);
    expect(done.stdout.trim()).toBe("m2 done");
    const list = run(peer, ["messages", "--json"], asPeer);
    expect(JSON.parse(list.stdout).map((m) => m.id)).toEqual(["m1"]);
    expect(run(peer, ["messages"], asPeer).stdout).not.toContain("m2");
    expect(run(peer, ["messages", "--done", "m2"], asPeer).stderr).toContain("no undone message m2");
  }, 60_000);
});

// RISA-1670: m262, risa's two-part message to caretook, reached its reader as part 2 only.
// The store's history shows both parts queued (each under MAX_TEXT) and both picked up by
// the home, so neither a refused long text nor a lost write on the sending side was the
// cause; these pin the sending side and the listing for a multi-part message.
describe("a multi-part message to another project (RISA-1670)", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sender;
  /** @type {string} */ let peer;
  /** @type {Record<string, string | undefined>} */ let env;

  const project = (/** @type {string} */ name, inbox) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...fixture, name, ...(inbox ? { inbox } : {}) }));
    return dir;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    runGroup("node", [CLI, ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(main, "risa.json"), ...extra },
    });
  const asPeer = () => ({ RISA_CONFIG: join(peer, "risa.json"), RISA_MESSAGES_DIR: "" });
  let probes = 0;
  const storeQueue = (/** @type {string} */ name) => {
    const file = storeFileFor(name);
    const probe = { ...env, RISA_INBOX_STORE: join(root, `probe-${probes++}`) };
    return parseQueue(storeFor(remote, { env: probe }).read(file), file);
  };

  beforeAll(() => {
    root = realpathSync(tempDir("message-parts-"));
    remote = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", remote]);
    sender = project("sender", { repo: remote });
    peer = project("plain", null);
    mkdirSync(join(peer, ".loops", ".sessions"), { recursive: true });
    writeFileSync(
      join(peer, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sender }, { path: peer }] }));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "sender-box"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_SESSION: "backlog",
    };
    storeFor(remote, { env }).write(
      HOMES_FILE,
      () => JSON.stringify({ faraway: { machine: "mac-b", since: "2026-11-28T10:00:00Z" } }) + "\n",
      "home: faraway on mac-b",
      { log: () => {} },
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("a two-paragraph text shows both paragraphs in the listing and in --wait", () => {
    const text =
      "part 1 of 2: the fixture api moved to v2.\n\npart 2 of 2: the sample client follows next week.";
    const sent = run(sender, ["message", "plain", text, "--to", "coordinator"]);
    expect(sent.stderr).toBe("");
    expect(sent.status).toBe(0);
    const listed = run(peer, ["messages"], asPeer());
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("part 1 of 2: the fixture api moved to v2.");
    expect(listed.stdout).toContain("part 2 of 2: the sample client follows next week.");
    // The waiter's session (RISA_SESSION backlog) needs a record: a named wait with none
    // at its start is refused (RISA-2824). This test's process stands in, live.
    mkdirSync(env.RISA_SESSIONS_DIR, { recursive: true });
    writeFileSync(
      join(env.RISA_SESSIONS_DIR, "backlog.json"),
      JSON.stringify({ pid: process.pid, kind: "backlog" }),
    );
    const waited = run(peer, ["messages", "--wait"], asPeer());
    expect(waited.status).toBe(0);
    expect(waited.stdout).toContain("part 1 of 2: the fixture api moved to v2.");
    expect(waited.stdout).toContain("part 2 of 2: the sample client follows next week.");
  });

  it("two sends back to back on the local route leave both in the recipient's mailbox", () => {
    const before = listMessages(mailboxDir(peer)).length;
    expect(run(sender, ["message", "plain", "local part 1 of 2", "--to", "coordinator"]).status).toBe(0);
    expect(run(sender, ["message", "plain", "local part 2 of 2", "--to", "coordinator"]).status).toBe(0);
    const texts = listMessages(mailboxDir(peer)).map((m) => m.text);
    expect(texts).toHaveLength(before + 2);
    expect(texts.slice(-2)).toEqual(["local part 1 of 2", "local part 2 of 2"]);
  });

  it("two sends back to back on the store route leave both in the recipient's queue", () => {
    expect(run(sender, ["message", "faraway", "store part 1 of 2"]).status).toBe(0);
    expect(run(sender, ["message", "faraway", "store part 2 of 2"]).status).toBe(0);
    expect(storeQueue("faraway").map((m) => m.text)).toEqual(["store part 1 of 2", "store part 2 of 2"]);
  });

  it("a text over MAX_TEXT exits non-zero naming its length and the limit, sending nothing", () => {
    const long = "x".repeat(MAX_TEXT + 1);
    const before = listMessages(mailboxDir(peer)).length;
    const local = run(sender, ["message", "plain", long, "--to", "coordinator"]);
    expect(local.status).not.toBe(0);
    expect(local.stderr).toContain(String(MAX_TEXT + 1));
    expect(local.stderr).toContain(String(MAX_TEXT));
    expect(listMessages(mailboxDir(peer))).toHaveLength(before);
    const queued = storeQueue("faraway").length;
    const away = run(sender, ["message", "faraway", long]);
    expect(away.status).not.toBe(0);
    expect(away.stderr).toContain(String(MAX_TEXT + 1));
    expect(away.stderr).toContain(String(MAX_TEXT));
    expect(storeQueue("faraway")).toHaveLength(queued);
  });
});

describe("consoleTarget", () => {
  const records = new Map([
    ["prd-alpha", { record: { topic: "alpha" }, live: true }],
    ["plan-beta", { record: {}, live: false }],
  ]);
  const none = () => false;

  it("files backlog and coordinator by role, a live record in its mailbox, and queues an unknown name", () => {
    expect(consoleTarget("backlog", { records: new Map(), claimed: none })).toEqual({ kind: "backlog" });
    expect(consoleTarget("coordinator", { records: new Map(), claimed: none })).toEqual({
      kind: "coordinator",
    });
    expect(consoleTarget("prd-alpha", { records, claimed: none })).toEqual({ kind: "session" });
    expect(consoleTarget("slice-gamma-1", { records, claimed: none })).toEqual({ kind: "queue" });
  });

  it("refuses an ended record unless another machine claims its topic (from its name)", () => {
    expect(consoleTarget("plan-beta", { records, claimed: none })).toMatchObject({ kind: "refused" });
    expect(consoleTarget("plan-beta", { records, claimed: (t) => t === "beta" })).toEqual({ kind: "queue" });
  });

  it("refuses a slice with no record while its prd runs here", () => {
    const r = consoleTarget("slice-alpha-2", { records, claimed: none });
    expect(r.kind).toBe("refused");
    expect(r.why).toContain("prd-alpha");
  });
});

describe("message --console to a session (console-direct)", () => {
  const SIG = "ab".repeat(32);
  const signed = (/** @type {string} */ to, id = `c-${to}`) =>
    JSON.stringify({
      id,
      to,
      text: `a fictional note for ${to}`,
      sentAt: "2026-11-30T10:00:00.000Z",
      sig: SIG,
    });
  const self = processOf(process.pid);
  const LIVE = { pid: process.pid, started: new Date(self?.startedMs ?? Date.now()).toISOString() };

  /**
   * A project "studio" with `inbox` on a fresh bare store, on mac-a, with records
   * prd-alpha (live, unless PRD is false) and plan-alpha (ended); MARKER in the store
   * when given.
   */
  const studio = (/** @type {string | null} */ marker = null, { prd = true } = {}) => {
    const dir = realpathSync(tempDir("message-console-"));
    const remote = join(dir, "store.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    const main = join(dir, "studio");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...fixture, name: "studio", inbox: { repo: remote } }),
    );
    if (prd)
      writeFileSync(
        join(sessions, "prd-alpha.json"),
        JSON.stringify({ ...LIVE, kind: "orchestrator", topic: "alpha" }),
      );
    writeFileSync(
      join(sessions, "plan-alpha.json"),
      JSON.stringify({
        pid: 1,
        kind: "planner",
        topic: "alpha",
        started: "2026-11-28T08:00:00Z",
        ended: "2026-11-28T09:00:00Z",
        exit: 0,
      }),
    );
    const machineFile = join(dir, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: main }] }));
    const env = {
      ...process.env,
      HOME: join(dir, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(dir, "clones"),
      RISA_MESSAGES_DIR: join(dir, "box"),
      RISA_SESSIONS_DIR: join(dir, "elsewhere-sessions"),
      // Nothing listens on port 1.
      RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet",
    };
    const store = storeFor(remote, { env });
    if (marker !== null) store.write(MARKER_FILE, () => marker, "fixture marker", { log: () => {} });
    const run = (/** @type {string} */ input) =>
      spawnSync(process.execPath, [CLI, "message", "--console", "--main", main], {
        input,
        encoding: "utf8",
        env,
      });
    let p = 0;
    const queue = () =>
      parseQueue(
        storeFor(remote, { env: { ...env, RISA_INBOX_STORE: join(dir, `probe-${p++}`) } }).read(
          storeFileFor("studio"),
        ),
      );
    return { dir, main, env, store, run, queue };
  };

  it("files a live session's message once in its own mailbox", () => {
    const s = studio();
    const r = s.run(signed("prd-alpha"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("filed console message c-prd-alpha as m1 for prd-alpha");
    const box = sessionMailbox(s.main, "prd-alpha", s.env);
    expect(listMessages(box)).toMatchObject([
      {
        id: "m1",
        session: "prd-alpha",
        via: "console",
        console: { id: "c-prd-alpha", to: "prd-alpha", sig: SIG },
        from: { project: "studio", machine: "mac-a", session: "console" },
      },
    ]);
    const again = s.run(signed("prd-alpha"));
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("nothing filed");
    expect(listMessages(box)).toHaveLength(1);
    expect(existsSync(join(s.dir, "box"))).toBe(false);
  });

  it("refuses an ended session, naming it, and queues it while another machine claims its topic", () => {
    const s = studio();
    const r = s.run(signed("plan-alpha"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("plan-alpha");
    expect(r.stderr).toContain("not filed");
    expect(s.queue()).toEqual([]);
    const at = new Date().toISOString();
    s.store.write(
      CLAIMS_FILE,
      () =>
        JSON.stringify({
          v: 1,
          claims: [
            {
              project: "studio",
              topic: "alpha",
              machine: "mac-b",
              account: null,
              at,
              renewedAt: at,
              state: "running",
            },
          ],
        }),
      "fleet: claim studio/alpha",
      { log: () => {} },
    );
    const q = s.run(signed("plan-alpha"));
    expect(q.stderr).toBe("");
    expect(q.status).toBe(0);
    expect(q.stdout).toContain("queued console message c-plan-alpha for plan-alpha");
    expect(s.queue()).toMatchObject([{ session: "plan-alpha", via: "console" }]);
  });

  it("refuses a slice with no record while its prd is live here, naming the prd", () => {
    const s = studio();
    const r = s.run(signed("slice-alpha-2"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("prd-alpha");
    expect(s.queue()).toEqual([]);
  });

  it("queues a name with no record here as one store entry carrying session, via and console", () => {
    // No prd-alpha here: the topic runs on another machine.
    const s = studio(null, { prd: false });
    const r = s.run(signed("slice-alpha-3"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(
      "queued console message c-slice-alpha-3 for slice-alpha-3, for whichever machine runs it: sent to studio through the inbox store (home: no home yet)",
    );
    const queue = s.queue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      to: "studio",
      text: "a fictional note for slice-alpha-3",
      from: { project: "studio", machine: "mac-a", session: "console" },
      session: "slice-alpha-3",
      via: "console",
      console: {
        id: "c-slice-alpha-3",
        to: "slice-alpha-3",
        text: "a fictional note for slice-alpha-3",
        sig: SIG,
      },
    });
  });

  it("with messages on the hub, puts the same record in the outbox", () => {
    const s = studio(markerText(["messages"]), { prd: false });
    const r = s.run(signed("slice-alpha-3"));
    expect(r.stderr).not.toContain("not filed");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("queued console message c-slice-alpha-3 for slice-alpha-3");
    expect(r.stdout).toContain("outbox");
    expect(entries({ dir: outboxDir(s.env) })).toMatchObject([
      {
        to: "studio",
        session: "slice-alpha-3",
        via: "console",
        console: { id: "c-slice-alpha-3", sig: SIG },
      },
    ]);
    expect(s.queue()).toEqual([]);
  });

  it("files backlog in the backlog session's own folder, never the coordinator's mailbox (RISA-2383)", () => {
    const s = studio();
    const r = s.run(signed("backlog"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("filed console message c-backlog as m1 for backlog");
    expect(listMessages(backlogMailbox(s.main))).toMatchObject([
      { via: "console", console: { to: "backlog" } },
    ]);
    expect(existsSync(join(s.dir, "box"))).toBe(false);
  });

  it("files coordinator in the project mailbox the coordinator reads, live or not (RISA-2383)", () => {
    const s = studio();
    writeFileSync(
      join(s.main, ".loops", ".sessions", "coordinator.json"),
      JSON.stringify({ ...LIVE, kind: "coordinator" }),
    );
    const r = s.run(signed("coordinator"));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("filed console message c-coordinator as m1 for coordinator");
    expect(listMessages(join(s.dir, "box"))).toMatchObject([
      { via: "console", console: { to: "coordinator" } },
    ]);
    expect(existsSync(join(s.main, ".loops", ".messages-to", "coordinator"))).toBe(false);
    // Ended, it still files there: the backlog session reads that mailbox with no coordinator live.
    const ended = studio();
    const e = ended.run(signed("coordinator"));
    expect(e.status).toBe(0);
    expect(listMessages(join(ended.dir, "box"))).toHaveLength(1);
    expect(ended.queue()).toEqual([]);
  });

  it("refuses a name that isn't a session's, naming the rule", () => {
    const s = studio();
    for (const to of ["prd alpha", "prd/alpha", "../x", ""]) {
      const r = s.run(signed(to, "c-bad"));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("to must be a session's name");
    }
    expect(existsSync(join(s.main, ".loops", ".messages-to"))).toBe(false);
  });

  it("refuses a name with no record here when there is no inbox store", () => {
    const s = studio();
    const lone = join(s.dir, "lone");
    mkdirSync(lone, { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(lone, "risa.json"), JSON.stringify({ ...fixture, name: "lone" }));
    writeFileSync(join(s.dir, "machine-lone.json"), JSON.stringify({ repos: [{ path: lone }] }));
    const r = spawnSync(process.execPath, [CLI, "message", "--console", "--main", lone], {
      input: signed("prd-zeta"),
      encoding: "utf8",
      env: {
        ...s.env,
        RISA_CONFIG: join(lone, "risa.json"),
        RISA_MACHINE_CONFIG: join(s.dir, "machine-lone.json"),
        RISA_INBOX_STORE: join(s.dir, "lone-clones"),
      },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no inbox store");
  });

  describe("a send's own git calls (RISA-2598)", () => {
    /**
     * A send of TEXT to studio, studio's own store route, with `git` on PATH a stub that logs
     * each call: its result and the git calls it made (one line each).
     * @param {ReturnType<typeof studio>} s @param {string} text
     */
    const counted = (s, text) => {
      const bin = join(s.dir, "bin");
      const log = join(s.dir, `git-${Math.random().toString(36).slice(2)}.log`);
      if (!existsSync(join(bin, "git"))) {
        const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
        mkdirSync(bin, { recursive: true });
        writeFileSync(
          join(bin, "git"),
          `#!/bin/sh\nprintf '%s\\n' "$*" >> "$RISA_TEST_GIT_LOG"\nexec ${real} "$@"\n`,
          { mode: 0o755 },
        );
      }
      const preload = join(bin, "node-count.mjs");
      if (!existsSync(preload))
        writeFileSync(
          preload,
          'import { appendFileSync } from "node:fs";\n' +
            'appendFileSync(process.env.RISA_TEST_GIT_LOG, `node ${process.argv.slice(1).join(" ")}\\n`);\n',
        );
      writeFileSync(log, "");
      const r = spawnSync(process.execPath, [CLI, "message", "studio", text, "--main", s.main], {
        encoding: "utf8",
        env: {
          ...s.env,
          PATH: `${bin}:${s.env.PATH}`,
          NODE_OPTIONS: `${s.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(preload).href}`.trim(),
          RISA_TEST_GIT_LOG: log,
          RISA_SESSION: "backlog",
          RISA_SESSION_NAME: "",
        },
      });
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      // The send's own process logs itself first; each node line after it is a child (the hub calls).
      const nodes = lines.filter((c) => c.startsWith("node "));
      return {
        r,
        calls: lines.filter((c) => !c.startsWith("node ")),
        children: nodes.slice(1),
      };
    };
    const fetches = (/** @type {string[]} */ calls) => calls.filter((c) => / fetch /.test(c)).length;

    it("a hub send by the last fetched copy fetches nothing and reads the store in three calls", () => {
      const s = studio(markerText(["messages"]), { prd: false });
      const { r, calls, children } = counted(s, "a fictional note through the hub");
      expect(r.status).toBe(0);
      expect(entries({ dir: outboxDir(s.env) })).toMatchObject([
        { to: "studio", text: "a fictional note through the hub" },
      ]);
      expect(s.queue()).toEqual([]);
      // Before: a fetch and ten reads (the homes, the files, the marker, peersOf's again).
      expect(fetches(calls)).toBe(0);
      expect(calls.length).toBeLessThanOrEqual(3);
      // The one node child is the drain's hub call (hub.mjs hubCall's hub-ops.mjs), as before:
      // twelve children before (a fetch, ten reads, the hub call), four now.
      expect(children).toEqual([expect.stringMatching(/hub-ops\.mjs$/)]);
      expect(calls.length + children.length).toBeLessThanOrEqual(4);
    });

    it("a store send reads its facts with one fetch in seven calls, and a cutover its copy predates still reaches the hub", () => {
      const s = studio(markerText(["claims"]), { prd: false });
      const { r, calls, children } = counted(s, "a fictional note through the store");
      expect(r.status).toBe(0);
      expect(s.queue()).toMatchObject([{ to: "studio", text: "a fictional note through the store" }]);
      // The facts (the last copy's tip, texts and listing; not the hub's, so a fetch and
      // the three again), then the write's own fetch-edit-push. Before: a fetch and ten
      // reads ahead of the write.
      const facts = calls.findIndex((c) => / fetch /.test(c));
      const write = calls.findIndex((c, i) => i > facts && / fetch /.test(c));
      expect(facts).toBeGreaterThanOrEqual(0);
      expect(write).toBeGreaterThan(facts);
      expect(write).toBeLessThanOrEqual(7);
      // A store send calls no hub: no node child.
      expect(children).toEqual([]);
      // The cutover reaches the store through another clone: this one's copy predates it.
      storeFor(s.store.repo, { env: { ...s.env, RISA_INBOX_STORE: join(s.dir, "cutover") } }).write(
        MARKER_FILE,
        () => markerText(["messages"]),
        "fixture marker",
        { log: () => {} },
      );
      const later = counted(s, "a fictional note after the cutover");
      expect(later.r.status).toBe(0);
      expect(entries({ dir: outboxDir(s.env) })).toMatchObject([
        { to: "studio", text: "a fictional note after the cutover" },
      ]);
      expect(s.queue()).toHaveLength(1);
      expect(later.children).toEqual([expect.stringMatching(/hub-ops\.mjs$/)]);
    });
  });
});

describe("message --to (direct-messaging)", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {string} */ let sample;
  /** @type {Record<string, string | undefined>} */ let env;

  const run = (/** @type {string[]} */ args, extra = {}) =>
    spawnSync("node", [CLI, ...args, "--main", sample], {
      encoding: "utf8",
      env: { ...env, RISA_CONFIG: join(sample, "risa.json"), ...extra },
    });
  const texts = (/** @type {string} */ dir) => listMessages(dir).map((m) => m.text);

  beforeAll(() => {
    root = realpathSync(tempDir("message-to-test-"));
    remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    // Its config name is `sample`, its store name `sample-store` (its inbox file's stem).
    sample = join(root, "sample");
    mkdirSync(join(sample, ".loops", ".sessions"), { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(sample, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, file: "sample-store.md" } }),
    );
    // Its registry names the topics alpha and t1 (no session of either runs).
    mkdirSync(join(sample, "plans"), { recursive: true });
    writeFileSync(
      join(sample, "plans", "backlog.md"),
      [
        "# Backlog",
        "",
        "## PRDs",
        "",
        "| PRD | Flags | After | Hot files | Doc and notes |",
        "| --- | --- | --- | --- | --- |",
        "| `alpha` | — | — | — | — |",
        "| `t1` | — | — | — | — |",
        "",
      ].join("\n"),
    );
    // Its backlog runs here: a backlog session record (ended), no homes entry.
    writeFileSync(
      join(sample, ".loops", ".sessions", "backlog.json"),
      JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
    );
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: sample }] }));
    env = {
      ...process.env,
      HOME: join(root, "home"),
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_MACHINE_CONFIG: machineFile,
      RISA_MACHINE_NAME: "alpha",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: "",
      RISA_SESSION: "coordinator",
      RISA_SESSION_NAME: "coordinator",
    };
    // other's home is beta.
    storeFor(remote, { env }).write(
      HOMES_FILE,
      () => JSON.stringify({ other: { machine: "beta", since: "2026-11-28T10:00:00Z" } }) + "\n",
      "home: other on beta",
      { log: () => {} },
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("a coordinator's --to backlog lands in the backlog folder, never the project mailbox (RISA-1564)", () => {
    const r = run(["message", "sample", "the wave landed", "--to", "backlog"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(listMessages(backlogMailbox(sample))).toMatchObject([
      { text: "the wave landed", to: "sample-store", session: "backlog" },
    ]);
    expect(texts(mailboxDir(sample))).not.toContain("the wave landed");
  });

  it("--to coordinator lands in the project mailbox, a session name in its own folder", () => {
    expect(run(["message", "sample", "for the coordinator", "--to", "coordinator"]).status).toBe(0);
    expect(run(["message", "sample", "for the prd", "--to", "prd-alpha"]).status).toBe(0);
    expect(texts(mailboxDir(sample))).toContain("for the coordinator");
    expect(listMessages(sessionMailbox(sample, "prd-alpha", {}))).toMatchObject([
      { text: "for the prd", session: "prd-alpha" },
    ]);
    expect(texts(backlogMailbox(sample))).not.toContain("for the coordinator");
  });

  it("a project named by its config name reaches its store name's mailbox (RISA-1815)", () => {
    const r = run(["message", "sample", "checkpoints due"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const m = listMessages(mailboxDir(sample)).find((x) => x.text === "checkpoints due");
    expect(m).toMatchObject({ to: "sample-store", from: { project: "sample-store" } });
  });

  it("a send to another machine carries the addressed name in session", () => {
    const r = run(["message", "other", "is the fixture ready", "--to", "prd-beta"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const probe = { ...env, RISA_INBOX_STORE: join(root, "probe-clones") };
    const file = storeFileFor("other");
    expect(parseQueue(storeFor(remote, { env: probe }).read(file), file)).toMatchObject([
      { to: "other", text: "is the fixture ready", session: "prd-beta" },
    ]);
  });

  it("orchestrator:<topic> and a bare registry topic reach prd-<topic>; an unknown name is refused (RISA-2662, RISA-2667)", () => {
    for (const to of ["orchestrator:t1", "t1"]) {
      const r = run(["message", "sample", `asked via ${to}`, "--to", to]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    }
    expect(texts(sessionMailbox(sample, "prd-t1", {}))).toEqual([
      "asked via orchestrator:t1",
      "asked via t1",
    ]);
    const r = run(["message", "sample", "for nobody", "--to", "nobody"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("orchestrator:<topic>");
    expect(r.stdout).not.toContain("sent");
    expect(texts(sessionMailbox(sample, "nobody", {}))).toEqual([]);
    expect([...texts(mailboxDir(sample)), ...texts(backlogMailbox(sample))]).not.toContain("for nobody");
  });

  it("a slice live only on another machine (its topic claimed there) is accepted (RISA-2727)", () => {
    const before = run(["message", "sample", "for the far slice", "--to", "slice-gamma-3"]);
    expect(before.status).not.toBe(0);
    const at = new Date().toISOString();
    storeFor(remote, { env }).write(
      CLAIMS_FILE,
      () =>
        JSON.stringify({
          v: 1,
          claims: [
            {
              project: "sample-store",
              topic: "gamma",
              machine: "beta",
              account: null,
              at,
              renewedAt: at,
              state: "running",
            },
          ],
        }),
      "fleet: claim sample-store/gamma",
      { log: () => {} },
    );
    const r = run(["message", "sample", "for the far slice", "--to", "slice-gamma-3"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(texts(sessionMailbox(sample, "slice-gamma-3", {}))).toEqual(["for the far slice"]);
  });

  it("a headless slice whose session has ended is refused naming its restart, the message kept; a live one is sent (RISA-3016)", () => {
    const sessions = join(sample, ".loops", ".sessions");
    const me = processOf(process.pid);
    if (!me) throw new Error("no ps reading of the test's own process");
    const slice = (/** @type {Record<string, unknown>} */ extra) => ({
      pid: process.pid,
      kind: "slice",
      topic: "t1",
      headless: "true",
      started: new Date(me.startedMs).toISOString(),
      ...extra,
    });
    writeFileSync(
      join(sessions, "slice-t1-4.json"),
      JSON.stringify(slice({ ended: new Date().toISOString() })),
    );
    writeFileSync(join(sessions, "slice-t1-5.json"), JSON.stringify(slice({})));
    const ended = run(["message", "sample", "fix the lint", "--to", "slice-t1-4"]);
    expect(ended.status).not.toBe(0);
    expect(ended.stdout).not.toContain("sent");
    expect(ended.stderr).toContain("slice t1 4 --restart");
    expect(texts(sessionMailbox(sample, "slice-t1-4", {}))).toEqual(["fix the lint"]);
    const live = run(["message", "sample", "fix the format", "--to", "slice-t1-5"]);
    expect(live.stderr).toBe("");
    expect(live.status).toBe(0);
    expect(texts(sessionMailbox(sample, "slice-t1-5", {}))).toEqual(["fix the format"]);
  });

  it("names a fleet claims read error, never 'no live session' (RISA-2727)", () => {
    const store = storeFor(remote, { env });
    const kept = store.read(CLAIMS_FILE);
    store.write(CLAIMS_FILE, () => "not json\n", "fleet: a broken claims file", { log: () => {} });
    try {
      const r = run(["message", "sample", "while claims are broken", "--to", "slice-delta-2"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("fleet claims can't be read");
      expect(texts(sessionMailbox(sample, "slice-delta-2", {}))).toEqual([]);
    } finally {
      store.write(CLAIMS_FILE, () => kept ?? "", "fleet: claims back", { log: () => {} });
    }
  });

  it("names a registry read error, never 'no topic' (RISA-2727)", () => {
    const registry = join(sample, "plans", "backlog.md");
    const text = readFileSync(registry, "utf8");
    rmSync(registry);
    mkdirSync(registry);
    try {
      const r = run(["message", "sample", "while unreadable", "--to", "t1"]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("EISDIR");
    } finally {
      rmSync(registry, { recursive: true });
      writeFileSync(registry, text);
    }
  });

  it("refuses console and risa as --to, sending nothing", () => {
    for (const to of ["console", "risa"]) {
      const r = run(["message", "sample", "not for a project", "--to", to]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(to);
    }
    expect([...texts(mailboxDir(sample)), ...texts(backlogMailbox(sample))]).not.toContain(
      "not for a project",
    );
  });

  it("the message help names --to and the text limit", () => {
    const help = commandUsage(DEFAULT_NAMES, "message");
    expect(help).toContain("--to");
    expect(help).toContain(String(MAX_TEXT));
  });
});

describe("namelessTest (RISA-2728)", () => {
  it("a caller with no session never takes project mail, whoever is live", () => {
    expect(namelessTest("")?.()).toBe(false);
    expect(namelessTest("hotfix-x")).toBeNull();
  });
});
