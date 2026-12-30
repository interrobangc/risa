// `dispatch --pause` and `--resume` (scheduling's pauseCommand) over temp checkouts and an
// in-memory hub call, and the lift of a pause that waits for an item (step-hold.ts) on the
// same; and the command as a child process against a hub of the file's own. Projects, machines and
// items are fictional.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { lastResume } from "./resume-line.ts";
import { HubDown } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { holdStep } from "./step-calls-fixture.ts";
import { parse } from "./args.ts";
import { pauseCommand, syncPause } from "./pause-here.ts";
import { logEntry } from "./log.ts";
import { pathsOf } from "./state.ts";
import { syncHubPause } from "./watchdog-notices.ts";
import { childEnv } from "../test-support/test-env.mjs";

const NOW = Date.parse("2026-12-01T09:00:00Z");
const AT = new Date(NOW).toISOString();
const LATER = "2026-12-01T10:00:00.000Z";

/** @type {string} */ let root;
/** @type {NodeJS.ProcessEnv} */ let env;
/** The hub's rows, `<kind> <key>` to { record, at }. @type {Map<string, any>} */ let rows;
let down = false;

const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
  if (down) throw new HubDown("unplugged");
  const id = `${a.kind} ${a.key}`;
  if (op === "records.put") return void rows.set(id, { record: a.record, at: a.at });
  if (op === "records.list")
    return [...rows]
      .filter(([k]) => k.startsWith(`${a.kind} `))
      .map(([k, v]) => ({ key: k.slice(a.kind.length + 1), record: v.record }));
  const row = rows.get(id);
  if (!row) return { deleted: null };
  if (a.notAfter && Date.parse(row.at) > Date.parse(a.notAfter)) return { deleted: null, newer: row.at };
  if (a.ifAt && row.at !== a.ifAt) return { deleted: null };
  rows.delete(id);
  return { deleted: row.at };
};

/** A checkout of project NAME, its ids' prefix PREFIX; its path. */
const checkout = (/** @type {string} */ name, /** @type {string} */ prefix) => {
  const dir = join(root, name);
  mkdirSync(join(dir, ".loops"), { recursive: true });
  const base = JSON.parse(readFileSync(new URL("../../risa.json", import.meta.url), "utf8"));
  delete base.inbox;
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...base, name, backlog: { ...base.backlog, idPrefix: prefix } }),
  );
  return dir;
};
const stateFile = (/** @type {string} */ name) => join(root, name, ".loops", ".dispatch.json");
const copy = (name = "bakery") =>
  existsSync(stateFile(name)) ? JSON.parse(readFileSync(stateFile(name), "utf8")).paused : undefined;
const setCopy = (/** @type {any} */ paused) => writeFileSync(stateFile("bakery"), JSON.stringify({ paused }));
const onHub = (name = "bakery") => rows.get(`dispatch-pause ${name}`)?.record;
const follow = (/** @type {string} */ name, /** @type {string} */ machine) =>
  rows.set(`dispatch-pause ${name}/${machine}`, { record: { project: name, machine, at: AT }, at: AT });

/** The command in bakery's checkout on the machine galley. */
const run = (/** @type {Partial<Parameters<typeof pauseCommand>[0]>} */ o) => {
  // A folder each: viaHub's quiet period after a down hub never hides the next call.
  const r = pauseCommand({
    // The user's own terminal, unless a case names a session.
    caller: null,
    main: join(root, "bakery"),
    env,
    now: NOW,
    hub,
    log: () => {},
    dir: testTempDir("pause-hub-"),
    ...o,
  });
  return { code: r.code, text: r.lines.join("\n") };
};

beforeEach(() => {
  root = testTempDir("pause-command-");
  rows = new Map();
  down = false;
  const here = [checkout("bakery", "BAK"), checkout("cellar", "CEL")];
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: here.map((path) => ({ path })) }));
  env = childEnv({
    PATH: process.env.PATH,
    HOME: root,
    RISA_CONFIG: join(root, "bakery", "risa.json"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "galley",
    RISA_SESSION_NAME: "baker",
  });
  // bakery and cellar run here; orchard only on the machine pantry.
  for (const [project, prefix, machine] of [
    ["bakery", "BAK", "galley"],
    ["cellar", "CEL", "galley"],
    ["orchard", "ORC", "pantry"],
  ])
    rows.set(`digest ${project}`, {
      record: { project, machine, release: "0.9.0", running: "0.9.1", items: { prefix } },
      at: AT,
    });
});

