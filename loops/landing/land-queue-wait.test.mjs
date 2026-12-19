// The landing queue's wait (loops/landing/land-queue-wait.ts) and its command
// (loops/landing/land-queue-cli.ts main) in one process, the queue calls given as the hub's OPS on
// a migrated hub (freshHub on the test Postgres, else an in-memory PGlite), under a clock running SPEED times fast so a lease
// passes in about a second; and the command as child processes on the file seam
// (RISA_LAND_QUEUE_FILE). Projects, branches and machines are fictional.
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { LEASE_MS } from "./land-queue.ts";
import { main } from "./land-queue-cli.ts";
import { QueueDown, commit, enter, hold, leave, place, queueLive } from "./land-queue-wait.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("./land-queue-cli.ts", import.meta.url));
const SPEED = 100;
const LEASE_REAL = LEASE_MS / SPEED;
const POLL = "0.05";
const START = Date.now();
const clock = () => new Date(START + (Date.now() - START) * SPEED).toISOString();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const fakeStore = (files) => ({ read: (f) => files[f] ?? null });
const onHub = fakeStore({ [MARKER_FILE]: markerText(["claims"]) });
const BASE = loadConfig({ path: FIXTURE_CONFIG, env: {} }).config;
const withStore = { ...BASE, inbox: { repo: "/nowhere/store.git" } };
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
  const live = { project: PROJECT, env, call, config: withStore, store: onHub };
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
      hubRoot = tempDir("land-queue-hub-");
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

  it("a leave the hub never answers retries, then names the entry and the command that removes it", async () => {
    let tries = 0;
    const unreachable = () => {
      tries++;
      throw new HubDown(
        "the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer: write CONNECT_TIMEOUT",
      );
    };
    const err = [];
    const code = await main(["leave", "--id", "41"], {
      env,
      call: unreachable,
      config: withStore,
      store: onHub,
      out: () => {},
      err: (l) => err.push(l),
      retry: { sleep: () => {} },
    });
    expect(code).toBe(75);
    expect(tries).toBeGreaterThan(1);
    const said = err.join("\n");
    expect(said).toContain("entry 41");
    expect(said).toContain(`\`node ${CLI} leave --id 41 --project ${PROJECT}\``);
  });

  const connectDown = () =>
    new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer: write CONNECT_TIMEOUT");
  const cli = async (argv, fake) => {
    const out = [];
    const err = [];
    const code = await main(argv, {
      env,
      call: fake,
      config: withStore,
      store: onHub,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      retry: { sleep: () => {} },
    });
    return { code, out, err };
  };

  it("an enter whose renew fails to connect once retries and answers the head (RISA-3413)", async () => {
    let renews = 0;
    const fake = (op, args) => {
      if (op === "landing.list") return [{ branch: "prd/oat" }];
      if (args.edit === "join") return { id: 7, place: 1 };
      if (args.edit === "renew" && ++renews === 1) throw connectDown();
      return { id: 7, place: 0 };
    };
    const r = await cli(["enter", "--branch", "prd/rye"], fake);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["7"]);
    expect(r.err.filter((l) => l.includes("retry 1 of"))).toHaveLength(1);
  });

  it("a commit that fails to connect once retries and is granted (RISA-3413)", async () => {
    let tries = 0;
    const fake = () => {
      if (++tries === 1) throw connectDown();
      return { ok: true };
    };
    expect((await cli(["commit", "--id", "7"], fake)).code).toBe(0);
    expect(tries).toBe(2);
  });

  describe("a commit while the hub is down after a green gate (RISA-4339)", () => {
    /** A commit whose hub ANSWERS by try, under a clock that only its sleeps move. */
    const committing = async (answer) => {
      let t = 0;
      let tries = 0;
      const err = [];
      const code = await main(["commit", "--id", "7"], {
        env: { ...env, RISA_LAND_QUEUE_POLL: "15", RISA_LAND_HUB_WAIT: "10" },
        call: async () => answer(++tries),
        config: withStore,
        store: onHub,
        out: () => {},
        err: (l) => err.push(l),
        retry: { sleep: (ms) => void (t += ms), now: () => t },
      });
      return { code, tries, err, waitedMs: t };
    };

    it("outlasts the short retries and is granted, a line at the wait's start and one at its end", async () => {
      const r = await committing((n) => {
        if (n <= 12) throw connectDown();
        return { id: 7, place: 0 };
      });
      expect(r).toMatchObject({ code: 0, tries: 13 });
      expect(r.err).toHaveLength(2);
    });

    it("is refused when the head was lost meanwhile", async () => {
      const r = await committing((n) => {
        if (n <= 12) throw connectDown();
        return { refused: "entry 7 is no longer in the queue", gone: true };
      });
      expect(r).toMatchObject({ code: 1, tries: 13 });
    });

    it("stops at the bound, not granted", async () => {
      const r = await committing(() => {
        throw connectDown();
      });
      expect(r).toMatchObject({ code: 75, waitedMs: 10 * 60_000 });
    });
  });

  it("an enter over a hub that never connects tries again, then exits 75 (RISA-3413)", async () => {
    let tries = 0;
    const fake = () => {
      tries++;
      throw connectDown();
    };
    expect((await cli(["enter", "--branch", "prd/rye"], fake)).code).toBe(75);
    expect(tries).toBeGreaterThan(1);
  });

  it("fails with the fence's wording on a down hub; not live, answers at once with no call", async () => {
    const down = () => {
      throw new HubDown("the hub at postgres://fleet:***@100.64.0.9/fleet doesn't answer");
    };
    const dead = { ...live, call: down };
    const wording =
      /fixture's landing queue is on the hub, and the hub can't be asked .*: the landing waits for the hub; land again once it answers/;
    await expect(enter({ ...dead, branch: "prd/rye", machine: "galley", log: quiet })).rejects.toThrow(
      QueueDown,
    );
    await expect(enter({ ...dead, branch: "prd/rye", machine: "galley", log: quiet })).rejects.toThrow(
      wording,
    );
    await expect(place({ ...dead, id: 1 })).rejects.toThrow(wording);
    await expect(commit({ ...dead, id: 1 })).rejects.toThrow(wording);
    const err = [];
    let placeTries = 0;
    const code = await main(["place", "--id", "1"], {
      env,
      call: () => {
        placeTries++;
        return down();
      },
      config: withStore,
      store: onHub,
      out: () => {},
      err: (l) => err.push(l),
    });
    expect(code).toBe(75);
    expect(placeTries).toBe(1);
    expect(err.join("\n")).toMatch(wording);

    const never = (op) => {
      throw new Error(`the hub was called: ${op}`);
    };
    const messagesOnly = fakeStore({ [MARKER_FILE]: markerText(["messages"]) });
    expect(queueLive({ config: BASE, store: onHub, env: {} })).toBe(false);
    expect(queueLive({ config: withStore, store: messagesOnly, env: {} })).toBe(false);
    expect(queueLive({ config: withStore, store: onHub, env: {} })).toBe(true);
    for (const [config, store] of [
      [BASE, onHub],
      [withStore, messagesOnly],
    ]) {
      const off = { project: PROJECT, env: {}, call: never, config, store };
      expect(await enter({ ...off, branch: "prd/rye", machine: "galley", log: never })).toEqual({ id: null });
      expect(await place({ ...off, id: 1 })).toBe("head");
      const out = [];
      expect(
        await main(["enter", "--branch", "prd/rye"], {
          env: {},
          call: never,
          config,
          store,
          out: (l) => out.push(l),
          err: () => {},
        }),
      ).toBe(0);
      expect(out).toEqual([]);
    }
  });

  it("lists the entries in order with kind, machine and hot mark; an empty queue; no hub", async () => {
    const run = async (argv, config = withStore, store = onHub) => {
      const out = [];
      const code = await main(argv, { env, call, config, store, out: (l) => out.push(l), err: () => {} });
      return { code, out };
    };
    expect(await run(["list"])).toEqual({
      code: 0,
      out: ["the landing queue is empty (this project lands through it)"],
    });
    const a = await run(["enter", "--branch", "prd/rye"]);
    expect(a.out).toEqual([expect.stringMatching(/^\d+$/)]);
    const ship = { branch: "release/v9.9.9", kind: "ship", machine: "galley", session: "loop-1" };
    await call("landing.edit", { project: PROJECT, edit: "join", args: ship });
    await run(["enter", "--branch", "hotfix/oven", "--hot", "--by", "coordinator"]);
    const { out } = await run(["list"]);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(
      /^0 {2}hotfix\/oven {2}land {2}galley \(loop-1\) {2}hot \(coordinator\) {2}holding \d+ min$/,
    );
    expect(out[1]).toMatch(/^1 {2}prd\/rye {2}land {2}galley \(loop-1\) {2}waiting \d+ min$/);
    expect(out[2]).toMatch(/^2 {2}release\/v9\.9\.9 {2}ship {2}galley/);
    expect(await run(["list"], BASE)).toEqual({ code: 0, out: ["no queue: this project has no hub"] });
    expect(await run(["place", "--id", a.out[0]])).toMatchObject({ code: 1 });
  });
});

