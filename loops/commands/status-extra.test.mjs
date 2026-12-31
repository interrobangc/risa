// The dispatcher, sessions and asks parts of `pnpm prd status` (status-extra.ts),
// from temporary folders: no real claude, tab, dispatcher or .loops.
import { lastLineHere as lastEntry } from "../dispatch/door.ts";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createAsk, settleAsk } from "../attention/door.ts";
import { ON_HUB } from "../attention/asks-store.ts";
import { jobLabel, plist } from "../fleet/autostart.ts";
import { label } from "../dispatch/dispatcher-service.ts";
import { serviceHost } from "../config/host.ts";
import { serviceLines } from "../jobs/door.ts";
import { codeHash, codeTarget } from "../dispatch.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { createRequest } from "../sessions/request-store.ts";
import { processOf } from "../shared/processes.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import {
  removeTemp,
  runGroup,
  runShort,
  spawnGroup,
  tempDir,
  testTempDir,
} from "../test-support/test-temp.mjs";
import {
  againstUsual,
  boundedTexts,
  dispatcherPart,
  gatherWorkers,
  HUB_PARTS,
  liveSessions,
  PART_BOUND_S,
  PARTS,
  partText,
  prdArgs,
  prdCommands,
  servicesPart,
  SERVICES_HEALTH_MS,
  SHORT_PARTS,
  shortStatus,
  statusParts,
  stuckPart,
  targetOf,
  workersPart,
  whoWaits,
} from "./status-extra.ts";
import { lineWith } from "../test-support/line-with.ts";

const HERE = new URL(".", import.meta.url).pathname;
// The tool's own code hash: a running dispatcher that started on it is current.
const TOOL_HASH = codeHash(join(HERE, "../.."));
const NOW = Date.parse("2026-11-21T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const H = 3600_000;

let root, sessions, asks, empty;
const inheritedJobs = process.env.RISA_JOBS_DIR;
const inheritedBound = process.env.RISA_STATUS_BOUND;
const inheritedWhole = process.env.RISA_STATUS_WHOLE;
// Most of a status child's time is compiling the modules every other one compiles (RISA-4548).
// A run with a cache of its own (CI's, RISA-3997) keeps it.
const compileCache = useCompileCache();
const ownCache = !process.env.NODE_COMPILE_CACHE;
/**
 * A part bound, in seconds, no healthy part meets however slowly a busy machine starts
 * it: a run that hangs ends at its own limit instead (runGroup's, Vitest's). Only the
 * bound's own cases set another (RISA-2021).
 */
const NO_BOUND_S = 600;
const record = (name, fields) => writeFileSync(join(sessions, `${name}.json`), JSON.stringify(fields));

beforeAll(() => {
  root = realpathSync(tempDir("status-extra-"));
  sessions = join(root, "sessions");
  asks = join(root, "asks");
  empty = join(root, "empty");
  for (const d of [sessions, asks, empty]) mkdirSync(d);
  // Every case's jobs folder is the test's own, never the machine's (a `risa job run`
  // exports it, and the CLI's children inherit process.env): a live job watch anywhere on
  // the machine would print its WAITS block into the dispatcher's and the CLI's output
  // (RISA-2047, RISA-2094).
  process.env.RISA_JOBS_DIR = join(root, "jobs");
  mkdirSync(process.env.RISA_JOBS_DIR);
  process.env.RISA_STATUS_BOUND = String(NO_BOUND_S);
  process.env.RISA_STATUS_WHOLE = String(NO_BOUND_S);
  if (ownCache) Object.assign(process.env, compileCache(root));
});
afterAll(() => {
  if (inheritedJobs === undefined) delete process.env.RISA_JOBS_DIR;
  else process.env.RISA_JOBS_DIR = inheritedJobs;
  if (inheritedBound === undefined) delete process.env.RISA_STATUS_BOUND;
  else process.env.RISA_STATUS_BOUND = inheritedBound;
  if (inheritedWhole === undefined) delete process.env.RISA_STATUS_WHOLE;
  else process.env.RISA_STATUS_WHOLE = inheritedWhole;
  if (ownCache) {
    delete process.env.NODE_COMPILE_CACHE;
    delete process.env.NODE_COMPILE_CACHE_PORTABLE;
  }
  removeTemp(root);
});

/** A short CMD's stdout, the test failing when it exits non-zero. */
const stdoutOf = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  const r = runShort(cmd, args, { encoding: "utf8" });
  expect(r.status, String(r.stderr)).toBe(0);
  return String(r.stdout);
};

/**
 * The dispatcher's line opens OUT, its STATE after the name, and the line holds each of WORDS in any order.
 * @param {string} out
 * @param {string} state
 * @param {...string} words
 */
const dispatcherSays = (out, state, ...words) => {
  const [line] = out.split("\n");
  expect(line).toMatch(new RegExp(`^DISPATCHER: ${state}\\b`));
  for (const word of words) expect(line).toContain(word);
};

