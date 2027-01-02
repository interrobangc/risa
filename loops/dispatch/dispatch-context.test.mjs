// The dispatcher's context follow-up: the pure decision, and the tick acting on
// it with a stub rotate, a stub rotate-into.sh (started detached: its calls are waited for),
// a stub claude for the push helper's background start and the real asks. All sessions and
// sizes are fictional.
import { commandUnder, runsPrdCommand } from "../test-support/dispatch-calls.ts";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerAsk, createAsk, getAsk, listAsks } from "../attention/door.ts";
import { namesOf } from "../roles/persona.ts";
import {
  CONTEXT_OPTIONS,
  CONTEXT_SESSION,
  contextAnswer,
  contextDecision,
  contextDefault,
  rotationGate,
} from "./dispatch-context.ts";
import { MAX_REOPENS } from "../scheduling/pick-facts.ts";
import { pick } from "../scheduling/pick.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { stubBacklogRead } from "../test-support/backlog-read-stub.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import "../test-support/config-fixture.mjs";
import { bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { leadDoor, leadsHere, ledBy } from "../test-support/test-lead.ts";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";
import { lineWith } from "../test-support/line-with.ts";

/** The main backlog session's pool: the starfleet admirals (roles/persona.ts). */
const ADMIRALS = namesOf("backlog");

const MIN = 60_000;
const NOW = Date.parse("2026-11-22T12:00:00Z");
/** The hard limit: the dispatcher's follow-up starts there. */
const LIMIT = 225_000;
const WAIT = 15 * MIN;
const ago = (ms) => new Date(NOW - ms).toISOString();

const session = (extra = {}) => ({
  name: "prd-x",
  pid: 100,
  kind: "prd",
  topic: "x",
  managed: true,
  live: true,
  ...extra,
});
const over = (extra = {}) => ({ pid: 100, size: 240_000, hardOverAt: ago(WAIT), ...extra });
const decide = (facts = {}) =>
  contextDecision({
    sessions: [session()],
    sizes: { "prd-x": over() },
    limit: LIMIT,
    waitMs: WAIT,
    now: NOW,
    ...facts,
  });
const types = (actions) => actions.map((a) => a.type);
const question = (extra = {}) => ({ id: "a1", kind: "question", topic: "x", ...extra });
const asked = { "prd-x": { pid: 100, askId: "a1" } };
const delivered = over({ nudgeAt: ago(2 * WAIT), nudgeDeliveredAt: ago(WAIT) });

describe("the context decision", () => {
  it("does nothing under the hard limit, or over it before the wait", () => {
    expect(decide({ sizes: { "prd-x": { pid: 100, size: LIMIT } } })).toEqual([]);
    // Past the soft limit only: the hook's reminders, never the dispatcher's follow-up.
    expect(decide({ sizes: { "prd-x": { pid: 100, size: 200_000, firstOverAt: ago(9 * WAIT) } } })).toEqual(
      [],
    );
    expect(decide({ sizes: { "prd-x": over({ hardOverAt: ago(WAIT - 1) }) } })).toEqual([]);
  });

  it("nudges after the wait, once", () => {
    expect(decide()).toMatchObject([{ type: "nudge", session: "prd-x", pid: 100 }]);
    expect(decide({ sizes: { "prd-x": over({ nudgeAt: ago(MIN) }) } })).toEqual([]);
  });

  it("never turns an undelivered nudge into a question", () => {
    expect(
      decide({ sizes: { "prd-x": over({ hardOverAt: ago(9 * WAIT), nudgeAt: ago(8 * WAIT) }) } }),
    ).toEqual([]);
  });

  it("asks the wait after the delivery, once", () => {
    expect(
      decide({ sizes: { "prd-x": over({ nudgeAt: ago(WAIT), nudgeDeliveredAt: ago(WAIT - 1) }) } }),
    ).toEqual([]);
    const [a] = decide({ sizes: { "prd-x": delivered } });
    expect(a).toMatchObject({ type: "ask", session: "prd-x", topic: "x", recommend: "rotate it now" });
    expect(a.text).toEqual(lineWith("prd-x", "240k"));
    expect(decide({ sizes: { "prd-x": delivered }, entries: asked, asks: { a1: question() } })).toEqual([]);
  });

  it("gives nothing for a keep, a hand-opened session, a planner, a stale record or a pause", () => {
    const keep = { reason: "landing", until: new Date(NOW + MIN).toISOString() };
    expect(decide({ sizes: { "prd-x": over({ keep }) } })).toEqual([]);
    expect(decide({ sessions: [session({ managed: false })] })).toEqual([]);
    expect(
      decide({ sessions: [session({ name: "plan-x", kind: "plan" })], sizes: { "plan-x": over() } }),
    ).toEqual([]);
    expect(decide({ sizes: { "prd-x": over({ pid: 99 }) } })).toEqual([]);
    expect(decide({ paused: true })).toEqual([]);
  });

  it("an expired keep no longer holds it", () => {
    const keep = { reason: "landing", until: ago(1) };
    expect(types(decide({ sizes: { "prd-x": over({ keep }) } }))).toEqual(["nudge"]);
  });

  it.each([
    ["given", { answeredAt: ago(1), answer: CONTEXT_OPTIONS[0] }],
    ["defaulted", { answeredAt: ago(1), answer: CONTEXT_OPTIONS[0], defaulted: true }],
  ])("rotates on rotate it now (%s) only when no command runs", (_how, fields) => {
    const facts = { sizes: { "prd-x": delivered }, entries: asked, asks: { a1: question(fields) } };
    expect(types(decide(facts))).toEqual(["answered", "rotate"]);
    expect(decide(facts)[1]).toEqual({ type: "rotate", session: "prd-x", pid: 100, topic: "x" });
    expect(types(decide({ ...facts, running: new Set(["prd-x"]) }))).toEqual(["answered", "hold"]);
  });

  it("does not retry a rotation until the wait has passed", () => {
    const entry = (triedAt) => ({ "prd-x": { pid: 100, askId: "a1", answer: "rotate", triedAt } });
    expect(decide({ entries: entry(NOW - WAIT + 1) })).toEqual([]);
    expect(types(decide({ entries: entry(NOW - WAIT) }))).toEqual(["rotate"]);
  });

  it("leaves it alone on leave it, an unclear answer, a dismissal or a lost ask", () => {
    for (const ask of [
      question({ answeredAt: ago(1), answer: CONTEXT_OPTIONS[1] }),
      question({ answeredAt: ago(1), answer: "maybe later" }),
      question({ doneAt: ago(1) }),
      null,
    ]) {
      const a = decide({ sizes: { "prd-x": delivered }, entries: asked, asks: { a1: ask } });
      expect(a).toEqual([{ type: "answered", session: "prd-x", pid: 100, answer: "leave", askId: "a1" }]);
    }
    const left = { "prd-x": { pid: 100, askId: "a1", answer: "leave" } };
    expect(decide({ sizes: { "prd-x": delivered }, entries: left })).toEqual([]);
  });

  it("keeps leave it through a dip under the limit", () => {
    const left = { "prd-x": { pid: 100, askId: "a1", answer: "leave" } };
    expect(decide({ sizes: { "prd-x": { pid: 100, size: 1000 } }, entries: left })).toEqual([]);
  });

  it("clears the entry and its open question when the session drops under or ends", () => {
    const asks = { a1: question() };
    expect(decide({ sizes: { "prd-x": { pid: 100, size: 1000 } }, entries: asked, asks })).toEqual([
      { type: "clear", session: "prd-x", askId: "a1" },
    ]);
    expect(decide({ sessions: [session({ live: false })], entries: asked, asks })).toEqual([
      { type: "clear", session: "prd-x", askId: "a1" },
    ]);
  });

  it("starts a new session of the same name clean", () => {
    const left = { "prd-x": { pid: 99, askId: "a1", answer: "leave" } };
    expect(types(decide({ entries: left, asks: { a1: question({ answeredAt: ago(1) }) } }))).toEqual([
      "clear",
      "nudge",
    ]);
  });

  it("reads answers by word or number", () => {
    expect(["rotate it now", "1", "Rotate"].map(contextAnswer)).toEqual(["rotate", "rotate", "rotate"]);
    expect(["leave it", "2", "", null].map(contextAnswer)).toEqual(["leave", "leave", "leave", "leave"]);
  });
});

describe("a managed backlog session", () => {
  const backlog = (extra = {}) => session({ name: "backlog", kind: "backlog", topic: "", ...extra });
  const facts = (size, extra = {}) => ({ sessions: [backlog()], sizes: { backlog: size }, ...extra });
  const entries = { backlog: { pid: 100, askId: "a1" } };
  const yes = { a1: question({ topic: "backlog", answeredAt: ago(1), answer: CONTEXT_OPTIONS[0] }) };
  const deliveredAt = NOW - WAIT;

  it("is nudged and then asked under its own name, the question defaulting to keep going", () => {
    expect(decide(facts(over()))).toMatchObject([{ type: "nudge", session: "backlog", pid: 100 }]);
    const [a] = decide(facts(delivered));
    expect(a).toMatchObject({ type: "ask", session: "backlog", topic: "backlog", recommend: "leave it" });
    expect(a.text).toEqual(lineWith("backlog", "240k", /\?$/));
    expect(contextDefault("backlog")).toBe(CONTEXT_OPTIONS[1]);
    expect(contextDefault("prd")).toBe(CONTEXT_OPTIONS[0]);
  });

  it("never rotates on a defaulted answer, a dismissal or a lost ask: it keeps going", () => {
    const defaulted = question({
      topic: "backlog",
      answeredAt: ago(1),
      answer: contextDefault("backlog"),
      defaulted: true,
    });
    for (const ask of [defaulted, question({ topic: "backlog", doneAt: ago(1) }), null]) {
      expect(decide(facts(delivered, { entries, asks: { a1: ask } }))).toEqual([
        { type: "answered", session: "backlog", pid: 100, answer: "leave", askId: "a1" },
      ]);
    }
  });

  it("gets nothing when opened by hand", () => {
    expect(decide({ sessions: [backlog({ managed: false })], sizes: { backlog: delivered } })).toEqual([]);
  });

  it("covers a named backlog session", () => {
    const named = backlog({ name: "backlog-tax" });
    expect(decide({ sessions: [named], sizes: { "backlog-tax": over() } })).toMatchObject([
      { type: "nudge", session: "backlog-tax", pid: 100 },
    ]);
  });

  it("holds the rotation a tick while a command runs", () => {
    const f = facts(delivered, { entries, asks: yes, running: new Set(["backlog"]) });
    expect(types(decide(f))).toEqual(["answered", "hold"]);
  });

  it.each([
    ["written after the delivery", { backlog: deliveredAt + 1 }, true],
    ["written at the delivery", { backlog: deliveredAt }, false],
    ["older than the delivery", { backlog: deliveredAt - MIN }, false],
    ["missing", {}, false],
  ])("rotates with a brief only when it is fresh: %s", (_what, briefs, brief) => {
    expect(decide(facts(delivered, { entries, asks: yes, briefs }))[1]).toEqual({
      type: "rotate-backlog",
      session: "backlog",
      pid: 100,
      topic: "backlog",
      brief,
    });
  });
});

describe("a managed inbox session", () => {
  const inbox = (extra = {}) => session({ name: "inbox", kind: "inbox", topic: "", ...extra });
  const yes = { a1: question({ topic: "inbox", answeredAt: ago(1), answer: CONTEXT_OPTIONS[0] }) };

  it("is nudged, asked under its own name, and rotated with no brief", () => {
    expect(decide({ sessions: [inbox()], sizes: { inbox: over() } })).toMatchObject([
      { type: "nudge", session: "inbox", pid: 100 },
    ]);
    const [a] = decide({ sessions: [inbox()], sizes: { inbox: delivered } });
    expect(a).toMatchObject({ type: "ask", session: "inbox", topic: "inbox" });
    const f = {
      sessions: [inbox()],
      sizes: { inbox: delivered },
      entries: { inbox: { pid: 100, askId: "a1" } },
    };
    expect(decide({ ...f, asks: yes })[1]).toEqual({
      type: "rotate-inbox",
      session: "inbox",
      pid: 100,
      topic: "inbox",
    });
  });

  it("gets nothing when opened by hand", () => {
    expect(decide({ sessions: [inbox({ managed: false })], sizes: { inbox: delivered } })).toEqual([]);
  });

  it("is followed up from its one limit, the soft one, and its question defaults to rotate", () => {
    const at170 = over({ size: 170_000 });
    const f = { sessions: [inbox()], sizes: { inbox: at170 }, inboxLimit: 160_000 };
    expect(decide(f)).toMatchObject([{ type: "nudge", session: "inbox", pid: 100 }]);
    const [a] = decide({ ...f, sizes: { inbox: { ...delivered, size: 170_000 } } });
    expect(a).toMatchObject({ type: "ask", recommend: CONTEXT_OPTIONS[0] });
    expect(contextDefault("inbox")).toBe(CONTEXT_OPTIONS[0]);
    // An orchestrator at the same size is under its hard limit: no follow-up.
    expect(decide({ sizes: { "prd-x": at170 }, inboxLimit: 160_000 })).toEqual([]);
  });
});

describe("a machine that isn't the lead (RISA-1084, fleet-reconciler)", () => {
  const AWAY = "Galileo leads fictional, not Enterprise";
  const INBOX_AWAY = "Galileo leads inbox, not Enterprise";
  const yes = (topic) => ({ a1: question({ topic, answeredAt: ago(1), answer: CONTEXT_OPTIONS[0] }) });
  const answered = (name, kind, topic) => ({
    sessions: [session({ name, kind, topic })],
    sizes: { [name]: delivered },
    entries: { [name]: { pid: 100, askId: "a1" } },
    asks: yes(topic || name),
  });
  const prd = answered("prd-x", "prd", "x");
  const backlog = answered("backlog", "backlog", "");
  const inbox = answered("inbox", "inbox", "");

  it("doesn't rotate the backlog session past the hard limit while another machine leads, and says why", () => {
    const gates = { project: AWAY, inbox: null };
    expect(decide({ ...backlog, gates })).toEqual([
      { type: "answered", session: "backlog", pid: 100, answer: "rotate", askId: "a1" },
      { type: "gated", session: "backlog", pid: 100, why: AWAY },
    ]);
    // A topic's session is its own machine's: it rotates whoever leads.
    expect(types(decide({ ...prd, gates }))).toEqual(["answered", "rotate"]);
    // A lead kept on this machine is its own (RISA-6379).
    const [kept] = backlog.sessions;
    const pinned = { ...backlog, sessions: [{ ...kept, leadHere: "galley" }] };
    expect(types(decide({ ...pinned, gates }))).toEqual(["answered", "rotate-backlog"]);
    expect(types(decide({ ...pinned, gates: { ...gates, workOff: "off" } }))).toEqual(["answered", "gated"]);
    expect(rotationGate("prd", gates, "x")).toBeNull();
    expect(rotationGate("backlog", gates)).toBe(AWAY);
    // The inbox session reads its own gate: open, it still rotates.
    expect(types(decide({ ...inbox, gates }))).toEqual(["answered", "rotate-inbox"]);
  });

  it("rotates every kind on the lead", () => {
    const gates = { project: null, inbox: null };
    expect(types(decide({ ...prd, gates }))).toEqual(["answered", "rotate"]);
    expect(types(decide({ ...backlog, gates }))).toEqual(["answered", "rotate-backlog"]);
    expect(types(decide({ ...inbox, gates }))).toEqual(["answered", "rotate-inbox"]);
  });

  it("with only the inbox gate closed, holds the inbox session and rotates a PRD's", () => {
    const gates = { project: null, inbox: INBOX_AWAY };
    expect(decide({ ...inbox, gates })[1]).toEqual({
      type: "gated",
      session: "inbox",
      pid: 100,
      why: INBOX_AWAY,
    });
    expect(types(decide({ ...prd, gates }))).toEqual(["answered", "rotate"]);
    expect(rotationGate("inbox", gates)).toBe(INBOX_AWAY);
    expect(rotationGate("prd", gates)).toBeNull();
  });

  it("still nudges and asks: they open no session", () => {
    const gates = { project: AWAY, inbox: AWAY };
    expect(types(decide({ gates }))).toEqual(["nudge"]);
    expect(types(decide({ sizes: { "prd-x": delivered }, gates }))).toEqual(["ask"]);
  });
});

describe("an area's lead (RISA-1427)", () => {
  const lead = session({ name: "lead-tides", kind: "backlog", role: "lead", topic: "" });
  const at = (/** @type {object} */ extra, size = 260_000) => ({
    sessions: [lead],
    sizes: { "lead-tides": { ...delivered, size, ...extra } },
    leadLimit: 250_000,
  });

  it("is nudged past its own limit, then rotated with no question, with the brief it wrote", () => {
    expect(decide(at({}, 240_000))).toEqual([]);
    // Told its own limit, by which the mark of its size is made again (step-context.ts).
    expect(decide(at({ nudgeAt: undefined, nudgeDeliveredAt: undefined }))).toMatchObject([
      { type: "nudge", limit: 250_000 },
    ]);
    const [rotated, ...rest] = decide(at({}));
    expect([rotated, rest]).toMatchObject([{ type: "rotate-backlog", brief: false }, []]);
    expect(decide({ ...at({}), briefs: { "lead-tides": NOW } })).toMatchObject([{ brief: true }]);
  });

  it("isn't rotated before its time is up, nor under a command of its own", () => {
    expect(decide(at({ nudgeDeliveredAt: ago(WAIT - MIN) }))).toEqual([]);
    expect(types(decide({ ...at({}), running: new Set(["lead-tides"]) }))).toEqual(["hold"]);
  });
});

describe("a command under the session", () => {
  it("counts pnpm prd commands, but not a wait on a question", () => {
    expect(runsPrdCommand("node /opt/pnpm.cjs prd land x")).toBe(true);
    expect(runsPrdCommand("zsh -c cd /w && pnpm prd check --quick why")).toBe(true);
    expect(runsPrdCommand("node /h/loops/commands/cli.ts --route r review x --wait")).toBe(true);
    expect(runsPrdCommand("zsh -c pnpm prd ask --wait a7")).toBe(false);
    expect(runsPrdCommand("zsh -c pnpm prd ask --wait a7; pnpm prd land x")).toBe(true);
    expect(runsPrdCommand("pnpm test:tooling")).toBe(false);
  });

  it("doesn't count the message waiter, but counts the other message commands", () => {
    expect(runsPrdCommand("zsh -c pnpm prd messages --wait")).toBe(false);
    expect(runsPrdCommand("zsh -c pnpm prd wait any")).toBe(false);
    expect(runsPrdCommand("zsh -c pnpm prd wait check")).toBe(true);
    expect(runsPrdCommand("node /opt/pnpm.cjs prd messages --wait")).toBe(false);
    expect(runsPrdCommand("node /m/risa/loops/asks/message.mjs messages --wait --main /m")).toBe(false);
    expect(runsPrdCommand("zsh -c pnpm prd messages --wait; pnpm prd land x")).toBe(true);
    expect(runsPrdCommand("node /m/risa/loops/asks/message.mjs messages")).toBe(true);
    expect(runsPrdCommand("node /m/risa/loops/asks/message.mjs messages --json")).toBe(true);
    expect(runsPrdCommand("node /m/risa/loops/asks/message.mjs messages --done m1")).toBe(true);
    expect(runsPrdCommand('zsh -c pnpm prd message sample-peer "hi"')).toBe(true);
  });

  it("counts pnpm backlog commands", () => {
    expect(runsPrdCommand("zsh -c pnpm backlog set B-1 status=triaged")).toBe(true);
    expect(runsPrdCommand("node /opt/pnpm.cjs backlog ingest")).toBe(true);
    expect(runsPrdCommand("node /m/backlog/backlog.mjs note B-1 fictional")).toBe(true);
    expect(runsPrdCommand("cat plans/backlog.md")).toBe(false);
  });

  it("walks the descendants and never reads the session's own arguments", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude pnpm prd land is in my prompt" }],
      [101, { ppid: 100, args: "zsh" }],
      [102, { ppid: 101, args: "node /opt/pnpm.cjs prd check" }],
      [200, { ppid: 1, args: "pnpm prd land other" }],
    ]);
    expect(commandUnder(100, table)).toBe(true);
    table.delete(102);
    expect(commandUnder(100, table)).toBe(false);
  });

  it("never holds a rotation for the message waiter (`risa messages --wait` runs the front door)", () => {
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [101, { ppid: 100, args: "zsh -c risa messages --wait" }],
      [102, { ppid: 101, args: "node /m/risa/loops/commands/cli.ts --route r messages --wait" }],
      [103, { ppid: 102, args: "node /m/risa/loops/asks/message.mjs messages --wait --main /m" }],
    ]);
    expect(commandUnder(100, table)).toBe(false);
    table.set(104, { ppid: 100, args: "node /m/risa/loops/asks/message.mjs messages --done m1" });
    expect(commandUnder(100, table)).toBe(true);
  });

  it("counts the front door's and the route files' lines and a risa word in a shell, but no wait", () => {
    const land = "node /h/.risa/releases/v9.9.9/loops/commands/cli.ts --route r land fixes-x";
    expect(runsPrdCommand(land)).toBe(true);
    expect(runsPrdCommand("node /h/backlog/backlog.mjs set RISA-1 status=done")).toBe(true);
    expect(runsPrdCommand("/usr/local/bin/bash -c source /s.sh && eval 'risa land fixes-x'")).toBe(true);
    expect(runsPrdCommand("node /h/loops/asks/message.mjs messages --wait --main /m")).toBe(false);
    expect(runsPrdCommand("bash -c eval 'risa watch fixes-x --wait'")).toBe(false);
    expect(runsPrdCommand("bash -c eval 'risa ask --wait a7'")).toBe(false);
    expect(runsPrdCommand("bash -c cd /x/risa-fleet/risa && git status")).toBe(false);
    const table = new Map([
      [100, { ppid: 1, args: "claude" }],
      [101, { ppid: 100, args: "/usr/local/bin/bash -c eval 'risa land x'" }],
      [102, { ppid: 101, args: "node /h/loops/commands/cli.ts --route r land x" }],
    ]);
    expect(commandUnder(100, table)).toBe(true);
    const waiter = new Map([
      [100, { ppid: 1, args: "claude" }],
      [101, { ppid: 100, args: "node /h/loops/asks/message.mjs messages --wait --main /m" }],
    ]);
    expect(commandUnder(100, waiter)).toBe(false);
  });
});

