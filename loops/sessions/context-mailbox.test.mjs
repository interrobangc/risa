// The session hook in a moved checkout (context.ts's messages, direct-messaging-3 slice 7): its
// project mailbox holds `.on-hub`, so mail is listed, stamped and done on the hub, and only when
// the pickup's note has something the session hasn't dealt with. One freshHub; the hook's own
// calls go through hubCall (its child process), counted here, a test's through OPS on one
// connection. Each test has a project, checkout and hub state folder (HOME) of its own.
// Projects, machines and sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { publicKeyOf, signEnvelope } from "../asks/envelope.ts";
import { liveHolder, watchLockOf } from "../asks/watch-start.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import {
  ASK_AGAIN_MS,
  NOTE_STALE_MS,
  ON_HUB,
  REPORT_MIN,
  localRecord,
  mailboxDir,
  markDelivered,
  readNote,
  sessionMailbox,
  writeNote,
} from "../asks/messages.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { hubCall } from "../store/hub.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { hookTurn, isMessagesWait } from "./context.ts";
import { processOf } from "./sessions.ts";

const spawned = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (load) => {
  const real = /** @type {typeof import("node:child_process")} */ (await load());
  return { ...real, spawn: spawned.mockImplementation(real.spawn) };
});
vi.mock("../store/hub.ts", async (load) => {
  const real = /** @type {typeof import("../store/hub.ts")} */ (await load());
  return { ...real, hubCall: vi.fn(real.hubCall) };
});
/** The real call under the counter. */
const { hubCall: realCall } = /** @type {typeof import("../store/hub.ts")} */ (
  await vi.importActual("../store/hub.ts")
);

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const MIN = 60_000;
const KEY = generateKeyPairSync("ed25519").privateKey;
const FROM = { project: "bakery", machine: "beta", session: "backlog" };
/** When this test process started: a record with its pid is a live session's. */
const STARTED = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
// Past any pid the OS hands out: a session that is never live.
const GONE = 99_999_999;

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let fresh;
/** @type {any} */ let db;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
let n = 0;

beforeAll(async () => {
  root = tempDir("context-mailbox-");
  fresh = await freshHub(join(root, "hub"));
  db = await connect(fresh.url);
  await OPS["keys.publish"](db, { machine: "beta", publicKey: publicKeyOf(KEY) });
}, scaledWait(60_000));
afterAll(async () => {
  await db?.end();
  await fresh?.drop();
  removeTemp(root);
});
beforeEach(() => {
  project = `pantry-${n++}`;
  main = join(root, project);
  box = mailboxDir(main);
  mkdirSync(box, { recursive: true });
  mkdirSync(join(main, ".loops", ".sessions"));
  writeFileSync(join(box, ON_HUB), JSON.stringify({ v: 1, project, machine: "alpha", at: STARTED }));
  vi.stubEnv("HOME", join(main, "home"));
  vi.stubEnv("RISA_HUB_URL", fresh.url);
  vi.mocked(hubCall).mockClear();
  spawned.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(process.stderr.write).mockRestore?.();
  vi.mocked(hubCall).mockReset().mockImplementation(realCall);
});

/** Record NAME, live with PID this process's. */
const record = (/** @type {string} */ name, /** @type {string} */ kind, pid = process.pid) =>
  writeFileSync(
    join(main, ".loops", ".sessions", `${name}.json`),
    JSON.stringify({ pid, kind, started: STARTED }),
  );
