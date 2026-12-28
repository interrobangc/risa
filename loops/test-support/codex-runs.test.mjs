import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { endCodexRuns } from "./codex-runs.ts";
import { alive, spawnGroup, testTempDir } from "./test-temp.mjs";

it("a run killed in a chat change leaves no lock, though nothing reaps it", async () => {
  const loops = testTempDir("codex-runs-");
  mkdirSync(join(loops, ".chat/prd-a/lock"), { recursive: true });
  // The run is a group of its own (set -m), its parent a cat, which asks for no child's exit.
  const parent = spawnGroup("bash", ["-c", "set -m; sleep 300 >/dev/null & echo $!; exec cat"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pid = Number(await new Promise((ok) => parent.stdout.once("data", ok)));
  await endCodexRuns([pid], loops);
  expect(alive(pid)).toBe(true); // a zombie still
  expect(existsSync(join(loops, ".chat"))).toBe(false);
});
