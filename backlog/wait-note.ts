// A line on stderr for a step that blocks past a limit (RISA-4673). The backlog's fetches,
// pushes and hub calls are synchronous, so this thread can't speak while it waits: a worker
// thread sleeps beside the step and writes the line itself.
import { Worker } from "node:worker_threads";

/** How long a step blocks before it is named. */
const NOTE_MS = 10_000;

/** The worker: asleep until the step ends (the flag woken) or MS pass, which writes the line. */
const NOTE = `
const { workerData: w } = require("node:worker_threads");
if (Atomics.wait(new Int32Array(w.done), 0, 0, w.ms) === "timed-out")
  require("node:fs").writeSync(2, w.line);
`;

/** Runs FN, a synchronous step; one still going after MS is named on stderr as waiting on WHAT. */
export function noteWait<T>(what: string, fn: () => T, ms = NOTE_MS): T {
  const done = new SharedArrayBuffer(4);
  const line = `still waiting on ${what} after ${ms / 1000} s\n`;
  // No flags of the command's own: an inherited --input-type=module would break NOTE's require.
  const worker = new Worker(NOTE, { eval: true, execArgv: [], workerData: { done, ms, line } });
  worker.on("error", () => {}); // a note that can't be written never fails the step
  worker.unref();
  try {
    return fn();
  } finally {
    const flag = new Int32Array(done);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  }
}
