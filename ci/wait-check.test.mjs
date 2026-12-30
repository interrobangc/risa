// The CI check of a wait (ci/wait-check.ts), with stub readers, and run as a wait runs it.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../loops/test-support/test-temp.mjs";
import { ciMet } from "./wait-check.ts";

describe("ciMet", () => {
  const SHA = "a".repeat(40);
  const none = { verdict: null, run: null };
  const found = (/** @type {string} */ kind) => ({
    verdict: { version: 1, commit: SHA, tier: "full", kind },
    run: { databaseId: 1 },
  });
  const run = (/** @type {any} */ o) => ({
    databaseId: 2,
    headSha: SHA,
    createdAt: "2026-06-01T10:00:00Z",
    ...o,
  });
  const readers = (/** @type {any} */ o) => ({
    findVerdict: () => none,
    findTrunkVerdict: () => none,
    commitRuns: () => [],
    ...o,
  });

  it("waits on a pending run and on GitHub that can't be read", () => {
    expect(ciMet(SHA, readers({ commitRuns: () => [run({ status: "in_progress" })] }))).toBeNull();
    expect(ciMet(SHA, readers({ findVerdict: () => null }))).toBeNull();
  });

  it("is met by a requested run's verdict, passed or failed, else the trunk's", () => {
    expect(ciMet(SHA, readers({ findVerdict: () => found("green") }))).toMatch(/green/);
    expect(ciMet(SHA, readers({ findVerdict: () => found("file") }))).toMatch(/file/);
    expect(ciMet(SHA, readers({ findTrunkVerdict: () => found("brake") }))).toMatch(/brake/);
  });

  it("is met by a completed run with no verdict by its conclusion, by a cancelled one only when no other ran (RISA-5796)", () => {
    const failure = run({ status: "completed", conclusion: "failure" });
    const cancelled = run({
      status: "completed",
      conclusion: "cancelled",
      createdAt: "2026-06-01T11:00:00Z",
    });
    const met = (/** @type {any[]} */ runs) => ciMet(SHA, readers({ commitRuns: () => runs }));
    expect(met([failure])).toMatch(/failure/);
    expect(met([cancelled, failure])).toMatch(/failure/);
    expect(met([cancelled])).toMatch(/cancelled/);
    expect(met([cancelled, run({ status: "queued" })])).toBeNull();
  });

  it("is not met by a skipped run, nor while another run on the sha is pending (RISA-2015)", () => {
    const at = (/** @type {string} */ t, /** @type {any} */ o) =>
      run({ createdAt: `2026-06-01T${t}:00Z`, ...o });
    const skipped = at("10:00", { status: "completed", conclusion: "skipped" });
    const met = (/** @type {any[]} */ runs) => ciMet(SHA, readers({ commitRuns: () => runs }));
    expect(met([skipped, at("09:00", { status: "in_progress" })])).toBeNull();
    expect(met([skipped])).toBeNull();
    expect(met([skipped, at("09:00", { status: "completed", conclusion: "success" })])).toMatch(/success/);
    const failure = at("09:00", { status: "completed", conclusion: "failure" });
    expect(met([failure, at("10:00", { status: "queued" })])).toBeNull();
    expect(met([failure, at("10:00", { status: "completed", conclusion: "success" })])).toMatch(
      /run success/,
    );
    expect(met([failure, at("10:00", { status: "queued", headSha: "b".repeat(40) })])).toMatch(/failure/);
  });
});

describe("the check as a process", () => {
  it("is not met, with nothing on stdout, for a commit this repo doesn't know", () => {
    const cwd = testTempDir("ci-wait-check-");
    runGroup("git", ["init", "-q"], { cwd });
    const r = runGroup("node", [join(import.meta.dirname, "wait-check.ts"), "abc1234"], {
      cwd,
      encoding: "utf8",
    });
    expect({ status: r.status, out: r.stdout }).toEqual({ status: 1, out: "" });
  });
});
