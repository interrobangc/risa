// The dispatcher's hub outage check and the asks queue's drain (fleet-state-3-2 slice 5,
// RISA-1460, RISA-1826), through `tick` in this process over dispatch-fixture.mjs's repo: the
// check's lines (a fake check, or the copy's own with a fake probe), the fixture's own home,
// and a marked checkout's queued asks filed before the gather. One hub (freshHub: a test Postgres
// database, else a `pglite:` folder), reached through hubCall's child; the copy's store calls it through
// storeHooks.hub. Projects, machines and asks are fictional.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { inProcHub } from "../../backlog/test-hub-inproc.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { moveAsks } from "../attention/asks-import.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import {
  T0,
  asks,
  env,
  main,
  openCalls,
  calls,
  root as fixtureRoot,
  scripts,
  setClock,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

/** Node's own loader, as the fixture's ok(): Vitest's would transform the copy's six hundred modules first. */
const load = createRequire(import.meta.url);
// The live hub's calls run in this process; a dead one's stay a child.
afterAll(inProcHub());

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
// Each hub call is a child: on the test Postgres a fraction of a second, opening a PGlite folder
// (no test Postgres) about a second, more under load.
// Its slowest case took 9.9 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(40_000);

const root = realpathSync(tempDir("dispatch-outage-check-"));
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

/** A hub call of the test's own, on the live hub. */
const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hub } });
/** A dead hub's call: HubDown. */
const dead = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: DEAD } });

let projects = 0;
/** The case's environment additions: no hub unless it says, a machine and asks of its own. */
let extraEnv = /** @type {Record<string, string>} */ ({});
/** The hub calls the copy's store made in this case, by op. */
let hubOps = /** @type {string[]} */ ([]);

