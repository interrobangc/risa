// The context watch (context.mjs): the size read, the hook's decision, the hook
// as a command and `pnpm prd context`, against temporary folders. All
// transcript text is fictional; no real transcript or session is touched.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitInit, withOldGit } from "./git-init.mjs";
import {
  agentTranscript,
  hookDecision,
  inboxRotate,
  limitsFor,
  liveSizes,
  messagesNote,
  planCarryOnLine,
  sessionNote,
  runHook,
  storeTopic,
  sizeFromTranscript,
} from "./context.mjs";
import {
  consoleSig,
  createMessage,
  listMessages,
  MessageError,
  parseQueue,
  renderQueue,
  sessionMailbox,
} from "./messages.mjs";
import { toolCmd } from "./config.mjs";
import { handOffLine } from "./account.mjs";
import { processOf } from "./sessions.mjs";
import { label, personaFor } from "./flavor.mjs";
import { tempDir } from "./test-temp.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { storeFor } from "../backlog/inbox-store.mjs";

const CONTEXT = new URL("./context.mjs", import.meta.url).pathname;
// The test sessions' pid: past any pid the OS hands out (macOS 99999, Linux at most
// 2^22), so `--all` never finds a real process behind it.
const PID = 99_999_999;
const MIN = 60_000;
const NOW = Date.parse("2026-11-22T12:00:00Z");

const assistant = (input, read = 0, create = 0, extra = {}) =>
  JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: input,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: create,
        output_tokens: 999,
      },
    },
    ...extra,
  });

describe("sizeFromTranscript", () => {
  it("sums input, cache read and cache creation of the last assistant usage", () => {
    const text = [assistant(1, 2, 3), JSON.stringify({ type: "user" }), assistant(10, 20_000, 300)].join(
      "\n",
    );
    expect(sizeFromTranscript(text)).toBe(20_310);
  });

  it("gives no size for an empty transcript or lines without usage", () => {
    expect(sizeFromTranscript("")).toBeNull();
    expect(
      sizeFromTranscript(`${JSON.stringify({ type: "user", usage: 1 })}\n{"type":"assistant"}`),
    ).toBeNull();
  });

  it("skips a half-written last line, and gives none when it is the only one", () => {
    const half = '{"type":"assistant","message":{"usage":{"input_tokens":7';
    expect(sizeFromTranscript(`${assistant(5)}\n${half}`)).toBe(5);
    expect(sizeFromTranscript(half)).toBeNull();
  });

  it("skips a client-made all-zero usage, and subagent lines unless reading an agent", () => {
    expect(sizeFromTranscript(`${assistant(5)}\n${assistant(0)}`)).toBe(5);
    const side = assistant(9, 0, 0, { isSidechain: true });
    expect(sizeFromTranscript(`${assistant(5)}\n${side}`)).toBe(5);
    expect(sizeFromTranscript(side, { agent: true })).toBe(9);
  });
});

describe("agentTranscript", () => {
  it("finds the agent's own file beside the session's transcript", () => {
    expect(agentTranscript({ agent_id: "abc", transcript_path: "/p/s1.jsonl" })).toBe(
      "/p/s1/subagents/agent-abc.jsonl",
    );
    expect(agentTranscript({ agent_id: "agent-abc", transcript_path: "/p/s1.jsonl" })).toBe(
      "/p/s1/subagents/agent-abc.jsonl",
    );
    expect(agentTranscript({ agent_id: "abc", transcript_path: "/p/s1/subagents/agent-abc.jsonl" })).toBe(
      "/p/s1/subagents/agent-abc.jsonl",
    );
    expect(agentTranscript({ agent_id: "abc", agent_transcript_path: "/x/a.jsonl" })).toBe("/x/a.jsonl");
    expect(agentTranscript({ agent_id: "../up", transcript_path: "/p/s1.jsonl" })).toBeNull();
  });
});

