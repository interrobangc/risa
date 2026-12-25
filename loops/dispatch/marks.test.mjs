// marks.ts's pidAlive, as the recover and dispatcher locks are judged by it (RISA-5096).
import { describe, expect, it } from "vitest";
import { runShort } from "../test-support/test-temp.mjs";
import { pidAlive } from "./marks.ts";

describe("pidAlive", () => {
  it("is true for a live pid, false for none and for a gone one", () => {
    const gone = runShort(process.execPath, ["-e", ""]).pid;
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(null)).toBe(false);
    expect(pidAlive(0)).toBe(false);
    expect(pidAlive(gone)).toBe(false);
  });
});
