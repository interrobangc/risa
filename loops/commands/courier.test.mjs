// The courier with its real facts, run files, socket and hub (one freshHub for the file), and the session's own hook
// played by the test. Each test has a machine and a project of its own; the sessions are records of this process.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { KEY_TEXT, envelope } from "../messaging/console-fixture.ts";
import { runCourier } from "../messaging/courier.ts";
import { askCourier } from "../messaging/door.ts";
import * as chat from "../sessions/chat-run.ts";
import { sessionsDirOf, writeRecord } from "../sessions/door.ts";
import { processOf } from "../shared/processes.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { courierFacts } from "./courier-facts.ts";

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("courier");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const PID = process.pid;
const STARTED = new Date(processOf(PID)?.startedMs ?? 0).toISOString();
const CONSOLE_OPS = /^(console|courier)\./;
/** @type {any} */
const call = (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => OPS[op](on, args);
let n = 0;

/** A machine with one project, switched on, and its console key unless KEY is false. */
async function machine({ key = true, on = true } = {}) {
  const home = testTempDir("courier");
  const name = `galley-${PID}-${++n}`;
  const project = `bakery-${PID}-${n}`;
  const main = join(home, "bakery");
  mkdirSync(join(home, "console"), { recursive: true });
  if (key) writeFileSync(join(home, "console", "console.key"), KEY_TEXT);
  mkdirSync(main);
  const { inbox: _, ...config } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...config, name: project }));
  writeFileSync(join(home, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  const env = childEnv({
    HOME: home,
    RISA_MACHINE_CONFIG: join(home, "machine.json"),
    RISA_MACHINE_NAME: name,
    RISA_CONSOLE_DIR: join(home, "console"),
    RISA_HUB_URL: hub.url,
  });
  if (on) await OPS["console.switch"](db, { project });
  const sessions = sessionsDirOf(main);
  mkdirSync(sessions, { recursive: true });
  /** A live session NAME and its hook's side; `file` is its run file. */
  const session = async (name = "scout", { record = {}, conversation = `talk-${project}-${name}` } = {}) => {
    const run = { sessions, name, launch: `launch-${name}` };
    writeRecord(sessions, name, {
      kind: "side",
      headless: true,
      pid: PID,
      started: STARTED,
      launchId: run.launch,
      sessionId: conversation,
      ...record,
    });
    const socket = join(home, `${name}.sock`);
    /** @type {string[]} */
    const wakes = [];
    const server = createServer((c) =>
      c.on("data", (d) => wakes.push(JSON.parse(String(d)).message.content)),
    );
    await new Promise((done) => server.listen(socket, () => done(null)));
    onTestFinished(() => void server.close());
    chat.reserveRun(run);
    chat.bindRun(run, { conversation, socket }, "", {});
    let took = 0;
    return {
      run,
      wakes,
      file: () => /** @type {chat.RunFile} */ (chat.readRun(run)),
      flag: () => existsSync(chat.mailFlag(sessions, name)),
      /** Its takes and claims made MS older. */
      age: (/** @type {number} */ ms) => {
        const file = /** @type {chat.RunFile} */ (chat.readRun(run));
        for (const one of [...Object.values(file.takes), ...file.claimed]) one.at -= ms;
        writeFileSync(
          join(home, "bakery", ".loops", ".chat", name, `${run.launch}.json`),
          JSON.stringify(file),
        );
      },
      /** Its hook's take: the texts given, or why none. */
      take: async (over = {}) => {
        const token = `token-${name}-${++took}-${project}`;
        const begun = chat.beginTake(run, token);
        if (begun !== "ok") return begun;
        const { sessions: folder, launch } = run;
        const ask = { folder, name, launch, conversation, token, room: 9_000, ...over };
        const answer = await askCourier({ ask: "take", ...ask }, { timeoutMs: 20_000, env });
        if ("refused" in answer) return answer.refused;
        chat.gaveTake(run, token);
        return answer.messages.map((/** @type {any} */ m) => m.text);
      },
      token: () => `token-${name}-${took}-${project}`,
    };
  };
  /** A phone's message to NAME on the hub: its id. */
  const send = async (text = "is the oven hot?", { to = "scout", ...over } = {}) => {
    const e = { ...envelope({ project, to, text }), ...over };
    expect((await call(db, "console.send", e)).state).toBe("queued");
    return e.id;
  };
  /** The courier's own process, or node's on ARGS. */
  const spawnCourier = (args = [join(import.meta.dirname, "courier.ts"), "run"]) => {
    const child = spawnGroup(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let out = "";
    child.stdout?.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (out += d));
    const code = new Promise((done) => child.on("close", done));
    return { child, code, out: () => out };
  };
  /** The courier, run here: OPS' calls through SEAM. `stop` waits for its end. */
  const start = async ({ seam = call, passMs = 100, connectTo = null } = {}) => {
    const stopped = new AbortController();
    /** @type {string[]} */
    const lines = [];
    const log = (/** @type {string} */ line) => void lines.push(line);
    /** @type {string[]} */
    const called = [];
    const ended = runCourier(courierFacts({ env, log }), {
      env,
      signal: stopped.signal,
      log,
      passMs,
      call: (on, op, args) => {
        called.push(op);
        return seam(on, op, args);
      },
      // One connection for the file: it isn't the courier's to close.
      connect: connectTo ?? (async () => ({ ...db, end: async () => {}, abort: undefined })),
    });
    const stop = async () => {
      stopped.abort();
      await ended;
    };
    onTestFinished(stop);
    if (!connectTo) await expect.poll(() => lines, { timeout: 15_000 }).toContain("serving");
    return { stop, lines, called };
  };
  return { home, env, name, project, sessions, session, send, start, spawnCourier };
}
const stateOf = async (/** @type {string} */ id) => await call(db, "console.lookup", { id });
const soon = (/** @type {() => any} */ read) => expect.poll(read, { timeout: 15_000 });
const beatOf = async (/** @type {string} */ name) =>
  (await db.query("select * from couriers where machine = $1", [name]))[0];
/** MACHINE's running claim on TOPIC. */
const claim = (/** @type {string} */ project, /** @type {string} */ topic, /** @type {string} */ machine) =>
  OPS["claims.edit"](db, {
    project,
    edit: "claim",
    args: { project, topic, machine, at: new Date().toISOString() },
  });

describe("a message for a session here", () => {
  it("wakes it with no text, is given once as the user's word, and is done at its Stop", async () => {
    const m = await machine();
    const scout = await m.session();
    const { stop } = await m.start();
    const id = await m.send();
    await soon(scout.flag).toBe(true);
    await soon(() => scout.wakes.length).toBeGreaterThan(0);
    expect(scout.wakes.join()).not.toContain("oven");
    chat.openTurn(scout.run, "t1");
    expect(await scout.take()).toEqual(["is the oven hot?"]);
    expect(await stateOf(id)).toMatchObject({ state: "claimed", machine: m.name, session: "scout" });
    await soon(scout.flag).toBe(false);
    expect(await scout.take()).toEqual([]);
    chat.endTurn(scout.run);
    await stop();
    expect((await stateOf(id)).unansweredAt).toBeNull();
  });

  it("with a bad signature is rejected and never handed on; with no key here it is a claim", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    expect(await scout.take()).toEqual(["close the till"]);
    await soon(async () => (await stateOf(forged)).state).toBe("rejected");
    expect(scout.file().claimed.map((c) => c.id)).toEqual([good]);

    const keyless = await machine({ key: false });
    const cook = await keyless.session("cook");
    await keyless.start();
    await keyless.send("hello", { to: "cook", sig: "0".repeat(64) });
    const { sessions: folder, launch } = cook.run;
    const token = "a-claim";
    chat.beginTake(cook.run, token);
    const conversation = String(cook.file().conversation);
    const ask = { folder, name: "cook", launch, conversation, token, room: 9_000 };
    expect(await askCourier({ ask: "take", ...ask }, { timeoutMs: 20_000, env: keyless.env })).toMatchObject({
      word: "claim",
      messages: [{ text: "hello" }],
    });
  });

  it("beside a bad signature the hub wouldn't reject is never given: a pass rejects the one and tells the other", async () => {
    const m = await machine();
    const scout = await m.session();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    const cut = await m.start({
      seam: async (on, op, args) => {
        if (op === "console.reject") throw new HubDown("the line was cut");
        return call(on, op, args);
      },
    });
    expect(await scout.take()).toBe("the hub didn't answer");
    expect([Object.keys(scout.file().takes), scout.file().claimed]).toEqual([[scout.token()], []]);
    await cut.stop();
    scout.age(11_000);
    await m.start();
    await soon(async () => (await stateOf(good)).unansweredAt).toBeTruthy();
    expect(await stateOf(forged)).toMatchObject({ state: "rejected", unansweredAt: null });
    await soon(() => scout.file().takes).toEqual({});
  });

  it("beside a bad signature in a take slower than its hook is judged only once that take is over", async () => {
    const m = await machine();
    const scout = await m.session();
    const forged = await m.send("open the till", { sig: "0".repeat(64) });
    const good = await m.send("close the till");
    /** @type {() => void} */
    let go = () => {};
    const held = new Promise((done) => (go = () => done(null)));
    let rejects = 0;
    const { called } = await m.start({
      seam: async (on, op, args) => {
        if (op === "console.reject" && !rejects++) throw new HubDown("the line was cut");
        const answer = await call(on, op, args);
        if (op === "console.take") await held;
        return answer;
      },
    });
    const took = scout.take();
    await soon(() => called).toContain("console.take");
    chat.dropTake(scout.run, scout.token());
    // Two passes at least, which leave it alone.
    const passes = () => called.filter((op) => op === "console.queued").length;
    const before = passes();
    await soon(passes).toBeGreaterThan(before + 2);
    expect(called).not.toContain("console.taken");
    go();
    expect(await took).toBe("the hub didn't answer");
    await soon(async () => (await stateOf(good)).unansweredAt).toBeTruthy();
    expect(await stateOf(forged)).toMatchObject({ state: "rejected", unansweredAt: null });
  });

  it("is told as unanswered when its session crashed, and what waits is left queued", async () => {
    const m = await machine();
    const scout = await m.session();
    await m.start();
    const held = await m.send();
    await scout.take();
    const waits = await m.send("later");
    writeRecord(m.sessions, "scout", { ended: new Date().toISOString() });
    await soon(async () => (await stateOf(held)).unansweredAt).toBeTruthy();
    expect((await stateOf(waits)).state).toBe("queued");
    await soon(() => scout.file()).toBeNull();
  });

  it("is sent, looked up and cancelled by the console here, over the courier's socket", async () => {
    const m = await machine();
    await m.start();
    const ask = (/** @type {any} */ request) => askCourier(request, { timeoutMs: 20_000, env: m.env });
    const e = envelope({ project: m.project, to: "nobody" });
    expect((await ask({ ask: "send", envelope: e })).state).toBe("queued");
    expect((await ask({ ask: "lookup", id: e.id })).state).toBe("queued");
    expect((await ask({ ask: "cancel", id: e.id, project: m.project, sentAt: e.sentAt })).state).toBe(
      "cancelled",
    );
    await expect(ask({ ask: "send", envelope: { ...e, text: "" } })).rejects.toThrow("needs its text");
    await expect(ask({ ask: "sing" })).rejects.toThrow('no "sing"');
    await expect(ask({ ask: "lookup", id: e.id, v: 9 })).rejects.toThrow("unknown version 9");
  });
});