describe("hookDecision", () => {
  const facts = { pid: PID, now: NOW, limit: 160_000, remindMs: 10 * MIN };
  const iso = (t) => new Date(t).toISOString();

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
    expect(d.message).toBeNull();
    expect(d.record).toEqual({ pid: PID, size: 160_000, readAt: iso(NOW) });
  });

  it("tells an orchestrator to rotate at the next wave boundary past soft, then only every further 25k, whatever the time", () => {
    const first = hookDecision(null, { ...facts, size: 170_000 });
    expect(first.message).toContain("170k");
    expect(first.message).toContain("soft limit of 160k");
    expect(first.message).toContain("hard limit is 225k");
    expect(first.message).toContain("Rotate unasked between waves only: at the next wave boundary");
    expect(first.message).toContain("write _Status_ as the brief");
    expect(first.message).toContain("run `pnpm prd rotate`, without asking");
    expect(first.message).toContain("Not mid-wave");
    expect(first.message).not.toContain('--mid-wave --reason "context"');
    expect(first.message).not.toContain("Judge");
    expect(first.record.hardOverAt).toBeUndefined();
    const quiet = hookDecision(first.record, { ...facts, size: 194_999, now: NOW + 60 * MIN });
    expect(quiet.message).toBeNull();
    expect(quiet.record.firstOverAt).toBe(iso(NOW));
    expect(hookDecision(quiet.record, { ...facts, size: 195_000 }).message).toContain("195k");
  });

  it("tells an orchestrator to rotate past hard at the crossing, then only after the repeat time", () => {
    const soft = hookDecision(null, { ...facts, size: 220_000 });
    const first = hookDecision(soft.record, { ...facts, size: 226_000, now: NOW + MIN });
    expect(first.message).toContain("past the hard limit of 225k");
    expect(first.message).toContain('pnpm prd rotate --mid-wave --reason "context"');
    expect(first.message).toContain('pnpm prd context --keep "<why>"');
    expect(first.message).not.toContain("Judge");
    expect(first.record.hardOverAt).toBe(iso(NOW + MIN));
    const soon = hookDecision(first.record, { ...facts, size: 260_000, now: NOW + 10 * MIN });
    expect(soon.message).toBeNull();
    const later = hookDecision(soon.record, { ...facts, size: 261_000, now: NOW + 11 * MIN });
    expect(later.message).toContain("261k");
    expect(later.record.hardOverAt).toBe(iso(NOW + MIN));
  });

  it("takes the hard limit it is given, never below the soft one", () => {
    expect(hookDecision(null, { ...facts, size: 205_000, hard: 200_000 }).message).toContain(
      "hard limit of 200k",
    );
    const below = hookDecision(null, { ...facts, size: 170_000, hard: 100_000 });
    expect(below.message).toContain("hard limit of 100k");
    expect(hookDecision(null, { ...facts, size: 150_000, hard: 100_000 }).message).toBeNull();
  });

  it("drops the hard watch and any nudge once back between the limits", () => {
    const hard = { pid: PID, firstOverAt: iso(NOW), hardOverAt: iso(NOW), nudgeAt: iso(NOW) };
    const d = hookDecision(hard, { ...facts, size: 200_000 });
    expect(d.record.hardOverAt).toBeUndefined();
    expect(d.record.nudgeAt).toBeUndefined();
    expect(d.message).toContain("soft limit");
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
    expect(d.message).toContain("second notice");
    expect(d.message).toContain("hard limit of 225k");
    expect(d.record.nudgeDeliveredAt).toBe(iso(NOW));
    expect(hookDecision(d.record, { ...facts, size: 240_000, now: NOW + MIN }).message).toBeNull();
  });

  it("is silent while kept, and reminds once the keep has expired", () => {
    const kept = { pid: PID, keep: { reason: "landing", until: iso(NOW + MIN) }, nudgeAt: iso(NOW) };
    const d = hookDecision(kept, { ...facts, size: 240_000 });
    expect(d.message).toBeNull();
    expect(d.record.nudgeDeliveredAt).toBeUndefined();
    const after = hookDecision(d.record, { ...facts, size: 240_000, now: NOW + 2 * MIN });
    expect(after.message).toContain("second notice");
    expect(after.record.keep).toBeUndefined();
  });

  it("starts clean for a new session under the name, and gives a loop its own words", () => {
    const old = { pid: 1, remindedAt: iso(NOW), keep: { reason: "x", until: iso(NOW + MIN) } };
    expect(hookDecision(old, { ...facts, size: 170_000 }).message).toContain("this session");
    const loop = hookDecision(null, { ...facts, size: 180_000, loop: true });
    expect(loop.message).toContain("this agent");
    expect(loop.message).toContain("fresh `--continue` agent");
  });

  describe("a subagent's soft and hard limits", () => {
    const loop = (current, size, extra = {}) =>
      hookDecision(current, { ...facts, size, loop: true, ...extra });

    it("ignores the session limit, and is silent up to the soft limit", () => {
      expect(loop(null, 175_000).message).toBeNull();
      expect(loop(null, 100_000, { limit: 1000 }).message).toBeNull();
    });

    it("asks it to judge past soft, then only every further 25k, whatever the time", () => {
      const first = loop(null, 180_000);
      expect(first.message).toContain("soft limit of 175k");
      expect(first.message).toContain("Say which you chose");
      expect(first.message).toContain("commit any changes you were asked to make");
      const quiet = loop(first.record, 204_999, { now: NOW + 60 * MIN });
      expect(quiet.message).toBeNull();
      expect(loop(quiet.record, 205_000).message).toContain("205k");
    });

    it("says hand off past hard on every call, even straight from under soft or with a keep", () => {
      const first = loop({ pid: PID, size: 170_000 }, 310_000);
      expect(first.message).toContain("hard limit of 300k");
      expect(first.message).toContain("start no check");
      expect(first.message).toContain("any unfinished fix");
      expect(loop(first.record, 310_001).message).toContain("Hand off now");
      const kept = { ...first.record, keep: { reason: "x", until: iso(NOW + MIN) } };
      expect(loop(kept, 310_002).message).toContain("Hand off now");
    });

    it("lowers the mark on a shrink between the limits, and clears it under soft", () => {
      const high = loop(null, 274_000);
      const lower = loop(high.record, 200_000);
      expect(lower.message).toBeNull();
      expect(lower.record.remindedSize).toBe(200_000);
      expect(loop(lower.record, 225_000).message).toContain("225k");
      const under = loop(high.record, 95_000);
      expect(under.record.remindedSize).toBeUndefined();
      expect(loop(under.record, 180_000).message).toContain("soft limit");
    });

    it("handles a record from the old hook: no size mark, and no time throttle", () => {
      const old = { pid: PID, firstOverAt: iso(NOW), remindedAt: iso(NOW) };
      expect(loop(old, 180_000).message).toContain("soft limit");
      expect(loop(old, 310_000).message).toContain("hard limit");
    });
  });

  describe("a backlog session's soft limit", () => {
    const backlog = (current, size, extra = {}) =>
      hookDecision(current, { ...facts, size, backlog: true, ...extra });

    it("asks it to tell the user and let them choose, never to hand off unasked", () => {
      const first = backlog(null, 170_000);
      expect(first.message).toContain("170k");
      expect(first.message).toContain("soft limit of 160k");
      expect(first.message).toContain("never hand off on your own");
      expect(first.message).toContain("tell them the size and ask whether to hand off or keep going");
      expect(first.message).toContain("if they don't answer, keep going");
      expect(first.message).toContain("never in the middle of a question");
      expect(first.message).toContain("Only on their word to hand off");
      expect(first.message).toContain("pnpm prd rotate --self --brief <that file>");
      expect(first.message).not.toContain("without asking");
      expect(first.message).not.toContain("hard limit");
    });

    it("repeats only every further 25k, and never turns into a hand-off past the orchestrator's hard limit", () => {
      const first = backlog(null, 170_000);
      expect(backlog(first.record, 194_999, { now: NOW + 60 * MIN }).message).toBeNull();
      const far = backlog(first.record, 400_000);
      expect(far.message).toContain("ask whether to hand off or keep going");
      expect(far.message).not.toContain("without asking");
      expect(far.record.hardOverAt).toBe(iso(NOW));
    });

    it("gets a nudge that still leaves the choice to the user", () => {
      const waiting = { ...backlog(null, 240_000).record, nudgeAt: iso(NOW) };
      const nudge = backlog(waiting, 245_000);
      expect(nudge.message).toContain("second notice");
      expect(nudge.message).toContain("Never hand off on your own");
      expect(nudge.message).toContain("if they don't answer, keep going");
      expect(nudge.message).toContain("leaves the session running");
      expect(nudge.message).not.toContain("rotated if they don't answer");
      expect(nudge.message).not.toContain("--mid-wave");
    });

    it("gets a nudge that says hand off unasked once past urgent, and the old one under it", () => {
      const waiting = { ...backlog(null, 240_000, { urgent: 200_000 }).record, nudgeAt: iso(NOW) };
      const nudge = backlog(waiting, 245_000, { urgent: 200_000 });
      expect(nudge.message).toContain("second notice");
      expect(nudge.message).toContain("past the urgent limit of 200k");
      expect(nudge.message).toContain("AskUserQuestion on every step");
      expect(nudge.message).toContain(
        "If no one is talking with you: hand off without asking at the next pause",
      );
      expect(nudge.message).toContain("pnpm prd rotate --self --brief <that file>");
      expect(nudge.message).not.toContain("Never hand off on your own");
      expect(nudge.record.nudgeDeliveredAt).toBe(iso(NOW));
      // An urgent limit set above the size: the nudge keeps the user's choice.
      const under = backlog(waiting, 245_000, { urgent: 300_000 });
      expect(under.message).toContain("Never hand off on your own");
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

    it("tells it to head for landing past soft, then only every further 25k, never an orchestrator's rotate", () => {
      expect(planner(null, 150_000).message).toBeNull();
      const first = planner(null, 170_000);
      expect(first.message).toContain("planning session is at 170k");
      expect(first.message).toContain("past the soft limit of 160k");
      expect(first.message).toContain("Head for landing");
      expect(first.message).toContain("_Hand-over_");
      expect(first.message).not.toContain("rotate`");
      expect(first.message).not.toContain("wave");
      expect(planner(first.record, 194_999, { now: NOW + 60 * MIN }).message).toBeNull();
      expect(planner(first.record, 195_000).message).toContain("195k");
    });

    it("tells it to land or hand over past hard, at the crossing and after the repeat time", () => {
      expect(planner(null, 240_000).message).not.toContain("hard limit of");
      const first = planner(null, 260_000);
      expect(first.message).toContain("past the hard limit of 250k");
      expect(first.message).toContain("hand over now");
      expect(first.message).toContain(`\`${toolCmd.prd} rotate --self --brief-path\``);
      expect(first.message).toContain(`\`${toolCmd.prd} rotate --self --brief <that file>\``);
      expect(planner(first.record, 261_000, { now: NOW + MIN }).message).toBeNull();
      expect(planner(first.record, 261_000, { now: NOW + 11 * MIN }).message).toContain("hand over now");
    });

    it("has each planner reminder, attended or not, hand over by rotate --self --brief, never plan --open or end", () => {
      for (const auto of [false, true]) {
        const plan = { plan: { topic: "t", auto } };
        for (const m of [
          planner(null, 170_000, plan).message,
          planner(null, 210_000, { ...plan, urgent: 200_000 }).message,
          planner(null, 260_000, plan).message,
        ]) {
          expect(m).toContain(`\`${toolCmd.prd} rotate --self --brief-path\``);
          expect(m).toContain(`\`${toolCmd.prd} rotate --self --brief <that file>\``);
          expect(m).not.toContain("--open");
          expect(m).not.toContain(`\`${toolCmd.prd} end`);
          expect(m).not.toContain("--report");
        }
      }
    });

    it("has a store topic's planner save with plans save, never commit on or push plan/<topic>; a repo topic's commit there", () => {
      const messages = (/** @type {boolean} */ store) => [
        planner(null, 170_000, { plan: { topic: "t", store: () => store } }).message,
        planner(null, 210_000, { plan: { topic: "t", store: () => store }, urgent: 200_000 }).message,
        planner(null, 260_000, { plan: { topic: "t", store: () => store } }).message,
        planCarryOnLine("t", "main", "work", store),
        handOffLine("plan", "t", "main", "work", { store }),
      ];
      for (const m of messages(true)) {
        expect(m).toContain(`\`${toolCmd.backlog} plans save t -m`);
        expect(m).toContain("_Hand-over_");
        expect(m).not.toContain("as they stand on plan/t");
        expect(m).not.toContain("push the branch");
      }
      for (const m of messages(false)) {
        expect(m).toMatch(/commit the PRD and plan as they stand on plan\/t/i);
        expect(m).not.toContain("plans save");
      }
    });
  });

  describe("the urgent limit", () => {
    const kinds = {
      orchestrator: { limit: 120_000, urgent: 175_000, hard: 225_000 },
      planner: { limit: 160_000, urgent: 200_000, hard: 250_000, plan: { topic: "t" } },
      backlog: { limit: 160_000, urgent: 200_000, hard: 225_000, backlog: true },
      inbox: { limit: 160_000, urgent: 200_000, hard: 225_000, inbox: inboxRotate("/m") },
    };
    const words = {
      orchestrator: ["Start no new slice", "once the slices in flight are merged", "`pnpm prd rotate`"],
      planner: [
        "Hand over at your next commit",
        "_Hand-over_",
        `\`${toolCmd.prd} rotate --self --brief <that file>\``,
      ],
      backlog: [
        "AskUserQuestion on every step",
        "hand off without asking at the next pause",
        "pnpm prd rotate --self --brief <that file>",
      ],
      inbox: ["AskUserQuestion on every step", "hand off without asking at the next pause", "`cd /m && "],
    };

    for (const [kind, k] of Object.entries(kinds)) {
      const at = (current, size, now = NOW) => hookDecision(current, { ...facts, ...k, size, now });
      const a = kind === "orchestrator" ? "an" : "a";

      it(`reminds ${a} ${kind} at the crossing and every remindMs past it, and clears the mark back under it`, () => {
        const soft = at(null, k.urgent - 5000, NOW - MIN);
        expect(soft.message).toContain("soft limit");
        const first = at(soft.record, k.urgent + 1000);
        expect(first.message).toContain(`past the urgent limit of ${k.urgent / 1000}k`);
        for (const w of words[kind]) expect(first.message).toContain(w);
        expect(first.message).not.toContain("--mid-wave --reason");
        expect(first.record.urgentOverAt).toBe(iso(NOW));
        expect(first.record.hardOverAt).toBeUndefined();
        const soon = at(first.record, k.urgent + 2000, NOW + 9 * MIN);
        expect(soon.message).toBeNull();
        const later = at(soon.record, k.urgent + 3000, NOW + 10 * MIN);
        expect(later.message).toContain("past the urgent limit");
        expect(later.record.urgentOverAt).toBe(iso(NOW));
        const back = at(later.record, k.urgent - 1000, NOW + 11 * MIN);
        expect(back.record.urgentOverAt).toBeUndefined();
        expect(back.message ?? "").not.toContain("urgent");
      });

      it(`leaves ${a} ${kind}'s soft reminders as they were between soft and urgent`, () => {
        const without = { ...facts, ...k, urgent: undefined };
        for (const size of [k.limit + 10_000, k.urgent - 1]) {
          const d = at(null, size);
          expect(d.message).toBe(hookDecision(null, { ...without, size }).message);
          expect(d.record.urgentOverAt).toBeUndefined();
        }
      });
    }

    it("leaves an orchestrator's and a planner's hard reminders past hard", () => {
      const o = hookDecision(null, { ...facts, ...kinds.orchestrator, size: 230_000 });
      expect(o.message).toContain("past the hard limit of 225k");
      expect(o.record.urgentOverAt).toBe(iso(NOW));
      const p = hookDecision(null, { ...facts, ...kinds.planner, size: 255_000 });
      expect(p.message).toContain("past the hard limit of 250k");
      expect(p.message).toContain("hand over now");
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
      it(`asks a ${kind} session past soft, and past urgent asks on every step when talking with the user, else hands off`, () => {
        expect(at(kind, null, 89_000).message).toBeNull();
        const soft = at(kind, null, 100_000);
        expect(soft.message).toContain("soft limit of 90k");
        expect(soft.message).toContain("ask whether to hand off or keep going");
        expect(soft.message).not.toContain("without asking");
        const urgent = at(kind, soft.record, 130_000);
        const m = urgent.message ?? "";
        expect(m).toContain("past the urgent limit of 125k (there is no hard limit)");
        expect(m).toContain("If you are talking with the user");
        expect(m).toContain("AskUserQuestion on every step");
        expect(m).toContain("until they allow the reset");
        expect(m).toContain("If no one is talking with you: hand off without asking at the next pause");
        expect(m).toContain(kind === "inbox" ? "`cd /m && " : "rotate --self --brief <that file>");
        // Far past: still the urgent words, never a hard limit's.
        const far = at(kind, null, 400_000);
        expect(far.message).toContain("AskUserQuestion on every step");
        expect(far.message).not.toContain("hard limit of");
      });
    }

    it("tells the tender past soft to hand off once the items in hand are taken, and past hard now, unasked, by bye", () => {
      expect(at("tender", null, 59_000).message).toBeNull();
      const soft = at("tender", null, 65_000);
      expect(soft.message).toContain("past the soft limit of 60k (the hard limit is 90k)");
      expect(soft.message).toContain(`\`${toolCmd.prd} bye\``);
      expect(soft.message).not.toMatch(/AskUserQuestion|rotate|wave/);
      expect(at("tender", soft.record, 70_000).message).toBeNull();
      const hard = at("tender", soft.record, 95_000);
      expect(hard.message).toContain("past the hard limit of 90k");
      expect(hard.message).toContain("Hand off now, without asking");
      expect(hard.message).toContain(`\`${toolCmd.prd} bye\``);
      expect(hard.message).not.toMatch(/AskUserQuestion|rotate/);
      expect(hard.record.urgentOverAt).toBeUndefined();
      expect(at("tender", hard.record, 96_000, { now: NOW + MIN }).message).toBeNull();
      expect(at("tender", hard.record, 96_000, { now: NOW + 11 * MIN }).message).toContain("Hand off now");
    });
  });

  describe("the coordinator at 60k/90k/110k: it notes its threads and ends by bye, never rotates", () => {
    const none = { env: {}, config: null };
    const l = limitsFor("coordinator", none);
    const at = (current, size, extra = {}) =>
      hookDecision(current, {
        ...facts,
        limit: l.soft,
        urgent: l.urgent,
        hard: /** @type {number} */ (l.hard),
        coordinator: true,
        size,
        ...extra,
      });
    const bye = `\`${toolCmd.prd} bye\``;
    const note = `\`${toolCmd.prd} coordinator note`;

    it("gives the coordinator 60k soft, 90k urgent and 110k hard; its role's config and env override them", () => {
      expect(l).toEqual({ soft: 60_000, urgent: 90_000, hard: 110_000 });
      const config = { roles: { coordinator: { context: { soft: 50_000 } } } };
      expect(limitsFor("coordinator", { env: {}, config })).toEqual({
        soft: 50_000,
        urgent: 90_000,
        hard: 110_000,
      });
      expect(limitsFor("tender", { env: {}, config })).toEqual(limitsFor("tender", none));
      const env = { RISA_CONTEXT_LIMIT: "40000" };
      expect(limitsFor("coordinator", { env, config }).soft).toBe(40_000);
    });

    it("past soft: finish the message in hand, note, bye; again one SOFT_REPEAT later", () => {
      expect(at(null, 59_000).message).toBeNull();
      const soft = at(null, 61_000);
      expect(soft.message).toContain("past the soft limit of 60k (the hard limit is 110k)");
      expect(soft.message).toContain("finish the message in hand");
      expect(soft.message).toContain(note);
      expect(soft.message).toContain(bye);
      expect(at(soft.record, 85_000).message).toBeNull();
      // One SOFT_REPEAT (25k) past the last reminder, still under urgent.
      const again = at(soft.record, 86_000);
      expect(again.message).toContain("past the soft limit of 60k");
      expect(again.message).toContain(bye);
    });

    it("past urgent: take no new message, note and bye now; repeated after the repeat time", () => {
      const soft = at(null, 65_000);
      const urgent = at(soft.record, 95_000);
      expect(urgent.message).toContain("past the urgent limit of 90k (the hard limit is 110k)");
      expect(urgent.message).toContain("Take no new message");
      expect(urgent.message).toContain(note);
      expect(urgent.message).toContain(bye);
      expect(urgent.record.urgentOverAt).toBeDefined();
      expect(at(urgent.record, 96_000, { now: NOW + MIN }).message).toBeNull();
      expect(at(urgent.record, 96_000, { now: NOW + 11 * MIN }).message).toContain("Take no new message");
    });

    it("past hard: bye at once, noting only what is unsaved; and a waiting nudge gives the same", () => {
      const hard = at(null, 115_000);
      expect(hard.message).toContain("past the hard limit of 110k");
      expect(hard.message).toContain("at once");
      expect(hard.message).toContain("only what is not yet saved");
      expect(hard.message).toContain(bye);
      expect(at(hard.record, 116_000, { now: NOW + MIN }).message).toBeNull();
      const nudged = at({ ...hard.record, nudgeAt: new Date(NOW).toISOString() }, 116_000, {
        now: NOW + MIN,
      });
      expect(nudged.message).toContain("past the hard limit of 110k");
    });

    it("names bye in every text and rotate, a brief's file or AskUserQuestion in none", () => {
      const texts = [at(null, 65_000), at(null, 95_000), at(null, 115_000)].map((d) => d.message ?? "");
      for (const m of texts) {
        expect(m).toContain(bye);
        expect(m).not.toMatch(/rotate|--brief|AskUserQuestion|wave/);
      }
    });
  });

  it("builds the inbox session's hand-off from the configured command, run in the main checkout", () => {
    // The fixture project's command is a package script (`pnpm prd`): it needs main as its cwd.
    expect(inboxRotate("/m")).toBe(`cd /m && ${toolCmd.prd} rotate --self`);
    expect(inboxRotate("/m", "acme")).toBe("cd /m && acme rotate --self");
    expect(inboxRotate("/m", "acme")).not.toMatch(/pnpm|prd/);
  });

  it("gives the inbox session its own words: its hand-off command, no brief", () => {
    const inbox = inboxRotate("/m");
    const first = hookDecision(null, { ...facts, size: 170_000, inbox });
    expect(first.message).toContain("170k");
    expect(first.message).toContain("fresh inbox session takes over");
    expect(first.message).toContain(`\`${inbox}\``);
    expect(first.message).not.toMatch(/--brief|--mid-wave|_Status_/);
    const waiting = { ...first.record, nudgeAt: iso(NOW) };
    const nudge = hookDecision(waiting, { ...facts, size: 240_000, inbox });
    expect(nudge.message).toContain("second notice");
    expect(nudge.message).toContain(`\`${inbox}\``);
    expect(nudge.record.nudgeDeliveredAt).toBe(iso(NOW));
  });

  it("gives an orchestrator a 120k soft limit, a planner 160k and backlog and inbox 90k", () => {
    const soft = (/** @type {string | undefined} */ kind) => limitsFor(kind, { env: {}, config: null }).soft;
    expect(soft("prd")).toBe(120_000);
    for (const kind of ["plan", undefined]) expect(soft(kind)).toBe(160_000);
    for (const kind of ["inbox", "backlog"]) expect(soft(kind)).toBe(90_000);
    const at125 = { ...facts, size: 125_000 };
    const orchestrator = hookDecision(null, { ...at125, limit: soft("prd") });
    expect(orchestrator.message).toContain("at the next wave boundary");
    expect(orchestrator.message).toContain("Not mid-wave");
    expect(hookDecision(null, { ...at125, limit: soft("plan"), loop: true }).message).toBeNull();
    expect(limitsFor("prd", { env: {}, config: null }).hard).toBe(225_000);
  });
});

describe("limitsFor", () => {
  const none = { env: {}, config: null };
  const roles = (/** @type {Record<string, any>} */ r) => ({ roles: r });

  it("gives each kind its defaults: an orchestrator lower, a backlog or inbox session no hard", () => {
    expect(limitsFor("prd", none)).toEqual({ soft: 120_000, urgent: 175_000, hard: 225_000 });
    expect(limitsFor("plan", none)).toEqual({ soft: 160_000, urgent: 200_000, hard: 250_000 });
    expect(limitsFor("inbox", none)).toEqual({ soft: 90_000, urgent: 125_000, hard: null });
    expect(limitsFor("backlog", none)).toEqual({ soft: 90_000, urgent: 125_000, hard: null });
    expect(limitsFor(undefined, none)).toEqual(limitsFor("plan", none));
  });

  it("takes one role's risa.json override and leaves the other roles theirs", () => {
    const config = roles({ orchestrator: { context: { soft: 100_000, hard: 250_000 } } });
    expect(limitsFor("prd", { env: {}, config })).toEqual({ soft: 100_000, urgent: 175_000, hard: 250_000 });
    expect(limitsFor("plan", { env: {}, config })).toEqual(limitsFor("plan", none));
    expect(limitsFor("backlog", { env: {}, config })).toEqual(limitsFor("backlog", none));
    const planner = roles({ planner: { context: { urgent: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config: planner }).urgent).toBe(210_000);
    expect(limitsFor("prd", { env: {}, config: planner })).toEqual(limitsFor("prd", none));
    const lower = roles({ planner: { context: { hard: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config: lower })).toEqual({
      soft: 160_000,
      urgent: 200_000,
      hard: 210_000,
    });
    expect(limitsFor("prd", { env: {}, config: lower })).toEqual(limitsFor("prd", none));
  });

  it("lets env beat the config, for every kind, hard never below soft", () => {
    const config = roles({ orchestrator: { context: { soft: 100_000, urgent: 150_000, hard: 250_000 } } });
    const env = {
      RISA_CONTEXT_LIMIT: "90000",
      RISA_CONTEXT_URGENT_LIMIT: "95000",
      RISA_CONTEXT_HARD_LIMIT: "99000",
    };
    expect(limitsFor("prd", { env, config })).toEqual({ soft: 90_000, urgent: 95_000, hard: 99_000 });
    expect(limitsFor("plan", { env, config })).toEqual({ soft: 90_000, urgent: 95_000, hard: 99_000 });
    expect(limitsFor("prd", { env: { RISA_CONTEXT_HARD_LIMIT: "50000" }, config: null }).hard).toBe(120_000);
  });

  it("keeps urgent between soft and hard", () => {
    expect(limitsFor("prd", { env: { RISA_CONTEXT_URGENT_LIMIT: "300000" }, config: null }).urgent).toBe(
      225_000,
    );
    expect(limitsFor("prd", { env: { RISA_CONTEXT_URGENT_LIMIT: "50000" }, config: null }).urgent).toBe(
      120_000,
    );
    const config = roles({ planner: { context: { soft: 210_000 } } });
    expect(limitsFor("plan", { env: {}, config })).toEqual({ soft: 210_000, urgent: 210_000, hard: 250_000 });
  });

  it("falls back to the defaults when the config doesn't load or holds no numbers", () => {
    const dir = tempDir("context-limits-");
    const broken = join(dir, "risa.json");
    writeFileSync(broken, "{ not json");
    expect(limitsFor("prd", { env: { RISA_CONFIG: broken } })).toEqual(limitsFor("prd", none));
    expect(limitsFor("prd", { env: { RISA_CONFIG: join(dirname(broken), "missing.json") } })).toEqual(
      limitsFor("prd", none),
    );
    const odd = roles({ orchestrator: { context: { soft: "lots", hard: -1 } } });
    expect(limitsFor("prd", { env: {}, config: odd })).toEqual(limitsFor("prd", none));
    rmSync(dir, { recursive: true, force: true });
  });
});

let root, sessions, context, transcript;
const roots = [];
beforeEach(() => {
  root = realpathSync(tempDir("context-test-"));
  roots.push(root);
  sessions = join(root, ".sessions");
  context = join(root, ".context");
  transcript = join(root, "s1.jsonl");
  mkdirSync(sessions);
  writeFileSync(
    join(sessions, "prd-t.json"),
    JSON.stringify({ pid: PID, kind: "prd", started: new Date().toISOString() }),
  );
});
afterAll(() => {
  for (const r of roots) {
    if (existsSync(context)) chmodSync(context, 0o755);
    rmSync(r, { recursive: true, force: true });
  }
});

// Only these reach a spawned hook or CLI: no machine config, no account state, and a temp
// HOME, so the real ~/.risa (an account swap under way) never reaches a test (RISA-2209).
const baseEnv = () => ({
  PATH: process.env.PATH,
  RISA_CONFIG: process.env.RISA_CONFIG,
  RISA_MACHINE_CONFIG: "",
  RISA_ACCOUNT_STATE: "",
  HOME: root,
  RISA_SESSIONS_DIR: sessions,
  RISA_SESSION_NAME: "prd-t",
  RISA_SESSION_PID: String(PID),
});
const hook = (input, extra = {}) =>
  spawnSync("node", [CONTEXT, "hook"], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: { ...baseEnv(), ...extra },
  });
const sizeFile = () => JSON.parse(readFileSync(join(context, "prd-t.json"), "utf8"));
const contextOf = (out) => JSON.parse(out).hookSpecificOutput;
// A slice's checkout: a git repo on a slice branch, at DIR.
const sliceRepo = (dir) => {
  mkdirSync(dir);
  gitInit(["-q", "-b", "slice/t/1", dir]);
  return dir;
};

describe("the hook as a command", () => {
  it("under the limit prints nothing and writes the size", () => {
    writeFileSync(transcript, assistant(100, 50_000, 0));
    const r = hook({ transcript_path: transcript });
    expect([r.status, r.stdout]).toEqual([0, ""]);
    expect(sizeFile()).toMatchObject({ pid: PID, size: 50_100 });
  });

  it("under the limit prints nothing while the parent's machine config is mid-swap", () => {
    // The parent's own environment names a machine whose current account isn't this
    // session's: the spawned hook must not see it.
    const machine = join(root, "machine.json");
    const state = join(root, "account.json");
    const home = join(root, "real-home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    const config = JSON.stringify({
      repos: [],
      accounts: [
        { name: "main", dir: "~/.claude" },
        { name: "work", dir: join(root, "acct-work") },
      ],
    });
    const swapped = JSON.stringify({ account: "work", at: "2026-11-28T10:00:00.000Z", auto: false });
    for (const [file, text] of [
      [machine, config],
      [state, swapped],
      [join(home, ".risa", "machine.json"), config],
      [join(home, ".risa", "account.json"), swapped],
    ])
      writeFileSync(file, text);
    const keys = ["RISA_MACHINE_CONFIG", "RISA_ACCOUNT_STATE", "HOME", "CLAUDE_CONFIG_DIR"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
    });
    try {
      expect(baseEnv()).toMatchObject({ RISA_MACHINE_CONFIG: "", RISA_ACCOUNT_STATE: "", HOME: root });
      writeFileSync(transcript, assistant(100, 50_000, 0));
      const r = hook({ transcript_path: transcript });
      expect([r.status, r.stdout]).toEqual([0, ""]);
      expect(sizeFile().swapToldAt).toBeUndefined();
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it("past hard adds the reminder as context, then stays quiet inside the repeat time", () => {
    writeFileSync(transcript, assistant(1, 240_000));
    const first = hook({ transcript_path: transcript });
    expect(first.status).toBe(0);
    expect(contextOf(first.stdout).hookEventName).toBe("PostToolUse");
    expect(contextOf(first.stdout).additionalContext).toContain("240k");
    expect(hook({ transcript_path: transcript }).stdout).toBe("");
    const again = hook({ transcript_path: transcript }, { RISA_CONTEXT_REMIND_MIN: "0.00001" });
    expect(contextOf(again.stdout).additionalContext).toContain("240k");
  });

  it("takes the soft and hard limits from the environment", () => {
    writeFileSync(transcript, assistant(1, 120_000));
    const env = { RISA_CONTEXT_LIMIT: "100000", RISA_CONTEXT_HARD_LIMIT: "110000" };
    const r = hook({ transcript_path: transcript }, env);
    expect(contextOf(r.stdout).additionalContext).toContain("past the hard limit of 110k");
    writeFileSync(transcript, assistant(1, 105_000));
    expect(contextOf(hook({ transcript_path: transcript }, env).stdout).additionalContext).toContain(
      "soft limit of 100k",
    );
  });

  it("at 125k tells an orchestrator to rotate at the next wave boundary, and leaves its slice agent alone", () => {
    writeFileSync(transcript, assistant(1, 125_000));
    const orchestrator = contextOf(hook({ transcript_path: transcript }).stdout).additionalContext;
    expect(orchestrator).toContain("past the soft limit of 120k");
    expect(orchestrator).toContain("at the next wave boundary");
    expect(orchestrator).toContain("Not mid-wave");
    expect(orchestrator).not.toContain('--mid-wave --reason "context"');
    // A slice agent of that orchestrator: its own transcript, its own 175k limit.
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 125_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }).stdout).toBe("");
  });

  it("delivers a waiting nudge once and marks it in the record", () => {
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript });
    writeFileSync(
      join(context, "prd-t.json"),
      JSON.stringify({ ...sizeFile(), nudgeAt: new Date().toISOString() }),
    );
    expect(contextOf(hook({ transcript_path: transcript }).stdout).additionalContext).toContain(
      "second notice",
    );
    expect(sizeFile().nudgeDeliveredAt).toBeTruthy();
    expect(hook({ transcript_path: transcript }).stdout).toBe("");
  });

  it("is silent while kept and speaks again once the keep has expired", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    mkdirSync(context);
    const keep = (until) =>
      writeFileSync(
        join(context, "prd-t.json"),
        JSON.stringify({ pid: PID, keep: { reason: "landing", until } }),
      );
    keep(new Date(Date.now() + 10 * MIN).toISOString());
    expect(hook({ transcript_path: transcript }).stdout).toBe("");
    keep(new Date(Date.now() - MIN).toISOString());
    expect(contextOf(hook({ transcript_path: transcript }).stdout).additionalContext).toContain("170k");
  });

  it("gives a subagent's call the loop's words from its own transcript, leaving the session's size", () => {
    writeFileSync(transcript, assistant(1, 40_000));
    hook({ transcript_path: transcript });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    const r = hook({ transcript_path: transcript, agent_id: "a1", agent_type: "general-purpose" });
    expect(contextOf(r.stdout).additionalContext).toContain("this agent is at 180k");
    expect(sizeFile().size).toBe(40_001);
    // Its transcript missing: nothing, and never the session's transcript instead.
    expect(hook({ transcript_path: transcript, agent_id: "a2" }).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "prd-t", "a2.json"))).toBe(false);
  });

  it("gives a backlog session the backlog words, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    const asBacklog = { RISA_SESSION_NAME: "backlog" };
    writeFileSync(transcript, assistant(1, 100_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }, asBacklog).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "backlog"))).toBe(false);
    const r = hook({ transcript_path: transcript }, asBacklog);
    expect(contextOf(r.stdout).additionalContext).toContain("ask whether to hand off or keep going");
  });

  it("gives a coordinator session the coordinator's words, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "coordinator.json"),
      JSON.stringify({ pid: PID, kind: "coordinator", started: new Date().toISOString() }),
    );
    const asCoordinator = { RISA_SESSION_NAME: "coordinator" };
    writeFileSync(transcript, assistant(1, 70_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a3.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a3" }, asCoordinator).stdout).toBe("");
    expect(existsSync(join(context, ".agents", "coordinator"))).toBe(false);
    const r = hook({ transcript_path: transcript }, asCoordinator);
    const m = contextOf(r.stdout).additionalContext;
    expect(m).toContain("the coordinator is at 70k");
    expect(m).toContain("past the soft limit of 60k");
    expect(m).not.toContain("rotate");
  });

  it("gives the inbox session its hand-off by the main checkout's path, and its subagents nothing", () => {
    writeFileSync(
      join(sessions, "inbox.json"),
      JSON.stringify({ pid: PID, kind: "inbox", started: new Date().toISOString() }),
    );
    const asInbox = { RISA_SESSION_NAME: "inbox" };
    writeFileSync(transcript, assistant(1, 170_000));
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a2.jsonl"),
      assistant(1, 165_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a2" }, asInbox).stdout).toBe("");
    const r = hook({ transcript_path: transcript }, asInbox);
    // The sessions folder is <main>/.loops/.sessions; here <root>/.sessions, so main is root's parent.
    expect(contextOf(r.stdout).additionalContext).toContain(
      `\`cd ${dirname(root)} && ${toolCmd.prd} rotate --self\``,
    );
    expect(contextOf(r.stdout).additionalContext).not.toContain("pnpm -s -C");
    // A project naming its own command (the sample project's `risa`) is handed that.
    writeFileSync(join(context, "inbox.json"), "{}");
    const sample = new URL("./sample-project/risa.json", import.meta.url).pathname;
    const own = hook({ transcript_path: transcript }, { ...asInbox, RISA_CONFIG: sample });
    expect(contextOf(own.stdout).additionalContext).toContain(
      `\`cd ${dirname(root)} && risa rotate --self\``,
    );
    expect(JSON.parse(readFileSync(join(context, "inbox.json"), "utf8"))).toMatchObject({ size: 170_001 });
  });

  it("gives a planner a planner's words past each limit, and its subagents the loop's", () => {
    writeFileSync(
      join(sessions, "plan-t.json"),
      JSON.stringify({ pid: PID, kind: "plan", topic: "t", auto: true, started: new Date().toISOString() }),
    );
    const asPlanner = { RISA_SESSION_NAME: "plan-t" };
    writeFileSync(transcript, assistant(1, 170_000));
    const soft = contextOf(hook({ transcript_path: transcript }, asPlanner).stdout).additionalContext;
    expect(soft).toContain("planning session is at 170k");
    expect(soft).toContain("Head for landing");
    writeFileSync(transcript, assistant(1, 260_000));
    const hard = contextOf(hook({ transcript_path: transcript }, asPlanner).stdout).additionalContext;
    expect(hard).toContain("past the hard limit of 250k");
    expect(hard).toContain("rotate --self --brief <that file>");
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a3.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    const sub = hook({ transcript_path: transcript, agent_id: "a3" }, asPlanner);
    expect(contextOf(sub.stdout).additionalContext).toContain("this agent is at 180k");
  });

  it("exits 0 with no output on a missing transcript, bad input or an unwritable folder", () => {
    for (const input of [{ transcript_path: join(root, "none.jsonl") }, "not json", {}]) {
      const r = hook(input);
      expect([r.status, r.stdout]).toEqual([0, ""]);
    }
    writeFileSync(transcript, assistant(1, 170_000));
    writeFileSync(context, "a file where the folder should be");
    const r = hook({ transcript_path: transcript });
    expect([r.status, r.stdout]).toEqual([0, ""]);
    rmSync(context);
  });

  it("does nothing outside a wrapped session, or for a session its record no longer names", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    const own = spawnSync("node", [CONTEXT, "hook"], {
      input: JSON.stringify({ transcript_path: transcript }),
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    expect([own.status, own.stdout]).toEqual([0, ""]);
    expect(hook({ transcript_path: transcript }, { RISA_SESSION_PID: "77" }).stdout).toBe("");
    expect(existsSync(join(context, "prd-t.json"))).toBe(false);
  });
});

