// The outage drill (recover-loudly-0 slice 7, RISA-4352): the test hub behind a local TCP
// proxy the test cuts (every connection closed, new ones refused) and restores. Three children
// reach the hub only through it, as on a machine whose network is pulled: a dispatcher
// (`dispatch.mjs --every 1` in dispatch-fixture.mjs's repo, its asks on the hub), an `asks
// --watch` on that asks folder, and a `messages --wait` in a moved checkout of its own. Through
// a drop standing for minutes all three stay alive; once the hub is back a question filed during
// the drop reaches the watch, the dispatcher ticks fully (it starts the topic planned during the
// drop) and a message sent after it ends the wait. Needs the test Postgres (a `pglite:` hub has
// no port to proxy): skipped without RISA_TEST_PG_URL, which CI sets. Projects, machines and
// sessions are fictional.
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAsk } from "../asks/asks.ts";
import { waitedSessionLive } from "../asks/message.ts";
import { moveAsks } from "../asks/asks-import.ts";
import { ON_HUB, mailboxDir, writeNote } from "../asks/messages.ts";
import { HUB_DOWN_LINE } from "../dispatch/tick-steps.ts";
import { asks, env, loops, main, scripts, setRows, useDispatchRepo } from "../dispatch/dispatch-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { processOf } from "../sessions/sessions.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { hubCall } from "./hub.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const ASK_TS = fileURLToPath(new URL("../asks/ask.ts", import.meta.url));
const MESSAGE_TS = fileURLToPath(new URL("../asks/message.ts", import.meta.url));
// The drop, standing for the minutes a pulled network lasts; the children's knobs are shortened.
const DROP_MS = scaledWait(20_000);
const CASE_MS = scaledWait(240_000);
const PROJECT = "orchard";
const PANTRY = "pantry";
const MACHINE = "galley";
const SESSION = "prd-tarts";
const FROM = { project: "bakery", machine: "alpha", session: "backlog" };

