// Messages: the local mailbox against
// throwaway directories. Nothing reads or writes the real .loops.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLAIM_STALE_MS,
  MAX_TEXT,
  MessageError,
  createMessage,
  isShownTo,
  listMessages,
  mailboxDir,
  markDelivered,
  markDone,
  markShown,
  newStoreId,
  ownMailbox,
  readConsoleKey,
  staleUndone,
  UNDONE_MIN,
  undoneMinOf,
  verifyConsole,
} from "./messages.ts";
import { age } from "./asks.ts";
import { PENDING_MS, fileConsole, formatMessages, waitForMessages, waitedSessionLive } from "./message.ts";
import { readEnv, recordOf, runStop } from "./wait-stop.ts";
import { alive, runGroup, runShort, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { childEnv, toolChildEnv } from "../test-support/test-env.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

const local = (text = "hello", extra = {}) => ({
  from: { project: "fixture", machine: "laptop", session: "backlog" },
  to: "sample",
  text,
  now: NOW,
  ...extra,
});

let root;
beforeAll(() => {
  root = realpathSync(tempDir("messages-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fresh = () => mkdtempSync(join(root, "box-"));

describe("store ids", () => {
  it("makes distinct store ids carrying the machine", () => {
    const a = newStoreId("laptop", NOW);
    expect(a).toMatch(new RegExp(`^laptop-${NOW}-[a-z0-9]{6}$`));
    expect(newStoreId("laptop", NOW)).not.toBe(a);
  });
});

describe("the mailbox", () => {
  it("lives in the main checkout's .loops/.messages, and RISA_MESSAGES_DIR overrides only the own one", () => {
    expect(mailboxDir("/repo")).toBe("/repo/.loops/.messages");
    expect(ownMailbox("/repo", {})).toBe("/repo/.loops/.messages");
    expect(ownMailbox("/repo", { RISA_MESSAGES_DIR: "/tmp/box" })).toBe("/tmp/box");
  });

  it("stores a local send with storeId null and no stamps", () => {
    const dir = fresh();
    const m = createMessage(dir, local("hi"));
    expect(m).toEqual({
      id: "m1",
      storeId: null,
      from: { project: "fixture", machine: "laptop", session: "backlog" },
      to: "sample",
      text: "hi",
      sentAt: new Date(NOW).toISOString(),
      deliveredAt: null,
      doneAt: null,
    });
    expect(JSON.parse(readFileSync(join(dir, "m1.json"), "utf8"))).toEqual(m);
    expect(() => createMessage(dir, local("x".repeat(MAX_TEXT + 1)))).toThrow(MessageError);
    expect(() => createMessage(dir, local("  "))).toThrow(/needs its text/);
  });

  it("takes the next id when another create holds the one it wanted", () => {
    const dir = fresh();
    writeFileSync(join(dir, "m1.json"), JSON.stringify({ id: "m1", ...local("theirs"), now: undefined }));
    expect(createMessage(dir, local("mine")).id).toBe("m2");
  });

  it("gives creates run at once in separate processes distinct ids", async () => {
    const dir = fresh();
    const script = `import { createMessage } from ${JSON.stringify(join(HERE, "messages.ts"))};
      for (let i = 0; i < 5; i++) createMessage(process.argv[1], { from: { project: "fixture", machine: "m" }, to: "sample", text: "t" + i });`;
    const run = () =>
      new Promise((resolve, reject) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", script, dir], { stdio: "inherit" });
        p.on("error", reject);
        p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
      });
    await Promise.all([run(), run(), run()]);
    const ids = listMessages(dir).map((m) => m.id);
    expect(ids).toHaveLength(15);
    expect(new Set(ids).size).toBe(15);
  });

  it("writes nothing and returns null for a storeId already there, done or not", () => {
    const dir = fresh();
    const first = createMessage(dir, local("from the store", { storeId: "laptop-1-abcdef" }));
    expect(first.storeId).toBe("laptop-1-abcdef");
    const before = readdirSync(dir).sort();
    expect(createMessage(dir, local("again", { storeId: "laptop-1-abcdef" }))).toBeNull();
    markDone(dir, first.id, NOW);
    expect(createMessage(dir, local("again", { storeId: "laptop-1-abcdef" }))).toBeNull();
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it("lists the undone oldest first, keeps a delivered one done 4 days ago, prunes it at 6, and never reuses its id", () => {
    const dir = fresh();
    const a = createMessage(dir, local("a", { sentAt: new Date(NOW - 5 * MIN).toISOString() }));
    const b = createMessage(dir, local("b", { sentAt: new Date(NOW - 10 * MIN).toISOString() }));
    const c = createMessage(dir, local("c"));
    expect(listMessages(dir, { now: NOW }).map((m) => m.id)).toEqual([b.id, a.id, c.id]);
    markDelivered(dir, [c.id], NOW);
    markDone(dir, c.id, NOW);
    expect(listMessages(dir, { now: NOW + 4 * DAY }).map((m) => m.id)).toEqual([b.id, a.id]);
    expect(existsSync(join(dir, `${c.id}.json`))).toBe(true);
    expect(listMessages(dir, { now: NOW + 6 * DAY }).map((m) => m.id)).toEqual([b.id, a.id]);
    expect(existsSync(join(dir, `${c.id}.json`))).toBe(false);
    expect(createMessage(dir, local("d", { now: NOW + 6 * DAY })).id).toBe("m4");
  });

  it("a message shown to the coordinator alone stays unshown to the backlog session until it reads it (RISA-1670)", () => {
    const dir = fresh();
    const coordinator = { session: "coordinator", started: "2026-11-22T11:00:00.000Z" };
    const backlog = { session: "backlog", started: "2026-11-22T11:30:00.000Z" };
    createMessage(dir, local("part 1"));
    markShown(dir, ["m1"], coordinator, NOW);
    createMessage(dir, local("part 2", { now: NOW + 5000 }));
    const unshown = () =>
      listMessages(dir, { now: NOW })
        .filter((m) => !isShownTo(m, backlog))
        .map((m) => m.id);
    expect(unshown()).toEqual(["m1", "m2"]);
    expect(markShown(dir, unshown(), backlog, NOW).map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(unshown()).toEqual([]);
    expect(listMessages(dir, { now: NOW }).every((m) => isShownTo(m, backlog) && isShownTo(m, null))).toBe(
      true,
    );
  });

  // RISA-2424: a stamp skipped only a message shown to its own WHO, so two readers that
  // listed it before either stamped (the hook and a watch crossing) both printed it.
  it("of two readers that listed a message before either stamped, only one stamps it; one stamped before the list still is", () => {
    const dir = fresh();
    const coordinator = { session: "coordinator", started: "2026-11-22T11:00:00.000Z" };
    const backlog = { session: "backlog", started: "2026-11-22T11:30:00.000Z" };
    createMessage(dir, local("crossing"));
    const seenByHook = listMessages(dir, { now: NOW });
    const seenByWatch = listMessages(dir, { now: NOW });
    expect(markShown(dir, seenByWatch, backlog, NOW).map((m) => m.id)).toEqual(["m1"]);
    expect(markShown(dir, seenByHook, coordinator, NOW)).toEqual([]);
    expect(markDelivered(dir, seenByHook, NOW)).toEqual([]);
    // A later list, after the stamp: still shown to the other session (RISA-1942).
    expect(markShown(dir, listMessages(dir, { now: NOW }), coordinator, NOW).map((m) => m.id)).toEqual([
      "m1",
    ]);
    expect(readdirSync(dir).filter((n) => /^\.m\d+\.shown-/.test(n))).toEqual([]);
  });

  it("a stamp whose claim another stamp holds skips the message; a claim left stale is taken over", () => {
    const dir = fresh();
    const backlog = { session: "backlog", started: "2026-11-22T11:30:00.000Z" };
    createMessage(dir, local("held"));
    const claim = join(dir, ".m1.shown-0");
    writeFileSync(claim, "4242\n");
    expect(markShown(dir, listMessages(dir, { now: NOW }), backlog, NOW)).toEqual([]);
    expect(existsSync(claim)).toBe(true);
    const old = (NOW - CLAIM_STALE_MS - 1000) / 1000;
    utimesSync(claim, old, old);
    expect(markShown(dir, listMessages(dir, { now: NOW }), backlog, NOW).map((m) => m.id)).toEqual(["m1"]);
    expect(existsSync(claim)).toBe(false);
  });

  it("markDelivered stamps the named undelivered ones; markDone stamps doneAt and refuses an unknown or done id", () => {
    const dir = fresh();
    const a = createMessage(dir, local("a"));
    const b = createMessage(dir, local("b"));
    const stamped = markDelivered(dir, [a.id, "m99"], NOW + MIN);
    expect(stamped.map((m) => m.id)).toEqual([a.id]);
    expect(markDelivered(dir, [a.id], NOW + 2 * MIN)).toEqual([]);
    const listed = listMessages(dir, { now: NOW + 2 * MIN });
    expect(listed.find((m) => m.id === a.id).deliveredAt).toBe(new Date(NOW + MIN).toISOString());
    expect(listed.find((m) => m.id === b.id).deliveredAt).toBeNull();
    const done = markDone(dir, b.id, NOW + 3 * MIN);
    expect(done.doneAt).toBe(new Date(NOW + 3 * MIN).toISOString());
    expect(JSON.parse(readFileSync(join(dir, `${b.id}.json`), "utf8")).doneAt).toBe(done.doneAt);
    expect(listMessages(dir, { now: NOW + 3 * MIN }).map((m) => m.id)).toEqual([a.id]);
    expect(() => markDone(dir, b.id, NOW + 4 * MIN)).toThrow(/no undone message m2/);
    expect(() => markDone(dir, "m99")).toThrow(MessageError);
    expect(() => markDone(dir, "bogus")).toThrow(MessageError);
    expect(readdirSync(dir).filter((n) => n.startsWith(".tmp-"))).toEqual([]);
  });
});

describe("staleUndone", () => {
  const T = Date.parse("2026-11-29T03:00:00Z");
  const at = (minsAgo) => new Date(T - minsAgo * 60_000).toISOString();
  it("returns an undone message past the limit, oldest first, and not a done or a younger one", () => {
    const msgs = [
      { id: "m1", sentAt: at(31), doneAt: null },
      { id: "m2", sentAt: at(90), doneAt: at(1) },
      { id: "m3", sentAt: at(29), doneAt: null },
      { id: "m4", sentAt: at(45) },
    ];
    expect(staleUndone(msgs, T, UNDONE_MIN).map((m) => m.id)).toEqual(["m4", "m1"]);
    expect(staleUndone(msgs, T, 60)).toEqual([]);
    expect(staleUndone(msgs, T, 0).map((m) => m.id)).toEqual(["m4", "m1", "m3"]);
  });

  it("the limit is RISA_UNDONE_MIN, else UNDONE_MIN (30)", () => {
    expect(UNDONE_MIN).toBe(30);
    expect(undoneMinOf({})).toBe(30);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "5" })).toBe(5);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "0" })).toBe(0);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "soon" })).toBe(30);
  });
});

