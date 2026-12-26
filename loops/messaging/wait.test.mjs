// `risa messages` in a moved checkout (message.ts, direct-messaging-3 slice 8): the project
// mailbox holds `.on-hub`, so a wait goes by the note and asks the hub only for new mail. One
// freshHub serves the file. The waits run in this process on a 20 ms poll, hubCall counted and
// made to fail by the mock below; the test acts on a wait's Nth pass, from its `live` check.
// Neither the waits' calls (heldHub's thread) nor the test's own (hereCall) start a node child
// each: a child per call, with this process blocked on it, timed cases out under load (RISA-4559).
// The race of two waits, and the commands, are children. Projects, machines and sessions are
// fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { formatSent } from "./message-text.ts";
import { heldOf } from "../commands/message-facts.ts";
import { lastWords, noneUnsure } from "./wait-end.ts";
import { waitForMessages } from "./wait.ts";
import { reply } from "../commands/message-send.ts";
import { ON_HUB, backlogMailbox, mailboxDir, sessionMailbox, writeNote } from "./messages.ts";
import { entries, outboxDir } from "./outbox.ts";
import { HubDown } from "../store/hub-db.ts";
import { HUB_STATE, cacheDir } from "../store/live-backend.ts";
import { processOf } from "../shared/processes.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { hereCall } from "../test-support/hub-mailbox-fixture.ts";
import { idleWait } from "../test-support/idle-wait.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const wire = vi.hoisted(() => ({
  /** The mailbox operations called, `<op> <box>`. @type {string[]} */ calls: [],
  /** @type {boolean} */ down: false,
  /** An operation whose answer is lost once it is done, once. @type {string | null} */ lose: null,
  /** What to run as an operation is called, once, its args handed on. @type {Record<string, (args: any, opts: any) => void>} */ on: {},
  /** How often each operation is still to fail with a plain error. @type {Record<string, number>} */ fail: {},
  /** The env of the test's own calls (realCall), neither counted nor faulted. @type {NodeJS.ProcessEnv} */ own: {},
  /** The waits' hub: hubCall's answers from one thread. @type {any} */ held: null,
}));
vi.mock("../store/hub.ts", async (original) => {
  const real = /** @type {typeof import("../store/hub.ts")} */ (await original());
  /** @type {typeof real.hubCall} */
  const hubCall = (op, args, opts) => {
    wire.calls.push(`${op} ${args.box}`);
    const { [op]: act, ...rest } = wire.on;
    wire.on = rest;
    act?.(args, opts);
    if (wire.down) throw new HubDown("the fictional hub doesn't answer");
    if (wire.fail[op]-- > 0) throw new Error("the fictional connection dropped");
    const r = wire.held.call(op, args, opts);
    if (wire.lose !== op) return r;
    wire.lose = null;
    throw new HubDown("the fictional hub went away");
  };
  // A one-shot command's calls (reply's): in this process, faulted the same way.
  /** @type {typeof real.hubCallHere} */
  const hubCallHere = async (op, args, opts) =>
    opts?.env === wire.own ? real.hubCallHere(op, args, opts) : hubCall(op, args, opts);
  return { ...real, hubCall, hubCallHere };
});
const realCall = hereCall(wire.own);
const compileCache = useCompileCache();

