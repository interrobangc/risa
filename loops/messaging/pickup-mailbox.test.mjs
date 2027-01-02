// The pickup of a moved checkout (pickup.ts, direct-messaging-3 slice 4): its project
// mailbox holds `.on-hub`, so it files rows into mailboxes on the hub and keeps the note. One
// freshHub serves the file, a hub call being OPS on one connection in this process; each test
// has a project, checkout and hub state folder (HOME) of its own. Projects, machines and
// sessions are fictional.
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { publicKeyOf, signEnvelope } from "./envelope.ts";
import { SESSION_KEEP_MS, pickup, pickupPass } from "./pickup.ts";
import { watch } from "./watcher.ts";
import { NOTE, ON_HUB, mailboxDir, readNote, writeNote } from "./messages.ts";
import { put } from "./outbox.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const KEYS = {
  alpha: generateKeyPairSync("ed25519").privateKey,
  beta: generateKeyPairSync("ed25519").privateKey,
};
const quiet = () => {};

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let fresh;
/** @type {any} */ let db;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
/** @type {Record<string, string | undefined>} */ let env;
let n = 0;

const hub = (/** @type {string} */ op, /** @type {any} */ args) => /** @type {any} */ (OPS)[op](db, args);
const down = () => {
  throw new HubDown("the fictional hub doesn't answer");
};

beforeAll(async () => {
  root = tempDir("message-pickup-mailbox-");
  fresh = await freshHub(join(root, "hub"));
  db = await connect(fresh.url);
  // This machine's key file: its drop notices are signed by it.
  const pem = KEYS.alpha.export({ type: "pkcs8", format: "pem" });
  writeFileSync(join(root, "alpha.key"), pem, { mode: 0o600 });
  for (const [machine, key] of Object.entries(KEYS))
    await OPS["keys.publish"](db, { machine, publicKey: publicKeyOf(key) });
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
  const marker = { v: 1, project, machine: "alpha", at: new Date().toISOString() };
  writeFileSync(join(box, ON_HUB), JSON.stringify(marker));
  env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(main, "home"),
    RISA_MACHINE_NAME: "alpha",
    RISA_MACHINE_KEY: join(root, "alpha.key"),
    RISA_HUB_URL: "",
    RISA_MESSAGES_DIR: "",
    RISA_MESSAGES_WATCH: "",
    RISA_MESSAGES_WATCH_SEC: "0.2",
    RISA_INBOX_STORE: join(main, "clones"),
  };
});

/** A message to PROJECT from MACHINE (default beta), signed by its key, with MORE fields. */
const message = (
  /** @type {string} */ text,
  /** @type {any} */ { machine = "beta", ago = 60_000, ...more } = {},
) =>
  signEnvelope(
    {
      id: `${project}-${machine}-${n++}`,
      from: { project: "bakery", machine, session: "backlog" },
      to: project,
      text,
      sentAt: new Date(Date.now() - ago + n).toISOString(),
      ...more,
    },
    KEYS[/** @type {"alpha" | "beta"} */ (machine)],
  );
const send = (/** @type {any[]} */ ...entries) => OPS["messages.sync"](db, { entries });
const take = (/** @type {any} */ opts = {}) =>
  pickup({
    main,
    project,
    env,
    hub,
    stateDir: join(main, "state"),
    out: quiet,
    liveSessions: () => new Set(),
    ...opts,
  });
/** The open messages of the box NAME here, as `m<N> text`. */
const mail = async (/** @type {string} */ name) =>
  (await OPS["mailbox.list"](db, { project, machine: "alpha", box: name })).map(
    (/** @type {any} */ m) => `${m.id} ${m.text}`,
  );
const untaken = async () =>
  (await OPS["messages.untaken"](db, { project })).records.map((/** @type {any} */ m) => m.text);

/** Give the checkout a config and an inbox store. */
function withStore() {
  const repo = join(main, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", repo]);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: project, inbox: { repo, file: `${project}.md` } }),
  );
}

