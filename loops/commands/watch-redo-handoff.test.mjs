// A redo's hand-off reads `handoff` (RISA-3316): a headless slice handed off, was redone and
// handed off again. The --wait that raised the second one wrote to /dev/null (the redo's own
// chained `risa watch --wait`), so every later reading must still show it until `--handoff`
// reads it; the first hand-off's raise must not hide it either, nor a plan row that still says
// merged from the first (RISA-3537; the command on a throwaway .loops and git repo).
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gitInit } from "../test-support/git-init.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { handoffPath } from "../build/handoff.ts";
import { decide, hasAction } from "../build/watch-decision.ts";
import { settingsFrom } from "../build/watch-settings.ts";
import { nextState, stateAfterRead } from "../build/watch-state.ts";
import { recordRedo, rerunDuePath } from "../build/redo-log.ts";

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
    // Every later reading still shows it, the session live or ended; a raise doesn't count it twice.
    for (const w of [slice(REDO), ended(REDO)]) {
      const later = read(w, raised);
      expect(later.workers[0]).toMatchObject({ action: "handoff", handoffAt: REDO.at });
      expect(hasAction(later)).toBe(false);
      // Read with --handoff: done.
      expect(read(w, stateAfterRead(raised, "4", REDO.at)).workers[0].action).toBe("none");
    }
  });
});

describe("a --wait and a raised, unread hand-off (RISA-3352, RISA-3316)", () => {
  it("wakes a wait running when another raised it and one started after, until --handoff reads it", () => {
    const firstRead = stateAfterRead(null, "4", FIRST.at);
    // A --wait running before the redo: nothing to act on yet.
    expect(hasAction(read(slice(FIRST), firstRead), true)).toBe(false);
    // Another --wait (a redo's chained one, its output gone) raises the re-hand-off first.
    const raised = nextState(firstRead, read(slice(REDO), firstRead), NOW, null, { raise: true });
    for (const w of [slice(REDO), ended(REDO)]) {
      const later = read(w, raised);
      // The running wait wakes on it, and a wait started now returns at once: one test, as a
      // wait reads the same state whenever it started.
      expect(hasAction(later, true)).toBe(true);
      // A raise's own test doesn't count it: no reading raises it twice.
      expect(hasAction(later)).toBe(false);
      expect(nextState(raised, later, NOW, null, { raise: true }).handoffs).toEqual(raised.handoffs);
      // Read with --handoff: no wait wakes on it again.
      expect(hasAction(read(w, stateAfterRead(raised, "4", REDO.at)), true)).toBe(false);
    }
  });
});

