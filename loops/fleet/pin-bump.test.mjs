// The pin bump (chore-automation slice 7, RISA-1500; risa-upgrade slice 2, RISA-1671,
// RISA-1607, RISA-1608; RISA-3587): the pure pinBumpDue, newestSafe and pinName, and a dispatcher
// tick in this process over dispatch/dispatch-fixture.mjs's repo, its front door stubbed, with an
// injected release listing, pin-bump marks and home. Projects and releases are fictional.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { newestSafe, pinBumpBrief, pinBumpDue, pinName } from "./pin-bump.ts";
import { createMessage, listMessages, ownMailbox } from "../messaging/messages.ts";
import {
  T0,
  env,
  loops,
  main,
  root,
  scripts,
  sessions,
  state,
  useDispatchRepo,
  worktree,
} from "../dispatch/dispatch-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const HOUR = 3600_000;
const NOW = Date.parse("2026-03-10T12:00:00Z");
const ago = (/** @type {number} */ ms) => new Date(NOW - ms).toISOString();
/** A pin-bump mark record. */
const mark = (version = "0.2.0", extra = {}) => ({
  project: "bakery",
  version,
  machine: "mac-a",
  at: ago(HOUR / 2),
  ...extra,
});

describe("pinBumpDue", () => {
  /** @type {{ project: string, pin: string | null, newest: string | null, marks: any[], self: boolean, now: number }} */
  const facts = { project: "bakery", pin: "0.1.0", newest: "0.2.0", marks: [], self: false, now: NOW };

  it("names the newest version when it is above the pin and unmarked", () => {
    expect(pinBumpDue(facts)).toBe("0.2.0");
    expect(pinBumpDue({ ...facts, pin: "0.9.1", newest: "v0.10.0" })).toBe("0.10.0");
    expect(pinBumpDue({ ...facts, marks: [mark("0.2.0", { project: "pantry" }), mark("0.1.5")] })).toBe(
      "0.2.0",
    );
  });

  it("is null for Risa's own repo, no pin and no release", () => {
    expect(pinBumpDue({ ...facts, self: true })).toBeNull();
    expect(pinBumpDue({ ...facts, pin: null })).toBeNull();
    expect(pinBumpDue({ ...facts, newest: null })).toBeNull();
  });

  it("is null for a pin equal to or newer than the newest release", () => {
    expect(pinBumpDue({ ...facts, pin: "0.2.0" })).toBeNull();
    expect(pinBumpDue({ ...facts, pin: "0.3.0" })).toBeNull();
  });

  it("is null for a fresh mark with no refusal", () => {
    expect(pinBumpDue({ ...facts, marks: [mark()] })).toBeNull();
  });

  it("is the version again once a refusal is over an hour old, null under an hour", () => {
    expect(pinBumpDue({ ...facts, marks: [mark("0.2.0", { refusedAt: ago(HOUR + 1000) })] })).toBe("0.2.0");
    expect(pinBumpDue({ ...facts, marks: [mark("0.2.0", { refusedAt: ago(HOUR - 1000) })] })).toBeNull();
  });

  it("is the version again for a 7-day-old mark with no refusal", () => {
    expect(pinBumpDue({ ...facts, marks: [mark("0.2.0", { at: ago(7 * 24 * HOUR + 1000) })] })).toBe("0.2.0");
  });
});

describe("newestSafe", () => {
  const safe = { at: "2026-03-01T00:00:00Z", by: "backlog" };
  const r = (/** @type {string} */ version, extra = {}) => ({
    project: "risa",
    version,
    commit: "c0ffee",
    items: [],
    ...extra,
  });

  const isSafe = (/** @type {{ safe?: object }} */ x) => Boolean(x.safe);

  it("skips a newer unmarked release", () => {
    const releases = [
      r("0.2.0", { safe }),
      r("0.3.0"),
      r("0.1.0", { safe }),
      r("0.9.0", { project: "pantry", safe }),
    ];
    expect(newestSafe("risa", releases, isSafe)?.version).toBe("0.2.0");
    expect(newestSafe("risa", [r("0.3.0")], isSafe)).toBeNull();
  });
});

