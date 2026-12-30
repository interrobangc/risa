// The lead (lead.ts) without a hub: leadTick's answers when no lease can be read, and the
// homes file kept in step for older releases (mirrorHomes). The store is a map of file texts; the
// machines (galley, pantry) and the projects (bakery, cellar) are fictional.
import { describe, expect, it } from "vitest";
import { leadTick, leadsNow, mirrorHomes, take } from "./lead.ts";
import { REMOVE } from "../store/private-store-read.ts";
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

const tick = (/** @type {any} */ hub, env = {}, store = storeOf({})) =>
  leadTick({
    project: "bakery",
    machine: "galley",
    work: true,
    store,
    hub,
    env,
    log: () => {},
    dir: testTempDir("lead-"),
  });

describe("leadTick with no lease it can read", () => {
  it("answers unknown on a machine with no hub set, its mend naming hub.url; a read and a take say so too", () => {
    const none = { HOME: testTempDir("lead-home-"), RISA_HUB_URL: "", RISA_MACHINE_CONFIG: "" };
    const mend = expect.stringContaining("hub.url");
    expect(tick(undefined, none)).toMatchObject({ unknown: expect.any(String), mend });
    const o = /** @type {any} */ ({ store: storeOf({}), env: none, log: () => {} });
    expect(() => leadsNow(o)).toThrow(/hub\.url/);
    expect(() => take("bakery", { machine: "galley", ...o })).toThrow(/hub\.url/);
  });

  it("answers unknown, holding nothing, when the hub has no leads table yet", () => {
    const answer = tick(() => ({ ready: false }));
    expect(answer).toHaveProperty("unknown");
    expect(answer).not.toHaveProperty("holds");
  });

  it("answers unknown when the hub is down", () => {
    const down = () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { name: "HubDown" });
    };
    const answer = tick(down);
    expect(answer).toHaveProperty("unknown");
    // Its own notice says so: nothing here for the user to mend.
    expect(answer).not.toHaveProperty("mend");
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
    const store = storeOf({ [HOMES]: homes({ bakery: "pantry", cellar: "pantry" }) });
    const lead = { project: "bakery", machine: "galley", since: took.since, renewedAt: took.since };
    const hub = (/** @type {string} */ op) =>
      op === "leads.edit"
        ? { ready: true, lead, changed: true, lapsed: false }
        : { ready: true, leads: [{ ...lead, lapsed: false }] };
    expect(tick(hub, {}, store)).toMatchObject({ holds: true, took: true });
    expect(JSON.parse(store.texts[HOMES]).bakery.machine).toBe("galley");
  });
});
