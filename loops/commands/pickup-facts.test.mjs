// The sweep as the pickup runs it (pickup-facts.ts): messaging's, over the sessions' records and with
// the reports the tender holds kept from the coordinator. Sessions are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMessage, ownMailbox } from "../messaging/messages.ts";
import { putLead } from "../sessions/area-leads.ts";
import { recordsHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { leadHere, leadsOpen, pickupFacts, sweep } from "./pickup-facts.ts";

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
  const asked = ["lead-tides", "lead-piers", "lead-locks", "prd-tides"].map((s) => leadHere(main, s));
  expect(asked).toEqual(["r1", null, null, undefined]);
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
