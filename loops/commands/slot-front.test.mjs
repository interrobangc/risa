// The slot leases as the scripts ask for them: ./slot-front.ts through ../shared/lib.sh's lease_slot,
// release_slot and leased_by. A no and a failure are told apart: a script that read a crash as "not leased"
// would skip a stack's way down, or walk every slot.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const LIB = join(import.meta.dirname, "../shared/lib.sh");
/** BODY after lib.sh, its .loops the folder LOOPS. @param {string} loops @param {string} body */
const shell = (loops, body) =>
  runGroup(
    "bash",
    [
      "-c",
      `set -euo pipefail; source "$1"; loops=$2; leases=$loops/.slots; ${body}; echo went on`,
      "_",
      LIB,
      loops,
    ],
    {
      encoding: "utf8",
    },
  );

describe("the shell's slot leases", () => {
  it("lease a free slot, refuse a held one, and release what a name holds", () => {
    const loops = testTempDir("slot-front-");
    const r = shell(
      loops,
      "lease_slot 2 rye; lease_slot 2 oat || echo held; leased_by rye && echo rye; leased_by oat || echo not oat; release_slot rye; leased_by rye || echo gone", // prettier-ignore
    );
    expect(r.stdout.trim().split("\n"), r.stderr).toEqual(["held", "rye", "not oat", "gone", "went on"]);
    expect(existsSync(join(loops, ".slots/2"))).toBe(false);
  });

  it("see a lease in a checkout whose path has a pattern's characters", () => {
    const loops = join(testTempDir("slot-front-"), "a[1]*b");
    mkdirSync(loops);
    const r = shell(
      loops,
      "lease_slot 2 rye; leased_by rye && echo rye; release_slot rye; leased_by rye || echo gone",
    );
    expect(r.stdout.trim().split("\n"), r.stderr).toEqual(["rye", "gone", "went on"]);
    expect(existsSync(join(loops, ".slots/2"))).toBe(false);
  });

  it.each([
    ["lease_slot", "lease_slot 1 rye || echo held"],
    ["leased_by", "! leased_by rye || echo rye"],
    ["release_slot", "release_slot rye || echo kept"],
  ])("end the script when the front fails, never as a no: %s", (_, body) => {
    const loops = testTempDir("slot-front-");
    mkdirSync(join(loops, ".slots/1"), { recursive: true });
    // A Node that ends as one does on a throw.
    writeFileSync(join(loops, "node"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    const r = shell(loops, `PATH=$loops:$PATH; ${body}`);
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toContain("slot-front.ts");
  });
});