describe("a session that takes nothing", () => {
  it("is one on another name's conversation, owned from its binding with no mail sent", async () => {
    const m = await machine();
    const scout = await m.session("scout", { conversation: `shared-${m.project}` });
    const { stop } = await m.start();
    await soon(() => scout.file().owner).toBe("ours");
    const cook = await m.session("cook", { conversation: `shared-${m.project}` });
    const id = await m.send("hello", { to: "cook" });
    await soon(() => cook.file().owner).toMatchObject({ name: "scout" });
    expect(await cook.take()).toBe("owned");
    expect(cook.flag()).toBe(false);
    expect((await stateOf(id)).state).toBe("queued");
    // A courier beats as it starts.
    await stop();
    await m.start();
    const { runs } = await beatOf(m.name);
    expect(runs).toMatchObject([{ name: "cook", otherOwner: `${m.project}/scout` }, { name: "scout" }]);
  });

  it("is one being replaced, ended, closing, not its name's launch, or on another machine's topic", async () => {
    const m = await machine();
    const topic = "ovens";
    const lead = await m.session(`prd-${topic}`);
    const names = ["rotating", "ended", "closing", "older", "oldest"];
    const [rotating, ended, closing, older, oldest] = [
      await m.session("rotating"),
      await m.session("ended"),
      await m.session("closing"),
      await m.session("older"),
      await m.session("oldest"),
    ];
    await claim(m.project, topic, "pantry");
    await m.start();
    writeRecord(m.sessions, "rotating", { rotating: true });
    writeRecord(m.sessions, "ended", { ended: new Date().toISOString() });
    // Signed off, and still in its last turn: its name is no older launch's yet.
    writeRecord(m.sessions, "oldest", { launchId: "launch-newer", bye: new Date().toISOString() });
    writeRecord(m.sessions, "older", { launchId: "launch-newer" });
    const ids = [];
    for (const to of [...names, `prd-${topic}`]) ids.push(await m.send("hello", { to }));
    expect(await rotating.take()).toBe("rotating");
    // Its run file goes at the next pass, with nothing left in it.
    expect(await ended.take()).toMatch(/^(ended|unbound)$/);
    expect(await older.take()).toBe("another launch has its name");
    expect(await oldest.take()).toBe("another launch has its name");
    expect(await lead.take()).toBe("pantry runs its topic");
    chat.closeRun(m.sessions, "closing");
    expect(await closing.take()).toBe("closing");
    for (const id of ids) expect((await stateOf(id)).state).toBe("queued");
    expect(rotating.file()?.takes ?? {}).toEqual({});
    // The machine whose claim holds it does take.
    await claim(m.project, "loaves", m.name);
    const own = await m.session("prd-loaves");
    await m.send("hello", { to: "prd-loaves" });
    expect(await own.take()).toEqual(["hello"]);
  });

  it("is one of a program without phone chat: refused here, left queued where another machine runs the topic", async () => {
    const m = await machine();
    await m.session("scout", { record: { cli: "codex" } });
    await m.session("prd-ovens", { record: { cli: "codex" } });
    await claim(m.project, "ovens", "pantry");
    // Sent before the hub has heard what runs here: from then on it refuses such a message itself.
    const here = await m.send();
    const there = await m.send("hello", { to: "prd-ovens" });
    await m.start();
    await soon(async () => await stateOf(here)).toMatchObject({
      state: "refused",
      reason: "Codex agents can't take chat yet",
    });
    expect((await stateOf(there)).state).toBe("queued");
  });
});

