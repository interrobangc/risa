// A command's work in the test's own process (in-process.ts): its environment, folder, words and end are
// the command's, and the test's own come back after it, however it ended.
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inProcess } from "./in-process.ts";
import { testTempDir } from "./test-temp.mjs";

/** What a call may change of this process. */
const mine = () => [{ ...process.env }, process.cwd(), console.log, process.stdout.write, process.exit];

describe("inProcess", () => {
  it("runs a call under its environment and folder alone, and gives the test's own back", async () => {
    const cwd = join(realpathSync(testTempDir("in-process-")), "shed");
    mkdirSync(cwd);
    const before = mine();
    let seen;
    const r = await inProcess(
      () => {
        seen = [process.env.LAMP, process.env.HOME, "NONE" in process.env, process.cwd()];
        process.env.LEFT = "behind";
        console.log("lit", 1);
        process.stdout.write("half ");
        console.error("dim");
      },
      { env: { LAMP: "on", NONE: undefined }, cwd },
    );
    expect(seen).toEqual(["on", undefined, false, cwd]);
    expect(r).toEqual({ status: 0, stdout: "lit 1\nhalf ", stderr: "dim\n" });
    expect(mine()).toEqual(before);
  });

  it("ends on process.exit, a status returned and a refusal it knows; another error is thrown", async () => {
    const before = mine();
    const env = { ...process.env };
    const exited = await inProcess(() => (console.log("a"), process.exit(3), console.log("b")), { env });
    expect(exited).toEqual({ status: 3, stdout: "a\n", stderr: "" });
    expect((await inProcess(async () => 2, { env })).status).toBe(2);
    const refused = (e) => e instanceof RangeError;
    const no = () => {
      throw new RangeError("too bright");
    };
    expect(await inProcess(no, { env, refused })).toEqual({ status: 1, stdout: "", stderr: "too bright\n" });
    await expect(inProcess(no, { env })).rejects.toThrow("too bright");
    expect(mine()).toEqual(before);
  });
});
