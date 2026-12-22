// The stuck watch's `notified` stall (RISA-1033): a session whose newest transcript
// event is a delivered notification and that has taken no turn since. Fixture
// transcripts and heartbeats only, in the OS temp dir: no real session.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  STUCK_SESSION,
  backgroundSessions,
  liveJobs,
  notifiedAtOf,
  stuckDecision,
  stuckSettings,
  topicJob,
  transcriptNotifiedAt,
} from "./dispatch-stuck.ts";
import { applyHeartbeat, heartbeatEvent } from "../sessions/heartbeat.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const LIMIT = 30 * 60_000;
const NOTIFIED = 10 * 60_000;
const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
const msAgo = (/** @type {number} */ min) => NOW - min * 60_000;

const line = (/** @type {object} */ o) => JSON.stringify(o);
const assistant = (/** @type {number} */ min) =>
  line({
    type: "assistant",
    timestamp: ago(min),
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  });
const enqueue = (
  /** @type {number} */ min,
  content = "<task-notification>\n<task-id>b1</task-id>\n</task-notification>",
) => line({ type: "queue-operation", operation: "enqueue", timestamp: ago(min), content });
const userNote = (/** @type {number} */ min, text = "<task-notification>\n<task-id>b1</task-id>") =>
  line({ type: "user", timestamp: ago(min), message: { role: "user", content: text } });

const sess = (/** @type {object} */ extra = {}) => ({
  name: "prd-x",
  pid: 100,
  kind: "prd",
  topic: "x",
  managed: true,
  auto: true,
  live: true,
  notifiedAt: msAgo(11),
  ...extra,
});
// Its turn ended 12 minutes ago: under the quiet limit, so only `notified` can fire.
const own = (/** @type {object} */ extra = {}) => ({
  session: "prd-x",
  pid: 100,
  agent: null,
  lastStart: ago(13),
  lastEnd: ago(12.5),
  stoppedAt: ago(12),
  running: {},
  ...extra,
});
const decide = (/** @type {object} */ facts = {}) =>
  stuckDecision({
    sessions: [sess()],
    heartbeats: [own()],
    limitMs: LIMIT,
    notifiedMs: NOTIFIED,
    now: NOW,
    ...facts,
  });
const asks = (/** @type {object} */ facts) => decide(facts).filter((a) => a.type === "ask");

describe("notifiedAtOf: the transcript's newest event is a notification", () => {
  it("gives the notification's time when nothing replied after it", () => {
    expect(notifiedAtOf([assistant(20), enqueue(11)].join("\n"))).toBe(msAgo(11));
    // Delivered as a turn's prompt (enqueue, then the user line), still unanswered.
    expect(notifiedAtOf([assistant(20), enqueue(11), userNote(11)].join("\n"))).toBe(msAgo(11));
    const message = `Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/x.sock">hi`;
    expect(notifiedAtOf([assistant(20), userNote(11, message)].join("\n"))).toBe(msAgo(11));
    expect(notifiedAtOf([assistant(20), enqueue(11, '<agent-message from="a1">done')].join("\n"))).toBe(
      msAgo(11),
    );
  });

  it("is null once a reply follows, or with no notification at all", () => {
    expect(notifiedAtOf([enqueue(11), assistant(10)].join("\n"))).toBeNull();
    expect(notifiedAtOf([assistant(20), userNote(15, "a plain prompt")].join("\n"))).toBeNull();
    expect(notifiedAtOf("")).toBeNull();
    // A cut first line (the tail read) and junk are skipped.
    expect(notifiedAtOf(['ype":"assistant"}', "not json", enqueue(11)].join("\n"))).toBe(msAgo(11));
  });

  it("reads a transcript file's end; a missing file is null", () => {
    // Removed when the test ends: a hook registered in a test body never runs (RISA-1274).
    const dir = testTempDir("risa-stuck-");
    const file = join(dir, "t.jsonl");
    writeFileSync(file, `${[assistant(20), enqueue(11)].join("\n")}\n`);
    expect(transcriptNotifiedAt(file)).toBe(msAgo(11));
    expect(transcriptNotifiedAt(join(dir, "gone.jsonl"))).toBeNull();
    expect(transcriptNotifiedAt(null)).toBeNull();
  });
});

