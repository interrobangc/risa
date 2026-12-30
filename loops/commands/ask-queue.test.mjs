// Asking and waiting through a hub outage (fleet-state-3-2 slice 4, RISA-1826): `ask`, `asks`,
// `answer` run as children on an asks folder marked `.on-hub` with the
// dead hub; the wait through the hub's return runs in-process (waitAsk) on one hub (freshHub: a
// test Postgres database or a `pglite:` folder), so no child holds the folder while the test writes. All projects, machines and asks are
// fictional.
import { askWaitCommand } from "./card-facts.ts";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drain, entries, put } from "../attention/asks-queue.ts";
import { ON_HUB, storeFor } from "../attention/asks-store.ts";
import { drainQueue, answerAsk, createAsk, waitAsk } from "../attention/door.ts";
import { HubDown } from "../store/hub-db.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { markSlice } from "../build/door.ts";
import { recordVerdict } from "../review/door.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const ASK = new URL("./ask-front.ts", import.meta.url).pathname;
const MIN = 60_000;
// Each hub call is a child (the PGlite one opens the folder: about a second, more under load).
// Its slowest case took 6.4 s beside nine such files at a load near 8 (RISA-3982).
const CASE_MS = scaledWait(30_000);

const root = realpathSync(tempDir("ask-queue-"));
const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
let hub = "";
let dropHub = async () => {};
let n = 0;

beforeAll(async () => {
  ({ url: hub, drop: dropHub } = await freshHub(join(root, "hub")));
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("RISA_MACHINE_CONFIG", join(root, "home", "machine.json"));
  vi.stubEnv("RISA_HUB_URL", DEAD);
  vi.stubEnv("RISA_MACHINE_NAME", "galley");
  vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
  vi.stubEnv("RISA_NOTICES_DIR", join(root, "no-notices"));
});
afterAll(() => dropHub());
afterAll(() => {
  vi.unstubAllEnvs();
  removeTemp(root);
});

/** A fixture checkout of its own (its config named after it): its main, marked asks folder and child env. */
function checkout() {
  const name = `orchard${++n}`;
  const main = join(root, name);
  const dir = join(main, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(main, "risa.json"), `${JSON.stringify({ ...sample, name }, null, 2)}\n`);
  writeFileSync(join(dir, ON_HUB), "");
  const skeptics = join(main, "skeptics");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(skeptics);
  mkdirSync(sessions);
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    RISA_ASKS_DIR: dir,
    RISA_SKEPTIC_DIR: skeptics,
    RISA_SESSIONS_DIR: sessions,
    RISA_ASK_POLL: "0.1",
  };
  for (const k of ["RISA_SESSION", "RISA_SESSION_NAME", "RISA_ASK_NOTIFY", "RISA_CLOCK_FILE"]) delete env[k];
  return { main, dir, skeptics, env };
}

/** Run SCRIPT ARGS in MAIN with ENV (and EXTRA). */
const run = (
  /** @type {{ main: string, env: any }} */ c,
  /** @type {string} */ script,
  /** @type {string[]} */ args,
  extra = {},
) =>
  runGroup(process.execPath, [script, ...args], {
    cwd: c.main,
    env: { ...c.env, ...extra },
    encoding: "utf8",
    limit: 60,
  });

const lines = (/** @type {any} */ s) => String(s).trim().split("\n");
/** One line on stderr, and no stack trace. */
const oneLine = (/** @type {any} */ r) => {
  expect(lines(r.stderr)).toHaveLength(1);
  expect(r.stderr).not.toMatch(/\n\s+at /);
};

const Q = "Rye or spelt?";
const OFFERS = ["rye", "spelt"];
const questionArgs = (/** @type {string[]} */ ...more) => [
  "ask",
  "--topic",
  "pantry",
  "--question",
  Q,
  ...OFFERS.flatMap((o) => ["--option", o]),
  "--recommend",
  "rye",
  "--defaults",
  ...more,
];
const skepticFor = (/** @type {string} */ skeptics) =>
  recordVerdict(skeptics, {
    kind: "ask",
    verdict: "ask",
    why: "the user's call",
    topic: "pantry",
    question: Q,
    offers: OFFERS,
    askerClass: "defaults",
  }).id;

