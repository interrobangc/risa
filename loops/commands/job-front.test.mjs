// `risa job start` with a landing: which command is waited on until it says it has begun
// (jobs/control.ts), on a stand-in `risa` that says so once a file is there.
// Tests ./job-front.ts
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { dir, env, until, useJobs } from "../jobs/job-fixture.ts";
import { readRecord } from "../jobs/record.ts";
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
    await until(() => told.includes("started; its id comes"));
    expect(said).toBe("");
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