// ---- console messages (web-console): the PRD's shared test vector ----
describe("console messages", () => {
  const KEY_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
  const VECTOR = {
    id: "m1",
    to: "backlog",
    text: "Ship the fictional widget",
    sentAt: "2026-01-02T03:04:05.000Z",
    sig: "96a0a6b3f996adfbf6bb3cadb42e8485c91e77af029be44a8e3646a500e87566",
  };
  const AGE = age(new Date(NOW).toISOString(), NOW);
  const SELF = { project: "sample", machine: "laptop", now: NOW };
  const keyDir = () => {
    const dir = mkdtempSync(join(root, "console-"));
    writeFileSync(join(dir, "console.key"), KEY_HEX + "\n");
    return dir;
  };
  const key = () => readConsoleKey({ RISA_CONSOLE_DIR: keyDir() });
  const file = (dir, obj) => fileConsole(dir, JSON.stringify(obj), SELF);
  const listed = (dir, k) => formatMessages(listMessages(dir, { now: NOW }), NOW, k);

  it("reads the key file from RISA_CONSOLE_DIR, and none or a bad one as no key", () => {
    expect(key()).toEqual(Buffer.from(KEY_HEX, "hex"));
    expect(readConsoleKey({ RISA_CONSOLE_DIR: fresh() })).toBeNull();
    const bad = fresh();
    writeFileSync(join(bad, "console.key"), "not a key");
    expect(readConsoleKey({ RISA_CONSOLE_DIR: bad })).toBeNull();
  });

  it("verifies the vector's message and sig", () => {
    const { text, ...signed } = VECTOR;
    expect(verifyConsole({ text, console: signed }, key())).toBe(true);
    expect(verifyConsole({ text, console: signed }, null)).toBe(false);
  });

  it("files the vector as one message with via and sig that lists from the user (console)", () => {
    const dir = fresh();
    expect(file(dir, VECTOR)).toBe("filed console message m1 as m1");
    const [m, ...others] = listMessages(dir, { now: NOW });
    expect(others).toEqual([]);
    expect(m).toMatchObject({
      from: { project: "sample", machine: "laptop", session: "console" },
      to: "sample",
      text: VECTOR.text,
      via: "console",
      console: { id: "m1", to: "backlog", sentAt: VECTOR.sentAt, sig: VECTOR.sig },
    });
    expect(listed(dir, key())).toBe(`m1  from the user (console)  ${AGE} ago  Ship the fictional widget`);
  });

  it("lists a changed text, no sig, a changed console id or no key as a peer's unverified claim, still listed", () => {
    const changed = (dir, edit) => {
      file(dir, VECTOR);
      const path = join(dir, "m1.json");
      const m = JSON.parse(readFileSync(path, "utf8"));
      edit(m);
      writeFileSync(path, JSON.stringify(m));
      return dir;
    };
    const cases = [
      changed(fresh(), (m) => (m.text = "Ship the fictional gadget")),
      changed(fresh(), (m) => delete m.console.sig),
      changed(fresh(), (m) => (m.console.id = "m2")),
    ];
    for (const dir of cases) {
      const out = listed(dir, key());
      expect(out).toMatch(/^m1 {2}sample@laptop \(unverified console claim\) {2}/);
      expect(out).not.toContain("from the user");
    }
    const noKey = fresh();
    file(noKey, VECTOR);
    expect(listed(noKey, readConsoleKey({ RISA_CONSOLE_DIR: fresh() }))).toContain(
      "sample@laptop (unverified console claim)",
    );
  });

  it("accepts a signed message copied into the mailbox by hand", () => {
    const dir = fresh();
    const { text, ...signed } = VECTOR;
    createMessage(dir, { ...local(text), via: "console", console: signed });
    expect(listed(dir, key())).toContain("from the user (console)");
  });

  it("lists a message without via exactly as before", () => {
    const dir = fresh();
    createMessage(dir, local("hi"));
    expect(listed(dir, key())).toBe(`m1  fixture@laptop  ${AGE} ago  hi`);
  });

  it("refuses a bad shape with one line and writes nothing", () => {
    const dir = fresh();
    const bad = [
      { ...VECTOR, to: "in box" },
      { ...VECTOR, text: "" },
      { ...VECTOR, text: "x".repeat(MAX_TEXT + 1) },
      { ...VECTOR, sentAt: "yesterday" },
      { ...VECTOR, sig: VECTOR.sig.toUpperCase() },
      [VECTOR],
    ];
    for (const obj of bad) expect(() => file(dir, obj)).toThrow(MessageError);
    expect(() => fileConsole(dir, "{ not json", SELF)).toThrow(/not JSON/);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  it("files nothing for a second send with the same console id", () => {
    const dir = fresh();
    file(dir, VECTOR);
    expect(file(dir, { ...VECTOR, text: "again" })).toBe(
      "console message m1 is already in the mailbox: nothing filed",
    );
    expect(listMessages(dir, { now: NOW })).toHaveLength(1);
  });

  it("the command exits 1 with one line for a bad shape, writing nothing", () => {
    const mail = join(fresh(), "mail");
    for (const input of [JSON.stringify({ ...VECTOR, to: "in box" }), "{ not json", ""]) {
      const r = spawnSync(
        process.execPath,
        [join(HERE, "message.ts"), "message", "--console", "--main", root],
        {
          input,
          encoding: "utf8",
          env: toolChildEnv({ PATH: process.env.PATH, RISA_MESSAGES_DIR: mail }),
        },
      );
      expect(r.status).toBe(1);
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
      expect(r.stderr).toContain("not filed");
    }
    expect(existsSync(mail)).toBe(false);
  });
});

// ---- a wait stops with its session (RISA-2744) ----
describe("a wait whose session has ended", () => {
  const STARTED = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
  const who = { session: "slice-sample-7", started: STARTED };
  const setup = (record) => {
    const main = fresh();
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, `${who.session}.json`), JSON.stringify(record));
    const env = { RISA_MESSAGES_POLL_MS: "20", RISA_SESSIONS_DIR: sessions };
    return { main, env, sessions, box: join(main, "box") };
  };
  const wait = ({ main, env, box }) =>
    waitForMessages(box, env, main, null, null, who, null, null, waitedSessionLive(main, env, who));

  it("exits, taking nothing, when its record is marked ended", async () => {
    const t = setup({ pid: process.pid, started: STARTED, ended: new Date().toISOString() });
    createMessage(t.box, { ...local("for the ended slice"), now: Date.now() });
    expect(await wait(t)).toBe("ended");
    expect(listMessages(t.box).map((m) => m.deliveredAt)).toEqual([null]);
  });

  it("exits when its pid is gone or its record is gone or replaced", async () => {
    expect(await wait(setup({ pid: 999999, started: STARTED }))).toBe("ended");
    const t = setup({ pid: process.pid, started: new Date(Date.now() + 1000).toISOString() });
    expect(await wait(t)).toBe("ended");
    expect(waitedSessionLive(fresh(), {}, null)).toBeNull();
  });

  it("a live one keeps waiting, then takes a message and ends its wait once its record ends", async () => {
    const t = setup({ pid: process.pid, started: STARTED });
    let settled = null;
    const first = wait(t).then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBeNull();
    createMessage(t.box, { ...local("for the slice"), now: Date.now() });
    expect(await first).toBe("taken");
    const second = wait(t);
    writeFileSync(
      join(t.sessions, `${who.session}.json`),
      JSON.stringify({ pid: process.pid, started: STARTED, ended: new Date().toISOString() }),
    );
    expect(await second).toBe("ended");
    expect(listMessages(t.box).filter((m) => !isShownTo(m, who))).toEqual([]);
  });

  // RISA-2788: a name with no `started` had no live check, so its wait never stopped.
  it("a named caller whose record lacks started stops once that record is marked ended", async () => {
    const t = setup({ pid: process.pid });
    const named = { session: who.session };
    let settled = null;
    const w = waitForMessages(
      t.box,
      t.env,
      t.main,
      null,
      null,
      null,
      null,
      null,
      waitedSessionLive(t.main, t.env, named),
    );
    w.then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 200));
    expect(settled).toBeNull();
    writeFileSync(
      join(t.sessions, `${who.session}.json`),
      JSON.stringify({ pid: process.pid, ended: new Date().toISOString() }),
    );
    expect(await w).toBe("ended");
  });

  // RISA-2824: a named wait with no record at its start adopted the first same-named record made
  // later, and so took a later session's mail.
  it("a named wait with no record at its start ends, never adopting a same-named record made later", async () => {
    const t = setup({ pid: process.pid, started: STARTED });
    rmSync(join(t.sessions, `${who.session}.json`));
    const live = waitedSessionLive(t.main, t.env, { session: who.session });
    writeFileSync(
      join(t.sessions, `${who.session}.json`),
      JSON.stringify({ pid: process.pid, started: STARTED }),
    );
    createMessage(t.box, { ...local("for the later session"), now: Date.now() });
    expect(await waitForMessages(t.box, t.env, t.main, null, null, null, null, null, live)).toBe("ended");
    expect(listMessages(t.box).map((m) => m.deliveredAt)).toEqual([null]);
  });

  // RISA-3063: session.sh writes a headless session's record only once its agents row shows, so
  // the session's own first wait, started before that, was refused as if it had no session.
  describe("a headless session's first wait, before its record", () => {
    const LAUNCH = "6a1f0c2e-4b3d-4e5f-8a7b-9c0d1e2f3a4b";
    const inFlight = () => {
      const t = setup({});
      rmSync(join(t.sessions, `${who.session}.json`));
      writeFileSync(
        join(t.sessions, `${who.session}.pending`),
        JSON.stringify({ pid: process.pid, started: STARTED }),
      );
      mkdirSync(join(t.sessions, ".headless"));
      writeFileSync(
        join(t.sessions, ".headless", `${who.session}.settings.json`),
        JSON.stringify({ env: { RISA_SESSION_ID: LAUNCH } }),
      );
      const env = { ...t.env, RISA_SESSION_ID: LAUNCH };
      const live = waitedSessionLive(t.main, env, { session: who.session });
      const landed = (launchId) => {
        writeFileSync(
          join(t.sessions, `${who.session}.json`),
          JSON.stringify({ pid: process.pid, started: STARTED, launchId }),
        );
        rmSync(join(t.sessions, `${who.session}.pending`));
        createMessage(t.box, { ...local("your first task"), now: Date.now() });
      };
      return {
        ...t,
        env,
        landed,
        wait: () => waitForMessages(t.box, env, t.main, null, null, null, null, null, live),
      };
    };

    it("waits while its own launch is in flight, then takes its mail once the record shows", async () => {
      const t = inFlight();
      let settled = null;
      const w = t.wait().then((how) => (settled = how));
      await new Promise((r) => setTimeout(r, 150));
      expect(settled).toBeNull();
      t.landed(LAUNCH);
      expect(await w).toBe("taken");
      expect(listMessages(t.box).map((m) => !!m.deliveredAt)).toEqual([true]);
    });

    it("a settings file that isn't JSON is said, and the wait is refused", async () => {
      const t = inFlight();
      writeFileSync(join(t.sessions, ".headless", `${who.session}.settings.json`), "{ half");
      const lines = [];
      const live = waitedSessionLive(t.main, t.env, { session: who.session }, { warn: (l) => lines.push(l) });
      expect(live()).toBe(false);
      expect(lines).toHaveLength(1);
    });

    // RISA-3073: each mailbox change ran a pass, and 40 passes ended the wait in seconds.
    it("bounds the wait by time, not passes: many passes go on, the deadline ends it, a record is adopted", () => {
      const t = inFlight();
      let clock = 1_000;
      const now = () => clock;
      const live = waitedSessionLive(t.main, t.env, { session: who.session }, { now });
      for (let i = 0; i < 200; i++) expect(live()).toBe(true);
      clock += PENDING_MS;
      expect(live()).toBe(false);

      clock = 1_000;
      const adopts = waitedSessionLive(t.main, t.env, { session: who.session }, { now });
      for (let i = 0; i < 200; i++) expect(adopts()).toBe(true);
      t.landed(LAUNCH);
      clock += PENDING_MS;
      expect(adopts()).toBe(true);
    });

    it("never adopts a record another launch wrote", async () => {
      const t = inFlight();
      const w = t.wait();
      await new Promise((r) => setTimeout(r, 150));
      t.landed("0b9e8d7c-6f5a-4b3c-9d2e-1f0a9b8c7d6e");
      expect(await w).toBe("ended");
      expect(listMessages(t.box).map((m) => m.deliveredAt)).toEqual([null]);
    });
  });

  // RISA-2803: a failed record read or ps call read as "ended" and stopped a live session's wait.
  it("a record read that throws and a failed process read keep the wait going, each said once", async () => {
    const t = setup({ pid: process.pid, started: STARTED });
    /** @type {string[]} */
    const lines = [];
    let fault = "read";
    const read = (dir, name) => {
      if (fault === "read") throw new Error("EIO: the disk hiccupped");
      return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
    };
    const probe = () =>
      fault === "ps" ? { state: "unknown", cause: "ps failed (EAGAIN)" } : { state: "gone" };
    const live = waitedSessionLive(t.main, t.env, who, { read, probe, warn: (l) => lines.push(l) });
    let settled = null;
    const w = waitForMessages(t.box, t.env, t.main, null, null, who, null, null, live);
    w.then((how) => (settled = how));
    await new Promise((r) => setTimeout(r, 150));
    fault = "ps";
    await new Promise((r) => setTimeout(r, 150));
    expect(settled).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("EIO");
    expect(lines[1]).toContain("EAGAIN");
    fault = "none";
    expect(await w).toBe("ended");
  });
});

