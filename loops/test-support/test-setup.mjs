// The core's test setup, named in every core Vitest project (core:unit,
// tooling:unit, tooling:browser) and in the standalone run's config: no core test
// reads the checkout's own config or a session's state. The environment is
// hermeticEnv's (test-env.mjs): RISA_CONFIG is the fixture project's
// (config-fixture.mjs's FIXTURE_CONFIG: today's names, its own data files) unless
// RISA_TEST_CONFIG names another, whatever the shell held; there is no machine config
// (machine.ts), never the machine's own ~/.risa; no Claude state file, never the
// machine's own ~/.claude.json, so no test reads the developer's plan or trusted folders
// (RISA_CLAUDE_CONFIG: a path that never exists); the inbox store (RISA_INBOX_STORE) is a
// temp folder of this process's own (test-temp.mjs tempDir, swept once the process is
// gone), never the machine's ~/.risa/inbox-store (RISA-2184); the test home (RISA_TEST_HOME)
// is another such folder, so a send's outbox and the hub outage files land there while HOME
// is still the account's (RISA-1863, RISA-2220); RISA_MAIN is a folder under that test home no
// checkout is at (MAIN_IN_HOME), so no test reaches the real main checkout through
// record.ts defaultDir (RISA-3656, RISA-3665); and a session's, a job's and git's
// repository variables are gone (RISA-3564, RISA-3572); git reads a global config under the
// test home, never the machine's, naming the fixture's identity as CI's does (RISA-2478). A test that wants another config, a
// machine config, its own store or its own main sets its own.
//
// Then the file's test and hook limits, at the load as it starts, never under the run's
// own (test-load.ts fileLimits, RISA-4294; a leaf, so the step evaluates no module a file mocks): the config reads the load once, and a load
// that rises during the run would hold later files to the start's limits. Vitest resets
// vi.setConfig after each file; a file's own vi.setConfig, after this, still wins. The runner
// (test-runner.ts) then raises a case's limit from these as the case starts (RISA-4623).
// A hub connect's wait is stretched the same way (RISA_HUB_CONNECT_SECS, test-load.ts
// stretchConnect, RISA-4997), for the file and the commands it starts.
import { fileURLToPath } from "node:url";
import { inject, vi } from "vitest";
import { hermeticEnv } from "./test-env.mjs";
import { followLoad, START_LIMITS, stretchConnect } from "./test-load.ts";
import { tempDir } from "./test-temp.mjs";

const home = tempDir("test-home-");
const env = hermeticEnv(process.env, {
  inboxStore: tempDir("inbox-store-"),
  home,
  main: true,
  gitIdentity: true,
});
for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
Object.assign(process.env, env);
// The checkout the tests run from, in this process only (no child inherits it): configPath
// refuses its own config to a call whose env has no RISA_CONFIG (RISA-4206); the key is
// config.ts TEST_TOOL_ROOT_KEY, named by its registry name (no import across contexts).
/** @type {Record<symbol, unknown>} */ (globalThis)[Symbol.for("risa.testToolRoot")] = fileURLToPath(
  new URL("../..", import.meta.url),
);
const provided = /** @type {(key: string) => any} */ (inject)(START_LIMITS);
followLoad(provided, (limits) => vi.setConfig(limits));
stretchConnect(process.env);