describe("ask with the hub down", () => {
  it(
    "queues a report and a question: the q<n> id first, the queue named, the wait line and no push",
    () => {
      const c = checkout();
      const r = run(c, ASK, ["ask", "--topic", "pantry", "--report", "Flour delivered."]);
      expect(r.status, r.stderr).toBe(0);
      expect(lines(r.stdout)[0]).toBe("q1");
      expect(r.stdout).toMatch(/queued on this machine/i);

      const s = skepticFor(c.skeptics);
      const q = run(c, ASK, questionArgs("--skeptic", s, "--session", "prd-pantry"));
      expect(q.status, q.stderr).toBe(0);
      const out = lines(q.stdout);
      expect(out[0]).toBe("q2");
      expect(out.at(-1)).toMatch(/ask --wait q2$/);
      expect(q.stdout).not.toMatch(/PushNotification/);
      expect(entries(c.dir).map((e) => e.id)).toEqual(["q1", "q2"]);
    },
    CASE_MS,
  );

  it(
    "never queues a dispatcher's question: one line, exit 1; the same session's report queues",
    () => {
      const c = checkout();
      // One of DISPATCHER_SESSIONS: ask.test.mjs pins the list, and files as each of them.
      const asked = run(c, ASK, questionArgs("--session", "dispatch"));
      expect(asked.status, asked.stdout).toBe(1);
      oneLine(asked);
      expect(entries(c.dir)).toEqual([]);
      const r = run(c, ASK, [
        "ask",
        "--topic",
        "pantry",
        "--report",
        "Tick skipped.",
        "--session",
        "dispatch",
      ]);
      expect(r.status, r.stderr).toBe(0);
      expect(lines(r.stdout)[0]).toBe("q1");
    },
    CASE_MS,
  );

  it(
    "asks and answer end in one line, asks naming the one queued; watch's stall mark takes a q<n>",
    async () => {
      const c = checkout();
      createAsk(c.dir, { kind: "report", topic: "pantry", text: "Oven hot.", queue: true });
      const asks = run(c, ASK, ["asks"]);
      expect(asks.status).toBe(1);
      oneLine(asks);
      expect(asks.stderr).toMatch(/\b1 ask queued here/);
      const answer = run(c, ASK, ["answer", "a1", "1"]);
      expect(answer.status).toBe(1);
      oneLine(answer);

      const mark = (/** @type {string} */ ask) =>
        markSlice("pantry", ["1", "asked"], { ask }, { ...c.env, RISA_WATCH_DIR: join(c.main, ".watch") });
      const marked = await mark("q1");
      expect([marked.exit, marked.refused]).toEqual([0, undefined]);
      expect((await mark("x1")).refused).toContain("x1");
    },
    CASE_MS,
  );
});

