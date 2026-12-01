// A landing never waits on a timer (RISA-1340): one that finds no batch ahead leads its
// window at once and lands as a batch of one; the landings queued together behind a
// batch in flight land as one batch once it settles. Through land-batch.mjs's CLI, on
// a throwaway main checkout with land.batchWindow at its longest and a poll far longer
// than the test may run, so any sleep before a lead would fail it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { emptyQueue, readQueue, writeOutcome, writeQueue } from "./land-batch.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "land-batch.mjs");
/** The longest a CLI call may take: well under the poll, so a sleep fails the test. */
const LIMIT = 30;
const POLL_MS = String(10 * 60_000);

/** A throwaway main checkout with prd/a and prd/b, a batch dir, and the CLI on them. */
const setUp = () => {
  const dir = testTempDir("land-batch-alone-");
  const repo = join(dir, "repo");
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(
    "-c",
    "user.name=Fictional",
    "-c",
    "user.email=fictional@example.test",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  /** @type {Record<string, string>} */
  const tips = {};
  for (const b of ["prd/a", "prd/b"]) {
    git("branch", b);
    tips[b] = git("rev-parse", b);
  }
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(dir, "risa.json");
  writeFileSync(config, JSON.stringify({ ...raw, land: { ...raw.land, batchWindow: 120 } }));
  const batch = join(dir, "batch");
  const env = {
    ...process.env,
    RISA_BATCH_DIR: batch,
    RISA_CONFIG: config,
    RISA_MAIN: repo,
    RISA_BATCH_POLL_MS: POLL_MS,
  };
  const run = (/** @type {string[]} */ args) => {
    const started = Date.now();
    const r = runGroup("node", [CLI, ...args], { env, encoding: "utf8", limit: LIMIT });
    return { code: r.status, out: String(r.stdout).trim(), ms: Date.now() - started };
  };
  /** join BRANCH as a live landing (this test's pid): its key=value lines. */
  const joinAs = (/** @type {string} */ b) => {
    const r = run(["join", b, `tip=${tips[b]}`, "tier=unit", `pid=${process.pid}`]);
    expect(r.code, r.out).toBe(0);
    return Object.fromEntries(r.out.split("\n").map((l) => l.split("=")));
  };
  return { batch, run, joinAs };
};

describe("no timed wait", () => {
  it("a lone landing leads at once and its take is a batch of one", () => {
    const { run, joinAs } = setUp();
    const j = joinAs("prd/a");
    expect(j).toMatchObject({ ahead: "0" });
    expect(j).not.toHaveProperty("closesAt");
    const w = run(["wait", "prd/a", j.stamp]);
    expect(w).toMatchObject({ code: 0, out: "lead" });
    expect(w.ms).toBeLessThan(LIMIT * 1000);
    expect(run(["take", j.stamp]).out).toBe("members=1");
  });

  it("two queued together behind a batch in flight land as one batch once it settles", () => {
    const { batch, run, joinAs } = setUp();
    // A batch in flight: taken, its leader alive, no outcome yet.
    const ahead = {
      stamp: "20260302T095900Z",
      opensAt: "2026-03-02T09:59:00Z",
      takenAt: "2026-03-02T09:59:00Z",
    };
    const flying = { branch: "prd/ahead", tip: "c".repeat(40), pid: process.pid, joinedAt: ahead.opensAt };
    writeQueue(batch, { ...emptyQueue(), windows: [{ ...ahead, members: [flying] }] });

    const a = joinAs("prd/a");
    const b = joinAs("prd/b");
    expect(a).toMatchObject({ ahead: "1" });
    expect(b).toMatchObject({ ahead: "1", stamp: a.stamp });
    expect(run(["take", a.stamp])).toMatchObject({
      code: 3,
      out: `waiting=batch ${ahead.stamp} has no outcome yet`,
    });

    writeOutcome(batch, {
      stamp: ahead.stamp,
      members: [{ branch: "prd/ahead", tip: flying.tip, outcome: "land" }],
    });
    expect(run(["wait", "prd/a", a.stamp])).toMatchObject({ code: 0, out: "lead" });
    expect(run(["take", a.stamp]).out).toBe("members=2");
    expect(JSON.parse(run(["members", a.stamp]).out).map((/** @type {any} */ m) => m.branch)).toEqual([
      "prd/a",
      "prd/b",
    ]);
    // Taken: a later landing queues behind it, not into it.
    expect(readQueue(batch).windows[0].takenAt).toBeDefined();
  });

  it("an older queue's timed window and alone record hold nothing", () => {
    const { batch, run, joinAs } = setUp();
    mkdirSync(batch, { recursive: true });
    const far = new Date(Date.now() + 60 * 60_000).toISOString();
    const legacy = {
      branch: "prd/a",
      tip: "a".repeat(40),
      pid: process.pid,
      joinedAt: new Date().toISOString(),
    };
    writeFileSync(
      join(batch, "queue.json"),
      JSON.stringify({
        windows: [{ stamp: "OLD", opensAt: legacy.joinedAt, closesAt: far, members: [legacy] }],
        fallen: [],
        alone: { "prd/b": new Date().toISOString() },
      }),
    );
    expect(readQueue(batch)).not.toHaveProperty("alone");
    expect(run(["wait", "prd/a", "OLD"])).toMatchObject({ code: 0, out: "lead" });
    // The alone record no longer refuses prd/b: it joins the open window.
    const eligible = run(["eligible", "prd/b", `tip=${"b".repeat(40)}`, "path=pr"]);
    expect(eligible).toMatchObject({ code: 0, out: "eligible=1" });
    expect(joinAs("prd/b")).toMatchObject({ stamp: "OLD", ahead: "0" });
  });
});