describe("the session heartbeat keeps its transcript", () => {
  it("records the session's transcript path, not an agent's", () => {
    const input = (/** @type {object} */ extra) => ({
      hook_event_name: "Stop",
      session_id: "s1",
      cwd: "/fixture/main",
      transcript_path: "/fixture/projects/s1.jsonl",
      ...extra,
    });
    const ev = heartbeatEvent(input({}), "/fixture/main/.loops");
    const r = applyHeartbeat(null, /** @type {any} */ (ev), { session: "prd-x", pid: 1, now: NOW });
    expect(r.transcript).toBe("/fixture/projects/s1.jsonl");
    const sub = heartbeatEvent(
      input({ hook_event_name: "SubagentStop", agent_id: "agent-ab12" }),
      "/fixture/main/.loops",
    );
    expect(sub?.transcript).toBeNull();
  });
});

describe("the notified stall", () => {
  it("asks about a session notified 11 minutes ago with no turn since", () => {
    const [a] = asks();
    expect(a).toMatchObject({ session: "prd-x", pid: 100, topic: "x", since: msAgo(11) });
    expect(a.text).toMatch(
      /prd-x looks stuck: a notification reached it 11m ago and it hasn't taken a turn since/,
    );
    expect(a.text).toMatch(/SendMessage/);
  });

  it("sees it past an open question of its topic and a busy command (what hid it from the quiet watch)", () => {
    const open = { id: "a9", topic: "x", kind: "question", session: "someone" };
    expect(asks({ asks: [open], running: new Set(["prd-x"]) })).toHaveLength(1);
  });

  it("isn't one before the wait, after a turn, or mid-turn", () => {
    expect(asks({ sessions: [sess({ notifiedAt: msAgo(9) })] })).toEqual([]);
    // A turn after the notification: a tool call, or a reply with none (its Stop).
    expect(asks({ heartbeats: [own({ lastStart: ago(5), lastEnd: ago(5), stoppedAt: ago(4) })] })).toEqual(
      [],
    );
    expect(asks({ heartbeats: [own({ stoppedAt: ago(5) })] })).toEqual([]);
    // Inside a turn (a long foreground call): the notification waits for it.
    expect(
      asks({ heartbeats: [own({ stoppedAt: null, running: { t1: { tool: "Bash", at: ago(13) } } })] }),
    ).toEqual([]);
    expect(asks({ sessions: [sess({ notifiedAt: null })] })).toEqual([]);
    // RISA_STUCK_NOTIFIED_MIN sets the wait.
    expect(stuckSettings({}).notifiedMs).toBe(NOTIFIED);
    expect(stuckSettings({ RISA_STUCK_NOTIFIED_MIN: "20" }).notifiedMs).toBe(20 * 60_000);
  });

  it("asks once per stall, and clears when the session takes a turn", () => {
    const entries = { "prd-x": { pid: 100, since: msAgo(11), askId: "a1" } };
    const open = { id: "a1", topic: "x", kind: "question", session: STUCK_SESSION };
    expect(decide({ entries, asks: [open] })).toEqual([]);
    const later = decide({
      entries,
      asks: [open],
      heartbeats: [own({ lastStart: ago(1), lastEnd: ago(1), stoppedAt: ago(1) })],
    });
    expect(later).toEqual([{ type: "clear", session: "prd-x", askId: "a1" }]);
  });

  it("two sessions notified together make one report and no question", () => {
    const y = { name: "prd-y", pid: 200, topic: "y" };
    const actions = decide({
      sessions: [sess(), sess({ ...y, notifiedAt: msAgo(11.5) })],
      heartbeats: [own(), own({ session: "prd-y", pid: 200 })],
    });
    expect(actions.filter((a) => a.type === "ask")).toEqual([]);
    const reports = actions.filter((a) => a.type === "report");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ sessions: ["prd-x", "prd-y"] });
    // Reported once: the key in `reported` stops a second.
    const again = decide({
      sessions: [sess(), sess({ ...y, notifiedAt: msAgo(11.5) })],
      heartbeats: [own(), own({ session: "prd-y", pid: 200 })],
      reported: [/** @type {any} */ (reports[0]).key],
    });
    expect(again).toEqual([]);
  });
});