/** The turn of NAME's hook after one tool call: the texts its note told, by heading. */
function turn(/** @type {string} */ name, now = Date.now(), /** @type {Record<string, string>} */ more = {}) {
  const env = {
    ...process.env,
    RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
    RISA_SESSION_NAME: name,
    RISA_SESSION_PID: String(process.pid),
    RISA_MESSAGES_DIR: "",
    ...more,
  };
  const t = hookTurn("{}", env, now);
  expect(t.output === "").toBe(t.toldMail === null);
  return t.toldMail;
}
/** The ids of other sessions' messages NAME's next turn told. */
const told = (/** @type {string} */ name, /** @type {number} */ now = Date.now()) => {
  const mail = turn(name, now);
  return mail?.peers ?? [];
};
/** The hub operations the hook called since this was last asked. */
function calls() {
  const ops = vi.mocked(hubCall).mock.calls.map(([op]) => op);
  vi.mocked(hubCall).mockClear();
  return ops;
}
/** Have the hook's hub calls OP throw E, the first TIMES of them; its others reach the hub. */
function failing(/** @type {string} */ op, /** @type {Error} */ e, times = Infinity) {
  let left = times;
  vi.mocked(hubCall).mockImplementation((called, ...rest) => {
    if (called === op && left-- > 0) throw e;
    return realCall(called, ...rest);
  });
}
/** Keep what is written to stderr: a function giving the lines since it was last asked. */
function stderr() {
  /** @type {string[]} */
  const lines = [];
  vi.spyOn(process.stderr, "write").mockImplementation((line) => lines.push(String(line)) > 0);
  return () => lines.splice(0);
}
/** File RECORDS in the box NAME. */
async function fileRecords(/** @type {string} */ name, /** @type {any[]} */ ...records) {
  await OPS["messages.sync"](db, { entries: records });
  const entries = records.map(({ id }) => ({ id, box: name, verified: true }));
  await OPS["mailbox.file"](db, { project, machine: "alpha", entries });
}
/** File messages of TEXTS in the box NAME, then write the note. */
async function file(/** @type {string} */ name, /** @type {string[]} */ ...texts) {
  const sentAt = new Date().toISOString();
  const of = (/** @type {string} */ text) => ({
    id: `${project}-${n++}`,
    from: FROM,
    to: project,
    text,
    sentAt,
  });
  await fileRecords(name, ...texts.map(of));
  await note();
}
/** Write the note as the pickup does, at the time AT. */
const note = async (at = Date.now()) =>
  writeNote(box, await OPS["mailbox.summary"](db, { project, machine: "alpha" }), at);
/** The box NAME's open messages on the hub. */
const open = (/** @type {string} */ name) =>
  /** @type {Promise<any[]>} */ (OPS["mailbox.list"](db, { project, machine: "alpha", box: name }));