describe("statusParts", () => {
  it("prints neither heading when there are no sessions and no asks", () => {
    expect(statusParts(empty, join(root, "missing"), { now: NOW })).toBe("");
  });

  it("lists sessions (live or ended, age, run-through, managed) and leaves out ended ones over a day old", () => {
    record("prd-a", { pid: 1, kind: "prd", started: ago(3 * H), auto: true, managed: true });
    record("prd-b", { pid: 2, kind: "prd", started: ago(2 * H), rotating: true });
    record("plan-c", { pid: 3, kind: "plan", started: ago(5 * H), ended: ago(H), exit: 0 });
    record("backlog", { pid: 4, kind: "backlog", started: ago(H) });
    record("hotfix-t", { pid: 5, kind: "hotfix", started: ago(H) });
    // By its role, and marked when it talks to the user itself (RISA-5728).
    const dig = { kind: "backlog", role: "researcher", started: ago(H) };
    record("researcher-dig", { pid: 6, ...dig, interactive: true });
    record("researcher-sift", { pid: 7, ...dig, interactive: false });
    record("old", { pid: 4, started: ago(60 * H), ended: ago(48 * H), exit: 0 });
    const out = statusParts(sessions, asks, { now: NOW, live: (r) => !r.ended });
    expect(out).toContain("SESSIONS");
    expect(out).toMatch(/prd-a +prd +live +3h +run-through +managed +no size yet$/m);
    expect(out).toMatch(/prd-b +prd +live, rotating +2h +asks first +by hand +no size yet$/m);
    expect(out).toMatch(/plan-c +plan +ended +5h +asks first +by hand$/m);
    expect(out).toMatch(/backlog +backlog, interactive +live +1h/);
    expect(out).toMatch(/hotfix-t +hotfix +live +1h/);
    expect(out).toMatch(/researcher-dig +researcher, interactive +live/);
    expect(out).toMatch(/researcher-sift +researcher +live/);
    expect(out).not.toContain("old ");
    expect(out).not.toContain("OPEN ASKS");
  });

  it("shows a live session's size, the soft and hard marks and the keep; a stale record is no size", () => {
    const dir = join(root, "sized", "sessions");
    const context = join(root, "sized", ".context");
    mkdirSync(dir, { recursive: true });
    mkdirSync(context);
    const started = ago(H);
    const sized = (name, pid, size, kind = "prd") => {
      writeFileSync(join(dir, `${name}.json`), JSON.stringify({ pid, started, kind }));
      writeFileSync(join(context, `${name}.json`), JSON.stringify(size));
    };
    sized("prd-small", 11, { pid: 11, size: 90_000 });
    sized("prd-large", 12, { pid: 12, size: 172_400 });
    sized("prd-kept", 13, {
      pid: 13,
      size: 181_000,
      keep: { reason: "landing under way", until: new Date(NOW + H).toISOString() },
    });
    sized("prd-stale", 14, { pid: 99, size: 200_000 });
    sized("prd-huge", 15, { pid: 15, size: 230_000 });
    // A backlog session has no hard limit.
    sized("backlog", 16, { pid: 16, size: 230_000 }, "backlog");
    // A hotfix rotates at no size: only its size shows (RISA-6061).
    sized("hotfix-sign", 17, { pid: 17, size: 900_000 }, "hotfix");
    const out = statusParts(dir, join(root, "missing"), { now: NOW, live: () => true });
    expect(out).toMatch(/prd-small .*by hand +90k$/m);
    expect(out).toMatch(/prd-large .*by hand +172k over soft$/m);
    expect(out).toMatch(/prd-kept .*by hand +181k over soft, kept: landing under way$/m);
    expect(out).toMatch(/prd-huge .*by hand +230k OVER hard$/m);
    expect(out).toMatch(/hotfix-sign .* 900k$/m);
    expect(out).toMatch(/backlog .*by hand +230k over soft$/m);
    expect(out).toMatch(/prd-stale .*by hand +no size yet$/m);
  });

  it("prints the open asks: the count and the oldest with its age", () => {
    createAsk(asks, {
      kind: "question",
      topic: "x",
      text: "Which way?",
      options: ["a", "b"],
      now: NOW - 26 * H,
    });
    createAsk(asks, { kind: "report", topic: "y", text: "Wave landed", now: NOW - 2 * H });
    const out = statusParts(empty, asks, { now: NOW });
    expect(out).not.toContain("SESSIONS");
    expect(out).toMatch(/^OPEN ASKS: 2\b(?=.*pnpm prd asks)(?=.*\b1 question)(?=.*\b1 report)/m);
    expect(out).toMatch(/^oldest: a1\b(?=.*\bx\b)(?=.*\b1d ago)(?=.*Which way\?)/m);
  });

  it("counts the questions awaiting an answer and the defaulted ones apart", () => {
    const dir = join(root, "asks-defaulted");
    const q = (topic, extra) =>
      createAsk(dir, {
        kind: "question",
        topic,
        text: `${topic}?`,
        options: ["a", "b"],
        recommended: "a",
        ...extra,
      });
    q("d", { defaults: true, waitMin: 30, now: NOW - 3 * H });
    q("e", { defaults: true, waitMin: 30, now: NOW - 2 * H });
    q("f", { now: NOW - H });
    settleAsk(dir, "a1", { now: NOW - 2 * H });
    settleAsk(dir, "a2", { now: NOW - H });
    const out = statusParts(empty, dir, { now: NOW });
    expect(out).toMatch(/^OPEN ASKS: 3\b(?=.*\b1 question)(?=.*\b2 decided)/m);
    // The oldest line names the oldest awaiting an answer, not a decided one.
    expect(out).toMatch(/^oldest: a3\b(?=.*\b1h ago)(?=.*f\?)/m);
  });

  // One run of the CLI shows the asks, and what it finds beside the sessions folder: a pending
  // request and a live lease holder.
  it("runs as a CLI from the two folders, with the requests and leases beside the sessions folder", () => {
    const base = join(root, "cli", ".loops");
    const own = join(base, "sessions");
    const lease = join(base, ".lease", "check", "1");
    for (const d of [own, lease]) mkdirSync(d, { recursive: true });
    createRequest(join(base, ".requests"), { name: "beside", now: NOW });
    writeFileSync(
      join(lease, "name"),
      `kind=check\nworktree=topic-3\ncheck=pnpm check (slice)\npid=${process.pid}\nstarted=${Math.floor(Date.now() / 1000)}\n`,
    );
    const r = runGroup("node", [join(HERE, "status-extra.ts")], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_SESSIONS_DIR: own,
        RISA_ASKS_DIR: asks,
        RISA_REQUESTS_DIR: "",
        RISA_LEASE_ROOT: "",
        RISA_BROWSER_LEASES: "",
        RISA_RUN_LOG: join(base, "none.jsonl"),
        RISA_CHECK_LOG: join(base, "none.log"),
      },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("OPEN ASKS: 2");
    expect(r.stdout).toContain("SESSION REQUESTS: 1 pending");
    expect(r.stdout).toContain("backlog - beside");
    expect(r.stdout).toMatch(/^lease check 1 +topic-3 +pnpm check \(slice\) +\d+s +usual - +held$/m);
  });

  // Read in this process: the CLI prints the parts joined (the bound's last case).
  it("prints only the dispatcher's line when no part has anything to show", async () => {
    const env = {
      ...process.env,
      RISA_SESSIONS_DIR: empty,
      RISA_ASKS_DIR: empty,
      RISA_DISPATCH_MAIN: empty,
    };
    const texts = await Promise.all(Object.keys(PARTS).map((name) => partText(name, env)));
    const out = texts.join("");
    dispatcherSays(out, "stopped", "pnpm prd dispatch");
    expect(out.trimEnd()).not.toContain("\n");
  });

  it("reads the pending requests from the folder RISA_REQUESTS_DIR names, not the one beside", async () => {
    const base = join(root, "requests");
    const beside = join(base, "sessions");
    const named = join(base, "named");
    mkdirSync(beside, { recursive: true });
    createRequest(join(base, ".requests"), { name: "beside", now: NOW });
    createRequest(named, { name: "named", now: NOW });
    const override = await partText("requests", {
      ...process.env,
      RISA_SESSIONS_DIR: beside,
      RISA_REQUESTS_DIR: named,
    });
    expect(override).toContain("backlog - named");
    expect(override).not.toContain("backlog - beside");
  });
});

