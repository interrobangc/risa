// A console's message kept until its send has answered (console-kept.ts, RISA-6081). All names are fictional.
import { readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { SEND_MS, keepConsole, leftConsole } from "./console-kept.ts";

it("is left once its send is gone, oldest first, and goes with its answer", () => {
  const main = testTempDir("console-kept-");
  const dir = join(main, ".loops", ".console-kept");
  expect(leftConsole(main)).toEqual([]);
  const now = Date.now();
  const answered = keepConsole(main, "first", now - 2_000);
  const [mine] = readdirSync(dir);
  // Its send still runs.
  expect(leftConsole(main, now)).toEqual([]);
  // However its process's number is used by then.
  expect(leftConsole(main, now + SEND_MS).map((k) => k.raw)).toEqual(["first"]);
  keepConsole(main, "second", now - 1_000);
  const gone = String(runGroup(process.execPath, ["-e", ""]).pid);
  for (const name of readdirSync(dir))
    renameSync(join(dir, name), join(dir, name.replace(`-${process.pid}-`, `-${gone}-`)));
  const left = leftConsole(main, now);
  expect(left.map((k) => k.raw)).toEqual(["first", "second"]);
  left[0]?.drop();
  expect(leftConsole(main, now).map((k) => k.raw)).toEqual(["second"]);
  renameSync(join(dir, readdirSync(dir)[0] ?? ""), join(dir, mine ?? ""));
  answered();
  expect(readdirSync(dir)).toEqual([]);
});