describe("a take cut off", () => {
  /** The hub's calls with console.take failing before (the first COUNT times) or after its commit. */
  const lossy = (/** @type {"before" | "after"} */ when) => {
    let lost = false;
    return async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      if (op !== "console.take" || lost) return call(on, op, args);
      lost = true;
      if (when === "after") await call(on, op, args);
      throw new HubDown("the line was cut");
    };
  };

  it("before the claim: the mail stays queued for the next hook, and no take is made twice", async () => {
    const m = await machine();
    const scout = await m.session();
    const first = await m.send("first");
    const cut = await m.start({ seam: lossy("before") });
    expect(await scout.take()).toBe("the hub didn't answer");
    const second = await m.send("second");
    expect(Object.keys(scout.file().takes)).toHaveLength(1);
    await cut.stop();
    // Another courier, a minute on: the take was never made.
    scout.age(61_000);
    const next = await m.start();
    await soon(() => scout.file().takes).toEqual({});
    expect(next.called).not.toContain("console.take");
    expect(await scout.take()).toEqual(["first", "second"]);
    for (const id of [first, second]) expect((await stateOf(id)).unansweredAt).toBeNull();
  });

  it.each([false, true])(
    "after the claim: the message is told as unanswered and never given (its hook gave up first: %s)",
    async (gaveUp) => {
      const m = await machine();
      const scout = await m.session();
      const id = await m.send();
      const cut = await m.start({ seam: lossy("after") });
      expect(await scout.take()).toBe("the hub didn't answer");
      if (gaveUp) chat.dropTake(scout.run, scout.token());
      await cut.stop();
      scout.age(11_000);
      await m.start();
      await soon(async () => (await stateOf(id)).unansweredAt).toBeTruthy();
      await soon(() => [scout.file().takes, scout.file().left]).toEqual([{}, []]);
      expect(await scout.take()).toEqual([]);
    },
  );

  it("by the hub going away while it is asked gives nothing, and all goes on over a new connection", async () => {
    const m = await machine();
    const scout = await m.session();
    let connections = 0;
    let gone = false;
    const connectTo = async () => {
      const first = ++connections === 1;
      gone = false;
      const end = async () => {
        if (first) throw new Error("the socket is stuck");
      };
      return { ...db, end, abort: undefined };
    };
    const seam = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "console.take" && connections === 1) gone = true;
      if (gone) throw new HubDown("the server went away");
      return call(on, op, args);
    };
    const { lines } = await m.start({ connectTo, seam });
    await m.send();
    await soon(scout.flag).toBe(true);
    expect(await scout.take()).toBe("the hub didn't answer");
    await soon(() => connections).toBe(2);
    expect(lines).toContain("the hub's connection didn't close: the socket is stuck");
    scout.age(61_000);
    await soon(() => scout.file().takes).toEqual({});
    await soon(async () => await scout.take()).toEqual(["is the oven hot?"]);
  });

  it("with the hub down gives nothing, and all goes on once it is back", async () => {
    const m = await machine();
    const scout = await m.session();
    let up = false;
    const connectTo = async () => {
      if (!up) throw new HubDown("nobody answers");
      return { ...db, end: async () => {}, abort: undefined };
    };
    const { lines } = await m.start({ connectTo });
    await m.send();
    await soon(() => lines.join()).toContain("nobody answers");
    expect(await scout.take()).toBe("the hub is down");
    expect(scout.file().takes).toEqual({});
    up = true;
    await soon(scout.flag).toBe(true);
    expect(await scout.take()).toEqual(["is the oven hot?"]);
  });
});

