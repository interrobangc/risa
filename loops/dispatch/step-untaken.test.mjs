// Mail no machine takes, told to the user by the lead (step-untaken.ts), on real ask files and a made-up hub.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, dismissAsk, listAsks } from "../attention/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { SEEN_MS, untakenStep } from "./step-untaken.ts";
import { takeStep } from "./step.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const HOUR = 3_600_000;
const row = (/** @type {string} */ id, /** @type {number} */ hours, session = "coordinator") => ({
  ...{ id, session, sentAt: new Date(NOW - hours * HOUR).toISOString() },
});

/** A project's lead: each `at(rows)` is two ticks SEEN_MS apart (`apart`: another time) with ROWS untaken on the hub; the reports filed so far. */
const lead = () => {
  const dir = testTempDir("untaken-");
  const [asks, state] = [join(dir, "asks"), join(dir, "state.json")];
  mkdirSync(asks);
  writeFileSync(state, "{}");
  let now = NOW;
  const at = (/** @type {any[]} */ records, /** @type {any} */ { apart = SEEN_MS, ...more } = {}) => {
    for (const _ of [1, 2]) {
      tick(records, more);
      now += apart;
    }
    return listAsks(asks, { all: true }).map((a) => a.text);
  };
  const tick = (/** @type {any[]} */ records, /** @type {any} */ more) => {
    const facts = /** @type {any} */ ({ p: { asks, state }, g: { facts: { now } }, env: {}, mode: {} });
    const hub = (/** @type {string} */ op) => (op === "messages.untaken" ? { records } : null);
    const { error } = /** @type {any} */ (
      takeStep(
        untakenStep,
        facts,
        /** @type {any} */ ({ project: "bakery", shared: false, hub, ...more }),
        () => {},
      )
    );
    expect(error).toBeUndefined();
  };
  return { asks, at };
};

describe("mail no machine takes (RISA-5461)", () => {
  it("is told once a wait, though its oldest message is taken alone or the report dismissed", () => {
    const { asks, at } = lead();
    expect(at([row("m1", 0.2)], { apart: 0 })).toEqual([]);
    const [text, ...more] = at([row("m1", 1), row("m2", 0.9)]);
    expect(more).toEqual([]);
    expect(text).toContain("coordinator");
    dismissAsk(asks, listAsks(asks, { all: true })[0].id, { now: NOW });
    expect(at([row("m1", 1), row("m2", 0.9), row("m3", 0.1)])).toHaveLength(1);
    expect(at([row("m2", 1), row("m3", 1)])).toHaveLength(1);
    // Those it named were all taken: what waits now is another wait.
    expect(at([row("m3", 1)])).toHaveLength(2);
  });

  it("waits until it was seen waiting for a while, as it may have reached the hub only now", () => {
    const { at } = lead();
    expect(at([row("m1", 9)], { apart: 1000 })).toEqual([]);
    expect(at([row("m1", 9)])).toHaveLength(1);
  });

  it("is told though another session's report quotes the message's id", () => {
    const { asks, at } = lead();
    createAsk(asks, {
      kind: "report",
      topic: "tides",
      text: "m1 went unread",
      session: "prd-tides",
      now: NOW,
    });
    expect(at([row("m1", 1)])).toHaveLength(2);
  });

  it("is told for each standing session, and not at all with no store", () => {
    const rows = [row("m1", 1), row("m2", 1, "backlog"), row("m3", 1, "prd-kiln")];
    expect(lead().at(rows)).toHaveLength(2);
    expect(lead().at(rows, { project: null })).toEqual([]);
  });

  it("is the lead's alone to tell, on a real tick with the hub up", () => {
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    expect(untakenStep.runs(mode)).toBe(true);
    for (const not of [{ notLead: "pantry leads" }, { hubDown: true }, { dryRun: true }])
      expect(untakenStep.runs({ ...mode, ...not })).toBe(false);
  });
});
