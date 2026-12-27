// The machine record (fleet-machine.ts): machine.json's `lanes` and `tags`, the builder,
// the due rule, the step against a temp bare repo standing in for the inbox store, the
// reader, and the tick's call with a stand-in home and fleet module. All machines, projects and accounts are fictional.
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leadDoor } from "../test-support/test-lead.ts";
import { HubDown } from "../store/hub-db.ts";
import { storeFor } from "../store/private-store-write.ts";
import { withTickMemo } from "../shared/tick-memo.ts";
import {
  CHANGED_MS,
  HEARTBEAT_MS,
  STALE_MS,
  machineDue,
  machineFileFor,
  machineHash,
  machineRecordOf,
  machineStep,
  machinesNow,
  parseMachineRecord,
} from "./fleet-machine.ts";
import {
  MachineConfigError,
  MAX_LANES,
  laneCapOf,
  loadMachineConfig,
  machineProblems,
  tagsOf,
} from "../config/machine.ts";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  setRows,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const repos = [{ path: "/fictional/git/pantry" }];

describe("machine.json's lanes and tags", () => {
  /** @type {string} */ let dir;
  beforeAll(() => (dir = tempDir("fleet-machine-config-")));
  afterAll(() => removeTemp(dir));

  it("loads lanes and tags, and reads them back", () => {
    const file = join(dir, "machine.json");
    writeFileSync(file, JSON.stringify({ repos, lanes: 3, tags: ["gpu", "big-disk"] }));
    const m = loadMachineConfig({ path: file });
    expect(laneCapOf(m)).toBe(3);
    expect(tagsOf(m)).toEqual(["gpu", "big-disk"]);
    expect(machineProblems({ repos, lanes: MAX_LANES, tags: [] })).toEqual([]);
  });

  it("without them: no machine-wide cap and no tags", () => {
    const file = join(dir, "plain.json");
    writeFileSync(file, JSON.stringify({ repos }));
    const m = loadMachineConfig({ path: file });
    expect(laneCapOf(m)).toBeNull();
    expect(tagsOf(m)).toEqual([]);
    expect(laneCapOf(null)).toBeNull();
    expect(tagsOf(null)).toEqual([]);
  });

  it("refuses bad values, one line each", () => {
    for (const lanes of [0, MAX_LANES + 1, 2.5, "3", null])
      expect(machineProblems({ repos, lanes })).toEqual([
        `lanes: must be a whole number from 1 to ${MAX_LANES} (the machine's lane cap)`,
      ]);
    expect(machineProblems({ repos, tags: "gpu" })).toEqual([
      "tags: must be a list of tags (letters a-z, digits and -)",
    ]);
    expect(machineProblems({ repos, tags: ["gpu", "Big Disk", "gpu", 7] })).toEqual([
      "tags.1: must be a tag of letters a-z, digits and -",
      "tags.2: names gpu twice",
      "tags.3: must be a tag of letters a-z, digits and -",
    ]);
    const file = join(dir, "bad.json");
    writeFileSync(file, JSON.stringify({ repos, lanes: 40, tags: ["ok", "ok"] }));
    expect(() => loadMachineConfig({ path: file })).toThrow(MachineConfigError);
    try {
      loadMachineConfig({ path: file });
    } catch (e) {
      expect(/** @type {MachineConfigError} */ (e).problems).toEqual([
        `${file}: lanes: must be a whole number from 1 to ${MAX_LANES} (the machine's lane cap)`,
        `${file}: tags.1: names ok twice`,
      ]);
    }
  });
});

/** A merged reading (usage's accountReading' shape) at FIVE and SEVEN percent. */
const usage = (/** @type {number} */ five, /** @type {number} */ seven, stalled = false) => ({
  known: true,
  fiveHour: { percent: five, resetsAt: NOW + 3_600_000, at: NOW },
  sevenDay: { percent: seven, resetsAt: NOW + 86_400_000, at: NOW },
  stalled: stalled
    ? [{ session: "prd-pantry", at: NOW, error: "rate_limit", resetsAt: NOW + 7_200_000 }]
    : [],
  resetsAt: stalled ? NOW + 7_200_000 : NOW + 3_600_000,
});