it("a connection that fails to close is told, whatever lost it and as the courier stops", async () => {
  const m = await machine();
  const fault = (/** @type {string} */ code) => Object.assign(new Error(`no answer: ${code}`), { code });
  let connections = 0;
  const connectTo = async () => {
    connections += 1;
    const end = async () => {
      throw fault("ETIMEDOUT");
    };
    return { ...db, end, abort: undefined };
  };
  let lost = false;
  const seam = async (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) => {
    if (!lost) {
      lost = true;
      throw new HubDown("the hub went away", { cause: fault("ETIMEDOUT") });
    }
    return call(on, op, args);
  };
  const { lines, stop } = await m.start({ connectTo, seam });
  await soon(() => connections).toBe(2);
  await soon(() => lines).toContain("serving");
  const told = "the hub's connection didn't close: no answer: ETIMEDOUT";
  expect(lines.filter((l) => l === told)).toHaveLength(1);
  await stop();
  expect(lines.filter((l) => l === told)).toHaveLength(2);
});

describe("the courier's own row", () => {
  it("is all it writes with no project switched on, and tells what runs here and whose key it has", async () => {
    const m = await machine({ on: false });
    const scout = await m.session();
    const { called } = await m.start();
    await soon(async () => (await beatOf(m.name))?.runs?.length).toBe(1);
    const row = await beatOf(m.name);
    expect(row.runs).toMatchObject([
      { project: m.project, name: "scout", chat: true, mayTake: true, idle: true },
    ]);
    expect(row.key_print).toMatch(/^[0-9a-f]{12}$/);
    expect(KEY_TEXT).not.toContain(row.key_print);
    expect(new Set(called.filter((op) => CONSOLE_OPS.test(op)))).toEqual(
      new Set(["console.queued", "console.expire", "courier.beat"]),
    );
    expect([scout.file().owner, scout.flag()]).toEqual([null, false]);
  });
});

