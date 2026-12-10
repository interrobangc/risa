// A redo's hand-off reads `handoff` (RISA-3316): a headless slice handed off, was redone and
// handed off again. The --wait that raised the second one wrote to /dev/null (the redo's own
// chained `risa watch --wait`), so every later reading must still show it until `--handoff`
// reads it; the first hand-off's raise must not hide it either.
import { describe, expect, it } from "vitest";
import { decide, hasAction, nextState, settingsFrom, stateAfterRead } from "./sessions/watch.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const M = 60_000;
const at = (min) => new Date(NOW - min * M).toISOString();
const settings = settingsFrom({});

const FIRST = { at: at(40), head: "a".repeat(40), text: "Hand-off: slice 4\n\nrerun on opus", final: true };
const REDO = { at: at(10), head: "b".repeat(40), text: "Done.\n\nHand-off: slice 4\n\nbuilt", final: true };

/** The redone headless slice: live and busy, or with its session ended. */
const slice = (handoff, extra = {}) => ({
  n: "4",
  name: "topic-4",
  status: "redo on opus",
  unknown: false,
  stopped: false,
  headless: { name: "slice-topic-4", restart: "risa slice topic 4 --restart" },
  ended: null,
  handoff,
  handoffMissing: null,
  handoffMerged: false,
  branchMerged: false,
  mergedAt: null,
  firstAt: at(30),
  startedAt: at(30),
  lastActivityAt: at(1),
  lastProgressAt: at(5),
  running: ["bash -c risa check --quick"],
  wait: null,
  leases: [],
  dirty: false,
  risky: null,
  openAsk: null,
  unreadSince: null,
  ...extra,
});
const ended = (handoff) =>
  slice(handoff, {
    headless: null,
    stopped: true,
    running: [],
    ended: { name: "slice-topic-4", restart: "risa slice topic 4 --restart" },
  });
const read = (w, state) =>
  decide({
    now: NOW,
    workers: [w],
    orchestrator: null,
    marks: {},
    usual: null,
    settings,
    handoffsRaised: state?.handoffs ?? {},
    handoffsUnread: state?.handoffsUnread ?? {},
  });

describe("a redo's hand-off (RISA-3316)", () => {
  it("reads handoff until --handoff reads it, though a --wait raised it", () => {
    // The first hand-off was raised and read; the redo runs with no new hand-off: as before.
    const firstRead = stateAfterRead(null, "4", FIRST.at);
    expect(read(slice(FIRST), firstRead).workers[0]).toMatchObject({ state: "ok", action: "none" });
    // The redo hands off: fresh past the first's raise.
    const fresh = read(slice(REDO), firstRead);
    expect(fresh.workers[0]).toMatchObject({ action: "handoff", handoffAt: REDO.at });
    // A --wait raises it and its output goes nowhere.
    const raised = nextState(firstRead, fresh, NOW, null, { raise: true });
    // Every later reading still shows it, the session live or ended; a --wait doesn't return on it.
    for (const w of [slice(REDO), ended(REDO)]) {
      const later = read(w, raised);
      expect(later.workers[0]).toMatchObject({ action: "handoff", handoffAt: REDO.at });
      expect(hasAction(later)).toBe(false);
      // Read with --handoff: done.
      expect(read(w, stateAfterRead(raised, "4", REDO.at)).workers[0].action).toBe("none");
    }
  });
});
