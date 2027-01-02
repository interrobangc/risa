// A moved project's outage in the dispatcher's tick (fleet-backlog slice 5): `tick` in this
// process over dispatch-fixture.mjs's repo, its backlog stub exiting 69 on demand
// (STUB_BACKLOG_EXIT) and the backlog's switch injected (`backlogHub`). The outage tick
// reads no backlog, says its line once, starts, plans and reopens nothing, keeps the
// standing memory and still resumes; the next full tick clears it. The digest's `running`
// from an injected tool folder. And the in-process readers on an unreadable backlog
// (storage/homes.ts mocked to throw HubDown). Projects, machines and items are fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import {
  T0,
  asks,
  calls,
  deadRecord,
  deadHeadless,
  wakeOf,
  wakes,
  dstate,
  env as fixtureEnv,
  loops,
  main,
  openCalls,
  root,
  scripts,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { digestOf } from "../fleet/fleet-digest.ts";
import { listAsks } from "../attention/door.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

// The in-process readers' backlog read: down when `home.down` (the hub's outage).
const home = vi.hoisted(() => ({ down: false }));
vi.mock("../../backlog/door.ts", async (load) => {
  const real = /** @type {any} */ (await load());
  const down = () => {
    throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { name: "HubDown" });
  };
  return {
    ...real,
    readBacklog: (/** @type {any[]} */ ...a) => (home.down ? down() : real.readBacklog(...a)),
  };
});

useDispatchRepo();

const DOWN = "backlog: the hub is down (connect ECONNREFUSED 127.0.0.1:1); nothing was read or written";
const NO_HUB =
  "backlog: orchard's backlog is on the hub and this machine has no hub configured (hub.url in ~/.risa/machine.json)";
const down = { STUB_BACKLOG_EXIT: "69", STUB_BACKLOG_ERR: DOWN };

/** A stand-in for fleet's door as the lead step reads it: this machine leads orchard. */
const homeHere = {
  INBOX_LEAD: "inbox",
  targetOf: () => ({ store: {}, project: "orchard" }),
  inboxKeeper: () => null,
  leadTick: () => ({ holds: true, since: "2026-12-01T09:00:00.000Z", took: false }),
  seatTick: () => ({ holds: true, since: "2026-12-01T09:00:00.000Z", took: false }),
  seatsNow: () => ({ seats: [] }),
  leadsNow: () => ({ orchard: { project: "orchard", machine: "galley", lapsed: false } }),
};