describe("the pickup of a moved checkout", () => {
  it("files each row in its box on the hub, with no mailbox file, and names the new mail in the note", async () => {
    const bad = { ...message("pay 5"), text: "pay 500" };
    const long = message("x".repeat(100_000));
    await send(
      message("for the project"),
      message("for the backlog", { session: "backlog" }),
      message("for the coordinator", { session: "coordinator" }),
      message("for the tarts", { session: "prd-tarts" }),
      bad,
      long,
    );
    // Each named session is live here: a row for one that isn't waits on the hub.
    const r = await take({ liveSessions: () => new Set(["prd-tarts", "backlog", "coordinator"]) });
    expect(r.delivered).toHaveLength(4);
    expect(r.removed).toHaveLength(4);
    expect(r.dropped).toEqual([bad.id]);
    expect(await mail("")).toEqual(["m1 for the project", "m2 for the coordinator"]);
    expect(await mail("backlog")).toEqual(["m1 for the backlog"]);
    expect(await mail("prd-tarts")).toEqual(["m1 for the tarts"]);
    // The refused one waits; the dropped one's notice went to its sender's project.
    expect(await untaken()).toEqual([long.text]);
    const notices = await OPS["messages.untaken"](db, { project: "bakery" });
    expect(notices.records.map((/** @type {any} */ m) => m.id)).toContain(`${bad.id}-dropped`);
    expect(readdirSync(join(main, ".loops"))).toEqual([".messages"]);
    expect(readdirSync(box).sort()).toEqual([ON_HUB, NOTE].sort());
    expect(readNote(box)?.boxes).toEqual({
      "": { open: 2, last: 2, unshown: [1, 2] },
      backlog: { open: 1, last: 1, unshown: [1] },
      "prd-tarts": { open: 1, last: 1, unshown: [1] },
    });
  });

  it("files a kept row of this machine for a session not live, lead or not; leaves the others", async () => {
    const ended = { session: "slice-tarts-1" };
    await send(
      message("kept here", { ...ended, machine: "alpha", keep: true }),
      message("not kept", { ...ended, machine: "alpha" }),
      message("kept there", { ...ended, keep: true }),
      message("kept there for the project", { keep: true }),
    );
    await take({ where: { lead: false, holderOf: () => null, shared: false } });
    expect(await mail("slice-tarts-1")).toEqual(["m1 kept here"]);
    const left = ["not kept", "kept there", "kept there for the project"];
    await take();
    expect(await untaken()).toEqual(left);
    const r = await take({ now: Date.now() + SESSION_KEEP_MS });
    expect(r.dropped).toHaveLength(left.length);
    expect(await untaken()).toEqual([]);
  });

  describe("of a project that shares the main backlog chat (RISA-1426)", () => {
    const where = (/** @type {boolean} */ shared, lead = false) => ({ lead, holderOf: () => null, shared });
    const chair = () => new Set(["coordinator"]);

    it("files backlog mail for the coordinator where that is live: from a peer, sent here, or the console's", async () => {
      await send(
        message("a peer's", { session: "backlog" }),
        message("sent here", { session: "backlog", machine: "alpha", keep: true }),
        message("sent there", { session: "backlog", keep: true }),
        message("the console's", { session: "backlog", via: "console" }),
      );
      await take({ where: where(true), liveSessions: () => new Set(["backlog"]) });
      expect(await untaken()).toHaveLength(4);
      await take({ where: where(true), liveSessions: chair });
      expect(await mail("")).toEqual(["m1 a peer's", "m2 sent here", "m3 sent there", "m4 the console's"]);
      expect(await mail("backlog")).toEqual([]);
    });

    it("asks now who is live, of those alone whose mail goes by it (RISA-6127)", async () => {
      const asked = /** @type {string[]} */ ([]);
      const liveNow = () => ({
        has: (/** @type {string} */ name) => (asked.push(name), name === "backlog"),
        any: () => true,
      });
      const tarts = { holderOf: (/** @type {string} */ s) => (s === "prd-tarts" ? "alpha" : null) };
      await send(
        message("a claim's", { session: "prd-tarts" }),
        message("sent here", { session: "prd-jam", machine: "alpha", keep: true }),
        message("a peer's", { session: "backlog" }),
        message("nobody's here", { session: "prd-piers" }),
      );
      // What a look from a while ago says of the last one takes nothing.
      const liveSessions = () => new Set(["prd-piers"]);
      await take({ where: { ...where(false), ...tarts }, liveSessions, liveNow });
      expect(await untaken()).toHaveLength(1);
      expect(asked).toEqual(["backlog", "prd-piers"]);
    });

    it("says once what it holds for a session that can't be told live, and reports it once it lasts (RISA-6148)", async () => {
      await send(
        message("a peer's", { session: "coordinator" }),
        message("a claim's, elsewhere", { session: "prd-tarts" }),
        message("nobody's here", { session: "prd-piers" }),
      );
      let up = false;
      let told = false;
      const said = /** @type {string[]} */ ([]);
      const reports = /** @type {string[]} */ ([]);
      const pass = (/** @type {number} */ min) =>
        take({
          where: {
            ...where(false),
            holderOf: (/** @type {string} */ s) => (s === "prd-tarts" ? "beta" : null),
          },
          now: Date.now() + min * 60_000,
          out: (/** @type {string} */ l) => void said.push(l),
          liveNow: () => ({
            has: () => up,
            unsure: (/** @type {string} */ s) => (up || s === "prd-piers" ? null : "no answer"),
            any: () => true,
          }),
          tellUnsure: async (/** @type {string} */ _main, /** @type {any} */ _env, /** @type {any} */ r) => {
            reports.push(`${r.session}: ${r.key}`);
            return told;
          },
        });
      const lines = () => said.filter((l) => l.includes("can't be told"));
      await pass(0);
      await pass(29);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toContain("no answer");
      expect(reports).toEqual([]);
      // One that couldn't be filed is tried again, under its key; one that was, isn't.
      await pass(31);
      told = true;
      for (const min of [40, 62, 200]) await pass(min);
      expect(reports).toHaveLength(2);
      expect(new Set(reports).size).toBe(1);
      expect(await untaken()).toHaveLength(3);
      // Told live, it is taken, and what was said of it is forgotten.
      up = true;
      await pass(201);
      expect(await mail("")).toEqual(["m1 a peer's"]);
    });

    it("keeps it on the hub however long no coordinator is live, a kept one too", async () => {
      await send(
        message("a peer's", { session: "backlog" }),
        message("sent here", { session: "backlog", machine: "alpha", keep: true }),
      );
      const r = await take({ where: where(true, true), now: Date.now() + 2 * SESSION_KEEP_MS });
      expect(r.dropped).toEqual([]);
      expect(await untaken()).toHaveLength(2);
    });

    it("goes by the setting as it is once the hub has answered", async () => {
      await send(message("a peer's", { session: "backlog" }));
      let shared = false;
      const answered = (/** @type {string} */ op, /** @type {any} */ args) => {
        shared = true;
        return hub(op, args);
      };
      await take({ hub: answered, where: () => where(shared), liveSessions: chair });
      expect(await mail("")).toEqual(["m1 a peer's"]);
    });

    it("moves no mail filed before the key changed, either way", async () => {
      const both = () => new Set(["backlog", "coordinator"]);
      const one = async (/** @type {string} */ text, /** @type {boolean} */ shared) => {
        await send(message(text, { session: "backlog" }));
        await take({ where: where(shared), liveSessions: both });
      };
      await one("before", false);
      await one("while on", true);
      await one("off again", false);
      expect(await mail("backlog")).toEqual(["m1 before", "m2 off again"]);
      expect(await mail("")).toEqual(["m1 while on"]);
    });
  });

  it("with the hub down keeps the note's boxes under a new time, and makes no note of its own", async () => {
    const first = await take({ hub: down });
    expect(first.hubDown).toBe(true);
    expect(readNote(box)).toBeNull();
    const boxes = { backlog: { open: 1, last: 4, unshown: [4] } };
    writeNote(box, boxes, 0);
    const now = Date.now();
    await take({ hub: down, now });
    expect(readNote(box)).toEqual({ v: 1, at: new Date(now).toISOString(), boxes });
  });

  it("leaves rows untaken when the hub goes down before they are filed", async () => {
    await send(message("patience"));
    const r = await take({
      hub: (/** @type {string} */ op, /** @type {any} */ args) =>
        op === "mailbox.file" ? down() : hub(op, args),
    });
    expect(r).toMatchObject({ hubDown: true, delivered: [], removed: [] });
    expect(await untaken()).toEqual(["patience"]);
    await take({ stateDir: join(main, "later") });
    expect(await mail("")).toEqual(["m1 patience"]);
  });
});

