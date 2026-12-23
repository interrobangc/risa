// A lost hand-off (RISA-2557): fixes-nit's slice 62 passed its check, wrote its hand-off
// behind a one-line preamble (the installed hook then took only a first line `Hand-off:
// slice <n>` as final, RISA-2464), so its file read not final, and its session ended; the
// watch showed nothing to act on for 13 h. A slice whose HEAD has a passing check record,
// no final hand-off of it and no live session reads `handoff-missing` with a restart; a
// live one reads as before. On a throwaway .loops and git repo (no real worktree or session).
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gitInit } from "./test-support/git-init.mjs";
import { handoffPath } from "./build/handoff.ts";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";
import { decide } from "./build/watch-decision.ts";
import { watchFacts } from "./build/watch-facts.ts";
import { settingsFrom } from "./build/watch-settings.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A .loops with slice T-3 on slice/T/3, one commit past prd/T (none with COMMIT false), and its ended headless record. */
function fixture({ commit = true } = {}) {
  const root = realpathSync(testTempDir("watch-lost-"));
  const main = join(root, "main");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const tree = join(main, ".loops", "T-3");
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
  git("commit", "-q", "--allow-empty", "-m", "chore(T): base");
  git("checkout", "-q", "-b", "slice/T/3");
  if (commit) git("commit", "-q", "--allow-empty", "-m", "fix(T): the slice's change");
  const head = git("rev-parse", "HEAD");
  const gitDir = git("rev-parse", "--absolute-git-dir");
  const checked = (/** @type {string} */ sha) =>
    writeFileSync(join(gitDir, "sample-checked"), `${sha} quick prd/T slice hand-off\n`);
  writeFileSync(
    join(sessions, "slice-T-3.json"),
    JSON.stringify({
      kind: "slice",
      topic: "T",
      headless: "true",
      pid: 999_999,
      started: "2026-12-07T02:46:21.000Z",
      ended: "2026-12-07T02:48:00.000Z",
    }),
  );
  const handOff = (/** @type {boolean} */ final) => {
    const file = handoffPath(main, "T", 3);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ at: "2026-12-07T02:47:38.000Z", head, final, text: "Checked.\n\nHand-off: slice 3" }),
    );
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
    RISA_WATCH_WAKE: "off",
    RISA_WATCH_POLL: "1",
  };
  const watch = () => {
    const r = runGroup("node", [join(HERE, "commands", "watch-front.ts"), "T", "--json"], {
      encoding: "utf8",
      env,
    });
    if (r.status !== 0) throw new Error(`watch: ${r.stderr}`);
    return JSON.parse(String(r.stdout)).workers;
  };
  /** `watch --wait`: its exit status and, on 0, its workers. */
  const wait = () => {
    const r = runGroup(
      "node",
      [join(HERE, "commands", "watch-front.ts"), "T", "--wait", "--json", "--timeout", "3"],
      {
        encoding: "utf8",
        env,
      },
    );
    return { status: r.status, workers: r.status === 0 ? JSON.parse(String(r.stdout)).workers : null };
  };
  /** `watch --handoff 3`: its exit status. */
  const readIt = () =>
    runGroup("node", [join(HERE, "commands", "watch-front.ts"), "T", "--handoff", "3"], {
      encoding: "utf8",
      env,
    }).status;
  return { git, head, checked, handOff, watch, wait, readIt };
}

describe("a lost hand-off (RISA-2557)", () => {
  it("a passing check on HEAD, a hand-off not final and the session gone read handoff-missing with a restart", () => {
    const { head, checked, handOff, watch } = fixture();
    checked(head);
    handOff(false);
    const [w] = watch();
    expect(w).toMatchObject({ name: "T-3", state: "handoff-missing", action: "restart" });
    expect(w.reason).toContain("slice T 3 --restart");
  });

  // RISA-2752, RISA-2417: an ended headless slice with no hand-off read stopped, action none,
  // and --wait sat out its whole timeout.
  it("an ended headless slice with no hand-off and no check wakes --wait with a restart, with or without a commit", () => {
    for (const commit of [false, true]) {
      const r = fixture({ commit }).wait();
      expect(r.status).toBe(0);
      expect(r.workers[0]).toMatchObject({ name: "T-3", state: "handoff-missing", action: "restart" });
    }
  });

  it("an ended headless slice that handed off wakes --wait until --handoff reads it, then nothing", () => {
    const { handOff, wait, readIt } = fixture();
    handOff(true);
    for (let i = 0; i < 2; i++) {
      const r = wait();
      expect(r.status).toBe(0);
      expect(r.workers[0]).toMatchObject({ name: "T-3", action: "handoff" });
    }
    expect(readIt()).toBe(0);
    expect(wait().status).toBe(75);
  });

  const fact = {
    name: "T-3",
    dir: "/nowhere",
    branch: "slice/T/3",
    agents: [
      {
        agent: null,
        session: "slice-T-3",
        firstAt: "2026-12-07T02:46:30.000Z",
        lastActivityAt: "2026-12-07T02:47:36.000Z",
        stoppedAt: "2026-12-07T02:47:38.000Z",
        running: [],
      },
    ],
    headless: { name: "slice-T-3", live: true, ended: null },
    unknown: false,
    stopped: false,
    lastActivityAt: "2026-12-07T02:47:36.000Z",
    lastProgressAt: "2026-12-07T02:47:00.000Z",
    running: [],
    leases: [],
    changes: [],
  };
  const checks = { 3: { head: "abc1234", checked: "abc1234" } };

  it("with its session live it reads as before", () => {
    const run = (/** @type {any} */ headless) => {
      const { workers } = watchFacts({
        topic: "T",
        facts: /** @type {any} */ ([{ ...fact, headless }]),
        plan: {},
        asks: [],
        checks,
      });
      return decide({
        now: Date.parse("2026-12-07T02:50:00.000Z"),
        workers,
        orchestrator: null,
        marks: {},
        usual: null,
        settings: settingsFrom({}),
      }).workers[0];
    };
    expect(run(fact.headless)).toMatchObject({ state: "ok", action: "none" });
    expect(run({ ...fact.headless, live: false })).toMatchObject({
      state: "handoff-missing",
      action: "restart",
    });
  });

  // RISA-2778: the slice respawned `--continue` as an in-session agent over its dead record.
  it("its session gone and a working in-session agent: not handoff-missing; its final hand-off of HEAD is raised", () => {
    const agent = {
      agent: "a1",
      session: "prd-T",
      firstAt: "2026-12-07T02:48:30.000Z",
      lastActivityAt: "2026-12-07T02:49:30.000Z",
      stoppedAt: null,
      running: [],
    };
    const read = (/** @type {any} */ handoffs) => {
      const { workers } = watchFacts({
        topic: "T",
        facts: /** @type {any} */ ([
          {
            ...fact,
            agents: [...fact.agents, agent],
            headless: { ...fact.headless, live: false },
            lastActivityAt: agent.lastActivityAt,
          },
        ]),
        plan: {},
        asks: [],
        checks,
        handoffs,
      });
      return decide({
        now: Date.parse("2026-12-07T02:50:00.000Z"),
        workers,
        orchestrator: null,
        marks: {},
        usual: null,
        settings: settingsFrom({}),
      }).workers[0];
    };
    expect(read({})).toMatchObject({ state: "ok", action: "none" });
    const final = { at: "2026-12-07T02:49:40.000Z", head: "abc1234", final: true, text: "Hand-off: slice 3" };
    expect(read({ 3: final })).toMatchObject({ action: "handoff" });
  });
});