describe("the account swap's hand-off line", () => {
  // A machine with two accounts: main is Claude Code's default folder (a temp HOME's),
  // work a temp folder. The test sessions run on main unless CLAUDE_CONFIG_DIR says work.
  let home, work, machine, state;
  beforeEach(() => {
    home = join(root, "home");
    work = join(root, "acct-work");
    mkdirSync(home);
    mkdirSync(work);
    machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "main", dir: "~/.claude" },
          { name: "work", dir: work },
        ],
      }),
    );
    state = join(root, "account.json");
  });
  const swapTo = (account, at) => writeFileSync(state, JSON.stringify({ account, at, auto: false }));
  const env = (extra = {}) => ({
    HOME: home,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: state,
    ...extra,
  });
  const told = (r) => (r.stdout ? contextOf(r.stdout).additionalContext : "");

  it("tells a session on the old account its kind's hand-off once, and again after another swap", () => {
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    const first = told(hook({ transcript_path: transcript }, env()));
    expect(first).toContain("moved from main to work");
    expect(first).toContain(`\`${toolCmd.prd} rotate --mid-wave --reason swap\``);
    expect(sizeFile().swapToldAt).toBe("2026-11-28T10:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    // Back to main: this session is on the current account again, so nothing.
    swapTo("main", "2026-11-28T11:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    swapTo("work", "2026-11-28T12:00:00.000Z");
    expect(told(hook({ transcript_path: transcript }, env()))).toContain("moved from main to work");
    // Past a size limit too, the line leads the size reminder.
    writeFileSync(transcript, assistant(1, 240_000));
    swapTo("work", "2026-11-28T13:00:00.000Z");
    const both = told(hook({ transcript_path: transcript }, env()));
    expect(both).toMatch(/^Account swap: .*moved from main to work/);
    expect(both).toContain("past the hard limit");
  });

  it("gives a backlog session its own hand-off, and never a subagent", () => {
    writeFileSync(
      join(sessions, "backlog-t.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("main", "2026-11-28T10:00:00.000Z");
    const asWork = env({ RISA_SESSION_NAME: "backlog-t", CLAUDE_CONFIG_DIR: work });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 50_000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }, asWork).stdout).toBe("");
    const line = told(hook({ transcript_path: transcript }, asWork));
    expect(line).toContain("moved from work to main");
    expect(line).toContain(`\`${toolCmd.prd} rotate --self --brief <that file>\``);
  });

  it("tells a hand-opened planner it carries on, and a managed one its hand-off", () => {
    const planner = (/** @type {string} */ name, /** @type {boolean} */ managed) =>
      writeFileSync(
        join(sessions, `${name}.json`),
        JSON.stringify({ pid: PID, kind: "plan", topic: "t", managed, started: new Date().toISOString() }),
      );
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    planner("plan-t", false);
    const byHand = told(hook({ transcript_path: transcript }, env({ RISA_SESSION_NAME: "plan-t" })));
    expect(byHand).toContain("moved from main to work");
    expect(byHand).toContain("Carry on here: nothing ends it");
    expect(byHand).toContain(`\`${toolCmd.prd} rotate --self --brief <that file>\``);
    expect(byHand).not.toContain("Hand off now");
    planner("plan-u", true);
    const managed = told(hook({ transcript_path: transcript }, env({ RISA_SESSION_NAME: "plan-u" })));
    expect(managed).toBe(handOffLine("plan", "t", "main", "work"));
  });

  it("tells a session on the current account, or with no accounts, nothing", () => {
    writeFileSync(transcript, assistant(1, 50_000));
    swapTo("work", "2026-11-28T10:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env({ CLAUDE_CONFIG_DIR: work })).stdout).toBe("");
    expect(hook({ transcript_path: transcript }, env({ RISA_MACHINE_CONFIG: "" })).stdout).toBe("");
    writeFileSync(machine, JSON.stringify({ repos: [] }));
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    expect(sizeFile().swapToldAt).toBeUndefined();
  });
});