describe("open message files of a moved checkout", () => {
  /** Half an emoji, as a cut leaves one: Postgres refuses the text as json. */
  const HALF = "half \ud83d…";
  const file = (
    /** @type {number} */ num,
    /** @type {string} */ text,
    /** @type {any} */ more = {},
    dir = box,
  ) =>
    writeFileSync(
      join(dir, `m${num}.json`),
      JSON.stringify({
        id: `m${num}`,
        from: { project: "bakery", machine: "beta", session: "backlog" },
        to: project,
        text,
        sentAt: `2026-12-01T08:0${num}:00.000Z`,
        doneAt: null,
        ...more,
      }),
    );
  /** The session box prd-tarts's folder, made. */
  const tarts = () => {
    const dir = join(main, ".loops", ".messages-to", "prd-tarts");
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const record = (/** @type {string} */ dir, /** @type {string} */ name) =>
    JSON.parse(readFileSync(join(dir, name), "utf8"));
  const files = () => readdirSync(box).filter((f) => /^m\d/.test(f));
  const markedUp = () => JSON.parse(readFileSync(join(box, ON_HUB), "utf8")).floors === true;

  it("moves all but one Postgres refuses, names that one once, and still files a waiting row above it", async () => {
    file(1, "one");
    file(2, "two");
    file(3, HALF);
    await send(message("waiting"));
    /** @type {string[]} */
    const said = [];
    const out = (/** @type {string} */ line) => void said.push(line);
    const named = () => said.filter((l) => l.includes("not moved to the hub"));
    await take({ out });
    expect(files()).toEqual(["m1.json.moved", "m2.json.moved", "m3.json"]);
    expect(await mail("")).toEqual(["m1 one", "m2 two", "m4 waiting"]);
    expect(named()).toEqual([
      `pickup: ${join(box, "m3")} is not moved to the hub: the hub refused it: invalid input syntax for type json`,
    ]);
    await send(message("later"));
    await take({ out });
    expect(files()).toContain("m3.json");
    expect(await mail("")).toContain("m5 later");
    expect(named()).toHaveLength(1);
  });

  it("with every file refused puts the floors up alone, so a row takes no file's number", async () => {
    file(1, HALF);
    file(2, HALF);
    await send(message("waiting"));
    await take();
    expect(files()).toEqual(["m1.json", "m2.json"]);
    expect(markedUp()).toBe(true);
    expect(await mail("")).toEqual(["m3 waiting"]);
  });

  it("keeps a second file's own id when the hub went down after the first with the same id moved", async () => {
    const dir = tarts();
    file(1, "first", { storeId: "shared-1" });
    file(2, HALF);
    file(1, "second", { storeId: "shared-1" }, dir);
    let singles = 0;
    const flaky = (/** @type {string} */ op, /** @type {any} */ args) =>
      op === "mailbox.move" && args.entries.length === 1 && singles++ > 0 ? down() : hub(op, args);
    await take({ hub: flaky });
    expect(files()).toEqual(["m1.json.moved", "m2.json"]);
    expect(readdirSync(dir)).toEqual(["m1.json"]);
    await take({ stateDir: join(main, "later") });
    const rows = await db.query("select id, record->>'text' as text from messages where to_project = $1", [
      project,
    ]);
    expect(rows.map((/** @type {any} */ r) => r.text).sort()).toEqual(["first", "second"]);
    expect(new Set(rows.map((/** @type {any} */ r) => r.id)).size).toBe(2);
    expect(readdirSync(dir)).toEqual(["m1.json.moved"]);
  });

  it("writes each open file's id into it before sending, and a sweep after a failed one sends the same ids", async () => {
    const dir = tarts();
    file(1, "one", { storeId: "shared-2" });
    file(1, "two", { storeId: "shared-2" }, dir);
    /** @type {string[][]} */
    const sent = [];
    const watched = (/** @type {any} */ fail) => (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "mailbox.move") sent.push(args.entries.map((/** @type {any} */ e) => e.id));
      return op === "mailbox.move" && fail ? down() : hub(op, args);
    };
    await take({ hub: watched(true) });
    const stamped = [record(box, "m1.json").hubId, record(dir, "m1.json").hubId];
    expect(stamped.every((id) => typeof id === "string" && id)).toBe(true);
    expect(sent[0]).toEqual(stamped);
    await take({ hub: watched(false), stateDir: join(main, "later") });
    expect(sent[1]).toEqual(stamped);
  });

  it("with the hub down, or failing the call whatever it holds, moves nothing and names no file", async () => {
    file(1, "one");
    file(2, HALF);
    await send(message("waiting"));
    /** @type {string[]} */
    const said = [];
    const out = (/** @type {string} */ line) => void said.push(line);
    const broken = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "mailbox.move") throw new Error("permission denied");
      return hub(op, args);
    };
    await expect((async () => take({ out, hub: broken }))()).rejects.toThrow("permission denied");
    expect((await take({ out, hub: down })).hubDown).toBe(true);
    expect(files()).toEqual(["m1.json", "m2.json"]);
    expect(markedUp()).toBe(false);
    expect(await untaken()).toEqual(["waiting"]);
    expect(said.join("\n")).not.toContain("not moved");
  });
});

