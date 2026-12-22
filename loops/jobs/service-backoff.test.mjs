// Crash-loop backoff (service-backoff.ts) and the wrapper's use of it (service-run.sh),
// against a temp git repo as the main checkout. No test sleeps: the wrapper runs with
// RISA_SERVICE_BACKOFF_SLEEP=0.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KEEP_MS, nextDelay, policyOf, record, recordStart } from "./service-backoff.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const NOW = Date.parse("2026-12-01T08:00:00.000Z");
const MIN = 60 * 1000;
/** The defaults. */
const POLICY = { starts: 5, windowMinutes: 5, firstWaitSeconds: 30, maxWaitSeconds: 600 };

/** N starts ending at NOW, STEP ms apart. */
const startsOf = (n, step = 10 * 1000) => Array.from({ length: n }, (_, i) => NOW - (n - 1 - i) * step);

describe("nextDelay", () => {
  it("is 0 under 5 starts in 5 minutes, then 30 s doubling per start, capped at 600 s", () => {
    expect(nextDelay(startsOf(4), NOW, POLICY)).toBe(0);
    expect(nextDelay(startsOf(5), NOW, POLICY)).toBe(30);
    expect(nextDelay(startsOf(7), NOW, POLICY)).toBe(120);
    expect(nextDelay(startsOf(20), NOW, POLICY)).toBe(600);
  });

  it("counts only the starts in the last 5 minutes", () => {
    expect(nextDelay(startsOf(6, 1.8 * MIN), NOW, POLICY)).toBe(0);
  });
});

describe("the settings", () => {
  it("are the defaults where no config sets them, else the project's", () => {
    const dir = testTempDir("service-backoff-policy-");
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const file = join(dir, "risa.json");
    const env = { HOME: dir, RISA_MACHINE_CONFIG: join(dir, "machine.json"), RISA_CONFIG: file };
    writeFileSync(file, JSON.stringify(config));
    expect(policyOf(env, dir)).toEqual(POLICY);
    config.jobs = { serviceRestart: { starts: 2, firstWaitSeconds: 7 } };
    writeFileSync(file, JSON.stringify(config));
    const policy = policyOf(env, dir);
    expect(policy).toEqual({ ...POLICY, starts: 2, firstWaitSeconds: 7 });
    expect([1, 2, 3].map((n) => nextDelay(startsOf(n), NOW, policy))).toEqual([0, 7, 14]);
  });
});

describe("recordStart", () => {
  it("appends now and prunes starts older than 10 minutes, keeping other fields", () => {
    const state = {
      startedAt: "x",
      starts: [NOW - KEEP_MS - 1, NOW - 11 * MIN, NOW - 9 * MIN, NOW - MIN, "bad"],
    };
    expect(recordStart(state, NOW, POLICY)).toEqual({
      startedAt: "x",
      starts: [NOW - 9 * MIN, NOW - MIN, NOW],
    });
    expect(state.starts).toHaveLength(5);
    expect(recordStart({}, NOW, POLICY)).toEqual({ starts: [NOW] });
  });
});

describe("record", () => {
  it("writes backoffUntil when the delay is above 0 and drops it otherwise; a bad file is {}", () => {
    const dir = testTempDir("service-backoff-");
    const file = join(dir, "web.json");
    writeFileSync(file, "not json");
    expect(record(file, POLICY, NOW)).toEqual({ delay: 0, starts: [NOW] });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ starts: [NOW] });
    writeFileSync(file, JSON.stringify({ starts: startsOf(4).map((t) => t - 1000) }));
    expect(record(file, POLICY, NOW).delay).toBe(30);
    expect(JSON.parse(readFileSync(file, "utf8")).backoffUntil).toBe(NOW + 30 * 1000);
    writeFileSync(file, JSON.stringify({ backoffUntil: NOW, starts: [] }));
    record(file, POLICY, NOW);
    expect(JSON.parse(readFileSync(file, "utf8")).backoffUntil).toBeUndefined();
  });
});

describe("service-run.sh backoff", () => {
  const RUN = join(HERE, "service-run.sh");
  const checkout = () => {
    const main = testTempDir("service-backoff-main-");
    const git = (/** @type {string[]} */ a) =>
      spawnSync("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
    git(["init", "-q"]);
    git(["commit", "-q", "--allow-empty", "-m", "first"]);
    return main;
  };
  const run = (/** @type {string} */ main, /** @type {string[]} */ args, extra = {}) =>
    runGroup("bash", [RUN, main, "web", ...args], {
      cwd: main,
      encoding: "utf8",
      limit: 30,
      env: { ...process.env, PORT: "5175", RISA_SERVICE: "web", RISA_SERVICE_BACKOFF_SLEEP: "0", ...extra },
    });
  const dir = (/** @type {string} */ main) => join(main, ".loops", ".services");
  const state = (/** @type {string} */ main) => JSON.parse(readFileSync(join(dir(main), "web.json"), "utf8"));

  it("six crashing starts keep six starts, log the delay and drop backoffUntil on start", () => {
    const main = checkout();
    for (let i = 0; i < 6; i++) expect(run(main, ["--", "exit 1"]).status).toBe(1);
    const s = state(main);
    expect(s.starts).toHaveLength(6);
    expect(s.startedAt).toBeDefined();
    expect(s.backoffUntil).toBeUndefined();
    const log = readFileSync(join(dir(main), "web.log"), "utf8");
    expect(log).toContain("service-run: web backs off 30 s");
    expect(log).toContain("service-run: web backs off 60 s");
  });

  it("says in the service's log that its settings weren't read, when the config doesn't load", () => {
    const main = checkout();
    const file = join(main, "risa.json");
    writeFileSync(file, "{ not json");
    expect(run(main, ["--", "exit 0"], { RISA_CONFIG: file }).status).toBe(0);
    expect(readFileSync(join(dir(main), "web.log"), "utf8")).toMatch(
      /jobs\.serviceRestart\.starts: a config didn't load/,
    );
    expect(state(main).starts).toHaveLength(1);
  });

  it("keeps starts beside waitingOn after a failing precheck", () => {
    const main = checkout();
    mkdirSync(dir(main), { recursive: true });
    writeFileSync(join(dir(main), "web.json"), JSON.stringify({ starts: [Date.now() - MIN] }));
    expect(run(main, ["--need", "false", "--", "exit 0"]).status).toBe(1);
    const s = state(main);
    expect(s.waitingOn).toBe("false");
    expect(s.starts).toHaveLength(2);
    expect(s.backoffUntil).toBeUndefined();
  });
});