describe("the dispatcher's part", () => {
  let main, loops;
  beforeAll(() => {
    main = join(root, "main");
    loops = join(main, ".loops");
    mkdirSync(loops, { recursive: true });
  });
  const files = () => ({
    lock: join(loops, ".dispatch.lock"),
    state: join(loops, ".dispatch.json"),
    log: join(loops, ".dispatch.log"),
  });
  /**
   * The part as status prints it for this main checkout's .loops, read in this process: the
   * CLI's own runs are under statusParts and the bound.
   */
  const printed = () => partText("dispatcher", { ...process.env, RISA_DISPATCH_MAIN: main });

  it("with the dispatcher service installed, a stopped line names the plain start (RISA-4164)", async () => {
    const services = testTempDir("status-unit-");
    const env = {
      RISA_HOST_AUTOSTART: "systemd",
      RISA_SYSTEMD_USER_DIR: services,
      RISA_SYSTEMCTL: join(services, "no-systemctl"),
    };
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    onTestFinished(() => void vi.unstubAllEnvs());
    writeFileSync(serviceHost().fileOf(label(), true), "");
    const out = await printed();
    dispatcherSays(out, "stopped", " dispatch");
    expect(out).not.toContain("tab of its");
  });

  it("prints its three states: stopped, running, paused and why", async () => {
    const stopped = await printed();
    dispatcherSays(stopped, "stopped", "pnpm prd dispatch");
    expect(stopped.endsWith("\n\n")).toBe(true);
    // A lock whose pid is gone is a dispatcher that died (RISA-1030).
    writeFileSync(files().lock, "999999\n");
    dispatcherSays(await printed(), "dead", "999999", "pnpm prd dispatch --restart");
    writeFileSync(files().lock, `${process.pid}\n`);
    writeFileSync(
      files().state,
      JSON.stringify({ code: { hash: TOOL_HASH, pid: process.pid, at: new Date().toISOString() } }),
    );
    const running = await printed();
    dispatcherSays(running, "running", `pid ${process.pid}`, "code current");
    expect(running).not.toMatch(/paused|stuck/);
    writeFileSync(
      files().state,
      JSON.stringify({
        paused: { at: ago(2 * H), why: "usage limit" },
        code: { hash: "abc", pid: process.pid, at: ago(60_000) },
      }),
    );
    const paused = ["paused", "2h ago", "usage limit"];
    const live = dispatcherPart(files(), { now: NOW, current: () => null });
    dispatcherSays(live, "running", `pid ${process.pid}`, ...paused, "dispatch --resume");
    const gone = dispatcherPart(files(), { now: NOW, holder: () => null, current: () => null });
    dispatcherSays(gone, "stopped", ...paused, "pnpm prd dispatch");
    expect(gone).not.toContain("--resume");
    writeFileSync(
      files().state,
      JSON.stringify({
        paused: null,
        code: { hash: TOOL_HASH, pid: process.pid, at: new Date().toISOString() },
      }),
    );
    expect(await printed()).toBe(running);
  });

  it("says a dispatcher that hangs before its first tick is stuck (RISA-5522)", () => {
    vi.stubEnv("RISA_DISPATCH_STALE", "");
    onTestFinished(() => void vi.unstubAllEnvs());
    writeFileSync(files().lock, `${process.pid}\n`);
    const part = (/** @type {number} */ ms) => {
      writeFileSync(files().state, JSON.stringify({ started: { pid: process.pid, at: ago(ms) } }));
      return dispatcherPart(files(), { now: NOW, current: () => "abc" });
    };
    expect(part(24 * H)).toContain("stuck");
    expect(part(1000)).not.toContain("stuck");
    writeFileSync(files().state, "{}");
    rmSync(files().lock);
  });

  it("tells a dispatcher that died from one stopped on purpose (RISA-1030)", () => {
    const dead = () => false;
    writeFileSync(files().lock, "424242\n");
    writeFileSync(
      files().state,
      JSON.stringify({ code: { hash: "abc", pid: 424242, at: ago(H) }, lastTickAt: NOW - 3 * H }),
    );
    writeFileSync(files().log, "2026-11-21T08:59:00Z start alpha\n");
    const died = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(died, "dead", "424242", "3h ago", "--restart");
    const last = died.split("\n")[1];
    for (const word of ["2026-11-21T08:59:00Z start alpha", "2026-11-21T09:00:00Z"])
      expect(last).toContain(word);
    // Paused when it died: both said.
    writeFileSync(
      files().state,
      JSON.stringify({ paused: { at: ago(4 * H), why: "usage limit" }, lastTickAt: NOW - 3 * H }),
    );
    const paused = ["paused", "4h ago", "usage limit"];
    const pausedDead = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(pausedDead, "dead", "424242", ...paused, "--restart");
    // No lock file (a clean stop removes it): stopped.
    rmSync(files().lock);
    const pausedStopped = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(pausedStopped, "stopped", ...paused, "pnpm prd dispatch");
    // A lock with no pid in it is no dispatcher's: stopped.
    writeFileSync(files().lock, "\n");
    expect(dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" })).toMatch(
      /^DISPATCHER: stopped/,
    );
    // A live pid: running, as before.
    writeFileSync(files().lock, `${process.pid}\n`);
    writeFileSync(files().state, JSON.stringify({ code: { hash: "abc", pid: process.pid, at: ago(H) } }));
    const running = dispatcherPart(files(), { now: NOW, current: () => "abc" });
    dispatcherSays(running, "running", `pid ${process.pid}`, "code current");
    rmSync(files().log);
    writeFileSync(files().state, "{}");
  });

  it("reads the stop mark: stopped and why with one, dead without (RISA-1037)", () => {
    const dead = () => false;
    writeFileSync(files().lock, "424242\n");
    writeFileSync(
      files().state,
      JSON.stringify({
        stopped: { pid: 424242, stoppedAt: ago(2 * H), why: "uncaught exception: Error: boom" },
      }),
    );
    const crashed = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(crashed, "stopped", "uncaught exception: Error: boom", "2h ago", "pnpm prd dispatch");
    // Another pid's mark: this one died.
    writeFileSync(
      files().state,
      JSON.stringify({ stopped: { pid: 7, stoppedAt: ago(2 * H), why: "SIGTERM" } }),
    );
    const died = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(died, "dead", "424242");
    expect(died).not.toContain("SIGTERM");
    // No lock: the mark says why, paused too.
    rmSync(files().lock);
    writeFileSync(
      files().state,
      JSON.stringify({
        paused: { at: ago(4 * H), why: "usage limit" },
        stopped: { pid: 7, stoppedAt: ago(2 * H), why: "SIGTERM", by: "--stop" },
      }),
    );
    const both = dispatcherPart(files(), { now: NOW, alive: dead, current: () => "abc" });
    dispatcherSays(both, "stopped", "SIGTERM", "--stop", "2h ago", "paused", "4h ago", "usage limit");
    writeFileSync(files().state, "{}");
  });

  it("says whether the running dispatcher's code is current or stale (B-809)", () => {
    writeFileSync(files().lock, `${process.pid}\n`);
    writeFileSync(
      files().state,
      JSON.stringify({ code: { hash: "abc", pid: process.pid, at: ago(60_000) } }),
    );
    const current = dispatcherPart(files(), { now: NOW, current: () => "abc" });
    dispatcherSays(current, "running", `pid ${process.pid}`, "code current");
    const stale = dispatcherPart(files(), { now: NOW, current: () => "def" });
    dispatcherSays(stale, "running", "code stale", "abc", "def");
    expect(stale).toContain(join(HERE, "../..", "loops", "dispatch.mjs"));
    // A record of another pid, or none: a dispatcher from before the code check.
    writeFileSync(files().state, JSON.stringify({ code: { hash: "abc", pid: 4, at: ago(H) } }));
    expect(dispatcherPart(files(), { now: NOW, current: () => "abc" })).toContain(", code unknown");
    expect(dispatcherPart(files(), { now: NOW, current: () => "abc" })).toContain("pnpm prd dispatch --stop");
    writeFileSync(files().state, "{}");
    expect(dispatcherPart(files(), { now: NOW, current: () => "abc" })).toContain(", code unknown");
    // Stopped: no code line.
    expect(dispatcherPart(files(), { now: NOW, holder: () => null, current: () => "def" })).not.toContain(
      "code",
    );
  });

  it("names the same target the dispatcher follows: the release the link points to now (RISA-981)", () => {
    writeFileSync(files().lock, `${process.pid}\n`);
    const rel = join(root, "releases");
    const v2 = join(rel, "v2");
    writeFileSync(
      files().state,
      JSON.stringify({
        code: { hash: "abc", pid: process.pid, at: ago(H), root: join(rel, "v1"), follows: true },
      }),
    );
    // The target is dispatch.mjs's codeTarget: the link's folder when it follows it.
    const seen = [];
    const out = dispatcherPart(files(), {
      now: NOW,
      target: (code) => codeTarget(code.root, code.follows, v2),
      current: (r) => (seen.push(r), "def"),
    });
    expect(seen).toEqual([v2]);
    dispatcherSays(out, "running", "code stale", "abc", "def");
    expect(out).toContain(join(v2, "loops", "dispatch.mjs"));
    // A checkout-run one's target is its own recorded folder.
    expect(targetOf({ hash: "abc", pid: 1, at: ago(H), root: join(rel, "co"), follows: false })).toBe(
      join(rel, "co"),
    );
  });

  it("shows the last tick's time beside the last logged change", () => {
    writeFileSync(files().lock, `${process.pid}\n`);
    writeFileSync(
      files().state,
      JSON.stringify({
        code: { hash: "abc", pid: process.pid, at: ago(H) },
        lastTickAt: NOW - 120_000,
        stuck: { lastTickAt: NOW - 3_600_000 },
      }),
    );
    writeFileSync(files().log, "2026-11-21T10:01:00Z start alpha\n");
    /** The line under the dispatcher's: its last entry and its last tick. */
    const last = () => dispatcherPart(files(), { now: NOW, current: () => "abc" }).split("\n")[1];
    for (const word of ["2026-11-21T10:01:00Z start alpha", "2m ago", "2026-11-21T11:58:00Z"])
      expect(last()).toContain(word);
    rmSync(files().log);
    expect(last()).toMatch(/(?=.*\b2m ago)(?=.*2026-11-21T11:58:00Z)/);
    // A paused dispatcher's tick still beats: the stuck watch's older time isn't shown.
    writeFileSync(
      files().state,
      JSON.stringify({
        code: { hash: "abc", pid: process.pid, at: ago(H) },
        paused: { at: new Date(NOW - H).toISOString(), why: "t" },
        lastTickAt: NOW - 60_000,
        stuck: { lastTickAt: NOW - H },
      }),
    );
    expect(last()).toMatch(/(?=.*\b1m ago)(?=.*2026-11-21T11:59:00Z)/);
    // A tick waiting on a command names it, and isn't stuck inside its limit (RISA-4618).
    writeFileSync(
      files().state,
      JSON.stringify({
        code: { hash: "abc", pid: process.pid, at: ago(H) },
        lastTickAt: NOW - H,
        busy: { what: "new.sh", at: NOW - 1_200_000, until: NOW + 600_000 },
      }),
    );
    const waiting = dispatcherPart(files(), { now: NOW, current: () => "abc" });
    expect(waiting).toMatch(/(?=.*new\.sh)(?=.*\b20m\b)/);
    expect(waiting).not.toContain("stuck");
    // A state an older release wrote has only the stuck watch's time.
    writeFileSync(
      files().state,
      JSON.stringify({
        code: { hash: "abc", pid: process.pid, at: ago(H) },
        stuck: { lastTickAt: NOW - 120_000 },
      }),
    );
    expect(last()).toMatch(/(?=.*\b2m ago)(?=.*2026-11-21T11:58:00Z)/);
    writeFileSync(files().state, "{}");
  });

  it("adds its log's last entry, without the entry's indented reasons", async () => {
    writeFileSync(
      files().log,
      [
        "2026-11-21T10:00:00Z started (pid 4, every 60s)",
        "2026-11-21T10:01:00Z start alpha",
        "  beta: waits for alpha",
        "  gamma: shares loops/ with alpha",
        "",
      ].join("\n"),
    );
    expect(lastEntry(files().log)).toBe("2026-11-21T10:01:00Z start alpha");
    expect(await printed()).toContain("\nlast: 2026-11-21T10:01:00Z start alpha\n");
    expect(lastEntry(join(loops, "missing.log"))).toBeNull();
  });
});

