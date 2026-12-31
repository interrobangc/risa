// A courier's tests' machines: each with a project and a home of its own on the file's one hub, its sessions records
// of this process, a session's own hook and the phone played by the test.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { KEY_TEXT, envelope, pictured, switchOn } from "../messaging/console-fixture.ts";
import { runCourier } from "../messaging/courier.ts";
import { askCourier } from "../messaging/door.ts";
import type { CourierFacts } from "../messaging/door.ts";
import * as chat from "../sessions/chat-run.ts";
import { sessionsDirOf, writeRecord } from "../sessions/door.ts";
import { processOf } from "../shared/processes.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { childEnv } from "./test-env.mjs";
import { freshHub } from "./test-hub.ts";
import { removeTemp, spawnGroup, tempDir, testTempDir } from "./test-temp.mjs";
import { courierFacts } from "../commands/courier-facts.ts";

/** The test file's one hub and a connection to it, there once useCourierHub's beforeAll has run. */
export let db: any;
export let hub: { url: string; drop: () => Promise<void> };

/** One freshHub for the calling test file, dropped at its end. */
export function useCourierHub() {
  let dir = "";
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

const PID = process.pid;
const STARTED = new Date(processOf(PID)?.startedMs ?? 0).toISOString();
export const call = (on: any, op: string, args: any): Promise<any> =>
  (OPS as Record<string, any>)[op](on, args);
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
  if (on) await switchOn(db, project);
  const sessions = sessionsDirOf(main);
  mkdirSync(sessions, { recursive: true });
  /** A live session NAME and its hook's side; `file` is its run file. */
  const session = async (
    name = "scout",
    {
      record = {},
      conversation = `talk-${project}-${name}`,
      transcript = null as string | null,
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
    const wakes: string[] = [];
    const server = createServer((c: any) =>
      c.on("data", (d: any) => wakes.push(JSON.parse(String(d)).message.content)),
    );
    await new Promise((done) => server.listen(socket, () => done(null)));
    onTestFinished(() => void server.close());
    chat.reserveRun(run);
    chat.bindRun(run, { conversation, transcript, socket }, "", {});
    let took = 0;
    return {
      run,
      socket,
      wakes,
      file: () => chat.readRun(run) as chat.RunFile,
      flag: () => existsSync(chat.mailFlag(sessions, name)),
      /** Its takes and claims made MS older. */
      age: (ms: number) => {
        const file = chat.readRun(run) as chat.RunFile;
        for (const one of [...Object.values(file.takes), ...file.claimed]) one.at -= ms;
        writeFileSync(
          join(home, "bakery", ".loops", ".chat", name, `${run.launch}.json`),
          JSON.stringify(file),
        );
      },
      /** Its hook's take, answered within TIMEOUTMS: the texts given, or why none. */
      take: async (over = {}, timeoutMs = 20_000) => {
        const token = `token-${name}-${++took}-${project}`;
        const begun = chat.beginTake(run, token);
        if (begun !== "ok") return begun;
        const { sessions: folder, launch } = run;
        const ask = { folder, name, launch, conversation, token, room: 9_000, ...over };
        const answer = await askCourier({ ask: "take", ...ask }, { timeoutMs, env });
        if ("refused" in answer) return answer.refused;
        chat.gaveTake(run, token);
        return answer.messages.map((m: any) => m.text);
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
  /** A phone's message with FILES as its pictures to NAME, sent by the console here over the courier's socket: its id. */
  const sendPictures = async (files: Parameters<typeof pictured>[0], { to = "scout", ...over } = {}) => {
    const { e, data } = pictured(files, { project, to, ...over });
    const request = { ask: "send" as const, envelope: e, pictures: data };
    expect(await askCourier(request, { timeoutMs: 20_000, env })).toMatchObject({ state: "queued" });
    return e.id;
  };
  /** The courier's own process, or node's on ARGS. */
  const spawnCourier = (args = [join(import.meta.dirname, "../commands/courier.ts"), "run"]) => {
    const child = spawnGroup(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let out = "";
    child.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (out += d));
    const code = new Promise((done) => child.on("close", done));
    return { child, code, out: () => out };
  };
  /** The courier, run here: OPS' calls through SEAM. `stop` waits for its end. */
  const start = async ({
    seam = call,
    passMs = 100,
    connectTo = null,
    beatMs = 20_000,
    now = Date.now,
    tellBad = async () => {},
  }: {
    tellBad?: CourierFacts["tellBad"];
    seam?: typeof call;
    passMs?: number;
    connectTo?: (() => Promise<any>) | null;
    beatMs?: number;
    now?: () => number;
  } = {}) => {
    const stopped = new AbortController();
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    const called: string[] = [];
    const ended = runCourier(
      { ...courierFacts({ env, log }), tellBad },
      {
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
      },
    );
    const stop = async () => {
      stopped.abort();
      await ended;
    };
    onTestFinished(stop);
    if (!connectTo) await expect.poll(() => lines, { timeout: 15_000 }).toContain("serving");
    return { stop, lines, called };
  };
  return { home, env, name, project, sessions, session, send, sendPictures, start, spawnCourier };
}
export const stateOf = async (id: string) => await call(db, "console.lookup", { id });
export const soon = (read: () => any) => expect.poll(read, { timeout: 15_000 });
export const beatOf = async (name: string) =>
  (await db.query("select * from couriers where machine = $1", [name]))[0];
/** MACHINE's running claim on TOPIC. */
export const claim = (project: string, topic: string, machine: string) =>
  OPS["claims.edit"](db, {
    project,
    edit: "claim",
    args: { project, topic, machine, at: new Date().toISOString() },
  });
