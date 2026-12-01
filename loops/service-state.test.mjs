import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isFailing, serviceLine, stateOf, uptime } from "./service-state.mjs";
import { testTempDir } from "./test-temp.mjs";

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
    const t = Date.now();
    expect(healthy("exec sleep 5", 300)).toBe(false);
    expect(Date.now() - t).toBeLessThan(4000);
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
  });
  it("does not hold for up with healthy true or null", () => {
    expect(isFailing({ ...base, healthy: true })).toBe(false);
    expect(isFailing({ ...base, healthy: null })).toBe(false);
  });
});
