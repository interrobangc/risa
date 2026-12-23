// The mailbox module in a moved checkout (messages.ts, direct-messaging-3 slice 3): folders
// whose project mailbox holds `.on-hub`, on one freshHub reached through hubCall's child
// (RISA_HUB_URL), and the readers on a timer that go by the note. Each test has a checkout, a
// project on the hub and a hub state folder (HOME) of its own. Each hub call but a one-shot
// command's (the last block) is a child process, so the cases are few. Projects, machines and sessions are fictional.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { storeFor } from "../store/private-store-write.ts";
import { undeliveredIds } from "../dispatch/state.ts";
import {
  MessageError,
  NOTE_STALE_MS,
  ON_HUB,
  backlogMailbox,
  createMessage,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  markShown,
  mayHold,
  NOTE,
  readNote,
  sessionMailbox,
  writeNote,
} from "../messaging/messages.ts";
import { pickupPass } from "../messaging/pickup.ts";
import { HOMES_FILE } from "../fleet/home.ts";
import { processOf } from "../shared/processes.ts";
import { readUnreadMail } from "../sessions/watch.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { HUB_STATE, askHub, cacheDir } from "../store/live-backend.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const FROM = { project: "bakery", machine: "galley", session: "backlog" };
const ANNA = { session: "coordinator", started: new Date(T0).toISOString() };
const NEXT = { session: "coordinator", started: new Date(T0 + 1).toISOString() };

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
let n = 0;

beforeAll(async () => {
  root = tempDir("messages-hub");
  hub = await freshHub(join(root, "hub"));
});
afterAll(async () => {
  await hub?.drop();
  removeTemp(root);
});
beforeEach(() => {
  project = `pantry-${n++}`;
  main = join(root, project);
  box = mailboxDir(main);
  mkdirSync(box, { recursive: true });
  writeFileSync(join(box, ON_HUB), JSON.stringify({ v: 1, project, machine: "alpha", at: ANNA.started }));
  vi.stubEnv("HOME", join(main, "home"));
  vi.stubEnv("RISA_HUB_URL", hub.url);
});
afterEach(() => void vi.unstubAllEnvs());

/** Send a message with TEXT to each of BOXES, a minute apart, and file it there. */
function file(/** @type {string[]} */ ...boxes) {
  const ids = boxes.map((_, i) => `${project}-${i}`);
  const entries = ids.map((id, i) => ({
    id,
    from: FROM,
    to: project,
    text: `for ${boxes[i] || "the project"}`,
    sentAt: new Date(T0 + i * 60_000).toISOString(),
  }));
  hubCall("messages.sync", { entries });
  const filed = ids.map((id, i) => ({ id, box: boxes[i], verified: true }));
  hubCall("mailbox.file", { project, machine: "alpha", entries: filed });
}
const texts = (/** @type {string} */ dir) => listMessages(dir).map((m) => `${m.id} ${m.text}`);
const stateFile = () => join(cacheDir(), HUB_STATE);

