// Session requests on the hub (fleet-state-4, RISA-1532): a hub-backed project's requests
// through loops/sessions/request-store.ts's and request-decision.ts's own exports, on a migrated hub (freshHub) reached
// by the real hub call, the project found from the checkout holding `.loops/.requests` (its
// config's inbox store's marker lists claims). Machines, projects and sessions are fictional.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { applyWatch, cancelRequest, settleRequest } from "./request-decision.ts";
import {
  RequestsDown,
  createRequest,
  markRequest,
  openRequest,
  readAllRequests,
  readRequest,
  readRequests,
  requestHubRetry,
  stampRequest,
  takeUntold,
} from "./request-store.ts";
import { pendingPart } from "./request-text.ts";

/** What a child process calls: the store and the decision. */
const MODULES = ["request-store", "request-decision"].map((m) => new URL(`./${m}.ts`, import.meta.url).href);
const FRONT = new URL("../commands/session-front.ts", import.meta.url).pathname;
const PROJECT = "harbour";
const DAY = 24 * 3600_000;
/** The test Postgres: a race of two processes needs a hub both can open at once (no PGlite folder). */
const SERVER = process.env.RISA_TEST_PG_URL ?? "";

let root = "";
let url = "";
let drop = async () => {};
let main = "";
let dir = "";
let hubEnv = {};
const saved = {};

/** Sets the process's env to KEYS (undefined deletes), remembering the first value of each. */
function setEnv(keys) {
  for (const [k, v] of Object.entries(keys)) {
    if (!(k in saved)) saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
/** Runs FN as MACHINE. */
const as = (machine, fn) => {
  setEnv({ RISA_MACHINE_NAME: machine });
  return fn();
};

/** RUN on the hub, the connection closed after (a PGlite folder takes one opener). */
const onDb = async (run) => {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
};

/** A node child running CODE (an ES module body with `m`, this module) as MACHINE: { status, out }. */
const child = (machine, code) =>
  new Promise((done) => {
    const c = spawnGroup(
      "node",
      [
        "--input-type=module",
        "-e",
        `const [a, b] = await Promise.all(${JSON.stringify(MODULES)}.map((f) => import(f))); const m = { ...a, ...b };\n${code}`,
      ],
      {
        env: { ...process.env, ...hubEnv, RISA_MACHINE_NAME: machine },
        stdio: ["ignore", "pipe", "pipe"],
        limit: 60,
      },
    );
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    c.on("close", (status) => done({ status, out }));
  });

beforeAll(async () => {
  root = tempDir("requests-hub-");
  ({ url, drop } = await freshHub(join(root, "hub")));
  const store = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
  const clones = join(root, "clones");
  storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
    ["README.md"],
    () => ({ "README.md": "the fixture store\n" }),
    "fixture",
    { log: () => {} },
  );
  main = join(root, "main");
  mkdirSync(join(main, ".loops"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(main, "risa.json"),
    JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: store, file: `${PROJECT}.md` } }),
  );
  dir = join(main, ".loops", ".requests");
  hubEnv = { RISA_HUB_URL: url, RISA_INBOX_STORE: clones };
  setEnv({ ...hubEnv, RISA_REQUESTS_DIR: undefined });
});
afterAll(async () => {
  requestHubRetry({});
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await drop();
  removeTemp(root);
});

