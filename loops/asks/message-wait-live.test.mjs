// Unit tests of `waitedSessionLive` (message.ts): whether the session a `messages --wait` is for
// still runs. The record, process and daemon reads are stand-ins; sessions are fictional.
import { describe, expect, it } from "vitest";
import { waitedSessionLive } from "./message.ts";

// The wait that quit on 2026-12-17 (18:35Z): the coordinator's wait stopped as "ended" while the
// session ran, read live a minute later. Its pid ran; Claude Code's daemon listed no row for it a
// moment, which the shared reader takes for a husk (RISA-3458).
describe("a wait whose session's daemon row flaps (RISA-4352)", () => {
  const started = "2026-12-17T17:10:00.000Z";
  const record = {
    kind: "coordinator",
    pid: 4242,
    started,
    headless: "true",
    bgId: "bg-c1",
    sessionId: "s-c1",
  };
  const running = { state: "running", proc: { pid: 4242, startedMs: Date.parse(started) } };

  it("goes on while the row is gone and the pid runs, and ends once that has held for the grace", () => {
    let rows = /** @type {"gone" | "live"} */ ("gone");
    let clock = Date.parse("2026-12-17T18:35:00.000Z");
    const warned = /** @type {string[]} */ ([]);
    const live = /** @type {() => boolean} */ (
      waitedSessionLive(
        "/nowhere",
        {},
        { session: "coordinator", started },
        {
          read: () => record,
          probe: () => /** @type {any} */ (running),
          daemon: () =>
            /** @type {any} */ (rows === "live" ? { state: "live", pid: 4242 } : { state: "gone" }),
          warn: (l) => void warned.push(l),
          now: () => clock,
          huskMs: 60_000,
        },
      )
    );
    expect(live()).toBe(true);
    clock += 50_000;
    expect(live()).toBe(true);
    rows = "live";
    expect(live()).toBe(true);
    // Gone again: the grace starts over, and ends the wait once spent.
    rows = "gone";
    expect(live()).toBe(true);
    clock += 60_000;
    expect(live()).toBe(false);
    expect(warned).toHaveLength(1);
  });
});