describe("the hook in a moved checkout", () => {
  it("shows new mail once, then calls the hub only for mail it hasn't dealt with", async () => {
    record("coordinator", "coordinator");
    await file("", "one", "two");
    // A message done before this session's first look: the note's last number is past the list's.
    await OPS["mailbox.done"](db, { project, machine: "alpha", box: "", num: 2 });
    expect(told("coordinator")).toEqual(["m1"]);
    expect(calls()).toEqual(["mailbox.list", "mailbox.shown"]);
    expect(told("coordinator")).toEqual([]);
    await note();
    expect(told("coordinator")).toEqual([]);
    expect(calls()).toEqual([]);
    await file("", "three");
    expect(told("coordinator")).toEqual(["m3"]);
    // A fresh session of the name is shown what is still open.
    const later = { pid: process.pid, kind: "coordinator", started: new Date(Date.parse(STARTED) + 1) };
    writeFileSync(join(main, ".loops", ".sessions", "coordinator.json"), JSON.stringify(later));
    expect(told("coordinator")).toEqual(["m1", "m3"]);
  });

  it("gives five messages over two calls", async () => {
    record("prd-tarts", "prd");
    await file("prd-tarts", "one", "two", "three", "four", "five");
    expect(turn("prd-tarts")).toMatchObject({ peers: ["m1", "m2", "m3"], more: 2 });
    expect(turn("prd-tarts")).toMatchObject({ peers: ["m4", "m5"], more: 0 });
    calls();
    expect(told("prd-tarts")).toEqual([]);
    expect(calls()).toEqual([]);
  });

  it("leaves project mail to a live coordinator with no hub call, and gives it once that one ends", async () => {
    record("backlog", "backlog");
    record("coordinator", "coordinator");
    await file("", "for whoever reads");
    expect(told("backlog")).toEqual([]);
    // Its own folder has no record yet: one look there, none at the project's.
    expect(vi.mocked(hubCall).mock.calls.map(([op, a]) => [op, a.box])).toEqual([
      ["mailbox.list", "backlog"],
    ]);
    calls();
    expect(told("backlog")).toEqual([]);
    expect(calls()).toEqual([]);
    record("coordinator", "coordinator", GONE);
    expect(told("backlog")).toEqual(["m1"]);
  });

  it("marks the backlog's own message done, again after a minute if that didn't reach the hub", async () => {
    record("backlog", "backlog");
    await file("backlog", "one");
    expect(told("backlog")).toEqual(["m1"]);
    expect(await open("backlog")).toEqual([]);
    expect(told("backlog")).toEqual([]);
    await file("backlog", "two");
    const said = stderr();
    failing("mailbox.done", new HubDown("the fictional hub stopped answering"));
    expect(told("backlog")).toEqual(["m2"]);
    expect(said()).toEqual([expect.stringMatching(/^context: m2 of .* stopped answering\n$/)]);
    // The pickup's next note no longer names m2: it was shown.
    const [first, second] = [Date.now() + ASK_AGAIN_MS, Date.now() + 2 * ASK_AGAIN_MS + MIN];
    await note();
    calls();
    expect(told("backlog")).toEqual([]);
    expect(calls()).toEqual([]);
    failing("mailbox.list", new HubDown("the fictional hub is still away"));
    await note(first + MIN / 2);
    expect(told("backlog", first + 1000)).toEqual([]);
    expect(told("backlog", first + 2000)).toEqual([]);
    expect(calls().filter((op) => op === "mailbox.list")).toHaveLength(1);
    vi.mocked(hubCall).mockImplementation(realCall);
    await note(second);
    expect(told("backlog", second)).toEqual([]);
    expect(await open("backlog")).toEqual([]);
    calls();
    expect(told("backlog", second + 1000)).toEqual([]);
    expect(calls()).toEqual([]);
  });

  it("takes no failed done mark for another reader's, nor holds back the mail after it", async () => {
    record("backlog", "backlog");
    await file("backlog", "one", "two", "three", "four");
    const said = stderr();
    failing("mailbox.done", new Error("the fictional connection dropped"), 1);
    expect(turn("backlog")).toMatchObject({ peers: ["m1", "m2", "m3"], more: 1 });
    expect(said()).toEqual([expect.stringMatching(/^context: m1 of .* connection dropped\n$/)]);
    expect((await open("backlog")).map((m) => m.id)).toEqual(["m1", "m4"]);
    await note();
    expect(told("backlog")).toEqual(["m4"]);
    expect(await open("backlog")).toEqual([]);
  });

  it("marks done at a later start of the backlog a message shown before, to a start or to its wait", async () => {
    record("backlog", "backlog");
    await file("backlog", "one", "two");
    markDelivered(sessionMailbox(main, "backlog", {}), ["m1"]);
    failing("mailbox.done", new Error("the fictional connection dropped"));
    expect(told("backlog")).toEqual(["m2"]);
    expect((await open("backlog")).map((m) => m.id)).toEqual(["m1", "m2"]);
    vi.mocked(hubCall).mockImplementation(realCall);
    const later = { pid: process.pid, kind: "backlog", started: new Date(Date.parse(STARTED) + 1) };
    writeFileSync(join(main, ".loops", ".sessions", "backlog.json"), JSON.stringify(later));
    expect(told("backlog")).toEqual([]);
    expect(await open("backlog")).toEqual([]);
  });

  it("says a hub that is down once a minute for the checkout's sessions together", async () => {
    record("prd-tarts", "prd");
    record("prd-buns", "prd");
    await file("prd-tarts", "one");
    await file("prd-buns", "one");
    const said = stderr();
    failing("mailbox.list", new HubDown("the fictional hub is away"));
    const now = Date.now();
    for (const name of ["prd-tarts", "prd-buns"]) expect(told(name, now)).toEqual([]);
    expect(said()).toEqual([expect.stringMatching(/^context: .*the fictional hub is away\n$/)]);
    await note(now + 2 * MIN);
    expect(told("prd-buns", now + 2 * MIN)).toEqual([]);
    expect(said()).toHaveLength(1);
  });

  it("reads a wait's wake-up as an ended wait, sent after the move or moved from a file", async () => {
    record("prd-tarts", "prd");
    mkdirSync(join(main, ".loops", ".jobs"));
    for (const id of ["oven", "proofer"])
      writeFileSync(
        join(main, ".loops", ".jobs", `${id}.json`),
        JSON.stringify({ watch: { tellKey: "0a1b" } }),
      );
    const wake = (/** @type {string} */ id) => ({
      from: { project, machine: "alpha", session: null },
      to: "prd-tarts",
      text: `the ${id} is done`,
      sentAt: new Date().toISOString(),
      storeId: `wait:${id}:0a1b`,
      via: "wait",
    });
    const dir = sessionMailbox(main, "prd-tarts", {});
    const entry = { id: `${project}-moved`, box: "prd-tarts", record: { ...wake("proofer"), id: "m1" } };
    await OPS["mailbox.move"](db, { project, machine: "alpha", entries: [entry] });
    await fileRecords("prd-tarts", localRecord(dir, wake("oven")));
    await note();
    expect(turn("prd-tarts", undefined, { RISA_JOBS_DIR: "" })).toMatchObject({
      waits: ["m1", "m2"],
      peers: [],
    });
  });

  it("says a job record that won't parse, and still shows the mail", async () => {
    record("prd-tarts", "prd");
    const jobs = join(main, ".loops", ".jobs");
    mkdirSync(jobs);
    writeFileSync(join(jobs, "oven.json"), "{ torn");
    const wake = {
      from: { project, machine: "alpha", session: null },
      to: "prd-tarts",
      text: "the oven is done",
      sentAt: new Date().toISOString(),
      storeId: "wait:oven:0a1b",
      via: "wait",
    };
    await fileRecords("prd-tarts", localRecord(sessionMailbox(main, "prd-tarts", {}), wake));
    await note();
    const said = stderr();
    expect(turn("prd-tarts", undefined, { RISA_JOBS_DIR: "" })).not.toBeNull();
    expect(said()).toContainEqual(expect.stringMatching(/^context: the job record oven wasn't read: /));
  });

  it("gives the coordinator a report the tender held once its window is over", async () => {
    record("coordinator", "coordinator");
    record("tender", "tender");
    // A ps that can't answer reads as live, at any of this test's times.
    writeFileSync(join(main, "ps"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${main}:${process.env.PATH}`);
    await file("", "Report (fault) from bakery: the oven lease never freed", "plain");
    expect(told("coordinator")).toEqual(["m2"]);
    const later = Date.now() + (REPORT_MIN - 1) * MIN;
    await note(later);
    calls();
    expect(told("coordinator", later)).toEqual([]);
    expect(calls()).toEqual([]);
    await note(later + 2 * MIN);
    expect(told("coordinator", later + 2 * MIN)).toEqual(["m1"]);
  });

  it("gives nothing with the hub down, and the mail once it is back", async () => {
    record("prd-tarts", "prd");
    await file("prd-tarts", "one");
    vi.stubEnv("RISA_HUB_URL", DEAD);
    expect(told("prd-tarts")).toEqual([]);
    vi.stubEnv("RISA_HUB_URL", fresh.url);
    expect(told("prd-tarts")).toEqual(["m1"]);
  });

  it.each([new HubDown("the fictional hub took too long"), new Error("the fictional connection dropped")])(
    "shows mail whose stamp reached a hub that then didn't answer, and not again: %s",
    async (lost) => {
      record("prd-tarts", "prd");
      await file("prd-tarts", "one");
      const said = stderr();
      vi.mocked(hubCall).mockImplementation((op, ...rest) => {
        const r = realCall(op, ...rest);
        if (op === "mailbox.shown") throw lost;
        return r;
      });
      expect(told("prd-tarts")).toEqual(["m1"]);
      expect(said()).toEqual([expect.stringContaining(lost.message)]);
      vi.mocked(hubCall).mockImplementation(realCall);
      expect(told("prd-tarts")).toEqual([]);
    },
  );

  it("says why mail can't be listed, or what was dealt with can't be recorded, and still shows it", async () => {
    for (const [name, kind] of [
      ["coordinator", "coordinator"],
      ["prd-tarts", "prd"],
    ]) {
      record(name, kind);
      await file(name === "coordinator" ? "" : name, "one");
      const said = stderr();
      failing("mailbox.list", new Error("the fictional query failed"), 1);
      expect(told(name)).toEqual([]);
      expect(said()).toEqual([expect.stringMatching(/^context: .*the fictional query failed\n$/)]);
      mkdirSync(join(box, ".seen"), { recursive: true });
      chmodSync(join(box, ".seen"), 0o555);
      expect(told(name)).toEqual(["m1"]);
      expect(told(name)).toEqual([]);
      expect(said()).toEqual(Array(2).fill(expect.stringMatching(/^context: .* wasn't recorded/)));
      chmodSync(join(box, ".seen"), 0o755);
    }
  });

  it("leaves a session's own mail to its running wait, and asks no more once the wait took it", async () => {
    record("prd-tarts", "prd");
    const script = join(main, "message.mjs");
    writeFileSync(script, `console.log("ready"); setInterval(() => {}, 1000);\n`);
    await file("prd-tarts", "one");
    const wait = spawnGroup(process.execPath, [script, "messages", "--wait"], { limit: 60 });
    await new Promise((resolve) => wait.stdout.once("data", resolve));
    expect(told("prd-tarts")).toEqual([]);
    expect(calls()).toEqual([]);
    const ended = new Promise((resolve) => wait.once("close", resolve));
    wait.kill("SIGKILL");
    await ended;
    markDelivered(sessionMailbox(main, "prd-tarts", {}), ["m1"]);
    await file("prd-tarts", "two");
    expect(told("prd-tarts")).toEqual(["m2"]);
    markDelivered(sessionMailbox(main, "prd-tarts", {}), ["m2"]);
    await note();
    calls();
    expect(told("prd-tarts")).toEqual([]);
    expect(calls()).toEqual([]);
  });

  it("misses no mail filed while it lists, nor any moved in under a number it has passed", async () => {
    record("coordinator", "coordinator");
    await file("", "one");
    const listed = { "": { open: 2, last: 2, unshown: [1, 2] } };
    vi.mocked(hubCall).mockImplementation((op, ...rest) => {
      const r = realCall(op, ...rest);
      // The pickup files m2 and writes its note between this hook's list and its stamp.
      if (op === "mailbox.list") writeNote(box, listed, Date.now());
      return r;
    });
    expect(told("coordinator")).toEqual(["m1"]);
    vi.mocked(hubCall).mockImplementation(realCall);
    await file("", "two");
    // Shown to another session meanwhile: only its number tells this one of it.
    markDelivered(box, ["m2"]);
    await note();
    expect(told("coordinator")).toEqual(["m2"]);
    // A file left from before the move keeps its number, under the box's highest.
    await OPS["mailbox.move"](db, { project, machine: "alpha", floors: { "": 9 }, entries: [] });
    await note();
    expect(told("coordinator")).toEqual([]);
    const old = { id: "m5", from: FROM, to: project, text: "late", sentAt: STARTED };
    const entries = [{ id: `${project}-late`, box: "", record: old }];
    await OPS["mailbox.move"](db, { project, machine: "alpha", entries });
    await note(Date.now() + 1);
    expect(told("coordinator")).toEqual(["m5"]);
  });

  it(
    "starts one watcher with none running, not two in a minute, and gives what its pickup filed",
    async () => {
      record("prd-tarts", "prd");
      onTestFinished(async () => {
        const pid = liveHolder(watchLockOf(main));
        if (pid) process.kill(pid, "SIGTERM");
        await vi.waitFor(() => expect(liveHolder(watchLockOf(main))).toBeNull(), {
          timeout: scaledWait(10_000),
        });
      });
      for (const [k, v] of Object.entries({
        GIT_AUTHOR_NAME: "Fleet Test",
        GIT_AUTHOR_EMAIL: "fleet@example.invalid",
        GIT_COMMITTER_NAME: "Fleet Test",
        GIT_COMMITTER_EMAIL: "fleet@example.invalid",
        RISA_MACHINE_NAME: "alpha",
        RISA_MESSAGES_WATCH: "",
        RISA_WATCH_START: "",
        RISA_INBOX_STORE: join(main, "clones"),
      }))
        vi.stubEnv(k, v);
      const repo = join(main, "store.git");
      runGroup("git", ["init", "-q", "--bare", "-b", "main", repo]);
      const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      const config = { ...fixture, name: project, inbox: { repo, file: `${project}.md` } };
      writeFileSync(join(main, "risa.json"), JSON.stringify(config));
      const homes = `${JSON.stringify({ [project]: { machine: "alpha" } })}\n`;
      storeFor(repo).write(HOMES_FILE, () => homes, "homes", { log: () => {} });

      await note(Date.now() - 2 * NOTE_STALE_MS);
      const before = readNote(box)?.at;
      const sent = { id: `${project}-${n++}`, from: FROM, to: project, session: "prd-tarts", text: "one" };
      const signed = signEnvelope({ ...sent, sentAt: new Date().toISOString() }, KEY);
      await OPS["messages.sync"](db, { entries: [signed] });
      expect(told("prd-tarts")).toEqual([]);
      expect(told("prd-tarts")).toEqual([]);
      expect(spawned).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(readNote(box)?.at).not.toBe(before), {
        timeout: scaledWait(30_000),
        interval: 50,
      });
      expect(told("prd-tarts")).toEqual(["m1"]);
      expect(spawned).toHaveBeenCalledTimes(1);
    },
    scaledWait(60_000),
  );
});

describe("isMessagesWait", () => {
  it("takes a wait on message.ts and on an older release's message.mjs", () => {
    expect(isMessagesWait("node /h/loops/asks/message.ts messages --wait --main /m")).toBe(true);
    expect(
      isMessagesWait("node /h/.risa/releases/v0.17.1/loops/asks/message.mjs messages --wait --main /m"),
    ).toBe(true);
    expect(isMessagesWait("node /h/loops/asks/message.ts messages --done m1")).toBe(false);
  });
});