describe("a moved checkout's outbox", () => {
  it("is sent by a reader's pass, which files what an outage queued", async () => {
    withStore();
    const stateDir = join(main, "state");
    const wake = { machine: "alpha", session: "slice-tarts-1", keep: true };
    put(message("the oven is free", wake), { dir: join(stateDir, "outbox") });
    const facts = { ...pickupFacts, where: () => ({ lead: true, holderOf: () => null }) };
    await pickupPass({ main, facts, env, hub, stateDir, err: quiet });
    expect(await mail("slice-tarts-1")).toEqual(["m1 the oven is free"]);
  });

  it(
    "leaves a backlog row to a watcher that knows whether the project shares the chat, and leaves it while that or the seats are unread",
    async () => {
      withStore();
      await send(message("a peer's", { session: "backlog" }));
      const lock = join(main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      const opened = async () => ({ ...db, end: async () => {} });
      let reads = 0;
      let asked = 0;
      let live = ["backlog", "coordinator"];
      const facts = {
        ...pickupFacts,
        liveSessions: () => new Set(live),
        liveNow: () => ({
          has: (/** @type {string} */ name) => live.includes(name),
          any: () => !!live.length,
        }),
        where: () => {
          if (!asked++) throw new Error("no lease");
          return { lead: false, holderOf: () => null, shared: false };
        },
        shared: () => {
          if (!reads++) throw new Error("no config");
          return true;
        },
      };
      const running = watch({ main, facts, env, connect: opened, hub });
      try {
        const by = Date.now() + scaledWait(5000);
        while ((await untaken()).length && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
        expect(await mail("")).toEqual(["m1 a peer's"]);
        expect(await mail("backlog")).toEqual([]);
      } finally {
        live = [];
        unlinkSync(lock);
        await running;
        for (const l of process.listeners("SIGTERM")) if (!term.includes(l)) process.off("SIGTERM", l);
        for (const l of process.listeners("exit")) if (!exits.includes(l)) process.off("exit", l);
      }
    },
    scaledWait(30_000),
  );

  it(
    "is drained by the watcher of a machine that doesn't lead, which leaves the project's row to the lead",
    async () => {
      withStore();
      put(message("the oven is free", { machine: "alpha" }), { dir: join(main, "home", ".risa", "outbox") });
      const lock = join(main, ".loops", ".dispatch.lock");
      writeFileSync(lock, `${process.pid}\n`);
      const term = process.listeners("SIGTERM");
      const exits = process.listeners("exit");
      // The watcher's connection is the file's own; closing it must not close that.
      const opened = async () => ({ ...db, end: async () => {} });
      const facts = { ...pickupFacts, where: () => ({ lead: false, holderOf: () => null }) };
      const running = watch({ main, facts, env, connect: opened, hub });
      try {
        const by = Date.now() + scaledWait(5000);
        while (!(await untaken()).length && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
        expect(await untaken()).toEqual(["the oven is free"]);
      } finally {
        unlinkSync(lock);
        await running;
        for (const l of process.listeners("SIGTERM")) if (!term.includes(l)) process.off("SIGTERM", l);
        for (const l of process.listeners("exit")) if (!exits.includes(l)) process.off("exit", l);
      }
    },
    scaledWait(30_000),
  );
});