const CLI = fileURLToPath(new URL("../commands/message-front.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const CAN_T = /the hub is down.* mail can't be read/;
const FROM = { project: "bakery", machine: "galley", session: "backlog" };
const ANNA = { session: "coordinator", started: "2026-12-01T09:00:00.000Z" };
const NEXT = { session: "coordinator", started: "2026-12-01T10:00:00.000Z" };
const TARTS = { session: "prd-tarts", started: ANNA.started };

/** @type {string} */ let root;
/** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
/** @type {string} */ let project;
/** @type {string} */ let main;
/** @type {string} */ let box;
/** @type {string[]} */ let printed;
/** @type {string[]} */ let warned;
let n = 0;

beforeAll(async () => {
  root = tempDir("messages-wait-hub-");
  hub = await freshHub(join(root, "hub"));
  wire.own.RISA_HUB_URL = hub.url;
  // Imported here: it imports the mocked hub.ts.
  wire.held = (await import("../store/hub-worker.ts")).heldHub();
}, scaledWait(60_000));
afterAll(async () => {
  wire.held?.drop();
  await hub?.drop();
  removeTemp(root);
});
beforeEach(() => {
  project = `pantry-${n++}`;
  main = join(root, project);
  box = mailboxDir(main);
  mkdirSync(box, { recursive: true });
  mkdirSync(join(main, ".loops", ".sessions"));
  writeFileSync(join(box, ON_HUB), JSON.stringify({ v: 1, project, machine: "alpha", at: ANNA.started }));
  writeNote(box, {});
  vi.stubEnv("HOME", join(main, "home"));
  vi.stubEnv("RISA_HUB_URL", hub.url);
  Object.assign(wire, { calls: [], down: false, lose: null, fail: {}, on: {} });
  printed = [];
  warned = [];
  vi.spyOn(console, "log").mockImplementation((l) => void printed.push(String(l)));
  vi.spyOn(console, "error").mockImplementation((l) => void warned.push(String(l)));
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Files a message with TEXT in the mailbox NAME, as a pickup does, the note last. */
async function file(/** @type {string} */ name, /** @type {string} */ text, more = {}) {
  const id = `${project}-${n++}`;
  const sentAt = new Date().toISOString();
  await realCall("messages.sync", { entries: [{ id, from: FROM, to: project, text, sentAt, ...more }] });
  await realCall("mailbox.file", { project, machine: "alpha", entries: [{ id, box: name, verified: true }] });
  await note();
}
const note = async () => writeNote(box, await realCall("mailbox.summary", { project, machine: "alpha" }));
const open = (/** @type {string} */ name) =>
  realCall("mailbox.list", { project, machine: "alpha", box: name });

/**
 * Writes session NAME's record, of KIND, live by isLive: this worker's pid with its own start, as
 * ps reads it. Never `new Date()`: a worker older than isLive's slack (a long vitest run) would
 * read as a reused pid, its session ended (RISA-3964).
 */
function live(/** @type {string} */ name, /** @type {string} */ kind) {
  const started = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
  writeFileSync(
    join(main, ".loops", ".sessions", `${name}.json`),
    JSON.stringify({ kind, pid: process.pid, started }),
  );
}

/** Nothing held. @param {any[]} shown */
const none = (shown) => ({ shown, held: [], until: null });

/** The hub answers again, past the quiet period viaHub recorded. */
const back = () => {
  wire.down = false;
  rmSync(join(cacheDir(), HUB_STATE), { force: true });
};

/**
 * A wait on DIR; STEPS[n] runs before its nth pass (from 1). The passes made while
 * a step's promise is pending aren't counted, so the next step comes after it; a step that fails
 * ends the wait, its error thrown.
 * @param {string} dir @param {Record<number, () => void | Promise<void>>} steps
 * @param {{ who?: any, reads?: () => boolean, own?: string, orphaned?: () => boolean }} [opts]
 */
async function wait(dir, steps, { who = ANNA, reads, own, orphaned } = {}) {
  let pass = 0;
  let pending = false;
  /** @type {unknown[]} */ const failed = [];
  /** @type {Promise<void> | void} */ let step;
  const env = { RISA_MESSAGES_POLL_MS: "20", RISA_SESSIONS_DIR: join(main, ".loops", ".sessions") };
  const how = await waitForMessages({
    dir,
    env,
    held: heldOf(main, env),
    reads,
    own,
    orphaned,
    who,
    self: who.session,
    live: () => {
      if (pending) return true;
      if (failed.length) return false;
      step = steps[++pass]?.();
      if (step) {
        pending = true;
        step = step.catch((e) => void failed.push(e)).finally(() => void (pending = false));
      }
      return true;
    },
  });
  await step;
  if (failed.length) throw failed[0];
  return how;
}

describe("messages --wait in a moved checkout", () => {
  it("lists at its start, then only once the note has new mail: printed once, and no folder made", async () => {
    const dir = sessionMailbox(main, "prd-tarts", {});
    const how = await wait(
      dir,
      {
        4: async () => {
          expect(wire.calls).toEqual(["mailbox.list prd-tarts"]);
          await file("", "for the project");
          await file("prd-tarts", "the tarts are in");
        },
      },
      { who: TARTS },
    );
    expect(how).toBe("taken");
    expect(printed).toEqual([expect.stringMatching(/^m1 {2}bakery.* the tarts are in$/)]);
    expect(wire.calls.slice(1)).toEqual(["mailbox.list prd-tarts", "mailbox.shown prd-tarts"]);
    expect(existsSync(dir)).toBe(false);
  });

  it("shows project mail to each of two sessions, and not again to one shown it", async () => {
    await file("", "flour is here");
    for (const who of [ANNA, NEXT]) expect(await wait(box, {}, { who })).toBe("taken");
    expect(printed).toHaveLength(2);
    await wait(box, { 3: () => file("", "butter too") }, { who: NEXT });
    expect(printed[2]).toMatch(/^m2 .*butter too$/);
  });

  it("isn't ended by an old message's drop notice, which comes with the next mail (RISA-5136)", async () => {
    const drop = (/** @type {string} */ sent) => ({
      from: { ...FROM, session: "risa" },
      inReplyTo: "bakery-1",
      text: `Your message bakery-1 to pantry --to prd-tarts, sent ${sent}, was dropped unread: it has ended`,
    });
    const text = (/** @type {number} */ hours) => drop(new Date(Date.now() - hours * 3600_000).toISOString());
    const old = text(30);
    await wait(box, { 2: () => file("", old.text, old), 5: () => file("", "flour is here") });
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/was dropped unread[\s\S]*flour is here/);
    const fresh = text(1);
    await wait(box, { 2: () => file("", fresh.text, fresh) });
    expect(printed[1]).toMatch(/was dropped unread/);
  });

  it("takes mail moved in from a file under a number lower than the last it dealt with", async () => {
    const record = { id: "m2", from: FROM, to: project, text: "from a file", sentAt: ANNA.started };
    const entries = [{ id: `${project}-old`, box: "", record }];
    await realCall("mailbox.move", { project, machine: "alpha", floors: { "": 9 }, entries: [] });
    await note();
    const move = async () => {
      await realCall("mailbox.move", { project, machine: "alpha", entries });
      await note();
    };
    await wait(box, { 3: move });
    expect(printed).toEqual([expect.stringMatching(/^m2 .*from a file$/)]);
  });

  it("rides out a hub that is down, saying so once, and prints the mail after", async () => {
    await file("", "late flour");
    wire.down = true;
    await wait(box, { 5: back });
    expect(warned).toEqual([expect.stringMatching(CAN_T)]);
    expect(printed).toEqual([expect.stringMatching(/late flour$/)]);
  });

  it("rides out a hub call that fails with a plain error, its list's or its stamp's, saying so once", async () => {
    await file("", "late flour");
    wire.fail = { "mailbox.list": 1, "mailbox.shown": 3 };
    await wait(box, {});
    expect(warned).toEqual([expect.stringMatching(/mail can't be read.*the fictional connection dropped/)]);
    expect(printed).toEqual([expect.stringMatching(/late flour$/)]);
  });

  it("prints mail whose stamp the hub made though its answer was lost", async () => {
    await file("", "half shown");
    wire.lose = "mailbox.shown";
    await wait(box, { 3: back });
    expect(printed).toEqual([expect.stringMatching(/half shown$/)]);
    expect((await open(""))[0].shown).toBe(1);
  });

  it("ended by a signal while a stamp's answer is lost, prints that mail: no later wait would", async () => {
    await file("prd-tarts", "half shown");
    wire.lose = "mailbox.shown";
    const unsures = noneUnsure();
    const env = { RISA_MESSAGES_POLL_MS: "20" };
    const dir = sessionMailbox(main, TARTS.session, {});
    let pass = 0;
    /** @type {string | null} */ let mail = null;
    const live = () => {
      if (++pass === 2) mail = lastWords("SIGTERM", { session: TARTS.session, again: "" }, unsures).mail;
      return pass < 2;
    };
    await waitForMessages({ dir, env, held: none, who: TARTS, live, unsures });
    expect(mail).toMatch(/half shown$/);
    back();
    expect((await open("prd-tarts"))[0].shownTo).toEqual([TARTS]);
    expect(lastWords("SIGTERM", { session: "", again: "" }, noneUnsure()).mail).toBeNull();
  });

  it("never lists the project's while a coordinator reads it, and takes what it left once it ends", async () => {
    let coordinator = true;
    const own = backlogMailbox(main);
    const who = { session: "backlog", started: ANNA.started };
    const steps = {
      2: () => file("", "for whoever reads"),
      5: () => {
        expect(wire.calls).toEqual(["mailbox.list backlog"]);
        coordinator = false;
      },
    };
    await wait(box, steps, { who, own, reads: () => !coordinator });
    expect(printed).toEqual([expect.stringMatching(/for whoever reads$/)]);
    expect((await open(""))[0].shownTo).toEqual([who]);
  });

  it("looks again at mail it left because another reader came between its list and its stamp", async () => {
    await file("", "left a moment");
    const answers = [true, false];
    await wait(box, {}, { reads: () => answers.shift() ?? true });
    expect(printed).toEqual([expect.stringMatching(/left a moment$/)]);
  });

  it("leaves a report to the tender with no call in between, and takes it once the tender is gone", async () => {
    const sessions = join(main, ".loops", ".sessions");
    for (const name of ["coordinator", "tender"]) live(name, name);
    await file("", "Report (fault) from bakery: the oven hung");
    await wait(box, {
      5: () => {
        expect(wire.calls).toEqual(["mailbox.list "]);
        expect(printed).toEqual([]);
        rmSync(join(sessions, "tender.json"));
      },
    });
    expect(printed).toEqual([expect.stringMatching(/the oven hung$/)]);
  });

  it("takes a held message as its hold ends, long before its next read", async () => {
    await file("", "for the tender a moment");
    const until = Date.now() + 300;
    /** @type {import("./wait.ts").WaitFacts["held"]} */
    const held = (list, now) => (now < until ? { shown: [], held: list, until } : { ...none(list) });
    expect(await waitForMessages({ dir: box, env: { RISA_MESSAGES_POLL_MS: "600000" }, held })).toBe("taken");
    expect(Date.now()).toBeGreaterThanOrEqual(until);
    expect(printed).toEqual([expect.stringMatching(/for the tender a moment$/)]);
  });

  it("whose shell is gone, or whose session has ended, takes nothing", async () => {
    await file("", "for the next wait");
    const facts = { dir: box, env: {}, held: none };
    expect(await waitForMessages({ ...facts, orphaned: () => true, live: () => false })).toBe("orphaned");
    expect(await waitForMessages({ ...facts, live: () => false })).toBe("ended");
    expect(printed).toEqual([]);
    expect((await open(""))[0].deliveredAt).toBeFalsy();
  });

  it("runs its caller's pickup again the seconds later that the last one named", async () => {
    /** @type {number[]} */ const passes = [];
    const pass = async () => {
      passes.push(Date.now());
      if (passes.length === 3) await file("", "picked up");
      return 0.02;
    };
    await waitForMessages({ dir: box, env: { RISA_MESSAGES_POLL_MS: "20" }, held: none, pass });
    expect(passes).toHaveLength(3);
  });

  it("lists again once its session's record names it: mail an earlier session was shown is new to it", async () => {
    await file("", "older mail");
    await realCall("mailbox.shown", {
      project,
      machine: "alpha",
      box: "",
      entries: [{ num: 1, gen: null }],
      who: ANNA,
    });
    let pass = 0;
    const live = Object.assign(() => ++pass > 0, { who: () => (pass > 3 ? NEXT : null) });
    const env = { RISA_MESSAGES_POLL_MS: "20" };
    await waitForMessages({ dir: box, env, held: none, live });
    expect(printed).toEqual([expect.stringMatching(/older mail$/)]);
  });

  it("takes the backlog's own mail, shown and done", async () => {
    const own = backlogMailbox(main);
    const who = { session: "backlog", started: ANNA.started };
    await wait(box, { 3: () => file("backlog", "a word to the backlog") }, { who, own });
    expect(printed).toEqual([expect.stringMatching(/a word to the backlog$/)]);
    expect(await open("backlog")).toEqual([]);
    // Not another reader's: a done mark that failed is said.
    await file("backlog", "a second word");
    wire.fail = { "mailbox.done": 1 };
    await wait(box, {}, { who, own });
    expect(warned).toEqual([expect.stringMatching(/^messages: m2 .*the fictional connection dropped$/)]);
  });

  it("prints the backlog's mail whose stamp's answer was lost, though its hook marked it done since", async () => {
    const own = backlogMailbox(main);
    const who = { session: "backlog", started: ANNA.started };
    await file("backlog", "half shown");
    wire.lose = "mailbox.shown";
    const steps = {
      3: async () => {
        await realCall("mailbox.done", { project, machine: "alpha", box: "backlog", num: 1 });
        back();
      },
    };
    await wait(box, steps, { who, own });
    expect(printed).toEqual([expect.stringMatching(/half shown$/)]);
  });
});

describe("a signal that comes while a wait reads the hub", () => {
  it("is heard before the next read, its stamp lost to another reader and the wait looking again at once (RISA-5401)", async () => {
    await file("", "taken by another");
    /** How many calls were made as it was heard. @type {number[]} */ const heard = [];
    const hear = () => void heard.push(wire.calls.length);
    process.on("SIGUSR2", hear);
    onTestFinished(() => void process.off("SIGUSR2", hear));
    wire.on = {
      "mailbox.list": () => process.kill(process.pid, "SIGUSR2"),
      "mailbox.shown": (args, opts) => wire.held.call("mailbox.shown", args, opts),
    };
    await wait(box, { 4: () => file("", "for this one") }, { who: ANNA });
    expect(wire.calls.slice(0, 3).map((c) => c.split(" ")[0])).toEqual(["mailbox.list", "mailbox.shown", "mailbox.list"]); // prettier-ignore
    expect(heard).toEqual([2]);
  });

  it("nothing comes between the check on its shell and the take: a shell gone meanwhile takes no mail (RISA-3407)", async () => {
    await file("", "for the next session");
    let gone = false;
    // Its shell goes as soon as the event loop turns after the wait began.
    setImmediate(() => void (gone = true));
    expect(await wait(box, {}, { orphaned: () => gone })).toBe("orphaned");
    expect(printed).toEqual([]);
    expect((await open(""))[0]).toMatchObject({ deliveredAt: null });
  });
});

/** The commands' env, as session NAME; the project's config with an inbox store. */
function cliEnv(/** @type {string} */ name) {
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(main, "risa.json");
  const repo = join(main, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", repo]);
  writeFileSync(config, JSON.stringify({ ...fixture, name: project, inbox: { repo } }));
  writeFileSync(join(main, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
  return childEnv({
    PATH: process.env.PATH,
    HOME: join(main, "home"),
    RISA_CONFIG: config,
    RISA_MACHINE_CONFIG: join(main, "machine.json"),
    RISA_MACHINE_NAME: "alpha",
    // One for the file: the hub keeps the first key a machine publishes.
    RISA_MACHINE_KEY: join(root, "alpha.key"),
    RISA_INBOX_STORE: join(main, "clones"),
    RISA_CONSOLE_DIR: join(main, "console"),
    RISA_MESSAGES_WATCH: "off",
    RISA_HUB_URL: hub.url,
    RISA_SESSION_NAME: name,
    ...compileCache(main),
  });
}
const run = (/** @type {any} */ env, /** @type {string[]} */ ...args) =>
  runGroup(process.execPath, [CLI, ...args, "--main", main], { env, encoding: "utf8", limit: 60 });

describe("the commands in a moved checkout", () => {
  it("two waits of one session, woken together, print a message once between them", async () => {
    const env = { ...cliEnv("prd-tarts"), RISA_MESSAGES_POLL_MS: "100" };
    live("prd-tarts", "prd");
    const start = () => {
      const child = spawnGroup(process.execPath, [CLI, "messages", "--wait", "--main", main], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        limit: 60,
      });
      let out = "";
      let err = "";
      child.stdout?.on("data", (d) => void (out += d));
      child.stderr?.on("data", (d) => void (err += d));
      return new Promise((resolve) => child.on("close", (code) => resolve({ code, out, err })));
    };
    const waits = [start(), start()];
    await file("prd-tarts", "first tray");
    await Promise.race(waits);
    // The other has had its turn at the first once it ends on the second.
    await file("prd-tarts", "second tray");
    const ended = await Promise.all(waits);
    // Their stderr first: a hub call that failed under load says so there (RISA-5478).
    expect(ended).toEqual(ended.map(({ out }) => ({ code: 0, out, err: "" })));
    const out = ended.map((e) => e.out).join("");
    expect(out.match(/first tray/g), out).toHaveLength(1);
    expect(out.match(/second tray/g), out).toHaveLength(1);
  });

  it("a wait ended by SIGTERM exits 143 saying so, and the next prints the mail it left", async () => {
    const env = { ...cliEnv("prd-tarts"), RISA_MESSAGES_POLL_MS: "60000" };
    live("prd-tarts", "prd");
    // No folder watch, so the mail wakes nothing; the wait says on fd 3 that no read is due for
    // a minute.
    const preload = join(main, "no-wake.mjs");
    writeFileSync(preload, idleWait(`fs.writeSync(3, "waiting");`));
    const args = [`--import=${pathToFileURL(preload).href}`, CLI, "messages", "--wait", "--main", main];
    const child = spawnGroup(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      limit: 60,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => void (out += d));
    child.stderr?.on("data", (d) => void (err += d));
    const ended = new Promise((resolve) => child.on("close", resolve));
    await Promise.race([ended, new Promise((resolve) => child.stdio[3]?.once("data", resolve))]);
    // The group's watchdog holds fd 3 too: left open, it would keep the child from closing.
    child.stdio[3]?.destroy();
    await file("prd-tarts", "left on the hub");
    child.kill("SIGTERM");
    expect([await ended, out]).toEqual([143, ""]);
    expect(err).toMatch(/^messages: .*SIGTERM at .*session prd-tarts\).*\n$/);
    expect((await open("prd-tarts"))[0].shownTo ?? []).toEqual([]);
    expect(run(env, "messages", "--wait").stdout).toMatch(/left on the hub$/m);
  });

  it("list, mark done and answer an m<N>; with the hub down each exits 1 saying mail can't be read", async () => {
    const env = cliEnv("prd-tarts");
    const signed = { id: "c-7", to: "prd-tarts", sentAt: ANNA.started, sig: "0".repeat(64) };
    const from = { project, machine: "alpha", session: "console" };
    await file("prd-tarts", "a plain word");
    await file("prd-tarts", "a question", { via: "console", console: signed, from });
    for (const args of [
      ["messages"],
      ["messages", "--held"],
      ["messages", "--done", "m1"],
      ["message", "--reply", "m2", "yes"],
    ]) {
      const r = run({ ...env, RISA_HUB_URL: DEAD, HOME: join(main, "elsewhere") }, ...args);
      expect([args, r.status, r.stdout]).toEqual([args, 1, ""]);
      expect(r.stderr.split("\n").filter((l) => CAN_T.test(l))).toHaveLength(1);
      expect(r.stderr).not.toMatch(/\n +at /);
    }
    expect(run(env, "messages").stdout).toMatch(/^m1 .*a plain word\nm2 .*a question/s);
    expect(run(env, "messages", "--done", "m1").stdout).toBe("m1 done\n");
    expect(run(env, "message", "--reply", "m2", "yes").stdout).toMatch(/; m2 done\n$/);
    expect(await open("prd-tarts")).toEqual([]);
    const sent = (await realCall("messages.sent", { project })).rows.map((/** @type {any} */ h) => h.record);
    expect(sent.find((/** @type {any} */ m) => m.to === "console")).toMatchObject({
      text: "yes",
      inReplyTo: "c-7",
    });
  });

  it("a reply whose message the hub goes down on before the done mark says the reply is queued", async () => {
    const env = cliEnv("prd-tarts");
    const signed = { id: "c-8", to: "prd-tarts", sentAt: ANNA.started, sig: "0".repeat(64) };
    const from = { project, machine: "alpha", session: "console" };
    await file("prd-tarts", "a question", { via: "console", console: signed, from });
    wire.lose = "mailbox.done";
    await expect(reply({ main, id: "m1", text: "yes", session: "prd-tarts", env })).rejects.toThrow(
      /is queued .* m1 isn't marked done/,
    );
    expect(entries({ dir: outboxDir(env) }).map((e) => e.text)).toEqual(["yes"]);
  });

  it("--sent says when a session was first shown a message", () => {
    const now = Date.parse(ANNA.started);
    const row = /** @type {any} */ ({ id: "h1", to: "bakery", text: "hi", sentAt: ANNA.started });
    const line = (/** @type {string | null} */ shownAt) =>
      formatSent([{ ...row, state: "delivered", shownAt }], false, now + 600_000);
    expect(line(new Date(now + 300_000).toISOString())).toMatch(/delivered, shown 5 ?m/);
    expect(line(null)).not.toMatch(/shown/);
  });
});
