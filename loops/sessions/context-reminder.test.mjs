// What the context watch tells a session of its size (context-reminder.ts): the step, whose words, the limit.
import { describe, expect, it } from "vitest";
import {
  backlogUrgentReminder,
  hookDecision,
  inboxRotate,
  orchestratorReminder,
  orchestratorUrgentReminder,
  planCarryOnLine,
} from "./context-reminder.ts";
import { handOffLine } from "./handoff-line.ts";
import { limitsFor } from "./context-size.ts";
import { toolCmd } from "../config/config.ts";

const PID = 99_999_999;
const MIN = 60_000;
const NOW = Date.parse("2026-11-22T12:00:00Z");

describe("hookDecision", () => {
  const facts = { pid: PID, now: NOW, limit: 160_000, remindMs: 10 * MIN };
  const iso = (t) => new Date(t).toISOString();
  /** The reason a decision gives: its step, whose words, the size, the limit passed and the hard limit. */
  const why = (kind, to, size, limit, hard) => ({ kind, to, size, limit, hard });

  it("is silent under the soft limit, and clears the watch once back under it", () => {
    const d = hookDecision(
      {
        pid: PID,
        firstOverAt: iso(NOW),
        remindedAt: iso(NOW),
        remindedSize: 170_000,
        hardOverAt: iso(NOW),
        nudgeAt: iso(NOW),
      },
      { ...facts, size: 160_000 },
    );
    expect(d.reason).toBeNull();
    expect(d.message).toBeNull();
    expect(d.record).toEqual({ pid: PID, size: 160_000, readAt: iso(NOW) });
  });

  it("tells an orchestrator its soft step past soft, then only every further 25k, whatever the time", () => {
    const first = hookDecision(null, { ...facts, size: 170_000 });
    expect(first.reason).toEqual(why("soft", "orchestrator", 170_000, 160_000, 225_000));
    expect(first.record.hardOverAt).toBeUndefined();
    const quiet = hookDecision(first.record, { ...facts, size: 194_999, now: NOW + 60 * MIN });
    expect(quiet.reason).toBeNull();
    expect(quiet.record.firstOverAt).toBe(iso(NOW));
    expect(hookDecision(quiet.record, { ...facts, size: 195_000 }).reason).toEqual(
      why("soft", "orchestrator", 195_000, 160_000, 225_000),
    );
  });

  it("tells an orchestrator its hard step past hard at the crossing, then only after the repeat time", () => {
    const soft = hookDecision(null, { ...facts, size: 220_000 });
    const first = hookDecision(soft.record, { ...facts, size: 226_000, now: NOW + MIN });
    expect(first.reason).toEqual(why("hard", "orchestrator", 226_000, 225_000, 225_000));
    expect(first.record.hardOverAt).toBe(iso(NOW + MIN));
    const soon = hookDecision(first.record, { ...facts, size: 260_000, now: NOW + 10 * MIN });
    expect(soon.reason).toBeNull();
    const later = hookDecision(soon.record, { ...facts, size: 261_000, now: NOW + 11 * MIN });
    expect(later.reason).toEqual(why("hard", "orchestrator", 261_000, 225_000, 225_000));
    expect(later.record.hardOverAt).toBe(iso(NOW + MIN));
  });

  it("takes the hard limit it is given, watching it never below the soft one", () => {
    expect(hookDecision(null, { ...facts, size: 205_000, hard: 200_000 }).reason).toEqual(
      why("hard", "orchestrator", 205_000, 200_000, 200_000),
    );
    const below = hookDecision(null, { ...facts, size: 170_000, hard: 100_000 });
    expect(below.reason).toEqual(why("hard", "orchestrator", 170_000, 100_000, 100_000));
    expect(hookDecision(null, { ...facts, size: 150_000, hard: 100_000 }).reason).toBeNull();
  });

  it("tells a lead each step in its own words, the backlog's urgent one unlike it", () => {
    const told = (/** @type {number} */ size) =>
      hookDecision(null, { ...facts, size, urgent: 200_000, hard: 250_000, lead: true });
    expect([170_000, 210_000, 260_000].map((n) => told(n).reason)).toEqual([
      why("soft", "lead", 170_000, 160_000, 250_000),
      why("urgent", "lead", 210_000, 200_000, 250_000),
      why("hard", "lead", 260_000, 250_000, 250_000),
    ]);
    expect(told(260_000).message).toContain(`${toolCmd.prd} rotate --self`);
  });

  it("drops the hard watch and any nudge once back between the limits", () => {
    const hard = { pid: PID, firstOverAt: iso(NOW), hardOverAt: iso(NOW), nudgeAt: iso(NOW) };
    const d = hookDecision(hard, { ...facts, size: 200_000 });
    expect(d.record.hardOverAt).toBeUndefined();
    expect(d.record.nudgeAt).toBeUndefined();
    expect(d.reason).toEqual(why("soft", "orchestrator", 200_000, 160_000, 225_000));
  });

  it("delivers a waiting nudge once and marks it", () => {
    const waiting = {
      pid: PID,
      firstOverAt: iso(NOW - MIN),
      hardOverAt: iso(NOW - MIN),
      remindedAt: iso(NOW - MIN),
      nudgeAt: iso(NOW),
    };
    const d = hookDecision(waiting, { ...facts, size: 240_000 });
    expect(d.reason).toEqual(why("nudge", "orchestrator", 240_000, 225_000, 225_000));
    expect(d.record.nudgeDeliveredAt).toBe(iso(NOW));
    expect(hookDecision(d.record, { ...facts, size: 240_000, now: NOW + MIN }).reason).toBeNull();
  });

  it("is silent while kept, and reminds once the keep has expired", () => {
    const kept = { pid: PID, keep: { reason: "landing", until: iso(NOW + MIN) }, nudgeAt: iso(NOW) };
    const d = hookDecision(kept, { ...facts, size: 240_000 });
    expect(d.reason).toBeNull();
    expect(d.record.nudgeDeliveredAt).toBeUndefined();
    const after = hookDecision(d.record, { ...facts, size: 240_000, now: NOW + 2 * MIN });
    expect(after.reason?.kind).toBe("nudge");
    expect(after.record.keep).toBeUndefined();
  });

  it("starts clean for a new session under the name, and gives a loop its own limits", () => {
    const old = { pid: 1, remindedAt: iso(NOW), keep: { reason: "x", until: iso(NOW + MIN) } };
    expect(hookDecision(old, { ...facts, size: 170_000 }).reason).toEqual(
      why("soft", "orchestrator", 170_000, 160_000, 225_000),
    );
    const loop = hookDecision(null, { ...facts, size: 180_000, loop: true });
    expect(loop.reason).toEqual(why("soft", "loop", 180_000, 175_000, 300_000));
  });

  describe("a builder's size (RISA-4686)", () => {
    const builder = (current, size, { conversation = "c1", ...extra } = {}) =>
      hookDecision(current, { ...facts, size, builder: { conversation }, ...extra });
    /** A record after readings of SIZES, all from one process. */
    const after = (...sizes) => sizes.reduce((r, s) => builder(r, s).record, null);

    it("hears nothing of a size, nor of one compaction; after the second it hands off, again only after the interval", () => {
      expect(builder(null, 300_000).reason).toBeNull();
      expect(builder(after(300_000), 40_000).reason).toBeNull();
      const second = builder(after(300_000, 40_000, 280_000), 45_000);
      expect(second.reason).toMatchObject({ kind: "compacted", to: "builder", compactions: 2 });
      expect(second.message).toBeTruthy();
      expect(builder(second.record, 50_000, { now: NOW + 9 * MIN }).reason).toBeNull();
      expect(builder(second.record, 50_000, { now: NOW + 11 * MIN }).reason?.kind).toBe("compacted");
    });

    it("counts no small drop, and none from a reading under 100k", () => {
      expect(after(300_000, 160_000).compactions).toBe(0);
      expect(after(90_000, 20_000).compactions).toBe(0);
    });

    it("keeps the count under a new pid of the same conversation, and starts at zero for a new one", () => {
      const once = after(300_000, 40_000);
      expect(builder(once, 60_000, { pid: PID - 1 }).record).toMatchObject({ pid: PID - 1, compactions: 1 });
      // The compaction fell between two processes: the last reading still counts.
      expect(builder(after(300_000), 40_000, { pid: PID - 1 }).record.compactions).toBe(1);
      expect(builder(once, 60_000, { pid: PID - 1, conversation: "c2" }).record.compactions).toBe(0);
      expect(builder(once, 60_000, { pid: PID - 1, conversation: null }).record.compactions).toBe(0);
    });

    it("is silent while kept", () => {
      const kept = { ...after(300_000, 40_000, 280_000), keep: { reason: "x", until: iso(NOW + MIN) } };
      expect(builder(kept, 40_000).reason).toBeNull();
      expect(builder(kept, 40_000, { now: NOW + 2 * MIN }).reason?.kind).toBe("compacted");
    });
  });

  describe("a subagent's soft and hard limits", () => {
    const loop = (current, size, extra = {}) =>
      hookDecision(current, { ...facts, size, loop: true, ...extra });

    it("ignores the session limit, and is silent up to the soft limit", () => {
      expect(loop(null, 175_000).reason).toBeNull();
      expect(loop(null, 100_000, { limit: 1000 }).reason).toBeNull();
    });

    it("gives its soft step past soft, then only every further 25k, whatever the time", () => {
      const first = loop(null, 180_000);
      expect(first.reason).toEqual(why("soft", "loop", 180_000, 175_000, 300_000));
      const quiet = loop(first.record, 204_999, { now: NOW + 60 * MIN });
      expect(quiet.reason).toBeNull();
      expect(loop(quiet.record, 205_000).reason).toEqual(why("soft", "loop", 205_000, 175_000, 300_000));
    });

    it("gives its hard step on every call past hard, even straight from under soft or with a keep", () => {
      const first = loop({ pid: PID, size: 170_000 }, 310_000);
      expect(first.reason).toEqual(why("hard", "loop", 310_000, 300_000, 300_000));
      expect(loop(first.record, 310_001).reason?.kind).toBe("hard");
      const kept = { ...first.record, keep: { reason: "x", until: iso(NOW + MIN) } };
      expect(loop(kept, 310_002).reason?.kind).toBe("hard");
    });

    it("lowers the mark on a shrink between the limits, and clears it under soft", () => {
      const high = loop(null, 274_000);
      const lower = loop(high.record, 200_000);
      expect(lower.reason).toBeNull();
      expect(lower.record.remindedSize).toBe(200_000);
      expect(loop(lower.record, 225_000).reason).toEqual(why("soft", "loop", 225_000, 175_000, 300_000));
      const under = loop(high.record, 95_000);
      expect(under.record.remindedSize).toBeUndefined();
      expect(loop(under.record, 180_000).reason?.kind).toBe("soft");
    });

    it("handles a record from the old hook: no size mark, and no time throttle", () => {
      const old = { pid: PID, firstOverAt: iso(NOW), remindedAt: iso(NOW) };
      expect(loop(old, 180_000).reason?.kind).toBe("soft");
      expect(loop(old, 310_000).reason?.kind).toBe("hard");
    });
  });

  describe("a backlog session's soft limit", () => {
    const backlog = (current, size, extra = {}) =>
      hookDecision(current, { ...facts, size, backlog: true, ...extra });

    it("gives its soft step past soft, naming no hard limit", () => {
      expect(backlog(null, 170_000).reason).toEqual(why("soft", "backlog", 170_000, 160_000, null));
    });

    it("repeats only every further 25k, and never turns into a hard step past the orchestrator's hard limit", () => {
      const first = backlog(null, 170_000);
      expect(backlog(first.record, 194_999, { now: NOW + 60 * MIN }).reason).toBeNull();
      const far = backlog(first.record, 400_000);
      expect(far.reason).toEqual(why("soft", "backlog", 400_000, 160_000, null));
      expect(far.record.hardOverAt).toBe(iso(NOW));
    });

    it("gets a nudge past the soft limit under urgent", () => {
      const waiting = { ...backlog(null, 240_000).record, nudgeAt: iso(NOW) };
      expect(backlog(waiting, 245_000).reason).toEqual(why("nudge", "backlog", 245_000, 160_000, null));
    });

    it("gets a nudge past the urgent limit once over it, and past soft under it", () => {
      const waiting = { ...backlog(null, 240_000, { urgent: 200_000 }).record, nudgeAt: iso(NOW) };
      const nudge = backlog(waiting, 245_000, { urgent: 200_000 });
      expect(nudge.reason).toEqual(why("nudge", "backlog", 245_000, 200_000, null));
      expect(nudge.record.nudgeDeliveredAt).toBe(iso(NOW));
      // An urgent limit set above the size: the nudge is the soft one.
      const under = backlog(waiting, 245_000, { urgent: 300_000 });
      expect(under.reason).toEqual(why("nudge", "backlog", 245_000, 160_000, null));
    });
  });

  describe("a planner's limits", () => {
    const planner = (current, size, extra = {}) =>
      hookDecision(current, {
        ...facts,
        size,
        limit: 160_000,
        hard: 250_000,
        plan: { topic: "t" },
        ...extra,
      });

    it("gives a planner's soft step past soft, then only every further 25k", () => {
      expect(planner(null, 150_000).reason).toBeNull();
      const first = planner(null, 170_000);
      expect(first.reason).toEqual(why("soft", "planner", 170_000, 160_000, 250_000));
      expect(planner(first.record, 194_999, { now: NOW + 60 * MIN }).reason).toBeNull();
      expect(planner(first.record, 195_000).reason).toEqual(
        why("soft", "planner", 195_000, 160_000, 250_000),
      );
    });

    it("gives its hard step past hard, at the crossing and after the repeat time", () => {
      expect(planner(null, 240_000).reason?.kind).toBe("soft");
      const first = planner(null, 260_000);
      expect(first.reason).toEqual(why("hard", "planner", 260_000, 250_000, 250_000));
      expect(planner(first.record, 261_000, { now: NOW + MIN }).reason).toBeNull();
      expect(planner(first.record, 261_000, { now: NOW + 11 * MIN }).reason?.kind).toBe("hard");
    });

    it("reads a planner's store flag only when it speaks, and its words follow the flag", () => {
      let reads = 0;
      const store = (/** @type {boolean} */ s) => () => {
        reads++;
        return s;
      };
      expect(planner(null, 150_000, { plan: { topic: "t", store: store(true) } }).reason).toBeNull();
      expect(reads).toBe(0);
      const messages = (/** @type {boolean} */ s) => [
        planner(null, 170_000, { plan: { topic: "t", store: store(s) } }).message,
        planner(null, 210_000, { plan: { topic: "t", store: store(s) }, urgent: 200_000 }).message,
        planner(null, 260_000, { plan: { topic: "t", store: store(s) } }).message,
        planCarryOnLine("t", "main", "work", s),
        handOffLine("plan", "t", "main", "work", { store: s }),
      ];
      const [inStore, inRepo] = [messages(true), messages(false)];
      expect(reads).toBe(6);
      inStore.forEach((m, i) => expect(m).not.toBe(inRepo[i]));
    });
  });

  describe("the urgent limit", () => {
    const kinds = {
      orchestrator: { limit: 120_000, urgent: 175_000, hard: 225_000 },
      planner: { limit: 160_000, urgent: 200_000, hard: 250_000, plan: { topic: "t" } },
      backlog: { limit: 160_000, urgent: 200_000, hard: 225_000, backlog: true },
      inbox: { limit: 160_000, urgent: 200_000, hard: 225_000, inbox: inboxRotate("/m") },
    };

    for (const [kind, k] of Object.entries(kinds)) {
      const at = (current, size, now = NOW) => hookDecision(current, { ...facts, ...k, size, now });
      const a = kind === "orchestrator" ? "an" : "a";
      const hard = kind === "backlog" || kind === "inbox" ? null : k.hard;

      it(`reminds ${a} ${kind} at the crossing and every remindMs past it, and clears the mark back under it`, () => {
        const soft = at(null, k.urgent - 5000, NOW - MIN);
        expect(soft.reason?.kind).toBe("soft");
        const first = at(soft.record, k.urgent + 1000);
        expect(first.reason).toEqual(why("urgent", kind, k.urgent + 1000, k.urgent, hard));
        expect(first.record.urgentOverAt).toBe(iso(NOW));
        expect(first.record.hardOverAt).toBeUndefined();
        const soon = at(first.record, k.urgent + 2000, NOW + 9 * MIN);
        expect(soon.reason).toBeNull();
        const later = at(soon.record, k.urgent + 3000, NOW + 10 * MIN);
        expect(later.reason).toEqual(why("urgent", kind, k.urgent + 3000, k.urgent, hard));
        expect(later.record.urgentOverAt).toBe(iso(NOW));
        const back = at(later.record, k.urgent - 1000, NOW + 11 * MIN);
        expect(back.record.urgentOverAt).toBeUndefined();
        expect(back.reason?.kind).not.toBe("urgent");
      });

      it(`leaves ${a} ${kind}'s soft reminders as they were between soft and urgent`, () => {
        const without = { ...facts, ...k, urgent: undefined };
        for (const size of [k.limit + 10_000, k.urgent - 1]) {
          const d = at(null, size);
          expect(d.reason).toEqual(why("soft", kind, size, k.limit, hard));
          expect(d.reason).toEqual(hookDecision(null, { ...without, size }).reason);
          expect(d.record.urgentOverAt).toBeUndefined();
        }
      });
    }

    it("tells a session with only a wait left to keep waiting, past urgent and not past hard (RISA-5137)", () => {
      const waits = /only a wait left.*keep waiting/;
      expect(orchestratorUrgentReminder(180_000, 175_000, 225_000)).toMatch(waits);
      expect(backlogUrgentReminder(165_000, 160_000)).toMatch(waits);
      expect(backlogUrgentReminder(165_000, 160_000, inboxRotate("/m"))).toMatch(waits);
      expect(orchestratorReminder(230_000, 225_000)).not.toMatch(waits);
    });

    it("leaves an orchestrator's and a planner's hard reminders past hard", () => {
      const o = hookDecision(null, { ...facts, ...kinds.orchestrator, size: 230_000 });
      expect(o.reason).toEqual(why("hard", "orchestrator", 230_000, 225_000, 225_000));
      expect(o.record.urgentOverAt).toBe(iso(NOW));
      const p = hookDecision(null, { ...facts, ...kinds.planner, size: 255_000 });
      expect(p.reason).toEqual(why("hard", "planner", 255_000, 250_000, 250_000));
    });
  });

  describe("RISA-1270: backlog and inbox at 90k/125k with no hard limit, the tender at 60k/90k", () => {
    const none = { env: {}, config: null };
    const at = (kind, current, size, extra = {}) => {
      const l = limitsFor(kind, none);
      const who =
        kind === "backlog"
          ? { backlog: true }
          : kind === "inbox"
            ? { inbox: inboxRotate("/m") }
            : { tender: true };
      return hookDecision(current, {
        ...facts,
        limit: l.soft,
        urgent: l.urgent,
        // A session with no hard limit of its own is given the orchestrator's (sizeReminder).
        hard: l.hard ?? 225_000,
        ...who,
        size,
        ...extra,
      });
    };

    it("gives backlog and inbox 90k soft, 125k urgent and no hard; the tender 60k soft and 90k hard", () => {
      for (const kind of ["backlog", "inbox"])
        expect(limitsFor(kind, none)).toEqual({ soft: 90_000, urgent: 125_000, hard: null });
      expect(limitsFor("tender", none)).toMatchObject({ soft: 60_000, hard: 90_000 });
      // The tender's role takes risa.json's roles.tender.context.
      const config = { roles: { tender: { context: { soft: 50_000, hard: 80_000 } } } };
      expect(limitsFor("tender", { env: {}, config })).toMatchObject({ soft: 50_000, hard: 80_000 });
      expect(limitsFor("backlog", { env: {}, config })).toEqual(limitsFor("backlog", none));
    });

    for (const kind of ["backlog", "inbox"]) {
      it(`gives a ${kind} session its soft step past soft and its urgent step past urgent, never a hard one`, () => {
        expect(at(kind, null, 89_000).reason).toBeNull();
        const soft = at(kind, null, 100_000);
        expect(soft.reason).toEqual(why("soft", kind, 100_000, 90_000, null));
        const urgent = at(kind, soft.record, 130_000);
        expect(urgent.reason).toEqual(why("urgent", kind, 130_000, 125_000, null));
        // Far past: still the urgent step, never a hard limit's.
        expect(at(kind, null, 400_000).reason).toEqual(why("urgent", kind, 400_000, 125_000, null));
      });
    }

    it("gives the tender its soft step past soft and its hard step past hard, with no urgent step", () => {
      expect(at("tender", null, 59_000).reason).toBeNull();
      const soft = at("tender", null, 65_000);
      expect(soft.reason).toEqual(why("soft", "tender", 65_000, 60_000, 90_000));
      expect(at("tender", soft.record, 70_000).reason).toBeNull();
      const hard = at("tender", soft.record, 95_000);
      expect(hard.reason).toEqual(why("hard", "tender", 95_000, 90_000, 90_000));
      expect(hard.record.urgentOverAt).toBeUndefined();
      expect(at("tender", hard.record, 96_000, { now: NOW + MIN }).reason).toBeNull();
      expect(at("tender", hard.record, 96_000, { now: NOW + 11 * MIN }).reason?.kind).toBe("hard");
    });
  });

  describe("the coordinator, whose hand-off is its own call: soft and urgent steps, never a hard one", () => {
    const none = { env: {}, config: null };
    const l = limitsFor("coordinator", none);
    const at = (current, size, extra = {}) =>
      hookDecision(current, {
        ...facts,
        limit: l.soft,
        urgent: l.urgent,
        // The hook hands on the orchestrator's, its kind having none.
        hard: /** @type {number} */ (limitsFor("prd", none).hard),
        coordinator: true,
        size,
        ...extra,
      });

    it("has no hard limit, whatever a project sets; its role's config and env move the other two", () => {
      expect(l.hard).toBeNull();
      const config = { roles: { coordinator: { context: { soft: 50_000, urgent: 70_000, hard: 80_000 } } } };
      expect(limitsFor("coordinator", { env: {}, config })).toEqual({
        soft: 50_000,
        urgent: 70_000,
        hard: null,
      });
      expect(limitsFor("tender", { env: {}, config })).toEqual(limitsFor("tender", none));
      const env = { RISA_CONTEXT_LIMIT: "40000" };
      expect(limitsFor("coordinator", { env, config }).soft).toBe(40_000);
    });

    it("past soft: its soft step; again one SOFT_REPEAT later", () => {
      expect(at(null, l.soft - 1).reason).toBeNull();
      const soft = at(null, l.soft + 1_000);
      expect(soft.reason).toEqual(why("soft", "coordinator", l.soft + 1_000, l.soft, null));
      expect(at(soft.record, l.soft + 25_000).reason).toBeNull();
      expect(at(soft.record, l.soft + 26_000).reason?.kind).toBe("soft");
    });

    it("past urgent, however far: its urgent step, repeated after the repeat time, and nothing for the dispatcher", () => {
      const size = l.urgent + 200_000;
      const urgent = at(at(null, l.soft + 1_000).record, size);
      expect(urgent.reason).toEqual(why("urgent", "coordinator", size, l.urgent, null));
      expect(urgent.record.hardOverAt).toBeUndefined();
      expect(at(urgent.record, size, { now: NOW + MIN }).reason).toBeNull();
      expect(at(urgent.record, size, { now: NOW + 11 * MIN }).reason?.kind).toBe("urgent");
    });
  });

  it("builds the inbox session's hand-off from the configured command, run in the main checkout", () => {
    // The fixture project's command is a package script (`pnpm prd`): it needs main as its cwd.
    expect(inboxRotate("/m")).toBe(`cd /m && ${toolCmd.prd} rotate --self`);
    expect(inboxRotate("/m", "acme")).toBe("cd /m && acme rotate --self");
  });

  it("gives the inbox session its own steps: soft, then a nudge it marks", () => {
    const inbox = inboxRotate("/m");
    const first = hookDecision(null, { ...facts, size: 170_000, inbox });
    expect(first.reason).toEqual(why("soft", "inbox", 170_000, 160_000, null));
    const waiting = { ...first.record, nudgeAt: iso(NOW) };
    const nudge = hookDecision(waiting, { ...facts, size: 240_000, inbox });
    expect(nudge.reason).toEqual(why("nudge", "inbox", 240_000, 160_000, null));
    expect(nudge.record.nudgeDeliveredAt).toBe(iso(NOW));
  });

  it("gives an orchestrator a 120k soft limit, a planner 160k and backlog and inbox 90k", () => {
    const soft = (/** @type {string | undefined} */ kind) => limitsFor(kind, { env: {}, config: null }).soft;
    expect(soft("prd")).toBe(120_000);
    for (const kind of ["plan", undefined]) expect(soft(kind)).toBe(160_000);
    for (const kind of ["inbox", "backlog"]) expect(soft(kind)).toBe(90_000);
    const at125 = { ...facts, size: 125_000 };
    expect(hookDecision(null, { ...at125, limit: soft("prd") }).reason).toEqual(
      why("soft", "orchestrator", 125_000, 120_000, 225_000),
    );
    expect(hookDecision(null, { ...at125, limit: soft("plan"), loop: true }).reason).toBeNull();
    expect(limitsFor("prd", { env: {}, config: null }).hard).toBe(225_000);
  });
});
