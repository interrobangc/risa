// What the commands' two readers of the dispatcher's lock answer: a standing role's prompt (prompt-given.ts) and
// a message pickup (pickup-facts.ts). They differ on another user's process.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { pickupFacts } from "./pickup-facts.ts";
import { standingGiven } from "./prompt-given.ts";

it("give a live dispatcher's pid, and none with no lock or a gone pid; another user's process counts for the pickup alone", async () => {
  const main = testTempDir("prompt-given-");
  const answers = () => [standingGiven.dispatcherPid(main), pickupFacts.dispatcherLive(main)];
  expect(answers()).toEqual([null, false]);
  mkdirSync(join(main, ".loops"));
  const lock = (/** @type {number} */ pid) =>
    writeFileSync(join(main, ".loops", ".dispatch.lock"), `${pid}\n`);
  lock(process.pid);
  expect(answers()).toEqual([String(process.pid), true]);
  lock(99999999);
  expect(answers()).toEqual([null, false]);
  // A zombie: ended, its parent never asks for its exit. It counts as running for both.
  const g = runGroup("bash", ["-c", "(sleep 0 & echo $!; exec sleep 60 >/dev/null 2>&1) &"], {
    encoding: "utf8",
    hold: true,
    limit: 60,
  });
  onTestFinished(() => g.stopGroup());
  const zombie = Number(String(g.stdout).trim());
  const state = () =>
    String(runGroup("ps", ["-o", "stat=", "-p", String(zombie)], { encoding: "utf8" }).stdout);
  await expect.poll(state, { timeout: 10_000 }).toMatch(/^Z/);
  lock(zombie);
  expect(answers()).toEqual([String(zombie), true]);
  lock(4242);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("not ours"), { code: "EPERM" });
  });
  onTestFinished(() => kill.mockRestore());
  expect(answers()).toEqual([null, true]);
});