describe("a moved checkout's mailbox", () => {
  it("is stamped once by two readers that listed together, and is done once, as on files", () => {
    file("", "");
    const listed = listMessages(box);
    expect(listed.map((m) => [m.id, m.deliveredAt, m.doneAt])).toEqual([
      ["m1", null, null],
      ["m2", null, null],
    ]);
    expect(markShown(box, listed, ANNA, T0).map((m) => m.id)).toEqual(["m1", "m2"]);
    // The second reader listed the same stamps: it prints nothing, though it was shown nothing.
    expect(markShown(box, listed, NEXT, T0)).toEqual([]);
    const fresh = markShown(box, listMessages(box), NEXT, T0);
    expect(fresh.map((m) => m.shownTo)).toEqual([
      [ANNA, NEXT],
      [ANNA, NEXT],
    ]);
    expect(markDelivered(box, ["m1", "not-an-id"], T0)).toEqual([]);
    // "m01" is no file's name either.
    expect(() => markDone(box, "m01")).toThrow(MessageError);
    expect(markDone(box, "m1").doneAt).not.toBeNull();
    for (const id of ["m1", "m9", "m99999999999"])
      expect(() => markDone(box, id)).toThrow(new MessageError(`no undone message ${id}`));
    expect(texts(box)).toEqual(["m2 for the project"]);
    expect(listMessages(box, { done: true }).map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(readdirSync(box)).toEqual([ON_HUB]);
  });

  it("is each folder's own box, and takes no file", () => {
    file("", "backlog", "prd-tarts");
    expect(texts(box)).toEqual(["m1 for the project"]);
    expect(texts(backlogMailbox(main))).toEqual(["m1 for backlog"]);
    expect(texts(sessionMailbox(main, "prd-tarts", {}))).toEqual(["m1 for prd-tarts"]);
    for (const dir of [box, sessionMailbox(main, "prd-tarts", {})])
      expect(() => createMessage(dir, { from: FROM, to: project, text: "a file" })).toThrow(/deliverLocal/);
    expect(existsSync(sessionMailbox(main, "prd-tarts", {}))).toBe(false);
  });

  it("refuses a marker it can't read, rather than take the checkout for one on files", () => {
    writeFileSync(join(box, ON_HUB), "");
    expect(() => listMessages(box)).toThrow(/must hold/);
  });
});

describe("a hub that can't serve", () => {
  it("is HubDown, recorded as every hub call's is", () => {
    vi.stubEnv("RISA_HUB_URL", DEAD);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(() => listMessages(box)).toThrow(HubDown);
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({ down: true, why: "HubDown" });
    // In the quiet period it recorded, no reader calls, a hook's limited one neither.
    const asked = vi.fn(() => []);
    expect(() => listMessages(box, {}, { hub: asked })).toThrow(HubDown);
    expect(() => listMessages(box, {}, { hub: asked, timeoutMs: 5000 })).toThrow(HubDown);
    expect(asked).not.toHaveBeenCalled();
    const old = () => {
      throw new HubOld(1);
    };
    expect(() => listMessages(box, {}, { hub: old, stateDir: join(main, "state") })).toThrow(HubDown);
    vi.restoreAllMocks();
  });

  it("that a session's own ask doesn't reach keeps its quiet period's end (RISA-4183)", async () => {
    const state = { down: true, why: "HubDown", at: Date.now() + 60_000 };
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(stateFile(), JSON.stringify(state));
    const hub = vi.fn(async () => {
      throw new HubDown("the fictional hub doesn't answer");
    });
    await askHub({ hub });
    expect(hub).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toEqual(state);
  });

  it("past a call's own limit is HubDown too, leaving the shared state as it was", () => {
    for (const call of [
      () => listMessages(box, {}, { timeoutMs: 1 }),
      () => markShown(box, ["m1"], ANNA, T0, { timeoutMs: 1 }),
      () => markDone(box, "m1", T0, { timeoutMs: 1 }),
    ])
      expect(call).toThrow(HubDown);
    expect(existsSync(stateFile())).toBe(false);
  });
});

describe("the note", () => {
  it("rules a mailbox out only fresh, in a moved checkout, with none open there", () => {
    expect(mayHold(box, T0)).toBe(true);
    writeNote(box, { backlog: { open: 1, last: 4, unshown: [] } }, T0);
    expect(mayHold(box, T0 + 1)).toBe(false);
    expect(mayHold(backlogMailbox(main), T0 + 1)).toBe(true);
    expect(mayHold(box, T0 + NOTE_STALE_MS)).toBe(true);
    const files = mailboxDir(join(main, "unmoved"));
    mkdirSync(files, { recursive: true });
    writeNote(files, {}, T0);
    expect(mayHold(files, T0 + 1)).toBe(true);
  });

  it("that can't be used is no hint, said once until it reads well again (RISA-3516)", () => {
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    for (const text of ["{ half", JSON.stringify({ v: 2, boxes: {} })]) {
      writeFileSync(join(box, NOTE), text);
      expect(readNote(box)).toBeNull();
      expect(readNote(box)).toBeNull();
      expect(said).toHaveBeenCalledTimes(1);
      writeNote(box, {}, T0);
      expect(readNote(box)).not.toBeNull();
      said.mockClear();
    }
    vi.restoreAllMocks();
  });

  it("gives the dispatcher its undelivered ids, with no hub call", () => {
    vi.stubEnv("RISA_HUB_URL", DEAD);
    const ids = () => undeliveredIds(main, /** @type {any} */ ({}));
    expect(ids()).toBeNull();
    writeNote(box, { "": { open: 3, last: 7, unshown: [5, 7] } }, T0);
    expect(ids()).toEqual(["m5", "m7"]);
    writeNote(box, {}, T0);
    expect(ids()).toEqual([]);
    // A call would have recorded the dead hub.
    expect(existsSync(stateFile())).toBe(false);
  });

  it("spares the slice watch its call; with the hub down the watch leaves that mail out", () => {
    const name = "slice-tarts-1";
    const records = [{ name, record: {} }];
    const read = () =>
      readUnreadMail([{ n: "1", name: "tarts-1" }], records, { main, env: process.env, now: T0 });
    file(name);
    writeNote(box, { [name]: { open: 1, last: 1, unshown: [1] } }, T0);
    expect(read()).toEqual({ unread: { 1: new Date(T0).toISOString() }, leftOut: [] });
    vi.stubEnv("RISA_HUB_URL", DEAD);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(read()).toEqual({ unread: {}, leftOut: [{ slice: "tarts-1", error: expect.any(String) }] });
    vi.restoreAllMocks();
    writeNote(box, {}, T0);
    expect(read()).toEqual({ unread: {}, leftOut: [] });
  });
});

describe("a one-shot command's children (RISA-4482)", () => {
  const CLI = fileURLToPath(new URL("./message.ts", import.meta.url));

  /**
   * The checkout as a session's, known by its folder alone (no session name in the environment),
   * its project in an inbox store, so `messages` runs a pickup pass. Returns RUN: a message.ts
   * command there, with the git calls and the Node children it started.
   */
  function checkout() {
    const git = (/** @type {string[]} */ ...a) => {
      const r = runGroup("git", a, { encoding: "utf8", limit: 60 });
      expect(r.status, String(r.stderr)).toBe(0);
    };
    const remote = join(main, "store.git");
    git("init", "-q", "--bare", "-b", "main", remote);
    git("init", "-q", "-b", "main", main);
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...config, name: project, inbox: { repo: remote } }),
    );
    writeFileSync(join(main, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions);
    const started = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
    writeFileSync(
      join(sessions, "prd-tarts.json"),
      JSON.stringify({ kind: "prd", pid: process.pid, started, dir: main }),
    );
    const who = { NAME: "Fleet Test", EMAIL: "fleet@example.invalid" };
    const log = join(main, "children.log");
    const bin = join(main, "bin");
    mkdirSync(bin);
    const real = String(runGroup("sh", ["-c", "command -v git"], { encoding: "utf8", limit: 60 }).stdout);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nprintf 'git %s\\n' "$*" >> "$CHILD_LOG"\nexec ${real.trim()} "$@"\n`,
      { mode: 0o755 },
    );
    const preload = join(bin, "node-count.mjs");
    writeFileSync(
      preload,
      'import { appendFileSync } from "node:fs";\n' +
        'appendFileSync(process.env.CHILD_LOG, `node ${process.argv.slice(1).join(" ")}\\n`);\n',
    );
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: who.NAME,
      GIT_AUTHOR_EMAIL: who.EMAIL,
      GIT_COMMITTER_NAME: who.NAME,
      GIT_COMMITTER_EMAIL: who.EMAIL,
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: join(main, "machine.json"),
      RISA_MACHINE_NAME: "alpha",
      RISA_MACHINE_KEY: join(root, "alpha.key"),
      RISA_INBOX_STORE: join(main, "clones"),
      RISA_SESSION: "",
      RISA_SESSION_NAME: "",
      RISA_SESSION_PID: "",
      RISA_NO_SESSION: "",
      RISA_MESSAGES_WATCH: "",
    };
    const since = ANNA.started;
    const homes = `${JSON.stringify({ [project]: { machine: "alpha", since }, bakery: { machine: "galley", since } })}\n`;
    storeFor(remote, { env }).write(HOMES_FILE, () => homes, "homes", { log: () => {} });
    const run = (/** @type {string[]} */ ...args) => {
      writeFileSync(log, "");
      const r = runGroup(process.execPath, [CLI, ...args, "--main", main], {
        cwd: main,
        encoding: "utf8",
        limit: 60,
        env: {
          ...env,
          PATH: `${bin}:${process.env.PATH}`,
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${pathToFileURL(preload).href}`.trim(),
          CHILD_LOG: log,
        },
      });
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      return {
        status: r.status,
        out: String(r.stdout),
        err: String(r.stderr),
        // The command's own Node logs itself first.
        nodes: lines.filter((l) => l.startsWith("node ")).slice(1),
        gits: lines.filter((l) => l.startsWith("git ")),
      };
    };
    return Object.assign(run, { env });
  }

  it(
    "messages, --reply, --done and --sent start no hub-ops Node, nor a git for the session's own checkout",
    () => {
      const run = checkout();
      file("prd-tarts", "prd-tarts");
      const listed = run("messages");
      expect([listed.status, listed.err, listed.nodes]).toEqual([0, "", []]);
      expect(listed.out).toMatch(/^m1 .*for prd-tarts\nm2 .*for prd-tarts/s);

      const replied = run("message", "--reply", "m1", "yes");
      expect([replied.status, replied.err, replied.nodes]).toEqual([0, "", []]);
      expect(replied.out).toMatch(/over the hub .*; m1 done\n$/);
      // Only the inbox store's own clone is asked: none for the caller's folder, branch or topic.
      expect(replied.gits.filter((c) => !c.includes(join(main, "clones")))).toEqual([]);

      const done = run("messages", "--done", "m2");
      expect([done.status, done.out, done.nodes]).toEqual([0, "m2 done\n", []]);
      const sent = run("message", "--sent");
      expect([sent.status, sent.err, sent.nodes]).toEqual([0, "", []]);
      expect(sent.out).toMatch(/ yes$/m);
    },
    scaledWait(60_000),
  );

  it(
    "--done asks a hub marked down and clears the mark for all; a background pass makes no call (RISA-4183)",
    async () => {
      const run = checkout();
      file("prd-tarts");
      mkdirSync(cacheDir(), { recursive: true });
      // Ahead of now, so a slow run never leaves the quiet period by itself.
      writeFileSync(stateFile(), JSON.stringify({ down: true, why: "HubDown", at: Date.now() + 60_000 }));
      const asked = vi.fn();
      const pass = await pickupPass({ main, facts: pickupFacts, env: run.env, hub: asked, err: () => {} });
      expect([pass?.hubDown, asked.mock.calls]).toEqual([true, []]);

      const done = run("messages", "--done", "m1");
      expect([done.status, done.nodes]).toEqual([0, []]);
      expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({ down: false });
    },
    scaledWait(60_000),
  );
});
