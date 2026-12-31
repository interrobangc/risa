// finish.ts's pure decision, the providers' oursIn on a stub process table,
// and landedWithCode on a throwaway repo.
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { finishDecision, reportKey } from "./finish.ts";
import { journalFacts } from "./finish-facts.ts";
import { JournalDown } from "../landing/journal-store.ts";
import { slicesLeft } from "../planning/door.ts";
import { landedWithCode, planLeft } from "../landing/landed-slices.ts";
import { oursIn } from "../providers/door.ts";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-01T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const idle = (extra = {}) => ({
  running: {},
  firstAt: ago(60),
  lastEnd: ago(30),
  stoppedAt: ago(20),
  ...extra,
});

/** A landed topic with a docs tail, its worktree clean, one idle recorded session. */
const facts = (over = {}) => ({
  topic: "t",
  landed: true,
  sha: "aaa",
  tail: "docs",
  tailCommits: 1,
  branch: "prd/t",
  tip: "tip1",
  worktree: { name: "t", dir: "/r/.loops/t", dirty: false },
  slot: "/r/.loops/.slots/2",
  sliceWorktrees: [],
  row: { topic: "t", flags: [] },
  sessions: [{ name: "prd-t", pid: 11, runs: "11.11:11", heartbeats: [idle()] }],
  unrecorded: [],
  journal: null,
  now: NOW,
  idleMin: 10,
  reported: [],
  ...over,
});