/** @type {NodeJS.ProcessEnv} */
let saved = {};
let cwd = "";
let name = "";
beforeEach(async () => {
  saved = { ...process.env };
  name = `orchard${++projects}`;
  extraEnv = {
    RISA_HUB_URL: "",
    RISA_MACHINE_NAME: "galley",
    RISA_MESSAGES_WATCH: "off",
    RISA_ASKS_DIR: asks,
  };
  Object.assign(process.env, env, extraEnv);
  cwd = process.cwd();
  process.chdir(main);
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  hubOps = [];
  await useHub(call);
});
afterEach(async () => {
  load(scripts("attention/asks-store.ts")).storeHooks.hub = undefined;
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** The copy's store calls FN, each call's op recorded. */
async function useHub(/** @type {(op: string, args?: any) => any} */ fn) {
  load(scripts("attention/asks-store.ts")).storeHooks.hub = (
    /** @type {string} */ op,
    /** @type {any} */ args,
  ) => {
    hubOps.push(op);
    return fn(op, args);
  };
}

/** The env a tick runs in: the fixture's, with the case's additions and EXTRA. */
const tickEnv = (/** @type {Record<string, string>} */ extra = {}) => ({
  ...env,
  ...extraEnv,
  ...extra,
  RISA_CONFIG: process.env.RISA_CONFIG,
});
/** One tick in this process; its result. */
const tick = async (/** @type {any} */ opts = {}, /** @type {Record<string, string>} */ extra = {}) => {
  const { pathsOf, tick: run } = load(scripts("dispatch.mjs"));
  const e = tickEnv(extra);
  return run(pathsOf(main, e), { env: e, say: () => {}, releases: () => [], ...opts });
};

/** The fixture's asks moved to the live hub from galley: the checkout marked. */
function markFixture() {
  mkdirSync(asks, { recursive: true });
  const r = moveAsks(asks, {
    env: { ...process.env, RISA_HUB_URL: hub },
    home: true,
    jobRelease: () => null,
  });
  expect(r).toMatchObject({ moved: true });
}

/** A question about TOPIC, queued in the fixture's folder (the hub down at its create). */
async function queueQuestion(/** @type {string} */ topic, /** @type {string} */ text) {
  await useHub(dead);
  const { createAsk } = load(scripts("attention/door.ts"));
  const a = createAsk(asks, {
    kind: "question",
    topic,
    session: `prd-${topic}`,
    text,
    options: ["yes", "no"],
    queue: true,
    now: T0 * 1000,
  });
  expect(a).toMatchObject({ queued: true });
  return a.id;
}

describe("the outage check in the tick", () => {
  /** A fake check giving each result of RESULTS in turn, its calls counted. */
  const fake = (/** @type {any[]} */ results) => {
    const f = Object.assign(() => results[f.calls++] ?? { state: null, raised: false, cleared: false }, {
      calls: 0,
    });
    return f;
  };
  const down = { state: { since: "2027-01-15T10:00:00Z", failures: 2 }, raised: true, cleared: false };
  const still = { state: { since: "2027-01-15T10:00:00Z", failures: 3 }, raised: false, cleared: false };
  const back = { state: { failures: 0 }, raised: false, cleared: true };
  const hubLines = (/** @type {{ lines: string[] }} */ r) => r.lines.filter((l) => l.startsWith("hub: "));

  it(
    "the down line once on the raise, the back line on the clear, neither between; an unmarked checkout checks",
    async () => {
      const check = fake([down, still, still, back, { state: null, raised: false, cleared: false }]);
      const said = [];
      for (let i = 0; i < 5; i++) said.push(hubLines(await tick({ outage: check })));
      expect(check.calls).toBe(5);
      expect(said[0]).toHaveLength(1);
      expect(said[0][0]).toContain("2027-01-15T10:00:00Z");
      expect(said[1]).toEqual([]);
      expect(said[2]).toEqual([]);
      expect(said[3]).toHaveLength(1);
      expect(said[3][0]).not.toBe(said[0][0]);
      expect(said[4]).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "a check that throws: one line, and the tick still runs",
    async () => {
      setRows([{ topic: "a", state: "planned" }]);
      const r = await tick({
        outage: () => {
          throw new Error("disk full");
        },
      });
      expect(hubLines(r)).toHaveLength(1);
      expect(hubLines(r)[0]).toContain("disk full");
      expect(calls("new").length + openCalls().length).toBeGreaterThan(0);
    },
    CASE_MS,
  );

  it(
    "a dry run checks nothing and writes no file; a real tick writes it under the fixture's home, never the caller's",
    async () => {
      expect(env.HOME).not.toBe(saved.HOME);
      expect(env.HOME?.startsWith(fixtureRoot)).toBe(true);
      const file = join(fixtureRoot, "home", ".risa", "hub-outage.json");
      await tick({ dryRun: true }, { RISA_HUB_URL: DEAD });
      expect(existsSync(file)).toBe(false);
      await tick({}, { RISA_HUB_URL: DEAD });
      // The copy's hub child isn't in the fixture, so the probe's result is no test's: only
      // where the check wrote, and when.
      expect(JSON.parse(readFileSync(file, "utf8")).lastCheck).toBe(
        new Date(T0 * 1000).toISOString().replace(/\.\d+Z$/, "Z"),
      );
    },
    CASE_MS,
  );
});

describe("the asks queue's drain in the tick", () => {
  it(
    "a marked checkout with the hub up files its queued ask before gathering: the line, and the start held",
    async () => {
      markFixture();
      setRows([{ topic: "a", state: "planned" }]);
      const q = await queueQuestion("a", "Which way for a?");
      await useHub(call);
      hubOps = [];
      const r = await tick({ outage: null }, { RISA_HUB_URL: hub });
      const filed = r.lines.find((l) => l.startsWith("asks: filed "));
      const [row] = call("asks.list", { project: name });
      expect(row.ask).toMatchObject({ topic: "a", text: "Which way for a?" });
      expect(filed).toEqual(lineWith(`${q} as ${row.ask.id}`));
      expect(hubOps.indexOf("asks.create")).toBeLessThan(hubOps.indexOf("asks.list"));
      expect(r.lines.join("\n")).toEqual(lineWith(/\bopen question\b/, row.ask.id));
      expect(calls("new")).toEqual([]);
      expect(openCalls()).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "with the hub dead the drain says nothing and the tick is skipped as today",
    async () => {
      markFixture();
      const q = await queueQuestion("a", "Still there?");
      const { HUB_DOWN_LINE } = load(scripts("dispatch.mjs"));
      const r = await tick({ outage: null }, { RISA_HUB_URL: DEAD });
      expect(r.lines).toEqual([HUB_DOWN_LINE]);
      expect(r.action).toBe("none");
      const { find } = load(scripts("attention/asks-queue.ts"));
      expect(find(asks, q)).not.toHaveProperty("hubId");
    },
    CASE_MS,
  );

  it(
    "an unmarked checkout, and a marked one with nothing queued, make no hub call for the drain",
    async () => {
      // Unmarked, with a queue folder left in it: the files form, no drain.
      const { put } = load(scripts("attention/asks-queue.ts"));
      mkdirSync(asks, { recursive: true });
      const entry = put(asks, { kind: "question", topic: "a", text: "Left here?" }, { machine: "galley" });
      await tick({ outage: null });
      expect(hubOps).toEqual([]);
      const { find } = load(scripts("attention/asks-queue.ts"));
      expect(find(asks, entry.id)).not.toHaveProperty("hubId");

      // Marked, nothing queued (the queue folder emptied): the gather's hub calls only.
      setClock(T0 + 60);
      rmSync(join(asks, ".queue"), { recursive: true, force: true });
      markFixture();
      hubOps = [];
      await tick({ outage: null }, { RISA_HUB_URL: hub });
      expect(hubOps).not.toContain("asks.create");
    },
    CASE_MS,
  );
});
