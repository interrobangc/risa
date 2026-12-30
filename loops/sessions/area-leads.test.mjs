// The open leads of areas on a migrated hub (area-leads.ts), and what the request for one is refused for before
// anything is filed (lead-request.ts), its brief kept in a real private store. Fictional projects and areas.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HARBOUR, leadProject, leadRow } from "../test-support/lead-fixture.ts";
import { recordsHub } from "../test-support/test-hub.ts";
import { closeLead, leadNotes, leadOf, markChartered, markTold, openLeads, putLead } from "./area-leads.ts";
import { listLeads, prepareLead, unopened } from "./lead-request.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
let root = "";
let main = "";
let brief = "";
/** @type {NodeJS.ProcessEnv} */ let env = {};
let note = (/** @type {string} */ _name) => "";
let remove = async () => {};

beforeAll(async () => {
  ({ root, main, env, note, remove } = await leadProject());
  brief = join(root, "brief.md");
  writeFileSync(brief, "## From the user\n\n- keep the tide tables right\n");
});
afterAll(() => remove());

describe("the open leads", () => {
  const { hub } = recordsHub();

  it("are listed by project, one whose name starts another's kept apart", () => {
    putLead(leadRow("bay", "ferries"), { hub });
    putLead(leadRow("bay-north", "buoys"), { hub });
    expect(openLeads("bay", { hub }).map((l) => l.area)).toEqual(["ferries"]);
    expect(leadOf("bay", "buoys", { hub })).toBeNull();
    expect(leadOf("bay-north", "buoys", { hub })).toMatchObject({ session: "lead-buoys", charteredAt: null });
  });

  it("a second lead of an area loses, the same request's stays, and only its own request takes it back", () => {
    expect(putLead(leadRow("cove", "tides"), { hub })).toBe(true);
    expect(putLead(leadRow("cove", "tides", { request: "r2" }), { hub })).toBe(false);
    expect(putLead(leadRow("cove", "tides"), { hub })).toBe(true);
    expect(closeLead("cove", "tides", { request: "r2", hub })).toBe(false);
    expect(leadOf("cove", "tides", { hub })?.request).toBe("r1");
    expect(closeLead("cove", "tides", { request: "r1", hub })).toBe(true);
    expect(closeLead("cove", "tides", { hub })).toBe(false);
  });

  it("a change made on a row read before another loses; the same charter again changes nothing", () => {
    putLead(leadRow("cove", "piers"), { hub });
    const read = /** @type {any} */ (leadOf("cove", "piers", { hub }));
    const first = /** @type {any} */ (markChartered(read, { hash: "h1", words: "yes" }, NOW, { hub }));
    expect(first).toMatchObject({ revision: 1, charterHash: "h1" });
    expect(markChartered(read, { hash: "h2", words: "yes" }, NOW, { hub })).toBeNull();
    expect(markChartered(first, { hash: "h1", words: "yes" }, NOW + 1000, { hub })).toEqual(first);
    expect(markChartered(first, { hash: "h2", words: "yes" }, NOW, { hub })).toMatchObject({ revision: 2 });
    closeLead("cove", "piers", { hub });
    expect(markChartered(first, { hash: "h3", words: "yes" }, NOW, { hub })).toBeNull();
    expect(leadOf("cove", "piers", { hub })).toBeNull();
  });

  it("the same charter again is refused once the row has another; who was told goes with the text", () => {
    const store = recordsHub();
    putLead(leadRow("cove", "weirs"), store);
    const read = () => /** @type {any} */ (leadOf("cove", "weirs", store));
    const mark = (/** @type {any} */ row, /** @type {string} */ hash) =>
      /** @type {any} */ (markChartered(row, { hash, words: `yes to ${hash}` }, NOW, store));
    const first = mark(read(), "h1");
    markTold(first, "coordinator", store);
    expect(mark(read(), "h1")).toMatchObject({ told: ["coordinator"], charterWords: "yes to h1" });
    const second = mark(read(), "h2");
    expect(second).toMatchObject({ told: [], charterWords: "yes to h2" });
    expect(mark(first, "h1")).toBeNull();
    // Late news of the first says nothing of the second.
    markTold(first, "backlog", store);
    expect(read().told).toEqual([]);
  });

  it("one changed between its read and its closing is read again, and closed all the same", () => {
    const store = recordsHub();
    putLead(leadRow("cove", "locks"), { hub: store.hub });
    let raced = false;
    const racing = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "records.delete" && !raced) {
        raced = true;
        markChartered(
          /** @type {any} */ (leadOf("cove", "locks", store)),
          { hash: "h1", words: "yes" },
          NOW,
          store,
        );
      }
      return store.hub(op, args);
    };
    expect(closeLead("cove", "locks", { hub: racing })).toBe(true);
    expect([raced, leadOf("cove", "locks", store)]).toEqual([true, null]);
  });

  it("one opened anew between the two is left to its own request", () => {
    const store = recordsHub();
    putLead(leadRow("cove", "locks"), { hub: store.hub });
    const racing = (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "records.delete" && leadOf("cove", "locks", store)?.request === "r1")
        store.set("area-lead", "cove/locks", { ...leadRow("cove", "locks", { request: "r2" }), at: "later" });
      return store.hub(op, args);
    };
    expect(closeLead("cove", "locks", { request: "r1", hub: racing })).toBe(false);
    expect(leadOf("cove", "locks", store)?.request).toBe("r2");
  });

  it("the hub itself keeps the first lead of an area, and the last charter written on it", () => {
    expect(putLead(leadRow("cove", "buoys"), { env })).toBe(true);
    expect(putLead(leadRow("cove", "buoys", { request: "r2" }), { env })).toBe(false);
    const read = /** @type {any} */ (leadOf("cove", "buoys", { env }));
    expect(markChartered(read, { hash: "h1", words: "yes" }, NOW, { env })).toMatchObject({ revision: 1 });
    expect(markChartered(read, { hash: "h2", words: "yes" }, NOW, { env })).toBeNull();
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
    expect(note(leadNotes(HARBOUR, "tides").record)).toContain("keep the tide tables right");
  });

  it("is refused with no brief, no hub, no store, too long a name, a topic of its session's name", () => {
    const no = /** @type {any} */ ({ given: null });
    expect(() => ask("gulls", no)).toThrow(/--brief/);
    expect(() => ask("gulls", { over: { RISA_HUB_URL: "" } })).toThrow(/hub/);
    expect(() => ask("a".repeat(60))).toThrow(/shorter/);
    expect(() => ask("gulls", { topics: ["lead-gulls"] })).toThrow(/topic/);
    mkdirSync(join(main, ".loops", "lead-reefs"));
    expect(() => ask("reefs")).toThrow(/topic/);
    // A store on the machine for other projects isn't this one's own.
    expect(() => ask("gulls", { over: { RISA_CONFIG: FIXTURE_CONFIG } })).toThrow(/private store/);
    expect(() => ask("gulls", { over: { RISA_INBOX_STORE: join(root, "none") } })).toThrow(/private store/);
    expect(() => note(leadNotes(HARBOUR, "gulls").record)).toThrow();
  });

  it("is refused while the area's lead is open, or a session of its name is still up", () => {
    putLead(leadRow(HARBOUR, "locks", { request: "r4" }), { env });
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
