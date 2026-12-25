// The queue (offers.ts, fleet-placement-2): fleetQueue's order and what it leaves
// out, runnableHere's refusals, firstRunnable and dispatcherVerdict as unit cases; and
// `risa fleet queue` run as the fleet CLI against fixtures in a temp bare repo standing in
// for the inbox store. Temp machine configs, HOMEs, checkouts and clone folders; never
// ~/.risa. All projects, machines, accounts and topics are fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { CLAIMS_FILE, renderClaims } from "./claim-rules.ts";
import { machineFileFor, machineText } from "../fleet/fleet-machine.ts";
import { dispatcherVerdict, firstRunnable, fleetQueue, hereOf, publishedIn, runnableHere } from "./offers.ts";
import { DIGEST_STALE_MS } from "./caps.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, tempDir, removeTemp } from "../test-support/test-temp.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
const MIN = 60_000;
const iso = (/** @type {number} */ msAgo, now = T) => new Date(now - msAgo).toISOString();

/** A digest with just what the queue reads. */
const digest = (
  /** @type {string} */ project,
  /** @type {{ offer?: any, running?: string[], age?: number }} */ {
    offer = null,
    running = [],
    age = MIN,
  } = {},
) => ({
  v: 1,
  project,
  machine: "mac-home",
  at: iso(age),
  lanes: { running, cap: null },
  offer,
});
const offer = (
  /** @type {string} */ topic,
  /** @type {number} */ msAgo,
  needs = /** @type {string[]} */ ([]),
) => ({
  topic,
  at: iso(msAgo),
  needs,
});
const claim = (
  /** @type {string} */ project,
  /** @type {string} */ topic,
  /** @type {"running" | "landed"} */ state = "running",
) => ({ project, topic, machine: "mac-b", account: null, at: AT, renewedAt: AT, state });
const claims = (/** @type {any[]} */ list) => ({ v: /** @type {const} */ (1), claims: list });
const ranks = (/** @type {Record<string, number>} */ lanes) => ({
  v: /** @type {const} */ (1),
  seq: 0,
  ranks: Object.entries(lanes).map(([project, n], i) => ({
    id: `r${i + 1}`,
    project,
    topic: null,
    lanes: n,
  })),
});
const order = (/** @type {{ project: string, topic: string }[]} */ q) =>
  q.map((e) => `${e.project}/${e.topic}`);

