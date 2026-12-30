// The sweep as the pickup runs it (pickup-facts.ts): messaging's, over the sessions' records and with
// the reports the tender holds kept from the coordinator. Sessions are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMessage, ownMailbox } from "../messaging/messages.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { pickupFacts, sweep } from "./pickup-facts.ts";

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
