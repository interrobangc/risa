// The watchdog retires reports the state has moved past (RISA-1502): attention/tidy.ts
// supersededLanding, and dispatch/watchdog-notices.ts retireReports (the asks tidy with the trunk check)
// over a temp asks folder and a fixture git repo. Fictional topics and commits.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, getAsk } from "../attention/door.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import { supersededLanding } from "../attention/tidy.ts";
import { retireReports } from "./watchdog-notices.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";

const HERE = new URL("..", import.meta.url).pathname;
const T = Date.parse("2026-03-10T12:00:00Z");
const HOUR = 3_600_000;
const CONFIG = { branches: { trunk: "main", prefixes: { prd: "prd/" } } };

/** A main checkout whose origin/main holds one commit and a side branch another. */
function fixture() {
  const main = testTempDir("asks-moved-past-");
  const git = (/** @type {string[]} */ ...args) => {
    const r = runGroup("git", ["-C", main, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const onTrunk = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", onTrunk);
  git("checkout", "-q", "-b", "side");
  git("commit", "-q", "--allow-empty", "-m", "side");
  const offTrunk = git("rev-parse", "HEAD");
  const dir = join(main, ".loops", ".asks");
  mkdirSync(dir, { recursive: true });
  return { main, dir, onTrunk, offTrunk };
}

const landing = (dir, topic, text, hoursAgo, extra = {}) =>
  createAsk(dir, {
    kind: "report",
    topic,
    session: `prd-${topic}`,
    text,
    now: T - hoursAgo * HOUR,
    ...extra,
  });

describe("supersededLanding (RISA-1502)", () => {
  const a = (id, topic, text, hoursAgo, extra = {}) => ({
    id,
    kind: "report",
    topic,
    session: `prd-${topic}`,
    text,
    askedAt: new Date(T - hoursAgo * HOUR).toISOString(),
    ...extra,
  });
  it("a PR-only landing report is superseded by a later landing report on its topic", () => {
    const old = a("a1", "demo", "demo wave 1 landed in main through PR #12.", 3);
    const later = a("a2", "demo", "demo wave 2 landed in main through PR #13.", 1);
    const other = a("a3", "lime", "lime wave 4 landed in main through PR #20.", 0);
    expect(supersededLanding(old, [old, later, other], fromOrchestrator)).toBe(true);
    expect(supersededLanding(later, [old, later, other], fromOrchestrator)).toBe(false);
    expect(supersededLanding(old, [old, other], fromOrchestrator)).toBe(false);
  });
  it("never one naming a commit, a dismissed one, a question or a non-landing report", () => {
    const later = a("a9", "demo", "demo wave 9 landed in main through PR #19.", 0);
    const named = a("a1", "demo", "demo wave 1 landed in main as 1a2b3c4d through PR #12.", 3);
    const done = a("a2", "demo", "demo wave 2 landed in main through PR #13.", 3, { doneAt: "x" });
    const q = a("a3", "demo", "demo wave 3 landed in main through PR #14?", 3, { kind: "question" });
    const other = a("a4", "demo", "demo wave 4 started.", 3);
    for (const x of [named, done, q, other])
      expect(supersededLanding(x, [x, later], fromOrchestrator)).toBe(false);
  });
});

describe("the watchdog's asks tidy (retireReports, RISA-1502)", () => {
  it("retires the reports the state has moved past and nothing else", async () => {
    const { main, dir, onTrunk, offTrunk } = fixture();
    const landedOn = landing(dir, "demo", `demo wave 1 landed in main as ${onTrunk} through PR #11.`, 4);
    const landedOff = landing(dir, "lime", `lime wave 1 landed in main as ${offTrunk} through PR #30.`, 4);
    const prOld = landing(dir, "demo", "demo wave 2 landed in main through PR #12.", 3);
    const prLatest = landing(dir, "demo", "demo wave 3 landed in main through PR #13.", 1);
    const prAlone = landing(dir, "plum", "plum wave 1 landed in main through PR #40.", 3);
    const question = createAsk(dir, {
      kind: "question",
      topic: "demo",
      session: "prd-demo",
      text: "demo wave 2 landed in main through PR #12: land wave 3 now?",
      options: ["yes", "no"],
      now: T - 2 * HOUR,
    });
    const otherReport = createAsk(dir, {
      kind: "report",
      topic: "demo",
      session: "tidy",
      text: `Tidy: worktree ${onTrunk.slice(0, 8)} landed nowhere.`,
      now: T - 2 * HOUR,
    });

    expect(await retireReports(main, {}, { config: CONFIG, now: T })).toBe(2);

    for (const x of [landedOn, prOld]) {
      const now = getAsk(dir, x.id);
      expect(now).toMatchObject({ doneAt: new Date(T).toISOString(), expired: true, landed: true });
      expect(now.text).toBe(x.text);
    }
    for (const x of [landedOff, prLatest, prAlone, question, otherReport])
      expect(getAsk(dir, x.id)).toEqual(x);
    expect(await retireReports(main, {}, { config: CONFIG, now: T })).toBe(0);
  });

  it("the watchdog logs the count it retired each tick", () => {
    const { main, dir, onTrunk } = fixture();
    const bin = join(main, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "docker"), 0o755);
    writeFileSync(join(main, "clock"), String(T / 1000));
    const r1 = landing(dir, "demo", `demo wave 1 landed in main as ${onTrunk} through PR #11.`, 2);
    const r2 = landing(dir, "demo", "demo wave 2 landed in main through PR #12.", 1);
    landing(dir, "demo", "demo wave 3 landed in main through PR #13.", 0);
    const loops = join(main, ".loops");
    const r = runGroup(process.execPath, [join(HERE, "dispatch", "watchdog.ts"), "--main", main], {
      encoding: "utf8",
      limit: 60,
      env: toolChildEnv({
        // Its trunk is main, as the reports' text says.
        RISA_CONFIG: SAMPLE_CONFIG,
        HOME: main,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        RISA_STATE_TENDER: "off",
        RISA_COURIER: "off",
        RISA_RECOVER_BIN: "/usr/bin/false",
        RISA_CLOCK_FILE: join(main, "clock"),
        RISA_BOOT_TIME: String(T / 1000 - 300),
        RISA_FREE_GB: "50",
        RISA_SESSIONS_DIR: join(loops, ".sessions"),
        RISA_USAGE_DIR: join(loops, ".usage"),
        RISA_LEASE_ROOT: join(loops, ".lease"),
        RISA_LANDING_DIR: join(loops, ".landing"),
      }),
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("asks: 2 reports retired");
    for (const x of [r1, r2]) expect(getAsk(dir, x.id)).toMatchObject({ expired: true, landed: true });
  });
});
