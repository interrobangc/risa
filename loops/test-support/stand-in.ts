// A live process standing in for a session a whole test file rests on (its pid in a stub's rows
// or a record). It has no clock: one `sleep 600` a file died under load, its file still running
// (RISA-4612), and spawnGroup's limit is a clock too. It is `cat` on a pipe only this process
// holds, so it ends when the file does (the hook below) and, when the worker is killed first, as
// the pipe closes. Import it at the top of a test file; a process one case starts and ends stays
// that case's own (test-temp.mjs's spawnGroup).
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll } from "vitest";

const live = new Set<ChildProcess>();

/** Starts a stand-in, live until the test file that imported this module ends. */
export function standIn(): { pid: number } {
  // Its own group, so a signal to it or to its group never reaches the test's worker.
  const child = spawn("cat", [], { stdio: ["pipe", "ignore", "ignore"], detached: true });
  if (!child.pid) throw new Error("the stand-in process didn't start");
  live.add(child);
  return { pid: child.pid };
}

// Registered as the test file imports this, so it is the file's own hook.
afterAll(() => {
  for (const child of live) child.kill("SIGKILL");
  live.clear();
});
