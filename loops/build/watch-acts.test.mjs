// What the watch says of a hand-off, and in what order (watch-acts.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { handoffPath } from "./handoff.ts";
import { readHandoffOut } from "./watch-acts.ts";
import { readState, watchDirOf } from "./watch-state.ts";

it("gives a final hand-off's text first, and only after it takes the stack down and counts it as read", () => {
  const main = testTempDir("watch-acts-");
  const loops = join(main, ".loops");
  const env = { RISA_SESSIONS_DIR: join(loops, ".sessions") };
  const path = handoffPath(main, "shelf", 2);
  mkdirSync(dirname(path), { recursive: true });
  const at = "2026-12-01T10:00:00.000Z";
  /** @param {boolean} final */
  const handsOff = (final) =>
    writeFileSync(path, JSON.stringify({ final, at, head: "abc", text: "The shelf stands." }));
  const state = () => JSON.stringify(readState(watchDirOf(loops, env), "shelf"));
  const unread = state();

  handsOff(true);
  const said = readHandoffOut("shelf", "2", env);
  expect(said.out).toContain("The shelf stands.");
  expect(state()).toBe(unread);
  expect(said.after?.()).toEqual({ out: "", err: "", exit: 0 });
  expect(state()).toContain(at);

  handsOff(false);
  expect(readHandoffOut("shelf", "2", env).after).toBeUndefined();
});