describe("the workers part", () => {
  const at = (ms) => new Date(NOW - ms).toISOString();
  const M = 60_000;
  const fact = (extra = {}) => ({
    name: "topic-3",
    dir: "/fixture/.loops/topic-3",
    branch: "slice/topic/3",
    agents: [],
    unknown: false,
    lastActivityAt: null,
    stopped: false,
    running: [],
    leases: [],
    lastCommitAt: at(5 * H),
    changes: [],
    lastChangeAt: null,
    lastProgressAt: at(5 * H),
    ...extra,
  });
  const agent = (extra = {}) => ({
    session: "prd-topic",
    agent: "ab12cd34ef",
    agentType: "general-purpose",
    firstAt: at(40 * M),
    lastActivityAt: at(M),
    stoppedAt: null,
    running: [],
    ...extra,
  });
  const usual = { samples: 5, medianSeconds: 600, slowestSeconds: 900 };
  const part = (extra) =>
    workersPart({ facts: [], leases: [], commands: [], usual: () => null, now: NOW, ...extra });

  it("prints nothing when no worker is running", () => {
    expect(part({})).toBe("");
    // A plan worktree, and a slice with no heartbeat and nothing recent, aren't workers.
    expect(part({ facts: [fact({ branch: "plan/topic" }), fact({ unknown: true })] })).toBe("");
    expect(gatherWorkers(empty, { now: NOW, env: {} })).toBe("");
  });

  it("lists every lease holder and waiter with its age, usual time and state", () => {
    const out = part({
      facts: [fact()],
      leases: [
        {
          kind: "check",
          n: 1,
          waiting: false,
          worktree: "topic-3",
          what: "pnpm check (slice)",
          pid: 1,
          started: at(20 * M),
          live: true,
        },
        {
          kind: "check",
          n: null,
          waiting: true,
          worktree: "other-1",
          what: "pnpm check (quick)",
          pid: 2,
          started: at(2 * M),
          live: true,
        },
        {
          kind: "browser",
          n: 2,
          waiting: false,
          worktree: "topic-3",
          what: "roundtrip",
          pid: 3,
          started: at(3 * M),
          live: true,
        },
      ],
      usual: (q) => (q.kind === "check" && q.mode === "slice" && q.branchKind === "slice" ? usual : null),
    });
    expect(out).toMatch(/^WORKERS\b/m);
    expect(out).toMatch(/^lease check 1 +topic-3 +pnpm check \(slice\) +20m +usual 10m +held, slow$/m);
    expect(out).toMatch(/^lease check queued +other-1 +pnpm check \(quick\) +2m +usual - +waiting$/m);
    expect(out).toMatch(/^lease browser 2 +topic-3 +roundtrip +3m +usual - +held$/m);
    expect(out.endsWith("\n\n")).toBe(true);
  });

  it("lists each pnpm prd command under a session, and each slice agent's state", () => {
    const out = part({
      commands: [{ session: "prd-topic", pid: 7, args: "watch --wait", ageSeconds: 1800 }],
      facts: [
        fact({
          agents: [
            agent({ running: [{ id: "t1", tool: "Bash", at: at(M), command: "pnpm prd check --quick" }] }),
            agent({ agent: "stopped1", stoppedAt: at(5 * M), lastActivityAt: at(5 * M) }),
            agent({ agent: "quiet1", lastActivityAt: at(25 * M), firstAt: at(2 * H) }),
            agent({ agent: "active1" }),
          ],
        }),
        fact({
          name: "topic-4",
          unknown: true,
          running: [{ source: "process", pid: 9, command: "node vitest run", since: at(M) }],
        }),
      ],
      usual: (q) => (q.kind === "slice" ? { samples: 4, medianSeconds: 3000, slowestSeconds: 4000 } : null),
    });
    expect(out).toMatch(/^command +prd-topic +pnpm prd watch --wait +30m +usual - +running$/m);
    expect(out).toMatch(
      /^agent ab12cd34 +topic-3 +prd-topic +40m +usual 50m +running Bash: pnpm prd check --quick$/m,
    );
    expect(out).toMatch(/^agent stopped1 +topic-3 +prd-topic +40m +usual 50m +stopped 5m ago$/m);
    expect(out).toMatch(/^agent quiet1 +topic-3 +prd-topic +2h +usual 50m +quiet 25m, slow$/m);
    expect(out).toMatch(/^agent active1 +topic-3 +prd-topic +40m +usual 50m +active, last call 1m ago$/m);
    expect(out).toMatch(/^agent \? +topic-4 +no heartbeat +\? +usual 50m +unknown; pid 9: node vitest run$/m);
  });

  it("slow only past the slowest of at least three samples", () => {
    expect(againstUsual(1000, usual)).toBe("slow");
    expect(againstUsual(800, usual)).toBe("");
    expect(againstUsual(1000, { ...usual, samples: 2 })).toBe("");
    expect(againstUsual(null, usual)).toBe("");
  });

  it("finds the outermost pnpm prd command under a live session", () => {
    expect(prdArgs("node /opt/pnpm/bin/pnpm.cjs prd check --quick slice hand-off")).toBe(
      "check --quick slice hand-off",
    );
    expect(prdArgs("pnpm -s -C /x prd status")).toBe("status");
    expect(prdArgs("node /h/loops/commands/cli.ts --route r check --quick slice hand-off")).toBe(
      "check --quick slice hand-off",
    );
    expect(prdArgs("node /h/node_modules/vitest/vitest.mjs run")).toBeNull();
    expect(prdArgs("/bin/zsh -c for n in 1 2; do pnpm prd rm x-$n; done")).toBeNull();
    expect(prdArgs("node vitest run")).toBeNull();
    const table = [
      { pid: 100, ppid: 1, ageSeconds: 3600, command: "claude" },
      { pid: 101, ppid: 100, ageSeconds: 60, command: "/bin/zsh -c pnpm prd check" },
      { pid: 102, ppid: 101, ageSeconds: 60, command: "node /opt/pnpm.cjs prd check" },
      { pid: 103, ppid: 102, ageSeconds: 59, command: "node /h/loops/commands/cli.ts --route r check" },
      { pid: 200, ppid: 1, ageSeconds: 10, command: "pnpm prd status" },
    ];
    expect(prdCommands(table, new Map([[100, "prd-topic"]]))).toEqual([
      { session: "prd-topic", pid: 102, args: "check", ageSeconds: 60 },
    ]);
  });

  it("lists the front door's process once under a live session", () => {
    const table = [
      { pid: 100, ppid: 1, ageSeconds: 3600, command: "claude" },
      { pid: 101, ppid: 100, ageSeconds: 60, command: "/usr/local/bin/bash -c eval 'risa check --quick x'" },
      {
        pid: 102,
        ppid: 101,
        ageSeconds: 60,
        command: "node /h/loops/commands/cli.ts --route r check --quick x",
      },
      { pid: 103, ppid: 102, ageSeconds: 59, command: "node /h/loops/commands/job-front.ts run --label x" },
    ];
    expect(prdCommands(table, new Map([[100, "prd-topic"]]))).toEqual([
      { session: "prd-topic", pid: 102, args: "check --quick x", ageSeconds: 60 },
    ]);
  });
});

describe("the load gate's line", () => {
  it("names what waits while it is busy, a slice's start only when it is set to", () => {
    const gate = { setting: false, light: 20 };
    const usual = whoWaits(gate);
    for (const word of ["checks", "above 20", "600s", "slice starts"]) expect(usual).toContain(word);
    expect(usual.match(/\d+s/g)).toEqual(["600s"]);
    const set = { RISA_LOAD_WAIT: "300", RISA_SLICE_LOAD_WAIT: "60" };
    expect(whoWaits({ ...gate, setting: true }, set)).toMatch(
      /checks\b[^,]*\b300s.*slice starts\b[^,]*\b60s/,
    );
  });
});

