// `risa job`'s command line: its usage, `run` and its `--timeout`, and `bin/risa`. The other `risa
// job` cases are in the tests beside it.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jobsIn } from "../test-support/job-record.ts";
import { readRecord, readRecords } from "./door.ts";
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
      const r = spawnSync(RISA, ["job", sub, "--timeout", "5", "--", "true"], { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/--timeout belongs to job run and job wait <id>/);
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
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ state: "running", label: "slow" });
    letGo();
    const w = cli(["wait", id]);
    expect(w.status).toBe(6);
    expect(w.out).toBe("started\n");
  });

  it("run --timeout on a quick command exits with its code", () => {
    const r = cli(["run", "--timeout", seconds(5), "--", "bash", "-c", "echo hi; exit 3"]);
    expect(r.status).toBe(3);
    const [first, last] = r.err.split("\n");
    expect(r.out).toBe(`${first}\nhi\n`);
    expect(last).toBe(`${first}: failed, exit 3`);
  });

  it("run prints its id first on stdout, before the command's output, as well as on stderr (RISA-1629)", () => {
    const r = cli(["run", "--", "bash", "-c", "echo one; echo two; exit 5"]);
    expect(r.status).toBe(5);
    const [id] = readRecords(jobsIn(dir)).map((j) => j.id);
    expect(r.out.split("\n")).toEqual([`job ${id}`, "one", "two", ""]);
    // A failure is the last line said: a pipe after the command hides its exit (RISA-4736).
    expect(r.err).toBe(`job ${id}\njob ${id}: failed, exit 5`);
    expect(cli(["run", "--", "true"]).err).not.toContain("exit");
    expect(cli(["wait", id]).status).toBe(5);
  });

  it("runs through bin/risa", () => {
    const id = startJob(["--", "true"]);
    const r = spawnSync(RISA, ["job", "list", "--all"], { encoding: "utf8", env }); // raw-child: a synchronous CLI call that returns before the case goes on
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(id);
  });
});