describe("with the hub up", () => {
  it("pauses and resumes a project with no checkout here", () => {
    follow("orchard", "pantry");
    expect(run({ pause: "frost", project: "orchard" })).toMatchObject({
      code: 0,
      text: expect.stringMatching(/^Dispatcher paused for orchard: frost/),
    });
    expect(onHub("orchard")).toEqual({
      project: "orchard",
      at: AT,
      why: "frost",
      by: "baker",
      machine: "galley",
    });
    expect(copy()).toBeUndefined();
    expect(run({ resume: true, project: "orchard" }).code).toBe(0);
    expect(onHub("orchard")).toBeUndefined();
  });

  it("writes the checkout's copy after the hub, and a resume clears both and an outage's pause", () => {
    expect(run({ pause: "flour", project: "cellar" }).code).toBe(0);
    expect(copy("cellar")).toMatchObject({
      at: AT,
      why: "flour",
      by: "baker",
      machine: "galley",
      hub: true,
    });
    expect(copy()).toBeUndefined();

    run({ pause: "oven" });
    setCopy({ ...copy(), pending: { at: AT, why: "brake" } });
    expect(run({ resume: true })).toMatchObject({
      code: 0,
      text: expect.stringMatching(/^Dispatcher resumed/),
    });
    expect([onHub(), copy()]).toEqual([undefined, null]);
    expect(lastResume(join(root, "bakery", ".loops", ".dispatch.log"))).toBe(NOW);
  });

  it("refuses an unknown project, writing nothing", () => {
    const before = rows.size;
    const r = run({ pause: "x", project: "attic" });
    expect(r.code).toBe(1);
    expect(r.text).toContain("bakery, cellar, orchard");
    expect(rows.size).toBe(before);
  });

  it("exits 1, the row written, when the digest's machine has no follower mark", () => {
    const r = run({ pause: "frost", project: "orchard" });
    expect(r.code).toBe(1);
    expect(r.text.split("\n").at(-1)).toBe(
      "orchard's dispatcher on pantry (release 0.9.1) hasn't shown it reads the hub's pause: run this on pantry too",
    );
    expect(onHub("orchard")).toMatchObject({ why: "frost" });
  });

  it("names another machine that only lists the project, and exits 0", () => {
    for (const machine of ["galley", "larder", "scullery"])
      rows.set(`machine ${machine}`, { record: { machine, projects: [{ project: "bakery" }] }, at: AT });
    follow("bakery", "scullery");
    const r = run({ pause: "oven" });
    expect(r.code).toBe(0);
    expect(r.text).toContain("larder");
    expect(r.text).not.toMatch(/scullery|galley/);
  });

  it("exits 1 when the hub goes after the pause is on it", () => {
    const r = run({
      pause: "oven",
      hub: (/** @type {string} */ op, /** @type {any} */ a) => {
        const out = hub(op, a);
        if (op === "records.put") down = true;
        return out;
      },
    });
    expect(r.code).toBe(1);
    expect(copy()).toMatchObject({ why: "oven", hub: true });
  });

  it("lifts again a pause a sync sent up while the resume lifted, else lifts once (RISA-3528)", () => {
    let lifts = 0;
    /** The hub, a watchdog's sync sending the unsent pause up just after the resume's first lift. */
    const racing = (/** @type {boolean} */ race) => (/** @type {string} */ op, /** @type {any} */ a) => {
      const out = hub(op, a);
      if (op === "records.delete" && ++lifts === 1 && race)
        syncPause({
          state: stateFile("bakery"),
          project: "bakery",
          machine: "galley",
          env,
          follower: false,
          opts: { hub, log: () => {}, dir: testTempDir("sync-hub-") },
        });
      return out;
    };
    setCopy({ at: AT, why: "oven", by: "baker", machine: "galley" });
    expect(run({ resume: true, hub: racing(true) }).code).toBe(0);
    expect([onHub(), copy(), lifts]).toEqual([undefined, null, 2]);

    lifts = 0;
    run({ pause: "oven" });
    expect(run({ resume: true, hub: racing(false) }).code).toBe(0);
    expect([onHub(), copy(), lifts]).toEqual([undefined, null, 1]);
  });

  it("takes another project's own item id in --until, never this one's", () => {
    follow("orchard", "pantry");
    expect(run({ pause: "", until: "BAK-4", project: "orchard" }).code).toBe(1);
    expect(onHub("orchard")).toBeUndefined();
    expect(run({ pause: "", until: "orc-4", project: "orchard" }).code).toBe(0);
    expect(onHub("orchard")).toMatchObject({ until: "ORC-4", why: "until ORC-4 ships" });
  });
});

