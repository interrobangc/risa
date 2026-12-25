// The lead (lead.ts) without a hub: leadTick's answers when there is no lease to ask for, and the
// homes file kept in step for older releases (mirrorHomes). The store is a map of file texts; the
// machines (galley, pantry) and the projects (bakery, cellar) are fictional.
import { describe, expect, it } from "vitest";
import { whereOf } from "../commands/pickup-facts.ts";
import { leadTick, leadsNow, mirrorHomes, take } from "./lead.ts";
import { REMOVE, StoreError } from "../store/private-store-read.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const HOMES = "homes.json";

/** A store over FILES (name to text), written through writeFiles as the inbox store's is. */
function storeOf(/** @type {Record<string, string>} */ files) {
  return {
    texts: files,
    read: (/** @type {string} */ file) => files[file] ?? null,
    writeFiles(
      /** @type {string[]} */ names,
      /** @type {(texts: Record<string, string | null>) => any} */ edit,
    ) {
      const next = edit(Object.fromEntries(names.map((n) => [n, files[n] ?? null]))) ?? {};
      for (const [n, text] of Object.entries(next)) {
        if (text === REMOVE) delete files[n];
        else if (typeof text === "string") files[n] = text;
      }
      return "c0ffee1";
    },
  };
}

const onHub = { [MARKER_FILE]: markerText(["claims"]) };
const tick = (/** @type {any} */ store, /** @type {any} */ hub) =>
  leadTick({
    project: "bakery",
    machine: "galley",
    work: true,
    store,
    hub,
    log: () => {},
    dir: testTempDir("lead-"),
  });

describe("leadTick with no lease to ask for", () => {
  it("answers null when the claims aren't on the hub, and asks the hub nothing", () => {
    let calls = 0;
    expect(tick(storeOf({}), () => calls++)).toBeNull();
    expect(calls).toBe(0);
  });

  it("answers unknown, holding nothing, when the hub has no leads table yet", () => {
    const answer = tick(storeOf({ ...onHub }), () => ({ ready: false }));
    expect(answer).toHaveProperty("unknown");
    expect(answer).not.toHaveProperty("holds");
  });

  it("answers unknown when the hub is down", () => {
    const down = () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { name: "HubDown" });
    };
    const answer = tick(storeOf({ ...onHub }), down);
    expect(answer).toHaveProperty("unknown");
    // Its own notice says so: nothing here for the user to mend.
    expect(answer).not.toHaveProperty("mend");
  });
});

describe("a marker that can't be read (RISA-5486)", () => {
  const asked = () => expect.fail("the hub was asked");
  const unread = () => {
    throw new StoreError("couldn't read the store's clone");
  };
  const stores = {
    "text that doesn't parse": storeOf({ [MARKER_FILE]: "{ v: 1, <<<<<<<" }),
    "a clone git can't read": { ...storeOf({}), read: unread },
    // No copy here yet, and the first fetch fails.
    "a store never fetched": {
      ...storeOf({}),
      names: () => [],
      read: (/** @type {string} */ _file, /** @type {any} */ { fetch }) => (fetch ? unread() : null),
    },
  };

  it("fetches no store that has a copy here, one with no inbox file and no marker too", () => {
    const read = (/** @type {string} */ _file, /** @type {any} */ { fetch }) =>
      fetch ? expect.fail("the store was fetched") : null;
    expect(tick({ ...storeOf({}), names: () => ["fleet-ranks.json"], read }, asked)).toBeNull();
  });

  it("is the marker another process fetched meanwhile, not the miss before it", () => {
    let copied = false;
    const store = {
      ...storeOf({}),
      names: () => {
        const had = copied;
        copied = true;
        return had ? ["bakery.md"] : [];
      },
      read: (/** @type {string} */ _file, /** @type {any} */ { fetch }) => {
        // This read misses; the other process's fetch lands right after it.
        const seen = copied && fetch ? markerText(["claims"]) : null;
        copied = true;
        return seen;
      },
    };
    const lead = { project: "bakery", machine: "pantry", since: "", renewedAt: "" };
    expect(tick(store, () => ({ ready: true, lead, changed: false }))).toEqual({
      holds: false,
      machine: "pantry",
    });
  });

  it.each([
    ["text that doesn't parse", expect.stringContaining(MARKER_FILE)],
    ["a clone git can't read", expect.stringContaining("clone's folder")],
    ["a store never fetched", expect.stringContaining("can fetch")],
  ])("is an unknown lead, never 'no lease in use': %s", (what, mend) => {
    const store = stores[/** @type {keyof typeof stores} */ (what)];
    // With what mends it, as it lasts until someone does (RISA-5512).
    expect(tick(store, asked)).toMatchObject({ unknown: /** @type {any} */ (expect.any(String)), mend });
    const o = /** @type {any} */ ({ store, hub: asked, log: () => {} });
    expect(() => leadsNow(o)).toThrow(StoreError);
    expect(() => take("bakery", { machine: "galley", ...o })).toThrow(StoreError);
    expect(() => whereOf(/** @type {any} */ (store), "bakery", {}, asked)).toThrow(/read/);
  });
});

describe("the homes file kept in step for older releases", () => {
  const homes = (/** @type {Record<string, string>} */ by) =>
    JSON.stringify(Object.fromEntries(Object.entries(by).map(([n, machine]) => [n, { machine }])));
  const took = { name: "bakery", machine: "galley", since: "2026-12-01T09:00:00.000Z" };

  it("writes the taker under its name while another name in the file has no lease", () => {
    const store = storeOf({ [HOMES]: homes({ bakery: "pantry", cellar: "pantry" }) });
    expect(mirrorHomes(store, { ...took, leased: ["bakery"] })).toBe("written");
    const after = JSON.parse(store.texts[HOMES]);
    expect(after.bakery.machine).toBe("galley");
    expect(after.cellar.machine).toBe("pantry");
  });

  it("removes the file once every name in it has a lease", () => {
    const store = storeOf({ [HOMES]: homes({ bakery: "pantry", cellar: "pantry" }) });
    expect(mirrorHomes(store, { ...took, leased: ["bakery", "cellar", "inbox"] })).toBe("removed");
    expect(HOMES in store.texts).toBe(false);
  });

  it("writes no file where there is none", () => {
    const store = storeOf({});
    expect(mirrorHomes(store, { ...took, leased: ["bakery"] })).toBeNull();
    expect(store.texts).toEqual({});
  });

  it("leaves a file that isn't an object of names as it is, and says so", () => {
    for (const text of ["{ not json", "[]"]) {
      const store = storeOf({ [HOMES]: text });
      /** @type {string[]} */
      const said = [];
      expect(mirrorHomes(store, { ...took, leased: ["bakery"] }, { log: (l) => said.push(l) })).toBeNull();
      expect(store.texts[HOMES]).toBe(text);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(HOMES);
    }
  });

  it("brings the file in step when a tick takes the lease", () => {
    const store = storeOf({ ...onHub, [HOMES]: homes({ bakery: "pantry", cellar: "pantry" }) });
    const lead = { project: "bakery", machine: "galley", since: took.since, renewedAt: took.since };
    const hub = (/** @type {string} */ op) =>
      op === "leads.edit"
        ? { ready: true, lead, changed: true, lapsed: false }
        : { ready: true, leads: [{ ...lead, lapsed: false }] };
    expect(tick(store, hub)).toMatchObject({ holds: true, took: true });
    expect(JSON.parse(store.texts[HOMES]).bakery.machine).toBe("galley");
  });
});