/** @type {NodeJS.ProcessEnv} */
let saved;
let cwd = "";
beforeEach(() => {
  saved = { ...process.env };
  Object.assign(process.env, fixtureEnv, { RISA_MACHINE_NAME: "galley", RISA_MESSAGES_WATCH: "off" });
  cwd = process.cwd();
  process.chdir(main);
  home.down = false;
});
afterEach(() => {
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** One tick in this process with EXTRA in its environment (the backlog child's too); its result. */
const tick = async (
  /** @type {Record<string, any>} */ opts = {},
  /** @type {Record<string, string>} */ extra = {},
) => {
  const { pathsOf, tick: run } = await import(scripts("dispatch.mjs"));
  for (const k of ["STUB_BACKLOG_EXIT", "STUB_BACKLOG_ERR"]) delete process.env[k];
  Object.assign(process.env, extra);
  const e = { ...process.env };
  return run(pathsOf(main, e), {
    env: e,
    say: () => {},
    releases: () => [],
    outage: null,
    fleet: null,
    home: homeHere,
    backlogHub: () => true,
    ...opts,
  });
};
const said = (/** @type {{ lines: string[] }} */ r, /** @type {string} */ line) =>
  r.lines.filter((l) => l === line).length;
const stateFile = () => join(loops, ".dispatch.json");

describe("a moved project's outage tick", () => {
  it(
    "reads no backlog, says its line once, starts, plans and reopens nothing, keeps the standing memory; the backlog back, a full tick",
    async () => {
      const { BACKLOG_HUB_DOWN_LINE } = await import(scripts("dispatch.mjs"));
      worktree("d", "prd/d");
      deadRecord("prd-d", { kind: "prd", topic: "d" });
      setRows([
        { topic: "a", state: "planned" },
        { topic: "p", state: "to-write", waiting: 2 },
        { topic: "d", state: "running" },
        // Its wave landed but the hub went before its row was marked done.
        { topic: "m", state: "planned", waiting: 0 },
      ]);
      const standing = { fixes: { items: ["RISA-3"], by: ["d"], parked: true } };
      writeFileSync(stateFile(), JSON.stringify({ standing }));
      const before = JSON.stringify(JSON.parse(readFileSync(stateFile(), "utf8")).standing);

      const first = await tick({}, down);
      expect(first.action).toBe("none");
      expect(said(first, BACKLOG_HUB_DOWN_LINE)).toBe(1);
      expect(openCalls()).toEqual([]);
      expect(calls("new")).toEqual([]);
      expect(dstate().lastTickAt).toBe(T0 * 1000);
      expect(dstate().hubDown).toBe(true);
      expect(JSON.stringify(dstate().standing)).toBe(before);

      const second = await tick({}, down);
      expect(said(second, BACKLOG_HUB_DOWN_LINE)).toBe(0);
      expect(openCalls()).toEqual([]);
      expect(calls("new")).toEqual([]);
      expect(JSON.stringify(dstate().standing)).toBe(before);

      const back = await tick({}, {});
      expect(dstate().hubDown).toBeUndefined();
      expect(back.lines.join("\n")).toEqual(lineWith(/^ {2}m: /, "prd set m flags+=done"));
      expect(calls("new").filter((c) => / m( |$)/.test(c))).toEqual([]);
      expect(openCalls().filter((c) => c.includes("m"))).toEqual([]);
    },
    scaledWait(60_000),
  );

  it("a session due to resume after its limit's reset is resumed", async () => {
    const usage = join(loops, ".usage");
    mkdirSync(usage, { recursive: true });
    writeFileSync(
      join(usage, "reader.json"),
      JSON.stringify({
        session: "reader",
        windows: {
          fiveHour: {
            percent: 10,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
    worktree("a", "prd/a");
    deadHeadless("prd-a");
    writeFileSync(
      join(usage, "prd-a.json"),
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
    const r = await tick({}, { ...down, RISA_USAGE_WATCH: "" });
    expect(r.action).toBe("resume");
    expect(wakes()).toEqual([wakeOf("prd-a")]);
    expect(openCalls()).toEqual([]);
  });

  it("with no hub configured here, its line carries the backlog command's own words", async () => {
    const r = await tick({}, { STUB_BACKLOG_EXIT: "69", STUB_BACKLOG_ERR: NO_HUB });
    expect(r.lines).toEqual(lineWith(/^backlog: orchard\b/, "hub.url", "~/.risa/machine.json"));
    expect(dstate().hubDown).toBe(true);
  });

  it("a project with no switch whose backlog command fails ends the tick as today", async () => {
    const r = await tick(
      { backlogHub: () => false },
      { STUB_BACKLOG_EXIT: "1", STUB_BACKLOG_ERR: "backlog: the registry is locked" },
    );
    expect(r.action).toBe("none");
    expect(r.lines.join("\n")).toEqual(lineWith(/^nothing: /, "the registry is locked"));
    expect(existsSync(stateFile()) ? dstate().hubDown : undefined).toBeUndefined();
  });
});

describe("a private store on a machine with no hub set (RISA-1827)", () => {
  it(
    "starts nothing, says once that no hub is set, and reports it once it has lasted, naming hub.url",
    async () => {
      const { loadHome } = await import(scripts("dispatch/project-load.ts"));
      // A config of its own: the fixture's is shared with every test beside this one (RISA-6102).
      const config = join(root, "config-no-hub.json");
      const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      const remote = join(root, "no-hub-store.git");
      expect(runGroup("git", ["init", "-q", "--bare", "-b", "main", remote], { limit: 30 }).status).toBe(0);
      writeFileSync(config, JSON.stringify({ ...fixture, inbox: { repo: remote, file: "x.md" } }));
      const extra = {
        RISA_CONFIG: config,
        RISA_HUB_URL: "",
        RISA_INBOX_STORE: join(root, "no-hub-clones"),
      };
      try {
        await loadHome({ ...process.env, RISA_CONFIG: config });
        setRows([{ topic: "a", state: "planned" }]);
        const own = { backlogHub: () => false, home: undefined, fleet: undefined };
        const first = await tick(own, extra);
        expect(first.lines.join("\n")).toEqual(lineWith("lead: ", "hub"));
        expect(dstate().leadNotice).toMatchObject({ told: false });
        const second = await tick(own, extra);
        expect(second.lines.join("\n")).not.toEqual(lineWith("lead: ", "hub"));
        const since = dstate().leadNotice.since - 11 * 60_000;
        writeFileSync(stateFile(), JSON.stringify({ ...dstate(), leadNotice: { since, told: false } }));
        expect((await tick(own, extra)).lines.join("\n")).toContain("lead: reported");
        expect((await tick(own, extra)).lines.join("\n")).not.toContain("lead: reported");
        const reports = listAsks(asks, { all: true }).filter((a) => a.text.includes("hub.url"));
        expect(reports).toHaveLength(1);
        expect(openCalls()).toEqual([]);
        expect(calls("new")).toEqual([]);
      } finally {
        await loadHome({ ...process.env, RISA_CONFIG: FIXTURE_CONFIG });
      }
    },
    scaledWait(60_000),
  );
});

// The watchdog stopped a dispatcher that ticked all through an outage: its failed ticks wrote no
// heartbeat, so it read as stuck (RISA-4565, RISA-4341).
describe("a failed gather's heartbeat", () => {
  const failing = { STUB_BACKLOG_EXIT: "1", STUB_BACKLOG_ERR: "backlog: couldn't fetch the store" };
  const outageFile = () => join(fixtureEnv.HOME ?? "", ".risa", "hub-outage.json");
  afterEach(() => rmSync(outageFile(), { force: true }));

  it("is written while the hub is down, and not while it is up", async () => {
    const opts = { backlogHub: () => false };
    const hub = { ...failing, RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" };
    writeFileSync(stateFile(), JSON.stringify({ lastTickAt: 1 }));
    await tick(opts, hub);
    expect(dstate().lastTickAt).toBe(1);

    const at = new Date(T0 * 1000).toISOString();
    mkdirSync(join(fixtureEnv.HOME ?? "", ".risa"), { recursive: true });
    writeFileSync(outageFile(), JSON.stringify({ failures: 2, since: at, lastCheck: at, raisedAt: at }));
    await tick(opts, hub);
    expect(dstate().lastTickAt).toBe(T0 * 1000);
  });
});

describe("the digest's running release", () => {
  /** The digest a full tick builds for a config with PIN, the dispatcher in TOOLROOT. */
  const built = async (/** @type {string | null} */ pin, /** @type {string} */ toolRoot) => {
    const config = join(root, `config-${pin ?? "none"}.json`);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    delete fixture.risaVersion;
    writeFileSync(config, JSON.stringify({ ...fixture, ...(pin ? { risaVersion: pin } : {}) }));
    /** @type {any[]} */
    const out = [];
    const fleet = {
      targetOf: () => ({ store: { write: () => null }, project: "orchard" }),
      charterOf: () => null,
      digestOf,
      digestStep: (/** @type {any} */ o) => {
        out.push(o.build());
        return { lines: [], state: { at: o.now } };
      },
    };
    await tick({ fleet, toolRoot, backlogHub: () => false }, { RISA_CONFIG: config });
    expect(out).toHaveLength(1);
    return out[0];
  };

  it("is the tool folder's release in a release folder, null from a checkout, pinned or not", async () => {
    const release = join(fixtureEnv.HOME ?? "", ".risa", "releases", "v0.9.4");
    mkdirSync(release, { recursive: true });
    for (const pin of ["0.9.2", null]) {
      expect((await built(pin, release)).running).toBe("v0.9.4");
      expect((await built(pin, main)).running).toBeNull();
    }
    expect((await built("0.9.2", main)).release).toBe("0.9.2");
  });
});

describe("the in-process readers on an unreadable backlog", () => {
  it("the asks' tidy names no done or settled topic, and the done topics count none from the archive", async () => {
    home.down = true;
    const { tidyFacts } = await import("../landing/tidy-facts.ts");
    const { loadConfig } = await import("../config/config.ts");
    const facts = await tidyFacts(main, { config: loadConfig().config });
    expect([...facts.doneTopics]).toEqual([]);
    expect([...facts.settledTopics]).toEqual([]);
    const { doneTopicsFor } = await import("../dispatch.mjs");
    const rows = [
      { topic: "a", flags: ["done"], state: "done" },
      { topic: "b", flags: [], state: "planned" },
    ];
    expect([...doneTopicsFor(main, rows, process.env)]).toEqual(["a"]);
  });
});