describe("with the hub down", () => {
  beforeEach(() => void (down = true));

  it("keeps this project's pause here, unsent, and says who doesn't see it", () => {
    const r = run({ pause: "oven" });
    expect(r).toMatchObject({
      code: 0,
      text: expect.stringContaining("another machine doesn't see this pause"),
    });
    expect(copy()).toEqual({ at: AT, why: "oven", by: "baker", machine: "galley" });
  });

  it("pauses another project only where its dispatcher runs here", () => {
    expect(run({ pause: "flour", project: "cellar" })).toMatchObject({
      code: 1,
      text: expect.stringContaining("hub"),
    });
    expect(copy("cellar")).toBeUndefined();
    expect(run({ pause: "frost", project: "orchard" }).code).toBe(1);

    writeFileSync(join(root, "cellar", ".loops", ".dispatch.lock"), `${process.pid}\n`);
    expect(run({ pause: "", until: "BAK-4", project: "cellar" }).code).toBe(1);
    expect(copy("cellar")).toBeUndefined();
    expect(run({ pause: "", until: "CEL-4", project: "cellar" }).code).toBe(0);
    expect(copy("cellar")).toMatchObject({ until: "CEL-4" });
    expect(copy("cellar").hub).toBeUndefined();
  });

  it("lifts an unsent pause, and refuses with none here", () => {
    run({ pause: "oven" });
    expect(run({ resume: true }).code).toBe(0);
    expect(copy()).toBeNull();
    expect(run({ resume: true }).code).toBe(1);
    expect(run({ resume: true, project: "orchard" }).code).toBe(1);
  });

  it("keeps a pause beside the hub's, which a resume leaves after dropping only that one", () => {
    const hubs = { at: AT, why: "release freeze", by: "bo", machine: "pantry", hub: true };
    setCopy(hubs);
    expect(run({ pause: "oven" }).code).toBe(0);
    expect(copy()).toEqual({ ...hubs, pending: { at: AT, why: "oven", by: "baker" } });
    for (let i = 0; i < 2; i++) {
      const r = run({ resume: true });
      expect(r).toMatchObject({ code: 1, text: expect.stringContaining("release freeze") });
      expect(copy()).toEqual(hubs);
    }
    expect(lastResume(join(root, "bakery", ".loops", ".dispatch.log"))).toBeNull();
  });
});

