// A Vitest reporter that keeps a long run audible to check-run.sh's silence
// limit (RISA-1278). Under an agent Vitest picks its `minimal` reporter, which
// prints a test file only when it fails, so a passing run at a high load said
// nothing for minutes after its last test's stderr and was stopped as a hang.
// This one prints a line as a test file ends, at most once per `every` ms
// (default a minute): a run that is moving is heard, while a run where no file
// ends stays silent and is still caught. Off on a terminal, which shows its own
// progress.
//
// vitest.config.mjs adds it beside Vitest's own reporters.
//
// With RISA_UNIT_RAN set (check-hook.sh's unit step), it also appends each ended test
// file's path to that file: the record the tooling step skips by (RISA-4471).
import { appendFileSync } from "node:fs";

/** @param {number} ms */
const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

export default class ProgressReporter {
  /**
   * @param {{ every?: number, now?: () => number, write?: (line: string) => void, tty?: boolean, record?: string }} [options]
   */
  constructor({
    every = 60_000,
    now = Date.now,
    write = (line) => void process.stdout.write(line),
    tty = !!process.stdout.isTTY,
    record = process.env.RISA_UNIT_RAN ?? "",
  } = {}) {
    Object.assign(this, { every, now, write, tty, record, total: 0, done: 0, start: 0, last: 0 });
  }

  /** @param {readonly unknown[]} specifications */
  onTestRunStart(specifications) {
    this.total = specifications.length;
    this.done = 0;
    this.start = this.last = this.now();
  }

  /** @param {{ moduleId?: string }} [testModule] */
  onTestModuleEnd(testModule) {
    this.done++;
    if (this.record && testModule?.moduleId) appendFileSync(this.record, `${testModule.moduleId}\n`);
    if (this.tty) return;
    const t = this.now();
    if (t - this.last < this.every) return;
    this.last = t;
    this.write(`Vitest: ${this.done} of ${this.total} test files done after ${fmt(t - this.start)}.\n`);
  }
}