/** The tick's facts for a fictional machine. */
const facts = (/** @type {Record<string, any>} */ over = {}) => ({
  machine: "mac-a",
  now: NOW,
  load: { load: 3.14159, cores: 8, busy: false, threshold: 16 },
  lanes: { cap: 3, running: 1 },
  accounts: [
    { name: "main", usage: usage(40, 20) },
    { name: "work", usage: usage(100, 70, true) },
    { name: "spare", usage: null },
  ],
  tags: ["gpu"],
  projects: [
    { project: "pantry", ready: true, why: [] },
    { project: "cellar", ready: false, why: ["main is 2 commit(s) behind origin/main"] },
  ],
  ...over,
});

describe("machineRecordOf", () => {
  it("builds the record from the facts", () => {
    expect(machineRecordOf(facts())).toEqual({
      v: 1,
      machine: "mac-a",
      at: "2026-11-29T12:00:00.000Z",
      load: { five: 3.14, cores: 8, busy: false },
      lanes: { cap: 3, running: 1 },
      accounts: [
        { name: "main", fiveHour: 40, sevenDay: 20, resetsAt: "2026-11-29T13:00:00.000Z", stalled: false },
        { name: "work", fiveHour: 100, sevenDay: 70, resetsAt: "2026-11-29T14:00:00.000Z", stalled: true },
        { name: "spare", fiveHour: null, sevenDay: null, resetsAt: null, stalled: false },
      ],
      tags: ["gpu"],
      projects: [
        { project: "pantry", ready: true, why: [] },
        { project: "cellar", ready: false, why: ["main is 2 commit(s) behind origin/main"] },
      ],
    });
  });

  it("publishes an idle account's last figure, and keeps an old record for its last figures alone", () => {
    const day = NOW + 86_400_000;
    const last = { windows: [{ percent: 80, resetsAt: day }], limitedUntil: day };
    const { accounts } = machineRecordOf(facts({ accounts: [{ name: "spare", usage: null, last }] }));
    const iso = "2026-11-30T12:00:00.000Z";
    expect(accounts[0]).toMatchObject({
      sevenDay: null,
      last: { windows: [{ percent: 80, resetsAt: iso }], limitedUntil: iso },
    });
    // When its limit was met and when a figure last changed (RISA-5158): usage's times, as ISO; none says null.
    expect(accounts[0].last).toMatchObject({ limitedAt: null, changedAt: null });
    const timed = { ...last, limitedAt: NOW - 3_600_000, changedAt: NOW - 7_200_000 };
    const said = machineRecordOf(facts({ accounts: [{ name: "spare", usage: null, last: timed }] }))
      .accounts[0];
    expect(said.last).toMatchObject({
      limitedAt: new Date(NOW - 3_600_000).toISOString(),
      changedAt: new Date(NOW - 7_200_000).toISOString(),
    });
    const file = "mac-a.machine.json";
    const store = { names: () => [file], read: (/** @type {string} */ f) => (f === file ? JSON.stringify(machineRecordOf(facts())) : null) }; // prettier-ignore
    const at = (/** @type {number} */ hours, lastFigures = true) =>
      machinesNow({ store, now: NOW + hours * 3_600_000, lastFigures })["mac-a"];
    expect(at(2)?.accounts.slice(0, 2)).toMatchObject([
      { name: "main", fiveHour: null, sevenDay: null, last: { windows: [{ percent: 40 }] }, stalled: false },
      { name: "work", fiveHour: null, sevenDay: null, last: { windows: [{ percent: 100 }] }, stalled: true },
    ]);
    expect(at(2, false)).toBeUndefined();
    expect(at(8 * 24)).toBeUndefined();
  });

  it("an unread load and no lane cap read as null", () => {
    const r = machineRecordOf(
      facts({ load: { load: null, cores: 4, busy: false }, lanes: { cap: null, running: 0 } }),
    );
    expect(r.load).toEqual({ five: null, cores: 4, busy: false });
    expect(r.lanes).toEqual({ cap: null, running: 0 });
  });

  it("parseMachineRecord refuses another version and a file that isn't JSON, naming the file", () => {
    const file = machineFileFor("mac-a");
    expect(file).toBe("mac-a.machine.json");
    const r = machineRecordOf(facts());
    expect(parseMachineRecord(JSON.stringify(r), file)).toEqual(r);
    expect(() => parseMachineRecord(JSON.stringify({ ...r, v: 2 }), file)).toThrow(
      "mac-a.machine.json: version 2, and this release reads v: 1",
    );
    expect(() => parseMachineRecord("{ nope", file)).toThrow(/^mac-a\.machine\.json: not JSON/);
    expect(() => parseMachineRecord("[]", file)).toThrow("mac-a.machine.json: must hold one JSON object");
  });
});