describe("a session's pause needs the user's word (RISA-2636, RISA-5748)", () => {
  const resumedAt = (/** @type {string} */ at) =>
    logEntry(pathsOf(join(root, "bakery"), env), ["resumed"], Date.parse(at));
  const said = (/** @type {string} */ day) => `the user: "hold the queue" (${day})`;

  it.each(["coordinator", "backlog", "a session nobody knows"])(
    "%s quotes it, dated no earlier than the last resume, or writes nothing",
    (caller) => {
      const as = (/** @type {string} */ pause) => run({ pause, caller }).code;
      const before = rows.size;
      expect(as("x")).toBe(1);
      expect(run({ pause: "", until: "BAK-4", caller }).code).toBe(1);
      resumedAt("2026-12-05T12:00:00Z");
      for (const why of [said("2026-12-04"), "the user said hold it (2026-12-06)", 'the user: "hold it"'])
        expect(as(why)).toBe(1);
      expect([rows.size, copy()]).toEqual([before, undefined]);
      expect(as("the user: “hold it” (2026-12-06 08:00)")).toBe(0);
      expect(onHub()).toMatchObject({ by: caller });
    },
  );

  it("takes their standing order in its place, older than the resume, and names it in the pause and the log", () => {
    resumedAt("2026-12-05T12:00:00Z");
    const order = { caller: "backlog", order: "p7" };
    for (const [o, why] of /** @type {const} */ ([
      [{ pause: "" }, /p7/],
      [{ pause: "the oven smokes" }, /p7.*the oven smokes/],
      [{ pause: "", until: "BAK-4" }, /p7/],
    ])) {
      expect(run({ ...order, ...o }).code).toBe(0);
      expect(onHub().why).toMatch(why);
      const log = readFileSync(pathsOf(join(root, "bakery"), env).log, "utf8");
      expect(log.slice(log.lastIndexOf("paused"))).toMatch(why);
      run({ resume: true });
    }
  });

  it("judges no quote for a project with no checkout here, whose last resume can't be read; an order passes", () => {
    follow("orchard", "pantry");
    const there = { project: "orchard", caller: "backlog" };
    expect(run({ ...there, pause: said("2026-12-06") }).code).toBe(1);
    expect(onHub("orchard")).toBeUndefined();
    expect(run({ ...there, pause: "", order: "p7" }).code).toBe(0);
  });

  it.each([
    ['the user: "   " (2026-12-06)', 1],
    ['the user: "hold until 2026-12-31" (2026-12-04)', 1],
    ['the user, 2026-12-04: "hold it", as the fault of 2026-12-06 is back', 1],
    ['On 2026-12-04 the user said "hold it" until 2026-12-06', 1],
    ['the user: "hold it" (until 2026-12-06)', 1],
    ['the user: "hold it" (2026-99-99)', 1],
    ['the user: "hold it" (2027-02-29)', 1],
    // Of the resume's own day, but before it: the zone and the seconds' fraction count.
    ['the user: "hold it" (2026-12-05T10:00:00.000Z)', 1],
    ['the user: "hold it" (2026-12-05T10:00:00-05:00)', 0],
    ['the user: "hold it" (2026-12-05T12:00:00.500Z)', 0],
    ['the oven of 2026-11-30 smokes; the user: "hold it" (2026-12-06), until 2026-12-09', 0],
  ])("dates the quote by its own date, and takes no blank one: %s", (pause, code) => {
    resumedAt("2026-12-05T12:00:00Z");
    expect(run({ pause, caller: "backlog" }).code).toBe(code);
  });

  it("asks nothing of the user's own terminal", () => {
    resumedAt("2026-12-05T12:00:00Z");
    expect(run({ pause: "", caller: null }).code).toBe(0);
  });

  it("the parser takes --order with --pause alone", () => {
    expect(parse(["--pause", "--order", "p7"])).toMatchObject({
      pause: "",
      order: "p7",
    });
    expect(() => parse(["--resume", "--order", "p7"])).toThrow("--order goes with --pause");
    expect(() => parse(["--pause", "--resume", "--order", "p7"])).toThrow("--order goes with --pause");
    expect(() => parse(["--pause", "--order", "hold it"])).toThrow("--order takes");
  });
});

describe("the watchdog's sync of the hub's pause (RISA-3533)", () => {
  it("leaves the copy alone until this machine's dispatcher follows the hub's pause", async () => {
    rows.set("dispatch-pause bakery", {
      record: { at: AT, why: "frost", by: "bo", machine: "pantry" },
      at: AT,
    });
    const sync = () =>
      syncHubPause(join(root, "bakery"), env, { hub, log: () => {}, dir: testTempDir("sync-hub-") });
    writeFileSync(stateFile("bakery"), JSON.stringify({ pauseFollower: "pantry" }));
    expect(await sync()).toEqual([]);
    expect(copy()).toBeUndefined();
    writeFileSync(stateFile("bakery"), JSON.stringify({ pauseFollower: "galley" }));
    expect(await sync()).toHaveLength(1);
    expect(copy()).toMatchObject({ why: "frost", hub: true });
  });
});

it("with no hub configured, pauses this project as before and refuses another", () => {
  expect(run({ hub: undefined, pause: "oven" }).code).toBe(0);
  expect(copy()).toEqual({ at: AT, why: "oven" });
  expect(run({ hub: undefined, pause: "flour", project: "cellar" }).code).toBe(1);
  expect(run({ hub: undefined, resume: true }).code).toBe(0);
  expect(copy()).toBeNull();
});

it("with no hub configured, never lifts a pause that came from the hub", () => {
  const hubs = { at: AT, why: "release freeze", by: "bo", machine: "pantry", hub: true };
  setCopy(hubs);
  // A pause given over it is dropped by the first resume, the hub's kept by both.
  expect(run({ hub: undefined, pause: "oven" }).code).toBe(0);
  for (let i = 0; i < 2; i++) {
    expect(run({ hub: undefined, resume: true })).toMatchObject({
      code: 1,
      text: expect.stringContaining("no hub configured"),
    });
    expect(copy()).toEqual(hubs);
  }
});