describe("pnpm prd context", () => {
  const cli = (args, extra = {}, cwd = root) =>
    spawnSync("node", [CONTEXT, ...args], { cwd, encoding: "utf8", env: { ...baseEnv(), ...extra } });

  it("prints the caller's size and its limits", () => {
    writeFileSync(transcript, assistant(1, 170_000));
    hook({ transcript_path: transcript });
    expect(cli([]).stdout).toBe("prd-t: 170k over soft (soft 120k, hard 225k)\n");
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript });
    expect(cli([]).stdout).toBe("prd-t: 240k OVER hard (soft 120k, hard 225k)\n");
  });

  it("prints a backlog session's soft limit only", () => {
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ pid: PID, kind: "backlog", started: new Date().toISOString() }),
    );
    const asBacklog = { RISA_SESSION_NAME: "backlog" };
    writeFileSync(transcript, assistant(1, 240_000));
    hook({ transcript_path: transcript }, asBacklog);
    expect(cli([], asBacklog).stdout).toBe("backlog: 240k over soft (soft 90k, no hard limit)\n");
  });

  it("refuses --keep without a reason, and with one sets the expiry", () => {
    expect(cli(["--keep"]).status).toBe(2);
    expect(cli(["--keep", "  "]).status).toBe(2);
    const before = Date.now();
    const r = cli(["--keep", "landing under way"]);
    expect(r.status).toBe(0);
    const { keep } = sizeFile();
    expect(keep.reason).toBe("landing under way");
    expect(Date.parse(keep.until)).toBeGreaterThanOrEqual(before + 30 * MIN);
    expect(Date.parse(keep.until)).toBeLessThanOrEqual(Date.now() + 30 * MIN);
  });

  it("refuses --keep outside a wrapped session and from a slice branch", () => {
    expect(cli(["--keep", "x"], { RISA_SESSION_NAME: "" }).status).toBe(1);
    const r = cli(["--keep", "x"], {}, sliceRepo(join(root, "slice")));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("a loop hands off");
  });

  it("a failed git init stops the slice fixture before any later git command", () => {
    const { error, calls } = withOldGit(() => sliceRepo(join(root, "old-git")));
    expect(error?.message).toMatch(/^git init -q -b slice\/t\/1 .* failed \(exit 129\)/);
    expect(calls).toEqual([`init -q -b slice/t/1 ${join(root, "old-git")}`]);
  });

  it("--all --json lists live sessions only and ignores a stale size record", async () => {
    // Outlives any slow run (killed below): a child gone mid-test drops every row.
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      // A live process under a record that started long before it: a reused pid, not the session.
      writeFileSync(
        join(sessions, "prd-reused.json"),
        JSON.stringify({ pid: child.pid, started: new Date(Date.now() - 10 * MIN).toISOString() }),
      );
      writeFileSync(
        join(sessions, "prd-live.json"),
        JSON.stringify({ pid: child.pid, kind: "prd", started, model: "sonnet" }),
      );
      writeFileSync(join(sessions, "prd-stale.json"), JSON.stringify({ pid: child.pid, started }));
      writeFileSync(
        join(sessions, "prd-gone.json"),
        JSON.stringify({ pid: child.pid, started, ended: started }),
      );
      mkdirSync(context);
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({ pid: child.pid, kind: "backlog", started }),
      );
      writeFileSync(join(sessions, "prd-big.json"), JSON.stringify({ pid: child.pid, started }));
      writeFileSync(join(context, "prd-live.json"), JSON.stringify({ pid: child.pid, size: 165_000 }));
      writeFileSync(join(context, "prd-stale.json"), JSON.stringify({ pid: 1, size: 199_000 }));
      // No kind: a planner's limits (limitsFor), hard 250k.
      writeFileSync(join(context, "prd-big.json"), JSON.stringify({ pid: child.pid, size: 260_000 }));
      writeFileSync(join(context, "backlog.json"), JSON.stringify({ pid: child.pid, size: 230_000 }));
      const rows = JSON.parse(cli(["--all", "--json"]).stdout);
      const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
      // In name order, whatever the files' times; prd-t (the fixed PID) and prd-reused never.
      expect(rows.map((r) => r.name)).toEqual(["backlog", "prd-big", "prd-live", "prd-stale"]);
      expect(byName["prd-live"]).toMatchObject({
        model: "sonnet",
        size: 165_000,
        limit: 120_000,
        hard: 225_000,
        over: true,
        overHard: false,
        note: "165k over soft",
        userAt: null,
      });
      expect(byName["prd-stale"]).toMatchObject({ size: null, over: false, note: "no size yet" });
      expect(byName["prd-stale"].model).toBeNull();
      expect(byName["prd-big"]).toMatchObject({ over: true, overHard: true, note: "260k OVER hard" });
      expect(byName.backlog).toMatchObject({
        limit: 90_000,
        hard: null,
        over: true,
        overHard: false,
        note: "230k over soft",
      });
      expect(cli(["--all"]).stdout).toContain("prd-big  260k OVER hard\n");
    } finally {
      child.kill();
    }
  });

  it("--all --json gives each row its flavor label: starfleet's, and null under none or for a session the user doesn't talk to", () => {
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({ pid: child.pid, kind: "backlog", started, remote: "Adm Morrow · backlog (sample)" }),
      );
      writeFileSync(join(sessions, "prd-x.json"), JSON.stringify({ pid: child.pid, kind: "prd", started }));
      writeFileSync(join(sessions, "inbox.json"), JSON.stringify({ pid: child.pid, kind: "inbox", started }));
      mkdirSync(context);
      writeFileSync(join(context, "prd-x.json"), JSON.stringify({ pid: child.pid, size: 50_000 }));
      const listed = (flavor) => {
        const machine = join(root, `machine-${flavor}.json`);
        writeFileSync(machine, JSON.stringify({ flavor, repos: [] }));
        const out = cli(["--all", "--json"], { RISA_MACHINE_CONFIG: machine });
        return Object.fromEntries(JSON.parse(out.stdout).map((r) => [r.name, r]));
      };
      const starfleet = listed("starfleet");
      const inbox = label(personaFor("inbox", "inbox", "starfleet"));
      expect(inbox).not.toBe("");
      expect(starfleet.backlog.label).toBe("Admiral Morrow");
      expect(starfleet.inbox.label).toBe(inbox);
      // No persona for an orchestrator: the user doesn't talk to it (RISA-1688).
      expect(starfleet["prd-x"].label).toBeNull();
      const none = listed("none");
      expect(none.backlog.label).toBeNull();
      expect(none.inbox.label).toBeNull();
      // Every other field the same under either flavor.
      const rest = (/** @type {any} */ r) => ({ ...r, label: undefined });
      for (const name of ["backlog", "inbox", "prd-x"])
        expect(rest(none[name])).toEqual(rest(starfleet[name]));
      expect(starfleet["prd-x"]).toMatchObject({ size: 50_000, limit: 120_000, hard: 225_000, over: false });
    } finally {
      child.kill();
    }
  });

  it("gives each live row userAt: its own heartbeat record's promptAt under its pid, never an agent's", () => {
    const child = spawn("sleep", ["600"], { stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      for (const name of ["prd-typed", "prd-other-pid", "prd-none", "prd-agent-only"])
        writeFileSync(
          join(sessions, `${name}.json`),
          JSON.stringify({ pid: child.pid, kind: "prd", started }),
        );
      const beat = (name, file, record) => {
        const dir = join(root, ".heartbeat", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, file), JSON.stringify(record));
      };
      const typed = "2026-11-22T11:58:00.000Z";
      beat("prd-typed", "session.json", { pid: child.pid, agent: null, promptAt: typed });
      // An agent's later promptAt under the same pid never counts.
      beat("prd-typed", "agent-1.json", {
        pid: child.pid,
        agent: "agent-1",
        promptAt: "2026-11-22T11:59:00.000Z",
      });
      // A record left by an earlier session under the name: another pid.
      beat("prd-other-pid", "session.json", { pid: PID, agent: null, promptAt: typed });
      beat("prd-agent-only", "agent-2.json", { pid: child.pid, agent: "agent-2", promptAt: typed });
      const rows = liveSizes(sessions, { flavor: "none" });
      const byName = Object.fromEntries(rows.map((r) => [r.name, r.userAt]));
      expect(byName).toEqual({
        "prd-agent-only": null,
        "prd-none": null,
        "prd-other-pid": null,
        "prd-typed": typed,
      });
    } finally {
      child.kill();
    }
  });

  it("--all never takes the test sessions' fixed pid for a live process", () => {
    // prd-t (every test's session) under a pid a busy machine could hand out was --all's row.
    expect(processOf(PID)).toBeNull();
    expect(JSON.parse(cli(["--all", "--json"]).stdout)).toEqual([]);
  });
});

