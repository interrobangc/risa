// What the unblock pass says with nothing to say (step-unblock.ts); its lines are read through a tick in
// dispatch-unblock.test.mjs.
import { expect, it } from "vitest";
import { unblockWords } from "./step-unblock.ts";

it("says nothing on a dry run with nothing to unblock", () => {
  expect(unblockWords({}, true)).toEqual([]);
});