describe("the bound on each part (RISA-1031)", () => {
  let base, main, own, bin, pids;
  const H_MS = 3600_000;
  beforeAll(() => {
    base = join(root, "bounded");
    main = join(base, "main");
    own = join(base, "sessions");
    bin = join(base, "bin");
    pids = join(base, "stub-pids");
    for (const d of [join(main, ".loops"), own, bin]) mkdirSync(d, { recursive: true });
    // A ps that never answers: the probe a dead dispatcher's leftover session record makes.
    // It looks for its owner, the process that runs the parts (env's STUB_OWNER), each second
    // and ends once that is gone: a part is a process group of its own, so no watchdog of
    // test-temp.mjs's reaches a probe a killed test left (RISA-3811).
    writeFileSync(
      join(bin, "ps"),
      `#!/bin/sh\necho $$ >> "${pids}"\nwhile kill -0 "$STUB_OWNER" 2>/dev/null; do sleep 1; done\n`,
    );
    chmodSync(join(bin, "ps"), 0o755);
  });
  const env = (extra = {}) => ({
    ...process.env,
    RISA_SESSIONS_DIR: own,
    RISA_ASKS_DIR: empty,
    RISA_DISPATCH_MAIN: main,
    RISA_REQUESTS_DIR: join(base, "requests"),
    RISA_LEASE_ROOT: join(base, "lease"),
    RISA_BROWSER_LEASES: join(base, "browser"),
    RISA_RUN_LOG: join(base, "none.jsonl"),
    RISA_CHECK_LOG: join(base, "none.log"),
    STUB_OWNER: String(process.pid),
    ...extra,
  });
  const cli = (extra) =>
    runGroup("node", [join(HERE, "status-extra.ts")], { encoding: "utf8", env: env(extra) });
  /** A pid that was a process a moment ago and is gone now. */
  const gonePid = () => runShort("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout;

  /** Whether PID is a live process: gone or a zombie (killed, not yet reaped) is dead. */
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    const ps = runShort("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    const stat = String(ps.stdout).trim();
    return stat !== "" && !stat.startsWith("Z");
  };

  /** The real clock, kept from before a case fakes setTimeout. */
  const realTimeout = setTimeout;
  /** Waits for COND with no limit of its own: Vitest's, set once for the run, is the only one. */
  const until = async (cond) => {
    while (!cond()) await new Promise((r) => realTimeout(r, 25));
  };
  /** The pids of the blocked ps probes started so far. */
  const probes = () =>
    existsSync(pids) ? readFileSync(pids, "utf8").split("\n").slice(0, -1).map(Number) : [];

  /** Writes a dead dispatcher's leftovers into MAIN and OWN; returns its pid. */
  const deadDispatcher = () => {
    const dead = Number(gonePid());
    const loops = join(main, ".loops");
    writeFileSync(join(loops, ".dispatch.lock"), `${dead}\n`);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({
        code: { hash: "abc", pid: dead, at: new Date(Date.now() - H_MS).toISOString() },
        lastTickAt: Date.now() - 3 * H_MS,
      }),
    );
    writeFileSync(join(loops, ".dispatch.log"), "2026-11-21T08:59:00Z start alpha\n");
    // The session it managed, never marked ended: its liveness probe runs ps.
    writeFileSync(
      join(own, "prd-alpha.json"),
      JSON.stringify({
        pid: dead,
        kind: "prd",
        managed: true,
        started: new Date(Date.now() - 4 * H_MS).toISOString(),
      }),
    );
    return dead;
  };

  // The bound's clock is the test's own (RISA-2021): it passes only once each blocked probe
  // runs, so a slow start meets no bound and no load is read. The parts share one child
  // (RISA-4457); the one after a killed part runs in a fresh child. The parts are real
  // children, killed by a real signal.
  it("skips a part whose probe blocks behind a dead dispatcher's leftovers, and says so", async () => {
    const dead = deadDispatcher();
    rmSync(pids, { force: true });
    const ownAsks = join(base, "asks");
    mkdirSync(ownAsks);
    createAsk(ownAsks, { kind: "report", topic: "alpha", text: "Wave landed", now: Date.now() - 2 * H_MS });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      // A case that failed before its bound passed: the blocked parts are killed here.
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    });
    const begun = [];
    const texts = boundedTexts({
      bound: 7,
      names: ["dispatcher", "sessions", "asks", "workers"],
      env: env({ PATH: `${bin}:${process.env.PATH}`, RISA_ASKS_DIR: ownAsks }),
      started: (name) => begun.push(name),
    });
    await until(() => begun.includes("sessions") && probes().length === 1);
    vi.advanceTimersByTime(6999);
    expect(probes().every(alive)).toBe(true);
    vi.advanceTimersByTime(1);
    // The parts after it, in a fresh child, until the next one blocks.
    await until(() => begun.includes("workers") && probes().length === 2);
    vi.advanceTimersByTime(7000);
    const [dispatcher, skippedSessions, openAsks, skippedWorkers] = await texts;
    expect(vi.getTimerCount()).toBe(0);
    dispatcherSays(dispatcher, "dead", `pid ${dead}`, "3h ago");
    expect(dispatcher).toContain("last: 2026-11-21T08:59:00Z start alpha");
    expect(skippedSessions).toMatch(/(?=.*\bsessions\b)(?=.*skipped)(?=.*\b7s\b)/);
    expect(openAsks).toMatch(
      /^OPEN ASKS: 1\b.*\b1 report\noldest: a1\b(?=.*alpha)(?=.*2h ago)(?=.*Wave landed)/,
    );
    expect(skippedWorkers).toMatch(/(?=.*\bworkers\b)(?=.*skipped)(?=.*\b7s\b)/);
    // Each stuck ps goes with its part's process group. A SIGKILL lands when the killed
    // process next runs, and its reaper collects it later still (RISA-1286), so this waits
    // for the death itself, gone or a zombie, rather than looking once.
    await until(() => !probes().some(alive));
  });

  // RISA-3811: a killed worker runs no onTestFinished, and the parts' own process groups are
  // out of reach of its children's watchdogs, so the two probes used to live on.
  it("leaves no blocked probe behind when the process that ran the parts is killed", async () => {
    deadDispatcher();
    rmSync(pids, { force: true });
    const script = `import { boundedTexts } from ${JSON.stringify(join(HERE, "status-extra.ts"))};
      await boundedTexts({
        bound: ${NO_BOUND_S},
        names: ["sessions", "workers"],
        env: { ...process.env, STUB_OWNER: String(process.pid) },
      });`;
    const owner = spawnGroup(process.execPath, ["--input-type=module", "-e", script], {
      env: env({ PATH: `${bin}:${process.env.PATH}` }),
      stdio: "ignore",
    });
    // The parts run one after another: the first blocked probe is the one left.
    await until(() => probes().length === 1);
    expect(probes().every(alive)).toBe(true);
    owner.kill("SIGKILL");
    await until(() => !probes().some(alive));
  });

  // RISA-4457: a child per part started nine Nodes per status, each loading the same modules.
  it("runs every part in one Node child", async () => {
    const pids = new Map();
    const texts = await boundedTexts({
      bound: NO_BOUND_S,
      names: [...Object.keys(PARTS), ...Object.keys(SHORT_PARTS)],
      env: env(),
      started: (name, pid) => pids.set(name, pid),
    });
    expect([...pids.keys()].sort()).toEqual([...Object.keys(PARTS), ...Object.keys(SHORT_PARTS)].sort());
    expect(new Set(pids.values()).size).toBe(1);
    expect(pids.values().next().value).not.toBe(process.pid);
    expect(texts.join("")).not.toContain("skipped");
  });

  /** Every part of the full and the short status that has no GitHub or late order of its own. */
  const ALL = [...Object.keys(PARTS), ...Object.keys(SHORT_PARTS)];
  /** An asks folder on the hub, in a checkout of its own whose config names its project. */
  const hubAsks = (name) => {
    const dir = join(base, name, ".loops", ".asks");
    mkdirSync(dir, { recursive: true });
    const config = { ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name };
    writeFileSync(join(base, name, "risa.json"), JSON.stringify(config));
    writeFileSync(join(dir, ON_HUB), "");
    return dir;
  };

  // RISA-4361: each hub part used to wait out a bound of its own. The bound's clock is the test's.
  it("with a hub that never answers, prints the local parts and tries no hub part after the first", async () => {
    const sockets = [];
    const silent = createServer((s) => void sockets.push(s.on("error", () => {})));
    await new Promise((up) => silent.listen(0, "127.0.0.1", up));
    onTestFinished(() => {
      for (const s of sockets) s.destroy();
      silent.close();
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    onTestFinished(() => {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    });
    const begun = [];
    const texts = boundedTexts({
      bound: 7,
      whole: 30,
      names: ALL,
      env: env({
        RISA_ASKS_DIR: hubAsks("silent"),
        RISA_HUB_URL: `postgres://fleet:secret@127.0.0.1:${silent.address().port}/fleet`,
      }),
      started: (name) => begun.push(name),
    });
    // Asked, the first hub part waits: its bound passes (or its own connect limit ends it first).
    await until(() => sockets.length > 0);
    vi.advanceTimersByTime(7000);
    const byName = Object.fromEntries((await texts).map((t, i) => [ALL[i], t]));
    const hub = ALL.filter((n) => HUB_PARTS.has(n));
    expect(hub.length).toBeGreaterThan(1);
    expect(begun.filter((n) => HUB_PARTS.has(n))).toEqual(["asks"]);
    expect(begun.slice(0, -1).sort()).toEqual(ALL.filter((n) => !HUB_PARTS.has(n)).sort());
    expect(Object.keys(byName).filter((n) => byName[n].includes("skipped"))).toEqual(hub);
    expect(byName.dispatcher).toMatch(/^DISPATCHER: /);
    expect(byName.live).toMatch(/^sessions live: /);
  });

  it("with a hub that answers, prints every part, the hub's too", async () => {
    const { url, drop } = await freshHub(join(base, "hub"));
    onTestFinished(drop);
    const ask = { kind: "report", topic: "alpha", text: "Wave landed", askedAt: new Date().toISOString() };
    const hubEnv = env({ RISA_ASKS_DIR: hubAsks("answers"), RISA_HUB_URL: url });
    hubCall("asks.create", { project: "answers", machine: "galley", ask }, { env: hubEnv });
    const begun = [];
    const texts = await boundedTexts({
      bound: NO_BOUND_S,
      whole: NO_BOUND_S,
      names: ALL,
      env: hubEnv,
      started: (name) => begun.push(name),
    });
    expect(begun.sort()).toEqual([...ALL].sort());
    expect(texts.join("")).not.toContain("skipped");
    expect(texts[ALL.indexOf("asks")]).toContain("a1 report alpha");
  });

  // The whole bound cuts a part short of its own, and no part is tried after it.
  it("ends at the whole bound with a part blocked, the rest untried", async () => {
    deadDispatcher();
    rmSync(pids, { force: true });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    onTestFinished(() => {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    });
    const begun = [];
    const texts = boundedTexts({
      bound: 7,
      whole: 10,
      names: ["dispatcher", "sessions", "workers", "watches", "asks"],
      env: env({ PATH: `${bin}:${process.env.PATH}` }),
      started: (name) => begun.push(name),
    });
    // A probe may run before this process has read its part's start line: until it has, the bound
    // still counts for the part before (RISA-5291).
    await until(() => begun.includes("sessions") && probes().length === 1);
    vi.advanceTimersByTime(7000);
    await until(() => begun.includes("workers") && probes().length === 2);
    vi.advanceTimersByTime(3000);
    const [dispatcher, ...rest] = await texts;
    expect(dispatcher).toMatch(/^DISPATCHER: dead/);
    expect(begun).toEqual(["dispatcher", "sessions", "workers"]);
    expect(rest.every((t) => t.includes("skipped"))).toBe(true);
    await until(() => !probes().some(alive));
  });

  // ls.sh's table never read: the `go` never comes, and the child waiting for it ends all the same.
  it("ends at the whole bound while the late parts wait for their go", async () => {
    const fifo = join(base, "go");
    expect(runShort("mkfifo", [fifo]).status).toBe(0);
    const stdin = openSync(fifo, "r+");
    onTestFinished(() => closeSync(stdin));
    const begun = [];
    const texts = await boundedTexts({
      bound: 0.5,
      whole: 1,
      names: ["dispatcher", "workers"],
      late: ["workers"],
      stdin,
      env: env(),
      started: (name) => begun.push(name),
    });
    expect(begun).not.toContain("workers");
    expect(texts[1]).toContain("skipped");
  });

  // The command line's wiring. A healthy part may miss this bound on a busy machine, so the
  // case looks only for the blocked ones, which never answer.
  it("takes the command line's bound from RISA_STATUS_BOUND, and exits with a part blocked", () => {
    deadDispatcher();
    const r = cli({ PATH: `${bin}:${process.env.PATH}`, RISA_STATUS_BOUND: "1" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^status:(?=.*\bsessions\b)(?=.*skipped)(?=.*\b1s\b)/m);
    expect(r.stdout).toMatch(/^status:(?=.*\bworkers\b)(?=.*skipped)(?=.*\b1s\b)/m);
    expect(r.stdout).not.toContain("SESSIONS");
  });

  it("prints every part as it would directly when nothing blocks", async () => {
    const loops = join(main, ".loops");
    writeFileSync(join(loops, ".dispatch.lock"), `${process.pid}\n`);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({
        code: { hash: TOOL_HASH, pid: process.pid, at: new Date(Date.now() - H_MS).toISOString() },
      }),
    );
    writeFileSync(
      join(own, "prd-alpha.json"),
      JSON.stringify({
        pid: 1,
        kind: "prd",
        started: new Date(Date.now() - 4 * H_MS).toISOString(),
        ended: new Date(Date.now() - H_MS).toISOString(),
      }),
    );
    const r = cli();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("skipped");
    dispatcherSays(r.stdout, "running", `pid ${process.pid}`, "code current");
    expect(r.stdout).toMatch(/^prd-alpha +prd +ended +4h/m);
    const direct = (await Promise.all(Object.keys(PARTS).map((name) => partText(name, env())))).join("");
    expect(r.stdout).toBe(direct);
  });
});

