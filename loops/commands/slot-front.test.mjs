// The slot leases as the scripts ask for them: ./slot-front.ts, a word a call. A no (exit 10) and a failure
// are told apart: a script that read a crash as "not leased" would skip a stack's way down, or walk every slot.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const FRONT = join(import.meta.dirname, "slot-front.ts");

/** A checkout's .loops with the stub stack hook's config beside it, and the front run on it. @param {string} [named] */
const checkout = (named = ".loops") => {
  const root = testTempDir("slot-front-");
  const [loops, state] = [join(root, named), join(root, "state")];
  mkdirSync(loops);
  const env = childEnv({ RISA_CONFIG: stubHookConfig(root), SAMPLE_STACK_STATE: state });
  /** @param {string[]} args @param {Record<string, string>} [more] */
  const front = (args, more = {}) => {
    // What the word says on fd 3 comes back as `told`.
    const r = runGroup("bash", ["-c", '"$@" 3>&1 >&2', "_", process.execPath, FRONT, ...args], {
      encoding: "utf8",
      env: { ...env, ...more },
    });
    return { status: r.status, told: r.stdout, err: r.stderr };
  };
  const holder = (/** @type {string} */ n) => readFileSync(join(loops, ".slots", n, "name"), "utf8");
  return { root, loops, state, front, holder };
};

describe("the slot leases' words", () => {
  it("lease a free slot, refuse a held one with 10, and release what a name holds", () => {
    const { loops, front, holder } = checkout();
    expect(front(["lease", loops, "2", "rye"]).status).toBe(0);
    expect(front(["lease", loops, "2", "oat"]).status).toBe(10);
    expect(holder("2")).toBe("rye\n");
    expect([front(["held", loops, "rye"]).status, front(["held", loops, "oat"]).status]).toEqual([0, 10]);
    expect(front(["release", loops, "rye"]).status).toBe(0);
    expect(front(["held", loops, "rye"]).status).toBe(10);
    expect(existsSync(join(loops, ".slots/2"))).toBe(false);
  });

  it("see a lease in a checkout whose path has a pattern's characters", () => {
    const { loops, front } = checkout("a[1]*b");
    expect(front(["lease", loops, "2", "rye"]).status).toBe(0);
    expect(front(["held", loops, "rye"]).status).toBe(0);
    expect(front(["release", loops, "rye"]).status).toBe(0);
    expect(existsSync(join(loops, ".slots/2"))).toBe(false);
  });

  it("free: lease the lowest slot neither leased nor in use by the hook's word, in one call", () => {
    const { loops, state, front, holder } = checkout();
    mkdirSync(state);
    writeFileSync(join(state, "busy-slots"), "2\n");
    expect(front(["lease", loops, "1", "oat"]).status).toBe(0);
    expect(front(["free", loops, "rye", "risa"])).toMatchObject({ status: 0, told: "slot=3\n" });
    expect(holder("3")).toBe("rye\n");
    // The hook was asked of the slots it got to and no further, never of the leased one.
    const probes = readFileSync(join(state, "calls"), "utf8").trim().split("\n");
    expect(probes).toEqual(["stack status --slot 2 --probe", "stack status --slot 3 --probe"]);
  });

  it("free: lease the slot asked for, and refuse one out of range, leased, in use or a stray file", () => {
    const { loops, state, front, holder } = checkout();
    mkdirSync(state);
    writeFileSync(join(state, "busy-slots"), "2\n");
    expect(front(["free", loops, "rye", "risa", "7"])).toMatchObject({ status: 0, told: "slot=7\n" });
    expect(holder("7")).toBe("rye\n");
    writeFileSync(join(loops, ".slots/9"), "");
    for (const [want, line] of [
      ["40", "slot must be 1-19"],
      ["x", "slot must be 1-19"],
      ["7", "slot 7 is taken (risa status)"],
      ["2", "slot 2 is taken (risa status)"],
      ["9", "slot 9 is taken (risa status)"],
    ])
      expect(front(["free", loops, "oat", "risa", want]), want).toEqual({
        status: 10,
        told: "",
        err: `${line}\n`,
      });
    expect(front(["held", loops, "oat"]).status).toBe(10);
  });

  it("free: read a hook that fails as a slot in use, its words passed on", () => {
    const { loops, front } = checkout();
    const r = front(["free", loops, "rye", "risa", "4"], { SAMPLE_STACK_FAIL: "status:." });
    expect(r).toMatchObject({ status: 10, told: "" });
    expect(r.err).toBe("stack-hook.sh: status failed for .\nslot 4 is taken (risa status)\n");
  });

  it("free: say all nineteen are taken", () => {
    const { loops, front } = checkout();
    for (let n = 1; n <= 19; n++) mkdirSync(join(loops, ".slots", String(n)), { recursive: true });
    expect(front(["free", loops, "rye", "risa"])).toEqual({
      status: 10,
      told: "",
      err: "all 19 slots are taken\n",
    });
  });

  it("free: give the lease back when the slot can't be told (no descriptor for the answer)", () => {
    const { loops, front } = checkout();
    const env = childEnv({
      RISA_CONFIG: stubHookConfig(join(loops, "..")),
      SAMPLE_STACK_STATE: join(loops, "../state"),
    });
    const r = runGroup(
      "bash",
      ["-c", '"$@" 3>&-', "_", process.execPath, FRONT, "free", loops, "rye", "risa"],
      {
        encoding: "utf8",
        env,
      },
    );
    expect(r.status, r.stderr).not.toBe(0);
    expect(r.status).not.toBe(10);
    expect(existsSync(join(loops, ".slots/1"))).toBe(false);
    expect(front(["held", loops, "rye"]).status).toBe(10);
  });

  it.each([
    ["no word", []],
    ["a word it doesn't have", ["take", "x", "y"]],
    ["too few", ["lease", "x", "2"]],
    ["too many", ["free", "x", "rye", "risa", "2", "3"]],
    ["an empty one", ["held", "x", ""]],
  ])("end with 2 and its usage, never a no, on %s", (_, args) => {
    const { front } = checkout();
    const r = front(/** @type {string[]} */ (args));
    expect([r.status, r.told]).toEqual([2, ""]);
    expect(r.err).toContain("slot-front:");
  });

  it("end with a failure, never a no, when a slot can't be made", () => {
    const { root, front } = checkout();
    writeFileSync(join(root, "file"), "");
    // A .loops that is a file: nothing under it can be made.
    for (const args of [
      ["lease", join(root, "file"), "1", "rye"],
      ["free", join(root, "file"), "rye", "risa", "1"],
    ]) {
      // prettier-ignore
      const r = front(args);
      expect(r.status, r.err).not.toBe(10);
      expect([r.status === 0, r.told]).toEqual([false, ""]);
    }
  });
});
