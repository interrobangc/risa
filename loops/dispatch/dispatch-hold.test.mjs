// The dispatcher pause that lifts when an item ships (chore-automation slice 4): the pure
// holdLifts and untilId, the --until argument, and a tick in this process over
// dispatch-fixture.mjs's repo with an injected release listing. And the sync of the machine's copy
// with the hub's pause (syncPause) over a temp state file and an in-memory hub
// call, then through the tick. Projects, items and releases are fictional.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { backlogIds, storeNameOf } from "../config/config.ts";
import { holdLifts, untilId } from "../scheduling/pause.ts";
import { parse } from "../dispatch.mjs";
import { HUB_RESUMED, lastResume } from "./resume-line.ts";
import { HubDown } from "../store/hub-db.ts";
import { ORDERS, ledgerStore } from "../test-support/ledger-store.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  asks,
  dispatch,
  dstate,
  env,
  loops,
  main,
  root,
  scripts,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";
import { syncPause } from "./pause-here.ts";
import { logEntry } from "./log.ts";
import { lineWith } from "../test-support/line-with.ts";

const load = createRequire(import.meta.url);
const IDS = backlogIds({ backlog: { idPrefix: "RISA", formerIdPrefix: "B" } });

/** A fictional release record. */
const rel = (/** @type {string} */ version, /** @type {string[]} */ items, project = "risa") => ({
  project,
  version,
  commit: `c0ffee${version.replace(/\D/g, "")}`,
  items,
});

describe("holdLifts", () => {
  const releases = [
    rel("0.7.2", ["RISA-1403", "RISA-9"]),
    rel("0.7.1", ["RISA-1403"]),
    rel("0.7.0", ["RISA-1"]),
  ];

  it("is null for no pause or a pause without until", () => {
    expect(holdLifts(null, releases)).toBeNull();
    expect(holdLifts({ at: "2026-11-01T00:00:00Z", why: "by hand" }, releases)).toBeNull();
  });

  it("is null when no release carries the item", () => {
    expect(holdLifts({ until: "RISA-77" }, releases)).toBeNull();
    expect(holdLifts({ until: "RISA-77" }, [])).toBeNull();
  });

  it("names the lowest release carrying the item", () => {
    expect(holdLifts({ until: "RISA-1403" }, releases)?.version).toBe("0.7.1");
  });
});

describe("untilId", () => {
  it("takes an id, and a former-prefix id as its current one", () => {
    expect(untilId("RISA-1403", IDS)).toBe("RISA-1403");
    expect(untilId("risa-1403", IDS)).toBe("RISA-1403");
    expect(untilId("B-772", IDS)).toBe("RISA-772");
  });

  it("refuses a bare number and anything not an id", () => {
    expect(untilId("1403", IDS)).toBeNull();
    expect(untilId("X-1", IDS)).toBeNull();
    expect(untilId(undefined, IDS)).toBeNull();
  });
});

describe("--until", () => {
  it("goes with --pause, its why after the id", () => {
    expect(parse(["--pause", "--until", "B-772", "waiting on the fix"], IDS)).toMatchObject({
      pause: "waiting on the fix",
      until: "RISA-772",
    });
    expect(parse(["--pause", "held", "--until", "RISA-5"], IDS)).toMatchObject({
      pause: "held",
      until: "RISA-5",
    });
  });

  it("is refused without --pause, or with a bad id", () => {
    expect(() => parse(["--until", "RISA-5"], IDS)).toThrow(lineWith(/--until\b.*--pause\b/));
    expect(() => parse(["--pause", "--until", "1403"], IDS)).toThrow(/--until .*\bitem id\b/);
    expect(() => parse(["--pause", "--until"], IDS)).toThrow(/--until .*\bitem id\b/);
  });
});

/** An in-memory hub: its dispatch-pause rows by key, its calls' ops, and a hook run before each call. */
const memoryHub = () => {
  /** @type {Map<string, any>} */ const rows = new Map();
  /** @type {string[]} */ const ops = [];
  const h = {
    rows,
    ops,
    before: (/** @type {string} */ _op) => {},
    after: (/** @type {string} */ _op) => {},
    call: (/** @type {string} */ op, /** @type {any} */ a) => {
      ops.push(op);
      h.before(op);
      const was = rows.get(a.key);
      let out = /** @type {any} */ ({ written: true });
      if (op === "records.put") {
        if (a.ifAt !== undefined && (was?.at ?? null) !== a.ifAt) out = { written: false };
        else rows.set(a.key, a.record);
      } else if (op === "records.list")
        out = a.kind === "dispatch-pause" ? [...rows].map(([key, record]) => ({ key, record })) : [];
      else if (!was) out = { deleted: null };
      else if (a.notAfter && was.at > a.notAfter) out = { deleted: null, newer: was.at };
      else if (a.ifAt && was.at !== a.ifAt) out = { deleted: null };
      else {
        rows.delete(a.key);
        out = { deleted: was.at };
      }
      h.after(op);
      return out;
    },
  };
  return h;
};

