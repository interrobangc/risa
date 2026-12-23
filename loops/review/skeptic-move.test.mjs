// `risa skeptic move` (skeptic-move.ts) and the hub a hub-backed project's skeptic records live on
// (record-store.ts): two fixture checkouts stand in for two Macs, their config's inbox store's marker
// listing claims, on a migrated hub (freshHub). Projects, topics and machines are fictional.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { readSkepticRates } from "../cost/skeptic-rates.ts";
import { HubDown } from "../store/hub-db.ts";
import { MARKER_FILE, defaultHub, markerText } from "../store/live-backend.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { moveSkeptics } from "./skeptic-move.ts";
import { lastLanded, markLanded, markPlanStart, planStartOf } from "./marks.ts";
import { getRecord, listRecords } from "./record-store.ts";
import { recordVerdict } from "./records.ts";

const SKEPTIC = fileURLToPath(new URL("../commands/skeptic-front.ts", import.meta.url));
const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

let root = "";
let url = "";
let clones = "";
let store = "";
let drop = async () => {};
let made = 0;
let project = "";

/** The env of MACHINE, no folder named by a variable. */
const envOf = (machine) => ({
  ...process.env,
  RISA_HUB_URL: url,
  RISA_INBOX_STORE: clones,
  RISA_MACHINE_NAME: machine,
  RISA_SKEPTIC_DIR: undefined,
});

/** MACHINE's checkout of PROJECT (with no inbox when HUB is false): its records' place. */
function checkout(machine, { hub = true } = {}) {
  const main = join(root, `${project}-${machine}`);
  mkdirSync(join(main, ".loops"), { recursive: true });
  const { inbox: _inbox, ...fixture } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const inbox = hub ? { inbox: { repo: store, file: `${project}.md` } } : {};
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: project, ...inbox }));
  return { dir: join(main, ".loops", ".skeptic"), env: envOf(machine), retry: { delays: [], log: () => {} } };
}

/** Writes record ID into PLACE's folder as an earlier release did, used at USED. */
function old({ dir }, id, topic, { used = false, ...fields } = {}) {
  mkdirSync(dir, { recursive: true });
  const record = { id, kind: "plan", verdict: "go", why: `${topic} reads well`, topic, pass: 1, at: iso(T0) };
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ ...record, ...fields }));
  if (used) writeFileSync(join(dir, `${id}.used`), "");
}
const mark = ({ dir }, name, at) => writeFileSync(join(dir, name), `${iso(at)}\n`);
const move = (place, opts = {}) =>
  moveSkeptics({
    dir: place.dir,
    project,
    machine: place.env.RISA_MACHINE_NAME,
    hub: defaultHub(place.env),
    retry: place.retry,
    ...opts,
  });
const codeOf = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e.code;
  }
};

beforeAll(async () => {
  root = tempDir("skeptic-move-");
  ({ url, drop } = await freshHub(join(root, "hub")));
  store = join(root, "store.git");
  clones = join(root, "clones");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
  storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
    [MARKER_FILE],
    () => ({ [MARKER_FILE]: markerText(["claims"]) }),
    "the marker",
    { log: () => {} },
  );
});
afterAll(async () => {
  await drop();
  removeTemp(root);
});
beforeEach(() => void (project = `harbour-${++made}`));

