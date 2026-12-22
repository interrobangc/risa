// `risa job`'s command line: its usage, `run` and its `--timeout`, `bin/risa`, and the tooling
// record's module. The other `risa job` cases are in job*.test.mjs beside it.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { describe, expect, it } from "vitest";
import { readRecord, readRecords } from "../jobs/door.ts";
import { RISA, cli, dir, env, held, letGo, seconds, startJob, useJobs } from "./job-fixture.ts";

useJobs();

describe("risa job", () => {
  it("gives its usage on no or an unknown subcommand", () => {
    for (const args of [[], ["nope"], ["start", "true"]]) {
      const r = cli(args);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(/usage: risa job/);
    }
  });

  it("wait with no or an empty id exits 1 with the usage on stderr, through bin/risa (RISA-1495)", () => {
    for (const args of [["job", "wait"], ["job", "wait", ""], ["job", "wait", "--timeout", "5"], ["job"]]) {
      const r = spawnSync(RISA, args, { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toMatch(/usage: risa job/);
      expect(r.stdout).toBe("");
    }
  });

  it("refuses --timeout on start and agent, naming job run and job wait, and writes no record (RISA-1466)", () => {
    for (const sub of ["start", "agent"]) {
      const r = cli([sub, "--timeout", "5", "--", "true"]);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(/--timeout belongs to job run and job wait <id>/);
      expect(readdirSync(dir)).toEqual([]);
    }
    const bad = cli(["run", "--timeout", "soon", "--", "true"]);
    expect(bad.status).toBe(1);
    expect(bad.err).toMatch(/--timeout soon: give seconds/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("run --timeout says a running job still runs and exits 75; a later wait gets its code", () => {
    const r = cli([
      "run",
      "--label",
      "slow",
      "--timeout",
      seconds(1),
      "--",
      "bash",
      "-c",
      `echo started; ${held()}; exit 6`,
    ]);
    const id = r.err.replace(/^job /, "");
    expect(r.status).toBe(75);
    expect(r.out).toBe(`job ${id}\nstarted\njob ${id} still running: risa job wait ${id} again\n`);
    expect(readRecord(dir, id)).toMatchObject({ state: "running", label: "slow" });
    letGo();
    const w = cli(["wait", id]);
    expect(w.status).toBe(6);
    expect(w.out).toBe("started\n");
  });

  it("run --timeout on a quick command exits with its code", () => {
    const r = cli(["run", "--timeout", seconds(5), "--", "bash", "-c", "echo hi; exit 3"]);
    expect(r.status).toBe(3);
    expect(r.out).toBe(`${r.err}\nhi\n`);
  });

  it("run prints its id first on stdout, before the command's output, as well as on stderr (RISA-1629)", () => {
    const r = cli(["run", "--", "bash", "-c", "echo one; echo two; exit 5"]);
    expect(r.status).toBe(5);
    const [id] = readRecords(dir).map((j) => j.id);
    expect(r.out.split("\n")).toEqual([`job ${id}`, "one", "two", ""]);
    expect(r.err).toBe(`job ${id}`);
    expect(cli(["wait", id]).status).toBe(5);
  });

  it("runs through bin/risa", () => {
    const id = startJob(["--", "true"]);
    const r = spawnSync(RISA, ["job", "list", "--all"], { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(id);
  });
});

describe("the tooling record's module (RISA-2432)", () => {
  it("a broken one fails the job, naming it; a missing one runs the job unrecorded", () => {
    const repo = join(dir, "copy");
    copyLoops(repo, { roots: ["loops/dispatch/job.ts"] });
    const job = join(repo, "loops", "dispatch", "job.ts");
    writeFileSync(join(repo, "loops", "tooling-record.mjs"), "export const broken = ;\n");
    const broken = spawnSync("node", [job, "run", "--", "true"], { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
    expect(broken.status, broken.stderr).not.toBe(0);
    expect(broken.stdout).toContain("tooling-record.mjs didn't load");
    rmSync(join(repo, "loops", "tooling-record.mjs"));
    const missing = spawnSync("node", [job, "run", "--", "true"], { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
    expect(missing.status, missing.stdout + missing.stderr).toBe(0);
  });
});
