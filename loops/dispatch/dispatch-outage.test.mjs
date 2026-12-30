// The outage tick (fleet-state-3-2 slice 6, RISA-1406): `tick` in this process over
// dispatch-fixture.mjs's repo, its asks folder marked `.on-hub` and the copy's store calling
// a dead hub (storeHooks.hub), as asks-move-tick.test.mjs sets one up. Nothing starts, plans,
// reopens or asks; the heartbeat, the drain and the resume after a limit go on; the line once
// per outage; the hub back, a full tick. And the queue drain's clock (RISA-1867). One
// hub (freshHub: a test Postgres database, else a `pglite:` folder), reached through hubCall's child. Projects,
// machines and asks are fictional.
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { moveAsks } from "../attention/asks-import.ts";
import { entries, put } from "../attention/asks-queue.ts";
import {
  T0,
  asks,
  calls,
  deadRecord,
  deadHeadless,
  wakeOf,
  wakes,
  dstate,
  env,
  loops,
  main,
  openCalls,
  scripts,
  setRows,
  useDispatchRepo,
  worktree,
  copyHub,
} from "./dispatch-fixture.mjs";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { hubOutage, runLoop } from "./loop.ts";
import { URGENT_TOPIC } from "../scheduling/door.ts";

/** Node's own loader, as the fixture's ok(): Vitest's would transform the copy's six hundred modules first. */
const load = createRequire(import.meta.url);
// The live hub's calls run in this process; a dead one's stay a child.
afterAll(inProcHub());

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
// Each hub call is a child: on the test Postgres a fraction of a second, opening a PGlite folder
// (no test Postgres) about a second, more under load.
// Its slowest case took 21.3 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(80_000);

const root = realpathSync(tempDir("dispatch-outage-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";

let dropHub = async () => {};

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
}, scaledWait(120_000));
afterAll(async () => {
  await dropHub();
  removeTemp(root);
});

useDispatchRepo();

// The hub child in the fixture's copy (hub-ops.ts, with the packages it loads), so the
// drain's `risa ask --report` child meets the dead hub as HubDown and queues.
beforeAll(() => {
  copyHub();
  symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
});

/** A hub call on the live hub. */
const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });
/** A dead hub's call: HubDown. */
const dead = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: DEAD } });
/** The same answer with no child to find it: for the ticks after the first case that meets the dead hub itself. */
const downNow = () => {
  throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { name: "HubDown" });
};
/** A hub on an older schema: HubOld. */
const old = () => {
  throw Object.assign(new Error("the hub's schema is 3, this release needs 4"), { name: "HubOld" });
};