describe("a reopen question and a context question on one topic", () => {
  const dead = {
    rows: [{ topic: "x", flags: [], after: [], hot: [], state: "running", waiting: 0 }],
    worktrees: [{ name: "x", branch: "prd/x" }],
    sessions: [{ name: "prd-x", live: false, managed: true }],
    reopens: { "prd-x": MAX_REOPENS },
    now: NOW,
  };

  it("a context question is never read as the reopen question", () => {
    const p = pick({ ...dead, asks: [question({ id: "a2", session: CONTEXT_SESSION })] });
    expect(p).toMatchObject({ action: "ask", session: "prd-x" });
  });

  it("a reopen question still holds its own ask with a context question beside it", () => {
    const p = pick({
      ...dead,
      asks: [
        question({ id: "a2", session: CONTEXT_SESSION }),
        question({ id: "a3", session: DISPATCH_SESSION }),
      ],
    });
    expect(p.action).toBe("none");
    expect(p.reasons.find((r) => r.topic === "x")?.why).toContain("waits on ask a3");
  });

  it("a reopen question's answer is never read as the context question's", () => {
    const a = decide({
      sizes: { "prd-x": delivered },
      entries: asked,
      asks: { a1: question(), a3: question({ id: "a3", answeredAt: ago(1), answer: "reopen again" }) },
    });
    expect(a).toEqual([]);
  });
});

