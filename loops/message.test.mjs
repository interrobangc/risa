// Sending, listing and waiting (message.mjs): routeFor, pure, over made-up facts; then
// the CLI on a temp bare repo standing in for the inbox store and a temp machine config
// with two repos (a sender with `inbox`, a peer without). RISA_MACHINE_NAME,
// RISA_INBOX_STORE and RISA_MESSAGES_DIR are each test's; nothing reads ~/.risa or the
// real .loops.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { HOMES_FILE } from "./home.mjs";
import { routeFor } from "./message.mjs";
import { listMessages, mailboxDir, parseQueue, storeFileFor } from "./messages.mjs";
import { scaledWait } from "./test-limits.mjs";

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
    root = realpathSync(mkdtempSync(join(tmpdir(), "message-test-")));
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

  it("a local send lands in the peer's main checkout's mailbox, not the sender's", () => {
    const r = run(sender, ["message", "plain", "the fixture api moved to v2"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("sent m1 to plain (this machine)");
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
    const sent = run(sender, ["message", "plain", "answer when you can"]);
    expect(sent.stdout.trim()).toBe("sent m2 to plain (this machine)");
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
