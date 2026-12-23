// What the tag proposal reads (tag-facts.ts): whether a ship holds the lock.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { shipHeld } from "./tag-facts.ts";
import { deadPid } from "../test-support/tag-fixture.ts";

describe("shipHeld", () => {
  it("is none with no lock or a dead pid's; names the version for a live pid's or an unparsable lock", () => {
    const dir = testTempDir("ship-held-");
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${deadPid()} 0.1.1\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${process.pid} 0.1.1 hook=0\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
    writeFileSync(join(dir, ".lock"), "garbled 0.1.2\n");
    expect(shipHeld(dir)?.version).toBe("0.1.2");
    writeFileSync(join(dir, ".lock"), "");
    expect(shipHeld(dir)).not.toBeNull();
  });

  // RISA-3861: takeLock refuses while a dead ship's hook lives, so that lock is held too.
  it("holds a dead ship's lock while its hook lives; none once the hook is dead or absent", () => {
    const dir = testTempDir("ship-held-hook-");
    const dead = deadPid();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=${process.pid}\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=${deadPid()}\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1 hook=0\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${dead} 0.1.1\n`);
    expect(shipHeld(dir)).toBeNull();
    writeFileSync(join(dir, ".lock"), `${process.pid} 0.1.1 hook=${deadPid()}\n`);
    expect(shipHeld(dir)).toEqual({ version: "0.1.1", pid: process.pid });
  });
});
