// The core's Vitest runner, named in every core Vitest project (vitest.config.mjs): a case's
// limit follows the load as the case starts (RISA-4623). Vitest fixes a case's limit as it
// collects it, and no hook can change it after (5.1's TestRunner.setTestFn is its getter), so a
// file's default limit is collected as FOLLOWS, just past the cap, and runTask, the runner's
// own call of a case, holds the case to caseLimit instead. A case, describe or file
// (vi.setConfig) that sets its own limit is collected with that and left to Vitest.
// It imports only vitest and the leaf test-load.ts, so a file's vi.mock still reaches every
// loops/ module (RISA-4294).
import { type RunnerTestCase, TestRunner } from "vitest";
import { caseConnect, caseLimit, fileFacts, FOLLOWS, held, loadFrom } from "./test-load.ts";

export default class LoadRunner extends TestRunner {
  /** The file's own default limit, and the facts read once for all its cases. */
  #file = { limit: 0, env: {} as NodeJS.ProcessEnv, facts: {} as ReturnType<typeof fileFacts> };
  #follows = new WeakSet<RunnerTestCase>();
  /** The hub connect waits the setup step and this runner set: another value is the file's own. */
  #waits = new Set<string | undefined>();

  /** The setup steps have run when the test file itself is imported: its default limit is theirs. */
  override importFile(filepath: string, source: "collect" | "setup"): unknown {
    const limit = this.config.testTimeout;
    if (source === "collect") {
      this.#file = { limit: 0, env: loadFrom(process.env), facts: fileFacts() };
      this.#waits = new Set([process.env.RISA_HUB_CONNECT_SECS]);
    }
    if (source === "collect" && limit > 0 && limit < FOLLOWS) {
      this.#file.limit = limit;
      this.config.testTimeout = FOLLOWS;
    }
    return super.importFile(filepath, source);
  }

  /** The limit of a case starting now: the load read again, no process started. */
  limitNow(): number {
    const { limit, env, facts } = this.#file;
    return caseLimit(limit, env, facts);
  }

  /** The hub connect's wait raised to the load now (RISA-5250), unless the file or the case set its own. */
  #raiseConnect(): void {
    const set = process.env.RISA_HUB_CONNECT_SECS;
    if (set === undefined || !this.#waits.has(set)) return;
    const now = String(caseConnect(Number(set), this.#file.env, this.#file.facts));
    this.#waits.add(now);
    process.env.RISA_HUB_CONNECT_SECS = now;
  }

  /** Before the case's own beforeEach hooks, which may connect too; runTask raises it again after them. */
  override onBeforeTryTask(...args: Parameters<TestRunner["onBeforeTryTask"]>): void {
    this.#raiseConnect();
    super.onBeforeTryTask(...args);
  }

  async runTask(test: RunnerTestCase): Promise<void> {
    this.#raiseConnect();
    const run = TestRunner.getTestFn(test);
    if (!run) throw new Error(`no test function for "${test.name}"`);
    if (test.timeout === FOLLOWS) this.#follows.add(test);
    if (!this.#follows.has(test)) return void (await run());
    // What the case reads as its limit (context.task.timeout), and the report's.
    test.timeout = this.limitNow();
    await held(run, test.timeout);
  }
}
