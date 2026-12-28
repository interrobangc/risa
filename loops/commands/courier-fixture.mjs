// The courier's machine for its tests: its real facts, run files, socket and hub (one for each test file), and the
// session's own hook played by the test. Each machine has a project of its own; the sessions are records of this process.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { KEY_TEXT, envelope } from "../messaging/console-fixture.ts";
import { runCourier } from "../messaging/courier.ts";
import { askCourier } from "../messaging/door.ts";
import * as chat from "../sessions/chat-run.ts";
import { sessionsDirOf, writeRecord } from "../sessions/door.ts";
import { processOf } from "../shared/processes.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { courierFacts } from "./courier-facts.ts";

/** @type {any} */
export let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
export let hub;

/** One hub for the file that asks, in `db` and `hub`. */
export function courierHub() {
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
}

export const PID = process.pid;
export const STARTED = new Date(processOf(PID)?.startedMs ?? 0).toISOString();
/** @type {any} */
export const call = (/** @type {any} */ on, /** @type {string} */ op, /** @type {any} */ args) =>
  OPS[op](on, args);
let n = 0;
let sockets = 0;

/** A machine with one project, switched on, and its console key unless KEY is false. */
export async function machine({ key = true, on = true } = {}) {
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
  const session = async (
    name = "scout",
    {
      record = {},
      conversation = `talk-${project}-${name}`,
      transcript = "",
      launch = `launch-${name}`,
    } = {},
  ) => {
    const run = { sessions, name, launch };
    writeRecord(sessions, name, {
      kind: "side",
      headless: true,
      pid: PID,
      started: STARTED,
      launchId: run.launch,
      sessionId: conversation,
      ...record,
    });
    const socket = join(home, `s${++sockets}.sock`);
    /** @type {string[]} */
    const wakes = [];
    const server = createServer((c) =>
      c.on("data", (d) => wakes.push(JSON.parse(String(d)).message.content)),
    );
    await new Promise((done) => server.listen(socket, () => done(null)));
    onTestFinished(() => void server.close());
    chat.reserveRun(run);
    chat.bindRun(run, { conversation, transcript: transcript || null, socket }, "", {});
    let took = 0;
    return {
      run,
      socket,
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
  const start = async ({
    seam = call,
    passMs = 100,
    beatMs = 20_000,
    connectTo = null,
    now = Date.now,
  } = {}) => {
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
      beatMs,
      now,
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
  return { home, env, name, project, sessions, main, session, send, start, spawnCourier };
}
export const stateOf = async (/** @type {string} */ id) => await call(db, "console.lookup", { id });
export const soon = (/** @type {() => any} */ read) => expect.poll(read, { timeout: 15_000 });
export const beatOf = async (/** @type {string} */ name) =>
  (await db.query("select * from couriers where machine = $1", [name]))[0];
/** MACHINE's running claim on TOPIC. */
export const claim = (
  /** @type {string} */ project,
  /** @type {string} */ topic,
  /** @type {string} */ machine,
) =>
  OPS["claims.edit"](db, {
    project,
    edit: "claim",
    args: { project, topic, machine, at: new Date().toISOString() },
  });
