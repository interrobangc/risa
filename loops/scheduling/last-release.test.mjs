// The last release's claims beside this one's, ./claims.ts, ./budgets.ts, the slots' and the wave's (RISA-5063): every machine reads the claims
// and the budgets at its own release, so the files and the cache one writes the other reads, the same bytes for the same value. Every file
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
  const budgets = () => first("scheduling/budgets.ts", "fleet/fleet-budget.ts");
  const slots = () => first("scheduling/slice-claims.ts", "dispatch/slice-claims.ts");
  const waves = () => first("scheduling/wave-min.ts", "dispatch/wave-min.ts");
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

  it("writes the budgets with the same bytes after a set, a replace and a drop, and each reads the other's", () => {
    const write = `
      const m = await budgets();
      fresh();
      const by = { machine: "galley", project: "bakery", session: "backlog" }, known = { accounts: ["personal", "work", "spare"] };
      const row = (account, lanes, source) => ({ account, lanes, why: "a reason", source, by, at: "2026-12-23T10:00:00.000Z" });
      const edit = (f) => store.write("fleet-budget.json", (t) => m.renderBudgets(f(m.parseBudgets(t)).budgets));
      edit((b) => m.setBudget(b, row("personal", 4, "user"), known));
      edit((b) => m.setBudget(b, row("work", 19, "opus"), known));
      edit((b) => m.setBudget(b, row("spare", 1, "user"), known));
      edit((b) => m.setBudget(b, row("work", 2, "opus"), known));
      edit((b) => m.dropBudget(b, "personal", "user"));
      return text("fleet-budget.json");`;
    const [before, now] = both(write);
    expect(now).toBe(before);
    const kept = JSON.parse(now).budgets.map((/** @type {any} */ b) => [b.id, b.account, b.lanes]);
    expect(kept).toEqual([
      ["b2", "work", 2],
      ["b3", "spare", 1],
    ]);
    const read = `const m = await budgets(); const got = m.budgetsNow({ store, env: {} }); return { got, again: m.renderBudgets(got) };`;
    for (const writer of /** @type {const} */ ([0, 1])) {
      const wrote = run(writer, write);
      expect(run(writer === 0 ? 1 : 0, read)).toEqual({ got: JSON.parse(wrote), again: wrote });
    }
  });

  it("writes a slot's claim with the same bytes, taken, held on and handed on, and each reads the other's", () => {
    const write = `
      const { claimSlot, refreshClaim } = await slots();
      fresh();
      const queue = at("q"), read = () => ({ state: "ok", budget: 3, held: [] }), now = (ms) => ({ now: () => ms });
      claimSlot(queue, at("shelf-1"), read, { ...now(5000), holdMs: 60000 });
      claimSlot(queue, at("shelf-2"), read, { ...now(6000), holdMs: 60000 });
      claimSlot(queue, at("shelf-1"), read, { ...now(7000), holdMs: 60000 });
      refreshClaim(queue, at("shelf-2"), { ...now(8000), untilLive: true });
      const dir = join(queue, ".claims");
      return fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(join(dir, f), "utf8")]);`;
    const [before, now] = both(write);
    expect(now).toEqual(before);
    const wrote = now.map((/** @type {[string, string]} */ [, text]) => JSON.parse(text));
    expect(wrote.map((/** @type {any} */ c) => [c.at, c.since, c.untilLive ?? false])).toEqual([
      [7000, 5000, false],
      [8000, 6000, true],
    ]);
    for (const writer of /** @type {const} */ ([0, 1])) {
      run(writer, write);
      const read = `const { readClaims } = await slots(); return readClaims(at("q"), 9000).sort((a, b) => a.at - b.at);`;
      expect(run(writer === 0 ? 1 : 0, read)).toEqual(wrote);
    }
  });

  it("writes the wave minimum and a go with the same bytes, and each reads the other's", () => {
    const write = `
      const { storeWaveMin, writeGo } = await waves();
      fresh();
      storeWaveMin(at("min"), "7");
      writeGo(at("go"), "fixes-oven", { by: "user", why: "the oven's timer", at: "2026-12-23T10:00:00Z" });
      return [text("min"), text("go/fixes-oven.json"), fs.readdirSync(base).sort()];`;
    const [before, now] = both(write);
    expect(now).toEqual(before);
    expect(now[0]).toBe("7\n");
    for (const writer of /** @type {const} */ ([0, 1])) {
      run(writer, write);
      const read = `const { waveMinOf, readGoes } = await waves(); return [waveMinOf(at("min"), {}), readGoes(at("go"))];`;
      expect(run(writer === 0 ? 1 : 0, read)).toEqual([
        { min: 7, from: "dispatch --wave-min" },
        { "fixes-oven": { by: "user", why: "the oven's timer", at: "2026-12-23T10:00:00Z" } },
      ]);
    }
  });
});
