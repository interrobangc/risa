import { once } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { CHAT_FOLDER } from "../sessions/chat-run.ts";
import { endCodexRuns, runningIn } from "./codex-runs.ts";
import { alive, spawnGroup, testTempDir } from "./test-temp.mjs";

it("a run killed in a chat change leaves no lock, though nothing reaps it", async () => {
  const loops = testTempDir("codex-runs-");
  mkdirSync(join(loops, CHAT_FOLDER, "prd-a/lock"), { recursive: true });
  // The run is a group of its own (set -m), its parent a cat, which asks for no child's exit. It reads descriptor 3,
  // which this process alone holds open: the test's end, or this process's, ends a run that nothing killed.
  const script = "set -m; cat <&3 >/dev/null & echo $!; exec cat 3<&-";
  const parent = spawnGroup("bash", ["-c", script], { stdio: ["pipe", "pipe", "inherit", "pipe"] });
  onTestFinished(() => void parent.stdio[3].destroy());
  const [said] = await once(parent.stdout, "data");
  const pid = Number(said);
  // Its echo shows the exec is over: until then bash would reap the run (zombie.ts, RISA-5648).
  parent.stdin.write("up\n");
  await once(parent.stdout, "data");
  expect(runningIn([pid])).toMatchObject([{ pid }]);
  await endCodexRuns([pid], loops);
  // There still, and not running: a zombie.
  expect([alive(pid), runningIn([pid])]).toEqual([true, []]);
  expect(existsSync(join(loops, CHAT_FOLDER))).toBe(false);
});
