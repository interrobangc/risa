// The open leads of areas on a migrated hub (area-leads.ts), and what the request for one is refused for before
// anything is filed (lead-request.ts), its brief kept in a real private store. Fictional projects and areas.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeFor } from "../store/private-store-write.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub, recordsHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { closeLead, leadNotes, leadOf, markChartered, openLeads, putLead } from "./area-leads.ts";
import { listLeads, prepareLead, unopened } from "./lead-request.ts";
import { research } from "./research.ts";

const PROJECT = "harbour";
const NOW = Date.parse("2027-01-15T12:00:00Z");
let root = "";
let main = "";
let brief = "";
/** @type {NodeJS.ProcessEnv} */ let env = {};
let drop = async () => {};

beforeAll(async () => {
  root = tempDir("area-leads-");
  const hub = await freshHub(join(root, "hub"));
  drop = hub.drop;
  const store = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
  const clones = join(root, "clones");
  storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
    ["README.md"],
    () => ({ "README.md": "the fixture store\n" }),
    "fixture",
    { log: () => {} },
  );
  main = join(root, "main");
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(main, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...fixture, name: PROJECT, inbox: { repo: store, file: `${PROJECT}.md` } }),
  );
  brief = join(root, "brief.md");
  writeFileSync(brief, "## From the user\n\n- keep the tide tables right\n");
  env = childEnv({
    HOME: root,
    RISA_CONFIG: config,
    RISA_HUB_URL: hub.url,
    RISA_INBOX_STORE: clones,
    RISA_MACHINE_CONFIG: "",
    RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
  });
});
afterAll(async () => {
  await drop();
  removeTemp(root);
});

/** @returns {any} */
const lead = (project, area, extra = {}) => ({
  ...{ project, area, session: `lead-${area}`, model: "opus", request: "r1" },
  openedAt: new Date(NOW).toISOString(),
  ...extra,
});
const note = (/** @type {string} */ name) => {
  /** @type {string[]} */ const out = [];
  research(["show", name], { env, out: (l) => void out.push(l) });
  return out.join("\n");
};

describe("the open leads", () => {
  const { hub } = recordsHub();

  it("are listed by project, one whose name starts another's kept apart", () => {
    putLead(lead("bay", "ferries"), { hub });
    putLead(lead("bay-north", "buoys"), { hub });
    expect(openLeads("bay", { hub }).map((l) => l.area)).toEqual(["ferries"]);
    expect(leadOf("bay", "buoys", { hub })).toBeNull();
    expect(leadOf("bay-north", "buoys", { hub })).toMatchObject({ session: "lead-buoys", charteredAt: null });
  });

  it("a second lead of an area loses, the same request's stays, and only its own request takes it back", () => {
    expect(putLead(lead("cove", "tides"), { hub })).toBe(true);
    expect(putLead(lead("cove", "tides", { request: "r2" }), { hub })).toBe(false);
    expect(putLead(lead("cove", "tides"), { hub })).toBe(true);
    expect(closeLead("cove", "tides", { request: "r2", hub })).toBe(false);
    expect(leadOf("cove", "tides", { hub })?.request).toBe("r1");
    expect(closeLead("cove", "tides", { request: "r1", hub })).toBe(true);
    expect(closeLead("cove", "tides", { hub })).toBe(false);
  });

  it("a change made on a row read before another loses; the same charter again changes nothing", () => {
    putLead(lead("cove", "piers"), { hub });
    const read = /** @type {any} */ (leadOf("cove", "piers", { hub }));
    const first = /** @type {any} */ (markChartered(read, "h1", NOW, { hub }));
    expect(first).toMatchObject({ revision: 1, charterHash: "h1" });
    expect(markChartered(read, "h2", NOW, { hub })).toBeNull();
    expect(markChartered(first, "h1", NOW + 1000, { hub })).toEqual(first);
    expect(markChartered(first, "h2", NOW, { hub })).toMatchObject({ revision: 2 });
    closeLead("cove", "piers", { hub });
    expect(markChartered(first, "h3", NOW, { hub })).toBeNull();
    expect(leadOf("cove", "piers", { hub })).toBeNull();
  });

  it("the hub itself keeps the first lead of an area, and the last charter written on it", () => {
    expect(putLead(lead("cove", "buoys"), { env })).toBe(true);
    expect(putLead(lead("cove", "buoys", { request: "r2" }), { env })).toBe(false);
    const read = /** @type {any} */ (leadOf("cove", "buoys", { env }));
    expect(markChartered(read, "h1", NOW, { env })).toMatchObject({ revision: 1 });
    expect(markChartered(read, "h2", NOW, { env })).toBeNull();
  });

  it("never share a note", () => {
    const all = [
      ["risa", "audio"],
      ["risa", "audio-record"],
      ["a-b", "c"],
      ["a", "b-c"],
    ].flatMap(([p, a]) => Object.values(leadNotes(String(p), String(a))));
    expect(new Set(all).size).toBe(all.length);
  });

  it("can't be read from a hub that is down", () => {
    const down = { ...env, RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" };
    // Its quiet period kept apart, or it would hold for every test after.
    const dir = join(root, "down");
    expect(() => openLeads("bay", { env: down, dir })).toThrow();
  });
});

describe("a lead asked for", () => {
  const ask = (area, { given = brief, topics = [], over = {} } = {}) =>
    prepareLead(
      { area, brief: given, from: "backlog" },
      { main, env: { ...env, ...over }, topics: () => topics },
    );

  it("has its brief in the area's record first", () => {
    ask("tides");
    expect(note(leadNotes(PROJECT, "tides").record)).toContain("keep the tide tables right");
  });

  it("is refused with no brief, no hub, no store, too long a name, a topic of its session's name", () => {
    const no = /** @type {any} */ ({ given: null });
    expect(() => ask("gulls", no)).toThrow(/--brief/);
    expect(() => ask("gulls", { over: { RISA_HUB_URL: "" } })).toThrow(/hub/);
    expect(() => ask("a".repeat(60))).toThrow(/shorter/);
    expect(() => ask("gulls", { topics: ["lead-gulls"] })).toThrow(/topic/);
    mkdirSync(join(main, ".loops", "lead-reefs"));
    expect(() => ask("reefs")).toThrow(/topic/);
    expect(() => ask("gulls", { over: { RISA_INBOX_STORE: join(root, "none") } })).toThrow(/private store/);
    expect(() => note(leadNotes(PROJECT, "gulls").record)).toThrow();
  });

  it("is refused while the area's lead is open, or a session of its name is still up", () => {
    putLead(lead(PROJECT, "locks", { request: "r4" }), { env });
    expect(() => ask("locks")).toThrow(/open lead/);
    const record = join(String(env.RISA_SESSIONS_DIR), "lead-locks.json");
    writeFileSync(
      record,
      JSON.stringify({ kind: "backlog", role: "lead", pid: process.pid, started: new Date().toISOString() }),
    );
    expect(listLeads({ main, env })).toMatch(/^locks {2}lead-locks, up here, not chartered/m);
    expect(unopened({ id: "r5", name: "locks" }, env)).toBe(false);
    expect(unopened({ id: "r4", name: "locks" }, env)).toBe(true);
    expect(() => ask("locks")).toThrow(/still up/);
  });

  it("the list says so with none open, and with no hub", () => {
    expect(listLeads({ main, env })).toMatch(/^No open leads/);
    expect(listLeads({ main, env: { ...env, RISA_HUB_URL: "" } })).toMatch(/hub/);
  });
});