describe("session requests on the hub", () => {
  it("lists machine A's request on B in full, leaves it out of B's own and B's watch; its brief round-trips", () => {
    const steps = join(root, "steps.md");
    writeFileSync(steps, "Plan edit: tides slice 2 adds: the tide table\n\n1. Read the charts.\n");
    const r = as("mac-a", () =>
      createRequest(dir, { name: "tides", role: "task", model: "sonnet", brief: steps, from: "backlog" }),
    );
    expect(r).toMatchObject({ state: "pending", machine: "mac-a", role: "task", model: "sonnet" });
    const stamped = as("mac-a", () => stampRequest(dir, r.id));
    // That the model was asked for goes with it, though it is the role's usual one.
    expect(stamped.modelAsked).toBe(true);
    expect(readFileSync(stamped.brief, "utf8")).toBe(readFileSync(steps, "utf8"));
    as("mac-a", () => settleRequest(dir, r.id, { state: "opened" }));
    const pending = as("mac-a", () => createRequest(dir, { name: "reefs", role: "task", brief: steps }));
    expect(pending.model).toBe("sonnet");
    expect(as("mac-a", () => readRequests(dir)).find((x) => x.id === pending.id)).not.toHaveProperty(
      "modelAsked",
    );

    as("mac-b", () => {
      const seen = readAllRequests(dir).find((x) => x.id === r.id);
      expect(seen).toMatchObject({
        id: r.id,
        name: "tides",
        session: "task-tides",
        state: "opened",
        machine: "mac-a",
        from: "backlog",
        openingAt: stamped.openingAt,
      });
      expect(readAllRequests(dir).map((x) => x.id)).toContain(pending.id);
      expect(readRequests(dir)).toEqual([]);
      expect(applyWatch(dir, [{ action: "fail", request: seen, why: "no record found" }])).toEqual([]);
    });
    expect(readRequest(dir, r.id)).toMatchObject({ state: "opened", machine: "mac-a" });
    expect(readRequest(dir, r.id).doneAt).toBeTruthy();
    expect(as("mac-a", () => readRequests(dir)).map((x) => x.id)).toEqual([r.id, pending.id]);
    expect(existsSync(dir)).toBe(false);
  });

  it.skipIf(!SERVER)("lets exactly one of two settles at once win, and the row holds its state", async () => {
    const r = as("mac-a", () => createRequest(dir, { name: "squall" }));
    const [opened, cancelled] = await Promise.all([
      child(
        "mac-a",
        `try { m.settleRequest(${JSON.stringify(dir)}, ${JSON.stringify(r.id)}, { state: "opened" }); console.log("won"); }
         catch (e) { console.log(e.requestRefused ? "lost" : "error: " + e.message); }`,
      ),
      child(
        "mac-b",
        `try { m.cancelRequest(${JSON.stringify(dir)}, ${JSON.stringify(r.id)}, "not needed"); console.log("won"); }
         catch (e) { console.log(e.requestRefused ? "lost" : "error: " + e.message); }`,
      ),
    ]);
    const outcomes = [opened.out.trim(), cancelled.out.trim()];
    expect(outcomes.sort()).toEqual(["lost", "won"]);
    expect(readRequest(dir, r.id).state).toBe(opened.out.trim() === "won" ? "opened" : "cancelled");
  });

  it("changes a row only from the state and change time read", async () => {
    const r = as("mac-a", () => createRequest(dir, { name: "gale" }));
    await onDb(async (db) => {
      const [row] = await OPS["requests.list"](db, { project: PROJECT, id: r.id });
      const change = (state) =>
        OPS["requests.change"](db, {
          project: PROJECT,
          id: r.id,
          state: row.state,
          changedAt: row.changedAt,
          record: { ...row.record, state },
        });
      const first = await change("cancelled");
      const second = await change("opened");
      expect(first.won).toBe(true);
      expect(second).toMatchObject({ won: false, row: { state: "cancelled" } });
    });
  });

  it("ends another process's wait on the state this one sets", async () => {
    const r = as("mac-a", () => createRequest(dir, { name: "swell" }));
    const waiting = new Promise((done) => {
      const c = spawnGroup("node", [FRONT, "wait", r.id, "--timeout", "30"], {
        env: { ...process.env, ...hubEnv, RISA_REQUESTS_DIR: dir, RISA_SESSIONS_DIR: join(root, "sessions") },
        stdio: ["ignore", "pipe", "pipe"],
        limit: 60,
      });
      let out = "";
      c.stdout.on("data", (d) => (out += d));
      c.on("close", (status) => done({ status, out }));
    });
    as("mac-b", () => cancelRequest(dir, r.id, "the swell passed"));
    const { status, out } = await waiting;
    expect(status).toBe(1);
    expect(out).toContain("cancelled");
  });

  it("a request asked on A and opened on B is B's from then on, its brief and mark whole (RISA-5728)", () => {
    const brief = join(root, "asked.md");
    writeFileSync(brief, "Read the charts.\n");
    const r = as("mac-a", () =>
      createRequest(dir, {
        ...{ name: "shoals", role: "researcher", from: "backlog", brief },
        ...{ interactive: true, asked: true },
      }),
    );
    expect(r).toMatchObject({ state: "asked", machine: "mac-a" });
    as("mac-b", () => openRequest(dir, r.id));
    const mine = as("mac-b", () => readRequests(dir)).find((x) => x.id === r.id);
    expect(mine).toMatchObject({ state: "pending", interactive: true, from: "backlog", machine: "mac-b" });
    expect(as("mac-a", () => readRequests(dir)).map((x) => x.id)).not.toContain(r.id);
    expect(readFileSync(as("mac-b", () => stampRequest(dir, r.id)).brief, "utf8")).toBe("Read the charts.\n");
    expect(() => as("mac-a", () => openRequest(dir, r.id))).toThrow(/not waiting/);
  });

  it("prunes a row settled over a day ago and keeps a newer one", () => {
    const now = Date.now();
    const old = as("mac-a", () => createRequest(dir, { name: "ebb", now: now - 3 * DAY }));
    as("mac-a", () => settleRequest(dir, old.id, { state: "refused", why: "full", now: now - 2 * DAY }));
    const newer = as("mac-a", () => createRequest(dir, { name: "flood", now: now - 2 * 3600_000 }));
    as("mac-a", () => settleRequest(dir, newer.id, { state: "refused", why: "full", now: now - 3600_000 }));
    as("mac-a", () => createRequest(dir, { name: "neap", now }));
    expect(readRequest(dir, old.id)).toBeNull();
    expect(readRequest(dir, newer.id)).toMatchObject({ state: "refused" });
  });

  it("keeps an outcome its asker was never told of, for one other machine to take and tell (RISA-5963)", () => {
    const now = Date.now();
    const r = as("mac-a", () => createRequest(dir, { name: "seiche", now: now - 3 * DAY }));
    const settled = { state: "refused", why: "full", untold: "refused", now: now - 2 * DAY };
    as("mac-a", () => settleRequest(dir, r.id, settled));
    as("mac-b", () => createRequest(dir, { name: "bore", now }));
    expect(as("mac-b", () => takeUntold(dir, r.id, "opened"))).toBe(false);
    expect(as("mac-b", () => takeUntold(dir, r.id, "refused"))).toBe(true);
    expect(as("mac-b", () => readRequests(dir)).find((x) => x.id === r.id)).toMatchObject({
      untold: "refused",
    });
    // Told of, it is another's no more.
    as("mac-b", () => markRequest(dir, r.id, { untold: undefined }));
    expect(as("mac-c", () => takeUntold(dir, r.id, "refused"))).toBe(false);
  });

  it("throws on an unreachable hub and writes no file", () => {
    setEnv({ RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" });
    requestHubRetry({ delays: [], log: () => {} });
    try {
      expect(() => as("mac-a", () => createRequest(dir, { name: "doldrums" }))).toThrow(RequestsDown);
      expect(() => readRequests(dir)).toThrow(RequestsDown);
      // status says the hub can't be read, never what it says with no requests
      expect(pendingPart(dir)).not.toBe("");
      expect(existsSync(dir)).toBe(false);
    } finally {
      setEnv({ RISA_HUB_URL: url });
      requestHubRetry({});
    }
  });
});
