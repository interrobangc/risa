import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isFailing, serviceLine, stateOf, uptime } from "./service-state.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";

const GIT = ["-c", "user.name=Sample", "-c", "user.email=sample@example.com", "-c", "commit.gpgsign=false"];

/** A temp main checkout with one commit; returns its dir and a commit maker. */
function mainCheckout() {
  const main = testTempDir("service-state-");
  const git = (...args) => execFileSync("git", ["-C", main, ...GIT, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  const commit = (msg) => {
    git("commit", "-q", "--allow-empty", "-m", msg);
    return git("rev-parse", "HEAD");
  };
  commit("first");
  return { main, commit };
}

const record = (main, extra = {}) => ({
  name: "web",
  label: "com.sample.service-web",
  command: "node server.mjs",
  health: null,
  needs: [],
  port: 5175,
  serve: [],
  atLogin: false,
  env: {},
  origins: [],
  main,
  ...extra,
});

const writeState = (main, name, obj) => {
  mkdirSync(join(main, ".loops", ".services"), { recursive: true });
  writeFileSync(join(main, ".loops", ".services", `${name}.json`), JSON.stringify(obj));
};

/** A fake host: PIDS maps a label to its pid. */
const fakeHost = (pids = {}) => ({ pidOf: (label) => pids[label] ?? null });

describe("stateOf", () => {
  it("reports up and current with a pid and a state file, and behind after a new commit", () => {
    const { main, commit } = mainCheckout();
    const sha = commit("second");
    const startedAt = "2026-12-01T08:00:00.000Z";
    writeState(main, "web", { startedAt, sha });
    const svc = record(main);
    const host = fakeHost({ [svc.label]: 4242 });
    expect(stateOf(svc, { host })).toEqual({
      up: true,
      pid: 4242,
      startedAt,
      sha,
      current: true,
      healthy: null,
      waitingOn: null,
      backoffUntil: null,
    });
    commit("third");
    const later = stateOf(svc, { host });
    expect(later.up).toBe(true);
    expect(later.current).toBe(false);
  });

  it("reports down with no pid", () => {
    const { main } = mainCheckout();
    writeState(main, "web", { startedAt: "2026-12-01T08:00:00.000Z", sha: "abc" });
    const state = stateOf(record(main, { health: "exit 0" }), { host: fakeHost() });
    expect(state.up).toBe(false);
    expect(state.pid).toBe(null);
    expect(state.healthy).toBe(null);
  });

  it("reports not up and carries waitingOn from the state file", () => {
    const { main } = mainCheckout();
    writeState(main, "web", { waitingOn: "docker ps", at: "2026-12-01T08:00:00.000Z" });
    const svc = record(main);
    const state = stateOf(svc, { host: fakeHost({ [svc.label]: 99 }) });
    expect(state.up).toBe(false);
    expect(state.waitingOn).toBe("docker ps");
  });

  it("reads healthy from the health command's exit code, with PORT set", () => {
    const { main } = mainCheckout();
    writeState(main, "web", {});
    const host = fakeHost({ "com.sample.service-web": 1 });
    const healthy = (health, boundMs) => stateOf(record(main, { health }), { host, boundMs }).healthy;
    expect(healthy('test "$PORT" = 5175')).toBe(true);
    expect(healthy("exit 3")).toBe(false);
    expect(healthy(null)).toBe(null);
    // Past its bound it reads unhealthy: unbounded, the command would end 0, healthy.
    expect(healthy("exec sleep 5", 300)).toBe(false);
  });

  it("runs the health command with the record's env", () => {
    const { main } = mainCheckout();
    writeState(main, "web", {});
    const host = fakeHost({ "com.sample.service-web": 1 });
    const health = 'test "$ORIGIN" = https://web.example.test && test "$RISA_SERVICE" = web';
    const env = { ORIGIN: "https://web.example.test" };
    expect(stateOf(record(main, { health, env }), { host }).healthy).toBe(true);
    expect(stateOf(record(main, { health }), { host }).healthy).toBe(false);
  });

  it("reports backoffUntil while it is in the future, and down once it has passed", () => {
    const { main } = mainCheckout();
    const now = Date.parse("2026-12-01T11:00:00.000Z");
    const svc = record(main, { health: "exit 0" });
    writeState(main, "web", { starts: [now - 60_000], backoffUntil: now + 120_000 });
    const backing = stateOf(svc, { host: fakeHost(), now });
    expect(backing.backoffUntil).toBe(now + 120_000);
    expect(backing.up).toBe(false);
    expect(isFailing(backing)).toBe(true);
    expect(serviceLine(svc, backing, now)).toMatch(/^web {2}:5175 {2}backing off until \d\d:\d\d$/);
    // The wrapper's pid lives on while it sleeps: still backing off, not up.
    const sleeping = stateOf(svc, { host: fakeHost({ [svc.label]: 7 }), now });
    expect(sleeping.up).toBe(false);
    expect(sleeping.healthy).toBe(null);
    expect(sleeping.backoffUntil).toBe(now + 120_000);
    writeState(main, "web", { starts: [now - 60_000], backoffUntil: now - 1000 });
    const past = stateOf(svc, { host: fakeHost(), now });
    expect(past.backoffUntil).toBe(null);
    expect(serviceLine(svc, past, now)).toBe("web  :5175  down");
  });
});

describe("stateOf for a worktree copy", () => {
  /** A temp main checkout and a worktree of it one commit ahead, with a copy record. */
  function copySetup(extra = {}) {
    const { main, commit } = mainCheckout();
    const mainHead = commit("second");
    const dir = join(testTempDir("service-state-wt-"), "feature-x");
    execFileSync("git", ["-C", main, ...GIT, "worktree", "add", "-q", "-b", "feature-x", dir], {
      encoding: "utf8",
    });
    execFileSync("git", ["-C", dir, ...GIT, "commit", "-q", "--allow-empty", "-m", "branch"]);
    const wtHead = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const svc = record(main, {
      name: "web@feature-x",
      base: "web",
      label: "com.sample.service-web.feature-x",
      dir,
      port: 5300,
      ...extra,
    });
    return { main, dir, mainHead, wtHead, svc, host: fakeHost({ [svc.label]: 77 }) };
  }

  it("reads the copy's state from the worktree's state file, not the main checkout's", () => {
    const { main, dir, wtHead, svc, host } = copySetup();
    writeState(main, "web@feature-x", { waitingOn: "docker ps", at: "2026-12-01T08:00:00.000Z" });
    writeState(dir, "web@feature-x", { startedAt: "2026-12-01T09:00:00.000Z", sha: wtHead });
    const state = stateOf(svc, { host });
    expect(state.up).toBe(true);
    expect(state.waitingOn).toBe(null);
    expect(state.startedAt).toBe("2026-12-01T09:00:00.000Z");
  });

  it("calls a copy up on its worktree's HEAD current, not behind", () => {
    const { dir, mainHead, wtHead, svc, host } = copySetup();
    expect(wtHead).not.toBe(mainHead);
    writeState(dir, "web@feature-x", { startedAt: "2026-12-01T09:00:00.000Z", sha: wtHead });
    expect(stateOf(svc, { host }).current).toBe(true);
    writeState(dir, "web@feature-x", { startedAt: "2026-12-01T09:00:00.000Z", sha: mainHead });
    expect(stateOf(svc, { host }).current).toBe(false);
  });

  it("runs the copy's health command in the worktree", () => {
    const { main, dir, svc, host } = copySetup();
    writeState(dir, "web@feature-x", {});
    writeFileSync(join(dir, "only-here"), "");
    expect(stateOf({ ...svc, health: "test -f only-here" }, { host }).healthy).toBe(true);
    writeFileSync(join(main, "only-main"), "");
    expect(stateOf({ ...svc, health: "test -f only-main" }, { host }).healthy).toBe(false);
  });

  it("reads a main record whose dir is its main checkout as before", () => {
    const { main, mainHead } = copySetup();
    writeState(main, "web", { startedAt: "2026-12-01T08:00:00.000Z", sha: mainHead });
    writeFileSync(join(main, "only-main"), "");
    const svc = record(main, { dir: main, health: "test -f only-main" });
    const state = stateOf(svc, { host: fakeHost({ [svc.label]: 5 }) });
    expect(state).toMatchObject({ up: true, sha: mainHead, current: true, healthy: true });
  });
});

describe("serviceLine", () => {
  const svc = { name: "web", port: 5175 };
  const now = Date.parse("2026-12-01T11:12:30.000Z");
  const up = {
    up: true,
    pid: 1,
    startedAt: "2026-12-01T08:00:00.000Z",
    sha: "0123456789abcdef",
    current: true,
    healthy: true,
    waitingOn: null,
    backoffUntil: null,
  };

  it("gives the up, down, waiting, unhealthy and behind forms", () => {
    expect(serviceLine(svc, up, now)).toBe("web  :5175  up 3h12m  healthy  current");
    expect(serviceLine(svc, { ...up, up: false, pid: null }, now)).toBe("web  :5175  down");
    expect(serviceLine(svc, { ...up, up: false, waitingOn: "docker ps" }, now)).toBe(
      "web  :5175  waiting on docker ps",
    );
    expect(serviceLine(svc, { ...up, healthy: false }, now)).toBe("web  :5175  up 3h12m  unhealthy  current");
    expect(serviceLine(svc, { ...up, current: false, healthy: null }, now)).toBe(
      "web  :5175  up 3h12m  behind 0123456",
    );
  });

  it("prints backing off until the local HH:MM in place of down", () => {
    const until = new Date(2026, 11, 1, 9, 5).getTime();
    expect(serviceLine(svc, { ...up, up: false, pid: null, backoffUntil: until }, now)).toBe(
      "web  :5175  backing off until 09:05",
    );
  });

  it("appends the first origin only", () => {
    const origins = ["https://web.example.test", "http://web.sample.test"];
    expect(serviceLine({ ...svc, origins }, up, now)).toBe(
      "web  :5175  up 3h12m  healthy  current  https://web.example.test",
    );
    expect(serviceLine({ ...svc, origins }, { ...up, up: false, pid: null }, now)).toBe(
      "web  :5175  down  https://web.example.test",
    );
  });

  it("writes uptimes short", () => {
    expect(uptime(45_000)).toBe("45s");
    expect(uptime(12 * 60_000)).toBe("12m");
    expect(uptime((2 * 24 + 5) * 3_600_000)).toBe("2d5h");
  });
});

describe("isFailing", () => {
  const base = { up: true, pid: 1, startedAt: null, sha: null, current: null, waitingOn: null };
  it("holds for down, waiting and unhealthy", () => {
    expect(isFailing({ ...base, up: false, pid: null, healthy: null })).toBe(true);
    expect(isFailing({ ...base, up: false, waitingOn: "docker ps", healthy: null })).toBe(true);
    expect(isFailing({ ...base, healthy: false })).toBe(true);
    expect(isFailing({ ...base, up: false, backoffUntil: Date.now() + 1000, healthy: null })).toBe(true);
  });
  it("does not hold for up with healthy true or null", () => {
    expect(isFailing({ ...base, healthy: true })).toBe(false);
    expect(isFailing({ ...base, healthy: null })).toBe(false);
  });
});
