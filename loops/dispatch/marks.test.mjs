// marks.ts's pidAlive, as the recover and dispatcher locks are judged by it (RISA-5096).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { pidAlive } from "./marks.ts";

describe("pidAlive", () => {
  it("is true for a live pid, false for none and for a gone one", () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(null)).toBe(false);
    expect(pidAlive(0)).toBe(false);
    expect(pidAlive(gone)).toBe(false);
  });
});