describe("machineDue", () => {
  const record = machineRecordOf(facts());
  const state = { at: NOW, hash: machineHash(record) };
  const later = (/** @type {number} */ ms, over = {}) => machineRecordOf(facts({ now: NOW + ms, ...over }));
  const changed = { lanes: { cap: 3, running: 2 } };

  it("fires on the first write", () => expect(machineDue(undefined, record, NOW)).toBe("changed"));

  it("fires on a change only after 5 minutes", () => {
    expect(machineDue(state, later(CHANGED_MS - 1, changed), NOW + CHANGED_MS - 1)).toBeNull();
    expect(machineDue(state, later(CHANGED_MS, changed), NOW + CHANGED_MS)).toBe("changed");
  });

  it("with nothing changed but `at`, fires on the 30-minute heartbeat", () => {
    expect(machineDue(state, later(CHANGED_MS), NOW + CHANGED_MS)).toBeNull();
    expect(machineDue(state, later(HEARTBEAT_MS - 1), NOW + HEARTBEAT_MS - 1)).toBeNull();
    expect(machineDue(state, later(HEARTBEAT_MS), NOW + HEARTBEAT_MS)).toBe("heartbeat");
  });
});

describe("machineStep and machinesNow against a temp bare store", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let remote;
  /** @type {ReturnType<typeof storeFor>} */ let store;
  /** @type {ReturnType<typeof storeFor>} */ let reader;

  beforeAll(() => {
    root = realpathSync(tempDir("fleet-machine-"));
    remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    store = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-a") } });
    reader = storeFor(remote, { env: { RISA_INBOX_STORE: join(root, "clones-mac-b") } });
  });
  afterAll(() => removeTemp(root));

  const commits = () =>
    Number(execFileSync("git", ["-C", remote, "rev-list", "--count", "--all"], { encoding: "utf8" }));

  /** One step at NOW+MS; how often build ran. */
  const step = (/** @type {any} */ state, /** @type {number} */ ms, over = {}, opts = {}) => {
    let built = 0;
    const r = machineStep({
      store,
      machine: "mac-a",
      state,
      build: () => (built++, machineRecordOf(facts({ now: NOW + ms, ...over }))),
      now: NOW + ms,
      ...opts,
    });
    return { ...r, built };
  };

  it("writes the record, and a second step with nothing changed writes nothing", () => {
    const first = step(undefined, 0);
    expect(first.lines).toEqual(["fleet: wrote mac-a.machine.json (changed)"]);
    expect(first.state.at).toBe(NOW);
    const text = /** @type {string} */ (reader.read("mac-a.machine.json"));
    expect(parseMachineRecord(text, "mac-a.machine.json").lanes).toEqual({ cap: 3, running: 1 });
    const count = commits();

    // Before 5 minutes: nothing built. At 5 with nothing changed: built, nothing written.
    expect(step(first.state, CHANGED_MS - 1)).toEqual({ lines: [], state: first.state, built: 0 });
    const quiet = step(first.state, CHANGED_MS);
    expect(quiet).toEqual({ lines: [], state: first.state, built: 1 });
    expect(commits()).toBe(count);

    // A change after 5 minutes is written; nothing changed is written again at 30.
    const moved = step(first.state, CHANGED_MS, { lanes: { cap: 3, running: 2 } });
    expect(moved.lines).toEqual(["fleet: wrote mac-a.machine.json (changed)"]);
    const beat = step(moved.state, CHANGED_MS + HEARTBEAT_MS, { lanes: { cap: 3, running: 2 } });
    expect(beat.lines).toEqual(["fleet: wrote mac-a.machine.json (heartbeat)"]);
    expect(commits()).toBe(count + 2);
  });

  it("a dry run writes nothing and keeps the state", () => {
    const count = commits();
    const r = step(undefined, 0, {}, { dryRun: true });
    expect(r.lines).toEqual(["fleet: would write mac-a.machine.json (changed)"]);
    expect(r.state).toEqual({});
    expect(commits()).toBe(count);
  });

  it("a store that can't be reached is one line and the state as it was", () => {
    const gone = storeFor(join(root, "nowhere.git"), {
      env: { RISA_INBOX_STORE: join(root, "clones-gone") },
    });
    const old = { at: NOW - HEARTBEAT_MS, hash: "h" };
    const r = machineStep({
      store: gone,
      machine: "mac-a",
      state: old,
      build: () => machineRecordOf(facts()),
      now: NOW,
    });
    expect(r.lines).toEqual([
      expect.stringMatching(/^fleet: couldn't write mac-a\.machine\.json \(.*\); tried again next due tick$/),
    ]);
    expect(r.state).toBe(old);
  });

  it("machinesNow reads the last fetched copy and drops a 61-minute-old record", () => {
    const write = (/** @type {string} */ name, /** @type {number} */ at) =>
      store.write(
        machineFileFor(name),
        () => `${JSON.stringify(machineRecordOf(facts({ machine: name, now: at })))}\n`,
        `fleet: ${name}`,
        { log: () => {} },
      );
    expect(STALE_MS).toBe(60 * 60_000);
    const now = NOW + 2 * HEARTBEAT_MS;
    write("mac-b", now - 61 * 60_000);
    write("mac-c", now - 59 * 60_000);
    store.write("mac-d.machine.json", () => "{ not json", "fleet: mac-d", { log: () => {} });
    reader.read("mac-c.machine.json"); // the fetch: machinesNow itself never fetches
    const all = machinesNow({ store: reader, now });
    expect(all["mac-b"]).toBeUndefined();
    expect(all["mac-c"]?.machine).toBe("mac-c");
    expect(all["mac-d"]).toBeUndefined();
    // Told apart from one that isn't there, for who asks (RISA-5484): not an old one, of another version too; one that
    // doesn't say when it was written may be fresh.
    const newer = (/** @type {number} */ at) => () =>
      `${JSON.stringify({ v: 2, at: new Date(at).toISOString() })}\n`;
    store.write("mac-e.machine.json", newer(now), "fleet: mac-e", { log: () => {} });
    store.write("mac-f.machine.json", newer(now - 61 * 60_000), "fleet: mac-f", { log: () => {} });
    store.write("mac-g.machine.json", () => `{"v":1,"machine":"mac-g","at":"soon"}\n`, "fleet: mac-g", {
      log: () => {},
    });
    reader.read("mac-c.machine.json");
    /** @type {string[]} */
    const unread = [];
    expect(Object.keys(machinesNow({ store: reader, now, unread: (why) => unread.push(why) }))).toContain(
      "mac-c",
    );
    expect(unread.map((why) => why.split(":")[0])).toEqual([
      "mac-d.machine.json",
      "mac-e.machine.json",
      "mac-g.machine.json",
    ]);
    // An hour back, mac-b's record was fresh.
    expect(machinesNow({ store: reader, now: now - 2 * 60_000 })["mac-b"]?.machine).toBe("mac-b");

    // One record lost, or without the lists a start is placed by: that one is named, the rest stand.
    const torn = (/** @type {Record<string, () => string | null>} */ files) => ({
      names: reader.names,
      read: (/** @type {string} */ f, /** @type {any} */ o) => (f in files ? files[f]() : reader.read(f, o)),
    });
    const why = (/** @type {any} */ from) => {
      /** @type {string[]} */
      const said = [];
      return { said, found: Object.keys(machinesNow({ store: from, now, unread: (w) => said.push(w) })) };
    };
    const lost = () => {
      throw new Error("its blob is gone");
    };
    const bare = () => JSON.stringify({ v: 1, machine: "mac-e", at: new Date(now).toISOString() });
    const part = why(torn({ "mac-d.machine.json": lost, "mac-e.machine.json": bare }));
    expect(part.found).toContain("mac-c");
    expect(part.said.filter((w) => /^mac-[de]/.test(w))).toHaveLength(2);
    // Where the records are kept can't be told: none is known, and a caller that doesn't ask is answered as before.
    const marker = torn({ "fleet-live.json": () => "{" });
    expect(() => why(marker)).toThrow(/fleet-live/);
    expect(Object.keys(machinesNow({ store: marker, now }))).toContain("mac-c");
    // Read once: a marker lost right after it was read can't turn the hub's records into the store's.
    let reads = 0;
    const flaky = torn({ "fleet-live.json": () => (reads++ ? lost() : null) });
    expect(why(flaky).found).toContain("mac-c");
    expect(reads).toBe(1);
    // Lists whose entries say nothing a start is placed by, as good as none.
    const odd = (/** @type {object} */ o) => () =>
      JSON.stringify({
        v: 1,
        machine: "mac-e",
        at: new Date(now).toISOString(),
        tags: [],
        projects: [],
        ...o,
      });
    for (const o of [
      { projects: [{ project: "bakery" }] },
      { projects: [null] },
      { tags: [7] },
      { machine: undefined },
    ])
      expect(why(torn({ "mac-e.machine.json": odd(o) })).said.join(), JSON.stringify(o)).toContain("mac-e");

    /** @type {any[]} */
    const opts = [];
    const spy = {
      names: (/** @type {any} */ o) => (opts.push(o), reader.names(o)),
      read: (/** @type {string} */ f, /** @type {any} */ o) => (opts.push(o), reader.read(f, o)),
    };
    machinesNow({ store: spy, now });
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.every((o) => o?.fetch === false)).toBe(true);
  });
});