describe("the command on the file seam", () => {
  const envFor = (dir, more = {}) => ({
    ...process.env,
    HOME: dir,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: joinPath(dir, "machine.json"),
    RISA_MACHINE_NAME: "galley",
    RISA_LAND_QUEUE_FILE: joinPath(dir, "queue.json"),
    RISA_LAND_QUEUE_POLL: "0.1",
    ...more,
  });
  const sh = (dir, script, env) =>
    runGroup("bash", ["-c", script, "sh", process.execPath, CLI], {
      cwd: dir,
      env,
      encoding: "utf8",
      limit: Math.ceil(scaledWait(60_000) / 1000),
    });

  /** Shell: wait, bounded, until COND holds; else end and reap the waiter $p and fail, saying what FILES held. */
  const waitUntil = (cond, what, files) => {
    const bound = Math.ceil(scaledWait(15_000) / 1000);
    return `end=$((SECONDS + ${bound}))
until ${cond}; do
  if ((SECONDS >= end)); then
    kill $p
    wait $p
    echo "no ${what} within ${bound} s; ${files} held:" >&2
    tail -n +1 ${files} >&2
    exit 6
  fi
  sleep 0.05
done`;
  };

  it("answers two enters in order, the second after the first's leave", () => {
    const dir = testTempDir("land-queue-file-");
    const r = sh(
      dir,
      `a=$("$1" "$2" enter --branch prd/rye 2>/dev/null) || exit 9
"$1" "$2" enter --branch prd/spelt >b.out 2>b.err & p=$!
# Three stamps on the second's entry are its join and two renewals: the first renewal didn't answer it.
stamps=0 last=
waiting() {
  local s
  s=$(grep -A 12 '"branch": "prd/spelt"' queue.json | grep -m 1 '"renewedAt"')
  if [ -n "$s" ] && [ "$s" != "$last" ]; then last=$s stamps=$((stamps + 1)); fi
  ((stamps >= 3)) && grep -q 'prd/spelt joined' b.err
}
${waitUntil("waiting", "second entry joined and waiting", "queue.json b.err")}
echo "a=$a before=$(cat b.out)"
"$1" "$2" leave --id "$a" || exit 8
wait $p || exit 7
echo "after=$(cat b.out)"`,
      envFor(dir),
    );
    expect(r.status, String(r.stderr)).toBe(0);
    const [first, second] = String(r.stdout).trim().split("\n");
    expect(first).toMatch(/^a=1 before=$/);
    expect(second).toBe("after=2");
    expect(readFileSync(joinPath(dir, "b.err"), "utf8")).toMatch(
      /prd\/spelt joined fixture's .*place 1 \(head: prd\/rye\)/,
    );
  });

  it("keeps a head past the cap and notes it in the file", () => {
    const dir = testTempDir("land-queue-file-");
    const r = sh(
      dir,
      `c=$("$1" "$2" enter --branch prd/oats 2>/dev/null) || exit 9
"$1" "$2" enter --branch prd/barley >d.out 2>/dev/null & p=$!
noted() { grep -q 'prd/oats (land) on galley is past the cap as head' queue.json && grep -q '"branch": "prd/barley"' queue.json; }
${waitUntil("noted", "note of the head past the cap", "queue.json")}
kill $p
wait $p
echo "$c $(cat d.out)"`,
      envFor(dir, { RISA_LAND_QUEUE_CAP: "0.03" }),
    );
    expect(r.status, String(r.stderr)).toBe(0);
    expect(String(r.stdout).trim()).toBe("1");
    const state = JSON.parse(readFileSync(joinPath(dir, "queue.json"), "utf8"));
    expect(state.notes[0].text).toMatch(/fixture's prd\/oats \(land\) on galley is past the cap as head/);
    expect(state.entries.map((e) => e.branch)).toEqual(["prd/oats", "prd/barley"]);
  });
});