/** A TCP proxy to TARGET's server: cut() closes every connection and refuses new ones; restore() accepts again. */
async function proxyTo(/** @type {string} */ target) {
  const to = new URL(target);
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  const server = createServer((client) => {
    const upstream = connect(Number(to.port || 5432), to.hostname);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("error", drop).on("close", drop);
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(port);
  return {
    url: url.toString(),
    cut: () =>
      new Promise((r) => {
        server.close(() => r(undefined));
        for (const s of sockets) s.destroy();
        sockets.clear();
      }),
    restore: () => new Promise((r) => server.listen(port, "127.0.0.1", () => r(undefined))),
    close: () =>
      new Promise((r) => {
        for (const s of sockets) s.destroy();
        if (server.listening) server.close(() => r(undefined));
        else r(undefined);
      }),
  };
}

/** A child in a group of its own, its output gathered; `exit` its code once it ends. */
function start(/** @type {string[]} */ args, /** @type {any} */ opts) {
  const child = spawnGroup(process.execPath, args, {
    ...opts,
    stdio: ["ignore", "pipe", "pipe"],
    limit: Math.ceil(CASE_MS / 1000),
  });
  const p = { child, out: "", err: "", /** @type {number | null} */ code: null, ended: false };
  child.stdout?.on("data", (d) => void (p.out += d));
  child.stderr?.on("data", (d) => void (p.err += d));
  const exit = new Promise((r) =>
    child.on("close", (code) => {
      p.code = code;
      p.ended = true;
      r(code);
    }),
  );
  return Object.assign(p, { exit });
}

/** Resolves once WHAT holds, checked every 100 ms; throws naming WHY after MS. */
async function until(/** @type {() => boolean} */ what, /** @type {string} */ why, ms = scaledWait(60_000)) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting: ${why}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!SERVER)("the outage drill (RISA-4352)", () => {
  useDispatchRepo();
  const root = realpathSync(tempDir("outage-drill-"));
  /** @type {{ url: string, drop: () => Promise<void> }} */
  let hub;
  /** @type {Awaited<ReturnType<typeof proxyTo>>} */
  let proxy;
  beforeAll(async () => {
    hub = await freshHub(join(root, "hub"));
    proxy = await proxyTo(hub.url);
    // The hub child in the fixture's copy (hub-ops.ts, with the packages it loads).
    copyLoops(main, { roots: ["loops/store/hub-ops.ts"] });
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
    // The migrations the hub calls check its schema against.
    cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
  }, scaledWait(120_000));
  afterAll(async () => {
    await proxy?.close();
    await hub?.drop();
    removeTemp(root);
  });

  /** A hub call on the live hub, past the proxy: another machine's, whose network is up. */
  const call = (/** @type {string} */ op, /** @type {any} */ args) =>
    hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub.url } });

  it(
    "a dispatcher, an asks --watch and a messages --wait ride out a dropped hub and carry on once it is back",
    async () => {
      // One machine's home: the children share its hub state, as on a real one.
      const home = join(root, "home");
      mkdirSync(home, { recursive: true });
      const knobs = {
        HOME: home,
        RISA_HUB_URL: proxy.url,
        RISA_MACHINE_NAME: MACHINE,
        RISA_HUB_QUERY_SECS: "3",
        RISA_ASK_POLL: "1",
        RISA_MESSAGES_POLL_MS: "200",
      };

      // The dispatcher's project: its asks moved to the hub.
      writeFileSync(
        join(main, "risa.json"),
        `${JSON.stringify({ ...JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")), name: PROJECT }, null, 2)}\n`,
      );
      mkdirSync(asks, { recursive: true });
      expect(
        moveAsks(asks, {
          env: { ...process.env, RISA_HUB_URL: hub.url },
          home: true,
          jobRelease: () => null,
        }),
      ).toMatchObject({ moved: true });
      const fixtureEnv = {
        ...env,
        ...knobs,
        RISA_CONFIG: join(main, "risa.json"),
        RISA_ASKS_DIR: asks,
        RISA_SESSIONS_DIR: join(loops, ".sessions"),
        RISA_MESSAGES_WATCH: "off",
      };

      // The waiting session's project: a moved checkout, its mailboxes on the hub.
      const pantry = join(root, PANTRY);
      const box = mailboxDir(pantry);
      const sessions = join(pantry, ".loops", ".sessions");
      mkdirSync(box, { recursive: true });
      mkdirSync(sessions, { recursive: true });
      const at = new Date().toISOString();
      writeFileSync(join(box, ON_HUB), JSON.stringify({ v: 1, project: PANTRY, machine: MACHINE, at }));
      writeNote(box, {});
      const store = join(pantry, "store.git");
      runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
      const config = join(pantry, "risa.json");
      const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      writeFileSync(config, JSON.stringify({ ...fixture, name: PANTRY, inbox: { repo: store } }));
      writeFileSync(join(pantry, "machine.json"), JSON.stringify({ repos: [{ path: pantry }] }));
      // The session the wait is for: live, by this worker's pid and its start as ps reads it.
      const started = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
      writeFileSync(
        join(sessions, `${SESSION}.json`),
        JSON.stringify({ kind: "prd", pid: process.pid, started }),
      );
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({ kind: "backlog", pid: process.pid, started }),
      );
      const pantryEnv = childEnv({
        PATH: process.env.PATH,
        ...knobs,
        RISA_CONFIG: config,
        RISA_MACHINE_CONFIG: join(pantry, "machine.json"),
        RISA_MACHINE_KEY: join(root, "galley.key"),
        RISA_INBOX_STORE: join(pantry, "clones"),
        RISA_CONSOLE_DIR: join(pantry, "console"),
        RISA_MESSAGES_WATCH: "off",
        RISA_SESSION_NAME: SESSION,
      });
      /** Files TEXT for the session on the hub, as a pickup does, the note last. */
      let n = 0;
      const send = (/** @type {string} */ text, to = SESSION) => {
        const id = `${PANTRY}-${++n}`;
        call("messages.sync", {
          entries: [{ id, from: FROM, to: PANTRY, text, sentAt: new Date().toISOString() }],
        });
        call("mailbox.file", {
          project: PANTRY,
          machine: MACHINE,
          entries: [{ id, box: to, verified: true }],
        });
        writeNote(box, call("mailbox.summary", { project: PANTRY, machine: MACHINE }));
      };

      const log = () => {
        try {
          return readFileSync(join(loops, ".dispatch.log"), "utf8");
        } catch {
          return "";
        }
      };
      const dispatcher = start([scripts("dispatch.mjs"), "--every", "1"], { cwd: main, env: fixtureEnv });
      const watch = start([ASK_TS, "asks", "--watch"], { cwd: main, env: fixtureEnv });
      const wait = start([MESSAGE_TS, "messages", "--wait", "--main", pantry], {
        cwd: pantry,
        env: pantryEnv,
      });
      /** The backlog session's wait, started during the drop. @type {ReturnType<typeof start>} */
      let late;
      /** @type {Record<string, ReturnType<typeof start>>} */
      const children = { dispatcher, "asks --watch": watch, "messages --wait": wait };
      /** The children that have ended, by name, with their output. */
      const ended = () =>
        Object.entries(children)
          .filter(([, c]) => c.ended)
          .map(([name, c]) => `${name} exited ${c.code}: ${c.err || c.out}`);
      try {
        // Settled: the dispatcher has ticked on the live hub, and the others have had their first reads.
        await until(() => /nothing/.test(log()) || ended().length > 0, "the dispatcher's first tick");
        await sleep(scaledWait(3_000));
        expect(ended()).toEqual([]);
        expect(log()).not.toMatch(/couldn't|hub is down/);

        await proxy.cut();
        // The topic planned during the drop: started only once the hub is back.
        setRows([{ topic: "a", state: "planned" }]);
        // The backlog session's next wait, started during the drop, its own pickup on.
        const backlogEnv = { ...pantryEnv, RISA_SESSION_NAME: "backlog", RISA_MESSAGES_WATCH: "" };
        late = start([MESSAGE_TS, "messages", "--wait", "--main", pantry], { cwd: pantry, env: backlogEnv });
        children["the backlog's wait"] = late;
        await sleep(DROP_MS / 2);
        // A question filed meanwhile from a machine whose network is up.
        vi.stubEnv("RISA_HUB_URL", hub.url);
        const question = createAsk(asks, {
          kind: "question",
          topic: PROJECT,
          text: "Pick the apples now?",
          options: ["yes", "no"],
          session: "prd-orchard",
        });
        vi.unstubAllEnvs();
        await sleep(DROP_MS / 2);
        expect(ended()).toEqual([]);
        expect(log()).not.toMatch(/start a/);

        await proxy.restore();
        // The message sent once the hub is back; all three carry on at once.
        send("the tarts are in");
        send("a word to the backlog", "backlog");
        await Promise.all([
          until(() => watch.ended, "the watch to see the question"),
          until(() => /start a/.test(log()) || dispatcher.ended, "the dispatcher's full tick"),
          until(() => wait.ended, "the wait to take the message"),
          until(() => late.ended, "the backlog's wait to take its message"),
        ]);
        // The question filed during the drop reaches it; the dispatcher's own full tick may file
        // one beside it (the fixture's stub launch fails twice, which asks), printed with it.
        expect([watch.code, watch.out.trim().split(" ")]).toEqual([0, expect.arrayContaining([question.id])]);
        expect(dispatcher.ended).toBe(false);
        expect(
          log()
            .split("\n")
            .filter((l) => l.endsWith(HUB_DOWN_LINE)),
        ).toHaveLength(1);
        expect([wait.code, wait.out]).toEqual([0, expect.stringMatching(/the tarts are in/)]);
        expect([late.code, late.out]).toEqual([0, expect.stringMatching(/a word to the backlog/)]);
        for (const w of [wait, late]) expect(w.err.match(/the hub is down/g)).toHaveLength(1);
      } catch (e) {
        throw new Error(
          `${e instanceof Error ? e.message : e}\nended: ${JSON.stringify(ended())}\nlog:\n${log()}\nwait: ${wait.err}`,
          { cause: e },
        );
      } finally {
        for (const c of Object.values(children)) c.child.stopGroup();
      }
    },
    CASE_MS,
  );
});

