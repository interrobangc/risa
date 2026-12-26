// A tick's hub calls against a real hub (RISA-5272): the dispatcher runs as its own process, its asks and its
// backlog on the hub, which it reaches only through a proxy that counts the connections. A hub-ops child would open
// one of its own, so one connection is also no child. Needs the test Postgres (a `pglite:` hub has no port to
// proxy). Projects, machines and asks are fictional.
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { moveAsks } from "../attention/asks-import.ts";
import { entries, put } from "../attention/asks-queue.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { connect } from "../store/hub-db.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { OPS } from "../store/hub-ops.ts";
import { storeFor } from "../store/private-store-write.ts";
import { toRows } from "../test-support/backlog-text.ts";
import { hubProxy } from "../test-support/hub-proxy.ts";
import { ROOT, copyBacklog } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { asks, copyHub, env, main, scripts, useDispatchRepo } from "./dispatch-fixture.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const LIMIT_S = Math.ceil(scaledWait(60_000) / 1000);
const PROJECT = "orchard";
const BACKLOG =
  "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n" +
  "| `jam` | hold | — | — | to write |\n\n## Items\n\n### B-1 · feature · Plum jam\n\n- status: triaged\n- prd: jam\n";

describe.skipIf(!SERVER)("a tick on a real hub", () => {
  useDispatchRepo();
  /** @type {string} */ let root;
  /** @type {string} */ let store;
  /** @type {Awaited<ReturnType<typeof freshHub>>} */ let hub;
  /** @type {Awaited<ReturnType<typeof hubProxy>>} */ let proxy;
  /** @type {Record<string, string | undefined>} */ let tickEnv;

  beforeAll(async () => {
    root = tempDir("dispatch-tick-hub-");
    hub = await freshHub(join(root, "hub"));
    proxy = await hubProxy(hub.url);
    // The hub's modules, and the real backlog read over the fixture's stand-in.
    copyHub();
    copyBacklog(main, { cli: false });
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
    cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
    store = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", store], { limit: LIMIT_S });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const config = join(main, "risa.json");
    writeFileSync(
      config,
      JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: store, planning: true } }),
    );
    tickEnv = {
      ...env,
      RISA_CONFIG: config,
      RISA_HUB_URL: proxy.url,
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MACHINE_NAME: "galley",
      RISA_ASKS_DIR: asks,
    };
    // Messages on the hub too: each push to the store then wakes the others through it.
    const marker = {
      [`${PROJECT}/backlog-on-hub.json`]: '{ "v": 1 }\n',
      [MARKER_FILE]: markerText(["messages"]),
    };
    storeFor(store, { env: { ...process.env, RISA_INBOX_STORE: join(root, "seed") } }).writeFiles(
      Object.keys(marker),
      () => marker,
      "seed",
      { log: () => {} },
    );
    const db = await connect(hub.url);
    try {
      await OPS["backlog.import"](db, { project: PROJECT, ...toRows({ backlog: BACKLOG, archive: null }) });
      await OPS["backlog.confirm"](db, { project: PROJECT });
    } finally {
      await db.end();
    }
  }, scaledWait(120_000));
  // Each test's asks folder is new: moved to the hub again.
  beforeEach(() => {
    mkdirSync(asks, { recursive: true });
    const own = { ...process.env, RISA_HUB_URL: hub.url, RISA_CONFIG: tickEnv.RISA_CONFIG };
    expect(moveAsks(asks, { env: own, home: true, jobRelease: () => null })).toMatchObject({ moved: true });
  });
  afterAll(async () => {
    await proxy?.close();
    await hub?.drop();
    removeTemp(root);
  });

  it.each([
    ["with nothing to do", "--once"],
    ["of a dry run", "--dry-run"],
  ])(
    "makes every hub call on one connection: a tick %s",
    async (_what, flag) => {
      const doc = { kind: "report", topic: "dispatch", session: "dispatch", text: "The jam is set." };
      const live = flag === "--once";
      if (live) put(asks, { ...doc, askedAt: new Date().toISOString(), options: [] }, { machine: "galley" });
      const pushes = () => Number(runGroup("git", ["-C", store, "rev-list", "--count", "main"]).stdout);
      const [before, pushed] = [proxy.opened(), pushes()];
      // Not spawnSync: the proxy answers from this process.
      const child = spawnGroup(process.execPath, [scripts("dispatch.mjs"), flag], {
        cwd: main,
        env: tickEnv,
        stdio: ["ignore", "pipe", "pipe"],
        limit: LIMIT_S,
      });
      let out = "";
      for (const s of [child.stdout, child.stderr]) s?.on("data", (d) => void (out += d));
      const code = await new Promise((done) => child.on("close", done));
      expect(code, out).toBe(0);
      expect(out).not.toMatch(/hub is down|HubDown|couldn't gather/);
      // The backlog was read (its held topic is told of), and the queued ask filed.
      expect(out).toContain("jam");
      expect(entries(asks).filter((e) => !e.hubId)).toEqual([]);
      // Only a real tick writes the fleet's digest to the store.
      expect(pushes() > pushed, out).toBe(live);
      expect(proxy.opened() - before, out).toBe(1);
    },
    scaledWait(90_000),
  );
});