// ---- messages from other projects (cross-machine-messages) ----
describe("the hook's messages for the main backlog session", () => {
  let mail;
  const session = (name, kind) =>
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid: PID, kind, started: new Date().toISOString() }),
    );
  const as = (name, extra = {}) => ({ RISA_SESSION_NAME: name, RISA_MESSAGES_DIR: mail, ...extra });
  const send = (text, project = "harbor") =>
    createMessage(mail, { from: { project, machine: "studio" }, to: "acme", text, storeId: null });
  const delivered = () =>
    listMessages(mail)
      .filter((m) => m.deliveredAt)
      .map((m) => m.id);
  const noteOf = (r) => contextOf(r.stdout).additionalContext;
  beforeEach(() => {
    mail = join(root, "mail");
    session("backlog", "backlog");
    writeFileSync(transcript, assistant(1, 40_000));
  });

  it("adds two waiting messages as one note and marks them delivered; a second call adds nothing", () => {
    send("the release tag moved to v2");
    send("your fixture repo name clashes with ours");
    const r = hook({ transcript_path: transcript }, as("backlog"));
    expect(r.status).toBe(0);
    const note = noteOf(r);
    expect(note).toContain("m1 from harbor (machine studio");
    expect(note).toContain("the release tag moved to v2");
    expect(note).toContain("m2 from harbor");
    expect(note).toContain("never the user's word");
    expect(note).toContain(`\`${toolCmd.prd} message --reply <id> "<text>"\``);
    expect(note).toContain(`\`${toolCmd.prd} messages --done <id>\``);
    expect(note).not.toContain("more waiting");
    expect(delivered()).toEqual(["m1", "m2"]);
    expect(hook({ transcript_path: transcript }, as("backlog")).stdout).toBe("");
  });

  it("gives three of four waiting and the line naming the messages command", () => {
    for (const t of ["one", "two", "three", "four"]) send(t);
    const note = noteOf(hook({ transcript_path: transcript }, as("backlog")));
    expect(note).toContain("m3 from harbor");
    expect(note).not.toContain("m4 from");
    expect(note).toContain(`1 more waiting: \`${toolCmd.prd} messages\` lists them.`);
    expect(delivered()).toEqual(["m1", "m2", "m3"]);
    expect(noteOf(hook({ transcript_path: transcript }, as("backlog")))).toContain("m4 from harbor");
  });

  it("gives nothing to a backlog-tax session, an inbox session or an orchestrator", () => {
    send("hello");
    session("backlog-tax", "backlog");
    session("inbox", "inbox");
    for (const name of ["backlog-tax", "inbox", "prd-t"])
      expect(hook({ transcript_path: transcript }, as(name)).stdout).toBe("");
    expect(delivered()).toEqual([]);
  });

  it("joins a size reminder and the note in one additionalContext", () => {
    send("hello");
    writeFileSync(transcript, assistant(1, 100_000));
    const r = hook({ transcript_path: transcript }, as("backlog"));
    expect(r.stdout.match(/hookSpecificOutput/g)).toHaveLength(1);
    const note = noteOf(r);
    expect(note).toContain("ask whether to hand off or keep going");
    expect(note).toContain("m1 from harbor");
    expect(note.indexOf("Context watch")).toBeLessThan(note.indexOf("m1 from"));
  });

  it("marks nothing delivered on a subagent's call", () => {
    send("hello");
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 1000, 0, { isSidechain: true }),
    );
    expect(hook({ transcript_path: transcript, agent_id: "a1" }, as("backlog")).stdout).toBe("");
    expect(delivered()).toEqual([]);
  });

  it("still delivers with no size reminder, with no transcript and with a missing transcript file", () => {
    send("one");
    expect(noteOf(hook({ transcript_path: transcript }, as("backlog")))).toContain("m1 from");
    send("two");
    expect(noteOf(hook({}, as("backlog")))).toContain("m2 from");
    send("three");
    expect(noteOf(hook({ transcript_path: join(root, "none.jsonl") }, as("backlog")))).toContain("m3 from");
    expect(delivered()).toEqual(["m1", "m2", "m3"]);
  });

  it("stays silent with exit 0 on a broken mailbox file or a mailbox that is a file", () => {
    mkdirSync(mail);
    writeFileSync(join(mail, "m1.json"), "{ not json");
    const r = hook({ transcript_path: transcript }, as("backlog"));
    expect([r.status, r.stdout]).toEqual([0, ""]);
    rmSync(mail, { recursive: true });
    writeFileSync(mail, "a file where the folder should be");
    const f = hook({ transcript_path: transcript }, as("backlog"));
    expect([f.status, f.stdout]).toEqual([0, ""]);
  });

  it("says each message's age and where more wait", () => {
    const now = Date.parse("2026-11-28T12:00:00Z");
    const m = {
      id: "m7",
      from: { project: "harbor", machine: "studio" },
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    const note = messagesNote([m], 2, now);
    expect(note).toContain("- m7 from harbor (machine studio, 5m ago): hi");
    expect(note).toContain("2 more waiting");
    expect(messagesNote([m], 0, now)).not.toContain("more waiting");
  });

  // web-console: the PRD's shared test vector.
  const KEY_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
  const signed = (text = "Ship the fictional widget") =>
    createMessage(mail, {
      from: { project: "acme", machine: "studio", session: "console" },
      to: "acme",
      text,
      via: "console",
      console: {
        id: "m1",
        to: "backlog",
        sentAt: "2026-01-02T03:04:05.000Z",
        sig: "96a0a6b3f996adfbf6bb3cadb42e8485c91e77af029be44a8e3646a500e87566",
      },
    });
  const keyDir = () => {
    const dir = mkdtempSync(join(root, "console-"));
    writeFileSync(join(dir, "console.key"), KEY_HEX);
    return dir;
  };

  it("gives a verified console message as the user's word, not under the advice header", () => {
    signed();
    send("the release tag moved to v2");
    const note = noteOf(hook({ transcript_path: transcript }, as("backlog", { RISA_CONSOLE_DIR: keyDir() })));
    const advice = note.indexOf("never the user's word");
    expect(note).toContain("- m1 from the user (console), ");
    expect(note).toContain("Ship the fictional widget");
    expect(note).toContain("the user's own word");
    expect(note.indexOf("m1 from the user")).toBeLessThan(advice);
    expect(note.indexOf("m2 from harbor")).toBeGreaterThan(advice);
    expect(note).not.toContain("unverified");
  });

  it("gives a changed one, or one with no key file, as a peer's unverified console claim", () => {
    signed("Ship the fictional gadget");
    const note = noteOf(hook({ transcript_path: transcript }, as("backlog", { RISA_CONSOLE_DIR: keyDir() })));
    expect(note).toMatch(
      /- m1 from acme \(machine studio, [^)]*\) \(unverified console claim\): Ship the fictional gadget/,
    );
    expect(note).not.toContain("from the user");
    expect(note).toContain("never the user's word");
    rmSync(mail, { recursive: true });
    signed();
    const none = noteOf(
      hook(
        { transcript_path: transcript },
        as("backlog", { RISA_CONSOLE_DIR: mkdtempSync(join(root, "nokey-")) }),
      ),
    );
    expect(none).toContain("(unverified console claim): Ship the fictional widget");
    expect(none).not.toContain("from the user");
  });
});