describe("the link part (RISA-1316)", () => {
  let releases, link;
  /** An install of VERSION in the releases folder: its bin/risa and package.json. */
  const install = (/** @type {string} */ version) => {
    const dir = join(releases, `v${version}`);
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
    return dir;
  };
  const linkTo = (/** @type {string} */ version) => {
    rmSync(link, { force: true });
    symlinkSync(join(releases, `v${version}`, "bin", "risa"), link);
  };
  const part = () =>
    partText("link", {
      ...process.env,
      RISA_BIN_LINK: link,
      RISA_RELEASES_DIR: releases,
      RISA_MACHINE_CONFIG: "",
    });
  beforeAll(() => {
    releases = join(root, "link", "releases");
    link = join(root, "link", "risa");
    install("1.2.0");
    install("1.10.0");
  });

  it("flags a link older than the newest install, with the step that links it", async () => {
    linkTo("1.2.0");
    const out = await part();
    for (const word of ["RISA: ", "v1.2.0", `ln -sf ${join(releases, "v1.10.0")}/bin/risa ${link}\n`])
      expect(out).toContain(word);
  });

  it("prints nothing once the link runs the newest install, or with no link", async () => {
    linkTo("1.10.0");
    expect(await part()).toBe("");
    rmSync(link, { force: true });
    expect(await part()).toBe("");
  });

  it("names the repos the machine config holds whose pin is below the newest install", async () => {
    linkTo("1.10.0");
    const repo = join(root, "link", "pinned");
    mkdirSync(repo, { recursive: true });
    const raw = JSON.parse(readFileSync(process.env.RISA_CONFIG, "utf8"));
    writeFileSync(
      join(repo, "risa.json"),
      JSON.stringify({ ...raw, name: "sample-pinned", risaVersion: "1.2.0" }),
    );
    const machine = join(root, "link", "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    const out = await partText("link", {
      ...process.env,
      RISA_BIN_LINK: link,
      RISA_RELEASES_DIR: releases,
      RISA_MACHINE_CONFIG: machine,
    });
    expect(out).toMatch(/^(?=.*v1\.10\.0)(?=.*sample-pinned)(?=.*v1\.2\.0).*\n\n$/);
  });
});

