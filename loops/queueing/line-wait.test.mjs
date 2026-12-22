// The landing line's wait (line-wait.ts) in one process, its calls given as the hub's OPS on
// a migrated hub (freshHub on the test Postgres, else an in-memory PGlite), under a clock running SPEED
// times fast so a lease passes in about a second. Landing's own side (its command, the file seam,
// what it hands in) is in loops/landing/land-line.test.mjs. Projects, branches and machines are
// fictional.
import { join as joinPath } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { LEASE_MS } from "./line.ts";
import { QueueDown, commit, enter, hold, leave, list, place } from "./line-wait.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const SPEED = 100;
const LEASE_REAL = LEASE_MS / SPEED;
const POLL = "0.05";
const START = Date.now();
const clock = () => new Date(START + (Date.now() - START) * SPEED).toISOString();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const PROJECT = "fixture";

/** Whether PROMISE has settled. */
const settled = (promise) => {
  const s = { done: false };
  promise.then(
    () => (s.done = true),
    () => (s.done = true),
  );
  return s;
};

describe("the wait on a hub", () => {
  /** @type {any} */
  let db;
  let calls;
  let dropHub = async () => {};
  let hubRoot = "";
  const savedCap = process.env.RISA_LAND_QUEUE_CAP;
  const env = { RISA_LAND_QUEUE_POLL: POLL, RISA_MACHINE_NAME: "galley", RISA_SESSION_NAME: "loop-1" };
  const call = (op, args) => {
    calls.push(op);
    return OPS[op](db, op.startsWith("landing.") ? { ...args, now: clock() } : args);
  };
  const down = (project, e) => `${project} has no answer: ${e.message}`;
  const live = { project: PROJECT, env, call, live: true, down };
  const quiet = () => {};
  const entering = (branch, more = {}) => enter({ ...live, branch, machine: "galley", log: quiet, ...more });
  const rows = async () =>
    (await db.query("select id, branch from landing_queue order by id")).map((r) => ({
      id: Number(r.id),
      branch: r.branch,
    }));

  beforeAll(async () => {
    process.env.RISA_LAND_QUEUE_CAP = "600";
    if (process.env.RISA_TEST_PG_URL) {
      hubRoot = tempDir("line-hub-");
      let url;
      ({ url, drop: dropHub } = await freshHub(joinPath(hubRoot, "hub")));
      db = await connect(url);
    } else {
      db = await connect("pglite:", { cache: true });
      await migrate(db);
    }
  });
  afterAll(async () => {
    if (savedCap === undefined) delete process.env.RISA_LAND_QUEUE_CAP;
    else process.env.RISA_LAND_QUEUE_CAP = savedCap;
    await db?.end();
    await dropHub();
    if (hubRoot) removeTemp(hubRoot);
  });
  beforeEach(async () => {
    calls = [];
    await db.query("delete from landing_queue");
    await db.query("delete from coordinator_notes");
  });

  it("answers a first enter at once and a second only after the first leaves", async () => {
    const a = await entering("prd/rye");
    const second = entering("prd/spelt");
    const s = settled(second);
    await pause(300);
    expect(s.done).toBe(false);
    expect(await leave({ ...live, id: a.id })).toEqual({ ok: true, left: true });
    const b = await second;
    expect(typeof a.id).toBe("number");
    expect(b.id).not.toBe(a.id);
    expect(await rows()).toEqual([{ id: b.id, branch: "prd/spelt" }]);
  });

  it("joins again when its waiting entry is dropped, and answers once head", async () => {
    const a = await entering("prd/rye");
    const lines = [];
    const second = entering("prd/spelt", { log: (l) => lines.push(l) });
    await pause(200);
    const [, first] = await rows();
    await db.query("delete from landing_queue where id = $1", [first.id]);
    await pause(300);
    const [, again] = await rows();
    expect(again.branch).toBe("prd/spelt");
    expect(again.id).toBeGreaterThan(first.id);
    await leave({ ...live, id: a.id });
    expect(await second).toEqual({ id: again.id });
    expect(
      lines.filter((l) => /joined fixture's landing queue at place 1 \(head: prd\/rye\)/.test(l)),
    ).toHaveLength(2);
    expect(lines.at(-1)).toMatch(/prd\/spelt is the head/);
  });

  it("holds while its pid lives, then leaves and ends not gone", async () => {
    const a = await entering("prd/rye");
    const child = runGroup("bash", ["-c", "sleep 60 >/dev/null 2>&1 & echo $!"], { hold: true, limit: 60 });
    const pid = Number(String(child.stdout).trim());
    expect(pid).toBeGreaterThan(0);
    const held = hold({ ...live, id: a.id, pid });
    const s = settled(held);
    await pause(LEASE_REAL + 300);
    expect(s.done).toBe(false);
    expect(await rows()).toEqual([{ id: a.id, branch: "prd/rye" }]);
    child.stopGroup();
    expect(await held).toEqual({ gone: false });
    expect(await rows()).toEqual([]);
  });

  it("keeps a held head passed by a hot entry second, and gives it back the head", async () => {
    const a = await entering("prd/rye");
    const heldA = hold({ ...live, id: a.id, pid: process.pid });
    const h = await entering("hotfix/oven", { hot: true, hotBy: "user" });
    const heldH = hold({ ...live, id: h.id, pid: process.pid });
    expect(await place({ ...live, id: a.id })).toBe("waiting");
    await pause(LEASE_REAL + 300);
    expect((await OPS["landing.list"](db, { project: PROJECT, now: clock() })).map((e) => e.id)).toEqual([
      h.id,
      a.id,
    ]);
    await leave({ ...live, id: h.id });
    expect(await heldH).toEqual({ gone: true });
    expect(await place({ ...live, id: a.id })).toBe("head");
    expect((await commit({ ...live, id: a.id })).ok).toBe(true);
    await leave({ ...live, id: a.id });
    expect(await heldA).toEqual({ gone: true });
  });

  it("ends a hold gone when its row is deleted; place then answers gone", async () => {
    const a = await entering("prd/rye");
    const held = hold({ ...live, id: a.id, pid: process.pid });
    await pause(100);
    await db.query("delete from landing_queue");
    expect(await held).toEqual({ gone: true });
    expect(await place({ ...live, id: a.id })).toBe("gone");
    expect(await commit({ ...live, id: a.id })).toMatchObject({ ok: false, gone: true });
  });

  it("throws QueueDown in its owner's words when the hub can't answer; a hold asks again", async () => {
    let tries = 0;
    const dead = {
      ...live,
      call: () => {
        tries++;
        throw new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer");
      },
    };
    const asked = [enter({ ...dead, branch: "prd/rye", machine: "galley", log: quiet }), list(dead)];
    for (const verb of [place, commit, leave]) asked.push(verb({ ...dead, id: 1 }));
    for (const r of await Promise.allSettled(asked)) {
      expect(r).toMatchObject({ status: "rejected", reason: expect.any(QueueDown) });
      expect(/** @type {any} */ (r).reason.message).toMatch(/^fixture has no answer: the hub at/);
    }
    tries = 0;
    const child = runGroup("bash", ["-c", "sleep 60 >/dev/null 2>&1 & echo $!"], { hold: true, limit: 60 });
    const held = hold({ ...dead, id: 1, pid: Number(String(child.stdout).trim()) });
    await pause(300);
    child.stopGroup();
    expect(await held).toEqual({ gone: false });
    expect(tries).toBeGreaterThan(2);
  });

  it("answers at once, no call made, when there is no line", async () => {
    const never = (op) => {
      throw new Error(`the hub was called: ${op}`);
    };
    const off = { ...live, live: false, call: never };
    expect(await enter({ ...off, branch: "prd/rye", machine: "galley", log: never })).toEqual({ id: null });
    expect(await place({ ...off, id: 1 })).toBe("head");
    expect(await commit({ ...off, id: 1 })).toEqual({ ok: true });
    expect(await list(off)).toEqual([]);
  });
});