describe("finishDecision", () => {
  it("leaves a topic that hasn't landed running", () => {
    expect(finishDecision(facts({ landed: false })).kind).toBe("running");
  });

  // RISA-1248: risa-console's page-framework, merged after wave 3 with slice 5 and RC-14 left, was finished.
  it.each([
    [
      "an item not landed",
      { itemsLeft: ["RC-14"] },
      /prd\/t has landed, but its work isn't done: RC-14 aren't landed yet/,
    ],
    ["a slice not merged", { slicesLeft: ["5"] }, /its work isn't done: slices 5 are still to run/],
    [
      "both",
      { slicesLeft: ["5"], itemsLeft: ["RC-14"] },
      /slices 5 are still to run; RC-14 aren't landed yet/,
    ],
    ["no slice table to read", { slicesLeft: null }, /plans\/t-plan.md has no _Status_ slice table to read/],
  ])("leaves a merged topic with %s running, naming it", (_, over, why) => {
    const d = finishDecision(facts({ tail: "merged", ...over }));
    expect(d.kind).toBe("running");
    expect(d.why).toMatch(why);
  });

  it("finishes a merged topic as before once every item is landed and no slice is left", () => {
    const d = finishDecision(facts({ tail: "merged", slicesLeft: [], itemsLeft: [] }));
    expect(d).toMatchObject({ kind: "act", end: ["prd-t"], rm: true });
  });

  // RISA-4392: the landed guard never reopens a topic with only triaged follow-ups left, so finish closes it.
  it("closes a topic whose only open items are triaged or blocked, not marking it done", () => {
    const parked = { slicesLeft: [], itemsLeft: ["RC-14", "RC-15"], itemsBlocked: ["RC-14"] };
    const d = finishDecision(facts({ tail: "merged", sessions: [], ...parked, itemsTriaged: ["RC-15"] }));
    expect(d).toMatchObject({ kind: "act", end: [], rm: true });
    expect(d.why).toMatch(/RC-14 blocked; RC-15 triaged: not marked done/);
  });

  it("leaves a parked topic clean once its worktree is gone, and one with a slice left running", () => {
    const left = { tail: "merged", sessions: [], itemsLeft: ["RC-15"], itemsTriaged: ["RC-15"] };
    const gone = { worktree: null, slot: null };
    expect(finishDecision(facts({ ...left, ...gone, slicesLeft: [] })).kind).toBe("clean");
    expect(finishDecision(facts({ ...left, slicesLeft: ["5"] })).kind).toBe("running");
  });

  // RISA-1293: with no slice left, an in-progress item is the close-out sweep's (commands/rm.sh), not work left.
  it("hands a topic whose only open items are in-progress to rm once no slice is left", () => {
    const d = finishDecision(
      facts({ tail: "merged", slicesLeft: [], itemsLeft: ["RC-14"], itemsInProgress: ["RC-14"] }),
    );
    expect(d).toMatchObject({ kind: "act", rm: true });
  });

  it.each([
    [
      "a triaged item as well",
      { slicesLeft: [], itemsLeft: ["RC-14", "RC-15"] },
      /: RC-15 aren't landed yet$/,
    ],
    ["a slice left", { slicesLeft: ["5"], itemsLeft: ["RC-14"] }, /slices 5 are still to run; RC-14 aren't/],
  ])("still counts work left with %s, naming it", (_, over, why) => {
    const d = finishDecision(facts({ tail: "merged", itemsInProgress: ["RC-14"], ...over }));
    expect(d.kind).toBe("running");
    expect(d.why).toMatch(why);
  });

  it("waits while the topic's items can't be read", () => {
    const d = finishDecision(facts({ tail: "merged", slicesLeft: [], itemsLeft: null }));
    expect(d.kind).toBe("wait");
    expect(d.why).toMatch(/t's items can't be read/);
  });

  it("is clean once landed with no worktree, no slot and its row done", () => {
    const d = finishDecision(
      facts({ worktree: null, slot: null, sessions: [], row: { topic: "t", flags: ["done"] } }),
    );
    expect(d.kind).toBe("clean");
  });

  it("waits on a recorded session with a running call, or an event 5 minutes ago", () => {
    const running = finishDecision(
      facts({
        sessions: [
          {
            name: "prd-t",
            pid: 11,
            heartbeats: [idle(), idle({ agent: "a1", running: { x: { tool: "Bash", at: ago(40) } } })],
          },
        ],
      }),
    );
    expect(running.kind).toBe("wait");
    expect(running.why).toMatch(/prd-t is running a call \(Bash\)/);
    const recent = finishDecision(
      facts({ sessions: [{ name: "prd-t", pid: 11, heartbeats: [idle({ lastEnd: ago(5) })] }] }),
    );
    expect(recent.kind).toBe("wait");
    expect(recent.why).toMatch(/last event was 5 min ago/);
  });

  it("waits on a session its service restarted, not heard from since, for three hours (RISA-5882)", () => {
    const s = { name: "prd-t", pid: 12, runs: "job.11:12", heartbeats: [] };
    const restarted = (/** @type {number} */ min) =>
      finishDecision(facts({ sessions: [{ ...s, unheard: Date.parse(ago(min)) }] }));
    expect(restarted(179)).toMatchObject({
      kind: "wait",
      why: expect.stringContaining("prd-t was restarted (pid 12)"),
    });
    // Not for good: it is told of once, and nothing of it is ended (RISA-5991).
    expect(restarted(181)).toMatchObject({
      kind: "report",
      key: reportKey("t", ["no-heartbeat"], "tip1"),
      why: expect.stringMatching(/prd-t \(pid 12\) was restarted .*over 3 hours ago/),
    });
    expect(finishDecision(facts({ sessions: [s] }))?.kind).toBe("report");
  });

  it("waits on a landing journal", () => {
    const d = finishDecision(facts({ journal: { branch: "prd/t", step: "merge" } }));
    expect(d.kind).toBe("wait");
    expect(d.why).toMatch(/land --resume prd\/t/);
  });

  it("acts on idle recorded sessions and a docs tail, ending both, then rm", () => {
    const d = finishDecision(
      facts({
        sessions: [
          { name: "prd-t", pid: 11, runs: "11.11:11", heartbeats: [idle()] },
          { name: "other", pid: 12, runs: "job.12:13", heartbeats: [idle()] },
        ],
      }),
    );
    const judged = ["prd-t:11.11:11", "other:job.12:13"];
    expect(d).toMatchObject({ kind: "act", end: ["prd-t", "other"], judged, rm: true });
  });

  it("reports a code tail once per tip", () => {
    const d = finishDecision(facts({ tail: "code" }));
    expect(d.kind).toBe("report");
    expect(d.key).toBe(reportKey("t", ["code"], "tip1"));
    expect(d.why).toMatch(/prd\/t has 1 commit past its last landing that aren't Markdown only/);
    expect(finishDecision(facts({ tail: "code", reported: [d.key] }))).toBeNull();
    const next = finishDecision(facts({ tail: "code", tip: "tip2", reported: [d.key] }));
    expect(next.kind).toBe("report");
    expect(next.key).not.toBe(d.key);
  });

  it.each([
    ["a dirty worktree", { worktree: { name: "t", dir: "/r/.loops/t", dirty: true } }, /uncommitted/],
    ["a slice worktree left", { sliceWorktrees: ["t-2"] }, /slice worktrees t-2 are left/],
    ["an unrecorded claude in the worktree", { unrecorded: [77] }, /no session record names .*pid 77/],
    [
      "a recorded live session with no heartbeat record",
      { sessions: [{ name: "prd-t", pid: 11, heartbeats: [] }] },
      /prd-t \(pid 11\) is live with no heartbeat record/,
    ],
  ])("reports %s, ending no session", (_, over, why) => {
    const d = finishDecision(facts(over));
    expect(d.kind).toBe("report");
    expect(d.why).toMatch(why);
    expect(d).not.toHaveProperty("end");
  });

  it("reports a landed topic with no worktree whose row isn't done, naming the prd set line, never act", () => {
    const d = finishDecision(facts({ worktree: null, slot: null, sessions: [] }));
    expect(d.kind).toBe("report");
    expect(d.reasons.map((r) => r.line)).toEqual(["pnpm backlog prd set t flags=done"]);
  });

  it("reports a slot left with no worktree", () => {
    const d = finishDecision(facts({ worktree: null, sessions: [], row: { topic: "t", flags: ["done"] } }));
    expect(d.kind).toBe("report");
    expect(d.reasons.map((r) => r.reason)).toEqual(["slot"]);
  });

  it("keeps a landed topic on hold, its worktree and sessions with it, until the hold is lifted (RISA-6159)", () => {
    const held = { row: { topic: "t", flags: ["builder", "hold"] } };
    const d = finishDecision(facts(held));
    expect([d.kind, d.why]).toEqual(["wait", expect.stringContaining("on hold")]);
    // Nor is one with its worktree gone reported for a row that isn't done.
    expect(finishDecision(facts({ ...held, worktree: null, slot: null })).kind).toBe("wait");
    expect(finishDecision(facts({ row: { topic: "t", flags: ["builder"] } })).kind).toBe("act");
  });

  it("leaves a standing topic running", () => {
    expect(finishDecision(facts({ row: { topic: "t", flags: ["standing"] } })).kind).toBe("running");
  });

  it("waits while the registry can't be read", () => {
    expect(finishDecision(facts({ row: null, registryError: "boom" })).kind).toBe("wait");
  });
});

// RISA-1248: the plan's _Status_ named each slice with its title, so no row read as a slice.
describe("journalFacts", () => {
  it("names the step of the record for the branch, and the error of a down hub", () => {
    const store = (list) => () => ({ list });
    expect(
      journalFacts(
        "prd/t",
        store(() => [
          { branch: "prd/x", step: "a" },
          { branch: "prd/t", step: "merge" },
        ]),
      ),
    ).toEqual({ journal: { branch: "prd/t", step: "merge" } });
    expect(
      journalFacts(
        "prd/t",
        store(() => []),
      ),
    ).toEqual({ journal: null });
    const down = journalFacts(
      "prd/t",
      store(() => {
        throw new JournalDown("the hub is down");
      }),
    );
    expect(down).toEqual({ journal: null, journalError: "the hub is down" });
    const thrown = journalFacts("prd/t", () => {
      throw new JournalDown("the config can't be read");
    });
    expect(thrown).toEqual({ journal: null, journalError: "the config can't be read" });
    const d = finishDecision(facts({ ...down, tail: "merged", slicesLeft: [], itemsLeft: [] }));
    expect(d.kind).toBe("wait");
    expect(d.waits.join()).toContain("the hub is down");
  });
});

describe("oursIn", () => {
  it("names the claudes in the worktree and under it, never one elsewhere or a non-claude", () => {
    const table = new Map([
      [1, { ppid: 0, args: "/usr/bin/claude --model x" }],
      [2, { ppid: 0, args: "claude" }],
      [3, { ppid: 0, args: "claude" }],
      [4, { ppid: 0, args: "/bin/zsh" }],
      [5, { ppid: 0, args: "claude" }],
    ]);
    const cwds = { 1: "/r/.loops/t", 2: "/r/.loops/t/web", 3: "/r/.loops/t-2", 4: "/r/.loops/t", 5: null };
    expect(
      oursIn("/r/.loops/t", { table, read: (pids) => new Map(pids.map((p) => [p, cwds[p]])), env: {} }).live,
    ).toEqual([1, 2]);
  });
});

describe("landedWithCode", () => {
  let repo;
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (file, msg) => {
    writeFileSync(join(repo, file), `${msg}\n`);
    git("add", file);
    git("commit", "-q", "-m", msg);
  };
  beforeAll(() => {
    repo = realpathSync(tempDir("finish-landed-"));
    execFileSync("git", ["init", "-q", "-b", "dev", repo]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    commit("README.md", "init");
    for (const [t, tail] of [
      ["code", "tail.mjs"],
      ["docs", "tail.md"],
    ]) {
      git("checkout", "-q", "-b", `prd/${t}`, "dev");
      commit(`${t}.txt`, `feat(${t}): work`);
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", `feat(${t}): land`, `prd/${t}`);
      git("checkout", "-q", `prd/${t}`);
      commit(tail, `${t}: past the landing`);
      git("checkout", "-q", "dev");
    }
    git("checkout", "-q", "-b", "prd/never", "dev");
    commit("never.mjs", "never landed");
    git("checkout", "-q", "dev");
  });
  afterAll(() => removeTemp(repo));

  it("names a topic landed with code past it, not one with only Markdown, nor one never landed", () => {
    const out = landedWithCode(repo, ["code", "docs", "never", "none"], "dev");
    expect(Object.keys(out)).toEqual(["code"]);
    expect(out.code.sha).toBe(git("rev-parse", "dev~1"));
  });

  // RISA-3097: status-trim moved slices 3 and 4's rows to the history (its old tables
  // still say 'not started'), so the live table's top row (1) left their headings unlisted.
  it("reads a slice a landing brought the trunk as done, whatever the live table lacks", () => {
    git("checkout", "-q", "-b", "prd/hist", "dev");
    writeFileSync(
      join(repo, "hist-history.md"),
      "| Slice | State |\n| 3 | not started |\n| 4 | not started |\n",
    );
    git("add", "hist-history.md");
    git("commit", "-q", "-m", "docs(hist): status-trim");
    for (const n of [3, 4]) {
      git("checkout", "-q", "-b", `slice/hist/${n}`, "prd/hist");
      commit(`s${n}.mjs`, `feat(hist): work (slice ${n}, RISA-9)`);
      git("checkout", "-q", "prd/hist");
      git("merge", "-q", "--no-ff", "-m", `feat(hist): work (slice ${n}, RISA-9)`, `slice/hist/${n}`);
    }
    git("checkout", "-q", "dev");
    git("merge", "-q", "--no-ff", "-m", "feat(hist): land", "prd/hist");
    const plan = (rows, top = 4) =>
      `# Plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n\n` +
      Array.from({ length: top }, (_, i) => `## Slice ${i + 1}: S${i + 1}\n\nBody.\n`).join("\n");
    const landed = "| 1 | 1 | landed | a |";
    expect(slicesLeft(plan(landed))).toEqual(["2", "3", "4"]);
    expect(planLeft(repo, "prd/hist", "dev", plan(landed))).toEqual(["2"]);
    expect(planLeft(repo, "prd/hist", "dev", plan(`${landed}\n| 2 | 2 | landed | b |`))).toEqual([]);
    // A slice listed and never merged still blocks.
    expect(planLeft(repo, "prd/hist", "dev", plan(`${landed}\n| 2 | 2 | not started | |`))).toEqual(["2"]);

    // Slice 5 merged, a redo reverted it (slice-git.ts revertMerges), and a wave landed
    // before its rerun merged: still left; the rerun's merge, landed, finishes it.
    const five = `${landed}\n| 2 | 2 | landed | b |\n| 5 | 3 | running | |`;
    const slice5 = (msg) => {
      git("checkout", "-q", "-B", "slice/hist/5", "prd/hist");
      commit("s5.mjs", msg);
      git("checkout", "-q", "prd/hist");
      git("merge", "-q", "--no-ff", "-m", `feat(hist): five (slice 5, RISA-9)`, "slice/hist/5");
    };
    const land = () => {
      git("checkout", "-q", "dev");
      git("merge", "-q", "--no-ff", "-m", "feat(hist): land", "prd/hist");
    };
    git("checkout", "-q", "prd/hist");
    slice5("feat(hist): five (slice 5, RISA-9)");
    commit("s5.mjs", "revert(hist): slice 5 reruns on opus");
    land();
    expect(planLeft(repo, "prd/hist", "dev", plan(five, 5))).toEqual(["5"]);
    git("checkout", "-q", "prd/hist");
    slice5("feat(hist): five again (slice 5, RISA-9)");
    land();
    expect(planLeft(repo, "prd/hist", "dev", plan(five, 5))).toEqual([]);
  });
});

describe("landedWithCode on a git that fails", () => {
  it("leaves a finish: line and gives no topics", () => {
    const dir = tempDir("finish-nogit-");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(landedWithCode(dir, ["code"], "dev")).toEqual({});
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("finish: couldn't read the landed topics with code"),
      );
    } finally {
      error.mockRestore();
      removeTemp(dir);
    }
  });
});