let projects = 0;
let name = "";
/** @type {NodeJS.ProcessEnv} */
let saved = {};
let cwd = "";
const base = () => ({
  RISA_MACHINE_NAME: "galley",
  RISA_MESSAGES_WATCH: "off",
  RISA_ASKS_DIR: asks,
  RISA_HUB_URL: DEAD,
});
beforeEach(() => {
  rmSync(usageDir(), { recursive: true, force: true });
  saved = { ...process.env };
  name = `orchard${++projects}`;
  Object.assign(process.env, env, base());
  cwd = process.cwd();
  process.chdir(main);
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
});
afterEach(async () => {
  load(scripts("attention/asks-store.ts")).storeHooks.hub = undefined;
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** The copy's store calls FN. */
const useHub = async (/** @type {(op: string, args?: any) => any} */ fn) => {
  load(scripts("attention/asks-store.ts")).storeHooks.hub = fn;
};
/** One tick in this process, the hub dead unless EXTRA says; its result. */
const tick = async (/** @type {any} */ opts = {}, /** @type {Record<string, string>} */ extra = {}) => {
  const { pathsOf, tick: run } = load(scripts("dispatch.mjs"));
  const e = { ...env, ...base(), ...extra, RISA_CONFIG: process.env.RISA_CONFIG };
  return run(pathsOf(main, e), { env: e, say: () => {}, releases: () => [], outage: null, ...opts });
};
/** The fixture's asks moved to the live hub from galley, then the hub ANSWERs as a dead one to the copy's store. */
async function markFixture(answer = downNow) {
  mkdirSync(asks, { recursive: true });
  const r = moveAsks(asks, {
    env: { ...process.env, RISA_HUB_URL: hub },
    home: true,
    jobRelease: () => null,
  });
  expect(r).toMatchObject({ moved: true });
  await useHub(answer);
}
const usageDir = () => join(loops, ".usage");
/** A current 5-hour reading at PERCENT, from a session of its own. */
const reading = (/** @type {number} */ percent) => {
  mkdirSync(usageDir(), { recursive: true });
  writeFileSync(
    join(usageDir(), "reader.json"),
    JSON.stringify({
      session: "reader",
      windows: {
        fiveHour: {
          percent,
          at: new Date(T0 * 1000).toISOString(),
          resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
        },
      },
    }),
  );
};
const said = (/** @type {{ lines: string[] }} */ r, /** @type {string} */ line) =>
  r.lines.filter((l) => l === line).length;
const watchOn = { RISA_USAGE_WATCH: "" };

describe("the outage tick", () => {
  it(
    "on a machine with no hub set says so once, naming hub.url, and starts nothing",
    async () => {
      const { NO_HUB_LINE } = load(scripts("dispatch/gather-tick.ts"));
      await markFixture();
      setRows([{ topic: "a", state: "planned" }]);
      expect(NO_HUB_LINE).toContain("hub.url");
      const first = await tick({}, { RISA_HUB_URL: "" });
      expect(first.lines.filter((l) => l === NO_HUB_LINE)).toHaveLength(1);
      expect((await tick({}, { RISA_HUB_URL: "" })).lines).not.toContain(NO_HUB_LINE);
      expect(openCalls()).toEqual([]);
      expect(calls("new")).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "starts, plans, hotfixes, reopens and asks nothing, writes the heartbeat, says its line once; the hub back, a full tick",
    async () => {
      await markFixture(dead);
      worktree("d", "prd/d");
      deadRecord("prd-d", { kind: "prd", topic: "d" });
      setRows([
        { topic: "a", state: "planned" },
        { topic: "p", state: "to-write", waiting: 2 },
        { topic: "d", state: "running" },
        { topic: URGENT_TOPIC, flags: ["standing"], state: "planned", waiting: 1 },
      ]);
      const items = join(root, `items-${name}.json`);
      writeFileSync(
        items,
        JSON.stringify([{ id: "RISA-5", status: "triaged", type: "bug", title: "x", prd: URGENT_TOPIC }]),
      );
      const extra = { STUB_ITEMS: items };
      const { HUB_DOWN_LINE, HUB_OLD_LINE } = load(scripts("dispatch.mjs"));

      const first = await tick({}, extra);
      expect(first.action).toBe("none");
      expect(said(first, HUB_DOWN_LINE)).toBe(1);
      await useHub(downNow);
      expect(openCalls()).toEqual([]);
      expect(calls("new")).toEqual([]);
      expect(calls("prd").filter((c) => c.startsWith("hotfix"))).toEqual([]);
      expect(entries(asks)).toEqual([]);
      expect(call("asks.list", { project: name })).toEqual([]);
      expect(dstate().lastTickAt).toBe(T0 * 1000);
      expect(dstate().hubDown).toBe(true);

      expect(said(await tick({}, extra), HUB_DOWN_LINE)).toBe(0);
      expect(said(await tick({ dryRun: true }, extra), HUB_DOWN_LINE)).toBe(1);
      await useHub(old);
      expect(said(await tick({ dryRun: true }, extra), HUB_OLD_LINE)).toBe(1);
      expect(openCalls()).toEqual([]);
      expect(calls("new")).toEqual([]);

      await useHub(call);
      const back = await tick({}, { ...extra, RISA_HUB_URL: hub });
      expect(back.action).not.toBe("none");
      expect(dstate().hubDown).toBeUndefined();
    },
    CASE_MS,
  );

  it(
    "a session at its limit is still ended, and the drain's report is queued",
    async () => {
      await markFixture();
      reading(99.7);
      const x = spawnGroup("bash", ["-c", "while :; do sleep 0.2; done"]);
      const hand = spawnGroup("bash", ["-c", "while :; do sleep 0.2; done"]);
      mkdirSync(join(loops, ".sessions"), { recursive: true });
      const record = (
        /** @type {string} */ s,
        /** @type {number | undefined} */ pid,
        /** @type {any} */ more,
      ) =>
        writeFileSync(
          join(loops, ".sessions", `${s}.json`),
          JSON.stringify({ pid, started: new Date().toISOString(), ...more }),
        );
      record("prd-x", x.pid, { managed: true, kind: "prd", topic: "x" });
      record("hotfix-h", hand.pid, { managed: false, kind: "hotfix" });
      const r = await tick({}, watchOn);
      expect(r.lines.join("\n")).toMatch(new RegExp(`usage limited: ended prd-x \\(pid ${x.pid}`));
      expect(r.lines.join("\n")).not.toEqual(lineWith(/\breport\b.*\bfailed\b/));
      const queued = entries(asks);
      expect(queued).toHaveLength(1);
      expect(queued[0].doc).toMatchObject({ kind: "report", session: "dispatch-usage" });
      expect(queued[0].hubId).toBeUndefined();
    },
    CASE_MS,
  );

  it(
    "a session due to resume after its limit's reset is resumed",
    async () => {
      await markFixture();
      reading(10);
      worktree("a", "prd/a");
      deadHeadless("prd-a");
      setRows([{ topic: "a", state: "running" }]);
      writeFileSync(
        join(usageDir(), "prd-a.json"),
        JSON.stringify({
          session: "prd-a",
          windows: {},
          stalled: {
            at: new Date((T0 - 7200) * 1000).toISOString(),
            error: "limited",
            resetsAt: new Date((T0 - 60) * 1000).toISOString(),
            pid: 999_999,
          },
        }),
      );
      const r = await tick({}, watchOn);
      expect(r.action).toBe("resume");
      expect(wakes()).toEqual([wakeOf("prd-a")]);
      expect(openCalls()).toEqual([]);
    },
    CASE_MS,
  );
});

describe("the queue drain's clock (RISA-1867)", () => {
  it(
    "with no clock file the drain reads the clock per entry",
    async () => {
      await markFixture();
      await useHub(call);
      const at = new Date(T0 * 1000).toISOString();
      put(asks, { kind: "report", topic: "a", text: "One.", askedAt: at }, { machine: "galley" });
      put(asks, { kind: "report", topic: "a", text: "Two.", askedAt: at }, { machine: "galley" });
      let n = 0;
      const slow = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op !== "asks.create") return call(op, args);
        for (const until = Date.now() + 20; Date.now() < until;);
        return { id: `a${++n}` };
      };
      await tick({ hub: slow }, { RISA_HUB_URL: hub, RISA_CLOCK_FILE: "" });
      const [one, two] = entries(asks);
      expect(two.hubId).toBe("a2");
      expect(Date.parse(two.filedAt) - Date.parse(one.filedAt)).toBeGreaterThanOrEqual(20);
      expect(Math.abs(Date.parse(one.filedAt) - Date.now())).toBeLessThan(60_000);
    },
    CASE_MS,
  );
});

describe("the dispatcher's loop rides out a hub error (RISA-4349)", () => {
  const down = () => Object.assign(new Error("no answer"), { name: "HubDown" });
  const base = { every: 1, started: null, current: () => null };

  it("goes on past two HubDown steps with 5 s then 10 s extra, one line", async () => {
    const said = [];
    const sleeps = [];
    const hub = hubOutage((l) => said.push(l));
    let n = 0;
    await runLoop({
      ...base,
      onError: hub.onError,
      sleep: async (ms) => void sleeps.push(ms),
      step: () => {
        if (++n <= 2) throw down();
        if (n === 3) hub.clear();
        else throw new Error("stop");
      },
    }).catch(() => {});
    expect(n).toBe(4);
    expect(sleeps.slice(0, 4)).toEqual([5000, 1000, 10000, 1000]);
    expect(said).toHaveLength(1);
  });

  it("rejects on a plain Error", async () => {
    const hub = hubOutage(() => {});
    await expect(
      runLoop({
        ...base,
        onError: hub.onError,
        sleep: async () => {},
        step: () => {
          throw new Error("boom");
        },
      }),
    ).rejects.toThrow("boom");
  });
});
