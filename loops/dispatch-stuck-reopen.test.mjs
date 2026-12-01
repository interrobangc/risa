// The stuck follow-up's reopened reason (RISA-1303): a run-through orchestrator
// reopened on its conversation with no turn of its own since (dispatch-stuck.mjs).
import { describe, expect, it } from "vitest";
import { STUCK_OPTIONS, reopenedAtOf, stuckDecision } from "./dispatch-stuck.mjs";

describe("the reopened stall", () => {
  const NOW = Date.parse("2027-01-15T12:00:00Z");
  const LIMIT = 30 * 60_000;
  const NOTIFIED = 10 * 60_000;
  const ago = (min) => new Date(NOW - min * 60_000).toISOString();
  const sess = (extra = {}) => ({
    name: "prd-x",
    pid: 200,
    kind: "prd",
    topic: "x",
    managed: true,
    auto: true,
    live: true,
    reopenedAt: Date.parse(ago(12)),
    ...extra,
  });
  const own = (extra = {}) => ({
    session: "prd-x",
    pid: 200,
    agent: null,
    firstAt: ago(5),
    lastStart: ago(5),
    lastEnd: ago(5),
    stoppedAt: null,
    running: {},
    ...extra,
  });
  const asks = (facts = {}) =>
    stuckDecision({
      sessions: [sess()],
      heartbeats: [],
      limitMs: LIMIT,
      notifiedMs: NOTIFIED,
      now: NOW,
      ...facts,
    }).filter((a) => a.type === "ask");

  it("asks about one reopened past the limit with no heartbeat since, saying a SendMessage may wake it", () => {
    const [a, ...rest] = asks();
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ session: "prd-x", pid: 200, topic: "x", since: Date.parse(ago(12)) });
    expect(a.options).toEqual(STUCK_OPTIONS);
    expect(a.text).toMatch(/prd-x looks stuck: it was reopened 12m ago and hasn't taken a turn since/);
    expect(a.text).toMatch(/a SendMessage to it may/);
    // A heartbeat of its own from before the reopen (an old pid's is filtered out; the
    // same pid's older one) doesn't count as a turn.
    const old = own({ firstAt: ago(60), lastStart: ago(50), lastEnd: ago(50), stoppedAt: ago(50) });
    expect(asks({ heartbeats: [old] })).toHaveLength(1);
    expect(asks({ heartbeats: [{ ...own(), pid: 100 }] })).toHaveLength(1);
    // A busy command under it doesn't hide it.
    expect(asks({ running: new Set(["prd-x"]) })).toHaveLength(1);
  });

  it("isn't stuck with a heartbeat after the reopen", () => {
    expect(asks({ heartbeats: [own()] })).toEqual([]);
    expect(asks({ heartbeats: [own({ lastStart: null, lastEnd: null, stoppedAt: ago(1) })] })).toEqual([]);
  });

  it("isn't stuck inside the limit", () => {
    expect(asks({ sessions: [sess({ reopenedAt: Date.parse(ago(9)) })] })).toEqual([]);
  });

  it("isn't stuck opened by hand, rotating, or with an open question of its topic", () => {
    expect(asks({ sessions: [sess({ managed: false })] })).toEqual([]);
    expect(asks({ sessions: [sess({ auto: false })] })).toEqual([]);
    expect(asks({ sessions: [sess({ rotating: true })] })).toEqual([]);
    const open = { id: "q1", topic: "x", kind: "question", session: "prd-x" };
    expect(asks({ asks: [open] })).toEqual([]);
  });

  it("isn't stuck when not reopened, and reports several reopened together", () => {
    expect(asks({ sessions: [sess({ reopenedAt: null })] })).toEqual([]);
    const two = stuckDecision({
      sessions: [sess(), sess({ name: "prd-y", topic: "y", pid: 300 })],
      limitMs: LIMIT,
      notifiedMs: NOTIFIED,
      now: NOW,
    });
    expect(two.filter((a) => a.type === "ask")).toEqual([]);
    expect(two.find((a) => a.type === "report")?.sessions).toEqual(["prd-x", "prd-y"]);
  });

  it("reads a reopen from the record's command", () => {
    const started = ago(12);
    expect(
      reopenedAtOf({ command: "claude --model opus --continue --remote-control prd-x 'carry on'", started }),
    ).toBe(Date.parse(started));
    expect(reopenedAtOf({ command: "claude --resume abc-1 --remote-control hotfix-a", started })).toBe(
      Date.parse(started),
    );
    expect(
      reopenedAtOf({ command: "claude --model opus --remote-control prd-x fresh\\ --continue", started }),
    ).toBe(null);
    expect(reopenedAtOf({ command: "claude --model opus --remote-control prd-x prompt", started })).toBe(
      null,
    );
    expect(reopenedAtOf({ command: "claude --continue" })).toBe(null);
    expect(reopenedAtOf(null)).toBe(null);
  });
});
