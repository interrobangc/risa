// The core's Vitest runner, named in every core Vitest project (vitest.config.mjs): a case's
// limit follows the load as the case starts (RISA-4623). Vitest fixes a case's limit as it
// collects it, and no hook can change it after (5.1's TestRunner.setTestFn is its getter), so a
// file's default limit is collected as FOLLOWS, just past the cap, and runTask, the runner's
// own call of a case, holds the case to caseLimit instead. A case, describe or file
// (vi.setConfig) that sets its own limit is collected with that and left to Vitest.
// It imports only vitest and the leaf test-load.ts, so a file's vi.mock still reaches every
// loops/ module (RISA-4294).
import { type RunnerTestCase, TestRunner } from "vitest";
import { caseLimit, fileFacts, FOLLOWS, held, loadFrom } from "./test-load.ts";

export default class LoadRunner extends TestRunner {
  /** The file's own default limit, and the facts read once for all its cases. */
  #file = { limit: 0, env: {} as NodeJS.ProcessEnv, facts: {} as ReturnType<typeof fileFacts> };
  #follows = new WeakSet<RunnerTestCase>();

  /** The setup steps have run when the test file itself is imported: its default limit is theirs. */
  override importFile(filepath: string, source: "collect" | "setup"): unknown {
    const limit = this.config.testTimeout;
    if (source === "collect" && limit > 0 && limit < FOLLOWS) {
      this.#file = { limit, env: loadFrom(process.env), facts: fileFacts() };
      this.config.testTimeout = FOLLOWS;
    }
    return super.importFile(filepath, source);
  }

  /** The limit of a case starting now: the load read again, no process started. */
  limitNow(): number {
    const { limit, env, facts } = this.#file;
    return caseLimit(limit, env, facts);
  }

  async runTask(test: RunnerTestCase): Promise<void> {
    const run = TestRunner.getTestFn(test);
    if (!run) throw new Error(`no test function for "${test.name}"`);
    if (test.timeout === FOLLOWS) this.#follows.add(test);
    if (!this.#follows.has(test)) return void (await run());
    // What the case reads as its limit (context.task.timeout), and the report's.
    test.timeout = this.limitNow();
    await held(run, test.timeout);
  }
}