describe("status --short (RISA-1322)", () => {
  // The heading as `status` prints it, which --short finds the workers' rows by.
  const lease = { kind: "check", slot: "1", worktree: "x-1", command: "pnpm check", started: 0, live: true };
  const [HEADING] = workersPart({
    facts: [],
    commands: [],
    leases: [lease],
    usual: () => null,
    now: 90_000,
  }).split("\n");
  const FULL = [
    "DISPATCHER: dead (pid 4242)",
    "last: 2026-11-21T11:00:00Z start alpha",
    "",
    "SESSIONS",
    "prd-alpha  prd  live  3h  run-through  managed",
    "",
    HEADING,
    "lease check 1    alpha-2  pnpm check (slice)  40m  usual 9m  held, slow",
    "lease check 2    alpha-3  pnpm check (slice)  2m   usual 9m  held",
    "command          prd-beta  pnpm prd land      5m   usual 4m  running",
    "agent 1234abcd   alpha-2  prd-alpha           3h   usual 1h  active, slow",
    "",
    "RISA: v0.6.0 over v0.5.7",
    "status: asks skipped after 15s",
    "",
  ].join("\n");
  const SHORT = "sessions live: 2\nstuck: prd-alpha for 45m (ask a7)\n";

  it("keeps the counts, the dispatcher's line and what's stuck or dead, and nothing else", () => {
    expect(
      shortStatus({ counts: "PRD worktrees: 1 of 4 · slices in flight: 2", full: FULL, short: SHORT }).split(
        "\n",
      ),
    ).toEqual([
      lineWith("1 of 4", /in flight: 2\b/, /live: 2\b/),
      "DISPATCHER: dead (pid 4242)",
      "stuck: prd-alpha for 45m (ask a7)",
      expect.stringMatching(/lease check 1 +alpha-2 +pnpm check \(slice\) +40m +usual 9m +held, slow$/),
      "RISA: v0.6.0 over v0.5.7",
      lineWith(/^status: asks\b.*\b15s\b/),
      "",
    ]);
    // Nothing to flag: the counts and the dispatcher's line alone.
    expect(
      shortStatus({
        full: "DISPATCHER: running (pid 7), code current\nlast: x\n\n",
        short: "sessions live: 0\n",
      }),
    ).toBe("sessions live: 0\nDISPATCHER: running (pid 7), code current\n");
  });

  it("prints the watchdog line with autostart install when the job's launcher is gone (RISA-1436, RISA-1785)", () => {
    const dir = join(root, "short-watchdog");
    mkdirSync(dir, { recursive: true });
    const env = {
      VITEST: "true",
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: dir,
      RISA_LAUNCHCTL: join(dir, "no-launchctl"),
    };
    const full = "DISPATCHER: running (pid 7), code current\n";
    const shortOf = () => `sessions live: 0\n${SHORT_PARTS.watchdog(env)}`;
    expect(SHORT_PARTS.watchdog(env)).toBe(""); // nothing installed
    expect(shortStatus({ full, short: shortOf() })).toBe(`sessions live: 0\n${full}`);
    const file = join(dir, `${jobLabel()}.plist`);
    writeFileSync(file, plist({ main: join(dir, "main"), path: "/usr/bin" }));
    expect(SHORT_PARTS.watchdog(env)).toBe(""); // this release's
    writeFileSync(file, plist({ main: join(dir, "main"), path: "/usr/bin", tool: "/old/risa/loops" }));
    const line = SHORT_PARTS.watchdog(env);
    expect(line).toMatch(/^watchdog: (?=.*\/old\/risa\/bin\/risa)(?=.* autostart install\b).*\n$/);
    expect(shortStatus({ full, short: shortOf() })).toBe(`sessions live: 0\n${full}${line}`);
  });

  it("reads the stuck watch's sessions from the dispatcher's state, and counts the live sessions", () => {
    const dir = join(root, "short-unit");
    mkdirSync(join(dir, "sessions"), { recursive: true });
    const state = join(dir, ".dispatch.json");
    expect(stuckPart(state, { now: NOW })).toBe("");
    writeFileSync(
      state,
      JSON.stringify({
        stuck: {
          sessions: {
            "prd-alpha": { pid: 1, since: NOW - 45 * 60_000, askId: "a7" },
            "prd-beta": { pid: 2, since: NOW - 2 * H, askId: "a8", answer: "rotate", gated: "a check runs" },
          },
        },
      }),
    );
    expect(stuckPart(state, { now: NOW }).split("\n")).toEqual([
      expect.stringMatching(/^stuck: prd-alpha\b(?=.*\b45m\b)(?=.*\ba7\b)/),
      expect.stringMatching(/^stuck: prd-beta\b(?=.*\b2h\b)(?=.*\ba8\b)(?=.*\brotate\b)(?=.*a check runs)/),
      "",
    ]);
    for (const [name, ended] of [
      ["prd-alpha", false],
      ["prd-beta", false],
      ["prd-gamma", true],
    ])
      writeFileSync(
        join(dir, "sessions", `${name}.json`),
        JSON.stringify({ pid: 1, kind: "prd", started: ago(H), ...(ended ? { ended: ago(1000) } : {}) }),
      );
    expect(liveSessions(join(dir, "sessions"), { now: NOW, live: (r) => !r.ended })).toBe(2);
  });

  describe("ls.sh --short on a fixture project", () => {
    let base, repo, env;
    const git = (cwd, ...a) => stdoutOf("git", ["-C", cwd, ...a]).trim();
    const BACKLOG = [
      "# Backlog tracker",
      "",
      "## PRDs",
      "",
      "| PRD | Flags | After | Hot files | Doc and notes |",
      "| --- | ----- | ----- | --------- | ------------- |",
      "| `alpha` | — | — | — | [plan](alpha-plan.md) |",
      "| `beta` | hold (2026-11-21: waits on the user) | — | — | to write |",
      "",
      "## Items",
      "",
    ].join("\n");
    beforeAll(() => {
      base = join(root, "short-e2e");
      repo = join(base, "repo");
      stdoutOf("git", ["init", "-q", "-b", "dev", repo]);
      for (const [k, v] of [
        ["user.email", "test@example.com"],
        ["user.name", "Test"],
        ["commit.gpgsign", "false"],
      ])
        git(repo, "config", k, v);
      mkdirSync(join(repo, "plans"));
      writeFileSync(join(repo, "plans/backlog.md"), BACKLOG);
      writeFileSync(join(repo, ".gitignore"), ".loops/\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "chore: init");
      // Two worktrees: a PRD's and one of its slices.
      git(repo, "worktree", "add", "-q", join(repo, ".loops", "alpha"), "-b", "prd/alpha");
      git(repo, "worktree", "add", "-q", join(repo, ".loops", "alpha-1"), "-b", "slice/alpha/1");
      // A stuck session the dispatcher's stuck watch asked about.
      writeFileSync(
        join(repo, ".loops", ".dispatch.json"),
        JSON.stringify({
          stuck: { sessions: { "prd-alpha": { pid: 1, since: Date.now() - 45 * 60_000, askId: "a7" } } },
        }),
      );
      const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      for (const h of Object.keys(raw.hooks)) if (/^stack|^testDb$|^serve$/.test(h)) delete raw.hooks[h];
      delete raw.risaVersion;
      const config = join(base, "risa.json");
      writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
      // Listed, so the checkout's scripts take it for the project from its folder (find_repo).
      const machine = join(base, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
      for (const d of ["sessions", "asks"]) mkdirSync(join(base, d));
      env = {
        ...process.env,
        HOME: join(base, "home"),
        RISA_CONFIG: config,
        RISA_MACHINE_CONFIG: machine,
        RISA_DISPATCH_MAIN: repo,
        RISA_LEASE_ROOT: join(base, "leases"),
        RISA_BROWSER_LEASES: join(base, "leases/browser"),
        RISA_SESSIONS_DIR: join(base, "sessions"),
        RISA_ASKS_DIR: join(base, "asks"),
        RISA_REQUESTS_DIR: join(base, "requests"),
        RISA_USAGE_DIR: join(base, "usage"),
        RISA_NOTICES_DIR: join(base, "notices"),
        RISA_RUN_LOG: join(base, "none.jsonl"),
        RISA_CHECK_LOG: join(base, "none.log"),
      };
    });
    // This checkout's own scripts, run from the project's folder: no copy to make or compile.
    const status = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}) =>
      runGroup("bash", [join(HERE, "ls.sh"), ...args], {
        cwd: repo,
        encoding: "utf8",
        env: { ...env, ...extra },
        input: "",
        limit: 60,
      });

    it(
      "prints the counts, the hold, the dispatcher's line and the stuck session, and no worktree list",
      () => {
        const r = status(["--short"]);
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(r.stdout).toMatch(
          new RegExp(
            [
              "^PRD worktrees: 1 of \\d+ .*sessions live: 0",
              "Holds",
              "  beta: .*2026-11-21.*",
              "DISPATCHER: stopped.* dispatch",
              "stuck: prd-alpha .*45m.*a7.*",
              "$",
            ].join("\n"),
          ),
        );
        expect(r.stdout).not.toMatch(/^NAME /m);
        expect(r.stdout).not.toContain("slice/alpha/1");
        expect(r.stdout).not.toMatch(/^(load|disk|last): /m);
      },
      scaledWait(60_000),
    );

    // One run of plain status, its Node and git starts logged, for the cases that read it.
    describe("plain status", () => {
      let r, nodes, gits;
      beforeAll(() => {
        const dir = join(base, "count");
        mkdirSync(dir);
        [nodes, gits] = [join(dir, "nodes.log"), join(dir, "gits.log")];
        // Every Node that starts under status, a Node's own children included, names itself.
        writeFileSync(
          join(dir, "count.mjs"),
          `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(nodes)}, process.argv.slice(1).join(" ") + "\\n");\n`,
        );
        const realGit = stdoutOf("bash", ["-c", "command -v git"]).trim();
        writeFileSync(
          join(dir, "git"),
          `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>'${gits}'\nexec '${realGit}' "$@"\n`,
          { mode: 0o755 },
        );
        r = status([], {
          PATH: `${dir}:${process.env.PATH}`,
          NODE_OPTIONS: `--import ${join(dir, "count.mjs")}`,
          // Beside the worktrees, so the workers part reads them.
          RISA_SESSIONS_DIR: join(repo, ".loops", ".sessions"),
        });
      }, scaledWait(60_000));

      it("is as it was: the worktree list, and no short lines", () => {
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        expect(r.stdout).toMatch(/^NAME +SLOT +BRANCH/);
        expect(r.stdout).toMatch(/^alpha-1 +- +slice\/alpha\/1 /m);
        expect(r.stdout).toMatch(
          /\nPRD worktrees: 1 of \d+ \(.*\)\n\nHolds\n {2}beta: .*2026-11-21.*waits on the user\n/,
        );
        expect(r.stdout).toMatch(/\n\nDISPATCHER: stopped: /);
        expect(r.stdout).not.toMatch(/^(stuck|sessions live): /m);
        expect(r.stdout).not.toContain("slices in flight");
      });

      // RISA-4483: a dozen Nodes a status, and each worktree's git status read twice.
      it("starts at most two Nodes, and reads each worktree's git status once", () => {
        expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
        // Each folded part still prints.
        for (const line of [
          /^Holds\n {2}beta: /m,
          /^DISPATCHER: /m,
          /^USAGE: /m,
          /^load gate: /m,
          /^check leases: 0 of /m,
        ])
          expect(r.stdout).toMatch(line);
        // lib.sh's own reads of the two configs are cached after a machine's first command.
        const started = readFileSync(nodes, "utf8")
          .trim()
          .split("\n")
          .filter((l) => !/\/config\/(machine\.ts repo|config\.ts dump)\b/.test(l));
        expect(started.length, started.join("\n")).toBeGreaterThan(0);
        expect(started.length, started.join("\n")).toBeLessThanOrEqual(2);
        const reads = readFileSync(gits, "utf8")
          .split("\n")
          .filter((l) => / status --porcelain/.test(l));
        expect(reads.map((l) => l.split(" ")[1]).sort()).toEqual(
          ["alpha", "alpha-1"].map((n) => join(repo, ".loops", n)),
        );
      });
    });
  });
});

