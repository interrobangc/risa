// A job someone must hear of, both sides real (job-lost.ts, RISA-4773): `risa job tick` finds it in a
// temp jobs folder, and the report is in a temp asks folder, the signal in the run log. No session.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readRecord } from "../jobs/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { jobsIn, tickNow, writeRecord } from "../test-support/job-record.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { jobKey } from "./job-lost.ts";
import { lostNext } from "./lost-next.ts";
import { readRunLog } from "../landing/run-log.ts";

/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {string} */ let runLog;
/** @type {Record<string, string | undefined>} */ let env;

const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));
const signals = () => (existsSync(runLog) ? readRunLog(runLog).filter((e) => e.kind === "signal") : []);
const tick = () => tickNow(env, main);
/** Writes a job whose runner and command are gone, FIELDS over it. */
const gone = (/** @type {string} */ id, /** @type {object} */ fields = {}) => {
  writeRecord(dir, {
    id,
    kind: "command",
    label: "sort pebbles 41",
    owner: "main",
    cmd: ["sleep", "30"],
    cwd: main,
    state: "running",
    started: new Date(Date.now() - 1000).toISOString(),
    runnerPid: 999999,
    runnerCmd: null,
    pid: 999998,
    ...fields,
  });
  writeFileSync(join(dir, `${id}.log`), "sorting\n");
};

beforeEach(() => {
  const root = realpathSync(testTempDir("risa-job-lost-"));
  main = join(root, "lonely");
  dir = join(root, "jobs");
  asks = join(root, "asks");
  runLog = join(root, "run-log.jsonl");
  const stubs = join(root, "bin");
  for (const d of [main, dir, asks, stubs]) mkdirSync(d);
  for (const name of ["osascript", "notify-send"])
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  runGroup("git", ["init", "-q", "-b", "main"], { cwd: main });
  // A fictional project with no backlog session, so a signal can't reach its target.
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name: "lonely" }));
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: main }] }));
  env = {
    ...process.env,
    HOME: join(root, "home"),
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: asks,
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_SIGNAL: "",
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: machine,
    RISA_MACHINE_NAME: "mac-a",
    RISA_INBOX_STORE: join(root, "clones"),
    RISA_MESSAGES_DIR: join(root, "box"),
    RISA_RUN_LOG: runLog,
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY"]) delete env[k];
});

describe("a lost job", () => {
  it("is in a report once, with what to do about it, and in one signal", () => {
    gone("lost-1");
    expect(tick()).toMatch(/^job tick: reported lost-1: .*\(signal: refused.*\)\n$/);
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toContain("rerun it (risa job run -- sleep 30)");
    expect(reports()[0]).toContain("risa job show lost-1");
    expect(signals()).toMatchObject([
      { key: "job-lost:sort-pebbles-#", source: "jobs", why: expect.stringContaining("can't be reached") },
    ]);
    expect(readRecord(jobsIn(dir), "lost-1")).toMatchObject({ reported: true });
    expect(tick()).toBe("");
    expect(reports()).toHaveLength(1);
  });

  it("is reported by the next tick when the report couldn't be filed", () => {
    env.RISA_SIGNAL = "off";
    gone("lost-1");
    rmSync(asks, { recursive: true });
    writeFileSync(asks, "not a folder");
    expect(tick()).toMatch(/^job tick: couldn't report lost-1: /);
    expect(readRecord(jobsIn(dir), "lost-1")?.reported).toBeUndefined();
    rmSync(asks);
    mkdirSync(asks);
    expect(tick()).toMatch(/^job tick: reported lost-1: /);
    expect(reports()).toHaveLength(1);
  });

  it("isn't filed twice when the tick was ended before it stamped the job", () => {
    env.RISA_SIGNAL = "off";
    gone("lost-1");
    tick();
    const { reported: _, ...record } = JSON.parse(readFileSync(join(dir, "lost-1.json"), "utf8"));
    writeRecord(dir, record);
    expect(tick()).toMatch(/^job tick: reported lost-1: /);
    expect(reports()).toHaveLength(1);
  });

  it("sends no signal when the machine started since", () => {
    gone("lost-1", { started: "2026-01-02T03:04:05Z" });
    expect(tick()).toMatch(/^job tick: reported lost-1: [^(]*\(not --rearm\)\n$/);
    expect(reports()).toHaveLength(1);
    expect(signals()).toEqual([]);
  });
});

it("a job whose command couldn't start sends a signal and no report", () => {
  tick(); // writes the cut-off
  const ended = new Date(Date.now() + 1000).toISOString();
  gone("failed-1", { label: "", cmd: ["no-such-gizmo"], state: "failed", ended, exit: 127, pid: null });
  expect(tick()).toMatch(/^job tick: reported failed-1: .*exit 127\) \(signal: refused/);
  expect(signals().map((s) => s.key)).toEqual(["job-failed:no-such-gizmo"]);
  expect(reports()).toEqual([]);
  expect(tick()).toBe("");
});

describe("the words", () => {
  it("lostNext resumes a landing only when it is the command itself, as typed (RISA-4512)", () => {
    expect(lostNext({ cmd: ["risa", "land", "fixes-bug"] })).toBe("risa land --resume");
    expect(lostNext({ cmd: ["node", "x"], shown: ["risa", "land", "fixes-bug"] })).toBe("risa land --resume");
    for (const cmd of [
      ["risa", "check"],
      ["echo", "risa", "land"],
    ])
      expect(lostNext({ cmd })).toBeNull();
    // An agent job's own command can't be run again by hand.
    expect(lostNext({ kind: "agent", cmd: ["node", "x", "run", "j"] })).toBe("rerun it");
  });

  it("jobKey folds two labels differing only in an id to one key, else the command's first word", () => {
    expect(jobKey("failed", { label: "deploy a3f9c2e to widgets" })).toBe(
      jobKey("failed", { label: "deploy 00be11f to widgets" }),
    );
    expect(jobKey("lost", { label: "watch ci 41" })).toBe("job-lost:watch-ci-#");
    expect(jobKey("failed", { label: "", cmd: ["gizmo", "--fast"] })).toBe("job-failed:gizmo");
  });
});
