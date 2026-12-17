// The context watch (context.ts): the size read, the hook's decision, the hook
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
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitInit, withOldGit } from "../test-support/git-init.mjs";
import {
  agentTranscript,
  backlogUrgentReminder,
  hookDecision,
  hookTurn,
  inboxRotate,
  limitsFor,
  liveSizes,
  noteGroups,
  planCarryOnLine,
  recordInbox,
  runHook,
  storeTopic,
  sizeFromTranscript,
  withInbox,
} from "./context.ts";
import { CONTEXT_HOOK_COMMAND, markSettingsFile, withInboxHook } from "./headless.ts";
import {
  consoleSig,
  createMessage,
  listMessages,
  mailboxDir,
  markDone,
  MessageError,
  sessionMailbox,
} from "../asks/messages.ts";
import { toolCmd } from "../config/config.ts";
import { handOffLine } from "../config/account.ts";
import { processOf } from "./sessions.ts";
import { label, personaFor } from "../prompts/flavor.ts";
import { childEnv, hermeticEnv } from "../test-support/test-env.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { storeFor } from "../../backlog/inbox-store-write.ts";

const CONTEXT = new URL("./context.ts", import.meta.url).pathname;
const RECORDER = new URL("./inbox-record.ts", import.meta.url).pathname;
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

  describe("the coordinator at 60k/90k/110k: soft, urgent and hard steps of its own", () => {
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

    it("past soft: its soft step; again one SOFT_REPEAT later", () => {
      expect(at(null, 59_000).reason).toBeNull();
      const soft = at(null, 61_000);
      expect(soft.reason).toEqual(why("soft", "coordinator", 61_000, 60_000, 110_000));
      expect(at(soft.record, 85_000).reason).toBeNull();
      // One SOFT_REPEAT (25k) past the last reminder, still under urgent.
      expect(at(soft.record, 86_000).reason).toEqual(why("soft", "coordinator", 86_000, 60_000, 110_000));
    });

    it("past urgent: its urgent step, repeated after the repeat time", () => {
      const soft = at(null, 65_000);
      const urgent = at(soft.record, 95_000);
      expect(urgent.reason).toEqual(why("urgent", "coordinator", 95_000, 90_000, 110_000));
      expect(urgent.record.urgentOverAt).toBeDefined();
      expect(at(urgent.record, 96_000, { now: NOW + MIN }).reason).toBeNull();
      expect(at(urgent.record, 96_000, { now: NOW + 11 * MIN }).reason?.kind).toBe("urgent");
    });

    it("past hard: its hard step; and a waiting nudge names the hard limit", () => {
      const hard = at(null, 115_000);
      expect(hard.reason).toEqual(why("hard", "coordinator", 115_000, 110_000, 110_000));
      expect(at(hard.record, 116_000, { now: NOW + MIN }).reason).toBeNull();
      const nudged = at({ ...hard.record, nudgeAt: new Date(NOW).toISOString() }, 116_000, {
        now: NOW + MIN,
      });
      expect(nudged.reason).toEqual(why("nudge", "coordinator", 116_000, 110_000, 110_000));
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
const baseEnv = () =>
  childEnv({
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
// The hook's turn in-process (hookTurn): its output as `stdout`, and its choice, `told` (the
// size step's reason) and `toldMail` (what its note told).
const turn = (input, extra = {}) => {
  const t = hookTurn(JSON.stringify(input), { ...baseEnv(), ...extra });
  return { stdout: t.output, told: t.told, toldMail: t.toldMail };
};
const NO_MAIL = { user: [], waits: [], claims: [], peers: [], checked: [], more: 0 };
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
    const first = turn({ transcript_path: transcript });
    expect(contextOf(first.stdout).hookEventName).toBe("PostToolUse");
    const hard = { kind: "hard", to: "orchestrator", size: 240_001, limit: 225_000, hard: 225_000 };
    expect(first.told).toEqual(hard);
    expect(turn({ transcript_path: transcript })).toMatchObject({ stdout: "", told: null });
    const again = turn({ transcript_path: transcript }, { RISA_CONTEXT_REMIND_MIN: "0.00001" });
    expect(contextOf(again.stdout).additionalContext).not.toBe("");
    expect(again.told).toEqual(hard);
  });

  it("takes the soft and hard limits from the environment", () => {
    writeFileSync(transcript, assistant(1, 120_000));
    const env = { RISA_CONTEXT_LIMIT: "100000", RISA_CONTEXT_HARD_LIMIT: "110000" };
    expect(turn({ transcript_path: transcript }, env).told).toMatchObject({
      kind: "hard",
      limit: 110_000,
      hard: 110_000,
    });
    writeFileSync(transcript, assistant(1, 105_000));
    expect(turn({ transcript_path: transcript }, env).told).toMatchObject({
      kind: "soft",
      limit: 100_000,
      hard: 110_000,
    });
  });

  it("at 125k tells an orchestrator to rotate at the next wave boundary, and leaves its slice agent alone", () => {
    writeFileSync(transcript, assistant(1, 125_000));
    // Soft, never hard: the soft words wait for the wave boundary.
    expect(turn({ transcript_path: transcript }).told).toEqual({
      kind: "soft",
      to: "orchestrator",
      size: 125_001,
      limit: 120_000,
      hard: 225_000,
    });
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
    expect(turn({ transcript_path: transcript }).told).toMatchObject({
      kind: "nudge",
      to: "orchestrator",
      size: 240_001,
    });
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
    expect(turn({ transcript_path: transcript }).told).toMatchObject({ kind: "soft", size: 170_001 });
  });

  it("gives a subagent's call the loop's words from its own transcript, leaving the session's size", () => {
    writeFileSync(transcript, assistant(1, 40_000));
    hook({ transcript_path: transcript });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a1.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    const r = turn({ transcript_path: transcript, agent_id: "a1", agent_type: "general-purpose" });
    expect(r.stdout).not.toBe("");
    expect(r.told).toEqual({
      kind: "soft",
      to: "loop",
      size: 180_001,
      limit: 175_000,
      hard: 300_000,
    });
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
    expect(turn({ transcript_path: transcript }, asBacklog).told).toEqual({
      kind: "soft",
      to: "backlog",
      size: 100_001,
      limit: 90_000,
      hard: null,
    });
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
    expect(turn({ transcript_path: transcript }, asCoordinator).told).toEqual({
      kind: "soft",
      to: "coordinator",
      size: 70_001,
      limit: 60_000,
      hard: 110_000,
    });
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
    const r = turn({ transcript_path: transcript }, asInbox);
    expect(r.told).toEqual({ kind: "urgent", to: "inbox", size: 170_001, limit: 125_000, hard: null });
    // The sessions folder is <main>/.loops/.sessions; here <root>/.sessions, so main is root's parent.
    expect(contextOf(r.stdout).additionalContext).toBe(
      backlogUrgentReminder(170_001, 125_000, inboxRotate(dirname(root))),
    );
    // A project naming its own command (the sample project's `risa`) is handed that.
    writeFileSync(join(context, "inbox.json"), "{}");
    const sample = new URL("../sample-project/risa.json", import.meta.url).pathname;
    const own = hook({ transcript_path: transcript }, { ...asInbox, RISA_CONFIG: sample });
    expect(contextOf(own.stdout).additionalContext).toBe(
      backlogUrgentReminder(170_001, 125_000, inboxRotate(dirname(root), "risa")),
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
    expect(turn({ transcript_path: transcript }, asPlanner).told).toEqual({
      kind: "soft",
      to: "planner",
      size: 170_001,
      limit: 160_000,
      hard: 250_000,
    });
    writeFileSync(transcript, assistant(1, 260_000));
    expect(turn({ transcript_path: transcript }, asPlanner).told).toMatchObject({
      kind: "hard",
      to: "planner",
      limit: 250_000,
    });
    mkdirSync(join(root, "s1", "subagents"), { recursive: true });
    writeFileSync(
      join(root, "s1", "subagents", "agent-a3.jsonl"),
      assistant(1, 180_000, 0, { isSidechain: true }),
    );
    expect(turn({ transcript_path: transcript, agent_id: "a3" }, asPlanner).told).toMatchObject({
      kind: "soft",
      to: "loop",
      size: 180_001,
    });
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
      // No session's variables, and a test home, so nothing the child writes reaches ~/.risa.
      env: hermeticEnv(process.env, { home: join(root, "test-home") }),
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
    const line = handOffLine("prd", "t", "main", "work", { inbox: "" });
    expect(told(hook({ transcript_path: transcript }, env()))).toBe(line);
    expect(sizeFile().swapToldAt).toBe("2026-11-28T10:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    // Back to main: this session is on the current account again, so nothing.
    swapTo("main", "2026-11-28T11:00:00.000Z");
    expect(hook({ transcript_path: transcript }, env()).stdout).toBe("");
    swapTo("work", "2026-11-28T12:00:00.000Z");
    expect(told(hook({ transcript_path: transcript }, env()))).toBe(line);
    // Past a size limit too, the line leads the size reminder.
    writeFileSync(transcript, assistant(1, 240_000));
    swapTo("work", "2026-11-28T13:00:00.000Z");
    const both = turn({ transcript_path: transcript }, env());
    expect(told(both).startsWith(`${line}\n\n`)).toBe(true);
    expect(both.told).toMatchObject({ kind: "hard", size: 240_001 });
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
    expect(told(hook({ transcript_path: transcript }, asWork))).toBe(
      handOffLine("backlog", "backlog-t", "work", "main", { inbox: "" }),
    );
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
    expect(byHand).toBe(planCarryOnLine("t", "main", "work", false));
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
    expect(existsSync(join(context, "prd-t.json"))).toBe(false);
  });

  it("a failed git init stops the slice fixture before any later git command", () => {
    const { error, calls } = withOldGit(() => sliceRepo(join(root, "old-git")));
    expect(error).toBeInstanceOf(Error);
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
      // The text form: one line per row, in the same order.
      const lines = cli(["--all"]).stdout.split("\n").filter(Boolean);
      expect(lines.map((l) => l.split("  ")[0])).toEqual(rows.map((r) => r.name));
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

  it("--all reads many records' processes with one ps", () => {
    // A ps on PATH that logs its calls and calls every pid asked a just-started process.
    const bin = join(root, "bin");
    const calls = join(root, "ps-calls");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "ps"),
      `#!/bin/sh\necho "$*" >>"${calls}"\nfor last; do :; done\nfor p in $(echo "$last" | tr , ' '); do echo "$p S 00:00"; done\n`,
    );
    chmodSync(join(bin, "ps"), 0o755);
    const started = new Date().toISOString();
    const names = Array.from({ length: 30 }, (_, i) => `prd-many-${i}`);
    for (const [i, name] of names.entries())
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: 2000 + i, kind: "prd", started }));
    const out = cli(["--all", "--json"], { PATH: `${bin}:${process.env.PATH}` }).stdout;
    expect(JSON.parse(out).map((r) => r.name)).toEqual(expect.arrayContaining(names));
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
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
  // The backlog session's turn: its note, and what the note told (`toldMail`).
  const told = (input = { transcript_path: transcript }, extra = {}) => {
    const t = turn(input, as("backlog", extra));
    expect(noteOf(t)).not.toBe("");
    return t.toldMail;
  };
  beforeEach(() => {
    mail = join(root, "mail");
    session("backlog", "backlog");
    writeFileSync(transcript, assistant(1, 40_000));
  });

  it("adds two waiting messages as one note and marks them delivered; a second call adds nothing", () => {
    send("the release tag moved to v2");
    send("your fixture repo name clashes with ours");
    expect(told()).toEqual({ ...NO_MAIL, peers: ["m1", "m2"] });
    expect(delivered()).toEqual(["m1", "m2"]);
    expect(hook({ transcript_path: transcript }, as("backlog")).stdout).toBe("");
  });

  it("gives three of four waiting and the line naming the messages command", () => {
    for (const t of ["one", "two", "three", "four"]) send(t);
    expect(told()).toEqual({ ...NO_MAIL, peers: ["m1", "m2", "m3"], more: 1 });
    expect(delivered()).toEqual(["m1", "m2", "m3"]);
    expect(told()).toEqual({ ...NO_MAIL, peers: ["m4"] });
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
    const r = turn({ transcript_path: transcript }, as("backlog"));
    // One JSON object: two printed outputs would not parse.
    expect(Object.keys(JSON.parse(r.stdout))).toEqual(["hookSpecificOutput"]);
    expect(noteOf(r)).not.toBe("");
    expect(r.told).toMatchObject({ kind: "soft", to: "backlog", size: 100_001 });
    expect(r.toldMail).toEqual({ ...NO_MAIL, peers: ["m1"] });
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
    const inputs = [{ transcript_path: transcript }, {}, { transcript_path: join(root, "none.jsonl") }];
    for (const [i, input] of inputs.entries()) {
      send(`message ${i + 1}`);
      expect(told(input)).toEqual({ ...NO_MAIL, peers: [`m${i + 1}`] });
    }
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

  it("groups a note's messages by heading: a wait's apart, and how many more wait", () => {
    const m = {
      id: "m7",
      from: { project: "harbor", machine: "studio" },
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    const wait = { ...m, id: "m8" };
    expect(noteGroups([m, wait], 2, null, (x) => x.id === "m8")).toEqual({
      ...NO_MAIL,
      waits: ["m8"],
      peers: ["m7"],
      more: 2,
    });
    // The hook's count goes below zero with fewer than a call's share waiting.
    expect(noteGroups([m], -2).more).toBe(0);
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
    expect(told(undefined, { RISA_CONSOLE_DIR: keyDir() })).toEqual({
      ...NO_MAIL,
      user: ["m1"],
      peers: ["m2"],
    });
  });

  it("gives a changed one, or one with no key file, as a peer's unverified console claim", () => {
    signed("Ship the fictional gadget");
    expect(told(undefined, { RISA_CONSOLE_DIR: keyDir() })).toEqual({ ...NO_MAIL, claims: ["m1"] });
    rmSync(mail, { recursive: true });
    signed();
    const none = told(undefined, { RISA_CONSOLE_DIR: mkdtempSync(join(root, "nokey-")) });
    expect(none).toEqual({ ...NO_MAIL, claims: ["m1"] });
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
  // NAME's turn in-process: its note, and what the note told (`toldMail`).
  const told = (name) => {
    const t = turn(
      { transcript_path: transcript },
      { RISA_SESSIONS_DIR: records, RISA_SESSION_NAME: name, RISA_CONSOLE_DIR: keys },
    );
    expect(noteOf(t)).not.toBe("");
    return t.toldMail;
  };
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

  it("gives prd-alpha a signed message as the user's word once, stamped delivered, done only by --done", () => {
    send("prd-alpha", "Pause the fictional rollout");
    expect(told("prd-alpha")).toEqual({ ...NO_MAIL, user: ["m1"] });
    expect(fileOf("prd-alpha", "m1")).toMatchObject({ deliveredAt: expect.any(String), doneAt: null });
    expect(as("prd-alpha").stdout).toBe("");
    // RISA-2493: the brief's `messages --done <id>` (markDone) is what closes it.
    markDone(sessionMailbox(main, "prd-alpha", {}), "m1");
    expect(fileOf("prd-alpha", "m1").doneAt).toEqual(expect.any(String));
  });

  it("leaves own-mailbox mail to a messages --wait running under the session (RISA-2493)", async () => {
    // The session's process is this test's; its wait a child running a message.mjs's `messages --wait`.
    const bin = join(main, "fake", "loops");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "message.mjs"), `console.log("ready"); setInterval(() => {}, 1000);\n`);
    writeFileSync(
      join(records, "prd-alpha.json"),
      JSON.stringify({ pid: process.pid, kind: "prd", started: new Date().toISOString() }),
    );
    send("prd-alpha", "Pause the fictional rollout");
    const env = { RISA_SESSIONS_DIR: records, RISA_SESSION_NAME: "prd-alpha", RISA_CONSOLE_DIR: keys };
    const at = (extra = {}) =>
      turn({ transcript_path: transcript }, { ...env, RISA_SESSION_PID: String(process.pid), ...extra });
    const wait = spawnGroup(
      process.execPath,
      [join(bin, "message.mjs"), "messages", "--wait", "--main", main],
      {
        limit: 60,
      },
    );
    await new Promise((resolve) => wait.stdout.once("data", resolve));
    const held = at();
    expect(held.toldMail).toBeNull();
    expect(fileOf("prd-alpha", "m1")).toMatchObject({ deliveredAt: null, doneAt: null });
    // Its wait gone, the hook delivers it, not done.
    wait.stopGroup();
    await new Promise((resolve) => wait.once("exit", resolve));
    expect(at().toldMail).toEqual({ ...NO_MAIL, user: ["m1"] });
    expect(fileOf("prd-alpha", "m1")).toMatchObject({ deliveredAt: expect.any(String), doneAt: null });
  });

  it("marks an unsigned message an unverified claim", () => {
    send("prd-alpha", "Merge the fictional branch", { forged: true });
    expect(told("prd-alpha")).toEqual({ ...NO_MAIL, claims: ["m1"] });
  });

  it("delivers the same to a planner and a recorded slice", () => {
    for (const name of ["plan-alpha", "slice-alpha-2"]) {
      send(name, `Hello ${name}`);
      expect(told(name)).toEqual({ ...NO_MAIL, user: ["m1"] });
      expect(fileOf(name, "m1").deliveredAt).toEqual(expect.any(String));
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

  it("never gives a record named coordinator of another kind the project mailbox (RISA-2388)", () => {
    record("coordinator", "prd");
    send("coordinator", "For the coordinator only");
    expect(sessionMailbox(main, "coordinator", {})).toBe(mailboxDir(main));
    const t = turn(
      { transcript_path: transcript },
      { RISA_SESSIONS_DIR: records, RISA_SESSION_NAME: "coordinator", RISA_CONSOLE_DIR: keys },
    );
    expect(t.toldMail).toBeNull();
    expect(fileOf("coordinator", "m1").deliveredAt).toBeNull();
    // Live (this test's process): the coordinator is the project mailbox's one reader.
    writeFileSync(
      join(records, "coordinator.json"),
      JSON.stringify({
        pid: process.pid,
        kind: "coordinator",
        started: new Date(processOf(process.pid)?.startedMs ?? Date.now()).toISOString(),
      }),
    );
    const live = turn(
      { transcript_path: transcript },
      {
        RISA_SESSIONS_DIR: records,
        RISA_SESSION_NAME: "coordinator",
        RISA_CONSOLE_DIR: keys,
        RISA_SESSION_PID: String(process.pid),
      },
    );
    expect(live.toldMail).toEqual({ ...NO_MAIL, user: ["m1"] });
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
    expect(told("backlog-2")).toEqual({ ...NO_MAIL, user: ["m1"] });
    expect(fileOf("backlog-2", "m1").deliveredAt).toEqual(expect.any(String));
  });

  it("gives three at most and says more come at the next calls", () => {
    for (const t of ["one", "two", "three", "four"]) send("prd-alpha", t);
    expect(told("prd-alpha")).toEqual({ ...NO_MAIL, user: ["m1", "m2", "m3"], more: 1 });
    expect(told("prd-alpha")).toEqual({ ...NO_MAIL, user: ["m4"] });
  });

  it("groups a session note's console mail with no key as unverified claims", () => {
    const m = {
      id: "m2",
      from: { project: "acme", machine: "studio" },
      via: "console",
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    expect(noteGroups([m], 0, null, undefined, true)).toEqual({ ...NO_MAIL, claims: ["m2"] });
  });

  it("gives a peer session's message under its own heading with its sender and the reply command", () => {
    createMessage(sessionMailbox(main, "prd-alpha", {}), {
      from: { project: "other", machine: "beta", session: "coordinator" },
      to: "sample",
      text: "Hold the fictional wave",
      session: "prd-alpha",
    });
    expect(told("prd-alpha")).toEqual({ ...NO_MAIL, peers: ["m1"] });
    expect(fileOf("prd-alpha", "m1").deliveredAt).toEqual(expect.any(String));
  });

  it("says a peer message's signature was checked once pickup files it verified", () => {
    const m = {
      id: "m3",
      from: { project: "other", machine: "beta", session: "backlog" },
      verified: true,
      text: "hi",
      sentAt: "2026-11-28T11:55:00Z",
    };
    expect(noteGroups([m], 0, null, undefined, true)).toEqual({ ...NO_MAIL, peers: ["m3"], checked: ["m3"] });
    expect(noteGroups([{ ...m, verified: false }], 0, null, undefined, true).checked).toEqual([]);
  });
});

describe("the session's inbox socket (RISA-4086)", () => {
  const SOCKET = "/fictional/run/claude-inbox-1.sock";
  // The env mark of a session Risa started accepting posts (offload-last-hop-4).
  const MARK = { RISA_INBOX_ACCEPT: "1" };
  const recordFile = () => join(sessions, "prd-t.json");
  const record = () => JSON.parse(readFileSync(recordFile(), "utf8"));
  const call = (socket, input = {}, extra = MARK) =>
    turn(
      { transcript_path: transcript, ...input },
      { ...extra, ...(socket === undefined ? {} : { CLAUDE_CODE_MESSAGING_SOCKET: socket }) },
    );
  beforeEach(() => writeFileSync(transcript, assistant(100, 50_000, 0)));

  it("the hook as a command records it in the session record", () => {
    const r = hook({ transcript_path: transcript }, { ...MARK, CLAUDE_CODE_MESSAGING_SOCKET: SOCKET });
    expect(r.status).toBe(0);
    expect(record().inboxSocket).toBe(SOCKET);
  });

  it("is recorded when a turn starts, after a call and when a turn ends; never on a call's start", () => {
    const before = record();
    for (const event of ["UserPromptSubmit", "PostToolUse", "Stop"]) {
      writeFileSync(recordFile(), JSON.stringify(before));
      call(SOCKET, { hook_event_name: event, session_id: "s1" });
      expect([event, record().inboxSocket]).toEqual([event, SOCKET]);
    }
    writeFileSync(recordFile(), JSON.stringify(before));
    call(SOCKET, { hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read", tool_input: {} });
    expect(record()).toEqual(before);
  });

  it("is set, kept unwritten while unchanged, and removed when the env names none", () => {
    const before = record();
    call(SOCKET);
    expect(record()).toEqual({ ...before, inboxSocket: SOCKET });
    const written = statSync(recordFile());
    call(SOCKET);
    const again = statSync(recordFile());
    expect([again.ino, again.mtimeMs]).toEqual([written.ino, written.mtimeMs]);
    call(undefined);
    expect(record()).toEqual(before);
  });

  it("an empty socket sets none", () => {
    call("");
    expect(record()).not.toHaveProperty("inboxSocket");
  });

  it("records none without the session's mark, nor into a Codex record", () => {
    const before = record();
    call(SOCKET, {}, {});
    call(SOCKET, {}, { RISA_INBOX_ACCEPT: "" });
    expect(record()).toEqual(before);
    const codex = { ...before, cli: "codex" };
    writeFileSync(recordFile(), JSON.stringify(codex));
    call(SOCKET);
    expect(record()).toEqual(codex);
  });

  it("leaves an ended record and a missing one alone", () => {
    const ended = {
      pid: PID,
      kind: "prd",
      started: new Date().toISOString(),
      ended: new Date().toISOString(),
    };
    writeFileSync(recordFile(), JSON.stringify(ended));
    recordInbox({
      ...MARK,
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: "prd-t",
      CLAUDE_CODE_MESSAGING_SOCKET: SOCKET,
    });
    expect(record()).toEqual(ended);
    recordInbox({
      ...MARK,
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: "prd-gone",
      CLAUDE_CODE_MESSAGING_SOCKET: SOCKET,
    });
    expect(existsSync(join(sessions, "prd-gone.json"))).toBe(false);
  });

  it("withInbox returns a new object with every other field as it was", () => {
    const r = { pid: 1, kind: "slice", inboxSocket: "/old.sock" };
    const set = withInbox(r, { CLAUDE_CODE_MESSAGING_SOCKET: SOCKET });
    expect(set).not.toBe(r);
    expect(set).toEqual({ pid: 1, kind: "slice", inboxSocket: SOCKET });
    expect(withInbox(r, {})).toEqual({ pid: 1, kind: "slice" });
    expect(r).toEqual({ pid: 1, kind: "slice", inboxSocket: "/old.sock" });
  });

  it("withInboxHook gives settings with no hooks the recorder alone, and leaves a kind's own hooks be", () => {
    const own = JSON.parse(readFileSync(new URL("../context-settings.json", import.meta.url), "utf8"));
    const command = own.hooks.UserPromptSubmit[0].hooks[0].command;
    // headless.ts keeps its own copy of the command, so a launch never reads the JSON.
    expect(CONTEXT_HOOK_COMMAND).toBe(command);
    const bare = {
      model: "opus",
      env: { RISA_CONTEXT_HOOK: "/fictional/context.ts", RISA_SESSION_NAME: "x" },
    };
    const got = withInboxHook(bare);
    expect(Object.keys(got.hooks).sort()).toEqual(["PostToolUse", "Stop", "UserPromptSubmit"]);
    for (const entries of Object.values(got.hooks))
      expect(entries.flatMap((e) => e.hooks.map((h) => h.command))).toEqual([command]);
    expect(got.env).toEqual({ RISA_CONTEXT_HOOK: RECORDER, RISA_SESSION_NAME: "x" });
    expect(got).not.toHaveProperty("permissions");
    expect(got.model).toBe("opus");
    expect(withInboxHook({ ...bare, hooks: {} }).env.RISA_CONTEXT_HOOK).toBe(RECORDER);
    const hooked = { hooks: own.hooks, env: { RISA_CONTEXT_HOOK: "/fictional/context.ts" } };
    const kept = withInboxHook(hooked);
    expect(kept.hooks).toEqual(own.hooks);
    expect(kept.env.RISA_CONTEXT_HOOK).toBe("/fictional/context.ts");
  });

  it("the recorder as a command records the socket and prints nothing", () => {
    const r = runGroup(process.execPath, [RECORDER, "hook"], {
      input: JSON.stringify({ hook_event_name: "Stop", session_id: "s1" }),
      encoding: "utf8",
      env: { ...baseEnv(), ...MARK, CLAUDE_CODE_MESSAGING_SOCKET: SOCKET },
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(record().inboxSocket).toBe(SOCKET);
  });

  it("a reopen's settings file it can't parse is one warning, never a throw", () => {
    const file = join(root, "broken.settings.json");
    writeFileSync(file, "{ not json");
    const warned = [];
    markSettingsFile(file, (l) => warned.push(l));
    expect(warned).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe("{ not json");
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

  // RISA-3452: a Bash call's stdin is never closed, so a cat with no file waits forever.
  it("denies a PreToolUse Bash cat with no file and leaves a cat of a file", () => {
    const out = JSON.parse(call("PreToolUse", "Bash", "cat >> /dev/null"));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(call("PreToolUse", "Bash", "cat plan.md")).toBe("");
  });

  // RISA-3937: a Read or a cat of the machine file puts the hub's password in the transcript.
  it("denies a PreToolUse Read and a Bash cat of the machine file", () => {
    const read = runHook(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: "~/.risa/machine.json" },
      }),
      env,
      NOW,
    );
    for (const out of [read, call("PreToolUse", "Bash", "cat ~/.risa/machine.json")])
      expect(JSON.parse(out).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
  });

  // RISA-1619: the Agent tool runs no shell, so a `$(cat …)` prompt reaches the agent as text.
  const agent = (event, tool, prompt) =>
    runHook(JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: { prompt } }), env, NOW);

  it("denies a PreToolUse Agent or Task call whose prompt is a $(cat …)", () => {
    for (const tool of ["Agent", "Task"]) {
      const out = JSON.parse(agent("PreToolUse", tool, "$(cat /tmp/p.txt)"));
      expect(out.hookSpecificOutput, tool).toMatchObject({
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
      });
      expect(typeof out.hookSpecificOutput.permissionDecisionReason, tool).toBe("string");
    }
  });

  it("leaves an Agent call with a file-pointer prompt and a PostToolUse Agent call as before", () => {
    expect([
      agent("PreToolUse", "Agent", "Read /Users/x/.risa/tmp/s3.md whole first and follow it"),
      agent("PostToolUse", "Agent", "$(cat /tmp/p.txt)"),
    ]).toEqual(["", ""]);
  });

  // RISA-2669: a subagent's message goes out as its orchestrator; the session's own may send.
  const SEND = `${toolCmd.prd} message caretook --to orchestrator:t1 "q"`;
  const bash = (/** @type {Record<string, unknown>} */ extra) =>
    JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: SEND },
      ...extra,
    });

  it("denies a subagent's message send, naming the Question: way, and allows the session's own", () => {
    const out = JSON.parse(runHook(bash({ agent_id: "a1b2" }), env, NOW));
    expect(out.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("Question:");
    expect(runHook(bash({}), env, NOW)).toBe("");
  });

  it("allows a subagent's send when its guard fails, saying so on stderr", () => {
    const root = tempDir("risa-msg-guard-");
    copyLoops(root, { roots: ["loops/sessions/context.ts", "loops/sessions/kill-guard.ts"] });
    rmSync(join(root, "loops/sessions/subagent-message-guard.ts"), { force: true });
    const r = runGroup("node", [join(root, "loops/sessions/context.ts"), "hook"], {
      env: { ...process.env, ...env, RISA_CONFIG: SAMPLE_CONFIG },
      input: bash({ agent_id: "a1b2" }),
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(String(r.stdout)).toBe("");
    expect(String(r.stderr)).toContain("subagent message guard failed, the call is allowed");
  });
});
