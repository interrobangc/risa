// The sweep as the pickup runs it (pickup-facts.ts): messaging's, over the sessions' records and with
// the reports the tender holds kept from the coordinator. Sessions are fictional.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMessage, ownMailbox } from "../messaging/messages.ts";
import { putLead } from "../sessions/area-leads.ts";
import { recordsHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { holdersWatch } from "../sessions/door.ts";
import { leadHere, leadsOpen, pickupFacts, pickupFactsFor, sweep, watcherFacts } from "./pickup-facts.ts";

describe("the sweep", () => {
  it("leaves the coordinator a report the tender holds until its window ends", async () => {
    const main = testTempDir("pickup-facts-");
    const dir = join(main, ".loops", ".sessions");
    mkdirSync(dir, { recursive: true });
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    for (const kind of ["coordinator", "tender"])
      writeFileSync(
        join(dir, `${kind}.json`),
        JSON.stringify({ kind, pid: process.pid, started, inboxSocket: `/${kind}.sock` }),
      );
    const report = createMessage(ownMailbox(main, {}), {
      from: { project: "sample", machine: "beta", session: "prd-tarts" },
      to: "sample",
      text: "Report (fault) from prd-tarts: the mixer stalls",
    });
    const calls = /** @type {string[][]} */ ([]);
    const run = (/** @type {Record<string, string>} */ env) =>
      sweep({
        main,
        env,
        out: () => {},
        hub: () => expect.fail("the hub was asked"),
        backoff: new Map(),
        post: async (socket, text) => {
          calls.push([socket, text]);
          return { ok: true };
        },
      });
    await run({});
    expect(calls).toEqual([]);
    // Its window ended: RISA_REPORT_MIN 0 ends every report's at once.
    await run({ RISA_REPORT_MIN: "0" });
    expect(calls).toEqual([["/coordinator.sock", expect.stringContaining(String(report?.id))]]);
  });
});

describe("who runs, for a watcher that looks on and on (RISA-6127)", () => {
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  let main;
  let asked;
  /** The ids Claude's service lists. @type {Set<string>} */
  let listed;
  const put = (/** @type {string} */ name, /** @type {object} */ own) =>
    writeFileSync(
      join(main, ".loops", ".sessions", `${name}.json`),
      JSON.stringify({ kind: "prd", pid: process.pid, started, headless: true, bgId: name, ...own }),
    );
  /** The watcher's own judge, the service's answer read from LISTED, each read counted. */
  const looks = () => {
    const holders = holdersWatch();
    const daemon = /** @type {any} */ (
      (/** @type {{ bgId?: string }} */ record) => {
        asked++;
        return listed.has(String(record.bgId)) ? { state: "live", pid: process.pid } : { state: "gone" };
      }
    );
    const state = /** @type {typeof holders.state} */ ((r, o) => holders.state(r, { ...o, daemon }));
    const facts = pickupFactsFor({ ...holders, state });
    return () => [...facts.liveSessions(main)].toSorted();
  };
  beforeEach(() => {
    main = testTempDir("pickup-facts-");
    mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
    asked = 0;
    listed = new Set(["prd-tarts"]);
    put("prd-tarts", {});
  });

  it("asks the sessions' service once, not at each look", () => {
    const live = looks();
    for (let i = 0; i < 5; i++) expect(live()).toEqual(["prd-tarts"]);
    expect(asked).toBe(1);
  });

  describe("asked now, for whom mail is taken", () => {
    let list;
    const row = (/** @type {string} */ id) => ({
      ...{ id, kind: "background", pid: process.pid, startedAt: Date.parse(started) },
    });
    /** How often the service was asked. */
    const reads = () => readFileSync(join(main, "asked"), "utf8").length;
    const lists = (/** @type {string[]} */ ...ids) => writeFileSync(list, JSON.stringify(ids.map(row)));
    beforeEach(() => {
      const bin = join(main, "claude");
      list = join(main, "list.json");
      writeFileSync(bin, `#!/bin/sh\nprintf x >> '${join(main, "asked")}'\ncat '${list}'\n`, { mode: 0o755 });
      vi.stubEnv("RISA_CLAUDE_BIN", bin);
      lists("prd-tarts", "coordinator");
      put("coordinator", { kind: "coordinator" });
    });
    afterEach(() => vi.unstubAllEnvs());

    it("one the service dropped a moment ago, its process running on, isn't live", () => {
      const { liveSessions, liveNow } = watcherFacts();
      expect([...liveSessions(main)].toSorted()).toEqual(["coordinator", "prd-tarts"]);
      lists("coordinator");
      expect(liveNow?.(main).has("prd-tarts")).toBe(false);
      lists();
      expect(liveNow?.(main).any()).toBe(false);
    });

    it("asks once for all of a pickup, and nothing where no name is asked", () => {
      const { liveNow } = watcherFacts();
      const now = liveNow?.(main);
      expect(existsSync(join(main, "asked"))).toBe(false);
      expect(["prd-tarts", "coordinator"].map((n) => now?.has(n))).toEqual([true, true]);
      expect(reads()).toBe(1);
    });

    it("knows a session by its exact name, and takes one no session can have for none", () => {
      const now = watcherFacts().liveNow?.(main);
      expect(["Coordinator", "../coordinator", ""].map((n) => now?.has(n))).toEqual([false, false, false]);
    });

    it("teaches the later looks: one they keep as gone, listed again, is live for the sweep too", () => {
      const { liveSessions, liveNow } = watcherFacts();
      const old = new Date(Date.now() - 3_600_000).toISOString();
      put("prd-old", { pid: 99_998, started: old });
      expect([...liveSessions(main)]).not.toContain("prd-old");
      lists("prd-tarts", "coordinator", "prd-old");
      // Kept: its row back in the list isn't looked for.
      expect([...liveSessions(main)]).not.toContain("prd-old");
      expect(liveNow?.(main).has("prd-old")).toBe(true);
      expect([...liveSessions(main)]).toContain("prd-old");
    });

    it("one whose process is gone while the service can't be read is unsure, not live, and keeps the watcher up", () => {
      put("prd-tarts", { ended: new Date().toISOString() });
      put("coordinator", { kind: "coordinator", pid: 99_998 });
      writeFileSync(join(main, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const now = watcherFacts().liveNow?.(main);
      expect([now?.has("coordinator"), now?.any()]).toEqual([false, true]);
      expect(now?.unsure?.("coordinator")).toEqual(expect.stringMatching(/./));
      expect([now?.has("prd-tarts"), now?.unsure?.("prd-tarts")]).toEqual([false, null]);
    });
  });

  it("finds a session that is new, or started again under its name, at the next look", () => {
    const live = looks();
    expect(live()).toEqual(["prd-tarts"]);
    listed = new Set(["prd-tarts", "again", "prd-jam"]);
    put("prd-jam", {});
    expect(live()).toEqual(["prd-jam", "prd-tarts"]);
    const before = asked;
    put("prd-tarts", { bgId: "again" });
    expect(live()).toEqual(["prd-jam", "prd-tarts"]);
    expect(asked).toBe(before + 1);
  });

  it("finds one its service lists only later as soon as it does, and drops one that ended at once", () => {
    const live = looks();
    put("prd-jam", {});
    expect(live()).toEqual(["prd-tarts"]);
    listed.add("prd-jam");
    expect(live()).toEqual(["prd-jam", "prd-tarts"]);
    put("prd-tarts", { ended: new Date().toISOString() });
    expect(live()).toEqual(["prd-jam"]);
    // Its process gone, its record not yet marked.
    put("prd-jam", { pid: 99_998 });
    listed.delete("prd-jam");
    expect(live()).toEqual([]);
  });
  it("asks no more at each look of one whose process and row are both gone, its record never ended", () => {
    const live = looks();
    put("prd-old", { pid: 99_998, started: new Date(Date.now() - 3_600_000).toISOString() });
    expect(live()).toEqual(["prd-tarts"]);
    const before = asked;
    expect(live()).toEqual(["prd-tarts"]);
    expect(asked).toBe(before);
  });
});

it("whether a checkout whose config is gone for a moment shares the chat isn't known", () => {
  expect(() => pickupFacts.shared(testTempDir("pickup-facts-"), {})).toThrow(/no project config/);
});

it("the lead up here is told by its record's own request (RISA-5970)", () => {
  const main = testTempDir("pickup-facts-");
  const dir = join(main, ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  const record = (/** @type {string} */ name, /** @type {object} */ own) =>
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ kind: "backlog", ...own }));
  record("lead-tides", { role: "lead", leadRequest: "r1" });
  record("lead-piers", { leadRequest: "r2" });
  const names = ["lead-tides", "lead-piers", "lead-locks", "prd-tides", "lead-a/b"];
  expect(names.map((s) => leadHere(main, s))).toEqual(["r1", null, null, undefined, undefined]);
});

describe("leadsOpen (RISA-1427)", () => {
  const envOf = () => ({ HOME: testTempDir("pickup-facts-") });

  it("knows an open lead's session by its row, in its own project alone", () => {
    const [env, { hub }] = [envOf(), recordsHub()];
    const lead = { project: "harbour", area: "tides", session: "lead-tides", model: "opus", request: "r1" };
    putLead({ ...lead, openedAt: "2027-01-15T12:00:00.000Z" }, { hub, env });
    const open = leadsOpen("harbour", env, { hub });
    expect([open("lead-tides"), open("lead-piers")]).toEqual(["r1", false]);
    expect(leadsOpen("mill", env, { hub })("lead-tides")).toBe(false);
  });

  it("asks the hub for a lead's name alone, and throws when it can't be read", () => {
    const hub = () => {
      throw new Error("the query broke");
    };
    const open = leadsOpen("harbour", envOf(), { hub, log: () => {} });
    expect(open("prd-tides")).toBe(false);
    expect(() => open("lead-tides")).toThrow(/query broke/);
  });
});
