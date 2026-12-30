// The tick's one hub connection (tick-hub.ts, RISA-5272), against the server's own list of connections: needs
// the test Postgres (RISA_TEST_PG_URL), as a `pglite:` hub's is never kept. Names are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeBackends, hubBackends } from "../test-support/hub-backends.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { connect } from "./hub-db.ts";
import { heldHub } from "./hub-worker.ts";
import { IDLE_MS, heldOrOwn, hubCallNow, withHeldHub } from "./tick-hub.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";

describe.skipIf(!SERVER)("a tick's hub calls", { timeout: scaledWait(60_000) }, () => {
  /** @type {string} */ let root;
  /** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
  beforeAll(async () => {
    root = tempDir("tick-hub-");
    hub = await freshHub(join(root, "hub"));
  }, scaledWait(120_000));
  afterAll(async () => {
    await hub?.drop();
    removeTemp(root);
  });

  const pids = (/** @type {number} */ most) => hubBackends(hub.url, most);
  const call = (/** @type {{ timeoutMs?: number }} */ opts = {}) =>
    hubCallNow(
      "backlog.state",
      { project: "orchard" },
      { env: { ...process.env, RISA_HUB_URL: hub.url }, ...opts },
    );
  const NONE = { rows: false, live: false, rev: null };

  it("share one connection, closed as the tick ends or throws", () => {
    /** @type {unknown[][]} */ const seen = [];
    withHeldHub(heldHub, () => {
      expect(call()).toEqual(NONE);
      seen.push(pids(1));
      withHeldHub(heldHub, () => expect(call()).toEqual(NONE));
      // What holds a hub for itself holds the tick's, its drop left to the tick.
      heldOrOwn(heldHub).drop();
      seen.push(pids(1));
    });
    expect(seen[0]).toHaveLength(1);
    expect(seen[1]).toEqual(seen[0]);
    expect(pids(0)).toEqual([]);
    expect(() =>
      withHeldHub(heldHub, () => {
        call();
        throw new Error("the tick failed");
      }),
    ).toThrow("the tick failed");
    expect(pids(0)).toEqual([]);
    // Outside one, a child of its own answers and leaves none.
    expect(call()).toEqual(NONE);
    expect(pids(0)).toEqual([]);
  });

  it("one the server closed between two calls isn't the hub down: the next call answers", () => {
    withHeldHub(heldHub, () => {
      call();
      const [pid] = pids(1);
      closeBackends(hub.url);
      expect(call()).toEqual(NONE);
      expect(pids(1)).not.toContain(pid);
      expect(pids(1)).toHaveLength(1);
    });
  });

  it("each call keeps its own time limit, and the one after it answers", async () => {
    const holder = await connect(hub.url);
    /** @type {() => void} */ let release = () => {};
    const released = new Promise((done) => (release = () => done(undefined)));
    /** @type {Promise<void> | undefined} */ let tx;
    await new Promise((locked) => {
      tx = holder.tx(async (t) => {
        await t.exec("lock table claims in access exclusive mode");
        locked(undefined);
        await released;
      });
    });
    try {
      withHeldHub(heldHub, () => {
        call();
        const env = { ...process.env, RISA_HUB_URL: hub.url };
        // Its own limit in the words of the failure, not hubCall's 30 s.
        expect(() => hubCallNow("claims.list", null, { env, timeoutMs: 1000 })).toThrow(
          expect.objectContaining({ name: "HubDown", message: expect.stringContaining("over 1 s") }),
        );
        expect(call()).toEqual(NONE);
      });
    } finally {
      release();
      await tx;
      await holder.end();
    }
  });
});

it("a connection unused for a while is made anew before the next call, one in use is kept (RISA-5272)", () => {
  /** @type {string[]} */ const did = [];
  const hold = () => ({
    call: (/** @type {string} */ op) => void did.push(op),
    drop: () => void did.push("drop"),
  });
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    withHeldHub(hold, () => {
      hubCallNow("first");
      now += IDLE_MS - 1;
      hubCallNow("soon");
      now += IDLE_MS;
      heldOrOwn(hold).call("late");
    });
  } finally {
    clock.mockRestore();
  }
  expect(did).toEqual(["first", "soon", "drop", "late", "drop"]);
});

it("a command that waits keeps its hub to its end, and drops it when it fails too (RISA-5671)", async () => {
  /** @type {string[]} */ const did = [];
  const hold = () => ({
    call: (/** @type {string} */ op) => void did.push(op),
    drop: () => void did.push("drop"),
  });
  const waits = (/** @type {string} */ op, /** @type {Error | null} */ fault = null) =>
    withHeldHub(hold, async () => {
      hubCallNow(`${op} before`);
      await new Promise((r) => setTimeout(r, 1));
      hubCallNow(`${op} after`);
      if (fault) throw fault;
      return op;
    });
  expect(await waits("a")).toBe("a");
  await expect(waits("b", new Error("the step failed"))).rejects.toThrow("the step failed");
  expect(did).toEqual(["a before", "a after", "drop", "b before", "b after", "drop"]);
});