describe("fleetQueue", () => {
  it("sorts a project further under its share first, equal ratios by `at`, then by name", () => {
    const q = fleetQueue({
      digests: {
        bakery: digest("bakery", { offer: offer("oven-timer", 5 * MIN), running: ["bread-log"] }),
        orchard: digest("orchard", { offer: offer("cider-press", 2 * MIN), running: ["apple-log"] }),
        cellar: digest("cellar", { offer: offer("wine-rack", 9 * MIN) }),
        dairy: digest("dairy", { offer: offer("butter-churn", 9 * MIN) }),
      },
      ranks: /** @type {any} */ (ranks({ orchard: 4 })),
      claims: claims([]),
      now: T,
    });
    // cellar and dairy: 0 running (equal `at`: by name); orchard 1/4; bakery 1/1.
    expect(order(q)).toEqual([
      "cellar/wine-rack",
      "dairy/butter-churn",
      "orchard/cider-press",
      "bakery/oven-timer",
    ]);
    expect(q[2]).toEqual({
      project: "orchard",
      topic: "cider-press",
      at: iso(2 * MIN),
      needs: [],
      share: 4,
      running: 1,
    });
    expect(q[3].share).toBe(1);
  });

  it("orders equal ratios by the offer's age, the older first", () => {
    const q = fleetQueue({
      digests: {
        bakery: digest("bakery", { offer: offer("oven-timer", 5 * MIN) }),
        orchard: digest("orchard", { offer: offer("cider-press", 30 * MIN) }),
      },
      now: T,
    });
    expect(order(q)).toEqual(["orchard/cider-press", "bakery/oven-timer"]);
  });

  it("leaves out a stale digest's offer and a running-claimed topic, not a landed claim's", () => {
    const q = fleetQueue({
      digests: {
        bakery: digest("bakery", { offer: offer("oven-timer", MIN), age: DIGEST_STALE_MS + MIN }),
        orchard: digest("orchard", { offer: offer("cider-press", MIN) }),
        cellar: digest("cellar", { offer: offer("wine-rack", MIN) }),
        dairy: digest("dairy"),
      },
      claims: claims([claim("orchard", "cider-press"), claim("cellar", "wine-rack", "landed")]),
      now: T,
    });
    expect(order(q)).toEqual(["cellar/wine-rack"]);
    expect(q[0].running).toBe(0);
  });

  it("counts a placed lane (a running claim the digest doesn't list), and one both list once", () => {
    const q = fleetQueue({
      digests: {
        bakery: digest("bakery", { offer: offer("oven-timer", 9 * MIN), running: ["bread-log"] }),
        orchard: digest("orchard", { offer: offer("cider-press", MIN), running: ["apple-log"] }),
      },
      claims: claims([
        claim("bakery", "bread-log"),
        claim("bakery", "flour-bins"),
        claim("orchard", "apple-log"),
      ]),
      now: T,
    });
    // bakery: bread-log (both) and flour-bins (placed): 2; orchard: apple-log once.
    expect(q.map((e) => [e.project, e.running])).toEqual([
      ["orchard", 1],
      ["bakery", 2],
    ]);
  });

  it("gives a project with no rank row share 1 and sorts a share of 0 last", () => {
    const q = fleetQueue({
      digests: {
        bakery: digest("bakery", { offer: offer("oven-timer", 9 * MIN) }),
        orchard: digest("orchard", { offer: offer("cider-press", MIN), running: ["apple-log", "pear-log"] }),
      },
      ranks: /** @type {any} */ (ranks({ bakery: 0 })),
      now: T,
    });
    expect(q.map((e) => [e.project, e.share])).toEqual([
      ["orchard", 1],
      ["bakery", 0],
    ]);
  });
});

const entry = { project: "bakery", topic: "oven-timer", at: AT, needs: ["gpu"], share: 1, running: 0 };
/** @type {import("./offers.ts").Here} */
const ready = {
  machine: "mac-a",
  records: /** @type {any} */ ({
    "mac-a": { machine: "mac-a", projects: [{ project: "bakery", ready: true, why: [] }] },
  }),
  home: "mac-home",
  gate: { busy: false },
  laneRoom: { cap: 2, running: 1 },
  tags: ["gpu"],
  published: true,
  dispatcher: { ok: true, why: null },
};

describe("runnableHere", () => {
  it("passes a ready machine with room", () => {
    expect(runnableHere(entry, ready)).toEqual({ ok: true, why: null });
    expect(runnableHere(entry, { ...ready, home: null, laneRoom: { cap: null, running: 9 } }).ok).toBe(true);
  });

  it("gives each refusal its reason", () => {
    const why = (/** @type {Partial<import("./offers.ts").Here>} */ change) =>
      runnableHere(entry, { ...ready, ...change });
    const cases = /** @type {[Partial<import("./offers.ts").Here>, string][]} */ ([
      [{ home: "mac-a" }, "this machine is bakery's home: its own dispatcher starts it"],
      [{ records: {} }, "this machine has no record in the store"],
      [
        { records: /** @type {any} */ ({ "mac-a": { machine: "mac-a", projects: [] } }) },
        "this machine's record doesn't list bakery",
      ],
      [
        {
          records: /** @type {any} */ ({
            "mac-a": {
              machine: "mac-a",
              projects: [{ project: "bakery", ready: false, why: ["its trunk is behind origin's"] }],
            },
          }),
        },
        "bakery isn't ready here: its trunk is behind origin's",
      ],
      [{ published: false }, "its plan isn't on origin's trunk in this machine's fetched copy"],
      [
        { dispatcher: { ok: false, why: "it is paused" } },
        "bakery's dispatcher here can't act: it is paused",
      ],
      [
        { dispatcher: { ok: false, why: "no dispatcher runs (no .dispatch.lock)" } },
        "bakery's dispatcher here can't act: no dispatcher runs (no .dispatch.lock)",
      ],
      [{ tags: [] }, "this machine lacks gpu"],
      [{ gate: { busy: true } }, "the machine is busy"],
      [{ laneRoom: { cap: 2, running: 2 } }, "the machine's lane cap is full (2 of 2)"],
    ]);
    for (const [change, reason] of cases) expect(why(change)).toEqual({ ok: false, why: reason });
  });

  it("needs an account with room here when one is judged, after the lane cap (RISA-1782)", () => {
    const full = { ok: false, why: "work at its budget's 3 lanes" };
    expect(runnableHere(entry, { ...ready, account: full })).toEqual({
      ok: false,
      why: "no account signed in here has room: work at its budget's 3 lanes",
    });
    // The lane cap's refusal comes first.
    expect(runnableHere(entry, { ...ready, account: full, laneRoom: { cap: 2, running: 2 } }).why).toBe(
      "the machine's lane cap is full (2 of 2)",
    );
    // With room, or with none judged, as before.
    for (const account of [{ ok: true, why: null }, null, undefined])
      expect(runnableHere(entry, { ...ready, account })).toEqual({ ok: true, why: null });
  });
});