describe("ask --wait on a queued id", () => {
  it(
    "takes no default and asks no push while queued, and ends at --timeout with 75",
    () => {
      const c = checkout();
      // Past its default and its relay time, for a go-between: neither applies while queued.
      createAsk(c.dir, {
        kind: "question",
        topic: "pantry",
        session: "prd-pantry",
        text: Q,
        options: OFFERS,
        recommended: "rye",
        defaults: true,
        waitMin: 1,
        push: "go-between",
        queue: true,
        now: Date.now() - 60 * MIN,
      });
      // One look; that it goes on looking is the next case's.
      const r = run(c, ASK, ["ask", "--wait", "q1", "--timeout", "0"], { RISA_ASK_RELAY_MIN: "0" });
      expect(r.status, r.stderr).toBe(75);
      expect(r.stdout).toBe("");
      expect(entries(c.dir)[0]).toMatchObject({ id: "q1" });
      expect(entries(c.dir)[0].hubId).toBeUndefined();

      const unknown = run(c, ASK, ["ask", "--wait", "q9"]);
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toMatch(/no ask q9/);
    },
    CASE_MS,
  );

  it(
    "files it when the hub is back, says the new id once, and returns the filed ask's answer",
    async () => {
      const c = checkout();
      createAsk(c.dir, {
        kind: "question",
        topic: "pantry",
        session: "prd-pantry",
        text: Q,
        options: OFFERS,
        recommended: "rye",
        defaults: true,
        waitMin: 30,
        push: "dispatcher",
        queue: true,
        now: Date.now() - 120 * MIN,
      });
      /** @type {string[]} */
      const printed = [];
      let answered = false;
      const waiter = {
        next: async () => {
          if (!answered) answerAsk(c.dir, "a1", "spelt");
          answered = true;
          return "notified";
        },
        close: async () => {},
      };
      let done = false;
      let reads = 0;
      vi.stubEnv("RISA_ASKS_DIR", c.dir);
      const waiting = waitAsk(c.dir, "q1", {
        fail: (msg) => {
          throw new Error(msg);
        },
        print: (line) => printed.push(line),
        headless: () => true,
        label: () => "",
        waitLine: (a) => askWaitCommand(a),
        poll: 50,
        waiter,
        // Read once as the wait starts, then once in each look that finds it still queued.
        now: () => (reads++, Date.now()),
      }).finally(() => (done = true));
      await vi.waitFor(() => expect(reads).toBeGreaterThan(1), { timeout: CASE_MS / 2, interval: 10 });
      expect(done).toBe(false);
      expect(entries(c.dir)[0].hubId).toBeUndefined();

      vi.stubEnv("RISA_HUB_URL", hub);
      try {
        expect(await waiting).toBe(0);
      } finally {
        vi.stubEnv("RISA_HUB_URL", DEAD);
        vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
      }
      expect(printed).toEqual(["q1 is filed as a1", "spelt"]);
    },
    CASE_MS,
  );
});

describe("wave 2's review fixes", () => {
  it(
    "an attended asker's queued question, filed, is pushed by the asker: the push and --wait lines, 76 (RISA-1868)",
    async () => {
      const c = checkout();
      createAsk(c.dir, {
        kind: "question",
        topic: "pantry",
        session: "prd-pantry",
        text: Q,
        options: OFFERS,
        queue: true,
      });
      /** @type {string[]} */
      const printed = [];
      vi.stubEnv("RISA_ASKS_DIR", c.dir);
      vi.stubEnv("RISA_HUB_URL", hub);
      try {
        const code = await waitAsk(c.dir, "q1", {
          fail: (msg) => {
            throw new Error(msg);
          },
          print: (line) => printed.push(line),
          headless: () => false,
          label: () => "pantry",
          waitLine: (a) => askWaitCommand(a),
          poll: 50,
          waiter: { next: async () => "timeout", close: async () => {} },
        });
        expect(code).toBe(76);
      } finally {
        vi.stubEnv("RISA_HUB_URL", DEAD);
        vi.stubEnv("RISA_ASKS_DIR", join(root, "no-asks"));
      }
      const id = entries(c.dir)[0].hubId;
      expect(printed[0]).toBe(`q1 is filed as ${id}`);
      expect(printed[1]).toMatch(/^Now send a PushNotification: /);
      // Which wait it names is the caller's kind's (sessions/wait-words.ts).
      expect(printed[2]).toMatch(new RegExp(`: \\S.* (?:wait any|ask --wait ${id})$`));
      expect(printed).toHaveLength(3);
    },
    CASE_MS,
  );
});

