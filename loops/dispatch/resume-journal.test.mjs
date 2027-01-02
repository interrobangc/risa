// The resume tick's landing journals (step-resume.ts, landing-queue-3 slice 6): read through
// the journal store, each record handed to the decision as live or dead by its pid, and a journal
// that can't be read (JournalDown) holding every claimed session, none ended or reopened. The
// store is injected; every session, pid and branch here is made up.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resumePrep } from "./step-calls-fixture.ts";
import { JournalDown } from "../landing/journal-store.ts";
import { markStalled } from "../usage/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const claim = (pid) => ({ at: NOW - 10 * MIN, since: NOW - 60 * MIN, pid, error: "rate_limit" });

/** A tick with prd-b live (pid 43) and prd-c ended, both claimed; the process table holds PIDS. FACTS: more of them. */
function tick({ journal, pids, stalled = [], resets = NOW - MIN, facts = {} }) {
  const dir = testTempDir("risa-resume-journal-");
  const state = join(dir, "state.json");
  writeFileSync(state, JSON.stringify({ resume: { claimed: { "prd-b": claim(43), "prd-c": claim(44) } } }));
  for (const s of stalled)
    markStalled(dir, s, { error: "limited", resetsAt: resets, pid: 45, now: NOW - 30 * MIN });
  const record = (name, pid, live) => ({
    name,
    live,
    record: { kind: "prd", topic: name.slice(4), managed: true, pid, started: iso(NOW - 120 * MIN) },
  });
  const g = {
    facts: {
      now: NOW,
      worktrees: [
        { name: "b", branch: "prd/b" },
        { name: "c", branch: "prd/c" },
        { name: "d", branch: "prd/d" },
      ],
      rows: [],
      sessions: [],
      ownKinds: {},
      paused: false,
      ...facts,
    },
    records: [record("prd-b", 43, true), record("prd-c", 44, false), record("prd-d", 45, true)],
    processes: () => new Map(pids.map((pid) => [pid, { ppid: 1, args: "node" }])),
  };
  /** @type {string[]} */
  const lines = [];
  const r = resumePrep(
    /** @type {any} */ ({ state, usage: dir, landing: join(dir, "landing") }),
    /** @type {any} */ (g),
    /** @type {any} */ ({ state: "normal", why: "" }),
    { dryRun: true, env: process.env, out: (l) => void lines.push(l), journal },
  );
  return { d: r?.decision, lines };
}

const journalFor = (pid) => ({
  list: () => [{ branch: "prd/b", pid, step: "merge", started: iso(NOW - 5 * MIN) }],
});

describe("the resume tick's landing journals", () => {
  it("a journal whose pid is dead holds its session and is reported as dead", () => {
    const { d } = tick({ journal: journalFor(77), pids: [43] });
    expect(d.waits.map((w) => w.session)).toContain("prd-b");
    expect(d.reports.map((r) => [r.session, r.journal.branch])).toEqual([["prd-b", "prd/b"]]);
    expect(d.acts.some((a) => a.session === "prd-b")).toBe(false);
  });

  it("a journal whose pid runs holds its session with no report", () => {
    const { d } = tick({ journal: journalFor(77), pids: [43, 77] });
    expect(d.waits.map((w) => w.session)).toContain("prd-b");
    expect(d.reports).toEqual([]);
    expect(d.acts.some((a) => a.session === "prd-b")).toBe(false);
  });

  it("a journal that can't be read holds every claimed session, none ended or reopened, and says so", () => {
    const journal = {
      list: () => {
        throw new JournalDown("the hub refused journal.list (test)");
      },
    };
    const { d, lines } = tick({ journal, pids: [43, 45], stalled: ["prd-d"] });
    expect(d.claim.map((c) => c.session)).toEqual(["prd-d"]);
    expect(d.acts).toEqual([]);
    expect(d.waits.map((w) => w.session).sort()).toEqual(["prd-b", "prd-c", "prd-d"]);
    expect(lines.filter((l) => l.includes("the hub refused journal.list (test)"))).toHaveLength(1);
  });
});

describe("the resume of a session whose role the machine's setting moved (RISA-4383)", () => {
  it("doesn't wait for the old program's reset, unless its topic's row still names that program", () => {
    const claimed = (/** @type {object} */ facts) => {
      const at = { pids: [43, 45], stalled: ["prd-d"], resets: NOW + 60 * MIN };
      const { d } = tick({ ...at, journal: { list: () => [] }, facts });
      return d.claim.map((c) => c.session);
    };
    const moved = { sessions: [{ name: "prd-d", live: true, moved: true }], ownKinds: { prd: "codex" } };
    const ownDrains = { codex: { state: "normal", why: "" } };
    expect(claimed({ ...moved, ownDrains })).toEqual(["prd-d"]);
    expect(claimed({ ...moved, ownDrains: { codex: { state: "limited", why: "" } } })).toEqual([]);
    expect(claimed({ ...moved, ownDrains, ownTopics: { "prd-d": null } })).toEqual([]);
    expect(claimed({ ownDrains })).toEqual([]);
  });
});