describe("a machine that lost the home (RISA-1084)", () => {
  const AWAY = "the home is the fictional machine Galileo";
  // Asked and answered "rotate it now": the next tick rotates, unless a gate holds it.
  const entries = {
    "prd-x": { pid: 100, since: msAgo(11), askId: "a1", answer: /** @type {const} */ ("rotate") },
  };
  const rotations = (/** @type {object} */ gates) =>
    decide({ entries, gates }).filter((a) => a.type === "rotate" || a.type === "gated");

  it("doesn't rotate a stuck session while the project's home is away, and says why", () => {
    expect(rotations({ project: AWAY, inbox: null })).toEqual([
      { type: "gated", session: "prd-x", why: AWAY },
    ]);
  });

  it("rotates as before with the home here, or with only the inbox gate closed", () => {
    const rotate = [{ type: "rotate", session: "prd-x", pid: 100, topic: "x" }];
    expect(rotations({ project: null, inbox: null })).toEqual(rotate);
    expect(rotations({})).toEqual(rotate);
    expect(rotations({ project: null, inbox: "the inbox home is Galileo" })).toEqual(rotate);
  });

  it("still asks about a stall: the question opens no session", () => {
    expect(asks({ gates: { project: AWAY } })).toHaveLength(1);
  });
});

describe("a running job of the topic (RISA-1469)", () => {
  // Quiet 40 minutes, idle-waiting on `watch --wait`: its slice's check runs under `risa job`.
  const quiet = (/** @type {object} */ facts = {}) =>
    asks({
      sessions: [sess({ notifiedAt: null })],
      heartbeats: [
        own({
          lastStart: ago(41),
          lastEnd: ago(40.5),
          stoppedAt: null,
          running: { t1: { tool: "Bash", command: "risa prd watch x --wait", at: ago(40) } },
        }),
        own({ agent: "agent-s1", lastStart: ago(35), lastEnd: ago(35), stoppedAt: ago(35) }),
      ],
      ...facts,
    });
  const record = (/** @type {object} */ extra = {}) => ({
    id: "x-20-20270115-114000-ab12",
    owner: "prd-x",
    label: "slice check",
    state: "running",
    started: ago(20),
    runnerPid: 4242,
    ...extra,
  });
  const read = (/** @type {object[]} */ records, alive = true) => liveJobs(records, () => alive);

  it("isn't stuck while a job of its topic runs", () => {
    expect(quiet()).toHaveLength(1);
    expect(quiet()[0].text).toMatch(/nothing running/);
    expect(quiet({ jobs: read([record()]) })).toEqual([]);
  });

  it("is stuck as before once the job ended, or its runner is gone", () => {
    expect(quiet({ jobs: read([record({ state: "done", exit: 0 })]) })).toHaveLength(1);
    expect(quiet({ jobs: read([record({ state: "failed", exit: 1 })]) })).toHaveLength(1);
    expect(read([record()], false)[0].state).toBe("lost");
    expect(quiet({ jobs: read([record()], false) })).toHaveLength(1);
  });

  it("knows its topic's jobs by topic, owner, id or label, and no other topic's", () => {
    const s = { name: "prd-x", topic: "x" };
    const job = (/** @type {object} */ extra) =>
      topicJob(s, read([record({ owner: "main", id: "z-1", label: "", ...extra })]));
    expect(job({})).toBeNull();
    expect(job({ owner: "prd-x" })).not.toBeNull();
    expect(job({ data: { topic: "x" } })).not.toBeNull();
    expect(job({ id: "x-20270115-114000-ab12" })).not.toBeNull();
    expect(job({ id: "x-3-20270115-114000-ab12" })).not.toBeNull();
    expect(job({ label: "x slice 3 check" })).not.toBeNull();
    // A longer topic sharing its start isn't its.
    expect(job({ id: "x-later-2-20270115-114000-ab12" })).toBeNull();
    expect(job({ label: "x-later check" })).toBeNull();
    expect(job({ owner: "prd-x-later" })).toBeNull();
  });

  it("leaves the reopened stall alone, and the notified one for the orchestrator's own job", () => {
    const ownJob = record({ id: "x-20270115-114000-ab12" });
    expect(asks({ jobs: read([ownJob]) })).toHaveLength(1);
    const reopened = sess({ notifiedAt: null, reopenedAt: msAgo(12) });
    expect(asks({ sessions: [reopened], heartbeats: [], jobs: read([record()]) })).toHaveLength(1);
  });
});

