// sessions/live-pass.ts: one ps for a pass over the session records, over a stub ps.
import { describe, expect, it } from "vitest";
import { passProbe } from "./live-pass.ts";
import { liveState } from "./sessions.mjs";

const NOW = Date.parse("2026-01-02T00:00:00Z");
// Each record started when the stub's processes did: a minute before NOW.
const started = new Date(NOW - 60_000).toISOString();
const records = Array.from({ length: 50 }, (_, i) => ({
  name: `s${i}`,
  record: { pid: 1000 + i, started },
}));

/** A ps whose processes are every pid asked but 1001, logging the pids of each call. */
function stubPs({ batchFails = false } = {}) {
  const calls = [];
  const ps = (args) => {
    const pids = args.at(-1).split(",");
    calls.push(pids);
    const batch = args.includes("pid=");
    if (batchFails && (batch || pids[0] === "1002")) throw Object.assign(new Error("ps"), { status: 2 });
    return pids
      .filter((p) => p !== "1001")
      .map((p) => `${batch ? `${p} ` : ""}S 01:00`)
      .join("\n");
  };
  return { ps, calls };
}

const states = (probe) => records.map(({ record }) => liveState(record, { now: NOW, probe }).state);

describe("passProbe", () => {
  it("reads 50 records' pids with one ps, and a pid outside the pass alone", () => {
    const { ps, calls } = stubPs();
    const probe = passProbe(records, NOW, { ps });
    expect(states(probe).slice(0, 3)).toEqual(["live", "dead", "live"]);
    expect(calls).toHaveLength(1);
    expect(probe(4242, NOW).state).toBe("running");
    expect(calls.slice(1)).toEqual([["4242"]]);
  });

  it("a failed batch probes each pid alone, said once, a failed probe unknown and not dead", () => {
    const { ps, calls } = stubPs({ batchFails: true });
    const said = [];
    const probe = passProbe(records, NOW, { ps, warn: (l) => said.push(l) });
    expect(states(probe).slice(0, 3)).toEqual(["live", "dead", "unknown"]);
    expect(calls).toHaveLength(51);
    expect(said).toHaveLength(1);
  });
});
