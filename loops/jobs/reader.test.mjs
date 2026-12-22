// The record reader others get (reader.ts): whose jobs it reads, and what it adds to a record.
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { jobFolder, readRecord, readRecords } from "./reader.ts";
import { writeRecord } from "./record.ts";

it("finds the folder from a checkout, a known main one or RISA_JOBS_DIR, and gives each record's log", () => {
  const root = realpathSync(testTempDir("risa-jobs-reader-"));
  const [main, other] = [join(root, "sample"), join(root, "other")];
  mkdirSync(join(main, "sub"), { recursive: true });
  runGroup("git", ["init", "-q", main]);
  const dir = join(main, ".loops", ".jobs");
  const started = "2026-06-01T10:00:00.000Z";
  writeRecord(dir, { id: "here", state: "done", started, cwd: main });
  writeRecord(other, { id: "there", state: "done", started, cwd: join(root, "gone"), checkout: null });
  const env = { RISA_JOBS_DIR: other };
  const ids = (/** @type {import("./reader.ts").Jobs} */ jobs) => readRecords(jobs).map((r) => r.id);
  expect(ids({ cwd: join(main, "sub") })).toEqual(["here"]);
  expect(ids({ main })).toEqual(["here"]);
  expect(ids({ cwd: main, env })).toEqual(["there"]);
  expect(ids({ main, env })).toEqual(["there"]);
  expect(ids(other)).toEqual(["there"]);
  // One kept without its checkout has its folder's own.
  expect(readRecord({ main }, "here")).toMatchObject({ log: join(dir, "here.log"), checkout: main });
  expect(readRecord({ main, env }, "there")?.checkout).toBeNull();
  expect(readRecord({ main }, "there")).toBeNull();
  expect(jobFolder({ main }, "here")).toBe(join(dir, "here.d"));
});