// ---- the tick ----------------------------------------------------------------

describe("the tick's machine step", () => {
  useDispatchRepo();

  /** A stand-in for fleet's door, no lease in use: KEEPS says this repo is the machine's inbox keeper. */
  const leadIs = (/** @type {boolean} */ keeps) =>
    leadDoor(
      {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
        inboxKeeper: () => ({ main: keeps ? fixtureMain : "/fictional/git/pantry" }),
      },
      {},
      "mac-a",
    );

  /** A stand-in fleet module recording each machine record built; the real builder. */
  const fleetOf = () => {
    /** @type {any[]} */
    const built = [];
    return {
      built,
      targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
      charterOf: () => null,
      digestOf: (/** @type {any} */ i) => i,
      digestStep: (/** @type {any} */ o) => ({ lines: [], state: o.state ?? {} }),
      machineRecordOf,
      readyAll: () => [{ project: "pantry", main: "/fictional/git/pantry", ready: true, why: [] }],
      machineStep: (/** @type {any} */ o) => {
        built.push({ machine: o.machine, record: o.build() });
        return { lines: ["fleet: would write mac-a.machine.json (changed)"], state: o.state ?? {} };
      },
    };
  };

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv);
    cwd = process.cwd();
    process.chdir(fixtureMain);
    setRows([{ topic: "alpha", state: "planned" }]);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const dryTick = async (/** @type {Record<string, any>} */ opts) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...fixtureEnv, RISA_MACHINE_NAME: "mac-a" };
    return tick(pathsOf(fixtureMain, env), { env, say: () => {}, dryRun: true, ...opts }).lines;
  };

  it("asks a hub that is down once a tick, and tells every caller (RISA-5466)", () => {
    // The marker's reads are counted too: a hub just found down isn't asked again, tick or no tick.
    let [asked, markers] = [0, 0];
    const hub = () => {
      asked++;
      throw new HubDown("the hub is unreachable");
    };
    const from = {
      repo: "git@example.com:fictional/inbox.git",
      names: () => [],
      read: () => {
        markers++;
        return JSON.stringify({ v: 1, kinds: ["machines"] });
      },
    };
    const ask = () => machinesNow({ store: from, now: NOW, hub, log: () => {}, unread: () => {} });
    withTickMemo(() => {
      expect(ask).toThrow(/hub can't serve the machines/);
      expect(ask).toThrow(/hub can't serve the machines/);
    });
    expect([asked, markers]).toEqual([1, 1]);
  });

  it("the inbox keeper's dispatcher builds and steps the record", async () => {
    const f = fleetOf();
    const lines = await dryTick({ home: leadIs(true), fleet: f });
    expect(lines).toContain("fleet: would write mac-a.machine.json (changed)");
    expect(f.built).toHaveLength(1);
    const { machine, record } = f.built[0];
    expect(machine).toBe("mac-a");
    expect(record).toMatchObject({ v: 1, machine: "mac-a", lanes: { cap: null, running: 0 }, tags: [] });
    expect(record.accounts).toHaveLength(1);
    expect(record.projects).toEqual([{ project: "pantry", ready: true, why: [] }]);
    expect(typeof record.load.cores).toBe("number");
  });

  it("another repo's dispatcher writes no record", async () => {
    const f = fleetOf();
    const lines = await dryTick({ home: leadIs(false), fleet: f });
    expect(lines.join("\n")).not.toMatch(/machine\.json/);
    expect(f.built).toEqual([]);
  });
});