describe("firstRunnable", () => {
  it("passes over a paused repo's offer ranked first to the next runnable entry", () => {
    const q = fleetQueue({
      digests: {
        cellar: digest("cellar", { offer: offer("wine-rack", 30 * MIN) }),
        bakery: digest("bakery", { offer: offer("oven-timer", 5 * MIN) }),
      },
      now: T,
    });
    expect(order(q)).toEqual(["cellar/wine-rack", "bakery/oven-timer"]);
    const records = /** @type {any} */ ({
      "mac-a": {
        machine: "mac-a",
        projects: [
          { project: "cellar", ready: true, why: [] },
          { project: "bakery", ready: true, why: [] },
        ],
      },
    });
    const got = firstRunnable(q, (e) => ({
      ...ready,
      records,
      dispatcher: e.project === "cellar" ? { ok: false, why: "it is paused" } : { ok: true, why: null },
    }));
    expect(got.entry?.project).toBe("bakery");
    expect(got.verdicts.map((v) => v.verdict.ok)).toEqual([false, true]);
    expect(firstRunnable(q, () => ({ ...ready, gate: { busy: true } })).entry).toBeNull();
  });
});

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const root = realpathSync(tempDir("fleet-queue-"));
afterAll(() => removeTemp(root));

describe("dispatcherVerdict", () => {
  const live = { pid: 4242, alive: true, paused: false, drain: null };

  it("passes a live dispatcher, and refuses none, a gone one, a paused, a draining and a limited one", () => {
    const cases = /** @type {const} */ ([
      [{}, null],
      [{ drain: "normal" }, null],
      [{ pid: null, alive: false }, "no dispatcher runs (no .dispatch.lock)"],
      [{ pid: 999, alive: false }, "no dispatcher runs (pid 999 is gone)"],
      [{ paused: true }, "it is paused"],
      [{ drain: "draining" }, "it is draining"],
      [{ drain: "limited" }, "it is limited"],
    ]);
    for (const [change, why] of cases)
      expect(dispatcherVerdict({ ...live, ...change })).toEqual({ ok: why === null, why });
  });
});

