// The message commands hold one hub connection each (RISA-5302, RISA-6081), run as the commands they are: they
// reach the hub only through a proxy that counts connections, and a hub call made outside the held one opens one
// of its own. Needs the test Postgres (a `pglite:` hub has no port to proxy). Projects and machines are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionMailbox } from "../messaging/messages.ts";
import { processOf } from "../shared/processes.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { hubMailbox, listHere, mailboxHub } from "../test-support/hub-mailbox-fixture.ts";
import { hubProxy } from "../test-support/hub-proxy.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const LIMIT = Math.ceil(scaledWait(60_000) / 1000);
const at = (/** @type {string} */ f) => fileURLToPath(new URL(f, import.meta.url));
const SESSION = "prd-tarts";

describe.skipIf(!SERVER)("a message command's hub calls", { timeout: scaledWait(120_000) }, () => {
  /** @type {import("../test-support/hub-mailbox-fixture.ts").MailboxHub} */ let hub;
  /** @type {Awaited<ReturnType<typeof hubProxy>>} */ let proxy;
  /** @type {string} */ let dir;
  /** @type {string} */ let main;
  /** @type {NodeJS.ProcessEnv} */ let env;

  beforeAll(async () => {
    hub = await mailboxHub("held-hub-");
    proxy = await hubProxy(hub.url);
    dir = tempDir("held-hub-studio-");
    main = join(dir, "studio");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const store = join(dir, "store.git");
    const made = runGroup("git", ["init", "-q", "--bare", "-b", "main", store], {
      encoding: "utf8",
      limit: LIMIT,
    });
    expect([made.status, made.stderr]).toEqual([0, ""]);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...fixture, name: "studio", inbox: { repo: store } }),
    );
    const started = new Date(processOf(process.pid)?.startedMs ?? Date.now()).toISOString();
    writeFileSync(
      join(sessions, `${SESSION}.json`),
      JSON.stringify({ kind: "prd", topic: "tarts", pid: process.pid, started }),
    );
    writeFileSync(join(dir, "machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    const moved = hubMailbox(main, { ...hub, project: "studio", machine: "mac-a" });
    env = {
      ...process.env,
      ...moved.env,
      HOME: join(dir, "home"),
      RISA_CONFIG: join(main, "risa.json"),
      RISA_MACHINE_CONFIG: join(dir, "machine.json"),
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(dir, "clones"),
      // An `off` of the machine's would leave the pickup nothing to do.
      RISA_MESSAGES_WATCH: "",
      RISA_MESSAGES_DIR: "",
      RISA_SESSIONS_DIR: "",
      RISA_HUB_URL: proxy.url,
    };
  }, scaledWait(120_000));
  afterAll(async () => {
    await proxy?.close();
    await hub?.drop();
    if (dir) removeTemp(dir);
  });

  /** SCRIPT run with ARGS, INPUT on its stdin: its output, and the connections it opened. Not spawnSync: the proxy answers from this process. */
  const ran = async (/** @type {string} */ script, /** @type {string[]} */ args, input = "") => {
    const before = proxy.opened();
    const child = spawnGroup(process.execPath, [at(script), ...args, "--main", main], {
      cwd: main,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      limit: LIMIT,
    });
    let out = "";
    for (const s of [child.stdout, child.stderr]) s?.on("data", (d) => void (out += d));
    child.stdin?.end(input);
    const code = await new Promise((done) => child.on("close", done));
    expect(code, out).toBe(0);
    return { out, opened: proxy.opened() - before };
  };
  /** A console's message ID to the live session, sent by the command. */
  const send = (/** @type {string} */ id) =>
    ran(
      "./message-front.ts",
      ["message", "--console"],
      JSON.stringify({
        id,
        to: SESSION,
        text: "the tarts are cooling",
        sentAt: "2026-12-01T10:00:00.000Z",
        sig: "ab".repeat(32),
      }),
    );
  const filed = async () =>
    (await listHere(sessionMailbox(main, SESSION, env))).map((m) => m.console?.id).sort();

  it("go over one connection: a console message's send, a pickup's pass and a watcher's every pickup", async () => {
    const sent = await send("c-1");
    expect(sent.opened, sent.out).toBe(1);
    expect(await filed()).toEqual([]);
    const pass = await ran("./message-pickup.ts", ["pass"]);
    expect(await filed(), pass.out).toEqual(["c-1"]);
    expect(pass.opened, pass.out).toBe(1);

    // A proxy of its own: a send's connections, made meanwhile, aren't counted with the watcher's.
    const its = await hubProxy(hub.url);
    const watcher = spawnGroup(process.execPath, [at("./message-pickup.ts"), "watch", "--main", main], {
      cwd: main,
      env: { ...env, RISA_HUB_URL: its.url, RISA_MESSAGES_WATCH_SEC: "0.05" },
      stdio: "ignore",
      limit: LIMIT,
    });
    const ended = new Promise((done) => watcher.on("close", done));
    try {
      for (const id of ["c-2", "c-3"]) {
        await send(id);
        await expect.poll(filed, { timeout: scaledWait(30_000), interval: 100 }).toContain(id);
      }
      // Its listener's two (the client's own, and the one it listens on), and the one all its calls share.
      expect(its.opened()).toBe(3);
    } finally {
      watcher.kill("SIGTERM");
      await ended;
      await its.close();
    }
  });
});