describe("a slice at work while the orchestrator idles on watch --wait (RISA-1496)", () => {
  // Notified 11 minutes ago, its turn ended on a background `watch --wait`; its slice
  // agent's stop is recorded 40 minutes ago (past the limit), so only the slice's job or
  // a headless slice speaks for it.
  const idle = own({
    background: { t1: { command: "risa prd watch x --wait", at: ago(12.5), taskId: "b1" } },
  });
  const agent = own({ agent: "agent-s1", lastStart: ago(41), lastEnd: ago(40.5), stoppedAt: ago(40) });
  const sliceJob = (/** @type {object} */ extra = {}) =>
    liveJobs(
      [{ id: "x-3-20270115-114000-ab12", owner: "prd-x", state: "running", runnerPid: 1, ...extra }],
      () => true,
    );
  const stalls = (/** @type {object} */ facts = {}) => asks({ heartbeats: [idle, agent], ...facts });

  it("is a stall with no slice job running", () => {
    expect(stalls()).toHaveLength(1);
    expect(stalls({ jobs: sliceJob({ state: "done", exit: 0 }) })).toHaveLength(1);
  });

  it("isn't one while its slice's job runs", () => {
    expect(stalls({ jobs: sliceJob() })).toEqual([]);
    // A runner gone reads lost: it is again.
    expect(
      asks({
        heartbeats: [idle, agent],
        jobs: liveJobs([{ id: "x-3-20270115-114000-ab12", state: "running", runnerPid: 1 }], () => false),
      }),
    ).toHaveLength(1);
  });

  it("isn't one while a live headless slice of its topic is active", () => {
    const slice = { name: "slice-x-3", pid: 300, kind: "slice", topic: "x", live: true };
    const beat = own({ session: "slice-x-3", pid: 300, lastStart: ago(2), lastEnd: ago(2), stoppedAt: null });
    expect(stalls({ sessions: [sess(), slice], heartbeats: [idle, agent, beat] })).toEqual([]);
    // Its record gone (or another pid), or another topic's slice: no.
    expect(stalls({ sessions: [sess()], heartbeats: [idle, agent, beat] })).toHaveLength(1);
    const other = { ...slice, name: "slice-y-3" };
    expect(
      stalls({ sessions: [sess(), other], heartbeats: [idle, agent, { ...beat, session: "slice-y-3" }] }),
    ).toHaveLength(1);
  });
});

describe("a landed slice's watch action (RISA-1581)", () => {
  // Active, not notified: only the watch stall can fire.
  const facts = (/** @type {string[] | undefined} */ live, /** @type {object} */ extra = {}) => ({
    sessions: [sess({ notifiedAt: null })],
    heartbeats: [own({ lastEnd: ago(1), stoppedAt: ago(1) })],
    watch: { x: { state: { actions: { 2: { action: "restart", since: ago(35) } } }, marks: [], live } },
    ...extra,
  });

  it("raises no stall once the slice has no worktree; with its worktree it still does", () => {
    expect(asks(facts([]))).toEqual([]);
    expect(asks(facts(["3"]))).toEqual([]);
    const [a] = asks(facts(["2", "3"]));
    expect(a.text).toContain("slice 2's watch action (restart) has waited 35m unhandled");
  });

  it("closes the question it filed once the slice's worktree goes", () => {
    const question = { id: "a9", topic: "x", kind: "question", session: STUCK_SESSION };
    const entries = { "prd-x": { pid: 100, askId: "a9", since: msAgo(5) } };
    const stuck = decide(facts(["2"], { entries, asks: [question] }));
    expect(stuck.filter((a) => a.type === "clear")).toEqual([]);
    const gone = decide(facts([], { entries, asks: [question] }));
    expect(gone).toEqual([{ type: "clear", session: "prd-x", askId: "a9" }]);
  });
});