describe("syncPause", () => {
  const T0 = "2026-12-01T09:00:00.000Z";
  const T1 = "2026-12-01T09:05:00.000Z";
  const ROW = { project: "bakery", at: T0, why: "release freeze", by: "bo", machine: "pantry" };
  const { project: _project, ...FROM_ROW } = { ...ROW, hub: true };
  const UNSENT = { at: T1, why: "oven", by: "coordinator", machine: "galley" };

  let hub = memoryHub();
  let file = "";
  const copy = () => JSON.parse(readFileSync(file, "utf8")).paused;
  const setCopy = (/** @type {any} */ paused) => writeFileSync(file, JSON.stringify({ paused }));
  /** One sync on the machine galley, a cache folder each: no quiet period hides the next call. */
  const sync = (/** @type {any} */ o = {}) =>
    syncPause({
      state: file,
      project: "bakery",
      machine: "galley",
      env: { HOME: join(file, ".."), RISA_HUB_URL: "" },
      follower: false,
      opts: { hub: hub.call, log: () => {}, dir: testTempDir("sync-hub-") },
      ...o,
    });
  const failing = (/** @type {string} */ on, /** @type {Error} */ error) => {
    hub.before = (op) => {
      if (op === on) throw error;
    };
  };

  beforeEach(() => {
    hub = memoryHub();
    file = join(testTempDir("sync-pause-"), ".dispatch.json");
    setCopy(null);
  });

  it("copies the hub's row, then its removal, each said once", () => {
    hub.rows.set("bakery", ROW);
    const said = sync();
    expect(said).toHaveLength(1);
    for (const part of ["bo", "pantry", "release freeze"]) expect(said[0]).toContain(part);
    expect(copy()).toEqual(FROM_ROW);
    expect(sync()).toEqual([]);
    hub.rows.clear();
    const lines = sync();
    expect(lines).toHaveLength(1);
    expect(copy()).toBeNull();
    const at = Date.parse(T1);
    const p = { loops: join(file, ".."), log: join(file, "..", ".dispatch.log") };
    logEntry(p, ["asks: 1 reports expired, 0 archived", ...lines], at);
    logEntry(p, ["nothing: no row to start", "resumed"], at + 60_000);
    expect(lastResume(p.log)).toBe(at);
    logEntry(p, lines, at + 120_000);
    expect(lastResume(p.log)).toBe(at + 120_000);
  });

  it.each([
    ["down", new HubDown("unplugged"), 0],
    ["failing", new Error("no such op"), 1],
  ])("with the hub %s, keeps a pause and keeps none", (_name, error, said) => {
    failing("records.list", error);
    for (const paused of [FROM_ROW, UNSENT, null]) {
      setCopy(paused);
      expect(sync()).toHaveLength(said);
      expect(copy()).toEqual(paused);
    }
  });

  it("keeps a pause whose row can't be read, and says so", () => {
    setCopy(FROM_ROW);
    hub.rows.set("bakery", { why: "no time" });
    const said = sync();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("bakery");
    expect(copy()).toEqual(FROM_ROW);
  });

  it("sends an unsent pause up with its own time and why, an older release's as by hand", () => {
    setCopy(UNSENT);
    const said = sync();
    expect(said).toHaveLength(1);
    for (const part of ["oven", T1]) expect(said[0]).toContain(part);
    expect(hub.rows.get("bakery")).toEqual({ ...UNSENT, project: "bakery" });
    expect(copy()).toEqual({ ...UNSENT, hub: true });
    expect(sync()).toEqual([]);

    hub.rows.clear();
    setCopy({ at: T0, why: "freeze", until: "BAK-4" });
    sync();
    expect(hub.rows.get("bakery")).toMatchObject({
      at: T0,
      until: "BAK-4",
      by: "by hand",
      machine: "galley",
    });
  });

  it("lets the hub's row stand over an unsent pause, unless only the row waits for an item", () => {
    hub.rows.set("bakery", ROW);
    setCopy(UNSENT);
    sync();
    expect([hub.rows.get("bakery"), copy()]).toEqual([ROW, FROM_ROW]);

    hub.rows.set("bakery", { ...ROW, until: "BAK-4" });
    setCopy({ ...FROM_ROW, until: "BAK-4", pending: { at: T1, why: "oven", by: "coordinator" } });
    sync();
    expect(hub.rows.get("bakery")).toEqual({ ...UNSENT, project: "bakery" });
    expect(copy()).toEqual({ ...UNSENT, hub: true });
  });

  it("sends an outage's pause up where the hub's was lifted meanwhile", () => {
    setCopy({ ...FROM_ROW, pending: { at: T1, why: "oven", by: "coordinator" } });
    expect(sync()).toHaveLength(1);
    expect(hub.rows.get("bakery")).toMatchObject({ at: T1, why: "oven" });
    expect(copy()).toEqual({ ...UNSENT, hub: true });
  });

  it("leaves a pause unsent when the send fails", () => {
    for (const [error, said] of /** @type {[Error, number][]} */ ([
      [new HubDown("unplugged"), 0],
      [new Error("disk full"), 1],
    ])) {
      setCopy(UNSENT);
      failing("records.put", error);
      expect(sync()).toHaveLength(said);
      expect(copy()).toEqual(UNSENT);
    }
  });

  it("never sends over a pause another machine set since the row was read", () => {
    const unsent = { ...UNSENT, until: "BAK-4" };
    for (const read of [null, { ...ROW, at: T0, until: "BAK-9" }]) {
      hub = memoryHub();
      if (read) hub.rows.set("bakery", read);
      setCopy(read ? UNSENT : unsent);
      const freeze = { ...ROW, at: "2026-12-01T09:06:00.000Z" };
      hub.after = (op) => {
        if (op === "records.list") hub.rows.set("bakery", freeze);
      };
      expect(sync()).toHaveLength(1);
      expect([hub.rows.get("bakery"), copy()]).toEqual([freeze, read ? UNSENT : unsent]);
      hub.after = () => {};
      sync();
      expect([hub.rows.get("bakery"), copy()]).toEqual([freeze, { ...FROM_ROW, at: freeze.at }]);
    }
  });

  it("doesn't overwrite a pause given while the row is read", () => {
    const given = { ...UNSENT, hub: true };
    hub.after = () => setCopy(given);
    expect(sync()).toEqual([]);
    expect(copy()).toEqual(given);
    setCopy(FROM_ROW);
    sync();
    expect(copy()).toEqual(given);
  });

  describe("a command given while an unsent pause is being sent", () => {
    /** The copy becomes NOW once the first put is on the hub. */
    const during = (/** @type {any} */ now) => {
      hub.after = (op) => {
        if (op !== "records.put") return;
        hub.after = () => {};
        setCopy(now);
      };
    };

    it("a resume leaves no row", () => {
      setCopy(UNSENT);
      during(null);
      sync();
      expect([hub.rows.has("bakery"), copy()]).toEqual([false, null]);
    });

    it("a resume leaves another machine's older endless pause, put over the one sent (RISA-3530)", () => {
      setCopy({ ...UNSENT, until: "BAK-4" });
      hub.after = (op) => {
        if (op !== "records.put") return;
        hub.after = () => {};
        hub.rows.set("bakery", ROW);
        setCopy(null);
      };
      sync();
      expect(hub.rows.get("bakery")).toEqual(ROW);
      sync();
      expect(copy()).toEqual(FROM_ROW);
    });

    it("a dropped outage pause puts the hub's own row back", () => {
      const row = { ...ROW, until: "BAK-4" };
      const kept = { ...FROM_ROW, until: "BAK-4" };
      hub.rows.set("bakery", row);
      setCopy({ ...kept, pending: { at: T1, why: "oven" } });
      during(kept);
      sync();
      expect([hub.rows.get("bakery"), copy()]).toEqual([row, kept]);
    });

    it("a row another machine set since the send stands over the one put back", () => {
      const freeze = { ...ROW, at: "2026-12-01T09:06:00.000Z" };
      const kept = { ...FROM_ROW, until: "BAK-4" };
      hub.rows.set("bakery", { ...ROW, until: "BAK-4" });
      setCopy({ ...kept, pending: { at: T1, why: "oven" } });
      hub.after = (op) => {
        if (op !== "records.put") return;
        hub.after = () => {};
        hub.rows.set("bakery", freeze);
        setCopy(kept);
      };
      sync();
      expect(hub.rows.get("bakery")).toEqual(freeze);
    });

    it("a newer pause stays on the hub", () => {
      const newer = { at: "2026-12-01T10:00:00.000Z", why: "fire", by: "bo", machine: "galley" };
      setCopy({ ...UNSENT, until: "BAK-4" });
      during({ ...newer, hub: true });
      sync();
      expect(hub.rows.get("bakery")).toEqual({ ...newer, project: "bakery" });
    });
  });

  it("marks this machine as a follower once, again only after a failure", () => {
    failing("records.put", new Error("disk full"));
    const said = sync({ follower: true });
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("disk full");
    hub.before = () => {};
    expect(sync({ follower: true })).toEqual([]);
    expect(hub.rows.get("bakery/galley")).toMatchObject({ project: "bakery", machine: "galley" });
    const puts = () => hub.ops.filter((op) => op === "records.put").length;
    const n = puts();
    sync({ follower: true });
    expect(puts()).toBe(n);
  });

  it("makes no hub call without a project name, or with no hub configured", () => {
    setCopy(FROM_ROW);
    expect(sync({ project: null })).toEqual([]);
    expect(sync({ opts: { log: () => {}, dir: testTempDir("sync-hub-") } })).toEqual([]);
    expect(hub.ops).toEqual([]);
    expect(copy()).toEqual(FROM_ROW);
  });
});