describe("a merged slice's fix round (RISA-3537)", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));

  it("its new hand-off reads handoff until its head is merged, though its row says merged", () => {
    const root = realpathSync(testTempDir("watch-redo-"));
    const main = join(root, "main");
    const loops = join(main, ".loops");
    const sessions = join(loops, ".sessions");
    const tree = join(loops, "T-4");
    mkdirSync(sessions, { recursive: true });
    gitInit(["-q", "-b", "prd/T", tree]);
    const git = (/** @type {string[]} */ ...args) => {
      const r = runGroup(
        "git",
        ["-C", tree, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
        { encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return String(r.stdout).trim();
    };
    const commit = (/** @type {string} */ m) => {
      git("commit", "-q", "--allow-empty", "-m", m);
      return git("rev-parse", "HEAD");
    };
    /** Merges the slice's branch into prd/T, as its orchestrator does. */
    const mergeSlice = () => {
      git("checkout", "-q", "prd/T");
      git("merge", "-q", "--no-ff", "-m", "feat(T): merge slice 4", "slice/T/4");
      git("checkout", "-q", "slice/T/4");
    };
    const handOff = (/** @type {string} */ when, /** @type {string} */ head) => {
      const file = handoffPath(main, "T", 4);
      mkdirSync(dirname(file), { recursive: true });
      const text = "Hand-off: slice 4\n\nbuilt";
      writeFileSync(file, JSON.stringify({ at: when, head, final: true, text }));
    };
    const env = {
      ...process.env,
      RISA_SESSIONS_DIR: sessions,
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_WATCH_DIR: join(root, "watch"),
      RISA_LEASE_ROOT: join(root, "lease"),
      RISA_BROWSER_LEASES: "",
      RISA_RUN_LOG: join(root, "none.jsonl"),
      RISA_CHECK_LOG: join(root, "none.log"),
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_WATCH_POLL: "1",
      RISA_WATCH_WAKE: "off",
    };
    const watch = (/** @type {string[]} */ ...args) =>
      runGroup("node", [join(HERE, "watch-front.ts"), "T", ...args], { encoding: "utf8", env });
    const reading = (/** @type {string[]} */ ...args) => {
      const r = watch("--json", ...args);
      expect(r.status).toBe(0);
      return JSON.parse(String(r.stdout)).workers[0];
    };

    // A live headless slice, its first hand-off read and merged, its row set to merged.
    writeFileSync(
      join(sessions, "slice-T-4.json"),
      JSON.stringify({
        pid: process.pid,
        started: new Date().toISOString(),
        kind: "slice",
        topic: "T",
        headless: "true",
        sessionId: "s1",
      }),
    );
    mkdirSync(join(loops, "T", "plans"), { recursive: true });
    writeFileSync(
      join(loops, "T", "plans", "T-plan.md"),
      "# Plan\n\n## Status\n\n| Slice | Wave | State | Commit |\n| --- | --- | --- | --- |\n| 4 | 1 | merged | abc1234 |\n",
    );
    commit("chore(T): base");
    git("checkout", "-q", "-b", "slice/T/4");
    handOff("2026-12-07T10:00:00.000Z", commit("feat(T): the slice's change"));
    expect(watch("--handoff", "4").status).toBe(0);
    mergeSlice();
    expect(reading()).toMatchObject({ state: "ok", action: "none" });

    // Restarted for a blocker, it hands off a new, unmerged head: --wait raises it, read by no one.
    handOff("2026-12-07T11:00:00.000Z", commit("fix(T): the blocker"));
    expect(reading()).toMatchObject({ action: "handoff" });
    expect(reading("--wait", "--timeout", "30")).toMatchObject({ action: "handoff" });
    expect(reading()).toMatchObject({ action: "handoff", raisedUnread: true });
    // A --wait started while it is unread returns at once (RISA-3316).
    expect(watch("--wait", "--timeout", "0").status).toBe(0);
    // Merged: nothing left to read.
    mergeSlice();
    expect(reading()).toMatchObject({ action: "none" });
  });
});

describe("a due rerun at --handoff (RISA-3285)", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));

  it("names the redo for a slice whose check failed twice, whatever its hand-off says, until the rerun is recorded", async () => {
    const root = realpathSync(testTempDir("watch-due-"));
    const main = join(root, "main");
    const sessions = join(main, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    const env = { ...process.env, RISA_SESSIONS_DIR: sessions, RISA_WATCH_DIR: join(root, "watch") };
    const file = handoffPath(main, "T", 4);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ at: at(5), head: "c".repeat(40), final: true, text: "Hand-off: slice 4\n\nbuilt" }),
    );
    const due = rerunDuePath(main, "T", 4, env);
    mkdirSync(dirname(due), { recursive: true });
    writeFileSync(due, "2026-12-08T10:00:00Z\n2026-12-08T11:00:00Z\n");
    const said = () => {
      const r = runGroup("node", [join(HERE, "watch-front.ts"), "T", "--handoff", "4"], {
        encoding: "utf8",
        env,
      });
      expect(r.status).toBe(0);
      return String(r.stdout);
    };
    expect(said()).toMatch(
      /the check failed twice \(2026-12-08T10:00:00Z, 2026-12-08T11:00:00Z\): run .* slice T 4 --redo check-failed-twice/,
    );
    await recordRedo(main, "T", 4, "check-failed-twice", { env, rows: [] });
    expect(said()).not.toContain("--redo");
  });
});
