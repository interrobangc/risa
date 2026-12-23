// Whether a record's session is live (liveness.ts), and the process reads it rests on.
import { describe, expect, it } from "vitest";
import { parseEtime, processProbe, processesOf } from "../shared/processes.ts";
import { START_SLACK_MS, isLive, processLookup } from "./liveness.ts";

describe("a record's liveness", () => {
  it("parses ps's elapsed times", () => {
    expect(parseEtime("00:07")).toBe(7);
    expect(parseEtime("  12:34")).toBe(754);
    expect(parseEtime("01:00:00")).toBe(3600);
    expect(parseEtime("2-03:04:05")).toBe(2 * 86400 + 3 * 3600 + 4 * 60 + 5);
    expect(parseEtime("soon")).toBeNull();
  });

  it("calls a record live only while it hasn't ended and its pid is the process it started", () => {
    const now = Date.parse("2026-11-21T12:00:00Z");
    const record = { pid: 42, started: "2026-11-21T11:00:00Z" };
    const startedAt = (iso) => ({ startedMs: Date.parse(iso) });
    expect(isLive(record, startedAt("2026-11-21T11:00:01Z"), now)).toBe(true);
    // Ended: the record says so, whatever holds the pid now.
    expect(isLive({ ...record, ended: "2026-11-21T11:30:00Z" }, startedAt("2026-11-21T11:00:01Z"), now)).toBe(
      false,
    );
    // No such process.
    expect(isLive(record, null, now)).toBe(false);
    // The pid reused by a process that started later (or earlier).
    expect(isLive(record, { startedMs: Date.parse(record.started) + START_SLACK_MS + 1000 }, now)).toBe(
      false,
    );
    expect(isLive(record, startedAt("2026-11-20T11:00:00Z"), now)).toBe(false);
    expect(isLive({ started: record.started }, startedAt(record.started), now)).toBe(false);
  });

  // RISA-2985: one ps for many pids, each read back as processOf reads it alone. A stand-in
  // ps: two real ones a second apart read etimes a second apart (RISA-3155).
  it("finds every running pid in one ps call, a gone one among them absent", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    const alone = processProbe(42, now, () => "Ss 05:07\n");
    expect(alone.state).toBe("running");
    // Linux's ps lists the found pids and exits 0; macOS's lists them and exits 1.
    const linux = () => "   42 Ss 05:07\n";
    const mac = () => {
      throw Object.assign(new Error("ps: exit 1"), { status: 1, stdout: "   42 Ss 05:07\n" });
    };
    for (const ps of [linux, mac]) {
      const found = processesOf([42, 43], now, ps, 99_999);
      expect(found?.has(43)).toBe(false);
      expect(found?.get(42)).toEqual(alone.state === "running" && alone.proc);
    }
  });

  // RISA-3045: the one-pid probe and the many-pid read parse a ps row alike.
  it("reads each ps row the same through processProbe and processesOf", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    const rows = [
      { stat: "Ss", etime: "05:07", state: "running", startedMs: now - 307_000 },
      { stat: "S+", etime: "2-03:04:05", state: "running", startedMs: now - 183_845_000 },
      { stat: "Z", etime: "00:01", state: "gone" },
      { stat: "S", etime: "later", state: "unknown" },
    ];
    for (const { stat, etime, state, startedMs } of rows) {
      const probe = processProbe(42, now, () => `${stat} ${etime}\n`);
      const batch = processesOf([42], now, () => `   42 ${stat} ${etime}\n`);
      expect([probe.state, batch === null ? "unknown" : batch.has(42) ? "running" : "gone"]).toEqual([
        state,
        state,
      ]);
      if (probe.state === "running")
        expect([probe.proc.startedMs, batch?.get(42)?.startedMs]).toEqual([startedMs, startedMs]);
    }
  });

  // RISA-3093: macOS's ps, given one pid past 99999, prints nothing and exits 1.
  it("drops a pid past the platform's limit so the live ones in its batch still read", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    /** @param {string[]} args */
    const ps = (args) => {
      const asked = args[args.length - 1].split(",").map(Number);
      if (asked.some((p) => p > 99_999))
        throw Object.assign(new Error("process id too large"), { status: 1, stdout: "" });
      return asked.map((p) => `${p} Ss 00:10`).join("\n");
    };
    expect([...(processesOf([42, 99_999, 100_000], now, ps, 99_999)?.keys() ?? [])]).toEqual([42, 99_999]);
    // Any other ps failure stays a failure, never "all gone".
    const broken = () => {
      throw Object.assign(new Error("ps: killed"), { status: null, signal: "SIGKILL", stdout: "" });
    };
    expect(processesOf([42], now, broken, 99_999)).toBeNull();
  });

  // RISA-3081: a stand-in probe, as above.
  it("a lookup whose one ps fails probes each pid alone and says so once", () => {
    /** @type {string[]} */
    const said = [];
    /** @type {number[]} */
    const probed = [];
    const now = Date.parse("2026-12-09T12:00:00Z");
    const probe = (/** @type {number} */ pid) => (
      probed.push(pid),
      pid === 42 ? { startedMs: now - 7000 } : null
    );
    const procOf = processLookup([42, 43], now, { batch: () => null, probe, warn: (l) => said.push(l) });
    expect([procOf(42), procOf(43)]).toEqual([{ startedMs: now - 7000 }, null]);
    expect(probed).toEqual([42, 43]);
    expect(said).toHaveLength(1);
  });
});
