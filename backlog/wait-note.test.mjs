// wait-note.ts: a synchronous step that blocks past its limit is named on stderr while it
// still blocks, and a quick one isn't. In a child, whose stderr the line goes to.
import { expect, it } from "vitest";
import { runGroup } from "../loops/test-support/test-temp.mjs";

const MODULE = new URL("./wait-note.ts", import.meta.url).href;

it("names a blocked step before it ends, and says nothing of a quick one", () => {
  const script = `
    import { writeSync } from "node:fs";
    import { noteWait } from ${JSON.stringify(MODULE)};
    const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    noteWait("the quick step", () => {}, 60_000);
    const got = noteWait("the hub", () => (block(5_000), writeSync(2, "step over\\n"), 7), 100);
    console.log(got);
  `;
  const r = runGroup("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
  expect(r.stderr).toBe("still waiting on the hub after 0.1 s\nstep over\n");
  expect(r.stdout).toBe("7\n");
});
