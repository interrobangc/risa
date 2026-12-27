// The hub form of the asks store (fleet-state-3 slice 3): asks folders marked `.on-hub`
// (asks-store.ts ON_HUB) on one hub (freshHub: a test Postgres database or a `pglite:`
// folder), reached through hubCall's child (RISA_HUB_URL), the store and the asks module's
// exports called in process; the working directory and a dead hub in child processes. Each
// hub call is a child process, so the cases are few and share their asks. All projects,
// machines and asks are fictional.
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AskError,
  answerAsk,
  createAsk,
  dismissAsk,
  endReport,
  fallbackPushes,
  getAsk,
  handToCoordinator,
  listAsks,
  relayPlan,
  reportsOf,
  settleDue,
  tidyAsks,
  toPush,
} from "./door.ts";
import { storeFor } from "./asks-store.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import { ON_HUB } from "./asks-store.ts";
import { archiveAsks } from "./tidy.ts";
import { hubCall } from "../store/hub.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { isLateCard } from "../planning/door.ts";
import { whoIsLive } from "../sessions/coordinator-live.ts";

/** SESSIONS as facts are handed in. */
const withLive = (/** @type {any} */ facts) => ({ ...facts, live: whoIsLive(facts.sessions ?? []) });

// Every in-process hub call the store makes by default goes through defaultHub: counted here.
const counted = vi.hoisted(() => ({ calls: /** @type {string[]} */ ([]) }));
vi.mock("../store/live-backend.ts", async (importOriginal) => {
  const real = /** @type {any} */ (await importOriginal());
  return {
    ...real,
    defaultHub: (/** @type {any} */ env) => {
      const hub = real.defaultHub(env);
      return (/** @type {string} */ op, /** @type {any} */ args) => {
        counted.calls.push(op);
        return hub(op, args);
      };
    },
  };
});

const ASKS_MODULE = new URL("./tidy.ts", import.meta.url).href;
const DOOR_MODULE = new URL("./door.ts", import.meta.url).href;
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const MIN = 60_000;
const DAY = 86_400_000;
// Each hub call is a child opening the PGlite folder (about a second, more under load).
// Its slowest case took 17.2 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(60_000);

const root = realpathSync(tempDir("asks-hub-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";
let dropHub = async () => {};

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("RISA_MACHINE_CONFIG", join(root, "home", "machine.json"));
  vi.stubEnv("RISA_HUB_URL", hub);
  vi.stubEnv("RISA_MACHINE_NAME", "galley");
  vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
  // A new PGlite folder takes about 2 s, far more under a loaded check.
});
afterAll(() => dropHub());
afterAll(() => {
  vi.unstubAllEnvs();
  removeTemp(root);
});

/** The env a hub call of the test's own makes. */
const hubEnv = () => ({ ...process.env, RISA_HUB_URL: hub });
/** A hub call of the test's own (not counted). */
const call = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env: hubEnv() });

/**
 * A fixture checkout at root/DIR with a config named NAME (and an inbox store file, which
 * names the project); returns its asks folder, marked for the hub unless MARKED is false.
 */