// messages --stop on real wait processes (RISA-4069): a hotfix's shell has no
// RISA_SESSION_NAME, and --orphans once stopped a live headless session's wait.
describe("messages --stop", () => {
  let fake;
  let deadPid;
  beforeAll(() => {
    // A stand-in wait: its command line is a wait's (node …/loops/asks/message.mjs messages --wait).
    fake = join(root, "stop", "loops", "asks", "message.mjs");
    mkdirSync(dirname(fake), { recursive: true });
    writeFileSync(fake, 'process.stdout.write("ready\\n"); setInterval(() => {}, 1 << 30);\n');
    deadPid = runGroup("true").pid;
  });

  /** A running wait with ENV; resolves once it runs, with an `ended` promise. */
  const startWait = async (env, onFinished) => {
    const child = spawnGroup(process.execPath, [fake, "messages", "--wait"], {
      env: childEnv({ PATH: process.env.PATH, ...env }),
      stdio: ["ignore", "pipe", "ignore"],
      onFinished,
    });
    const ended = new Promise((done) => child.on("exit", (_code, signal) => done(signal)));
    await new Promise((ready) => child.stdout.once("data", ready));
    return { pid: child.pid, ended };
  };

  /** runStop over the real ps, env, kill and records, seeing only PIDS. */
  const stop = (opts, pids) => {
    const out = [];
    const err = [];
    const code = runStop(
      { orphans: false, session: null, sessionPid: null, project: null, self: [], ...opts },
      {
        ps: () =>
          runShort("ps", ["-o", "pid=,ppid=,command=", "-p", pids.join(",")], { encoding: "utf8" }).stdout,
        env: readEnv,
        kill: (pid, signal) => process.kill(pid, signal),
        alive,
        record: recordOf,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("with no RISA_SESSION_NAME stops the caller's own wait by its CLAUDE_PID, never another session's", async ({
    onTestFinished,
  }) => {
    const mine = await startWait({ CLAUDE_PID: String(process.pid) }, onTestFinished);
    const other = await startWait({ CLAUDE_PID: String(process.ppid) }, onTestFinished);
    // The command itself, from a shell with CLAUDE_PID and no RISA_SESSION_NAME, as a hotfix's.
    const r = runGroup(process.execPath, [join(HERE, "wait-stop.ts")], {
      encoding: "utf8",
      env: childEnv({ PATH: process.env.PATH, CLAUDE_PID: String(process.pid) }),
      limit: 60,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(await mine.ended).toBe("SIGTERM");
    expect(r.stdout).toContain(`stopped ${mine.pid}`);
    expect(alive(other.pid)).toBe(true);
  });

  it("with --orphans stops a wait whose session is gone, leaves a live one's and names one it can't tell", async ({
    onTestFinished,
  }) => {
    const sessions = join(root, "stop", "sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "ended-one.json"),
      JSON.stringify({ pid: deadPid, ended: "2026-12-01T00:00:00Z" }),
    );
    writeFileSync(join(sessions, "live-one.json"), JSON.stringify({ pid: deadPid }));
    const live = await startWait({ CLAUDE_PID: String(process.pid) }, onTestFinished);
    const dead = await startWait({ CLAUDE_PID: String(deadPid) }, onTestFinished);
    const ended = await startWait(
      { RISA_SESSION_NAME: "ended-one", RISA_SESSIONS_DIR: sessions },
      onTestFinished,
    );
    const recorded = await startWait(
      { RISA_SESSION_NAME: "live-one", RISA_SESSIONS_DIR: sessions },
      onTestFinished,
    );
    const unknown = await startWait({}, onTestFinished);
    const r = stop(
      { orphans: true },
      [live, dead, ended, recorded, unknown].map((w) => w.pid),
    );
    expect(r.code).toBe(0);
    expect(await dead.ended).toBe("SIGTERM");
    expect(await ended.ended).toBe("SIGTERM");
    for (const w of [live, recorded, unknown]) expect(alive(w.pid)).toBe(true);
    expect(r.err).toContain(String(unknown.pid));
    expect(r.err).not.toContain(String(live.pid));
  });
});