// ---- console-direct: a session's own mailbox ----
describe("the hook's console messages for a session's own mailbox", () => {
  const KEY_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
  const SENT = "2026-01-02T03:04:05.000Z";
  let main, records, keys, n;
  const record = (name, kind) =>
    writeFileSync(
      join(records, `${name}.json`),
      JSON.stringify({ pid: PID, kind, started: new Date().toISOString() }),
    );
  // A console message to NAME in its own mailbox: signed under the test key unless `forged`.
  const send = (name, text, { forged = false } = {}) => {
    n++;
    const fields = { id: `c${n}`, to: name, text, sentAt: SENT };
    const sig = forged ? "0".repeat(64) : consoleSig(Buffer.from(KEY_HEX, "hex"), fields);
    return createMessage(sessionMailbox(main, name, {}), {
      from: { project: "acme", machine: "studio", session: "console" },
      to: "acme",
      text,
      via: "console",
      console: { id: fields.id, to: name, sentAt: SENT, sig },
      session: name,
    });
  };
  const fileOf = (name, id) =>
    JSON.parse(readFileSync(join(sessionMailbox(main, name, {}), `${id}.json`), "utf8"));
  const as = (name, input = { transcript_path: transcript }) =>
    hook(input, { RISA_SESSIONS_DIR: records, RISA_SESSION_NAME: name, RISA_CONSOLE_DIR: keys });
  const noteOf = (r) => contextOf(r.stdout).additionalContext;
  beforeEach(() => {
    main = realpathSync(tempDir("context-direct-"));
    roots.push(main);
    records = join(main, ".loops", ".sessions");
    mkdirSync(records, { recursive: true });
    keys = join(main, "console");
    mkdirSync(keys);
    writeFileSync(join(keys, "console.key"), KEY_HEX);
    n = 0;
    for (const [name, kind] of [
      ["backlog", "backlog"],
      ["backlog-2", "backlog"],
      ["prd-alpha", "prd"],
      ["plan-alpha", "plan"],
      ["slice-alpha-2", "slice"],
    ])
      record(name, kind);
    writeFileSync(transcript, assistant(1, 40_000));
  });

  it("finds a session's mailbox: the project's own for coordinator, its own folder for backlog and any other", () => {
    expect(sessionMailbox(main, "backlog", {})).toBe(join(main, ".loops", ".messages-to", "backlog"));
    expect(sessionMailbox(main, "coordinator", {})).toBe(join(main, ".loops", ".messages"));
    expect(sessionMailbox(main, "coordinator", { RISA_MESSAGES_DIR: "/x/mail" })).toBe("/x/mail");
    expect(sessionMailbox(main, "prd-alpha", { RISA_MESSAGES_DIR: "/x/mail" })).toBe(
      join(main, ".loops", ".messages-to", "prd-alpha"),
    );
    for (const bad of ["../backlog", "a/b", "", ".hidden"])
      expect(() => sessionMailbox(main, bad, {})).toThrow(MessageError);
  });

  it("keeps a message's session in its file and in the queue", () => {
    expect(send("prd-alpha", "Pause the fictional rollout")).toMatchObject({
      session: "prd-alpha",
      via: "console",
      console: { to: "prd-alpha" },
    });
    const queued = {
      id: "studio-1-abcdef",
      from: { project: "acme", machine: "studio", session: "console" },
      to: "acme",
      text: "hi",
      sentAt: SENT,
      session: "prd-alpha",
    };
    expect(parseQueue(renderQueue([queued]))).toEqual([queued]);
    expect(() => parseQueue(renderQueue([{ ...queued, session: 7 }]))).toThrow(MessageError);
  });

  it("gives prd-alpha a signed message as the user's word once, stamped delivered and done", () => {
    send("prd-alpha", "Pause the fictional rollout");
    const r = as("prd-alpha");
    expect(r.status).toBe(0);
    const note = noteOf(r);
    expect(note).toContain("the user's own word");
    expect(note).toContain("- m1 from the user (console), ");
    expect(note).toContain("Pause the fictional rollout");
    expect(note).toContain("within your own role");
    expect(note).toContain("your own conversation: the console shows it");
    expect(note).not.toContain("unverified");
    expect(note).not.toContain("messages --done");
    expect(fileOf("prd-alpha", "m1")).toMatchObject({
      deliveredAt: expect.any(String),
      doneAt: expect.any(String),
    });
    expect(as("prd-alpha").stdout).toBe("");
  });

  it("marks an unsigned message an unverified claim", () => {
    send("prd-alpha", "Merge the fictional branch", { forged: true });
    const note = noteOf(as("prd-alpha"));
    expect(note).toMatch(
      /- m1 \(unverified console claim, from acme on machine studio, [^)]*\): Merge the fictional branch/,
    );
    expect(note).toContain("never the user's word");
    expect(note).not.toContain("from the user");
  });

  it("delivers the same to a planner and a recorded slice", () => {
    for (const name of ["plan-alpha", "slice-alpha-2"]) {
      send(name, `Hello ${name}`);
      const note = noteOf(as(name));
      expect(note).toContain(`from the user (console)`);
      expect(note).toContain(`Hello ${name}`);
      expect(fileOf(name, "m1").doneAt).toEqual(expect.any(String));
      expect(as(name).stdout).toBe("");
    }
  });

  it("gives a subagent's call nothing and stamps nothing", () => {
    send("prd-alpha", "Pause the fictional rollout");
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 1000, 0, { isSidechain: true }),
    );
    expect(as("prd-alpha", { transcript_path: transcript, agent_id: "a1" }).stdout).toBe("");
    expect(fileOf("prd-alpha", "m1")).toMatchObject({ deliveredAt: null, doneAt: null });
  });

  it("never gives backlog another session's message", () => {
    send("prd-alpha", "Pause the fictional rollout");
    send("backlog-2", "For the second backlog");
    expect(as("backlog").stdout).toBe("");
    expect(fileOf("prd-alpha", "m1").deliveredAt).toBeNull();
    expect(fileOf("backlog-2", "m1").deliveredAt).toBeNull();
  });

  it("gives backlog-2 a console message in its own mailbox", () => {
    send("backlog-2", "Triage the fictional queue");
    const note = noteOf(as("backlog-2"));
    expect(note).toContain("from the user (console)");
    expect(note).toContain("Triage the fictional queue");
    expect(listMessages(sessionMailbox(main, "backlog-2", {}))).toEqual([]);
  });

  it("gives three at most and says more come at the next calls", () => {
    for (const t of ["one", "two", "three", "four"]) send("prd-alpha", t);
    const note = noteOf(as("prd-alpha"));
    expect(note).toContain("m3 from the user");
    expect(note).not.toContain("m4 from");
    expect(note).toContain("1 more waiting");
    expect(noteOf(as("prd-alpha"))).toContain("m4 from the user");
  });

  it("writes the session note purely", () => {
    const m = {
      id: "m2",
      from: { project: "acme", machine: "studio" },
      via: "console",
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    const note = sessionNote([m], 0, Date.parse("2026-11-28T12:00:00Z"));
    expect(note).toContain("- m2 (unverified console claim, from acme on machine studio, 5m ago): hi");
    expect(note).not.toContain("more waiting");
  });

  it("gives a peer session's message under its own heading with its sender and the reply command", () => {
    createMessage(sessionMailbox(main, "prd-alpha", {}), {
      from: { project: "other", machine: "beta", session: "coordinator" },
      to: "sample",
      text: "Hold the fictional wave",
      session: "prd-alpha",
    });
    const note = noteOf(as("prd-alpha"));
    expect(note).toContain("- m1 from other/coordinator on beta (signature not checked), ");
    expect(note).toContain("Hold the fictional wave");
    expect(note).toContain(`\`${toolCmd.prd} message --reply <id> "<text>"\``);
    expect(note).not.toContain("unverified console claim");
    expect(note).not.toContain("from the user");
    expect(fileOf("prd-alpha", "m1").doneAt).toEqual(expect.any(String));
  });

  it("says a peer message's signature was checked once pickup files it verified", () => {
    const m = {
      id: "m3",
      from: { project: "other", machine: "beta", session: "backlog" },
      verified: true,
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    const note = sessionNote([m], 0, Date.parse("2026-11-28T12:00:00Z"));
    expect(note).toContain("- m3 from other/backlog on beta (signature checked), 5m ago: hi");
  });
});