describe("hereOf", () => {
  it("asks for the dispatcher of another project's checkout here, never the caller's own nor one with none", () => {
    const asked = /** @type {string[]} */ ([]);
    const main = join(root, "asked-bakery");
    mkdirSync(main, { recursive: true });
    writeFileSync(join(main, "risa.json"), JSON.stringify({ ...sample, name: "bakery" }));
    const here = hereOf({
      store: { names: () => [], read: () => null },
      records: {},
      machine: "mac-a",
      config: /** @type {any} */ ({ repos: [{ path: main }] }),
      env: { HOME: root },
      now: T,
      gate: null,
      self: { project: "orchard", published: () => true },
      dispatcherOf: (at) => (asked.push(at), { pid: 7, alive: true, paused: true, drain: null }),
    });
    const at = (/** @type {string} */ project) => here({ ...entry, project }).dispatcher;
    expect(at("bakery")).toEqual({ ok: false, why: "it is paused" });
    expect(at("orchard")).toEqual({ ok: true, why: null });
    expect(at("cellar")).toEqual({ ok: false, why: "no checkout of it here" });
    expect(asked).toEqual([main]);
  });

  it("hands on the caller's account verdict for each entry, and none when it has none", () => {
    const base = {
      store: { names: () => [], read: () => null },
      records: {},
      machine: "mac-a",
      config: /** @type {any} */ ({ repos: [] }),
      env: { HOME: root },
      now: T,
      gate: null,
      dispatcherOf: () => ({ pid: null, alive: false, paused: false, drain: null }),
    };
    const asked = /** @type {string[]} */ ([]);
    const full = { ok: false, why: "none has room" };
    const here = hereOf({ ...base, account: (topic) => (asked.push(topic), full) });
    expect(here(entry).account).toEqual(full);
    expect(asked).toEqual(["oven-timer"]);
    expect("account" in hereOf(base)(entry)).toBe(false);
  });
});

// ---- the CLI ------------------------------------------------------------------

const FLEET = fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url));
const IDENTITY = {
  // The store's commits need a git identity: a temp HOME hides the user's.
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const remote = join(root, "store.git");
const empty = join(root, "empty.git");
for (const r of [remote, empty]) runGroup("git", ["init", "-q", "--bare", "-b", "main", r]);
const writer = storeFor(remote, {
  env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(root, "writer") },
});
const put = (/** @type {string} */ file, /** @type {unknown} */ value) =>
  writer.write(file, () => `${JSON.stringify(value, null, 2)}\n`, `fixture ${file}`, { log: () => {} });
const now = Date.now();
const ago = (/** @type {number} */ ms) => iso(ms + 30_000, now);
const digestAt = (
  /** @type {string} */ project,
  /** @type {any} */ o,
  running = /** @type {string[]} */ ([]),
) => ({
  ...digest(project),
  at: ago(MIN),
  lanes: { running, cap: null },
  offer: o,
});

put("cellar.status.json", digestAt("cellar", { topic: "wine-rack", at: ago(30 * MIN), needs: [] }));
put("bakery.status.json", digestAt("bakery", { topic: "oven-timer", at: ago(10 * MIN), needs: ["gpu"] }));
put(
  "orchard.status.json",
  digestAt("orchard", { topic: "cider-press", at: ago(20 * MIN), needs: [] }, ["apple-log"]),
);
put("homes.json", { bakery: { machine: "mac-home" }, cellar: { machine: "mac-a" } });
writer.write(
  CLAIMS_FILE,
  () => renderClaims({ v: 1, claims: [claim("orchard", "pear-log")] }),
  "fixture claims",
  { log: () => {} },
);
writer.write(
  machineFileFor("mac-a"),
  () =>
    machineText({
      v: 1,
      machine: "mac-a",
      at: ago(2 * MIN),
      load: { five: 1, cores: 8, busy: false },
      lanes: { cap: null, running: 0 },
      accounts: [],
      tags: ["gpu"],
      projects: ["bakery", "cellar", "orchard"].map((project) => ({ project, ready: true, why: [] })),
    }),
  "fixture machine",
  { log: () => {} },
);

// bakery's checkout here: its plan on origin's trunk (a remote-tracking ref), a live dispatcher.
const checkout = join(root, "mac-a", "bakery");
mkdirSync(join(checkout, "work", "plans"), { recursive: true });
writeFileSync(
  join(checkout, "risa.json"),
  JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
);
writeFileSync(join(checkout, "work", "plans", "oven-timer-plan.md"), "# Oven timer\n");
const git = (/** @type {string[]} */ args) =>
  runGroup("git", ["-C", checkout, ...args], { env: { ...process.env, ...IDENTITY }, stdio: "ignore" });