describe("pinName", () => {
  it("names the hotfix with dashes only", () => {
    expect(pinName("0.2.0")).toBe("pin-v0-2-0");
    expect(pinName("v1.10.3")).toBe("pin-v1-10-3");
    expect(pinName("1.0.0-rc.1")).toBe("pin-v1-0-0-rc-1");
  });
});

describe("a dispatcher tick opens the pin bump's hotfix", () => {
  useDispatchRepo();

  // The tick reads some facts through process.env and the current folder, as a dispatcher
  // in the fixture's main checkout would (dispatch/dispatch-hold.test.mjs does the same).
  /** @type {NodeJS.ProcessEnv} */
  let saved = {};
  let cwd = "";
  let config = "";
  beforeEach(() => {
    saved = { ...process.env };
    // The fixture project, pinning 0.1.0.
    config = sampleFoldersConfig(testTempDir("pin-bump-config-"));
    const raw = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, `${JSON.stringify({ ...raw, risaVersion: "0.1.0" }, null, 2)}\n`);
    Object.assign(process.env, env, { RISA_CONFIG: config });
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  // The front door, recording each call's arguments (a brief has lines of its own); a file
  // named fail in the stubs' state folder fails it.
  const CLI_TS = `const { appendFileSync, existsSync } = process.getBuiltinModule("node:fs");
const dir = process.env.STUB_STATE;
appendFileSync(dir + "/door.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
if (existsSync(dir + "/fail")) {
  console.error("hotfix: its session didn't open");
  process.exit(1);
}
console.log("opened");
`;
  beforeAll(() => writeFileSync(scripts("commands/cli.ts"), CLI_TS));

  /** The hotfix commands run so far. @returns {string[][]} */
  const hotfixes = () => {
    const f = join(state, "door.jsonl");
    if (!existsSync(f)) return [];
    const all = readFileSync(f, "utf8").trim().split("\n");
    return all.map((l) => JSON.parse(l)).filter((a) => a[0] === "hotfix");
  };
  const opening = (/** @type {string} */ version) => [
    "hotfix",
    pinName(version),
    "--by",
    "coordinator",
    "--open",
    pinBumpBrief(version, "0.1.0"),
  ];
  const rel = (/** @type {string} */ version, project = "risa", safe = true) => ({
    project,
    version,
    commit: `c0ffee${version.replace(/\D/g, "")}`,
    items: [],
    ...(safe ? { safe: { at: "2026-01-01T00:00:00Z", by: "backlog" } } : {}),
  });

  /** An in-memory hub of pin-bump marks. */
  const hub = () => {
    /** @type {Map<string, any>} */
    const rows = new Map();
    return {
      rows,
      list: () => [...rows].map(([key, record]) => ({ key, record })),
      put: (/** @type {{ key: string, record: any }} */ { key, record }) => void rows.set(key, record),
    };
  };

  /** One tick in this process; its lines. */
  const tickWith = async (
    /** @type {() => any[]} */ releases,
    /** @type {ReturnType<typeof hub>} */ marks,
    extra = {},
    opts = {},
  ) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const e = { ...env, RISA_CONFIG: config, RISA_MACHINE_NAME: "mac-a", ...extra };
    return tick(pathsOf(main, e), { env: e, say: () => {}, releases, pinMarks: marks, ...opts }).lines.join(
      "\n",
    );
  };

  it(
    "opens the newest safe version's hotfix once, files no session request and writes the mark",
    async () => {
      const marks = hub();
      const releases = () => [
        rel("0.2.0"),
        rel("0.1.0"),
        rel("0.3.0", "risa", false),
        rel("9.0.0", "pantry"),
      ];
      await tickWith(releases, marks);
      expect(hotfixes()).toEqual([opening("0.2.0")]);
      expect(existsSync(join(loops, ".requests"))).toBe(false);
      expect([...marks.rows]).toEqual([
        ["fixture@0.2.0", expect.objectContaining({ version: "0.2.0", from: "0.1.0", machine: "mac-a" })],
      ]);

      // The next tick: marked, so nothing more.
      await tickWith(releases, marks);
      expect(hotfixes()).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a failed opening writes no mark and tells the coordinator once; a later tick tries again",
    async () => {
      const marks = hub();
      /** @type {string[]} */
      const told = [];
      const opts = { tell: (/** @type {string} */ t) => told.push(t) };
      writeFileSync(join(state, "fail"), "");
      await tickWith(() => [rel("0.2.0")], marks, {}, opts);
      await tickWith(() => [rel("0.2.0")], marks, {}, opts);
      expect(hotfixes()).toEqual([opening("0.2.0"), opening("0.2.0")]);
      expect(marks.rows.size).toBe(0);
      expect(told).toHaveLength(1);

      rmSync(join(state, "fail"));
      await tickWith(() => [rel("0.2.0")], marks, {}, opts);
      expect(hotfixes()).toHaveLength(3);
      expect([...marks.rows.keys()]).toEqual(["fixture@0.2.0"]);

      // Another version's failure is another message.
      writeFileSync(join(state, "fail"), "");
      await tickWith(() => [rel("0.3.0")], marks, {}, opts);
      expect(told).toHaveLength(2);
    },
    scaledWait(60_000),
  );

  it(
    "opens and marks nothing while a gate holds; once it lifts, only the newer release opens",
    async () => {
      const marks = hub();
      const held = async (/** @type {Record<string, string>} */ extra = {}, opts = {}) => {
        const lines = await tickWith(() => [rel("0.2.0")], marks, extra, opts);
        expect(hotfixes()).toEqual([]);
        expect(marks.rows.size).toBe(0);
        return lines;
      };
      const home = {
        homeTick: () => ({ lines: [], blocked: "mac-b holds the home", inboxWhy: null, state: {} }),
      };
      await held({}, { home });
      const machine = join(root, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
      expect(await held({ RISA_MACHINE_CONFIG: machine })).toContain("pin bump to v0.2.0 not opened:");
      const load = join(root, "pin-load");
      writeFileSync(load, "99 99 99");
      expect(await held({ RISA_LOAD_FILE: load })).toContain("pin bump to v0.2.0 not opened:");
      const usage = join(root, "pin-usage");
      mkdirSync(usage, { recursive: true });
      const at = new Date(T0 * 1000).toISOString();
      const fiveHour = { percent: 99, at, resetsAt: new Date((T0 + 3600) * 1000).toISOString() };
      writeFileSync(join(usage, "reader.json"), JSON.stringify({ session: "reader", windows: { fiveHour } }));
      expect(await held({ RISA_USAGE_WATCH: "", RISA_USAGE_DIR: usage })).toContain(
        "pin bump to v0.2.0 not opened: usage is",
      );
      const file = join(loops, ".dispatch.json");
      const was = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...was, paused: { at, by: "user" } }));
      expect(await held()).toContain("pin bump to v0.2.0 not opened:");

      writeFileSync(file, JSON.stringify(was));
      await tickWith(() => [rel("0.2.0"), rel("0.3.0")], marks);
      expect(hotfixes()).toEqual([opening("0.3.0")]);
      expect([...marks.rows.keys()]).toEqual(["fixture@0.3.0"]);
    },
    scaledWait(60_000),
  );

  it(
    "opens none for a newer release while a pin hotfix is live or its worktree holds unlanded work",
    async () => {
      const marks = hub();
      const releases = () => [rel("0.2.0"), rel("0.3.0")];
      worktree("hotfix-pin-v0-2-0", "hotfix/pin-v0-2-0");
      const record = join(sessions, "hotfix-pin-v0-2-0.json");
      mkdirSync(sessions, { recursive: true });
      const started = new Date().toISOString();
      writeFileSync(record, JSON.stringify({ kind: "hotfix", pid: process.pid, started }));
      expect(await tickWith(releases, marks)).toContain("not opened: hotfix-pin-v0-2-0 is live");

      rmSync(record);
      const fix = join(loops, "hotfix-pin-v0-2-0", "pin.txt");
      writeFileSync(fix, "0.2.0\n");
      const unlanded = "not opened: hotfix-pin-v0-2-0's worktree holds unlanded work";
      expect(await tickWith(releases, marks)).toContain(unlanded);
      const git = (/** @type {string[]} */ ...args) =>
        runGroup("git", ["-C", join(loops, "hotfix-pin-v0-2-0"), ...args]);
      git("add", "pin.txt");
      git("commit", "-q", "-m", "build: pin 0.2.0");
      expect(await tickWith(releases, marks)).toContain(unlanded);
      expect(hotfixes()).toEqual([]);
      expect(marks.rows.size).toBe(0);

      git("reset", "-q", "--hard", "dev");
      await tickWith(releases, marks);
      expect(hotfixes()).toEqual([opening("0.3.0")]);
    },
    scaledWait(60_000),
  );

  it(
    "answers pending release notices with one pin bump to the newest, setting every notice aside",
    async () => {
      const raw = JSON.parse(readFileSync(config, "utf8"));
      writeFileSync(config, `${JSON.stringify({ ...raw, risaVersion: "0.20.10" }, null, 2)}\n`);
      const box = ownMailbox(main, env);
      const post = (/** @type {string} */ text, session = "ship") =>
        createMessage(box, { from: { project: "risa", machine: "mac-a", session }, to: "fixture", text });
      const notice = (/** @type {string} */ v) =>
        post(`risa v${v} carries RISA-7 (a fix), which you wait on or reported`);
      // After an outage, three notices wait, oldest first, beside a peer's message.
      for (const v of ["0.21.0", "0.21.1", "0.22.0"]) notice(v);
      const peer = post("risa v0.22.0 carries news, which you wait on or reported", "backlog");
      const marks = hub();
      const releases = () => ["0.20.10", "0.21.0", "0.21.1", "0.22.0"].map((v) => rel(v));
      await tickWith(releases, marks);
      expect(hotfixes()).toEqual([
        ["hotfix", pinName("0.22.0"), "--by", "coordinator", "--open", pinBumpBrief("0.22.0", "0.20.10")],
      ]);
      expect(existsSync(join(loops, ".requests"))).toBe(false);
      expect(listMessages(box).map((m) => m.id)).toEqual([peer?.id]);

      // One notice for a release at or below the pin opens nothing, and is set aside too.
      writeFileSync(config, `${JSON.stringify({ ...raw, risaVersion: "0.22.0" }, null, 2)}\n`);
      notice("0.21.1");
      await tickWith(releases, marks);
      expect(hotfixes()).toHaveLength(1);
      expect(listMessages(box).map((m) => m.id)).toEqual([peer?.id]);
    },
    scaledWait(60_000),
  );

  it(
    "opens nothing for a pin at the newest release",
    async () => {
      const marks = hub();
      expect(await tickWith(() => [rel("0.1.0")], marks)).not.toContain("pin bump");
      expect(hotfixes()).toEqual([]);
      expect(marks.rows.size).toBe(0);
    },
    scaledWait(60_000),
  );

  it(
    "skips the step with one line when the hub is down",
    async () => {
      const marks = hub();
      const lines = await tickWith(() => {
        throw new HubDown("the hub can't serve the releases");
      }, marks);
      expect(lines.split("\n").filter((l) => l.startsWith("pin bump"))).toEqual([
        "pin bump skipped: couldn't read the hub (the hub can't serve the releases)",
      ]);
      expect(hotfixes()).toEqual([]);
    },
    scaledWait(60_000),
  );
});
