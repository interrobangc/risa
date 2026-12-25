// The move of a checkout's mailboxes to the hub (mailbox-move.ts, pickup.ts sweepFiles;
// direct-messaging-3 slice 9), on one freshHub. The move's and the pickup's calls reach it in this
// process (runOp, as hubCall's child runs it): a child per call took 2-3 s at a load of 15, and a
// move makes several (RISA-4433); the sends' and the hub's own setup still go through the child.
// Each test has a checkout, a project and a hub state folder (HOME) of its own. Projects, machines, releases and
// sessions are fictional; a process table is given, never read.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionsHere } from "../commands/message-move.ts";
import { nameOf } from "../roles/door.ts";
import { tell } from "./wait-tell.ts";
import { moveLines, moveMail } from "./mailbox-move.ts";
import { pickup } from "./pickup.ts";
import { watchLockOf } from "./watch-lock.ts";
import { consoleTo, send } from "../commands/message-send.ts";
import {
  ON_HUB,
  backlogMailbox,
  consoleSig,
  createMessage,
  listMessages,
  localId,
  mailboxDir,
  markDone,
  markShown,
  readNote,
  sessionMailbox,
} from "./messages.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { runOp } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { jobsIn } from "../test-support/job-record.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");
const OWN = JSON.parse(readFileSync(join(LOOPS, "..", "package.json"), "utf8")).version;
const OLD = "/fictional/releases/v0.1.0/loops";
const ANNA = { session: "coordinator", started: "2026-12-01T08:00:00.000Z" };
const STARTED = new Date(Date.now() - process.uptime() * 1000).toISOString();

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
let n = 0;