// ---- the tick ----------------------------------------------------------------------

const BACKLOG = `#!/usr/bin/env node
process.stdout.write("[]");
`;
const OPEN_SH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_STATE/open.calls"
`;
const ROTATE_SH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_STATE/rotate.calls"
[[ ! -e $STUB_STATE/refuse ]] || { echo "rotate: plan has uncommitted changes" >&2; exit 1; }
`;
// rotate-into.sh: the tick starts it detached; it records its arguments, one call per line.
const ROTATE_INTO_SH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_STATE/rotate-into.calls"
`;

const T0 = 1_800_000_000;
let root, main, loops, sessions, asksDir, stubs, clock, env, procs;
const scripts = (f) => join(main, "loops", f);
const sizeFile = () => join(loops, ".context", "prd-x.json");
const stateFile = () => join(loops, ".dispatch.json");
const callsOf = (f) => {
  const file = join(stubs, `${f}.calls`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
};
/** rotate-into.sh's calls once N have come (it runs detached), waiting up to 10 s. */
const rotateIntoCalls = async (n = 1) => {
  const end = Date.now() + 10_000;
  while (callsOf("rotate-into").length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return callsOf("rotate-into");
};
const iso = (secs) => new Date(secs * 1000).toISOString();
const setClock = (secs) => writeFileSync(clock, String(secs));
const writeSize = (fields) => {
  mkdirSync(dirname(sizeFile()), { recursive: true });
  writeFileSync(sizeFile(), JSON.stringify(fields));
};
const readSizeFile = () => JSON.parse(readFileSync(sizeFile(), "utf8"));
const contextState = () =>
  existsSync(stateFile()) ? (JSON.parse(readFileSync(stateFile(), "utf8")).context ?? {}) : {};
/** The standing sessions the dispatcher keeps here, live: none is down, so none is reported (step-kept-down.ts). */
const liveKept = () => {
  for (const name of ["backlog", "tender"]) {
    const { pid } = spawnLive("while :; do sleep 1; done");
    const record = { pid, kind: name, managed: true, started: new Date().toISOString() };
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record));
  }
};
const spawnLive = (/** @type {string} */ script) => {
  const child = spawnGroup("bash", ["-c", script], { stdio: "ignore" });
  procs.push(child);
  mkdirSync(sessions, { recursive: true });
  return child;
};
/** A live managed orchestrator record on a real process. */
const liveSession = (script = "while :; do sleep 1; done") => {
  const child = spawnLive(script);
  writeFileSync(
    join(sessions, "prd-x.json"),
    JSON.stringify({
      pid: child.pid,
      kind: "prd",
      topic: "x",
      managed: true,
      started: new Date().toISOString(),
    }),
  );
  return /** @type {number} */ (child.pid);
};
/** Over the limit, nudged and delivered: the next tick asks. */
const readyToAsk = (pid) =>
  writeSize({
    pid,
    size: 240_000,
    hardOverAt: iso(T0 - 3600),
    nudgeAt: iso(T0 - 1800),
    nudgeDeliveredAt: iso(T0 - 900),
  });
/** A stand-in for fleet's door: this machine leads the project, or the machine LEADER does. */
const leadIs = (/** @type {string | null} */ leader) =>
  leadDoor(
    {
      INBOX_LEAD: "inbox",
      targetOf: () => ({ project: "fictional", store: {} }),
      inboxKeeper: () => null,
    },
    { fictional: leader ? ledBy(leader) : leadsHere },
  );
/** The temp repo's dispatcher, imported once (beforeAll): a tick in this process. */
let dispatcher;
/**
 * One tick in this process, with EXTRA in its environment, dry with DRYRUN and with HOME standing in for fleet's door
 * (none: the fixture project has no inbox); its lines. A tick as a process is seconds of loading (RISA-3644), past
 * the test's limit under load in a few; the command round it is dispatch-lock's and dispatch.test's.
 */
const tick = (/** @type {{ dryRun?: boolean, extra?: Record<string, string>, home?: any }} */ how = {}) => {
  const { dryRun = false, extra = {}, home } = how;
  const saved = { ...process.env };
  const all = { ...env, ...extra };
  Object.assign(process.env, all);
  const cwd = process.cwd();
  /** @type {string[]} */
  const said = [];
  const told = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    process.chdir(main);
    const say = (/** @type {string} */ l) => void said.push(l);
    const { lines } = dispatcher.tick(dispatcher.pathsOf(main, all), { env: all, say, home, dryRun });
    expect(told.mock.calls).toEqual([]);
    return (dryRun ? said : lines).join("\n");
  } finally {
    told.mockRestore();
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
};
const tickHere = (/** @type {any} */ home = leadIs(null)) => tick({ home });
const answer = (/** @type {string} */ id, /** @type {string} */ text) =>
  answerAsk(asksDir, id, text, { now: Number(readFileSync(clock, "utf8")) * 1000 });

describe("the tick", () => {
  const compileCache = useCompileCache();
  beforeAll(() => {
    root = realpathSync(tempDir("dispatch-context-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    sessions = join(loops, ".sessions");
    asksDir = join(loops, ".asks");
    stubs = join(root, "stubs");
    clock = join(root, "clock");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "osascript"), 0o755);
    mkdirSync(join(root, "iTerm.app"));
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    mkdirSync(join(main, "loops"), { recursive: true });
    mkdirSync(join(main, "backlog"), { recursive: true });
    // The settings a headless launch reads its hook command from (launch-facts.ts launchOf).
    copyLoops(main, { extra: ["context-settings.json"] });
    writeFileSync(scripts("sessions/open-session.sh"), OPEN_SH);
    writeFileSync(scripts("sessions/rotate.sh"), ROTATE_SH);
    writeFileSync(scripts("sessions/rotate-into.sh"), ROTATE_INTO_SH);
    writeFileSync(join(main, "loops/commands/backlog-front.ts"), BACKLOG);
    copyBacklog(main, { cli: false });
    stubBacklogRead(main);
    writeFileSync(join(root, "load"), "1 1 1");
    env = {
      ...process.env,
      ...compileCache(root),
      PATH: `${bin}:${process.env.PATH}`,
      // The temp repo's main, named: never found through `git worktree list` (RISA-3665).
      RISA_MAIN: main,
      // The stub claude (bg-claude-stub.ts), written into the stubs folder each test.
      RISA_CLAUDE_BIN: join(stubs, "claude-bg-stub"),
      RISA_ITERM_APP: join(root, "iTerm.app"),
      RISA_SESSIONS_DIR: "",
      RISA_ASKS_DIR: "",
      RISA_ASK_NOTIFY: "",
      RISA_LOAD_FILE: join(root, "load"),
      RISA_LOAD_BUSY: "8",
      RISA_LOAD_GATE: "",
      RISA_CONTEXT_LIMIT: "",
      RISA_CONTEXT_HARD_LIMIT: "",
      RISA_CONTEXT_NUDGE_MIN: "",
      RISA_CONTEXT_WATCH: "",
      RISA_KEEP_SESSIONS: "off",
      // The drain (scheduling's): off, and never the machine's own readings or landings.
      RISA_USAGE_WATCH: "off",
      RISA_USAGE_DIR: "",
      RISA_LANDING_DIR: "",
      RISA_PICKUP_EVERY: "off",
      RISA_CLOCK_FILE: clock,
      STUB_STATE: stubs,
    };
    // Node's own loader, as the command has: Vitest's would transform the copy's six hundred modules first.
    dispatcher = createRequire(import.meta.url)(scripts("dispatch.mjs"));
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    procs = [];
    for (const d of [stubs, sessions, asksDir, join(loops, ".context"), join(loops, ".briefs")])
      rmSync(d, { recursive: true, force: true });
    for (const f of [".dispatch.json", ".dispatch.log", ".dispatch.lock"])
      rmSync(join(loops, f), { force: true });
    mkdirSync(stubs, { recursive: true });
    bgClaudeStub(stubs);
    setClock(T0);
  });
  afterEach(() => {
    for (const c of procs)
      try {
        process.kill(-c.pid, "SIGKILL");
      } catch {
        /* gone */
      }
  });

  it("leaves a session past only the soft limit alone", () => {
    const pid = liveSession();
    writeSize({ pid, size: 200_000, firstOverAt: iso(T0 - 3600) });
    expect(tick()).not.toContain("nudged");
    expect(readSizeFile().nudgeAt).toBeUndefined();
  });

  it("takes no step on a builder past the hard limit, which an orchestrator's record gets (RISA-4686)", () => {
    const pid = liveSession();
    writeSize({ pid, size: 240_000, hardOverAt: iso(T0 - 900) });
    const file = join(sessions, "prd-x.json");
    const record = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...record, builder: true }));
    expect(tick()).not.toContain("context: prd-x");
    writeFileSync(file, JSON.stringify(record));
    expect(tick()).toContain("context: prd-x nudged");
  });

  it("writes the nudge to the size record", () => {
    const pid = liveSession();
    writeSize({ pid, size: 240_000, hardOverAt: iso(T0 - 900) });
    expect(tick()).toContain("context: prd-x nudged");
    expect(readSizeFile().nudgeAt).toBe(iso(T0));
  });

  it("files a defaulting question under its own session, once", () => {
    readyToAsk(liveSession());
    tick();
    const [ask] = listAsks(asksDir, { owed: isLateCard });
    expect(ask).toMatchObject({
      kind: "question",
      topic: "x",
      session: CONTEXT_SESSION,
      options: CONTEXT_OPTIONS,
      recommended: CONTEXT_OPTIONS[0],
      defaults: true,
    });
    expect(contextState()["prd-x"].askId).toBe(ask.id);
    tick();
    expect(listAsks(asksDir, { owed: isLateCard })).toHaveLength(1);
  });

  it("waits a tick while a pnpm prd command runs under the session", () => {
    readyToAsk(liveSession(`bash -c "while :; do sleep 1; done # pnpm prd land x"; true`));
    tick();
    answer(listAsks(asksDir, { owed: isLateCard })[0].id, CONTEXT_OPTIONS[0]);
    for (let i = 0; i < 50; i++) {
      const out = tick({ dryRun: true });
      if (out.includes("waits to rotate")) break;
    }
    expect(tick()).toContain("waits to rotate");
    expect(callsOf("rotate")).toEqual([]);
  });

  it("files one report for a refusing rotation and doesn't retry every tick", () => {
    readyToAsk(liveSession());
    liveKept();
    writeFileSync(join(stubs, "refuse"), "");
    tick();
    answer(listAsks(asksDir, { owed: isLateCard })[0].id, CONTEXT_OPTIONS[0]);
    tick();
    tick();
    expect(callsOf("rotate")).toHaveLength(1);
    setClock(T0 + 900);
    tick();
    expect(callsOf("rotate")).toHaveLength(2);
    const reports = listAsks(asksDir, { owed: isLateCard }).filter((a) => a.kind === "report");
    expect(reports).toHaveLength(1);
    expect(reports[0].text).toContain("uncommitted changes");
  });

  describe("for a backlog session", () => {
    const backlogSize = () => join(loops, ".context", "backlog.json");
    const brief = () => join(loops, ".briefs", "backlog.md");
    const liveBacklog = (script = "while :; do sleep 1; done") => {
      const child = spawnGroup("bash", ["-c", script], { stdio: "ignore" });
      procs.push(child);
      mkdirSync(sessions, { recursive: true });
      writeFileSync(
        join(sessions, "backlog.json"),
        JSON.stringify({
          pid: child.pid,
          kind: "backlog",
          managed: true,
          remote: "Kirk",
          started: new Date().toISOString(),
        }),
      );
      mkdirSync(dirname(backlogSize()), { recursive: true });
      writeFileSync(
        backlogSize(),
        JSON.stringify({
          pid: child.pid,
          size: 240_000,
          hardOverAt: iso(T0 - 3600),
          nudgeAt: iso(T0 - 1800),
          nudgeDeliveredAt: iso(T0 - 900),
        }),
      );
      return /** @type {number} */ (child.pid);
    };
    const writeBrief = (secs, text = "Fictional brief.\n") => {
      mkdirSync(dirname(brief()), { recursive: true });
      writeFileSync(brief(), text);
      utimesSync(brief(), secs, secs);
    };
    const askAndAnswer = () => {
      tick();
      const [ask] = listAsks(asksDir, { owed: isLateCard });
      expect(ask).toMatchObject({
        topic: "backlog",
        session: CONTEXT_SESSION,
        defaults: true,
        recommended: CONTEXT_OPTIONS[1],
      });
      answer(ask.id, CONTEXT_OPTIONS[0]);
    };

    it("rotates with a brief written after the delivery", async () => {
      const pid = liveBacklog();
      askAndAnswer();
      writeBrief(T0 - 60);
      tick();
      expect(callsOf("rotate")).toEqual([]);
      const lines = await rotateIntoCalls();
      expect(lines).toHaveLength(1);
      const m = new RegExp(`^backlog ${pid} --reason context --brief ${brief()} --captain ([A-Za-z]+)$`).exec(
        lines[0],
      );
      expect(m).not.toBeNull();
      // The main backlog session comes back as a new captain, never the last one.
      expect(ADMIRALS).toContain(m?.[1]);
      expect(m?.[1]).not.toBe("Kirk");
    });

    it("rotates without a brief when the only one is older, and says so", async () => {
      const pid = liveBacklog();
      askAndAnswer();
      writeBrief(T0 - 3000);
      tick();
      expect((await rotateIntoCalls())[0]).toMatch(
        new RegExp(`^backlog ${pid} --reason context --no-brief( |$)`),
      );
    });

    it("treats an empty brief as none", async () => {
      liveBacklog();
      askAndAnswer();
      writeBrief(T0 - 60, "  \n");
      tick();
      expect((await rotateIntoCalls())[0]).toContain("--no-brief");
    });

    it("holds the rotation while a pnpm backlog command runs under it", () => {
      liveBacklog(`bash -c "while :; do sleep 1; done # pnpm backlog ingest"; true`);
      askAndAnswer();
      for (let i = 0; i < 50; i++) if (tick({ dryRun: true }).includes("waits to rotate")) break;
      expect(tick()).toContain("waits to rotate");
      expect(callsOf("rotate-into")).toEqual([]);
    });

    it("isn't rotated on a machine that isn't the lead, says why once, and rotates once it leads (RISA-1084)", async () => {
      liveBacklog();
      askAndAnswer();
      const first = tickHere(leadIs("Galileo"));
      expect(first).toEqual(lineWith(/^\S*\s*context: backlog\b.*\bGalileo\b/));
      // Not every tick: the line comes back only with another reason.
      expect(tickHere(leadIs("Galileo"))).not.toContain("isn't rotated here");
      expect(callsOf("rotate-into")).toEqual([]);
      expect(contextState().backlog).toMatchObject({ answer: "rotate" });
      expect(contextState().backlog.gated).toContain("Galileo leads fictional");
      tickHere();
      expect(await rotateIntoCalls()).toHaveLength(1);
      expect(contextState().backlog?.gated).toBeUndefined();
    });

    it("files one report when the rotation can't start: its script missing", () => {
      liveBacklog();
      tickHere();
      answerAsk(asksDir, listAsks(asksDir, { owed: isLateCard })[0].id, CONTEXT_OPTIONS[0], {
        now: T0 * 1000,
      });
      rmSync(scripts("sessions/rotate-into.sh"));
      try {
        tickHere();
        tickHere();
      } finally {
        writeFileSync(scripts("sessions/rotate-into.sh"), ROTATE_INTO_SH);
      }
      const reports = listAsks(asksDir, { owed: isLateCard }).filter((a) => a.kind === "report");
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ topic: "backlog" });
      expect(reports[0].text).toContain("rotate-into.sh is missing");
      expect(callsOf("rotate-into")).toEqual([]);
    });
  });

  it("rotates a managed inbox session into a fresh one, with no brief", async () => {
    const child = spawnGroup("bash", ["-c", "while :; do sleep 1; done"], { stdio: "ignore" });
    procs.push(child);
    mkdirSync(sessions, { recursive: true });
    const record = { pid: child.pid, kind: "inbox", managed: true, started: new Date().toISOString() };
    writeFileSync(join(sessions, "inbox.json"), JSON.stringify(record));
    mkdirSync(join(loops, ".context"), { recursive: true });
    writeFileSync(
      join(loops, ".context", "inbox.json"),
      JSON.stringify({
        pid: child.pid,
        size: 240_000,
        firstOverAt: iso(T0 - 3600),
        nudgeAt: iso(T0 - 1800),
        nudgeDeliveredAt: iso(T0 - 900),
      }),
    );
    tick();
    const [ask] = listAsks(asksDir, { owed: isLateCard });
    expect(ask).toMatchObject({ topic: "inbox", session: CONTEXT_SESSION });
    answer(ask.id, CONTEXT_OPTIONS[0]);
    tick();
    const lines = await rotateIntoCalls();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(`inbox ${child.pid} --reason context`);
    expect(callsOf("rotate")).toEqual([]);
  });

  it("rotates a topic's session mid-wave on the answer, on a machine that isn't the lead too (fleet-reconciler)", () => {
    readyToAsk(liveSession());
    tick();
    answer(listAsks(asksDir, { owed: isLateCard })[0].id, CONTEXT_OPTIONS[0]);
    expect(tickHere(leadIs("Galileo"))).not.toContain("isn't rotated here");
    expect(callsOf("rotate")).toEqual(["x --mid-wave --reason context"]);
  });

  it("writes nothing on a dry run", () => {
    readyToAsk(liveSession());
    const before = readFileSync(sizeFile(), "utf8");
    expect(tick({ dryRun: true })).toContain("context: would ask prd-x");
    expect(readFileSync(sizeFile(), "utf8")).toBe(before);
    expect(listAsks(asksDir, { owed: isLateCard })).toEqual([]);
    expect(existsSync(stateFile())).toBe(false);
    expect(callsOf("open")).toEqual([]);
  });

  it("does nothing with the watch off", () => {
    readyToAsk(liveSession());
    tick({ extra: { RISA_CONTEXT_WATCH: "off" } });
    expect(listAsks(asksDir, { owed: isLateCard })).toEqual([]);
  });

  it("dismisses the open question when the session drops under the limit", () => {
    const pid = liveSession();
    readyToAsk(pid);
    // The fake clock is ahead of the ask's real one: a long default keeps it open.
    tick({ extra: { RISA_ASK_DEFAULT_MIN: "9999999" } });
    const { id } = listAsks(asksDir, { owed: isLateCard })[0];
    writeSize({ pid, size: 1000 });
    tick();
    expect(getAsk(asksDir, id).doneAt).toBeTruthy();
    expect(contextState()).toEqual({});
  });

  it("the reopen bookkeeping never touches a context question", () => {
    createAsk(asksDir, {
      kind: "question",
      topic: "x",
      text: "fictional",
      session: CONTEXT_SESSION,
      options: CONTEXT_OPTIONS,
      recommended: null,
      defaults: false,
      waitMin: 30,
    });
    tick();
    expect(listAsks(asksDir, { owed: isLateCard })[0].doneAt ?? null).toBeNull();
  });
});
