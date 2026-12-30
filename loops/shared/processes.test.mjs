// loops/shared/processes.ts: when a process started, as ps says it.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { startOf } from "./processes.ts";

describe("startOf", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("tells apart the two passes of the hour the autumn clock change repeats (RISA-5744)", () => {
    const bin = testTempDir("processes-");
    // A stub ps: the pid is the start, in seconds, said in the time zone it is run in.
    writeFileSync(join(bin, "ps"), '#!/bin/sh\nexec perl -e \'print scalar localtime(shift), "\\n"\' "$4"\n');
    chmodSync(join(bin, "ps"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    vi.stubEnv("TZ", "America/New_York");
    const before = Date.parse("2026-11-01T05:59:00Z");
    const after = Date.parse("2026-11-01T06:01:00Z");
    expect(startOf(before / 1000)).toBe(before);
    expect(startOf(after / 1000)).toBe(after);
  });
});
