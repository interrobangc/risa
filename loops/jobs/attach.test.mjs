// `risa job`: a second start of a running command attaching to its twin, and what keeps them apart.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { describe, expect, it } from "vitest";
import { isTwin, readRecord, readRecords } from "./record.ts";
import {
  CLI,
  cli,
  dir,
  env,
  held,
  letGo,
  seconds,
  startJob,
  until,
  useJobs,
} from "../dispatch/job-fixture.ts";

useJobs();

describe("risa job", () => {
  it("a second run of a running command in the same checkout attaches to it (RISA-1443)", async () => {
    const marker = join(dir, "starts");
    const cmd = ["bash", "-c", `echo x >> ${marker}; echo hi; ${held()}; exit 4`];
    const first = startJob(["--label", "slice check", "--", ...cmd]);
    const t = cli(["start", "--", ...cmd]);
    expect(t.status).toBe(0);
    expect(t.out.trim()).toBe(first);
    expect(t.err).toBe(`job ${first} (already running: attached)`);
    const args = ["run", "--label", "slice check", "--timeout", seconds(10), "--", ...cmd];
    const r = spawnGroup("node", [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    r.stdout?.on("data", (d) => (out += d));
    r.stderr?.on("data", (d) => (err += d));
    const code = new Promise((done) => r.on("close", done));
    // The job ends only once the run has said which job it follows (RISA-3896).
    await until(() => err.includes("\n") || r.exitCode !== null);
    letGo();
    expect(await code).toBe(4);
    expect(err).toBe(`job ${first} (already running: attached)\n`);
    // The twin's id first on stdout, before its log (RISA-1629).
    expect(out).toBe(`job ${first}\nhi\n`);
    expect(readRecords(dir).map((j) => j.id)).toEqual([first]);
    expect(readFileSync(marker, "utf8")).toBe("x\n");
    // Ended: the same command starts a new job.
    const again = startJob(["--", ...cmd]);
    expect(again).not.toBe(first);
  });

  it("attaches only to a running twin made at the same commit (RISA-1488)", () => {
    const repo = tempDir("risa-jobs-head-");
    const git = (/** @type {string[]} */ args) =>
      expect(spawnSync("git", args, { cwd: repo, encoding: "utf8" }).status).toBe(0); // raw-child: a short git call that returns before the case goes on
    const commit = () =>
      git([
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
      ]);
    git(["init", "-q"]);
    commit();
    const cmd = ["bash", "-c", "sleep 30"];
    const atA = startJob(["--", ...cmd], {}, repo);
    const headA = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim(); // raw-child: a short git call that returns before the case goes on
    expect(readRecord(dir, atA).head).toBe(headA);
    const again = cli(["start", "--", ...cmd], {}, repo);
    expect(again.out.trim()).toBe(atA);
    expect(again.err).toBe(`job ${atA} (already running: attached)`);
    commit();
    const atB = cli(["start", "--", ...cmd], {}, repo);
    expect(atB.status, atB.err).toBe(0);
    expect(atB.out.trim()).not.toBe(atA);
    expect(atB.err).toBe("");
    expect(readRecords(dir).map((j) => j.id)).toEqual([atA, atB.out.trim()]);
    removeTemp(repo);
    const job = { owner: "main", checkout: null, cwd: "/", cmd: ["true"], then: "" };
    const record = { kind: "command", owner: "main", cwd: "/", cmd: ["true"] };
    expect(isTwin({ ...record, head: "a" }, { ...job, head: "b" })).toBe(false);
    expect(isTwin({ ...record, head: "a" }, { ...job, head: "a" })).toBe(true);
    expect(isTwin(record, { ...job, head: null })).toBe(true);
    expect(isTwin(record, { ...job, head: "a" })).toBe(false);
  });

  it("a different command, follow-up or --rearm starts its own job beside a running one", () => {
    const first = startJob(["--", "sleep", "30"]);
    const ids = [
      startJob(["--", "sleep", "31"]),
      startJob(["--then", "true", "--", "sleep", "30"]),
      startJob(["--rearm", "--", "sleep", "30"]),
    ];
    expect(new Set([first, ...ids]).size).toBe(4);
  });
});