// The wait that quit on 2026-12-17 (18:35Z): the coordinator's wait stopped as "ended" while the
// session ran, read live a minute later. Its pid ran; Claude Code's daemon listed no row for it a
// moment, which the shared reader takes for a husk (RISA-3458).
describe("a wait whose session's daemon row flaps (RISA-4352)", () => {
  const started = "2026-12-17T17:10:00.000Z";
  const record = {
    kind: "coordinator",
    pid: 4242,
    started,
    headless: "true",
    bgId: "bg-c1",
    sessionId: "s-c1",
  };
  const running = { state: "running", proc: { pid: 4242, startedMs: Date.parse(started) } };

  it("goes on while the row is gone and the pid runs, and ends once that has held for the grace", () => {
    let rows = /** @type {"gone" | "live"} */ ("gone");
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    const warned = /** @type {string[]} */ ([]);
    const live = /** @type {() => boolean} */ (
      waitedSessionLive(
        "/nowhere",
        {},
        { session: "coordinator", started },
        {
          read: () => record,
          probe: () => /** @type {any} */ (running),
          daemon: () =>
            /** @type {any} */ (rows === "live" ? { state: "live", pid: 4242 } : { state: "gone" }),
          warn: (l) => void warned.push(l),
          now: () => clock,
          huskMs: 60_000,
        },
      )
    );
    expect(live()).toBe(true);
    clock += 50_000;
    expect(live()).toBe(true);
    rows = "live";
    expect(live()).toBe(true);
    // Gone again: the grace starts over, and ends the wait once spent.
    rows = "gone";
    expect(live()).toBe(true);
    clock += 60_000;
    expect(live()).toBe(false);
    expect(warned).toHaveLength(1);
  });
});