git(["init", "-q", "-b", "main"]);
git(["add", "-A"]);
git(["commit", "-q", "-m", "plan"]);
git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
mkdirSync(join(checkout, ".loops"), { recursive: true });
writeFileSync(join(checkout, ".loops", ".dispatch.lock"), `${process.pid}\n`);
const lonely = join(root, "mac-a", "lonely");
mkdirSync(lonely, { recursive: true });
writeFileSync(
  join(lonely, "risa.json"),
  JSON.stringify({ ...sample, name: "lonely", inbox: { repo: empty } }),
);
const machineConfig = join(root, "mac-a", "machine.json");
writeFileSync(
  machineConfig,
  JSON.stringify({ repos: [{ path: checkout }, { path: lonely }], tags: ["gpu"] }),
);

const fleet = (/** @type {string} */ main, /** @type {string[]} */ args) => {
  const r = runGroup("node", [FLEET, "--main", main, ...args], {
    encoding: "utf8",
    env: toolChildEnv({
      PATH: process.env.PATH ?? "",
      HOME: join(root, "mac-a", "home"),
      ...IDENTITY,
      RISA_MACHINE_CONFIG: machineConfig,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "mac-a", "clones"),
      RISA_LOAD_GATE: "off",
      RISA_SESSION: "backlog",
    }),
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout;
};

describe("risa fleet queue", () => {
  it("prints the queue in order with this machine's verdict on each, from the last fetched copy", () => {
    fleet(checkout, ["claims"]); // a view that fetches: the queue reads the last fetched copy
    expect(fleet(checkout, ["queue"])).toBe(
      [
        "1. cellar/wine-rack  offered 30m ago, needs nothing, share 1, running 0: not here: this machine is cellar's home: its own dispatcher starts it",
        "2. bakery/oven-timer  offered 10m ago, needs gpu, share 1, running 0: can run here",
        "3. orchard/cider-press  offered 20m ago, needs nothing, share 1, running 2: not here: its plan isn't on origin's trunk in this machine's fetched copy",
        "",
      ].join("\n"),
    );
    const json = JSON.parse(fleet(checkout, ["queue", "--json"]));
    expect(json).toHaveLength(3);
    expect(json[1]).toEqual({
      project: "bakery",
      topic: "oven-timer",
      at: ago(10 * MIN),
      needs: ["gpu"],
      share: 1,
      running: 0,
      here: { ok: true, why: null },
    });
    expect(fleet(checkout, ["help"])).toContain("fleet queue [--json]");
  });

  it("prints an empty queue as its line", () => {
    expect(fleet(lonely, ["queue"])).toBe("no offers in the queue\n");
    expect(JSON.parse(fleet(lonely, ["queue", "--json"]))).toEqual([]);
  });
});

describe("publishedIn", () => {
  it("reads the plan on origin's trunk by the other project's own config, and gives none for a missing one", () => {
    const main = realpathSync(tempDir("published-in-"));
    try {
      const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      const g = (/** @type {string[]} */ ...a) =>
        expect(
          runGroup("git", ["-C", main, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a]).status,
        ).toBe(0);
      g("init", "-q", "-b", "dev");
      writeFileSync(
        join(main, "risa.json"),
        JSON.stringify({ ...raw, paths: { ...raw.paths, plans: "work/plans" } }),
      );
      mkdirSync(join(main, "work/plans"), { recursive: true });
      writeFileSync(join(main, "work/plans/t-plan.md"), "# Plan: t\n");
      g("add", ".");
      g("commit", "-qm", "plan");
      expect(publishedIn(main, "t")).toBe(false);
      g("update-ref", "refs/remotes/origin/dev", "HEAD");
      expect(publishedIn(main, "t")).toBe(true);
      expect(publishedIn(main, "u")).toBe(false);
      writeFileSync(join(main, "risa.json"), "{");
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(publishedIn(main, "t")).toBe(false);
      expect(said).toHaveBeenCalledOnce();
      said.mockRestore();
    } finally {
      removeTemp(main);
    }
  });
});
