// The skeptic's records on the hub (record-store.ts of a hub-backed project: its store's
// marker lists claims; hub-skeptics.ts): the real hub call (a child process) on a migrated hub
// (freshHub). Projects, topics and machines are fictional.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { HubDown, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { MARKER_FILE, defaultHub, markerText } from "../store/live-backend.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { lastLanded, markLanded, markPlanStart, planStartOf } from "./marks.ts";
import { getRecord, listRecords } from "./record-store.ts";
import { recordVerdict } from "./records.ts";
import { codeRecordsSince } from "./rounds.ts";
import { checkRecord, useRecord } from "./spending.ts";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const FIXTURE = loadConfig({ path: FIXTURE_CONFIG, env: {} }).config;
const NO_RETRY = { delays: [], log: () => {} };
const TIP = "a".repeat(40);
const SKEPTICS = pathToFileURL(join(import.meta.dirname, "door.ts")).href;

const land = (topic = "harbour") => ({
  kind: "land",
  verdict: "go",
  why: "the tip is sound",
  topic,
  tip: TIP,
  action: "force",
});
const wantLand = (topic = "harbour") => ({ use: "land", topic, action: "force", tip: TIP });
const num = (id) => Number(id.slice(1));

// What release v0.43.2 wrote, copied from its files: never built here, so a change of format shows.
const OLD_AT = "2026-12-20T10:00:00.000Z";
const OLD_CODE = `  "kind": "code",
  "verdict": "blockers",
  "why": "it fails",
  "option": null,
  "session": "harbour",
  "topic": "harbour",
  "tip": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "action": null,
  "questionHash": null,
  "askerClass": null,
  "slice": null,
  "trigger": null,
  "round": 1,
  "findings": [
    {
      "level": "blocker",
      "where": "src/a.ts:1",
      "slice": 2,
      "what": "ONE"
    }
  ],
  "goals": [
    {
      "n": 1,
      "goal": "it glows",
      "state": "not-met",
      "evidence": "dark"
    }
  ],
  "at": "2026-12-20T10:00:00.000Z"
}
`;
const OLD_LAND = `  "kind": "land",
  "verdict": "go",
  "why": "the tip is sound",
  "option": null,
  "session": null,
  "topic": "harbour",
  "tip": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "action": "force",
  "questionHash": null,
  "askerClass": null,
  "slice": null,
  "trigger": null,
  "at": "2026-12-20T10:00:00.000Z"
}
`;
const OLD_FILES = {
  ".landed-harbour": "2026-12-20T10:00:00.000Z\n",
  "plan-start-harbour": "2026-12-20T10:00:00.000Z\n",
  "s1.json": `{\n  "id": "s1",\n${OLD_CODE}`,
  "s2.json": `{\n  "id": "s2",\n${OLD_LAND}`,
  "s2.used": "",
};

/** What this release reads of PLACE's old records, FIRST and SECOND their ids. */
const readsOld = (place, first, second) => {
  const [code, spent] = listRecords(place, { topic: "harbour" });
  expect(code).toMatchObject({ id: first, verdict: "blockers", round: 1, usedAt: null });
  expect(code.findings).toEqual([{ level: "blocker", where: "src/a.ts:1", slice: 2, what: "ONE" }]);
  expect(code.goals).toEqual([{ n: 1, goal: "it glows", state: "not-met", evidence: "dark" }]);
  expect(spent).toMatchObject({ id: second, kind: "land", tip: TIP });
  const refused = checkRecord(spent, wantLand(), { now: Date.parse(OLD_AT) });
  expect(refused).toMatchObject({ ok: false, code: "used" });
  expect(planStartOf(place, "harbour")).toBe(Date.parse(OLD_AT));
  expect(lastLanded(place, "harbour")).toBe(Date.parse(OLD_AT));
};
/** The same records and marks, made by this release in PLACE. */
const writeAgain = (place) => {
  const now = Date.parse(OLD_AT);
  const { kind, verdict, why, session, topic, tip, round, findings, goals } = JSON.parse(`{${OLD_CODE}`);
  recordVerdict(place, { kind, verdict, why, session, topic, tip, round, findings, goals, now });
  const { id } = recordVerdict(place, { ...land(), now });
  markPlanStart(place, "harbour", now);
  markLanded(place, "harbour", now);
  useRecord(place, id, wantLand(), { now });
};

