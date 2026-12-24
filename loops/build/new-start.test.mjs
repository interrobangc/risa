// The order of a start on literal facts (./new-start.ts): every refusal alone, two at once giving the first of
// loops/commands/new.sh's order, and what was read by then. No repository, stack or session is on disk.
import { describe, expect, it } from "vitest";
import { newLast } from "./new-start.ts";

/** What every kind's last refusals read: nothing in the way, with what was read in `read`. @param {string[]} read */
const last = (read) => {
  const late = (/** @type {string} */ name, /** @type {any} */ value) => (/** @type {string} */ at) => (
    read.push(`${name} ${at}`),
    value
  );
  return {
    loops: "/r/.loops",
    hasStackUp: true,
    planning: false,
    exists: late("exists", false),
    refThere: late("refThere", true),
    branchThere: late("branchThere", false),
    inRepo: late("inRepo", true),
    say: (/** @type {string} */ line) => void read.push(`say ${line}`),
  };
};

describe("the last refusals alone", () => {
  it("never asks the drain of another kind", () => {
    /** @type {string[]} */
    const read = [];
    const named = { name: "hotfix-leak", branch: "hotfix/leak", base: "dev", stack: "0" };
    expect(
      newLast({ ...last(read), kind: "hotfix", topic: "leak" }, named, {
        n: "",
        redo: "",
        cliFailed: "x",
        drain: "y",
      }),
    ).toEqual({ does: "make", ...named, detached: "no" });
  });
});