describe("moving two Macs' folders", () => {
  it("keeps the first's ids, renumbers a clash, and brings use marks, stamps and landing marks", () => {
    const [a, b] = [checkout("galley"), checkout("brig")];
    old(a, "s5", "tides");
    old(a, "s6", "tides", { used: true });
    mark(a, "plan-start-tides", T0);
    mark(a, ".landed-reefs", T0 + 5000);
    old(b, "s5", "lighthouse", { used: true });
    old(b, "s7", "lighthouse");
    mark(b, "plan-start-lighthouse", T0 + 1000);
    mark(b, ".landed-reefs", T0);
    writeFileSync(join(b.dir, "s9.json"), "{ half a rec");

    expect(move(a)).toMatchObject({ state: "moved", records: 2, renumbered: [], unreadable: [] });
    // The command itself on the second Mac, as the front door starts it.
    const r = runGroup(process.execPath, [SKEPTIC, "move"], {
      encoding: "utf8",
      env: { ...b.env, RISA_SKEPTIC_DIR: b.dir },
    });
    expect(r.status, r.stderr).toBe(0);
    const id = /^s5 → (s\d+)$/m.exec(r.stdout)?.[1] ?? "";
    expect(Number(id.slice(1))).toBeGreaterThanOrEqual(100000);
    expect(r.stdout).toContain("s9.json");

    for (const place of [a, b]) {
      expect(getRecord(place, "s5")).toMatchObject({ topic: "tides", usedAt: null });
      expect(getRecord(place, id)).toMatchObject({ id, topic: "lighthouse" });
      expect(getRecord(place, id)?.usedAt).toBeTruthy();
      expect(getRecord(place, "s6")?.usedAt).toBeTruthy();
      expect(getRecord(place, "s7")?.usedAt).toBeNull();
      expect(planStartOf(place, "tides")).toBe(T0);
      expect(planStartOf(place, "lighthouse")).toBe(T0 + 1000);
      expect(lastLanded(place, "reefs")).toBe(T0 + 5000);
      expect([existsSync(place.dir), existsSync(`${place.dir}.moved`)]).toEqual([false, true]);
    }
    expect(readdirSync(`${b.dir}.moved`)).toContain("s9.json");
    expect(move(b)).toMatchObject({ state: "already", records: 0 });
    expect(listRecords(a)).toHaveLength(4);
  });

  it("a move the hub cut off keeps the folder; run again, it moves each record once under the same ids", () => {
    const [a, b] = [checkout("galley"), checkout("brig")];
    old(a, "s5", "tides");
    move(a);
    // Past one batch, so the first call lands and the second is cut off.
    for (let n = 1; n <= 60; n++) old(b, `s${n}`, `buoy-${n}`, { used: n === 5 });
    const real = defaultHub(b.env);
    let first = [];
    const cut = (op, args) => {
      if (first.length) throw new HubDown("the hub went away");
      const r = real(op, args);
      first = r.renumbered;
      return r;
    };
    expect(codeOf(() => move(b, { hub: cut }))).toBe("hub-down");
    expect(existsSync(b.dir)).toBe(true);
    const m = move(b);
    expect(m.renumbered).toEqual(first);
    expect(first.map((x) => x.from)).toEqual(["s5"]);
    expect(listRecords(b)).toHaveLength(61);
    expect(getRecord(b, first[0].to)?.usedAt).toBeTruthy();
  });
});

describe("where a project's records live", () => {
  it("a hub-backed project records on the hub, and a folder not moved yet stops its reads", () => {
    const place = checkout("galley");
    const r = recordVerdict(place, { kind: "plan", verdict: "go", why: "sound", topic: "tides" });
    expect(Number(r.id.slice(1))).toBeGreaterThanOrEqual(100000);
    expect(existsSync(place.dir)).toBe(false);
    old(place, "s1", "tides");
    for (const read of [
      () => getRecord(place, r.id),
      () => listRecords(place),
      () => lastLanded(place, "tides"),
      () => readSkepticRates(place),
    ])
      expect(codeOf(read)).toBe("unmoved");
    expect(() => getRecord(place, r.id)).toThrow(/skeptic move/);
    move(place);
    expect(getRecord(place, r.id)).toEqual(r);
    expect(readSkepticRates(place).planTopics).toBe(1);
  });

  it("a project not on the hub keeps its folder, and its move does nothing", () => {
    const place = checkout("galley", { hub: false });
    const r = recordVerdict(place, { kind: "plan", verdict: "go", why: "sound", topic: "tides" });
    markPlanStart(place, "tides", T0);
    markLanded(place, "tides", T0);
    expect(readdirSync(place.dir).sort()).toEqual([".landed-tides", "plan-start-tides", "s1.json"]);
    expect(getRecord(place, "s1")).toEqual(r);
    const moved = runGroup(process.execPath, [SKEPTIC, "move"], {
      encoding: "utf8",
      env: { ...place.env, RISA_SKEPTIC_DIR: place.dir },
    });
    expect(moved.status).toBe(1);
    expect(existsSync(place.dir)).toBe(true);
  });
});
