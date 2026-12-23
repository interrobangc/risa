// The last release's claims beside this one's, ./claims.ts (RISA-5063): every machine reads the claims at its own
// release, so the file and the cache one writes the other reads, the same bytes for the same value. Every file
// here is written by a release's own code from fictional input. v0.44.1 is the release before the claims moved.
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

const OLD = "v0.44.1";

/** A store over the files' folder, with the hub's marker when HUB, and the claims' code of either release. */
const HEAD = `
  const fs = require("node:fs"), { join } = require("node:path");
  const [code, base, ...rest] = process.argv.slice(1);
  const loops = join(code, "..");
  const first = (...paths) => import(paths.map((p) => join(loops, p)).find((p) => fs.existsSync(p)));
  const rules = () => first("scheduling/claim-rules.ts", "fleet/fleet-claims.ts");
  const steps = () => first("scheduling/claims.ts", "fleet/fleet-claims.ts");
  const cache = join(base, "cache");
  const at = (f) => join(base, f);
  const text = (f) => (fs.existsSync(at(f)) ? fs.readFileSync(at(f), "utf8") : null);
  const store = {
    read: text,
    write: (f, edit) => {
      const was = text(f), next = edit(was);
      if (next === was) return null;
      fs.writeFileSync(at(f), next);
      return "written";
    },
  };
  const fresh = () => { fs.rmSync(base, { recursive: true, force: true }); fs.mkdirSync(cache, { recursive: true }); };
  const topic = (name, machine, more) => ({ project: "bakery", topic: name, machine, at: "2026-12-23T10:00:00.000Z", ...more });
`;

/** Three topics claimed, one of them renewed, one landed, and a fourth claimed and dropped. */
const WRITE = `
  const { claimIn, renewIn, landIn, dropIn } = await steps();
  fresh();
  claimIn(store, topic("oven-timer", "galley", { account: "personal" }));
  claimIn(store, topic("bread-log", "pantry"));
  claimIn(store, topic("flour-bins", "pantry", { account: "work" }));
  claimIn(store, topic("jam-jars", "galley"));
  renewIn(store, topic("oven-timer", "galley", { at: "2026-12-23T10:05:00.000Z" }));
  landIn(store, topic("bread-log", "pantry", { at: "2026-12-23T11:00:00.000Z" }));
  dropIn(store, topic("jam-jars", "galley"));
  return text("fleet-claims.json");
`;

/** The hub's list saved to this machine's cache by a read, the hub's marker there. */
const LIVE = JSON.stringify({
  v: 1,
  claims: [
    { ...claim("oven-timer", "galley"), fence: 18 },
    { ...claim("bread-log", "pantry"), fence: 19 },
  ],
});
const CACHE = `
  const { claimsNow } = await steps();
  fresh();
  fs.writeFileSync(at("fleet-live.json"), JSON.stringify({ v: 1, kinds: ["claims"] }));
  claimsNow({ store, hub: () => JSON.parse(rest[0]), dir: cache, machine: "galley", log: () => {} });
  return fs.readFileSync(join(cache, "fleet-claims-cache.json"), "utf8");
`;

/** @param {string} topic @param {string} machine */
function claim(topic, machine) {
  const at = "2026-12-23T10:00:00.000Z";
  return { project: "bakery", topic, machine, account: null, at, renewedAt: at, state: "running" };
}

describe(`beside ${OLD}`, () => {
  const { run, both } = besideRelease(OLD, HEAD);

  it("writes the claims file with the same bytes, and each reads the other's to the same value and text", () => {
    const [before, now] = both(WRITE);
    expect(now).toBe(before);
    const states = JSON.parse(now).claims.map((/** @type {any} */ c) => `${c.topic}:${c.machine}:${c.state}`);
    expect(states).toEqual([
      "oven-timer:galley:running",
      "bread-log:pantry:landed",
      "flour-bins:pantry:running",
    ]);
    const read = `const { parseClaims, renderClaims } = await rules(); const { claimsNow } = await steps();
      return { claims: claimsNow({ store }), again: renderClaims(parseClaims(text("fleet-claims.json"))) };`;
    for (const writer of /** @type {const} */ ([0, 1])) {
      const wrote = run(writer, WRITE);
      const reader = writer === 0 ? 1 : 0;
      expect(run(reader, read)).toEqual({ claims: JSON.parse(wrote), again: wrote });
    }
  });

  it("saves the hub's list to the cache with the same bytes, and with the hub down reads the other's", () => {
    const [before, now] = both(CACHE, LIVE);
    expect(now).toBe(before);
    const down = `const { claimsNow } = await steps();
      const hub = () => { throw Object.assign(new Error("no answer"), { name: "HubDown" }); };
      return claimsNow({ store, hub, dir: cache, machine: "galley", log: () => {} });`;
    for (const writer of /** @type {const} */ ([0, 1])) {
      run(writer, CACHE, LIVE);
      expect(run(writer === 0 ? 1 : 0, down).claims).toEqual([JSON.parse(LIVE).claims[0]]);
    }
  });
});