it(
  "as a child process, pauses and resumes another project on a real hub",
  async () => {
    const { url, drop } = await freshHub(join(root, "hub"));
    onTestFinished(drop);
    // Its own checkout, so no session of this machine's is found above the child.
    const child = { ...env, RISA_HUB_URL: url, RISA_SESSION_NAME: "", RISA_MAIN: join(root, "bakery") };
    runGroup("git", ["init", "-q", join(root, "bakery")]);
    const call = (/** @type {string} */ op, /** @type {any} */ a) =>
      hubCall(op, a, { env: { ...process.env, RISA_HUB_URL: url } });
    const digest = rows.get("digest orchard").record;
    call("records.put", { kind: "digest", key: "orchard", record: digest, at: AT });
    const mark = { project: "orchard", machine: "pantry", at: AT };
    call("records.put", { kind: "dispatch-pause", key: "orchard/pantry", record: mark, at: AT });
    const onRealHub = () =>
      call("records.list", { kind: "dispatch-pause" }).find((/** @type {any} */ r) => r.key === "orchard")
        ?.record;
    const dispatch = (/** @type {string[]} */ ...args) => {
      const r = runGroup("node", [fileURLToPath(new URL("../dispatch.mjs", import.meta.url)), ...args], {
        cwd: join(root, "bakery"),
        env: child,
        encoding: "utf8",
      });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    const paused = dispatch("--pause", "frost", "--project", "orchard");
    expect(paused.status, paused.out).toBe(0);
    expect(onRealHub()).toMatchObject({ why: "frost", by: "by hand", machine: "galley" });
    const resumed = dispatch("--resume", "--project", "orchard");
    expect(resumed.status, resumed.out).toBe(0);
    expect(onRealHub()).toBeUndefined();
  },
  scaledWait(BASE.hookTimeout),
);

it("parses --project with --pause or --resume only, another project's --until left as typed", () => {
  expect(() => parse(["--project", "cellar"])).toThrow("--project goes with");
  expect(() => parse(["--resume", "--project"])).toThrow("--project takes");
  expect(parse(["--resume", "--project", "cellar"])).toMatchObject({ resume: true, project: "cellar" });
  expect(parse(["--pause", "--until", "CEL-4", "flour", "--project", "cellar"])).toMatchObject({
    pause: "flour",
    until: "CEL-4",
    project: "cellar",
  });
});

describe("a hub pause that waits for an item", () => {
  const PAUSED = { at: AT, why: "until BAK-4 ships", until: "BAK-4", hub: true };
  const release = { project: "bakery", version: "1.2.0", commit: "c0ffee", items: ["BAK-4"] };
  /** The tick's step over the copy; its lines, its view of the pause and the reports filed. */
  const step = (copied = /** @type {any} */ (PAUSED)) => {
    setCopy(copied);
    const p = pathsOf(join(root, "bakery"), env);
    const g = /** @type {any} */ ({ state: { paused: copied }, facts: { paused: true } });
    /** @type {string[]} */ const lines = [];
    holdStep(p, g, { env, out: (l) => lines.push(l), list: () => [/** @type {any} */ (release)], hub });
    const filed = existsSync(p.asks) ? readdirSync(p.asks).filter((f) => f.endsWith(".json")) : [];
    const texts = filed.map((f) => JSON.parse(readFileSync(join(p.asks, f), "utf8")).text);
    return { text: lines.join("\n"), paused: g.facts.paused, reports: texts.length, texts };
  };

  it("lifts it on the hub and files one report", () => {
    rows.set("dispatch-pause bakery", { record: PAUSED, at: AT });
    const lifted = step();
    expect(lifted).toMatchObject({ paused: false, reports: 1 });
    expect(lifted.texts[0]).not.toContain("elsewhere"); // a fresh lift's own answer (RISA-3529)
    expect([onHub(), copy()]).toEqual([undefined, null]);
  });

  it("keeps it under a newer row, filing none", () => {
    rows.set("dispatch-pause bakery", { record: { at: LATER, why: "freeze" }, at: LATER });
    expect(step()).toMatchObject({ paused: true, reports: 0 });
    expect(onHub()).toMatchObject({ why: "freeze" });
    expect(copy()).toEqual(PAUSED);
  });

  it("clears the copy when the row is already gone, filing none", () => {
    expect(step()).toMatchObject({ paused: false, reports: 0 });
    expect(copy()).toBeNull();
  });

  it("keeps it when the hub is down", () => {
    down = true;
    expect(step()).toMatchObject({ paused: true, reports: 0, text: expect.stringMatching(/^pause kept:/) });
    expect(copy()).toEqual(PAUSED);
  });

  it("leaves an outage's pause standing as the copy, unsent", () => {
    const pending = { at: LATER, why: "oven", by: "baker" };
    expect(step({ ...PAUSED, pending })).toMatchObject({ paused: true });
    expect(copy()).toEqual({ ...pending, machine: "galley" });
  });
});