// One repo for both blocks: its copy of the tool is most of what they cost.
describe("in the dispatcher's repo", () => {
  useDispatchRepo();

  describe("the tick lifts the pause when its item ships", () => {
    // The tick reads some facts through process.env and the current folder, as a dispatcher
    // in the fixture's main checkout would (dispatch-watcher.test.mjs does the same).
    /** @type {NodeJS.ProcessEnv} */
    let saved = {};
    let cwd = "";
    beforeEach(() => {
      saved = { ...process.env };
      Object.assign(process.env, env);
      cwd = process.cwd();
      process.chdir(main);
    });
    afterEach(() => {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    });

    const PAUSED = { at: "2026-11-30T09:00:00Z", why: "until RISA-1403 ships", until: "RISA-1403" };
    const pause = () => writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused: PAUSED }));
    const reports = () =>
      existsSync(asks)
        ? readdirSync(asks)
            .filter((f) => f.endsWith(".json"))
            .map((f) => JSON.parse(readFileSync(join(asks, f), "utf8")))
            .filter((a) => a.session === "dispatch-hold")
        : [];

    /** One tick in this process with LIST as the release listing, HUB its hub call if given; its lines. */
    const tickWith = async (/** @type {() => any[]} */ list, /** @type {any} */ hub = null) => {
      // Node's own loader, as the fixture's: Vitest's would transform the copy's six hundred modules.
      const { pathsOf, tick } = load(scripts("dispatch.mjs"));
      const e = { ...env, RISA_CONFIG: process.env.RISA_CONFIG };
      let calls = 0;
      const releases = () => {
        calls++;
        return list();
      };
      const r = tick(pathsOf(main, e), { env: e, say: () => {}, releases, hub });
      return { lines: r.lines.join("\n"), calls, action: r.action };
    };

    it(
      "clears a pause whose item a release carries and files one report",
      async () => {
        pause();
        const { lines, calls } = await tickWith(() => [
          rel("0.7.1", ["RISA-1403"]),
          rel("0.7.0", ["RISA-2"]),
        ]);
        expect(calls).toBe(1);
        expect(lines).toEqual(lineWith(/^pause lifted: .*\bRISA-1403\b.*\bv0\.7\.1\b/));
        expect(dstate().paused).toBeNull();
        const filed = reports();
        expect(filed).toHaveLength(1);
        expect(filed[0].text).toContain("RISA-1403 is in risa v0.7.1");
      },
      scaledWait(60_000),
    );

    it(
      "keeps the pause when no release carries the item",
      async () => {
        pause();
        const { lines } = await tickWith(() => [rel("0.7.0", ["RISA-2"])]);
        expect(lines).not.toContain("pause lifted");
        expect(dstate().paused).toEqual(PAUSED);
        expect(reports()).toHaveLength(0);
      },
      scaledWait(60_000),
    );

    it(
      "keeps the pause and logs one line when the hub is down",
      async () => {
        pause();
        const { lines } = await tickWith(() => {
          throw new HubDown("the hub can't serve the releases");
        });
        expect(lines.split("\n").filter((l) => l.startsWith("pause kept:"))).toEqual([
          lineWith(/^pause kept: /, "RISA-1403", "the hub can't serve the releases"),
        ]);
        expect(dstate().paused).toEqual(PAUSED);
        expect(reports()).toHaveLength(0);
      },
      scaledWait(60_000),
    );

    it(
      "reads no releases for a pause without until",
      async () => {
        writeFileSync(
          join(loops, ".dispatch.json"),
          JSON.stringify({ paused: { at: PAUSED.at, why: "by hand" } }),
        );
        const { calls } = await tickWith(() => [rel("0.7.1", ["RISA-1403"])]);
        expect(calls).toBe(0);
        expect(dstate().paused).toEqual({ at: PAUSED.at, why: "by hand" });
      },
      scaledWait(60_000),
    );

    it(
      "picks nothing while the hub holds a pause, and picks again once it is gone",
      async () => {
        const hub = memoryHub();
        const { pauseProject: projectOf } = await import("../scheduling/pause.ts");
        setRows([{ topic: "a", state: "planned" }]);
        hub.rows.set(projectOf(process.env) ?? "", { at: PAUSED.at, why: "freeze", machine: "pantry" });
        expect((await tickWith(() => [], hub.call)).action).toBe("none");
        expect(dstate().paused).toMatchObject({ why: "freeze", hub: true });
        hub.rows.clear();
        const { action, lines } = await tickWith(() => [], hub.call);
        expect(action, lines).toBe("start");
        expect(lines).toContain(HUB_RESUMED);
      },
      scaledWait(60_000),
    );

    it(
      "keeps a hub's pause when no hub is configured to lift it on",
      async () => {
        const paused = { ...PAUSED, hub: true };
        writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused }));
        const { lines } = await tickWith(() => [rel("0.7.1", ["RISA-1403"])]);
        expect(lines).toMatch(/^pause kept: .*\bhub's\b/m);
        expect(dstate().paused).toEqual(paused);
        expect(reports()).toHaveLength(0);
      },
      scaledWait(60_000),
    );

    it(
      "files the one report on the next tick when the lift's answer was lost",
      async () => {
        const hub = memoryHub();
        const { pauseProject: projectOf } = await import("../scheduling/pause.ts");
        hub.rows.set(projectOf(process.env) ?? "", PAUSED);
        hub.after = (op) => {
          if (op === "records.delete") throw new HubDown("timed out");
        };
        const list = () => [rel("0.7.1", ["RISA-1403"])];
        expect((await tickWith(list, hub.call)).lines).toContain("pause kept: couldn't lift");
        expect([hub.rows.has(projectOf(process.env) ?? ""), reports().length]).toEqual([false, 0]);
        hub.after = () => {};
        rmSync(join(root, "home", ".risa"), { recursive: true, force: true }); // no quiet period after the down hub
        expect((await tickWith(list, hub.call)).lines).toEqual(
          lineWith(/^pause lifted: .*\bRISA-1403\b.*\bv0\.7\.1\b/),
        );
        expect(dstate().paused).toBeNull();
        expect(dstate()).not.toHaveProperty("pauseLifting");
        await tickWith(list, hub.call);
        expect(reports()).toHaveLength(1);
        // Its own lift got no answer: another machine or a person may have lifted it first (RISA-3529).
        expect(reports()[0].text).toContain("elsewhere");
      },
      scaledWait(120_000),
    );
  });

  describe("a pause on a standing order of the user's (RISA-5748)", () => {
    it(
      "is refused by the command where the order was dropped, and taken where it stands",
      () => {
        const project = storeNameOf(
          JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8")),
        );
        const extra = {
          ...ledgerStore(testTempDir("hold-order-"), project).env,
          RISA_SESSION_NAME: "backlog",
        };
        const pause = (/** @type {string} */ id) => dispatch(["--pause", "--order", id], extra);
        const no = pause(ORDERS.dropped);
        expect([no.status, no.stderr]).toEqual([1, expect.stringContaining("dropped")]);
        expect(existsSync(join(loops, ".dispatch.json")) && dstate().paused).toBeFalsy();
        const yes = pause(ORDERS.live);
        expect(yes.stderr).toBe("");
        expect(dstate().paused.why).toContain(ORDERS.live);
      },
      scaledWait(60_000),
    );
  });
});