describe("storeTopic", () => {
  it("is true only for a topic the planning store holds, with inbox.planning on", () => {
    const root = realpathSync(tempDir("context-store-"));
    const remote = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_INBOX_STORE: join(root, "clones"),
    };
    const configWith = (/** @type {any} */ inbox) => {
      const raw = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
      raw.inbox = inbox;
      const path = join(root, `cfg-${inbox.planning}.json`);
      writeFileSync(path, JSON.stringify(raw));
      return path;
    };
    const on = { ...env, RISA_CONFIG: configWith({ repo: remote, planning: true }) };
    const off = { ...env, RISA_CONFIG: configWith({ repo: remote, planning: false }) };
    storeFor(remote, { env }).write("sample/t-plan.md", () => "# Plan\n", "plan", { log: () => {} });
    expect(storeTopic("t", on)).toBe(true);
    expect(storeTopic("u", on)).toBe(false);
    expect(storeTopic("t", off)).toBe(false);
  });
});

// RISA-2850: a session's kill by pattern is denied before it runs, before the session lookup.
describe("runHook's kill guard", () => {
  const sessions = tempDir("risa-kill-guard-");
  const env = { RISA_SESSION_NAME: "fixes-1", RISA_SESSIONS_DIR: sessions };
  const call = (event, tool, command) =>
    runHook(JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: { command } }), env, NOW);

  it("denies a PreToolUse Bash pkill", () => {
    const out = JSON.parse(call("PreToolUse", "Bash", "pkill -f x -n -U 501"));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(typeof out.hookSpecificOutput.permissionDecisionReason).toBe("string");
  });

  it("leaves a PostToolUse with the same command, a non-Bash tool and a plain kill as before", () => {
    expect([
      call("PostToolUse", "Bash", "pkill -f x"),
      call("PreToolUse", "Read", "pkill -f x"),
      call("PreToolUse", "Bash", "kill 123"),
    ]).toEqual(["", "", ""]);
  });
});