it("reads the folder the last release wrote, and writes the same bytes", () => {
  const { inbox: _inbox, ...config } = FIXTURE;
  const placeIn = (name) => ({ dir: join(testTempDir(name), ".skeptic"), config, env: process.env });
  const old = placeIn("skeptics-old-");
  mkdirSync(old.dir, { recursive: true });
  for (const [name, text] of Object.entries(OLD_FILES)) writeFileSync(join(old.dir, name), text);
  readsOld(old, "s1", "s2");
  const now = placeIn("skeptics-again-");
  writeAgain(now);
  const files = readdirSync(now.dir).sort();
  expect(Object.fromEntries(files.map((f) => [f, readFileSync(join(now.dir, f), "utf8")]))).toEqual(
    OLD_FILES,
  );
});

const onDb = async (url, run) => {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
};

describe("skeptic records on the hub", () => {
  let root = "";
  let url = "";
  let drop = async () => {};
  let config = FIXTURE;
  let clones = "";
  const envFor = (hubUrl) => ({
    ...process.env,
    RISA_HUB_URL: hubUrl,
    RISA_INBOX_STORE: clones,
    RISA_MACHINE_NAME: "galley",
  });
  const placeOf = (dir, hubUrl = url) => ({
    dir,
    config,
    env: envFor(hubUrl),
    retry: NO_RETRY,
  });

  beforeAll(async () => {
    root = tempDir("skeptics-hub-");
    ({ url, drop } = await freshHub(join(root, "hub")));
    const store = join(root, "store.git");
    runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
    clones = join(root, "clones");
    storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
      [MARKER_FILE],
      () => ({ [MARKER_FILE]: markerText(["claims"]) }),
      "the marker",
      { log: () => {} },
    );
    config = { ...FIXTURE, inbox: { repo: store } };
  });
  afterAll(async () => {
    await drop();
    removeTemp(root);
  });

  it("records from s100000, reads back by id and by topic, and writes no file", () => {
    const dir = join(testTempDir("skeptics-hub-dir-"), ".skeptic");
    const place = placeOf(dir);
    const a = recordVerdict(place, land("harbour"));
    const b = recordVerdict(place, land("lighthouse"));
    expect(num(a.id)).toBeGreaterThanOrEqual(100000);
    expect(num(b.id)).toBeGreaterThan(num(a.id));
    expect(getRecord(place, a.id)).toEqual(a);
    expect(listRecords(place, { topic: "harbour" }).map((r) => r.id)).toEqual([a.id]);
    expect(existsSync(dir)).toBe(false);
  });

  it("refuses a used record as the folder does", () => {
    const place = placeOf(join(testTempDir("skeptics-hub-used-"), ".skeptic"));
    const r = recordVerdict(place, land());
    expect(useRecord(place, r.id, wantLand()).usedAt).toBeTruthy();
    expect(checkRecord(getRecord(place, r.id), wantLand()).code).toBe("used");
    let code = null;
    try {
      useRecord(place, r.id, wantLand());
    } catch (e) {
      code = e.code;
    }
    expect(code).toBe("used");
  });

  it("a use whose answer was lost is the caller's own when retried, and still no one else's", () => {
    const place = placeOf(join(testTempDir("skeptics-hub-lost-"), ".skeptic"));
    const r = recordVerdict(place, land());
    const real = defaultHub(place.env);
    let uses = 0;
    const call = (op, args) => {
      const answer = real(op, args);
      if (op === "skeptic.use" && ++uses === 1) throw new HubDown("the hub call skeptic.use took over 30 s");
      return answer;
    };
    const lossy = { ...place, call, retry: { delays: [0], log: () => {} } };
    expect(useRecord(lossy, r.id, wantLand()).usedAt).toBe(getRecord(place, r.id).usedAt);
    expect(uses).toBe(2);
    // A caller that read the record before it was spent: only the mark's token can refuse it.
    const stale = (op, args) => (op === "skeptic.get" ? r : real(op, args));
    let code = null;
    try {
      useRecord({ ...place, call: stale }, r.id, wantLand());
    } catch (e) {
      code = e.code;
    }
    expect(code).toBe("used");
  });

  // Two openers at once: a server only (a PGlite folder takes one).
  it.skipIf(!SERVER)("two machines using one record at once: exactly one spends it", async () => {
    const tmp = testTempDir("skeptics-hub-race-");
    const place = placeOf(join(tmp, ".skeptic"));
    const r = recordVerdict(place, land());
    const script = join(tmp, "use.mjs");
    writeFileSync(
      script,
      `const { useRecord } = await import(${JSON.stringify(SKEPTICS)});
const { place, id, wanted } = JSON.parse(process.env.USE);
try { useRecord(place, id, wanted); console.log("spent"); }
catch (e) { console.log(e.code ?? e.message); }
`,
    );
    const run = (machine) =>
      new Promise((done) => {
        const { env: _env, ...rest } = place;
        const env = { ...envFor(url), RISA_MACHINE_NAME: machine };
        const use = JSON.stringify({ place: rest, id: r.id, wanted: wantLand() });
        const child = spawnGroup(process.execPath, [script], {
          env: { ...env, USE: use },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.on("close", () => done(out.trim()));
      });
    const answers = await Promise.all([run("galley"), run("brig")]);
    expect(answers.sort()).toEqual(["spent", "used"]);
  });

  it("a landing mark one caller makes bounds another's code rounds, an earlier mark never replacing it", () => {
    const dirA = join(testTempDir("skeptics-hub-landed-a-"), ".skeptic");
    const dirB = join(testTempDir("skeptics-hub-landed-b-"), ".skeptic");
    const [a, b] = [placeOf(dirA), placeOf(dirB)];
    const t0 = Date.parse("2026-12-02T10:00:00.000Z");
    const code = (now) =>
      recordVerdict(a, {
        kind: "code",
        verdict: "go",
        why: "sound",
        topic: "jetty",
        tip: TIP,
        round: 1,
        now,
      });
    code(t0);
    markLanded(a, "jetty", t0 + 1000);
    const after = code(t0 + 2000);
    expect(lastLanded(b, "jetty")).toBe(t0 + 1000);
    expect(codeRecordsSince(b, "jetty").map((r) => r.id)).toEqual([after.id]);
    markLanded(b, "jetty", t0);
    expect(lastLanded(a, "jetty")).toBe(t0 + 1000);
    expect([existsSync(dirA), existsSync(dirB)]).toEqual([false, false]);
  });

  it("round-trips plan-start stamps", () => {
    const place = placeOf(join(testTempDir("skeptics-hub-plan-"), ".skeptic"));
    const at = Date.parse("2026-12-01T10:00:00.000Z");
    markPlanStart(place, "harbour", at);
    expect(planStartOf(place, "harbour")).toBe(at);
    expect(planStartOf(place, "lighthouse")).toBeNull();
  });

  it("reads the rows the last release wrote, and writes the same", async () => {
    const at = join(testTempDir("skeptics-hub-old-"), ".skeptic");
    const placeNamed = (name) => ({ ...placeOf(at), config: { ...config, name } });
    const [old, again] = [placeNamed("pier"), placeNamed("jetty")];
    const project = storeNameOf(old.config);
    await onDb(url, async (db) => {
      for (const [id, doc, used] of [
        [99001, OLD_CODE, null],
        [99002, OLD_LAND, OLD_AT],
      ])
        await db.query(
          "insert into skeptic_records (project, id, machine, record, used_at, used_by, at) values ($1, $2, 'brig', $3::text::jsonb, $4::timestamptz, null, $5::timestamptz)",
          [project, id, `{${doc}`, used, OLD_AT],
        );
      for (const table of ["skeptic_plan_starts", "skeptic_landed"])
        await db.query(`insert into ${table} (project, topic, at) values ($1, 'harbour', $2::timestamptz)`, [
          project,
          OLD_AT,
        ]);
    });
    readsOld(old, "s99001", "s99002");
    writeAgain(again);
    const rows = (name) =>
      onDb(url, async (db) => [
        await db.query(
          "select record, at, used_at is null as unused from skeptic_records where project = $1 order by id",
          [name],
        ),
        await db.query("select topic, at from skeptic_plan_starts where project = $1", [name]),
        await db.query("select topic, at from skeptic_landed where project = $1", [name]),
      ]);
    expect(await rows(storeNameOf(again.config))).toEqual(await rows(project));
  });

  it("imports a free id, skips the same record, reports a clash, and numbers past what it took", async () => {
    const place = placeOf(join(testTempDir("skeptics-hub-import-"), ".skeptic"));
    const old = {
      id: "s1500",
      ...land("quay"),
      questionHash: null,
      at: "2026-11-01T09:00:00.000Z",
      usedAt: null,
    };
    const imp = (records) =>
      onDb(url, (db) =>
        OPS["skeptic.import"](db, { project: storeNameOf(config), machine: "brig", records }),
      );
    expect(await imp([old])).toEqual({ imported: ["s1500"], same: [], clashes: [] });
    expect(await imp([old])).toEqual({ imported: [], same: ["s1500"], clashes: [] });
    expect(await imp([{ ...old, why: "another verdict" }])).toEqual({
      imported: [],
      same: [],
      clashes: ["s1500"],
    });
    expect(getRecord(place, "s1500")).toMatchObject({ topic: "quay", why: "the tip is sound" });
    // The same record, spent since: its use mark comes over, and a later import never moves it.
    const usedAt = "2026-11-01T09:30:00.000Z";
    expect(await imp([{ ...old, usedAt }])).toMatchObject({ same: ["s1500"] });
    await imp([{ ...old, usedAt: "2026-11-02T09:30:00.000Z" }]);
    await imp([old]);
    expect(getRecord(place, "s1500").usedAt).toBe(usedAt);
    expect(await imp([{ ...old, id: "s200000" }])).toMatchObject({ imported: ["s200000"] });
    const next = recordVerdict(place, land("quay"));
    expect(num(next.id)).toBeGreaterThan(200000);
  });

  it.each([
    [
      "a marker read that throws",
      () => {
        throw new Error("the clone can't be read");
      },
    ],
    ["a marker that can't be parsed", () => "{ not json"],
  ])("%s refuses the record and writes no file", (_what, read) => {
    const dir = join(testTempDir("skeptics-hub-marker-"), ".skeptic");
    let code = null;
    try {
      recordVerdict({ ...placeOf(dir), store: { read } }, land());
    } catch (e) {
      code = e.code;
    }
    expect(code).toBe("store");
    expect(existsSync(dir)).toBe(false);
  });

  it("no inbox store, or one with no marker, keeps the records in the folder", () => {
    const { inbox: _inbox, ...storeless } = config;
    for (const over of [{ config: storeless }, { store: { read: () => null } }]) {
      const dir = join(testTempDir("skeptics-hub-folder-"), ".skeptic");
      const r = recordVerdict({ ...placeOf(dir), ...over }, land());
      expect(existsSync(join(dir, `${r.id}.json`))).toBe(true);
    }
  });

  it("a marker that can't be read refuses, never a guess at the folder", () => {
    const dir = join(testTempDir("skeptics-hub-marker-"), ".skeptic");
    const read = () => {
      throw new Error("the store is locked");
    };
    for (const store of [{ read }, { read: () => "not a marker" }])
      expect(() => recordVerdict({ ...placeOf(dir), store }, land())).toThrow(
        expect.objectContaining({ code: "store" }),
      );
    expect(existsSync(dir)).toBe(false);
  });

  it("without the module that knows a hub-backed project, an inbox store refuses and none keeps the folder", () => {
    const repo = testTempDir("skeptics-hub-unserved-");
    copyLoops(repo, { roots: ["loops/review/record-store.ts"], shell: false });
    rmSync(join(repo, "loops/store/served.ts"));
    const { inbox: _inbox, ...storeless } = config;
    const code = `const { hubProject } = require("./loops/review/record-store.ts");
      for (const config of ${JSON.stringify([config, storeless])})
        try { console.log(hubProject({ dir: "none", config })); } catch (e) { console.log(e.name, e.code); }`;
    const r = runGroup(process.execPath, ["-e", code], { cwd: repo, encoding: "utf8", env: envFor("") });
    expect(r.stdout.trim().split("\n"), r.stderr).toEqual(["Error config", "null"]);
  });

  it("an unreachable hub throws and writes no file", () => {
    const dir = join(testTempDir("skeptics-hub-down-"), ".skeptic");
    const place = placeOf(dir, "postgres://fleet:secret@127.0.0.1:1/fleet");
    let code = null;
    try {
      recordVerdict(place, land());
    } catch (e) {
      code = e.code;
    }
    expect(code).toBe("hub-down");
    expect(existsSync(dir)).toBe(false);
  });
});
