// The pin bump (chore-automation slice 7, RISA-1500; risa-upgrade slice 2, RISA-1671,
// RISA-1607, RISA-1608): the pure pinBumpDue, refusalsToRecord, newestSafe, pinBumpBrief and
// pinRequestName, and a dispatcher tick in this process over dispatch/dispatch-fixture.mjs's repo
// with an injected release listing, pin-bump marks and home. Projects and releases are fictional.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.mjs";
import { newestSafe, pinBumpBrief, pinBumpDue, pinRequestName, refusalsToRecord } from "./pin-bump.ts";
import { settleRequest } from "../sessions/session-requests.ts";
import {
  T0,
  env,
  loops,
  main,
  root,
  scripts,
  setClock,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const HOUR = 3600_000;
const NOW = Date.parse("2026-03-10T12:00:00Z");
const ago = (/** @type {number} */ ms) => new Date(NOW - ms).toISOString();
/** A pin-bump mark record. */
const mark = (version = "0.2.0", extra = {}) => ({
  project: "bakery",
  version,
  machine: "mac-a",
  request: "r1",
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

describe("refusalsToRecord", () => {
  const refused = { id: "r1", state: "refused", doneAt: ago(HOUR / 4), requestedAt: ago(HOUR / 2) };

  it("records this machine's refused request on its mark", () => {
    expect(refusalsToRecord([mark()], [refused], "mac-a", "bakery")).toEqual([
      { ...mark(), refusedAt: refused.doneAt },
    ]);
  });

  it("ignores another machine's mark with the same request id, a pruned request and one already recorded", () => {
    expect(refusalsToRecord([mark("0.2.0", { machine: "mac-b" })], [refused], "mac-a", "bakery")).toEqual([]);
    expect(refusalsToRecord([mark()], [], "mac-a", "bakery")).toEqual([]);
    expect(refusalsToRecord([mark()], [{ ...refused, state: "opened" }], "mac-a", "bakery")).toEqual([]);
    expect(refusalsToRecord([mark("0.2.0", { refusedAt: ago(HOUR) })], [refused], "mac-a", "bakery")).toEqual(
      [],
    );
  });

  it("leaves another project's mark with the same machine and request id alone", () => {
    const pantry = mark("0.2.0", { project: "pantry" });
    expect(refusalsToRecord([mark(), pantry], [refused], "mac-a", "bakery")).toEqual([
      { ...mark(), refusedAt: refused.doneAt },
    ]);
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

  it("skips a newer unmarked release", () => {
    const releases = [
      r("0.2.0", { safe }),
      r("0.3.0"),
      r("0.1.0", { safe }),
      r("0.9.0", { project: "pantry", safe }),
    ];
    expect(newestSafe("risa", releases)?.version).toBe("0.2.0");
    expect(newestSafe("risa", [r("0.3.0")])).toBeNull();
  });
});

describe("pinBumpBrief and pinRequestName", () => {
  it("the brief names the version, the pin and risaVersion", () => {
    const brief = pinBumpBrief("0.2.0", "0.1.0");
    // Today's `risa install` takes no other argument: an extra one fails the session's first step.
    expect(brief.split("\n")).toContain("1. `risa install 0.2.0`.");
    expect(brief).toContain("`risaVersion`");
    expect(brief).toContain("~/.risa/releases/v0.2.0/CHANGELOG.md");
    expect(brief).toContain("0.1.0");
    // RISA-2879: the golden step is gone; six numbered steps, the last the report.
    expect(brief.split("\n").filter((l) => /^\d+\. /.test(l))).toHaveLength(6);
  });

  it("names the request with dashes only", () => {
    expect(pinRequestName("0.2.0")).toBe("pin-v0-2-0");
    expect(pinRequestName("v1.10.3")).toBe("pin-v1-10-3");
    expect(pinRequestName("1.0.0-rc.1")).toBe("pin-v1-0-0-rc-1");
  });
});

describe("a dispatcher tick files the pin bump", () => {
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

  const requestsDir = () => join(loops, ".requests");
  const requests = () =>
    existsSync(requestsDir())
      ? readdirSync(requestsDir())
          .filter((f) => /^r\d+\.json$/.test(f))
          .map((f) => JSON.parse(readFileSync(join(requestsDir(), f), "utf8")))
      : [];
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

  it("files one pin-v0-2-0 request and one mark, then none on later ticks", async () => {
    const marks = hub();
    const lines = await tickWith(() => [rel("0.2.0"), rel("0.1.0"), rel("9.0.0", "pantry")], marks);
    expect(lines).toMatch(/pin bump: request r\d+ filed \(backlog pin-v0-2-0: 0\.1\.0 to 0\.2\.0\)/);
    const filed = requests();
    expect(filed).toHaveLength(1);
    expect(filed[0].name).toBe("pin-v0-2-0");
    expect(existsSync(join(requestsDir(), `${filed[0].id}.json`))).toBe(true);
    expect(readFileSync(filed[0].brief, "utf8")).toContain("risa install 0.2.0");
    expect([...marks.rows.keys()]).toEqual(["fixture@0.2.0"]);
    expect(readdirSync(loops).filter((f) => f.startsWith(".pin-brief-"))).toEqual([]);

    // The next tick: marked, so nothing more.
    expect(await tickWith(() => [rel("0.2.0")], marks)).not.toContain("pin bump");
    expect(requests()).toHaveLength(1);

    // The request deleted (as a settled one is after a day): the mark still holds.
    rmSync(requestsDir(), { recursive: true, force: true });
    await tickWith(() => [rel("0.2.0")], marks);
    expect(requests()).toHaveLength(0);
    expect(marks.rows.size).toBe(1);
  }, 60_000);

  it("files nothing and writes no mark with the work switch off, then files once it is on", async () => {
    const marks = hub();
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
    const lines = await tickWith(() => [rel("0.2.0")], marks, { RISA_MACHINE_CONFIG: machine });
    expect(lines).toContain("pin bump to v0.2.0 not filed: the work switch is off");
    expect(requests()).toHaveLength(0);
    expect(marks.rows.size).toBe(0);

    await tickWith(() => [rel("0.2.0")], marks);
    expect(requests().map((r) => r.name)).toEqual(["pin-v0-2-0"]);
    expect(marks.rows.size).toBe(1);
  }, 60_000);

  it("files for the newest safe release only, and nothing while the home gate blocks", async () => {
    const marks = hub();
    const home = {
      homeTick: () => ({ lines: [], blocked: "mac-b holds the home", inboxWhy: null, state: {} }),
    };
    const releases = () => [rel("0.2.0"), rel("0.3.0", "risa", false)];
    expect(await tickWith(releases, marks, {}, { home })).not.toContain("pin bump");
    expect(requests()).toHaveLength(0);
    expect(marks.rows.size).toBe(0);

    await tickWith(releases, marks);
    expect(requests().map((r) => r.name)).toEqual(["pin-v0-2-0"]);
    expect([...marks.rows.keys()]).toEqual(["fixture@0.2.0"]);
    expect(marks.rows.get("fixture@0.2.0")).toMatchObject({ machine: "mac-a", request: requests()[0].id });
  }, 60_000);

  it("records a refusal on a work-off tick, then files again an hour later and overwrites the mark", async () => {
    const marks = hub();
    await tickWith(() => [rel("0.2.0")], marks);
    const [first] = requests();
    settleRequest(requestsDir(), first.id, { state: "refused", why: "full", now: T0 * 1000 });

    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
    await tickWith(() => [rel("0.2.0")], marks, { RISA_MACHINE_CONFIG: machine });
    expect(marks.rows.get("fixture@0.2.0")).toMatchObject({
      request: first.id,
      refusedAt: new Date(T0 * 1000).toISOString(),
    });
    expect(requests()).toHaveLength(1);

    setClock(T0 + 3601);
    await tickWith(() => [rel("0.2.0")], marks);
    const second = requests().find((r) => r.id !== first.id);
    expect(second?.name).toBe("pin-v0-2-0");
    const now = marks.rows.get("fixture@0.2.0");
    expect(now.request).toBe(second?.id);
    expect(now.refusedAt).toBeUndefined();
  }, 60_000);

  it("files nothing for a pin at the newest release", async () => {
    const marks = hub();
    expect(await tickWith(() => [rel("0.1.0")], marks)).not.toContain("pin bump");
    expect(requests()).toHaveLength(0);
    expect(marks.rows.size).toBe(0);
  }, 60_000);

  it("skips the step with one line when the hub is down", async () => {
    const marks = hub();
    const lines = await tickWith(() => {
      throw new HubDown("the hub can't serve the releases");
    }, marks);
    expect(lines.split("\n").filter((l) => l.startsWith("pin bump"))).toEqual([
      "pin bump skipped: couldn't read the hub (the hub can't serve the releases)",
    ]);
    expect(requests()).toHaveLength(0);
  }, 60_000);
});