describe("a busy orchestrator's background work, its slices' agents and a user hold (RISA-2643)", () => {
  // Quiet for 40 minutes, no notification: only the quiet rule can fire.
  const orch = sess({ notifiedAt: null });
  const quiet = own({ lastStart: ago(41), lastEnd: ago(40.5), stoppedAt: ago(40) });
  const bg = (/** @type {string} */ command, /** @type {object} */ extra = {}) =>
    own({ ...extra, background: { t1: { command, at: ago(41), taskId: "b1" } } });
  const shell = (/** @type {string} */ command) =>
    new Map([[200, { ppid: 100, args: `/bin/zsh -c eval '${command}' < /dev/null` }]]);
  /** The quiet stall's asks, with the background set built as stuckStep builds it. */
  const stalls = (
    /** @type {any[]} */ heartbeats,
    /** @type {Map<number, any> | null} */ table = new Map(),
    /** @type {object} */ facts = {},
  ) => {
    const sessions = /** @type {any} */ (facts).sessions ?? [orch];
    const background = backgroundSessions([orch], sessions, heartbeats, table);
    return asks({ sessions, heartbeats, background, ...facts });
  };

  it("a backgrounded loop of slice calls, a git fetch loop, or an agent's, holds it while its process runs", () => {
    const slices = "for n in 1 2 3; do risa slice x $n; done";
    const fetch = "while :; do git fetch origin; sleep 60; done";
    expect(stalls([quiet, bg(slices)], shell(slices))).toEqual([]);
    expect(stalls([quiet, bg(slices)])).toHaveLength(1);
    expect(stalls([quiet, bg(fetch)], shell(fetch))).toEqual([]);
    expect(stalls([quiet, bg(fetch)])).toHaveLength(1);
    // RISA-2603: the entry on an agent of it (its fix agent), quiet too.
    const fixer = bg(fetch, { agent: "fix1", lastStart: ago(45), lastEnd: ago(45), stoppedAt: ago(44) });
    expect(stalls([quiet, fixer], shell(fetch))).toEqual([]);
    expect(stalls([quiet, fixer])).toHaveLength(1);
  });

  it("only waits in the background: still a stall", () => {
    const waits = own({
      lastStart: ago(41),
      lastEnd: ago(40.5),
      stoppedAt: ago(40),
      background: {
        t1: { command: "risa watch x --wait", at: ago(41), taskId: "b1" },
        t2: { command: "risa messages --wait", at: ago(41), taskId: "b2" },
      },
    });
    const table = new Map([
      [200, { ppid: 100, args: "/bin/zsh -c eval 'risa watch x --wait'" }],
      [201, { ppid: 100, args: "/bin/zsh -c eval 'risa messages --wait'" }],
    ]);
    expect(stalls([waits], table)).toHaveLength(1);
  });

  it("a live headless slice whose agent or Agent call is at work holds it; an ended one doesn't", () => {
    const slice = { name: "slice-x-3", pid: 300, kind: "slice", topic: "x", live: true };
    const sliceOwn = own({
      session: "slice-x-3",
      pid: 300,
      lastStart: ago(41),
      lastEnd: ago(40.5),
      stoppedAt: ago(40),
    });
    const skeptic = own({
      session: "slice-x-3",
      pid: 300,
      agent: "sk1",
      firstAt: ago(5),
      lastStart: ago(5),
      lastEnd: null,
      stoppedAt: null,
    });
    expect(stalls([quiet, sliceOwn, skeptic], new Map(), { sessions: [orch, slice] })).toEqual([]);
    expect(stalls([quiet, sliceOwn], new Map(), { sessions: [orch, slice] })).toHaveLength(1);
    expect(
      stalls([quiet, sliceOwn, skeptic], new Map(), { sessions: [orch, { ...slice, live: false }] }),
    ).toHaveLength(1);
    // Its own turn parked on an Agent call whose agent moved inside the limit.
    const parked = own({
      session: "slice-x-3",
      pid: 300,
      lastStart: ago(50),
      lastEnd: ago(51),
      stoppedAt: null,
      running: { a1: { tool: "Agent", at: ago(50) } },
    });
    const working = {
      ...skeptic,
      firstAt: ago(50),
      lastStart: ago(50),
      lastEnd: ago(50),
      stoppedAt: ago(20),
    };
    expect(stalls([quiet, parked, working], new Map(), { sessions: [orch, slice] })).toEqual([]);
    // Its own background check, still running.
    const checking = {
      ...sliceOwn,
      background: { t1: { command: "risa check --quick hand-off", at: ago(41), taskId: "b1" } },
    };
    const table = new Map([[301, { ppid: 300, args: "/bin/zsh -c eval 'risa check --quick hand-off'" }]]);
    expect(stalls([quiet, checking], table, { sessions: [orch, slice] })).toEqual([]);
    expect(stalls([quiet, checking], new Map(), { sessions: [orch, slice] })).toHaveLength(1);
  });

  it("a topic the user holds with no slice worktree raises no quiet stall (RISA-3144)", () => {
    expect(stalls([quiet], new Map(), { held: new Set(["x"]) })).toEqual([]);
    expect(stalls([quiet], new Map(), { held: new Set() })).toHaveLength(1);
  });
});
