// `risa job start` with a landing: which command is waited on until it says it has begun
// (jobs/control.ts), on a stand-in `risa` that says so once a file is there.
// Tests ./job-front.ts
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { dir, env, until, useJobs } from "../jobs/job-fixture.ts";
import { readRecord, readRecords } from "../jobs/record.ts";
import { runGroup, spawnGroup } from "../test-support/test-temp.mjs";

useJobs();
const FRONT = new URL("./job-front.ts", import.meta.url).pathname;

/** @type {string} */ let risa;
beforeEach(() => {
  risa = join(dir, "risa");
  writeFileSync(
    risa,
    `#!/bin/bash\n[[ -z $RISA_JOB_BEGUN ]] || { until [[ -e "${dir}/held" ]]; do sleep 0.05; done; touch "$RISA_JOB_BEGUN"; }\necho "ran $*"\n`,
  );
  chmodSync(risa, 0o755);
});
/** @param {string[]} cmd */
const start = (...cmd) => {
  const own = /** @type {NodeJS.ProcessEnv} */ ({ ...env });
  return spawnGroup(process.execPath, [FRONT, "start", "--", ...cmd], { cwd: dir, env: own });
};

it("a landing's id comes only once it has begun, however the command is named", async () => {
  for (const words of [[risa], [risa, "--no-pin"]]) {
    const child = start(...words, "check-and-land", "lamp", "-m", "feat: a lamp");
    let [said, told] = ["", ""];
    child.stdout.on("data", (/** @type {Buffer} */ d) => (said += d));
    child.stderr.on("data", (/** @type {Buffer} */ d) => (told += d));
    const ended = new Promise((resolve) => child.on("close", resolve));
    await until(() => told.includes("its id comes once"));
    const [held] = readRecords(dir).filter((r) => r.state === "running");
    expect([said, told.includes(held.id)]).toEqual(["", false]);
    writeFileSync(join(dir, "held"), "");
    expect(await ended).toBe(0);
    const id = said.trim();
    expect(readRecord(dir, id).cmd).toEqual([...words, "check-and-land", "lamp", "-m", "feat: a lamp"]);
    expect(existsSync(join(dir, `${id}.d`, "begun"))).toBe(true);
    runGroup("rm", [join(dir, "held")]);
  }
});

it("a command that only names it is started as any other, its words untouched", async () => {
  for (const cmd of [
    ["git", "grep", "check-and-land"],
    [risa, "land", "check-and-land"],
    ["echo", "risa", "check-and-land"],
  ]) {
    const r = runGroup(process.execPath, [FRONT, "start", "--", ...cmd], {
      ...{ cwd: dir, encoding: "utf8" },
      env: /** @type {NodeJS.ProcessEnv} */ ({ ...env }),
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("begun");
    const id = r.stdout.trim();
    expect(readRecord(dir, id).cmd).toEqual(cmd);
    expect(existsSync(join(dir, `${id}.d`))).toBe(false);
  }
});

/** The front run to its end on ARGS, with MORE in its environment. @param {string[]} args @param {object} [more] */
const front = (args, more = {}) =>
  runGroup(process.execPath, [FRONT, ...args], {
    ...{ cwd: dir, encoding: "utf8" },
    env: /** @type {NodeJS.ProcessEnv} */ ({ ...env, ...more }),
  });

it("a run's timeout holds while its landing hasn't begun: 75, the job going on", () => {
  const r = front(["run", "--timeout", "1", "--", risa, "check-and-land", "lamp"]);
  expect(r.status, r.stderr).toBe(75);
  expect(r.stderr).toContain("hasn't begun yet");
  expect(readRecords(dir).map((j) => j.state)).toEqual(["running"]);
});

it("a landing by a name only an unreadable config could tell is refused, nothing started", () => {
  const config = join(dir, "risa.json");
  writeFileSync(config, "{ half");
  const r = front(["start", "--", "pnpm", "lamps", "check-and-land", "lamp"], { RISA_CONFIG: config });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("is a landing can't be read");
  expect(readRecords(dir)).toEqual([]);
});

describe("a heavy command (RISA-5772)", () => {
  /** A stand-in `vitest`, with a lease root of the test's. */
  const stand = () => {
    const vitest = join(dir, "vitest");
    writeFileSync(
      vitest,
      `#!/bin/bash\ncat "$RISA_LEASE_ROOT"/check/*/name 2>/dev/null\necho "ran $*"\nexit 3\n`,
    );
    chmodSync(vitest, 0o755);
    const more = { RISA_LEASES: "", RISA_LEASE_ROOT: join(dir, "leases"), RISA_FREE_CORES: "", RISA_CHECK_STATE: "", RISA_LEASE_HELD: "" }; // prettier-ignore
    return { vitest, more };
  };

  it("runs under a check lease, its own words kept, its exit passed on", () => {
    const { vitest, more } = stand();
    const r = front(["run", "--", vitest, "run", "apps/web"], more);
    expect([r.status, r.stderr], r.stdout).toEqual([3, expect.stringContaining("waits its turn")]);
    expect(r.stdout).toMatch(/^check=.*vitest run apps\/web$/m);
    expect(r.stdout).toContain("ran run apps/web");
    const [job] = readRecords(dir);
    expect(job.shown).toEqual([vitest, "run", "apps/web"]);
  });

  it("starts at once when it is light, leases are off, or its caller holds one", () => {
    const { vitest, more } = stand();
    for (const [words, set] of /** @type {[string[], object][]} */ ([
      [["run", "apps/web/a.test.ts"], more],
      [["run", "apps/web"], { ...more, RISA_LEASES: "off" }],
      [["run", "apps/web"], { ...more, RISA_FREE_CORES: "2" }],
    ])) {
      const r = front(["run", "--", vitest, ...words], set);
      expect([r.status, r.stderr.includes("waits its turn"), /^check=/m.test(r.stdout)]).toEqual([3, false, false]); // prettier-ignore
    }
  });
});