describe("the services part (services PRD, slice 5)", () => {
  const T0 = Date.parse("2026-12-01T08:00:00.000Z");
  /**
   * A temp main checkout with one commit, a project config declaring SERVICES, a
   * machine services file holding ENTRIES for MAIN (or REPOS as given), and a stub
   * launchctl that gives each service in UP pid 4242 and has no other loaded.
   */
  const setup = ({ services, entries, repos, up = ["web"] }) => {
    const dir = realpathSync(testTempDir("status-services-"));
    const main = join(dir, "main");
    mkdirSync(main);
    const git = (...a) =>
      stdoutOf("git", [
        "-C",
        main,
        "-c",
        "user.name=Sample",
        "-c",
        "user.email=sample@example.com",
        "-c",
        "commit.gpgsign=false",
        ...a,
      ]).trim();
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const head = git("rev-parse", "HEAD");
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const config = join(dir, "risa.json");
    writeFileSync(config, JSON.stringify({ ...raw, services }));
    const servicesFile = join(dir, "services.json");
    writeFileSync(servicesFile, JSON.stringify({ repos: repos ?? [{ path: main, services: entries }] }));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "launchctl"),
      `#!/bin/sh\ncase "$1 $2" in\n  ${up.map((n) => `"print "*service-${n}`).join("|")}) printf '%s\\n' "$2 = {" "\tpid = 4242" "}" ;;\n  *) exit 113 ;;\nesac\n`,
    );
    chmodSync(join(bin, "launchctl"), 0o755);
    const env = {
      ...process.env,
      HOME: join(dir, "home"),
      RISA_CONFIG: config,
      RISA_SERVICES_CONFIG: servicesFile,
      RISA_SERVICES_DIR: join(dir, "services"),
      RISA_LAUNCH_AGENTS_DIR: join(dir, "LaunchAgents"),
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCHCTL: join(bin, "launchctl"),
    };
    const state = (name, obj) => {
      mkdirSync(join(main, ".loops", ".services"), { recursive: true });
      writeFileSync(join(main, ".loops", ".services", `${name}.json`), JSON.stringify(obj));
    };
    return { dir, main, head, env, state };
  };
  const ENTRIES = { web: { port: 5175 }, api: { port: 5176 } };
  const DECLARED = { web: { command: "node web.mjs" }, api: { command: "node api.mjs" } };

  it("prints one line per service: up and current, and down", () => {
    const { main, head, env, state } = setup({ services: DECLARED, entries: ENTRIES });
    state("web", { startedAt: new Date(T0).toISOString(), sha: head });
    expect(servicesPart({ main, env, now: T0 + 3_600_000 })).toBe(
      "Services:\napi  :5176  down\nweb  :5175  up 1h0m  current\n\n",
    );
  });

  it("prints nothing when the machine has no entry for the checkout", () => {
    const { main, env } = setup({
      services: DECLARED,
      repos: [{ path: "/tmp/fictional/other", services: ENTRIES }],
    });
    expect(servicesPart({ main, env })).toBe("");
    expect(servicesPart({ main, env: { ...env, RISA_SERVICES_CONFIG: "" } })).toBe("");
  });

  it("prints one problem line for an entry naming a service the project doesn't declare", () => {
    const { main, env } = setup({ services: {}, entries: { web: { port: 5175 } } });
    const out = servicesPart({ main, env });
    expect(out.trimEnd()).not.toContain("\n");
    for (const word of [main, "services.web", "risa.json"]) expect(out).toContain(word);
  });

  it("is in the full status only, never the short one", () => {
    expect(Object.keys(PARTS)).toContain("services");
    expect(Object.keys(SHORT_PARTS)).not.toContain("services");
    const full = "DISPATCHER: running (pid 7), code current\n\nServices:\nweb  :5175  down\n\n";
    expect(shortStatus({ full, short: "sessions live: 0\n" })).not.toMatch(/Services|web/);
  });

  it("shares its health checks' bound: two slow ones still print, unhealthy", () => {
    // Each check would pass after 0.75 s: within the whole 1 s, but not within its half of it.
    const slow = { health: "sleep 0.75" };
    const { main, head, env, state } = setup({
      services: { web: { command: "node web.mjs", ...slow }, beta: { command: "node beta.mjs", ...slow } },
      entries: { web: { port: 5175 }, beta: { port: 5176 } },
      up: ["web", "beta"],
    });
    state("web", { startedAt: new Date(T0).toISOString(), sha: head });
    state("beta", { startedAt: new Date(T0).toISOString(), sha: head });
    const read = serviceLines({ main, env: { ...process.env, ...env }, now: Date.now(), healthMs: 1000 });
    expect(read.problems).toEqual([]);
    expect(read.lines).toEqual([
      expect.stringMatching(/^beta {2}:5176 {2}up \S+ {2}unhealthy {2}current$/),
      expect.stringMatching(/^web {2}:5175 {2}up \S+ {2}unhealthy {2}current$/),
    ]);
    // The part's own bound and the serve lines' 5 s fit the bound status gives the part.
    expect(SERVICES_HEALTH_MS + 5000).toBeLessThan(PART_BOUND_S * 1000);
  });
});

describe("status --json (RISA-2904)", () => {
  it(
    "lists the live sessions with kind, topic and slice number, and leaves the text part as it was",
    async () => {
      const dir = join(root, "json-sessions");
      mkdirSync(dir);
      // Live: this test's own process, started when ps says it did.
      const started = new Date(processOf(process.pid).startedMs).toISOString();
      const write = (name, fields) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(fields));
      write("slice-fixes-x-12", { pid: process.pid, kind: "slice", topic: "fixes-x", started });
      write("prd-fixes-x", { pid: process.pid, kind: "prd", topic: "fixes-x", started });
      write("slice-fixes-x-11", {
        pid: process.pid,
        kind: "slice",
        topic: "fixes-x",
        started,
        ended: started,
      });
      const env = { ...process.env, RISA_SESSIONS_DIR: dir, RISA_ASKS_DIR: join(root, "missing") };
      const r = runGroup(process.execPath, [join(HERE, "status-extra.ts"), "--json"], {
        encoding: "utf8",
        env,
        limit: 60,
      });
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.skipped).toEqual([]);
      expect(Array.isArray(out.workers)).toBe(true);
      const byName = Object.fromEntries(out.sessions.map((s) => [s.name, s]));
      expect(Object.keys(byName).sort()).toEqual(["prd-fixes-x", "slice-fixes-x-12"]);
      expect(byName["slice-fixes-x-12"]).toMatchObject({ kind: "slice", topic: "fixes-x", slice: 12 });
      expect(byName["prd-fixes-x"]).toMatchObject({ kind: "prd", topic: "fixes-x", slice: null });
      expect(byName["prd-fixes-x"].context).toHaveProperty("limit");
      // The text part: the same live rows in its table, no JSON.
      const text = await partText("sessions", env);
      const rows = text.split("\n").slice(1).filter(Boolean);
      expect(rows.map((l) => l.split(/\s+/)[0]).sort()).toEqual([
        "prd-fixes-x",
        "slice-fixes-x-11",
        "slice-fixes-x-12",
      ]);
      expect(() => JSON.parse(text)).toThrow();
    },
    scaledWait(60_000),
  );
});