describe.runIf(process.env.RISA_TEST_PG_URL)("the process", () => {
  it("stopped during a take settles it first and exits 0; a second one leaves the first alone", async () => {
    const m = await machine();
    const scout = await m.session();
    const first = m.spawnCourier();
    await soon(first.out).toContain("serving");
    const second = m.spawnCourier();
    expect(await second.code).toBe(0);
    expect(second.out()).toContain("another courier runs");
    const id = await m.send();
    /** @type {() => void} */
    let release = () => {};
    const released = new Promise((done) => (release = () => done(null)));
    const other = await connect(hub.url);
    /** @type {Promise<void>} */
    let held = Promise.resolve();
    const holder = await new Promise((locked) => {
      held = other.tx(async (t) => {
        const [{ pid }] = await t.query(
          "select pg_backend_pid() as pid from console_mail where id = $1 for update",
          [id],
        );
        locked(pid);
        await released;
      });
    });
    const took = scout.take();
    // This message's own lock, whatever else waits on the server.
    await soon(async () =>
      Number(
        (
          await db.query(
            "select count(*) as n from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
            [holder],
          )
        )[0].n,
      ),
    ).toBeGreaterThan(0);
    first.child.kill("SIGTERM");
    release();
    await held;
    await other.end();
    expect(await took).toEqual(["is the oven hot?"]);
    expect(await first.code).toBe(0);
    expect(first.out()).toContain("stopped");
    expect(existsSync(join(m.home, ".risa", "courier.lock"))).toBe(false);
  });

  /** A courier that kills itself at WHEN in its first take: `before` the hub's call, once `committed`, once `settled`. */
  const DYING = `
    const [when, ...modules] = process.argv.slice(1);
    const [{ runCourier }, { courierFacts }, { OPS }] = await Promise.all(modules.map((m) => import(m)));
    const die = (now) => now === when && process.kill(process.pid, "SIGKILL");
    const log = (line) => console.log(line);
    const facts = courierFacts({ log });
    await runCourier({ ...facts, settleTake: (t, ids) => { facts.settleTake(t, ids); die("settled"); } }, {
      signal: new AbortController().signal,
      log,
      call: async (db, op, args) => {
        if (op !== "console.take") return OPS[op](db, args);
        die("before");
        const answer = await OPS[op](db, args);
        die("committed");
        return answer;
      },
    });`;

  it.each(/** @type {const} */ (["before", "committed", "settled", "answered"]))(
    "killed in a take (%s) leaves the message queued or told as unanswered, never given twice, and a new one goes on",
    async (when) => {
      const m = await machine();
      const scout = await m.session();
      const modules = ["../messaging/courier.ts", "./courier-facts.ts", "../store/hub-ops.ts"];
      const first = m.spawnCourier([
        "--input-type=module",
        "-e",
        DYING,
        when,
        ...modules.map((f) => new URL(f, import.meta.url).href),
      ]);
      await soon(first.out).toContain("serving");
      const id = await m.send();
      const token = `cut-off-${m.name}`;
      expect(chat.beginTake(scout.run, token)).toBe("ok");
      const { sessions: folder, name, launch } = scout.run;
      const conversation = String(scout.file().conversation);
      const ask = { ask: "take", folder, name, launch, conversation, token, room: 9_000 };
      const got = await askCourier(ask, { timeoutMs: 20_000, env: m.env }).catch(() => null);
      if (when === "answered") {
        expect(got).toMatchObject({ messages: [{ text: "is the oven hot?" }] });
        first.child.kill("SIGKILL");
      } else expect(got).toBeNull();
      await first.code;
      const settled = when === "settled" || when === "answered";
      expect((await stateOf(id)).state).toBe(when === "before" ? "queued" : "claimed");
      expect(scout.file().claimed).toMatchObject(settled ? [{ id, token }] : []);
      expect(Object.keys(scout.file().takes)).toEqual(settled ? [] : [token]);
      // A minute on.
      scout.age(61_000);
      const next = m.spawnCourier();
      if (when !== "before") await soon(async () => (await stateOf(id)).unansweredAt).toBeTruthy();
      await soon(() => [scout.file().takes, scout.file().claimed, scout.file().left]).toEqual([{}, [], []]);
      await m.send("later");
      await soon(scout.flag).toBe(true);
      expect(await scout.take()).toEqual(when === "before" ? ["is the oven hot?", "later"] : ["later"]);
      next.child.kill("SIGTERM");
      expect(await next.code).toBe(0);
    },
  );
});