describe("wave 1's review fixes", () => {
  it("a create the hub committed but answered too late files once: its first try carries the key (RISA-1864)", () => {
    const c = checkout();
    /** @type {any[]} */
    const sent = [];
    const lost = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op !== "asks.create") throw new Error(`unexpected ${op}`);
      sent.push(args);
      throw new HubDown("the hub call asks.create took over 30 s");
    };
    const r = storeFor(c.dir, { hub: lost }).create({ text: "Proof the dough?" }, { queue: true });
    expect(r).toMatchObject({ id: "q1", queued: true });
    const [first] = sent;
    expect(first.key).toBeTruthy();
    expect(first.ask.queueKey).toBe(first.key);
    expect(entries(c.dir)[0].key).toBe(first.key);

    const filed = (/** @type {string} */ _op, /** @type {any} */ args) => {
      sent.push(args);
      return { id: "a3" };
    };
    expect(drainQueue(c.dir, { hub: filed }).filed).toEqual([{ from: "q1", to: "a3" }]);
    expect(sent[1].key).toBe(first.key);
  });

  it("a report filed once under a key waits once through an outage, and is one ask on the hub (RISA-5455)", () => {
    const c = checkout();
    const down = () => {
      throw new HubDown("no hub");
    };
    const file = (/** @type {any} */ hub, /** @type {string} */ text) =>
      storeFor(c.dir, { hub, limited: hub }).create(
        { kind: "report", text },
        { queue: true, once: "outage oven 1" },
      );
    expect(file(down, "The oven is out.")).toMatchObject({ id: "q1", queued: true });
    expect(file(down, "The oven is out, until 9:40.")).toMatchObject({ id: "q1", text: "The oven is out." });
    expect(entries(c.dir)).toHaveLength(1);
    /** @type {any[]} */
    const sent = [];
    const up = (/** @type {string} */ _op, /** @type {any} */ args) => {
      sent.push(args);
      return { id: "a3", ...(sent.length > 1 ? { had: true } : {}) };
    };
    expect(file(up, "The oven is out.")).toMatchObject({ id: "a3", reused: true });
    expect(sent.map((a) => a.key)).toEqual(["outage oven 1", "outage oven 1"]);
  });

  it("of two that queue a report under one key at once, one does", () => {
    const { dir } = checkout();
    const once = { machine: "galley", key: "outage oven 1", once: true };
    let other;
    // Written once the first has looked for the key and chosen its number: the other is queued then.
    const doc = { toJSON: () => ((other ??= put(dir, { text: "Out." }, once)), { text: "Out too." }) };
    expect(put(dir, doc, once)).toEqual(other);
    expect(entries(dir)).toHaveLength(1);
  });

  it("a folder with no hub files it once under a key too, a dismissed one counted", () => {
    const dir = join(root, "plain-once");
    const file = (/** @type {string} */ once) =>
      createAsk(dir, { kind: "report", topic: "pantry", text: `Out: ${Math.random()}`, once });
    const first = file("outage oven 1");
    mkdirSync(join(dir, "archive"), { recursive: true });
    renameSync(join(dir, "a1.json"), join(dir, "archive", "a1.json"));
    expect(file("outage oven 1")).toMatchObject({ id: first.id, text: first.text, reused: true });
    expect(first.reused).toBeUndefined();
    expect(file("outage oven 2").id).toBe("a2");
  });

  it("a drain reads its clock per entry for the filed time (RISA-1865)", () => {
    const dir = join(root, "plain-queue");
    mkdirSync(dir);
    const at = Date.parse("2026-12-01T09:00:00.000Z");
    put(dir, { text: "One?", askedAt: new Date(at).toISOString() }, { machine: "galley" });
    put(dir, { text: "Two?", askedAt: new Date(at).toISOString() }, { machine: "galley" });
    let t = at + 10 * MIN;
    /** @type {any[]} */
    const docs = [];
    drain(dir, {
      clock: () => (t += 5000),
      create: (doc) => {
        docs.push(doc);
        return `a${docs.length}`;
      },
    });
    const [one, two] = entries(dir);
    expect(Date.parse(two.filedAt) - Date.parse(one.filedAt)).toBe(5000);
    expect(docs.map((d) => d.askedAt)).toEqual([one.filedAt, two.filedAt]);
  });
});