function checkout(dir, { name = dir, file = null, marked = true } = {}) {
  const main = join(root, dir);
  mkdirSync(join(main, ".loops", ".asks"), { recursive: true });
  const config = {
    ...sample,
    name,
    ...(file ? { inbox: { repo: "git@example.invalid:fleet/inbox.git", file } } : {}),
  };
  writeFileSync(join(main, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  const asks = join(main, ".loops", ".asks");
  if (marked) writeFileSync(join(asks, ON_HUB), "");
  return asks;
}

/** The ask files in an asks folder and its archive. */
const askFiles = (/** @type {string} */ dir) =>
  [dir, join(dir, "archive")].flatMap((d) => {
    try {
      return readdirSync(d).filter((n) => /^a\d+\.json$/.test(n));
    } catch {
      return [];
    }
  });

/** A value with every ask's `machine` dropped (deeply), to set beside the files form's. */
const noMachine = (/** @type {any} */ v) =>
  JSON.parse(JSON.stringify(v, (k, x) => (k === "machine" ? undefined : x)));

/** The same steps on a folder; their results in order. */
function steps(/** @type {string} */ dir) {
  const out = [];
  out.push(
    createAsk(dir, {
      kind: "question",
      topic: "pantry",
      session: "prd-pantry",
      text: "Rye or spelt?",
      options: ["rye", "spelt"],
      recommended: "rye",
      defaults: true,
      waitMin: 1,
      now: T0,
    }),
  );
  out.push(
    createAsk(dir, {
      kind: "question",
      topic: "pantry",
      session: "dispatch-stuck",
      text: "Which oven?",
      options: ["left", "right"],
      for: "tender",
      push: "go-between",
      now: T0,
    }),
  );
  for (const n of [1, 2, 3])
    out.push(createAsk(dir, { kind: "report", topic: "pantry", text: `Shelf ${n} stocked.`, now: T0 + n }));
  out.push(getAsk(dir, "a2"));
  out.push(handToCoordinator(dir, "a2", { now: T0 + MIN }));
  out.push(getAsk(dir, "a2"));
  out.push(answerAsk(dir, "a2", "2", { now: T0 + 2 * MIN }));
  out.push(settleDue(dir, { now: T0 + 3 * MIN }));
  out.push(dismissAsk(dir, "a1", { now: T0 + 4 * MIN }));
  out.push(dismissAsk(dir, "a3", { now: T0 + 4 * MIN }));
  out.push(listAsks(dir, { owed: isLateCard }));
  out.push(archiveAsks(dir, { owed: isLateCard, now: T0 + 3 * DAY }));
  out.push(listAsks(dir, { all: true }));
  out.push(getAsk(dir, "a1"));
  return out;
}

describe("a marked asks folder keeps its asks on the hub", () => {
  it(
    "gives what the files form gives for the same steps, writes no ask file, and lists five asks in one hub call",
    () => {
      const files = checkout("pantry-files", { name: "pantry-files", marked: false });
      const onHub = checkout("pantry-hub", { name: "pantry-hub" });
      const want = steps(files);
      const got = steps(onHub);
      expect(noMachine(got)).toEqual(want);
      expect(got[0].machine).toBe("galley");
      const handed = got[7];
      expect(handed).toMatchObject({ for: "coordinator", handedAt: new Date(T0 + MIN).toISOString() });
      expect(got[9].map((/** @type {any} */ a) => a.id)).toEqual(["a1"]);
      expect(got[13].map((/** @type {any} */ a) => a.id)).toEqual(["a1", "a2", "a3"]);
      expect(got[15]).toMatchObject({ id: "a1", archived: true, machine: "galley" });
      expect(askFiles(onHub)).toEqual([]);
      // An unmarked folder still uses files with a hub configured; its project has no rows.
      expect(askFiles(files).sort()).toEqual(["a1.json", "a2.json", "a3.json", "a4.json", "a5.json"]);
      expect(call("asks.list", { project: "pantry-files", archived: true })).toEqual([]);

      // Five asks, one listed by each step above or created here: one hub call lists them.
      for (const n of [4, 5, 6])
        createAsk(onHub, { kind: "report", topic: "pantry", text: `Bin ${n} full.` });
      counted.calls.length = 0;
      expect(listAsks(onHub, { owed: isLateCard })).toHaveLength(5);
      expect(counted.calls).toEqual(["asks.list"]);

      // One asker's reports, the archive's too, in one narrow call.
      const told = { kind: "report", topic: "pantry", session: "watch-oven", text: "Too hot." };
      const [first, second] = [createAsk(onHub, told), createAsk(onHub, told)];
      dismissAsk(onHub, first.id, { now: T0 });
      call("asks.archive", { project: "pantry-hub", ids: [first.id] });
      expect(endReport(onHub, first.id, { now: T0 })).toBe(true);
      counted.calls.length = 0;
      const mine = reportsOf(onHub, ["watch-oven"]);
      expect(counted.calls).toEqual(["asks.list"]);
      expect(mine.map((a) => [a.id, a.archived, a.ended])).toEqual([
        [first.id, true, true],
        [second.id, undefined, undefined],
      ]);
    },
    CASE_MS,
  );
});

describe("two machines share one project's queue", () => {
  const first = () => checkout("orchard-galley", { name: "orchard-site", file: "orchard.md" });
  const second = () => checkout("orchard-larder", { name: "orchard-site", file: "orchard.md" });

  it(
    "lists, answers and relays another machine's ask, and pushes only its own",
    () => {
      const a = first();
      const b = second();
      vi.stubEnv("RISA_MACHINE_NAME", "galley");
      const q = createAsk(a, {
        kind: "question",
        topic: "orchard",
        session: "prd-orchard",
        text: "Prune now?",
        options: ["yes", "no"],
        push: "go-between",
        now: T0,
      });
      const headless = createAsk(a, {
        kind: "question",
        topic: "orchard",
        session: "prd-orchard-2",
        text: "Graft which row?",
        options: ["east", "west"],
        push: "dispatcher",
        now: T0 + 1,
      });
      // The project is the inbox file's stem, wherever the config's name differs.
      expect(call("asks.get", { project: "orchard", id: q.id })?.machine).toBe("galley");
      expect(toPush(listAsks(a, { owed: isLateCard })).map((x) => x.id)).toEqual([headless.id]);
      // As this machine's own, an ask with no live session record here is an ended asker's.
      expect(
        fallbackPushes(listAsks(a, { owed: isLateCard }), withLive({ sessions: [] }), T0 + MIN).map(
          (x) => x.id,
        ),
      ).toEqual([q.id]);

      vi.stubEnv("RISA_MACHINE_NAME", "larder");
      try {
        const seen = listAsks(b, { owed: isLateCard });
        expect(seen.map((x) => [x.id, x.machine])).toEqual([
          [q.id, "galley"],
          [headless.id, "galley"],
        ]);
        // No session records for it here: its asker reads as live and attended.
        for (const facts of [
          { sessions: [] },
          { sessions: [{ name: "prd-orchard", kind: "prd", live: false }] },
        ]) {
          const plan = relayPlan(seen, withLive(facts), T0 + MIN);
          const relayed = plan.questions.find((x) => x.id === q.id);
          expect(relayed).toBeDefined();
          expect(relayed.reasons).not.toContain("its session has ended");
          expect(fallbackPushes(seen, withLive(facts), T0 + MIN)).toEqual([]);
        }
        expect(toPush(seen)).toEqual([]);
        expect(answerAsk(b, q.id, "1", { now: T0 + 2 * MIN })).toMatchObject({
          answer: "yes",
          machine: "galley",
        });
      } finally {
        vi.stubEnv("RISA_MACHINE_NAME", "galley");
      }
      expect(getAsk(a, q.id)).toMatchObject({
        answer: "yes",
        answeredAt: new Date(T0 + 2 * MIN).toISOString(),
      });
      expect(askFiles(a)).toEqual([]);
      expect(askFiles(b)).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "applies two racing changes in turn, and says busy when the row moves on every try",
    () => {
      const a = first();
      const env = hubEnv();
      const real = (/** @type {string} */ op, /** @type {any} */ args) => hubCall(op, args, { env });
      const { id } = createAsk(a, { kind: "report", topic: "orchard", text: "Ladders out." });
      /** @type {(() => void) | null} */
      let between = null;
      const hooked = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "asks.update" && between) {
          const run = between;
          between = null;
          run();
        }
        return real(op, args);
      };
      const add = (/** @type {string} */ note) => (/** @type {any} */ x) => ({
        ...x,
        notes: [...(x.notes ?? []), note],
      });
      const plain = storeFor(a, { env, hub: real });
      let tries = 0;
      between = () => plain.change(id, add("second"));
      const written = storeFor(a, { env, hub: hooked }).change(id, (x) => (tries++, add("first")(x)), {
        lockWaitMs: 120_000,
      });
      expect(tries).toBe(2);
      expect(written.notes).toEqual(["second", "first"]);
      expect(getAsk(a, id).notes).toEqual(["second", "first"]);

      const moving = (/** @type {string} */ op, /** @type {any} */ args) => {
        if (op === "asks.update") plain.change(id, add("other"));
        return real(op, args);
      };
      expect(() => storeFor(a, { env, hub: moving }).change(id, add("lost"), { lockWaitMs: 1 })).toThrow(
        new AskError(`${id} is busy: another answer or default holds it (try again)`),
      );
      expect(getAsk(a, id).notes).toEqual(["second", "first", "other"]);
    },
    CASE_MS,
  );

  it(
    "expires a landing report filed on one machine from the other's tidy",
    () => {
      const a = first();
      const b = second();
      const r = createAsk(a, {
        kind: "report",
        topic: "orchard",
        session: "prd-orchard",
        text: "Wave 2 landed as c0ffee1.",
        now: T0,
      });
      vi.stubEnv("RISA_MACHINE_NAME", "larder");
      try {
        const { expired } = tidyAsks(b, {
          owed: isLateCard,
          fromOrchestrator,
          now: T0 + MIN,
          landed: (sha) => sha === "c0ffee1",
        });
        expect(expired.map((x) => [x.id, x.machine, x.landed])).toEqual([[r.id, "galley", true]]);
      } finally {
        vi.stubEnv("RISA_MACHINE_NAME", "galley");
      }
      expect(getAsk(a, r.id)).toMatchObject({
        expired: true,
        landed: true,
        doneAt: new Date(T0 + MIN).toISOString(),
      });
    },
    CASE_MS,
  );
});

/** Run SCRIPT (an ES module's text, the asks module as `asks`) in a child at CWD; its stdout's last line as JSON. */
function child(
  /** @type {string} */ script,
  /** @type {string} */ cwd,
  /** @type {Record<string, string>} */ env = {},
) {
  const r = runGroup(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const asks = { ...(await import(${JSON.stringify(ASKS_MODULE)})), ...(await import(${JSON.stringify(DOOR_MODULE)})) };\n${script}`,
    ],
    { cwd, env: { ...process.env, ...env }, encoding: "utf8", limit: 90 },
  );
  expect(r.status, String(r.stderr)).toBe(0);
  return JSON.parse(String(r.stdout).trim().split("\n").pop() ?? "null");
}

describe("the folder's own project, and a hub that is down", () => {
  it(
    "reads and writes the folder's own project from a working directory in another project",
    () => {
      const a = checkout("orchard-galley", { name: "orchard-site", file: "orchard.md" });
      const other = join(root, "medlar");
      checkout("medlar", { name: "medlar" });
      const dir = JSON.stringify(a);
      const got = child(
        `const made = asks.createAsk(${dir}, { kind: "report", topic: "orchard", text: "Gate mended." });
       console.log(JSON.stringify({ made, read: asks.getAsk(${dir}, made.id) }));`,
        other,
        { RISA_CONFIG: join(other, "risa.json") },
      );
      expect(got.read).toMatchObject({ id: got.made.id, text: "Gate mended.", machine: "galley" });
      expect(call("asks.get", { project: "orchard", id: got.made.id })?.ask.text).toBe("Gate mended.");
      expect(call("asks.list", { project: "medlar", archived: true })).toEqual([]);
    },
    CASE_MS,
  );

  it(
    "throws HubDown from a marked folder with the hub down, and writes no file",
    () => {
      const dir = checkout("quince", { name: "quince" });
      const got = child(
        `try { asks.createAsk(${JSON.stringify(dir)}, { kind: "report", topic: "quince", text: "Frost." }); console.log("null"); }
       catch (e) { console.log(JSON.stringify(e.name)); }`,
        root,
        { RISA_HUB_URL: DEAD },
      );
      expect(got).toBe("HubDown");
      expect(readdirSync(dir)).toEqual([ON_HUB]);
    },
    CASE_MS,
  );
});