beforeAll(async () => {
  root = tempDir("mailbox-move");
  hub = await freshHub(join(root, "hub"));
});
afterAll(async () => {
  await hub?.drop();
  removeTemp(root);
});
beforeEach(() => {
  started = [];
  project = `pantry-${n++}`;
  main = join(root, project);
  box = mailboxDir(main);
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const repo = join(main, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", repo]);
  config({ inbox: { repo, file: `${project}.md` } });
  writeFileSync(join(main, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  for (const [name, value] of Object.entries({
    HOME: join(main, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: join(main, "machine.json"),
    RISA_MACHINE_NAME: "alpha",
    RISA_MACHINE_KEY: join(root, "alpha.key"),
    RISA_INBOX_STORE: join(main, "clones"),
    RISA_HUB_URL: hub.url,
    RISA_MESSAGES_DIR: undefined,
    RISA_SESSIONS_DIR: undefined,
  }))
    vi.stubEnv(name, value);
});
afterEach(() => void vi.unstubAllEnvs());

function config(/** @type {object} */ more) {
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  delete fixture.inbox;
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: project, ...more }));
}
const session = (/** @type {string} */ name, /** @type {object} */ value) =>
  writeFileSync(join(main, ".loops", ".sessions", `${name}.json`), JSON.stringify(value));
let minute = 0;
/** File TEXT in the mailbox DIR as a message file. */
const file = (/** @type {string} */ dir, /** @type {string} */ text, more = {}) =>
  createMessage(dir, {
    from: { project: "bakery", machine: "galley", session: "backlog" },
    to: project,
    text,
    sentAt: new Date(Date.parse(ANNA.started) + minute++ * 60_000).toISOString(),
    ...more,
  });
/** @type {string[]} */ let started = [];
/**
 * Hub call OP with ARGS on the test's hub in this process: its result as hubCall's child prints it
 * (JSON), its error rethrown as hubCall rethrows it.
 * @param {string} op @param {any} args
 */
const local = async (op, args) => {
  const v = JSON.parse(JSON.stringify(await runOp(hub.url, { op, args })));
  if (v.ok) return v.result;
  const { name = "Error", message = "the hub call failed", schema, lowest } = v.error ?? {};
  if (name === "HubDown") throw new HubDown(message);
  if (name === "HubOld") throw new HubOld(schema, lowest);
  throw Object.assign(new Error(message), { name });
};
const move = (/** @type {any} */ opts = {}) =>
  moveMail({
    main,
    facts: { release: OWN, sessions: sessionsHere },
    hub: local,
    log: () => {},
    table: () => new Map(),
    pollMs: 20,
    start: (/** @type {string} */ at) => void started.push(at),
    ...opts,
  });
const texts = (/** @type {string} */ dir) => listMessages(dir).map((m) => `${m.id} ${m.text}`);
/** The checkout's mailbox files, those set aside included. */
const files = () =>
  readdirSync(join(main, ".loops"), { recursive: true })
    .map(String)
    .filter((f) => /m\d+\.json/.test(f))
    .sort();
/** A pickup here, the sessions named LIVE live on this machine. */
const take = (/** @type {string[]} */ live = []) =>
  pickup({ main, project, hub: local, out: () => {}, liveSessions: () => new Set(live) });

describe("risa messages --move", () => {
  it("moves each mailbox's open mail with its number and state, leaves done files, and runs again", async () => {
    const own = sessionMailbox(main, "prd-tarts", {});
    file(box, "done already");
    markDone(box, "m1");
    file(box, "shown", { storeId: "wait:w1:ab", via: "wait" });
    markShown(box, ["m2"], ANNA);
    file(box, "unseen", { hubId: `${project}-hub`, storeId: `${project}-hub`, verified: true });
    file(backlogMailbox(main), "for the backlog");
    file(own, "for the tarts");
    const before = files();
    expect(await move({ dryRun: true })).toEqual({ open: 4 });
    expect(files()).toEqual(before);
    expect(existsSync(join(box, ON_HUB))).toBe(false);

    const r = await move();
    expect(r).toEqual({ moved: 4, left: [] });
    expect(moveLines(r)).toEqual({ lines: ["messages: moved 4 open messages"], code: 0 });
    expect(listMessages(box)).toMatchObject([
      { id: "m2", text: "shown", storeId: "wait:w1:ab", shownTo: [ANNA], shown: 1 },
      { id: "m3", text: "unseen", hubId: `${project}-hub`, verified: true, deliveredAt: null },
    ]);
    expect(texts(backlogMailbox(main))).toEqual(["m1 for the backlog"]);
    expect(texts(own)).toEqual(["m1 for the tarts"]);
    expect(files()).toEqual([
      ".messages-to/backlog/m1.json.moved",
      ".messages-to/prd-tarts/m1.json.moved",
      ".messages/m1.json",
      ".messages/m2.json.moved",
      ".messages/m3.json.moved",
    ]);
    expect(readNote(box)?.boxes[""]).toEqual({ open: 2, last: 3, unshown: [3] });
    expect(existsSync(watchLockOf(main))).toBe(false);

    // A process of an older release wrote a file since.
    writeFileSync(
      join(box, "m4.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(join(box, "m1.json"), "utf8")), id: "m4", doneAt: null }),
    );
    expect(await move()).toEqual({ moved: 1, left: [] });
    expect(texts(box)).toEqual(["m4 done already", "m2 shown", "m3 unseen"]);
  });

  it("numbers on from the files' highest, and leaves no mailbox file after it", async () => {
    for (let i = 1; i <= 3; i++) file(box, `old ${i}`);
    for (const id of ["m1", "m2", "m3"]) markDone(box, id);
    mkdirSync(join(box, ".seq.d"), { recursive: true });
    writeFileSync(join(box, ".seq.d", "60"), "");
    expect(await move()).toEqual({ moved: 0, left: [] });
    const before = files();

    session("backlog", { kind: "backlog", pid: 1, started: ANNA.started, ended: ANNA.started });
    const fields = { id: "c-1", to: "coordinator", text: "from the console", sentAt: ANNA.started };
    consoleTo(main, JSON.stringify({ ...fields, sig: consoleSig(Buffer.alloc(32, 7), fields) }), {
      env: process.env,
      log: () => {},
    });
    const jobs = join(main, ".loops", ".jobs");
    mkdirSync(jobs, { recursive: true });
    const watch = { condition: "time:x" };
    const data = { watch: { tell: "backlog", tellKey: "abc123" } };
    const job = { id: "w1", label: "the ovens", cmd: ["true"], cwd: main, owner: "backlog", state: "done" };
    writeFileSync(
      join(jobs, "w1.json"),
      JSON.stringify({ ...job, exit: 0, startedAt: ANNA.started, endedAt: ANNA.started, watch, data }),
    );
    writeFileSync(join(jobs, "w1.log"), "wait met: ok\n");
    expect(
      tell("w1", { jobs: jobsIn(jobs), project, machine: "alpha", nameOf, backlogLive: () => false }),
    ).not.toBeNull();
    send({ main, project, text: "a send", session: "prd-tarts", to: "coordinator" });
    // A coordinator's row is taken where a coordinator is live.
    await take(["coordinator"]);
    const told = "m62 wait w1 (the ovens) ended: ok.";
    expect(texts(box).sort()).toEqual(["m61 from the console", told, "m63 a send"]);
    expect(files()).toEqual(before);
  });

  it("leaves the sweep to a reader's pass holding the lock, and says what is left when it doesn't come", async () => {
    file(box, "patience");
    const holder = spawnGroup("sleep", ["600"], { stdio: "ignore" });
    try {
      writeFileSync(watchLockOf(main), `${holder.pid}\n`);
      const args = `node ${join(LOOPS, "commands", "message-pickup.ts")} pass --main ${main}`;
      const table = () => new Map([[Number(holder.pid), { ppid: 1, args }]]);
      const late = await move({ table, waitMs: 50 });
      expect(late).toMatchObject({ moved: 0, left: ["m1 of the project's mailbox"] });
      expect(moveLines(late).code).toBe(1);
      expect(files()).toEqual([".messages/m1.json"]);

      const running = move({ table, waitMs: scaledWait(20_000) });
      await new Promise((r) => setTimeout(r, 100));
      await take();
      expect(await running).toEqual({ moved: 1, left: [] });
      expect(texts(box)).toEqual(["m1 patience"]);
      expect(readFileSync(watchLockOf(main), "utf8")).toBe(`${holder.pid}\n`);
    } finally {
      holder.stopGroup();
    }
  });

  it.each(["asks", "commands"])(
    "stops this release's own watcher started from %s/ with no dispatcher, moves the mail under its lock, and starts a watcher after",
    async (folder) => {
      file(box, "carried over");
      const watcher = spawnGroup("sleep", ["600"], { stdio: "ignore" });
      try {
        writeFileSync(watchLockOf(main), `${watcher.pid}\n`);
        const args = `node ${join(LOOPS, folder, "message-pickup.ts")} watch --main ${main} --auto`;
        const table = () => new Map([[Number(watcher.pid), { ppid: 1, args }]]);
        /** @type {number[]} */ const killed = [];
        const kill = (/** @type {number} */ pid) => {
          killed.push(pid);
          process.kill(pid, "SIGTERM");
        };
        const r = await move({ table, kill, waitMs: scaledWait(20_000) });
        expect(r).toEqual({ moved: 1, left: [] });
        expect(killed).toEqual([Number(watcher.pid)]);
        expect(texts(box)).toEqual(["m1 carried over"]);
        expect(existsSync(watchLockOf(main))).toBe(false);
        expect(started).toEqual([main]);
      } finally {
        watcher.stopGroup();
      }
    },
  );

  it("leaves a file whose id the hub holds under another project, and one that holds no message", async () => {
    const id = `${project}-taken`;
    const other = { id, from: { project, machine: "alpha" }, to: "bakery", text: "x", sentAt: ANNA.started };
    hubCall("messages.sync", { entries: [other] });
    file(box, "clash", { hubId: id });
    file(box, "fine");
    writeFileSync(join(box, "m3.json"), "{ half");
    const r = await move();
    expect(r).toMatchObject({
      moved: 1,
      left: [/m3\.json of/, /m1 of/].map((x) => expect.stringMatching(x)),
    });
    expect(moveLines(r).code).toBe(1);
    expect(files()).toEqual([".messages/m1.json", ".messages/m2.json.moved", ".messages/m3.json"]);
    expect(texts(box)).toEqual(["m2 fine"]);
  });

  it("leaves a file Postgres refuses, naming it with the hub's error, and moves the others", async () => {
    file(box, "one");
    file(box, "half \ud83d…");
    file(backlogMailbox(main), "two");
    const r = await move();
    const why = "the hub refused it: invalid input syntax for type json";
    expect(r).toEqual({ moved: 2, left: [`m2 of the project's mailbox: ${why}`] });
    expect(moveLines(r).code).toBe(1);
    expect(files()).toEqual([
      ".messages-to/backlog/m1.json.moved",
      ".messages/m1.json.moved",
      ".messages/m2.json",
    ]);
  });

  it("moves two files that share a store id as two messages", async () => {
    file(box, "for one", { storeId: "ship-end-v1" });
    file(backlogMailbox(main), "for the other", { storeId: "ship-end-v1" });
    expect(await move()).toEqual({ moved: 2, left: [] });
    expect(listMessages(box)).toMatchObject([
      { text: "for one", hubId: localId({ project, machine: "alpha" }, "ship-end-v1") },
    ]);
    expect(texts(backlogMailbox(main))).toEqual(["m1 for the other"]);
  });
});

describe("a move refused", () => {
  const fails = (/** @type {Error} */ e) => () => {
    throw e;
  };
  const wait = (/** @type {string} */ loops, ext = "mjs") =>
    `node ${loops}/message.${ext} messages --wait --main /x`;
  const live = (release = OWN) => session("coordinator", { pid: process.pid, started: STARTED, release });
  /** @type {[string, RegExp, () => any][]} */
  const cases = [
    ["no hub", /no hub is configured/, () => void vi.stubEnv("RISA_HUB_URL", "")],
    ["no inbox store", /no inbox store/, () => config({})],
    ["the hub down", /the hub is down \(no answer\)/, () => ({ hub: fails(new HubDown("no answer")) })],
    ["an older hub", /db migrate/, () => ({ hub: fails(new HubOld(16, 17)) })],
    [
      "another release's watcher",
      /watcher \(pid \d+\) runs another release .*v0\.1\.0.*restart/,
      () => {
        writeFileSync(watchLockOf(main), `${process.pid}\n`);
        const args = `node ${OLD}/message-pickup.mjs watch --main ${main}`;
        return { table: () => new Map([[process.pid, { ppid: 1, args }]]) };
      },
    ],
    [
      "another release's wait under a live session",
      /^coordinator's `messages --wait` \(pid 102\) runs another release/,
      () => {
        live();
        const shell = { ppid: process.pid, args: "bash" };
        const stray = { ppid: 1, args: wait(OLD) };
        const mine = { ppid: 101, args: wait(join(LOOPS, "asks")) };
        const old = { ppid: 101, args: wait(OLD) };
        return {
          table: () =>
            new Map(
              Object.entries({ 101: shell, 102: old, 103: mine, 104: stray }).map(([p, r]) => [Number(p), r]),
            ),
        };
      },
    ],
    // A release after the asks folder's TypeScript runs the .ts files: older than this one still.
    [
      "another release's message-pickup.ts watcher",
      /watcher \(pid \d+\) runs another release .*v0\.1\.0.*message-pickup\.ts.*restart/,
      () => {
        writeFileSync(watchLockOf(main), `${process.pid}\n`);
        const args = `node ${OLD}/message-pickup.ts watch --main ${main}`;
        return { table: () => new Map([[process.pid, { ppid: 1, args }]]) };
      },
    ],
    [
      "another release's watcher started from its commands folder",
      /watcher \(pid \d+\) runs another release .*v0\.1\.0.*commands\/message-pickup\.ts.*restart/,
      () => {
        writeFileSync(watchLockOf(main), `${process.pid}\n`);
        const args = `node ${OLD}/commands/message-pickup.ts watch --main ${main}`;
        return { table: () => new Map([[process.pid, { ppid: 1, args }]]) };
      },
    ],
    [
      "another release's message.ts wait under a live session",
      /^coordinator's `messages --wait` \(pid 102\) runs another release .*message\.ts/,
      () => {
        live();
        const shell = { ppid: process.pid, args: "bash" };
        const old = { ppid: 101, args: wait(OLD, "ts") };
        return {
          table: () =>
            new Map([
              [101, shell],
              [102, old],
            ]),
        };
      },
    ],
    [
      "a session of an older release",
      /^session coordinator was started by release 0\.1\.0/,
      () => live("0.1.0"),
    ],
  ];
  it.each(cases)("by %s names it and changes nothing", async (_name, line, set) => {
    file(box, "still here");
    const opts = set() ?? {};
    const r = await move({ hub: () => ({}), ...opts, ...(_name === "no hub" ? { hub: undefined } : {}) });
    expect(r).toEqual({ refused: [expect.stringMatching(line)], open: 1 });
    expect(moveLines(r).code).toBe(1);
    expect(existsSync(join(box, ON_HUB))).toBe(false);
    expect(files()).toEqual([".messages/m1.json"]);
  });
});
